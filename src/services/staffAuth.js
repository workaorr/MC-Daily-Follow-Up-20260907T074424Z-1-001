/**
 * Staff sign-in through Supabase Auth.
 * Server side: supabase/staff_auth_setup.sql (login directory, first-time setup, lock counter)
 * and supabase/staff_auth_lockdown.sql (tables readable only by signed-in staff).
 *
 * First sign-in of a person: old 4-digit PIN once -> choose a new password (8+ chars).
 * The PIN is checked on the server, never in the browser.
 */

export const MIN_PASSWORD_LENGTH = 8;

const isMissingFunction = (error) => Boolean(error) && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || ''));

const describe = (error) => (error && (error.message || error.error_description || String(error))) || 'unknown error';

/** Names for the login screen. { ok, entries } or { ok: false, reason: 'not_installed' | 'error', message } */
export async function loadLoginDirectory(client) {
    if (!client) return { ok: false, reason: 'error', message: 'no database connection' };
    const { data, error } = await client.rpc('mc_login_directory');
    if (error) return { ok: false, reason: isMissingFunction(error) ? 'not_installed' : 'error', message: describe(error) };
    return { ok: true, entries: Array.isArray(data) ? data : [] };
}

/** The signed-in staff member, or null. Does not count as a new login. */
export async function getSignedInStaff(client) {
    if (!client) return null;
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData || !sessionData.session) return null;
    const { data, error } = await client.rpc('mc_after_login', { p_record_login: false });
    if (error || !data || !data.ok) {
        // Session exists but the person may no longer use the app (locked, removed, reset)
        if (!error) await client.auth.signOut();
        return error ? { error: describe(error) } : null;
    }
    return { agent: data.agent, userId: sessionData.session.user.id, email: sessionData.session.user.email };
}

const finishSignIn = async (client) => {
    const { data, error } = await client.rpc('mc_after_login', { p_record_login: true });
    if (error) {
        await client.auth.signOut();
        return { ok: false, reason: 'error', message: describe(error) };
    }
    if (!data || !data.ok) {
        await client.auth.signOut();
        return { ok: false, reason: (data && data.reason) || 'error' };
    }
    return { ok: true, agent: data.agent };
};

/** Normal sign-in for someone who already set a password. */
export async function signInStaff(client, entry, password) {
    const { error } = await client.auth.signInWithPassword({ email: entry.auth_email, password });
    if (error) {
        const wrong = error.code === 'invalid_credentials' || /invalid login credentials/i.test(error.message || '');
        if (!wrong) return { ok: false, reason: 'error', message: describe(error) };
        const { data } = await client.rpc('mc_report_failed_login', { p_agent_id: entry.id });
        return { ok: false, reason: 'wrong_password', failed: data && data.failed, locked: Boolean(data && data.locked) };
    }
    return finishSignIn(client);
}

/** First sign-in, step 1: is the old PIN right? */
export async function checkSetupPin(client, entry, pin) {
    const { data, error } = await client.rpc('mc_check_setup_pin', { p_agent_id: entry.id, p_pin: String(pin || '').trim() });
    if (error) return { ok: false, reason: 'error', message: describe(error) };
    return data || { ok: false, reason: 'error' };
}

/** Is "Confirm email" off? Staff addresses can't receive mail, so sign-up must not wait for it. */
export async function emailConfirmationOff(supabaseUrl, supabaseKey) {
    try {
        const res = await fetch(`${String(supabaseUrl).replace(/\/+$/, '')}/auth/v1/settings`, { headers: { apikey: supabaseKey } });
        if (!res.ok) return null;
        const json = await res.json();
        return Boolean(json.mailer_autoconfirm);
    } catch (e) {
        return null;
    }
}

/** First sign-in, step 2: create the login with the new password and attach it to the staff record. */
export async function completeSetup(client, entry, pin, newPassword) {
    if (String(newPassword || '').length < MIN_PASSWORD_LENGTH) return { ok: false, reason: 'short_password' };
    let { data, error } = await client.auth.signUp({ email: entry.auth_email, password: newPassword });
    if (error && /already registered|already exists/i.test(error.message || '')) {
        // A previous attempt created the login but didn't finish linking: continue with the same password
        const retry = await client.auth.signInWithPassword({ email: entry.auth_email, password: newPassword });
        if (retry.error) return { ok: false, reason: 'half_setup' };
        data = retry.data; error = null;
    }
    if (error) return { ok: false, reason: 'error', message: describe(error) };
    if (!data || !data.session) return { ok: false, reason: 'email_confirm_on' };

    const link = await client.rpc('mc_link_agent', { p_agent_id: entry.id, p_pin: String(pin || '').trim() });
    if (link.error || !link.data || !link.data.ok) {
        await client.auth.signOut();
        return link.error
            ? { ok: false, reason: 'error', message: describe(link.error) }
            : { ok: false, ...(link.data || {}), reason: (link.data && link.data.reason) || 'error' };
    }
    return finishSignIn(client);
}

/** Supervisor / BackOffice: temporary PIN for a staff member (new staff, forgotten password, locked). */
export async function setSetupPin(client, agentName, pin) {
    const { data, error } = await client.rpc('mc_set_setup_pin', { p_agent_name: agentName, p_new_pin: String(pin || '').trim() });
    if (error) return { ok: false, reason: isMissingFunction(error) ? 'not_installed' : 'error', message: describe(error) };
    return data || { ok: false, reason: 'error' };
}

/** Change own password (asks for the current one first). */
export async function changeOwnPassword(client, currentPassword, newPassword) {
    if (String(newPassword || '').length < MIN_PASSWORD_LENGTH) return { ok: false, reason: 'short_password' };
    const { data: sessionData } = await client.auth.getSession();
    const email = sessionData && sessionData.session && sessionData.session.user.email;
    if (!email) return { ok: false, reason: 'not_signed_in' };
    const check = await client.auth.signInWithPassword({ email, password: currentPassword });
    if (check.error) return { ok: false, reason: 'wrong_password' };
    const { error } = await client.auth.updateUser({ password: newPassword });
    if (error) return { ok: false, reason: 'error', message: describe(error) };
    return { ok: true };
}

/** Thai/English text for a failure reason. */
export function authReasonText(result, lang = 'TH') {
    const th = lang === 'TH';
    const r = (result && result.reason) || 'error';
    switch (r) {
        case 'wrong_password':
        case 'wrong_pin':
            if (result.locked) return th ? '🔒 กรอกผิดครบ 3 ครั้ง บัญชีถูกล็อกแล้ว ให้หัวหน้า (Supervisor) ตั้งรหัสชั่วคราวให้ใหม่' : '🔒 3 wrong attempts: account locked. Ask a Supervisor for a temporary PIN.';
            return th
                ? `${r === 'wrong_pin' ? 'รหัส 4 หลักเดิม' : 'รหัสผ่าน'}ไม่ถูกต้อง (ครั้งที่ ${result.failed || 1}/3)`
                : `Incorrect ${r === 'wrong_pin' ? 'PIN' : 'password'} (${result.failed || 1}/3)`;
        case 'locked': return th ? '🔒 บัญชีนี้ถูกล็อก ให้หัวหน้า (Supervisor) ตั้งรหัสชั่วคราวให้ใหม่' : '🔒 Account locked. Ask a Supervisor for a temporary PIN.';
        case 'inactive': return th ? 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อหัวหน้า' : 'This account is suspended. Contact a Supervisor.';
        case 'not_linked': return th ? 'บัญชีนี้ถูกรีเซ็ตแล้ว เลือกชื่อแล้วใช้รหัสชั่วคราวจากหัวหน้าเพื่อตั้งรหัสผ่านใหม่' : 'This login was reset. Use the temporary PIN from your Supervisor.';
        case 'already_set_up': return th ? 'บัญชีนี้ตั้งรหัสผ่านใหม่ไปแล้ว ให้ใช้รหัสผ่านใหม่เข้าสู่ระบบ' : 'Already set up: sign in with your new password.';
        case 'short_password': return th ? `รหัสผ่านใหม่ต้องยาวอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร` : `New password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
        case 'email_confirm_on': return th ? 'ระบบยังเปิด "Confirm email" อยู่ ให้หัวหน้าปิดใน Supabase (Authentication → Email) ก่อน แล้วลองใหม่' : '"Confirm email" is still on in Supabase. Ask the admin to turn it off.';
        case 'half_setup': return th ? 'เคยตั้งรหัสผ่านค้างไว้ด้วยรหัสอื่น ให้ใช้รหัสผ่านเดิมที่ตั้งไว้ หรือให้หัวหน้าตั้งรหัสชั่วคราวให้ใหม่' : 'A previous setup used a different password. Use it, or ask a Supervisor to reset.';
        case 'not_installed': return th ? 'ฐานข้อมูลยังไม่ได้ติดตั้งระบบล็อกอินใหม่ (ต้องรัน supabase/staff_auth_setup.sql)' : 'Database not set up for the new login (run supabase/staff_auth_setup.sql).';
        case 'not_allowed': return th ? 'ไม่มีสิทธิ์ทำรายการนี้' : 'Not allowed.';
        case 'bad_pin': return th ? 'รหัสชั่วคราวต้องเป็นตัวเลข 4-6 หลัก' : 'Temporary PIN must be 4-6 digits.';
        case 'self': return th ? 'รีเซ็ตบัญชีตัวเองไม่ได้ ให้ใช้เมนูเปลี่ยนรหัสผ่าน' : 'Use Change Password for your own account.';
        case 'email_mismatch':
        case 'login_already_used': return th ? 'การตั้งค่าบัญชีไม่ตรงกัน ให้หัวหน้าตั้งรหัสชั่วคราวให้ใหม่' : 'Login mismatch. Ask a Supervisor to reset.';
        default: return th ? `เข้าสู่ระบบไม่สำเร็จ: ${(result && result.message) || 'เกิดข้อผิดพลาด'}` : `Sign-in failed: ${(result && result.message) || 'error'}`;
    }
}
