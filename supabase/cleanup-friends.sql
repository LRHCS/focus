-- Focus Social: remove the friends / ranking / live status / study rooms tables
-- (milestones 11–12), which the app no longer uses. Run once in Supabase →
-- SQL Editor, when you're ready. Accounts (auth.users) are not touched.
-- This permanently deletes what's in these tables.

drop function if exists public.join_room(text);
drop function if exists public.my_room();
drop table if exists public.room_members;
drop table if exists public.rooms;
drop table if exists public.live_status;
drop table if exists public.daily_stats;
drop function if exists public.accept_friend(uuid);
drop function if exists public.are_friends(uuid, uuid);
drop table if exists public.friendships;
drop table if exists public.profiles;
