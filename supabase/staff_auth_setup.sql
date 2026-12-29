-- =====================================================================
-- MC Daily Follow Up: staff login through Supabase Auth  (PART 1 of 2)
-- Run in Supabase SQL Editor. Safe to run again. Locks nothing yet.
--
-- Before running:  Authentication -> Sign In / Providers -> Email
--                  turn OFF "Confirm email" (staff logins use internal
--                  addresses that cannot receive mail) and keep
--                  "Allow new users to sign up" ON.
--
-- How staff move over: each person picks their name, types their old
-- 4-digit PIN once, then sets a new password (8+ characters). The PIN is
-- checked here on the server and then retired.
--
-- After every Supervisor has done that, run staff_auth_lockdown.sql (PART 2).
-- =====================================================================

-- Login identity per staff member
alter table public.mc_agents add column if not exists auth_user_id uuid;
alter table public.mc_agents add column if not exists auth_generation int not null default 0;
alter table public.mc_agents add column if not exists failed_logins int not null default 0;
create unique index if not exists mc_agents_auth_user_id_key on public.mc_agents (auth_user_id) where auth_user_id is not null;

-- Internal sign-in address for a staff member. ".invalid" can never receive mail.
-- A Supervisor reset bumps the generation, so the person gets a fresh login.
create or replace function public.mc_auth_email(p_agent_id int, p_generation int)
returns text language sql immutable
as $$ select format('staff%s.g%s@mc-daily.invalid', p_agent_id, p_generation) $$;

-- Old PIN check (same SHA-256 + salt the app used before; plain text for very old rows)
create or replace function public.mc_legacy_pin_ok(p_stored text, p_pin text)
returns boolean language sql immutable
as $$
  select coalesce(btrim(p_pin), '') <> '' and p_stored is not null and (
    p_stored = encode(sha256(convert_to('MC_SECURE_SALT_2026_V1#' || btrim(p_pin), 'UTF8')), 'hex')
    or (length(p_stored) < 32 and p_stored = btrim(p_pin))
  )
$$;

-- ---------------------------------------------------------------------
-- Who is calling (used by the RLS policies in PART 2)
-- ---------------------------------------------------------------------
create or replace function public.mc_current_agent_id()
returns int language sql stable security definer set search_path = public
as $$
  select a.id from public.mc_agents a
  where a.auth_user_id = auth.uid()
    and coalesce(a.is_active, true)
    and not coalesce((a.permissions ->> 'isLocked')::boolean, false)
    and not coalesce((a.permissions ->> 'isArchived')::boolean, false)
  limit 1
$$;

create or replace function public.mc_current_agent_name()
returns text language sql stable security definer set search_path = public
as $$ select a.name::text from public.mc_agents a where a.id = public.mc_current_agent_id() $$;

create or replace function public.mc_is_staff()
returns boolean language sql stable
as $$ select public.mc_current_agent_id() is not null $$;

create or replace function public.mc_is_supervisor()
returns boolean language sql stable security definer set search_path = public
as $$ select coalesce((select a.role = 'SUPERVISOR' from public.mc_agents a where a.id = public.mc_current_agent_id()), false) $$;

-- Supervisor, or the named permission flag in mc_agents.permissions
create or replace function public.mc_has_perm(p_key text)
returns boolean language sql stable security definer set search_path = public
as $$
  select coalesce((
    select a.role = 'SUPERVISOR' or coalesce((a.permissions ->> p_key)::boolean, false)
    from public.mc_agents a where a.id = public.mc_current_agent_id()
  ), false)
$$;

-- ---------------------------------------------------------------------
-- Login screen (callable before signing in)
-- ---------------------------------------------------------------------
create or replace function public.mc_login_directory()
returns table (id int, name text, role text, login_username text, is_active boolean,
               is_locked boolean, needs_setup boolean, auth_email text)
language sql stable security definer set search_path = public
as $$
  select a.id::int, a.name::text, a.role::text, a.login_username::text,
         coalesce(a.is_active, true),
         coalesce((a.permissions ->> 'isLocked')::boolean, false),
         a.auth_user_id is null,
         public.mc_auth_email(a.id::int, a.auth_generation)
  from public.mc_agents a
  where not coalesce((a.permissions ->> 'isArchived')::boolean, false)
  order by (a.role = 'SUPERVISOR') desc, a.name
$$;

-- Counts a wrong password/PIN; the 3rd one locks the account until a Supervisor resets it
create or replace function public.mc_note_failed_login(p_agent_id int)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  v_failed int;
  v_locked boolean;
  v_name text;
begin
  update public.mc_agents
     set failed_logins = failed_logins + 1,
         permissions = case when failed_logins + 1 >= 3
           then coalesce(permissions, '{}'::jsonb) || jsonb_build_object('isLocked', true, 'lockedReason', 'FAILED_ATTEMPTS_3', 'lockedAt', now())
           else permissions end
   where id = p_agent_id
     and not coalesce((permissions ->> 'isLocked')::boolean, false)
  returning failed_logins, coalesce((permissions ->> 'isLocked')::boolean, false), name
    into v_failed, v_locked, v_name;

  if v_locked then
    insert into public.mc_logs (tag, msg, type, operator)
    values ('SECURITY', format('🔒 บัญชี [%s] ถูกล็อกเนื่องจากกรอกรหัสผ่านผิดครบ 3 ครั้ง - ต้องให้หัวหน้า (Supervisor) รีเซ็ตเท่านั้น', v_name), 'danger', v_name);
  end if;
  return jsonb_build_object('failed', coalesce(v_failed, 3), 'locked', coalesce(v_locked, true));
end;
$$;

create or replace function public.mc_report_failed_login(p_agent_id int)
returns jsonb language sql security definer set search_path = public
as $$ select public.mc_note_failed_login(p_agent_id) $$;

-- Step 1 of first login: is the old PIN right? (wrong PINs count toward the lock)
create or replace function public.mc_check_setup_pin(p_agent_id int, p_pin text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  a public.mc_agents;
  v jsonb;
begin
  select * into a from public.mc_agents where id = p_agent_id for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if coalesce((a.permissions ->> 'isLocked')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'locked'); end if;
  if not coalesce(a.is_active, true) or coalesce((a.permissions ->> 'isArchived')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'inactive');
  end if;
  if a.auth_user_id is not null then return jsonb_build_object('ok', false, 'reason', 'already_set_up'); end if;
  if not public.mc_legacy_pin_ok(a.passcode, p_pin) then
    v := public.mc_note_failed_login(a.id::int);
    return jsonb_build_object('ok', false, 'reason', 'wrong_pin') || v;
  end if;
  update public.mc_agents set failed_logins = 0 where id = a.id;
  return jsonb_build_object('ok', true, 'auth_email', public.mc_auth_email(a.id::int, a.auth_generation));
end;
$$;

-- Step 2 of first login (after supabase.auth.signUp): attach the new login to the staff record
create or replace function public.mc_link_agent(p_agent_id int, p_pin text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  a public.mc_agents;
  v jsonb;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  select * into a from public.mc_agents where id = p_agent_id for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if coalesce((a.permissions ->> 'isLocked')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'locked'); end if;
  if not coalesce(a.is_active, true) or coalesce((a.permissions ->> 'isArchived')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'inactive');
  end if;
  if a.auth_user_id is not null then return jsonb_build_object('ok', false, 'reason', 'already_set_up'); end if;
  if lower(coalesce(auth.jwt() ->> 'email', '')) <> public.mc_auth_email(a.id::int, a.auth_generation) then
    return jsonb_build_object('ok', false, 'reason', 'email_mismatch');
  end if;
  if exists (select 1 from public.mc_agents where auth_user_id = auth.uid()) then
    return jsonb_build_object('ok', false, 'reason', 'login_already_used');
  end if;
  if not public.mc_legacy_pin_ok(a.passcode, p_pin) then
    v := public.mc_note_failed_login(a.id::int);
    return jsonb_build_object('ok', false, 'reason', 'wrong_pin') || v;
  end if;

  update public.mc_agents
     set auth_user_id = auth.uid(),
         failed_logins = 0,
         passcode = 'retired:' || gen_random_uuid()::text   -- the PIN no longer opens anything
   where id = a.id;

  insert into public.mc_logs (tag, msg, type, operator)
  values ('AUTH', format('🔐 [%s] ตั้งรหัสผ่านใหม่และย้ายไปใช้ระบบล็อกอิน Supabase เรียบร้อย (เลิกใช้รหัส 4 หลักเดิม)', a.name), 'success', a.name);
  return jsonb_build_object('ok', true);
end;
$$;

-- After signInWithPassword / on page load: who am I, and may I use the app?
create or replace function public.mc_after_login(p_record_login boolean default true)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  a public.mc_agents;
  v_type text;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  select * into a from public.mc_agents where auth_user_id = auth.uid();
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_linked'); end if;
  if coalesce((a.permissions ->> 'isLocked')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'locked', 'name', a.name); end if;
  if not coalesce(a.is_active, true) or coalesce((a.permissions ->> 'isArchived')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'inactive', 'name', a.name);
  end if;

  if p_record_login then
    -- last_login_at keeps whatever type the column already has (text or timestamp)
    select format_type(atttypid, atttypmod) into v_type
      from pg_attribute where attrelid = 'public.mc_agents'::regclass and attname = 'last_login_at' and not attisdropped;
    if v_type is not null then
      execute format('update public.mc_agents set last_login_at = %L::%s, failed_logins = 0 where id = $1',
                     to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM-DD"T"HH24:MI:SS'), v_type) using a.id;
    else
      update public.mc_agents set failed_logins = 0 where id = a.id;
    end if;
  end if;

  return jsonb_build_object('ok', true, 'agent', jsonb_build_object(
    'id', a.id, 'name', a.name, 'role', a.role, 'login_username', a.login_username,
    'permissions', coalesce(a.permissions, '{}'::jsonb), 'is_active', coalesce(a.is_active, true)));
end;
$$;

-- Supervisor / BackOffice: give a staff member a temporary PIN (new staff, forgotten password, locked account).
-- Their current login stops working; at next sign-in they use the PIN once and choose a new password.
create or replace function public.mc_set_setup_pin(p_agent_name text, p_new_pin text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  a public.mc_agents;
  v_me text := public.mc_current_agent_name();
begin
  if not public.mc_has_perm('canBackOffice') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if coalesce(btrim(p_new_pin), '') !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_pin');
  end if;
  select * into a from public.mc_agents where name = p_agent_name for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if a.id = public.mc_current_agent_id() then
    return jsonb_build_object('ok', false, 'reason', 'self');
  end if;

  update public.mc_agents
     set auth_user_id = null,
         auth_generation = auth_generation + 1,   -- fresh sign-in address, even after a half-finished setup
         failed_logins = 0,
         passcode = encode(sha256(convert_to('MC_SECURE_SALT_2026_V1#' || btrim(p_new_pin), 'UTF8')), 'hex'),
         is_active = true,
         permissions = coalesce(permissions, '{}'::jsonb) || '{"isLocked": false, "lockedReason": null, "lockedAt": null}'::jsonb
   where id = a.id;

  insert into public.mc_logs (tag, msg, type, operator)
  values ('AUTH', format('👑 [%s] ตั้งรหัสชั่วคราวให้ [%s] (ปลดล็อก/รีเซ็ตการเข้าสู่ระบบ) - ต้องตั้งรหัสผ่านใหม่ตอนเข้าสู่ระบบครั้งถัดไป', v_me, a.name), 'warning', v_me);
  return jsonb_build_object('ok', true);
end;
$$;

-- Lightweight call for the app's keep-alive ping (works before and after PART 2)
create or replace function public.mc_ping()
returns timestamptz language sql stable as $$ select now() $$;

-- ---------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------
revoke all on function public.mc_note_failed_login(int) from public, anon, authenticated;
revoke all on function public.mc_legacy_pin_ok(text, text) from public, anon, authenticated;

grant execute on function public.mc_login_directory() to anon, authenticated;
grant execute on function public.mc_check_setup_pin(int, text) to anon, authenticated;
grant execute on function public.mc_report_failed_login(int) to anon, authenticated;
grant execute on function public.mc_ping() to anon, authenticated;
grant execute on function public.mc_auth_email(int, int) to anon, authenticated;

revoke all on function public.mc_link_agent(int, text) from public, anon;
revoke all on function public.mc_after_login(boolean) from public, anon;
revoke all on function public.mc_set_setup_pin(text, text) from public, anon;
grant execute on function public.mc_link_agent(int, text) to authenticated;
grant execute on function public.mc_after_login(boolean) to authenticated;
grant execute on function public.mc_set_setup_pin(text, text) to authenticated;

grant execute on function public.mc_current_agent_id() to authenticated;
grant execute on function public.mc_current_agent_name() to authenticated;
grant execute on function public.mc_is_staff() to authenticated;
grant execute on function public.mc_is_supervisor() to authenticated;
grant execute on function public.mc_has_perm(text) to authenticated;

notify pgrst, 'reload schema';

-- Check: everyone still needs to set up (needs_setup = true) right after running this
-- select name, role, needs_setup, is_locked from public.mc_login_directory();
