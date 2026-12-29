// Staff Login Component (Full-page & Modal Mode)
// Sign-in goes through Supabase Auth (see src/services/staffAuth.js).
// First time per person: old 4-digit PIN once, then a new password (8+ chars).
import React, { useState, useEffect, useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import {
    loadLoginDirectory,
    signInStaff,
    checkSetupPin,
    completeSetup,
    emailConfirmationOff,
    setSetupPin,
    authReasonText,
    MIN_PASSWORD_LENGTH
} from '../../services/staffAuth';
import { notify } from '../../utils/notify';
import {
    PhoneOutgoing,
    Lock,
    LogIn,
    Eye,
    EyeOff,
    Globe,
    Sun,
    Moon,
    X,
    ShieldCheck,
    KeyRound
} from 'lucide-react';

export const LoginModal = ({ isOpen, onClose, isFullscreen = false }) => {
    const {
        activeAgentName,
        lang,
        setLang,
        theme,
        toggleTheme,
        supabaseClient,
        supabaseUrl,
        supabaseKey,
        writeLog,
        isLockedDueToInactivity,
        setIsLockedDueToInactivity,
        setIsLoginModalOpen,
        applyStaffSession,
        signOutStaff
    } = useApp();

    const th = lang === 'TH';

    // Names come from the server (mc_login_directory); nothing about PINs is sent to the browser
    const [directory, setDirectory] = useState([]);
    const [directoryState, setDirectoryState] = useState({ loading: true, error: null });
    const reloadDirectory = async () => {
        setDirectoryState({ loading: true, error: null });
        const res = await loadLoginDirectory(supabaseClient);
        if (res.ok) {
            setDirectory(res.entries);
            setDirectoryState({ loading: false, error: null });
        } else {
            setDirectoryState({ loading: false, error: res });
        }
        return res;
    };
    useEffect(() => { reloadDirectory(); }, [supabaseClient]);

    const [selectedAgentName, setSelectedAgentName] = useState(() => activeAgentName || localStorage.getItem('mc_last_selected_agent') || '');
    useEffect(() => {
        if (activeAgentName) { setSelectedAgentName(activeAgentName); return; }
        if (directory.length > 0 && !directory.some(d => d.name === selectedAgentName)) {
            const first = directory.find(d => d.is_active && !d.is_locked) || directory[0];
            setSelectedAgentName(first.name);
        }
    }, [directory, activeAgentName]);

    const matched = useMemo(() => directory.find(d => d.name === selectedAgentName) || null, [directory, selectedAgentName]);

    // step: 'password' (normal) | 'pin' (first time: old PIN) | 'newPassword' (first time: choose password)
    const [step, setStep] = useState('password');
    const [passwordInput, setPasswordInput] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [newPassword2, setNewPassword2] = useState('');
    const [verifiedPin, setVerifiedPin] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        setStep(matched && matched.needs_setup ? 'pin' : 'password');
        setPasswordInput(''); setNewPassword(''); setNewPassword2(''); setVerifiedPin('');
        if (matched && matched.is_locked) setErrorMsg(authReasonText({ reason: 'locked' }, lang));
        else setErrorMsg('');
    }, [matched && matched.name, matched && matched.needs_setup, matched && matched.is_locked]);

    // Supervisor reset (locked account / forgotten password)
    const supervisorsList = useMemo(() => directory.filter(d => d.role === 'SUPERVISOR' && !d.needs_setup && d.is_active && !d.is_locked), [directory]);
    const [showSuperUnlock, setShowSuperUnlock] = useState(false);
    const [superUnlockName, setSuperUnlockName] = useState('');
    const [superUnlockPassword, setSuperUnlockPassword] = useState('');
    const [superNewPin, setSuperNewPin] = useState('');
    const [superUnlockError, setSuperUnlockError] = useState('');
    useEffect(() => {
        if (!supervisorsList.some(s => s.name === superUnlockName) && supervisorsList.length > 0) setSuperUnlockName(supervisorsList[0].name);
    }, [supervisorsList]);
    useEffect(() => {
        setShowSuperUnlock(Boolean(matched && matched.is_locked));
        setSuperUnlockError('');
    }, [matched && matched.name, matched && matched.is_locked]);

    if (!isOpen && !isFullscreen) return null;

    const isLocked = Boolean(matched && matched.is_locked);
    const isInactive = Boolean(matched && !matched.is_active);

    // applyStaffSession needs the auth user id (it starts the data download)
    const finishWithSession = async (agent) => {
        const { data } = await supabaseClient.auth.getSession();
        localStorage.setItem('mc_last_selected_agent', agent.name);
        applyStaffSession(agent, data && data.session ? data.session.user.id : null);
        writeLog('AUTH', `เข้าสู่ระบบสำเร็จในนาม [${agent.name}] (${agent.role})`, 'success', agent.name);
        if (setIsLockedDueToInactivity) setIsLockedDueToInactivity(false);
        if (setIsLoginModalOpen) setIsLoginModalOpen(false);
        if (onClose) onClose();
    };

    const handleFailure = async (res) => {
        setErrorMsg(authReasonText(res, lang));
        if (res.locked || res.reason === 'locked' || res.reason === 'not_linked' || res.reason === 'already_set_up') await reloadDirectory();
    };

    const handleConfirmLogin = async () => {
        if (busy || !matched) return;
        if (isLocked) { setErrorMsg(authReasonText({ reason: 'locked' }, lang)); return; }
        if (isInactive) { setErrorMsg(authReasonText({ reason: 'inactive' }, lang)); return; }
        setBusy(true);
        setErrorMsg('');
        try {
            if (step === 'password') {
                if (!passwordInput) { setErrorMsg(th ? 'กรุณากรอกรหัสผ่าน' : 'Enter your password'); return; }
                const res = await signInStaff(supabaseClient, matched, passwordInput);
                if (!res.ok) { setPasswordInput(''); await handleFailure(res); return; }
                setPasswordInput('');
                await finishWithSession(res.agent);
            } else if (step === 'pin') {
                if (!passwordInput.trim()) { setErrorMsg(th ? 'กรุณากรอกรหัส 4 หลักเดิม' : 'Enter your old PIN'); return; }
                const res = await checkSetupPin(supabaseClient, matched, passwordInput);
                if (!res.ok) { setPasswordInput(''); await handleFailure(res); return; }
                setVerifiedPin(passwordInput.trim());
                setPasswordInput('');
                setStep('newPassword');
            } else {
                if (newPassword.length < MIN_PASSWORD_LENGTH) { setErrorMsg(authReasonText({ reason: 'short_password' }, lang)); return; }
                if (newPassword !== newPassword2) { setErrorMsg(th ? 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน' : 'Passwords do not match'); return; }
                if (/^\d+$/.test(newPassword)) { setErrorMsg(th ? 'รหัสผ่านใหม่ต้องมีตัวอักษรด้วย ไม่ใช่ตัวเลขล้วน' : 'Use letters too, not only digits'); return; }
                // Staff sign-in addresses can't receive mail: refuse if Supabase would wait for a confirmation email
                const confirmOff = await emailConfirmationOff(supabaseUrl, supabaseKey);
                if (confirmOff === false) { setErrorMsg(authReasonText({ reason: 'email_confirm_on' }, lang)); return; }
                const res = await completeSetup(supabaseClient, matched, verifiedPin, newPassword);
                if (!res.ok) {
                    await handleFailure(res);
                    if (res.reason === 'wrong_pin' || res.locked) setStep('pin');
                    return;
                }
                setNewPassword(''); setNewPassword2(''); setVerifiedPin('');
                notify.success(th ? `✅ ตั้งรหัสผ่านใหม่ให้ [${res.agent.name}] เรียบร้อย ครั้งต่อไปใช้รหัสผ่านนี้เข้าสู่ระบบ` : `✅ New password saved for [${res.agent.name}]`);
                await finishWithSession(res.agent);
            }
        } catch (e) {
            setErrorMsg(authReasonText({ reason: 'error', message: e.message }, lang));
        } finally {
            setBusy(false);
        }
    };

    // Supervisor signs in here, gives the locked person a temporary PIN, then signs out again
    const handleSupervisorDirectUnlock = async () => {
        if (busy) return;
        const superEntry = supervisorsList.find(s => s.name === superUnlockName);
        if (!superEntry) { setSuperUnlockError(th ? 'กรุณาเลือกบัญชีหัวหน้า' : 'Select a supervisor'); return; }
        if (!superUnlockPassword) { setSuperUnlockError(th ? 'กรุณากรอกรหัสผ่านของหัวหน้า' : 'Enter the supervisor password'); return; }
        if (!/^[0-9]{4,6}$/.test(superNewPin.trim())) { setSuperUnlockError(authReasonText({ reason: 'bad_pin' }, lang)); return; }
        setBusy(true);
        setSuperUnlockError('');
        const wasSignedInAs = activeAgentName;
        try {
            if (wasSignedInAs !== superEntry.name) {
                const login = await signInStaff(supabaseClient, superEntry, superUnlockPassword);
                if (!login.ok) { setSuperUnlockPassword(''); setSuperUnlockError(authReasonText(login, lang)); await reloadDirectory(); return; }
            }
            const res = await setSetupPin(supabaseClient, matched.name, superNewPin.trim());
            if (!res.ok) { setSuperUnlockError(authReasonText(res, lang)); return; }
            notify.success(th
                ? `✅ ปลดล็อก [${matched.name}] แล้ว รหัสชั่วคราวคือ "${superNewPin.trim()}"\nให้พนักงานเลือกชื่อ กรอกรหัสนี้ แล้วตั้งรหัสผ่านใหม่`
                : `✅ [${matched.name}] unlocked. Temporary PIN: "${superNewPin.trim()}". They will choose a new password at sign-in.`, { duration: 0 });
            setSuperUnlockPassword(''); setSuperNewPin('');
            setShowSuperUnlock(false);
            await reloadDirectory();
        } finally {
            // Don't leave the supervisor signed in on someone else's screen
            if (wasSignedInAs !== superEntry.name) await signOutStaff();
            setBusy(false);
        }
    };

    const stepTitle = step === 'pin'
        ? (th ? 'เข้าสู่ระบบครั้งแรก: กรอกรหัส 4 หลักเดิม' : 'First sign-in: enter your old PIN')
        : step === 'newPassword'
            ? (th ? `ตั้งรหัสผ่านใหม่ (อย่างน้อย ${MIN_PASSWORD_LENGTH} ตัว มีตัวอักษรด้วย)` : `Choose a new password (${MIN_PASSWORD_LENGTH}+ characters)`)
            : (th ? 'รหัสผ่าน (Password):' : 'Password:');

    const content = (
        <div style={{
            width: '100%',
            maxWidth: '440px',
            background: theme === 'light' ? '#ffffff' : 'rgba(15, 23, 42, 0.95)',
            border: theme === 'light' ? '1px solid #e2e8f0' : '1px solid rgba(168, 85, 247, 0.25)',
            borderRadius: '24px',
            padding: '32px',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.45)',
            position: 'relative'
        }}>
            {!isFullscreen && onClose && (
                <button
                    onClick={onClose}
                    style={{ position: 'absolute', top: '16px', right: '16px', background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
                >
                    <X size={20} />
                </button>
            )}

            <div style={{ textAlign: 'center', marginBottom: '24px' }}>
                <div style={{
                    width: '60px',
                    height: '60px',
                    margin: '0 auto 12px auto',
                    borderRadius: '18px',
                    background: isLockedDueToInactivity
                        ? 'linear-gradient(135deg, #f59e0b 0%, #ef4444 100%)'
                        : 'linear-gradient(135deg, #7c3aed 0%, #a855f7 50%, #ec4899 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: isLockedDueToInactivity ? '0 8px 24px rgba(239, 68, 68, 0.4)' : '0 8px 24px rgba(168, 85, 247, 0.4)',
                    color: '#ffffff'
                }}>
                    {isLockedDueToInactivity ? <Lock size={30} /> : <PhoneOutgoing size={30} />}
                </div>
                <h2 style={{ fontSize: '20px', fontWeight: 800, margin: 0, color: 'var(--text-main)' }}>
                    {isLockedDueToInactivity
                        ? (th ? '🔒 ล็อกหน้าจออัตโนมัติ' : '🔒 Session Locked')
                        : (th ? 'เข้าสู่ระบบเจ้าหน้าที่' : 'Staff Sign In')}
                </h2>
                <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
                    {isLockedDueToInactivity
                        ? (th ? 'ไม่มีการใช้งานเกิน 15 นาที กรุณากรอกรหัสผ่านเพื่อใช้งานต่อ' : 'Inactive for 15 minutes. Enter your password to continue')
                        : (th ? 'กรุณาเลือกบัญชีและกรอกรหัสผ่านเพื่อเข้าใช้งาน' : 'Select staff account and enter password')}
                </p>
            </div>

            {directoryState.error && (
                <div data-testid="login-directory-error" style={{ background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.3)', color: 'var(--text-main)', padding: '14px 16px', borderRadius: '12px', fontSize: '12.5px', textAlign: 'left', lineHeight: 1.6 }}>
                    <div style={{ color: '#ef4444', fontWeight: 700, marginBottom: '8px' }}>
                        {directoryState.error.reason === 'not_installed'
                            ? (th ? '⚠️ ยังดึงรายชื่อพนักงานไม่ได้: ฐานข้อมูลยังไม่ได้ติดตั้งระบบล็อกอินใหม่' : '⚠️ Staff list unavailable: the database is not set up for the new login yet')
                            : authReasonText(directoryState.error, lang)}
                    </div>
                    {directoryState.error.reason === 'not_installed' && (
                        <ol style={{ margin: '0 0 10px 18px', padding: 0, color: 'var(--text-muted)' }}>
                            <li>{th ? 'Supabase → Authentication → Sign In / Providers → Email: ปิด "Confirm email"' : 'Supabase → Authentication → Email: turn off "Confirm email"'}</li>
                            <li>{th ? 'Supabase → SQL Editor: รันไฟล์ supabase/staff_auth_setup.sql' : 'Supabase → SQL Editor: run supabase/staff_auth_setup.sql'}</li>
                            <li>{th ? 'กดปุ่ม "ลองใหม่" ด้านล่าง' : 'Press "Try again" below'}</li>
                        </ol>
                    )}
                    <button
                        data-testid="login-directory-retry"
                        type="button"
                        className="btn btn-secondary"
                        onClick={reloadDirectory}
                        disabled={directoryState.loading}
                        style={{ width: '100%', padding: '9px', fontSize: '13px', fontWeight: 700, borderRadius: '10px' }}
                    >
                        {directoryState.loading ? (th ? 'กำลังโหลด...' : 'Loading...') : (th ? '🔄 ลองใหม่' : '🔄 Try again')}
                    </button>
                </div>
            )}

            {!directoryState.error && directoryState.loading && directory.length === 0 && (
                <div style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: '13px', padding: '20px 0' }}>
                    {th ? 'กำลังโหลดรายชื่อพนักงาน...' : 'Loading staff list...'}
                </div>
            )}

            {errorMsg && (
                <div data-testid="login-error" style={{
                    background: 'rgba(239, 68, 68, 0.15)',
                    border: '1px solid rgba(239, 68, 68, 0.3)',
                    color: '#ef4444',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    fontSize: '12px',
                    marginBottom: '18px',
                    textAlign: 'center',
                    fontWeight: 600,
                    lineHeight: 1.5
                }}>
                    {errorMsg}
                </div>
            )}

            {/* The form only makes sense once the staff list has loaded */}
            {!directoryState.error && directory.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                    <label style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: '6px' }}>
                        {th ? 'บัญชีเจ้าหน้าที่ (Staff Account):' : 'Select Staff Account:'}
                    </label>
                    <select
                        data-testid="login-agent"
                        className="select-input"
                        value={selectedAgentName}
                        disabled={busy || directoryState.loading}
                        onChange={(e) => { setSelectedAgentName(e.target.value); setErrorMsg(''); }}
                        style={{ width: '100%', padding: '12px 14px', borderRadius: '12px', fontSize: '14px' }}
                    >
                        {directory.map(a => (
                            <option key={a.id} value={a.name}>
                                {a.is_locked ? '🔒 ' : (a.role === 'SUPERVISOR' ? '👑 ' : '👤 ')} {a.name} ({a.role}){a.is_locked ? (th ? ' - ถูกล็อก' : ' - Locked') : (a.needs_setup ? (th ? ' - ครั้งแรก' : ' - first sign-in') : '')}
                            </option>
                        ))}
                    </select>
                </div>

                {step === 'newPassword' ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        <label style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <KeyRound size={14} /> {stepTitle}
                        </label>
                        <input
                            data-testid="login-new-password"
                            type={showPassword ? 'text' : 'password'}
                            className="text-input"
                            autoComplete="new-password"
                            placeholder={th ? 'รหัสผ่านใหม่' : 'New password'}
                            value={newPassword}
                            onChange={(e) => { setNewPassword(e.target.value); setErrorMsg(''); }}
                            style={{ width: '100%', padding: '12px 14px', borderRadius: '12px', fontSize: '15px' }}
                        />
                        <input
                            data-testid="login-new-password2"
                            type={showPassword ? 'text' : 'password'}
                            className="text-input"
                            autoComplete="new-password"
                            placeholder={th ? 'พิมพ์รหัสผ่านใหม่อีกครั้ง' : 'Repeat new password'}
                            value={newPassword2}
                            onChange={(e) => { setNewPassword2(e.target.value); setErrorMsg(''); }}
                            onKeyDown={(e) => { if (e.key === 'Enter') handleConfirmLogin(); }}
                            style={{ width: '100%', padding: '12px 14px', borderRadius: '12px', fontSize: '15px' }}
                        />
                    </div>
                ) : (
                    <div>
                        <label style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: '6px' }}>
                            {stepTitle}
                        </label>
                        <div style={{ position: 'relative' }}>
                            <input
                                data-testid="login-password"
                                type={showPassword ? 'text' : 'password'}
                                className="text-input"
                                autoComplete={step === 'pin' ? 'off' : 'current-password'}
                                placeholder={isLocked
                                    ? (th ? '🔒 บัญชีถูกล็อก (กรุณาให้หัวหน้าปลดล็อก)' : '🔒 Account is locked')
                                    : step === 'pin'
                                        ? (th ? 'รหัส 4 หลักเดิม (ใช้ครั้งเดียว)' : 'Old PIN (used once)')
                                        : (th ? 'กรอกรหัสผ่าน...' : 'Enter password...')}
                                value={passwordInput}
                                onChange={(e) => { setPasswordInput(e.target.value); setErrorMsg(''); }}
                                onKeyDown={(e) => { if (e.key === 'Enter') handleConfirmLogin(); }}
                                disabled={isLocked || busy}
                                style={{
                                    width: '100%',
                                    padding: '12px 42px 12px 14px',
                                    borderRadius: '12px',
                                    fontSize: '15px',
                                    opacity: isLocked ? 0.6 : 1,
                                    cursor: isLocked ? 'not-allowed' : 'text'
                                }}
                            />
                            <button
                                type="button"
                                onClick={() => setShowPassword(!showPassword)}
                                disabled={isLocked}
                                style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'var(--text-muted)', cursor: isLocked ? 'not-allowed' : 'pointer' }}
                            >
                                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                            </button>
                        </div>
                        {step === 'pin' && (
                            <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.5 }}>
                                {th ? 'ระบบเปลี่ยนเป็นรหัสผ่านแบบใหม่ ใช้รหัส 4 หลักเดิม (หรือรหัสชั่วคราวจากหัวหน้า) ครั้งเดียว แล้วตั้งรหัสผ่านใหม่' : 'Use your old PIN (or the temporary PIN from your Supervisor) once, then choose a new password.'}
                            </div>
                        )}
                    </div>
                )}

                <button
                    data-testid="login-submit"
                    className="btn btn-primary"
                    onClick={handleConfirmLogin}
                    disabled={isLocked || busy || !matched}
                    style={{
                        padding: '13px',
                        fontSize: '15px',
                        fontWeight: 700,
                        borderRadius: '14px',
                        marginTop: '10px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '8px',
                        background: (isLocked || busy) ? 'rgba(100, 116, 139, 0.4)' : 'linear-gradient(135deg, #7c3aed 0%, #a855f7 100%)',
                        cursor: (isLocked || busy) ? 'not-allowed' : 'pointer'
                    }}
                >
                    {isLocked ? <Lock size={17} /> : <LogIn size={17} />}
                    {isLocked
                        ? (th ? '🔒 บัญชีถูกล็อก (ให้หัวหน้าปลดล็อก)' : '🔒 Account Locked (Contact Supervisor)')
                        : busy
                            ? (th ? 'กำลังตรวจสอบ...' : 'Checking...')
                            : step === 'pin'
                                ? (th ? 'ถัดไป' : 'Next')
                                : step === 'newPassword'
                                    ? (th ? 'บันทึกรหัสผ่านใหม่และเข้าสู่ระบบ' : 'Save password and sign in')
                                    : (th ? 'เข้าสู่ระบบ (Sign In)' : 'Sign In')}
                </button>

                {step === 'newPassword' && (
                    <button type="button" onClick={() => { setStep('pin'); setVerifiedPin(''); setErrorMsg(''); }}
                        style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: '12px', cursor: 'pointer', textDecoration: 'underline' }}>
                        {th ? 'ย้อนกลับ' : 'Back'}
                    </button>
                )}

                {/* Supervisor reset box for a locked account */}
                {isLocked && (
                    <div style={{
                        marginTop: '12px',
                        padding: '14px',
                        borderRadius: '16px',
                        background: theme === 'light' ? '#fffbeb' : 'rgba(245, 158, 11, 0.1)',
                        border: '1px solid rgba(245, 158, 11, 0.35)',
                        boxShadow: '0 4px 14px rgba(245, 158, 11, 0.15)'
                    }}>
                        {!showSuperUnlock ? (
                            <button
                                type="button"
                                className="btn btn-secondary"
                                onClick={() => setShowSuperUnlock(true)}
                                style={{ width: '100%', padding: '10px 14px', fontSize: '13px', fontWeight: 700, borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', background: theme === 'light' ? '#ffffff' : 'rgba(245, 158, 11, 0.2)', color: '#d97706', border: '1px solid rgba(245, 158, 11, 0.4)', cursor: 'pointer' }}
                            >
                                <span>👑</span>
                                <span>{th ? 'หัวหน้าปลดล็อกให้ตรงนี้ (Supervisor Unlock)' : 'Supervisor Unlock Here'}</span>
                            </button>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', textAlign: 'left' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <span style={{ fontSize: '13px', fontWeight: 800, color: '#d97706', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <ShieldCheck size={16} />
                                        {th ? '👑 ปลดล็อกโดยหัวหน้างาน' : '👑 Supervisor Direct Unlock'}
                                    </span>
                                    <button type="button" onClick={() => { setShowSuperUnlock(false); setSuperUnlockError(''); }} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '2px' }}>
                                        <X size={16} />
                                    </button>
                                </div>

                                {supervisorsList.length === 0 && (
                                    <div style={{ color: '#d97706', fontSize: '11.5px', fontWeight: 600 }}>
                                        {th ? 'ยังไม่มีหัวหน้าที่ตั้งรหัสผ่านใหม่แล้ว ให้หัวหน้าเข้าสู่ระบบครั้งแรกก่อน' : 'No supervisor has set a new password yet.'}
                                    </div>
                                )}

                                {superUnlockError && (
                                    <div data-testid="unlock-error" style={{ color: '#ef4444', fontSize: '11.5px', fontWeight: 700, padding: '4px 0' }}>
                                        ⚠️ {superUnlockError}
                                    </div>
                                )}

                                <div>
                                    <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                                        {th ? 'เลือกบัญชีหัวหน้า (Supervisor):' : 'Select Supervisor:'}
                                    </label>
                                    <select className="select-input" value={superUnlockName} onChange={(e) => setSuperUnlockName(e.target.value)} style={{ width: '100%', padding: '8px 10px', fontSize: '13px', borderRadius: '8px' }}>
                                        {supervisorsList.map(s => (<option key={s.id} value={s.name}>👑 {s.name}</option>))}
                                    </select>
                                </div>

                                <div>
                                    <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                                        {th ? 'รหัสผ่านของหัวหน้า:' : 'Supervisor Password:'}
                                    </label>
                                    <input data-testid="unlock-super-password" type="password" className="text-input" autoComplete="off"
                                        placeholder={th ? 'กรอกรหัสผ่านหัวหน้า...' : 'Supervisor password...'}
                                        value={superUnlockPassword} onChange={(e) => setSuperUnlockPassword(e.target.value)}
                                        style={{ width: '100%', padding: '8px 12px', fontSize: '13px', borderRadius: '8px' }} />
                                </div>

                                <div>
                                    <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                                        {th ? `รหัสชั่วคราวให้ [${selectedAgentName}] (ตัวเลข 4-6 หลัก):` : 'Temporary PIN (4-6 digits):'}
                                    </label>
                                    <input data-testid="unlock-new-pin" type="text" inputMode="numeric" className="text-input" autoComplete="off"
                                        placeholder={th ? 'เช่น 4821' : 'e.g. 4821'}
                                        value={superNewPin} onChange={(e) => setSuperNewPin(e.target.value)}
                                        style={{ width: '100%', padding: '8px 12px', fontSize: '13px', borderRadius: '8px', fontWeight: 700, letterSpacing: '2px' }} />
                                </div>

                                <button
                                    data-testid="unlock-submit"
                                    type="button"
                                    className="btn btn-primary"
                                    onClick={handleSupervisorDirectUnlock}
                                    disabled={busy || supervisorsList.length === 0}
                                    style={{ padding: '10px', fontSize: '13px', fontWeight: 700, borderRadius: '10px', marginTop: '6px', background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)', color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', cursor: 'pointer' }}
                                >
                                    <ShieldCheck size={15} />
                                    <span>{th ? 'ยืนยันปลดล็อกและตั้งรหัสชั่วคราว' : 'Unlock & set temporary PIN'}</span>
                                </button>
                            </div>
                        )}
                    </div>
                )}

                {isLocked && supervisorsList.length > 0 && (
                    <button
                        type="button"
                        onClick={() => { setSelectedAgentName(supervisorsList[0].name); setErrorMsg(''); setShowSuperUnlock(false); }}
                        style={{ background: 'none', border: 'none', color: '#a855f7', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer', textDecoration: 'underline', marginTop: '4px', textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}
                    >
                        <span>👑</span>
                        <span>{th ? `สลับไปเข้าสู่ระบบด้วยบัญชีหัวหน้า [${supervisorsList[0].name}]` : `Switch to Supervisor [${supervisorsList[0].name}]`}</span>
                    </button>
                )}
            </div>
            )}
        </div>
    );

    if (isFullscreen) {
        return (
            <div className="login-fullscreen-page" style={{
                position: 'fixed',
                inset: 0,
                width: '100vw',
                height: '100vh',
                minHeight: '100vh',
                zIndex: 99999,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '24px',
                boxSizing: 'border-box',
                background: theme === 'light'
                    ? 'linear-gradient(135deg, #f8fafc 0%, #e2e8f0 50%, #cbd5e1 100%)'
                    : 'radial-gradient(circle at 50% 25%, #1e1b4b 0%, #0b0f19 50%, #030712 100%)',
                color: 'var(--text-main)',
                fontFamily: "'Outfit', 'Prompt', sans-serif"
            }}>
                <div style={{ position: 'absolute', top: '24px', right: '28px', display: 'flex', gap: '10px' }}>
                    <button
                        className="btn btn-secondary"
                        onClick={() => setLang(lang === 'TH' ? 'EN' : 'TH')}
                        style={{ padding: '7px 14px', fontSize: '12px', fontWeight: 700, borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}
                    >
                        <Globe size={14} />
                        {lang === 'TH' ? 'ภาษาไทย (TH)' : 'English (EN)'}
                    </button>
                    <button
                        className="btn btn-secondary"
                        onClick={toggleTheme}
                        style={{ padding: '7px 12px', fontSize: '12px', borderRadius: '10px', display: 'flex', alignItems: 'center' }}
                    >
                        {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
                    </button>
                </div>

                <div style={{ textAlign: 'center', marginBottom: '28px' }}>
                    <h1 style={{
                        fontSize: '32px',
                        fontWeight: 800,
                        margin: 0,
                        letterSpacing: '-0.5px',
                        background: theme === 'light' ? 'none' : 'linear-gradient(135deg, #ffffff 30%, #c084fc 100%)',
                        WebkitBackgroundClip: theme === 'light' ? 'unset' : 'text',
                        WebkitTextFillColor: theme === 'light' ? '#0f172a' : 'transparent',
                        color: theme === 'light' ? '#0f172a' : '#ffffff'
                    }}>
                        MC Daily Follow Up
                    </h1>
                    <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginTop: '6px', fontWeight: 500 }}>
                        {lang === 'TH' ? 'ระบบติดตามและบริหารงานลูกค้า MC (MC Daily Follow Up System)' : 'MC Daily Follow Up System'}
                    </p>
                </div>

                {content}

                <div style={{ marginTop: '32px', fontSize: '11px', color: 'var(--text-muted)', textAlign: 'center', opacity: 0.7 }}>
                    MC Daily Follow Up • Secure Operations Gateway • {new Date().getFullYear()}
                </div>
            </div>
        );
    }

    return (
        <div 
            className="modal-backdrop" 
            onClick={onClose} 
            style={{ 
                position: 'fixed',
                inset: 0,
                zIndex: 99999,
                backgroundColor: 'rgba(0, 0, 0, 0.75)',
                backdropFilter: 'blur(8px)',
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center',
                padding: '16px'
            }}
        >
            <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '440px' }}>
                {content}
            </div>
        </div>
    );
};
