-- Focus Social: device sync. Your sessions, tasks, rules, expedition and some
-- settings follow you to every PC you sign in on.
-- Run once in Supabase → SQL Editor. Safe to re-run: it only creates what's missing.
-- (Coming from the friends / study rooms version? Run cleanup-friends.sql too.)
--
-- What leaves the PC: finished sessions (phases, blocked attempts, tasks, label
-- and score), rules, the look / timer / score settings and which Notion
-- database holds your tasks, the expedition (mountains chosen, summits, when
-- the climber fell, but not over which app or site), and the running session's
-- timer and label. NOT the event log (which apps, sites and window
-- titles you used), the Notion secret, the hotkey.
-- Who can read it: only you (row-level security: user_id = auth.uid()).

-- Sets synced_at on every write; pulls ask for rows written since the last pull.
create or replace function public.touch_synced_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.synced_at := now();
  return new;
end $$;

-- Rules and settings: the newer change wins (updated_at = when it was changed
-- on the PC, Unix ms). An older write is skipped instead of overwriting.
create or replace function public.keep_newer() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.updated_at < old.updated_at then
    return null;
  end if;
  new.synced_at := now();
  return new;
end $$;

-- ---------- sessions ----------
-- One row per finished session; local_id = its id on the PC that recorded it.
create table if not exists public.sync_sessions (
  user_id uuid not null references auth.users on delete cascade,
  device_id text not null check (device_id ~ '^[0-9a-f]{32}$'),
  local_id bigint not null,
  started_at bigint not null,
  data jsonb not null check (pg_column_size(data) < 500000),
  synced_at timestamptz not null default now(),
  primary key (user_id, device_id, local_id)
);
create index if not exists sync_sessions_pull on public.sync_sessions (user_id, synced_at);
alter table public.sync_sessions enable row level security;
drop policy if exists "sync_sessions: own" on public.sync_sessions;
create policy "sync_sessions: own" on public.sync_sessions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop trigger if exists sync_sessions_touch on public.sync_sessions;
create trigger sync_sessions_touch before insert or update on public.sync_sessions
  for each row execute function public.touch_synced_at();

-- ---------- rules ----------
create table if not exists public.sync_rules (
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('app', 'domain')),
  pattern text not null check (char_length(pattern) between 1 and 253),
  category text not null check (category in ('learning', 'neutral', 'distraction')),
  allowed_in_focus boolean not null,
  auto boolean not null default false,
  deleted boolean not null default false,
  updated_at bigint not null,
  synced_at timestamptz not null default now(),
  primary key (user_id, kind, pattern)
);
create index if not exists sync_rules_pull on public.sync_rules (user_id, synced_at);
alter table public.sync_rules enable row level security;
drop policy if exists "sync_rules: own" on public.sync_rules;
create policy "sync_rules: own" on public.sync_rules for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop trigger if exists sync_rules_insert on public.sync_rules;
create trigger sync_rules_insert before insert on public.sync_rules
  for each row execute function public.touch_synced_at();
drop trigger if exists sync_rules_update on public.sync_rules;
create trigger sync_rules_update before update on public.sync_rules
  for each row execute function public.keep_newer();

-- ---------- settings ----------
create table if not exists public.sync_settings (
  user_id uuid not null references auth.users on delete cascade,
  key text not null check (key in ('theme', 'accent_color', 'icon_style', 'default_focus_min', 'default_break_min',
                                   'day_start_hour', 'score_config', 'idle_minutes', 'sound', 'notion_config')),
  value jsonb not null check (pg_column_size(value) < 8000),
  updated_at bigint not null,
  synced_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.sync_settings enable row level security;
drop policy if exists "sync_settings: own" on public.sync_settings;
create policy "sync_settings: own" on public.sync_settings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop trigger if exists sync_settings_insert on public.sync_settings;
create trigger sync_settings_insert before insert on public.sync_settings
  for each row execute function public.touch_synced_at();
drop trigger if exists sync_settings_update on public.sync_settings;
create trigger sync_settings_update before update on public.sync_settings
  for each row execute function public.keep_newer();

-- ---------- expedition ----------
-- What happened on the climb (src/lib/climb.ts); every PC works out the height
-- from these. Rows are only ever added: there's no policy to change or delete
-- one, so two PCs can't overwrite each other.
create table if not exists public.climb_events (
  user_id uuid not null references auth.users on delete cascade,
  uid text not null check (uid ~ '^[A-Za-z0-9_:-]{1,100}$'),
  at bigint not null check (at >= 0),
  kind text not null check (kind in ('start', 'fall', 'undo', 'old_summit', 'old_progress')),
  mountain text check (char_length(mountain) <= 100),
  ms double precision check (ms between 0 and 1e9),
  ref text check (char_length(ref) <= 100),
  synced_at timestamptz not null default now(),
  primary key (user_id, uid)
);
create index if not exists climb_events_pull on public.climb_events (user_id, synced_at);
alter table public.climb_events enable row level security;
grant select, insert on public.climb_events to authenticated;
drop policy if exists "climb_events: read own" on public.climb_events;
create policy "climb_events: read own" on public.climb_events for select to authenticated
  using (user_id = auth.uid());
drop policy if exists "climb_events: add own" on public.climb_events;
create policy "climb_events: add own" on public.climb_events for insert to authenticated
  with check (user_id = auth.uid());
drop trigger if exists climb_events_touch on public.climb_events;
create trigger climb_events_touch before insert on public.climb_events
  for each row execute function public.touch_synced_at();

-- ---------- running session ----------
-- The focus session your PCs are in right now, one row per account
-- (src/lib/social/liveSession.ts): timer, phases and label in `data`, the PCs
-- in it in `pcs`. A PC writes it when you click something, and only if
-- `version` is still the one it read.
create table if not exists public.live_session (
  user_id uuid primary key references auth.users on delete cascade,
  version bigint not null check (version > 0),
  data jsonb not null check (pg_column_size(data) < 200000),
  pcs text[] not null check (cardinality(pcs) <= 50 and pg_column_size(pcs) < 4000)
);
alter table public.live_session enable row level security;
grant select, insert, update on public.live_session to authenticated;
drop policy if exists "live_session: read own" on public.live_session;
create policy "live_session: read own" on public.live_session for select to authenticated
  using (user_id = auth.uid());
drop policy if exists "live_session: add own" on public.live_session;
create policy "live_session: add own" on public.live_session for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists "live_session: change own" on public.live_session;
create policy "live_session: change own" on public.live_session for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Up to 1.4.1 each PC wrote here until when it was focusing. Once all your PCs
-- have a newer version, you can delete it:  drop table public.device_status;

-- ---------- live updates ----------
-- Tell your other PCs at once when one of these changes (Supabase
-- Realtime; row-level security applies there too).
do $$
declare t text;
begin
  foreach t in array array['climb_events', 'sync_sessions', 'live_session'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
