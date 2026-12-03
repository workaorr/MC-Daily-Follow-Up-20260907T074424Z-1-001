/**
 * Central, non-blocking replacement for window.alert / window.confirm.
 *
 *   notify('✅ บันทึกแล้ว')            → toast, type guessed from the leading emoji
 *   notify.success / .error / .warning / .info(msg)
 *   if (!(await confirmDialog(msg))) return;   → in-app confirm modal (Promise<boolean>)
 *
 * Works from components and plain utils alike; <NotifyHost /> renders the UI.
 */

const listeners = new Set();
let toasts = [];
let dialog = null;
let seq = 0;

const emit = () => listeners.forEach((fn) => fn({ toasts, dialog }));

export const subscribeNotify = (fn) => {
    listeners.add(fn);
    fn({ toasts, dialog });
    return () => listeners.delete(fn);
};

const DURATION = { success: 3000, info: 4000, warning: 6000, error: 0 }; // 0 = stays until closed

const guessType = (msg) => {
    const s = String(msg || '').trim();
    if (/^(❌|🚫)/.test(s) || /ผิดพลาด|ไม่สำเร็จ|error|failed/i.test(s)) return 'error';
    if (/^(⚠️|⛔|⚠)/.test(s)) return 'warning';
    if (/^(✅|🎉)/.test(s)) return 'success';
    if (/ไม่พบ|ไม่มี|กรุณา|ต้อง|ซ้ำ|มีอยู่แล้ว|ไม่ถูกต้อง|invalid|cannot|must|already|no /i.test(s)) return 'warning';
    if (/สำเร็จ|เรียบร้อย|success|copied/i.test(s)) return 'success';
    return 'info';
};

// Strip a leading status emoji: the toast already shows its own icon
const cleanText = (msg) => String(msg ?? '').replace(/^\s*(✅|❌|⚠️|⚠|⛔|🚫|🎉)\s*/u, '');

export const dismissToast = (id) => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
};

const push = (type, msg, opts = {}) => {
    const id = ++seq;
    const duration = opts.duration ?? DURATION[type];
    const text = cleanText(msg);
    // Same message again (e.g. clicking a failing button twice) replaces the old one instead of stacking
    toasts = [...toasts.filter((t) => !(t.type === type && t.text === text)), { id, type, text }].slice(-5);
    emit();
    if (duration > 0) setTimeout(() => dismissToast(id), duration);
    return id;
};

export function notify(msg, opts) {
    return push(opts?.type || guessType(msg), msg, opts);
}
notify.success = (msg, opts) => push('success', msg, opts);
notify.error = (msg, opts) => push('error', msg, opts);
notify.warning = (msg, opts) => push('warning', msg, opts);
notify.info = (msg, opts) => push('info', msg, opts);

const DANGER_RE = /ถาวร|ย้อนกลับไม่ได้|ไม่สามารถ(ย้อนกลับ|กู้คืน)|แทนที่ข้อมูลเดิม|permanent|cannot be undone|overwrite/i;

/**
 * In-app confirm. Resolves true on confirm, false on cancel / Esc / backdrop.
 * opts: { title, confirmText, cancelText, danger }
 */
export function confirmDialog(message, opts = {}) {
    return new Promise((resolve) => {
        // A newer dialog replaces an unanswered one (treated as cancel)
        if (dialog) dialog.resolve(false);
        const text = String(message ?? '');
        let settled = false;
        dialog = {
            id: ++seq,
            text: cleanText(text),
            title: opts.title,
            confirmText: opts.confirmText,
            cancelText: opts.cancelText,
            danger: opts.danger ?? DANGER_RE.test(text),
            resolve: (value) => {
                if (settled) return;
                settled = true;
                dialog = null;
                emit();
                resolve(value);
            }
        };
        emit();
    });
}
