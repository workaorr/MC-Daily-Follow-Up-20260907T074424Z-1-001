import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle, X } from 'lucide-react';
import Button from './Button';
import { subscribeNotify, dismissToast } from '../../utils/notify';
import { useApp } from '../../context/AppContext';

const STYLE = {
    success: { icon: CheckCircle2, accent: '#22c55e' },
    error: { icon: XCircle, accent: '#ef4444' },
    warning: { icon: AlertTriangle, accent: '#f59e0b' },
    info: { icon: Info, accent: '#3b82f6' }
};

/**
 * Renders toasts (top-right, auto-hide) and the in-app confirm dialog
 * driven by utils/notify.js. Mounted once at the app root.
 */
const NotifyHost = () => {
    const { lang } = useApp();
    const [state, setState] = useState({ toasts: [], dialog: null });

    useEffect(() => subscribeNotify(setState), []);

    const { toasts, dialog } = state;

    // Keyboard: Esc = cancel, Enter = confirm. Captured first so modals underneath don't also react.
    useEffect(() => {
        if (!dialog) return undefined;
        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopImmediatePropagation();
                dialog.resolve(false);
            } else if (e.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON') {
                e.preventDefault();
                e.stopImmediatePropagation();
                dialog.resolve(true);
            }
        };
        window.addEventListener('keydown', onKey, true);
        // Dangerous actions focus "Cancel" so a stray Enter doesn't delete anything
        const target = document.querySelector(`[data-notify-btn="${dialog.danger ? 'cancel' : 'confirm'}"]`);
        target?.focus();
        return () => window.removeEventListener('keydown', onKey, true);
    }, [dialog]);

    const isTH = lang !== 'EN';

    return (
        <>
            {toasts.length > 0 && (
                <div
                    role="status"
                    aria-live="polite"
                    style={{
                        position: 'fixed',
                        top: '76px',
                        right: '16px',
                        zIndex: 5100,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        width: 'min(380px, calc(100vw - 32px))',
                        pointerEvents: 'none'
                    }}
                >
                    {toasts.map((t) => {
                        const { icon: Icon, accent } = STYLE[t.type] || STYLE.info;
                        return (
                            <div
                                key={t.id}
                                style={{
                                    pointerEvents: 'auto',
                                    display: 'flex',
                                    alignItems: 'flex-start',
                                    gap: '10px',
                                    background: '#0f172a',
                                    color: '#f8fafc',
                                    border: '1px solid rgba(255,255,255,0.12)',
                                    borderLeft: `4px solid ${accent}`,
                                    borderRadius: '12px',
                                    padding: '11px 10px 11px 12px',
                                    boxShadow: '0 12px 28px rgba(0,0,0,0.3)',
                                    fontSize: '13.5px',
                                    lineHeight: 1.5,
                                    animation: 'fadeIn 0.18s ease-out'
                                }}
                            >
                                <Icon size={18} style={{ color: accent, flexShrink: 0, marginTop: '1px' }} />
                                <span style={{ flex: 1, fontWeight: 600, whiteSpace: 'pre-line', wordBreak: 'break-word' }}>{t.text}</span>
                                <button
                                    type="button"
                                    onClick={() => dismissToast(t.id)}
                                    aria-label={isTH ? 'ปิด' : 'Close'}
                                    style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '0 2px', display: 'flex' }}
                                >
                                    <X size={16} />
                                </button>
                            </div>
                        );
                    })}
                </div>
            )}

            {dialog && (
                <div
                    className="modal-overlay"
                    style={{ zIndex: 5000 }}
                    onClick={(e) => { if (e.target === e.currentTarget) dialog.resolve(false); }}
                >
                    <div
                        className="modal-card"
                        role="alertdialog"
                        aria-modal="true"
                        style={{ maxWidth: '440px', width: '100%', animation: 'fadeIn 0.15s ease-out' }}
                    >
                        <div style={{ display: 'flex', gap: '12px', padding: '22px 24px 8px' }}>
                            <AlertTriangle size={22} style={{ color: dialog.danger ? '#ef4444' : '#f59e0b', flexShrink: 0, marginTop: '2px' }} />
                            <div style={{ flex: 1 }}>
                                <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text-main)', marginBottom: '6px' }}>
                                    {dialog.title || (dialog.danger
                                        ? (isTH ? 'ยืนยันการดำเนินการ (ย้อนกลับไม่ได้)' : 'Confirm (cannot be undone)')
                                        : (isTH ? 'ยืนยันการดำเนินการ' : 'Please confirm'))}
                                </div>
                                <div style={{ fontSize: '14px', lineHeight: 1.6, color: 'var(--text-main)', whiteSpace: 'pre-line', wordBreak: 'break-word', maxHeight: '50vh', overflowY: 'auto' }}>
                                    {dialog.text}
                                </div>
                            </div>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', padding: '16px 24px 20px' }}>
                            <Button variant="secondary" data-notify-btn="cancel" onClick={() => dialog.resolve(false)}>
                                {dialog.cancelText || (isTH ? 'ยกเลิก' : 'Cancel')}
                            </Button>
                            <Button
                                variant={dialog.danger ? 'danger' : 'primary'}
                                data-notify-btn="confirm"
                                onClick={() => dialog.resolve(true)}
                                style={dialog.danger ? { background: '#dc2626', borderColor: '#dc2626', color: '#fff' } : undefined}
                            >
                                {dialog.confirmText || (isTH ? 'ยืนยัน' : 'Confirm')}
                            </Button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
};

export default NotifyHost;
