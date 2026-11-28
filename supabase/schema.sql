-- Focus Social (milestone 11): accounts, friends, daily stats, live status.
-- Run once in Supabase → SQL Editor. Safe to re-run: it only creates what's missing.
--
-- What leaves the PC (and nothing else): per day focus minutes, pomodoros and
-- score; while a session runs, its phase, end time and label.
-- Who can read it: you, and people you are friends with (row-level security).

-- ---------- profiles ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text unique not null check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name text check (char_length(display_name) between 1 and 40),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
-- Usernames are how you find friends, so signed-in users can look them up.
drop policy if exists "profiles: signed-in users read" on public.profiles;
create policy "profiles: signed-in users read" on public.profiles for select to authenticated using (true);
drop policy if exists "profiles: create own" on public.profiles;
create policy "profiles: create own" on public.profiles for insert to authenticated with check (id = auth.uid());
drop policy if exists "profiles: edit own" on public.profiles;
create policy "profiles: edit own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- ---------- friendships ----------
-- One row per pair: the requester asks, the addressee accepts (accept_friend).
create table if not exists public.friendships (
  requester uuid not null references public.profiles on delete cascade,
  addressee uuid not null references public.profiles on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  primary key (requester, addressee),
  check (requester <> addressee)
);
-- A→B and B→A are the same friendship.
create unique index if not exists friendships_pair on public.friendships (least(requester, addressee), greatest(requester, addressee));
alter table public.friendships enable row level security;
drop policy if exists "friendships: see own" on public.friendships;
create policy "friendships: see own" on public.friendships for select to authenticated using (auth.uid() in (requester, addressee));
drop policy if exists "friendships: ask" on public.friendships;
create policy "friendships: ask" on public.friendships for insert to authenticated with check (requester = auth.uid() and status = 'pending');
-- Either side can decline / cancel / unfriend.
drop policy if exists "friendships: remove own" on public.friendships;
create policy "friendships: remove own" on public.friendships for delete to authenticated using (auth.uid() in (requester, addressee));
-- No update policy: accepting goes through accept_friend, so nobody can rewrite who a row is about.

create or replace function public.accept_friend(from_user uuid) returns void
language sql security definer set search_path = '' as $$
  update public.friendships set status = 'accepted'
  where requester = from_user and addressee = auth.uid() and status = 'pending';
$$;
revoke all on function public.accept_friend(uuid) from public, anon;
grant execute on function public.accept_friend(uuid) to authenticated;

create or replace function public.are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.friendships
    where status = 'accepted' and ((requester = a and addressee = b) or (requester = b and addressee = a))
  );
$$;
revoke all on function public.are_friends(uuid, uuid) from public, anon;
grant execute on function public.are_friends(uuid, uuid) to authenticated;

-- ---------- daily stats ----------
-- `day` is the study day (04:00 → 04:00 by default) as the app computes it.
create table if not exists public.daily_stats (
  user_id uuid not null default auth.uid() references public.profiles on delete cascade,
  day date not null,
  focus_ms bigint not null check (focus_ms between 0 and 86400000),
  pomodoros int not null check (pomodoros between 0 and 1000),
  score int check (score between 0 and 100),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.daily_stats enable row level security;
drop policy if exists "daily_stats: own and friends read" on public.daily_stats;
create policy "daily_stats: own and friends read" on public.daily_stats for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
drop policy if exists "daily_stats: write own" on public.daily_stats;
create policy "daily_stats: write own" on public.daily_stats for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "daily_stats: update own" on public.daily_stats;
create policy "daily_stats: update own" on public.daily_stats for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------- live status ----------
-- phase null = not studying. The app refreshes it every minute while a session
-- runs; a row older than a few minutes is shown as offline.
create table if not exists public.live_status (
  user_id uuid primary key default auth.uid() references public.profiles on delete cascade,
  phase text check (phase in ('focus', 'break', 'waiting', 'paused')),
  label text check (char_length(label) <= 200),
  ends_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.live_status enable row level security;
drop policy if exists "live_status: own and friends read" on public.live_status;
create policy "live_status: own and friends read" on public.live_status for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
drop policy if exists "live_status: write own" on public.live_status;
create policy "live_status: write own" on public.live_status for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "live_status: update own" on public.live_status;
create policy "live_status: update own" on public.live_status for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
