import React, { useEffect, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { UNDO_WINDOW_MS } from '../../utils/undoManager';

const isTypingTarget = (el) => {
    if (!el) return false;
    const tag = (el.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
};

/**
 * Bottom-of-screen bar: "✅ <action> [ เลิกทำ ] (10)".
 * Counts down 10 s, then disappears. Ctrl/Cmd+Z triggers the same undo.
 */
const UndoToast = () => {
    const { undoEntry, undoNotice, setUndoNotice, performUndo, dismissUndo, lang } = useApp();
    const [now, setNow] = useState(Date.now());

    // Tick the countdown and expire the entry
    useEffect(() => {
        if (!undoEntry) return undefined;
        setNow(Date.now());
        const timer = setInterval(() => {
            const t = Date.now();
            setNow(t);
            if (t - undoEntry.createdAt >= UNDO_WINDOW_MS) dismissUndo();
        }, 250);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [undoEntry]);

    // Ctrl+Z / Cmd+Z while the bar is visible (ignored while typing in a field)
    useEffect(() => {
        if (!undoEntry) return undefined;
        const onKey = (e) => {
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
                if (isTypingTarget(document.activeElement)) return;
                e.preventDefault();
                performUndo();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [undoEntry, performUndo]);

    // Short confirmation after an undo
    useEffect(() => {
        if (!undoNotice) return undefined;
        const t = setTimeout(() => setUndoNotice(null), 3500);
        return () => clearTimeout(t);
    }, [undoNotice, setUndoNotice]);

    if (!undoEntry && !undoNotice) return null;

    const secondsLeft = undoEntry
        ? Math.max(0, Math.ceil((UNDO_WINDOW_MS - (now - undoEntry.createdAt)) / 1000))
        : 0;
    const progress = undoEntry ? Math.max(0, 1 - (now - undoEntry.createdAt) / UNDO_WINDOW_MS) : 0;

    return (
        <div
            role="status"
            aria-live="polite"
            style={{
                position: 'fixed',
                left: '50%',
                bottom: '24px',
                transform: 'translateX(-50%)',
                zIndex: 3000,
                maxWidth: 'calc(100vw - 32px)',
                minWidth: '280px',
                background: '#0f172a',
                color: '#f8fafc',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '14px',
                boxShadow: '0 12px 32px rgba(0,0,0,0.35)',
                overflow: 'hidden',
                fontSize: '13.5px'
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 14px 12px 16px' }}>
                {undoEntry ? (
                    <>
                        <span style={{ flex: 1, fontWeight: 600, lineHeight: 1.4 }}>✅ {undoEntry.label}</span>
                        <button
                            type="button"
                            onClick={performUndo}
                            title={lang === 'TH' ? 'เลิกทำ (Ctrl+Z)' : 'Undo (Ctrl+Z)'}
                            style={{
                                background: '#a78bfa',
                                color: '#1e1b4b',
                                border: 'none',
                                borderRadius: '8px',
                                padding: '6px 14px',
                                fontWeight: 800,
                                fontSize: '13px',
                                cursor: 'pointer',
                                whiteSpace: 'nowrap'
                            }}
                        >
                            {lang === 'TH' ? 'เลิกทำ' : 'Undo'} ({secondsLeft})
                        </button>
                        <button
                            type="button"
                            onClick={dismissUndo}
                            aria-label={lang === 'TH' ? 'ปิด' : 'Close'}
                            style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '16px', padding: '2px 4px' }}
                        >
                            ×
                        </button>
                    </>
                ) : (
                    <span style={{ flex: 1, fontWeight: 600 }}>{undoNotice.text}</span>
                )}
            </div>
            {undoEntry && (
                <div style={{ height: '3px', background: 'rgba(255,255,255,0.08)' }}>
                    <div style={{ height: '100%', width: `${progress * 100}%`, background: '#a78bfa', transition: 'width 0.25s linear' }} />
                </div>
            )}
        </div>
    );
};

export default UndoToast;
