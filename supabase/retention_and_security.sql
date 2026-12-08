-- =====================================================================
-- MC Daily Follow Up: Data Retention (pg_cron) + Security hardening (RLS)
-- Run in: Supabase Dashboard -> SQL Editor.  Review before running.
--
-- PART A  (safe to run now)      : purge functions + daily pg_cron jobs
-- PART B  (safe to run now)      : make mc_logs tamper-proof (no UPDATE)
-- PART C  (template, NOT active) : real per-role RLS. Needs Supabase Auth.
-- =====================================================================


-- =====================================================================
-- PART A: Retention purge functions + schedule
-- =====================================================================

-- Requires the pg_cron extension (Dashboard -> Database -> Extensions -> pg_cron)
create extension if not exists pg_cron;

-- Speeds up the 90-day log purge
create index if not exists mc_logs_created_at_idx on public.mc_logs (created_at);

-- ---------------------------------------------------------------------
-- A1. Purge Recycle Bin items older than p_retention_days (30 or 60)
--     Soft-delete marker written by the app:
--       mc_customers.follow_up(_by_month)._archived = {isArchived, archivedAt, archivedBy}
--       mc_agents.permissions = {..., isArchived, archivedAt, archivedBy}
--     Rows without an archivedAt timestamp are never purged.
-- ---------------------------------------------------------------------
create or replace function public.purge_expired_recycle_bin(p_retention_days int default 30)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cutoff    timestamptz := now() - make_interval(days => p_retention_days);
  v_customers int := 0;
  v_agents    int := 0;
begin
  if p_retention_days not in (30, 60) then
    raise exception 'retention_days must be 30 or 60 (got %)', p_retention_days;
  end if;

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
      format('ล้างถังขยะอัตโนมัติ (เกิน %s วัน): ลูกค้า %s รายการ, พนักงาน %s รายการ', p_retention_days, v_customers, v_agents),
      'danger',
      'pg_cron'
    );
  end if;

  return jsonb_build_object('customers', v_customers, 'agents', v_agents, 'cutoff', v_cutoff);
end;
$$;

-- ---------------------------------------------------------------------
-- A2. Purge audit logs older than p_days (default 90)
-- ---------------------------------------------------------------------
create or replace function public.purge_old_audit_logs(p_days int default 90)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int := 0;
begin
  if p_days < 90 then
    raise exception 'Audit logs must be kept at least 90 days (got %)', p_days;
  end if;

  with del as (
    delete from public.mc_logs
    where created_at < now() - make_interval(days => p_days)
    returning 1
  )
  select count(*) into v_deleted from del;

  if v_deleted > 0 then
    insert into public.mc_logs (tag, msg, type, operator)
    values ('LOG_PURGE', format('ล้าง Audit Logs อัตโนมัติที่เก่ากว่า %s วัน จำนวน %s รายการ', p_days, v_deleted), 'danger', 'pg_cron');
  end if;

  return v_deleted;
end;
$$;

-- Only the server (cron / service role) may call the purge functions directly
revoke all on function public.purge_expired_recycle_bin(int) from public, anon, authenticated;
revoke all on function public.purge_old_audit_logs(int)      from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- A3. Schedule daily at 03:00 Asia/Bangkok (= 20:00 UTC)
--     The recycle-bin job is replaced by team_retention_setting.sql,
--     which reads the team-wide value (30/60) from public.mc_settings.
-- ---------------------------------------------------------------------
select cron.unschedule(jobid) from cron.job
where jobname in ('mc_purge_recycle_bin', 'mc_purge_audit_logs');

select cron.schedule('mc_purge_recycle_bin', '0 20 * * *', $$select public.purge_expired_recycle_bin(30);$$);
select cron.schedule('mc_purge_audit_logs',  '5 20 * * *', $$select public.purge_old_audit_logs(90);$$);

-- Check:   select * from cron.job;
-- History: select * from cron.job_run_details order by start_time desc limit 20;
-- Dry run (count only, deletes nothing):
--   select count(*) from public.mc_logs where created_at < now() - interval '90 days';


-- =====================================================================
-- PART B: Make audit logs tamper-proof (no UPDATE from the browser)
-- The app only INSERTs/SELECTs logs and DELETEs them via the 90-day purge
-- button, so blocking UPDATE does not break anything.
-- If mc_logs already has RLS policies, review them before running this.
-- =====================================================================

alter table public.mc_logs enable row level security;

drop policy if exists mc_logs_select on public.mc_logs;
drop policy if exists mc_logs_insert on public.mc_logs;
drop policy if exists mc_logs_delete_expired on public.mc_logs;

create policy mc_logs_select on public.mc_logs
  for select to anon, authenticated using (true);

create policy mc_logs_insert on public.mc_logs
  for insert to anon, authenticated with check (true);

-- DELETE is only allowed for rows already past the 90-day window
create policy mc_logs_delete_expired on public.mc_logs
  for delete to anon, authenticated
  using (created_at < now() - interval '90 days');

-- (no UPDATE policy => UPDATE is denied for anon/authenticated)


-- =====================================================================
-- PART C: Per-role RLS (TEMPLATE, commented out)
--
-- Why it's commented out: the app logs in with its own passcode check
-- against mc_agents and talks to Supabase with the shared anon key.
-- Supabase therefore can't tell which staff member sent a request, so
-- canExport / canViewFinancials / canPermanentDelete can only be enforced
-- in the browser today.
--
-- To enforce them in the database:
--   1. Move staff login to Supabase Auth (email/password or custom JWT)
--   2. Put the staff permissions in the JWT app_metadata, e.g.
--        {"role":"SUPERVISOR","canPermanentDelete":true,"canViewFinancials":true}
--   3. Enable the policies below.
-- =====================================================================

-- create or replace function public.jwt_perm(p_key text)
-- returns boolean language sql stable as $$
--   select coalesce((auth.jwt() -> 'app_metadata' ->> p_key)::boolean, false)
--       or coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'SUPERVISOR'
-- $$;
--
-- alter table public.mc_customers enable row level security;
--
-- create policy mc_customers_rw on public.mc_customers
--   for select to authenticated using (true);
-- create policy mc_customers_insert on public.mc_customers
--   for insert to authenticated with check (true);
-- create policy mc_customers_update on public.mc_customers
--   for update to authenticated using (true) with check (true);
-- -- Hard delete only with canPermanentDelete
-- create policy mc_customers_delete on public.mc_customers
--   for delete to authenticated using (public.jwt_perm('canPermanentDelete'));
--
-- alter table public.mc_agents enable row level security;
-- create policy mc_agents_select on public.mc_agents
--   for select to authenticated using (true);
-- create policy mc_agents_write on public.mc_agents
--   for all to authenticated
--   using (public.jwt_perm('canBackOffice')) with check (public.jwt_perm('canBackOffice'));
--
-- -- Financial columns: hide total_deposit / returned_deposit_amount from users
-- -- without canViewFinancials by reading through a view instead of the table:
-- create or replace view public.mc_customers_secure with (security_invoker = on) as
--   select c.*,
--          case when public.jwt_perm('canViewFinancials') then c.total_deposit end            as total_deposit_visible,
--          case when public.jwt_perm('canViewFinancials') then c.returned_deposit_amount end  as returned_deposit_visible
--   from public.mc_customers c;
