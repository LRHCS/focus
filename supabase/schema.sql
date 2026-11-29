-- Focus Social (milestones 11–12): accounts, friends, daily stats, live status,
-- study rooms.
-- Run once in Supabase → SQL Editor. Safe to re-run: it only creates what's missing.
--
-- What leaves the PC (and nothing else): per day focus minutes, pomodoros and
-- score; while a session runs, its phase, end time and label; the room you
-- host or are in.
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

-- ---------- study rooms (milestone 12) ----------
-- One row per host: opening a new room reuses it with a new code; phase null =
-- closed. The host's app writes its timer here; members' apps copy it.
-- Times are Unix ms from the host's clock.
create table if not exists public.rooms (
  host uuid primary key default auth.uid() references public.profiles on delete cascade,
  code text unique not null check (code ~ '^[A-Z0-9]{6}$'),
  focus_min int not null check (focus_min between 1 and 180),
  break_min int not null check (break_min between 1 and 60),
  label text check (char_length(label) <= 200),
  phase text check (phase in ('focus', 'break', 'waiting')),
  phase_started_at bigint,
  ends_at bigint,
  paused boolean not null default false,
  remaining_ms bigint,
  updated_at timestamptz not null default now()
);
-- Who is in which room. A person is in at most one room (primary key).
create table if not exists public.room_members (
  user_id uuid primary key default auth.uid() references public.profiles on delete cascade,
  room uuid not null references public.rooms (host) on delete cascade,
  joined_at timestamptz not null default now()
);

-- The room you're in (null if none). Security definer, so the policies below
-- can use it without reading room_members through its own policy again.
create or replace function public.my_room() returns uuid
language sql stable security definer set search_path = '' as $$
  select room from public.room_members where user_id = auth.uid();
$$;
revoke all on function public.my_room() from public, anon;
grant execute on function public.my_room() to authenticated;

alter table public.rooms enable row level security;
-- Your own room, the room you're in, and your friends' rooms (so they can join).
drop policy if exists "rooms: host, members and friends read" on public.rooms;
create policy "rooms: host, members and friends read" on public.rooms for select to authenticated
  using (host = auth.uid() or host = public.my_room() or public.are_friends(auth.uid(), host));
drop policy if exists "rooms: create own" on public.rooms;
create policy "rooms: create own" on public.rooms for insert to authenticated with check (host = auth.uid());
drop policy if exists "rooms: update own" on public.rooms;
create policy "rooms: update own" on public.rooms for update to authenticated using (host = auth.uid()) with check (host = auth.uid());

alter table public.room_members enable row level security;
drop policy if exists "room_members: same room read" on public.room_members;
create policy "room_members: same room read" on public.room_members for select to authenticated
  using (room = auth.uid() or room = public.my_room());
-- Leave yourself, or (host) clear your room. Joining goes through join_room.
drop policy if exists "room_members: leave or clear" on public.room_members;
create policy "room_members: leave or clear" on public.room_members for delete to authenticated
  using (user_id = auth.uid() or room = auth.uid());

-- Join an open room by its code (friends' rooms show the code; others get it
-- from the host). Leaves any other room. Returns the room. Only rooms whose
-- host was heard from in the last 3 minutes, and at most 20 people per room.
create or replace function public.join_room(room_code text) returns public.rooms
language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  select * into r from public.rooms
  where code = upper(room_code) and phase is not null and updated_at > now() - interval '3 minutes';
  if not found then
    raise exception 'No open room has the code %', upper(room_code);
  end if;
  -- Joins to the same room wait for each other (until this call ends), so the
  -- count below holds. An advisory lock, so the host's own updates never wait.
  perform pg_advisory_xact_lock(hashtextextended(r.host::text, 0));
  -- Not counting yourself: rejoining a full room you're already in is fine.
  if (select count(*) from public.room_members where room = r.host and user_id <> auth.uid()) >= 20 then
    raise exception 'This room is full (20 people).';
  end if;
  insert into public.room_members (user_id, room) values (auth.uid(), r.host)
    on conflict (user_id) do update set room = excluded.room, joined_at = now();
  return r;
end;
$$;
revoke all on function public.join_room(text) from public, anon;
grant execute on function public.join_room(text) to authenticated;
