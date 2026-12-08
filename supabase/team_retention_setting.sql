-- =====================================================================
-- MC Daily Follow Up: Team-wide Recycle Bin retention setting
-- Run in: Supabase Dashboard -> SQL Editor (after retention_and_security.sql)
--
-- 1. mc_settings: one shared key/value table (all browsers read the same row)
-- 2. purge_expired_recycle_bin() now reads 'recycle_retention_days' from it
-- 3. pg_cron job re-scheduled to call it without a hard-coded number
-- Safe to run more than once.
-- =====================================================================

-- Needed for the nightly job (no-op if already enabled)
create extension if not exists pg_cron;

-- ---------------------------------------------------------------------
-- 1. Shared settings table
-- ---------------------------------------------------------------------
create table if not exists public.mc_settings (
  key         text primary key,
  value       jsonb       not null,
  updated_by  text,
  updated_at  timestamptz not null default now()
);

insert into public.mc_settings (key, value, updated_by)
values ('recycle_retention_days', '30'::jsonb, 'system')
on conflict (key) do nothing;

-- Only the allowed values can ever be stored (30 or 60 days)
alter table public.mc_settings drop constraint if exists mc_settings_retention_check;
alter table public.mc_settings add constraint mc_settings_retention_check
  check (key <> 'recycle_retention_days' or (value)::text in ('30', '60'));

-- RLS: everyone can read; the app can update existing keys only.
-- No INSERT/DELETE from the browser, so keys cannot be removed or invented.
-- NOTE: the app uses the shared anon key, so "Supervisor only" is enforced
-- in the app UI. Database-level role checks need Supabase Auth (see PART C
-- of retention_and_security.sql).
alter table public.mc_settings enable row level security;

drop policy if exists mc_settings_select on public.mc_settings;
drop policy if exists mc_settings_update on public.mc_settings;

create policy mc_settings_select on public.mc_settings
  for select to anon, authenticated using (true);

create policy mc_settings_update on public.mc_settings
  for update to anon, authenticated using (true) with check (true);

-- Realtime: other open browsers update instantly when a Supervisor changes it
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mc_settings'
  ) then
    alter publication supabase_realtime add table public.mc_settings;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. Purge function reads the shared setting when no number is passed
-- ---------------------------------------------------------------------
create or replace function public.get_recycle_retention_days()
returns int
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select (value)::text::int from public.mc_settings where key = 'recycle_retention_days'),
    30
  );
$$;

drop function if exists public.purge_expired_recycle_bin(int);

create or replace function public.purge_expired_recycle_bin(p_retention_days int default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days      int := coalesce(p_retention_days, public.get_recycle_retention_days());
  v_cutoff    timestamptz;
  v_customers int := 0;
  v_agents    int := 0;
begin
  if v_days not in (30, 60) then
    raise exception 'retention_days must be 30 or 60 (got %)', v_days;
  end if;
  v_cutoff := now() - make_interval(days => v_days);

  with del as (
    delete from public.mc_customers c
    where coalesce(
            (c.follow_up_by_month::jsonb -> '_archived' ->> 'isArchived')::boolean,
            (c.follow_up::jsonb          -> '_archived' ->> 'isArchived')::boolean,
            false
          ) = true
      and coalesce(
            (c.follow_up_by_month::jsonb -> '_archived' ->> 'archivedAt')::timestamptz,
            (c.follow_up::jsonb          -> '_archived' ->> 'archivedAt')::timestamptz
          ) < v_cutoff
    returning 1
  )
  select count(*) into v_customers from del;

  with del as (
    delete from public.mc_agents a
    where (a.permissions::jsonb ->> 'isArchived')::boolean = true
      and (a.permissions::jsonb ->> 'archivedAt')::timestamptz < v_cutoff
    returning 1
  )
  select count(*) into v_agents from del;

  if v_customers > 0 or v_agents > 0 then
    insert into public.mc_logs (tag, msg, type, operator)
    values (
      'RETENTION_PURGE',
      format('ล้างถังขยะอัตโนมัติ (ค่ากลางของทีม: เก็บ %s วัน): ลูกค้า %s รายการ, พนักงาน %s รายการ', v_days, v_customers, v_agents),
      'danger',
      'pg_cron'
    );
  end if;

  return jsonb_build_object('retention_days', v_days, 'customers', v_customers, 'agents', v_agents, 'cutoff', v_cutoff);
end;
$$;

revoke all on function public.purge_expired_recycle_bin(int) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Re-schedule: daily 03:00 Asia/Bangkok (= 20:00 UTC), no fixed number
-- ---------------------------------------------------------------------
select cron.unschedule(jobid) from cron.job where jobname = 'mc_purge_recycle_bin';
select cron.schedule('mc_purge_recycle_bin', '0 20 * * *', $$select public.purge_expired_recycle_bin();$$);

-- Check the current value:  select * from public.mc_settings;
-- Check the job:            select jobname, schedule, command from cron.job;
-- Dry run (count only, deletes nothing) with the current team value:
--   select count(*) from public.mc_customers c
--   where (c.follow_up_by_month::jsonb -> '_archived' ->> 'isArchived')::boolean
--     and (c.follow_up_by_month::jsonb -> '_archived' ->> 'archivedAt')::timestamptz
--         < now() - make_interval(days => public.get_recycle_retention_days());
