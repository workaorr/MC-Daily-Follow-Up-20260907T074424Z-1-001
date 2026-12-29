-- =====================================================================
-- MC Daily Follow Up: lock the database to signed-in staff  (PART 2 of 2)
-- Run AFTER staff_auth_setup.sql, after the new app version is live,
-- and after at least one Supervisor has signed in with a new password.
-- (The first statement refuses to run otherwise.)
--
-- After this:
--   * The public key alone can no longer read or change any MC table.
--     Old browser tabs / the old app version stop working: reload.
--   * Staff who haven't moved over yet can still do it from the login
--     screen (old PIN once -> new password).
--   * PIN hashes are no longer readable by anyone through the API.
--   * Hard delete of customers: Supervisor or canPermanentDelete only
--     (plus undoing your own customer added in the last 24 hours).
--   * Staff management (mc_agents writes): Supervisor or canBackOffice.
--   * Team settings (mc_settings): Supervisor only.
-- To undo in an emergency, see the bottom of this file.
-- =====================================================================

do $$
begin
  if not exists (
    select 1 from public.mc_agents
    where role = 'SUPERVISOR' and auth_user_id is not null and coalesce(is_active, true)
  ) then
    raise exception 'ยังไม่มีหัวหน้า (Supervisor) คนไหนตั้งรหัสผ่านใหม่ในแอปเวอร์ชันใหม่ - ให้หัวหน้าเข้าสู่ระบบและตั้งรหัสผ่านใหม่ก่อน แล้วค่อยรันไฟล์นี้';
  end if;
end $$;

-- Remove every existing policy on the MC tables (old "allow all" policies included)
do $$
declare p record;
begin
  for p in
    select schemaname, tablename, policyname from pg_policies
    where schemaname = 'public' and tablename in ('mc_customers', 'mc_deposits', 'mc_logs', 'mc_agents', 'mc_settings')
  loop
    execute format('drop policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;
end $$;

alter table public.mc_customers enable row level security;
alter table public.mc_deposits  enable row level security;
alter table public.mc_logs      enable row level security;
alter table public.mc_agents    enable row level security;
alter table public.mc_settings  enable row level security;

revoke all on public.mc_customers, public.mc_deposits, public.mc_logs, public.mc_agents, public.mc_settings from anon;

-- ---------------------------------------------------------------------
-- Customers
-- ---------------------------------------------------------------------
grant select, insert, update, delete on public.mc_customers to authenticated;
create policy mc_customers_select on public.mc_customers for select to authenticated using (public.mc_is_staff());
create policy mc_customers_insert on public.mc_customers for insert to authenticated with check (public.mc_is_staff());
create policy mc_customers_update on public.mc_customers for update to authenticated using (public.mc_is_staff()) with check (public.mc_is_staff());
create policy mc_customers_delete on public.mc_customers for delete to authenticated using (
  public.mc_has_perm('canPermanentDelete')
  or (public.mc_is_staff() and created_by = public.mc_current_agent_name() and created_at > now() - interval '24 hours')
);

-- ---------------------------------------------------------------------
-- Deposits (delete = undo of an imported file)
-- ---------------------------------------------------------------------
grant select, insert, delete on public.mc_deposits to authenticated;
revoke update on public.mc_deposits from authenticated;
create policy mc_deposits_select on public.mc_deposits for select to authenticated using (public.mc_is_staff());
create policy mc_deposits_insert on public.mc_deposits for insert to authenticated with check (public.mc_is_staff());
create policy mc_deposits_delete on public.mc_deposits for delete to authenticated using (public.mc_is_staff());

-- ---------------------------------------------------------------------
-- Audit logs: read + add; delete only past the 90-day window; never edit
-- ---------------------------------------------------------------------
grant select, insert, delete on public.mc_logs to authenticated;
revoke update on public.mc_logs from authenticated;
create policy mc_logs_select on public.mc_logs for select to authenticated using (public.mc_is_staff());
create policy mc_logs_insert on public.mc_logs for insert to authenticated with check (public.mc_is_staff());
create policy mc_logs_delete_expired on public.mc_logs for delete to authenticated
  using (public.mc_is_staff() and created_at < now() - interval '90 days');

-- ---------------------------------------------------------------------
-- Staff list: everyone signed in can see it (without PIN hashes or login links);
-- only Supervisor / canBackOffice can change it. Login fields are changed only
-- through the functions in staff_auth_setup.sql.
-- ---------------------------------------------------------------------
revoke all on public.mc_agents from authenticated;
grant select (id, name, role, login_username, permissions, is_active, last_login_at) on public.mc_agents to authenticated;
grant insert (id, name, role, login_username, permissions, is_active) on public.mc_agents to authenticated;
grant update (id, name, role, login_username, permissions, is_active) on public.mc_agents to authenticated;
grant delete on public.mc_agents to authenticated;
create policy mc_agents_select on public.mc_agents for select to authenticated using (public.mc_is_staff());
create policy mc_agents_insert on public.mc_agents for insert to authenticated with check (public.mc_has_perm('canBackOffice'));
create policy mc_agents_update on public.mc_agents for update to authenticated
  using (public.mc_has_perm('canBackOffice')) with check (public.mc_has_perm('canBackOffice'));
create policy mc_agents_delete on public.mc_agents for delete to authenticated using (public.mc_has_perm('canBackOffice'));

-- ---------------------------------------------------------------------
-- Team settings
-- ---------------------------------------------------------------------
grant select, update on public.mc_settings to authenticated;
create policy mc_settings_select on public.mc_settings for select to authenticated using (public.mc_is_staff());
create policy mc_settings_update on public.mc_settings for update to authenticated
  using (public.mc_is_supervisor()) with check (public.mc_is_supervisor());

notify pgrst, 'reload schema';

-- Check (should list the policies above and nothing else):
-- select tablename, policyname, cmd from pg_policies where schemaname = 'public' and tablename like 'mc\_%' order by 1, 2;

-- ---------------------------------------------------------------------
-- EMERGENCY UNDO (only if the app is broken and you must reopen access):
-- alter table public.mc_customers disable row level security;
-- alter table public.mc_deposits  disable row level security;
-- alter table public.mc_logs      disable row level security;
-- alter table public.mc_agents    disable row level security;
-- alter table public.mc_settings  disable row level security;
-- grant all on public.mc_customers, public.mc_deposits, public.mc_logs, public.mc_agents, public.mc_settings to anon, authenticated;
-- ---------------------------------------------------------------------
