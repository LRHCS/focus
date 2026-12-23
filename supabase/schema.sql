-- Focus Social: device sync. Your sessions, tasks, rules, expedition and some
-- settings follow you to every PC you sign in on.
-- Run once in Supabase → SQL Editor. Safe to re-run: it only creates what's missing.
-- (Coming from the friends / study rooms version? Run cleanup-friends.sql too.)
--
-- What leaves the PC: finished sessions (phases, blocked attempts, tasks, label
-- and score), rules, the look / timer / score settings and which Notion
-- database holds your tasks, and the expedition (mountains chosen, summits, when
-- the climber fell, but not over which app or site). NOT the event log (which apps, sites and window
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

-- ---------- devices ----------
-- Each PC says whether it's in a focus block right now (and until when), so
-- your other PCs can block distractions too if you turned that on there.
create table if not exists public.device_status (
  user_id uuid not null references auth.users on delete cascade,
  device_id text not null check (device_id ~ '^[0-9a-f]{32}$'),
  focus_until bigint,
  synced_at timestamptz not null default now(),
  primary key (user_id, device_id)
);
alter table public.device_status enable row level security;
drop policy if exists "device_status: own" on public.device_status;
create policy "device_status: own" on public.device_status for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop trigger if exists device_status_touch on public.device_status;
create trigger device_status_touch before insert or update on public.device_status
  for each row execute function public.touch_synced_at();

-- ---------- live updates ----------
-- Tell your other PCs at once when one of these gets a new row (Supabase
-- Realtime; row-level security applies there too).
do $$
declare t text;
begin
  foreach t in array array['climb_events', 'sync_sessions'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
