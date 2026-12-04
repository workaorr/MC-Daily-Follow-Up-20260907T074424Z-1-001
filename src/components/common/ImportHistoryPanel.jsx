import React, { useEffect, useRef, useState } from 'react';
import { History, RotateCcw, FileSpreadsheet, CheckCircle2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { pushCustomerToCloud } from '../../services/supabase';
import { notify, confirmDialog } from '../../utils/notify';
import {
    loadImportBatches,
    subscribeImportBatches,
    updateImportBatch,
    isUndoableToday,
    localDayKey,
    planDepositUndo,
    planCustomerImportUndo,
    describeConflicts,
    depositSignature
} from '../../utils/importHistory';

const fmtTime = (iso) => {
    try {
        return new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
        return '';
    }
};

/**
 * "Files imported today" list with a per-file undo button.
 * kind: 'deposit' | 'customers'
 */
const ImportHistoryPanel = ({ kind, onUndone }) => {
    const {
        customers, setCustomers,
        deletedCustomers, setDeletedCustomers,
        supabaseClient, writeLog,
        activeAgentName, isSupervisor, canViewFinancials,
        lang, theme
    } = useApp();
    const isTH = lang !== 'EN';

    const [batches, setBatches] = useState(loadImportBatches);
    const [busyId, setBusyId] = useState(null);

    // Latest data for re-checking conflicts after the confirm dialog closes
    const latest = useRef({ customers, deletedCustomers });
    latest.current = { customers, deletedCustomers };

    useEffect(() => subscribeImportBatches(setBatches), []);

    const today = localDayKey();
    const list = batches.filter(b => b.kind === kind && localDayKey(b.createdAt) === today);
    if (list.length === 0) return null;

    const operator = activeAgentName || 'MC Agent';
    const canUndo = (b) => isSupervisor || b.createdBy === activeAgentName;

    const finish = (batch, summary, logMsg) => {
        updateImportBatch(batch.id, { undoneAt: new Date().toISOString(), undoneBy: operator, undoSummary: summary });
        writeLog('IMPORT_UNDO', logMsg, 'warning', operator);
        if (onUndone) onUndone(batch);
    };

    const blocked = (batch, conflicts) => {
        const detail = describeConflicts(conflicts, isTH ? 'TH' : 'EN');
        notify.warning(isTH
            ? `ย้อนการนำเข้าไฟล์ "${batch.fileName}" ไม่ได้: ทุกเคสมีการเปลี่ยนแปลงหลังนำเข้าแล้ว ระบบจะไม่เขียนทับ\n${detail}`
            : `Cannot undo "${batch.fileName}": every record changed after import.\n${detail}`, { duration: 10000 });
        writeLog('IMPORT_UNDO_BLOCKED', `⛔ ย้อนการนำเข้าไฟล์ "${batch.fileName}" ไม่สำเร็จ: ทุกเคสมีการเปลี่ยนแปลงหลังนำเข้าแล้ว`, 'warning', operator);
    };

    // ---------- Deposit file ----------
    const undoDeposit = async (batch) => {
        let plan = planDepositUndo(batch, latest.current.customers, latest.current.deletedCustomers);
        if (plan.ok.length === 0 && plan.rowsToDelete.length === 0) return blocked(batch, plan.conflicts);

        const msg = [
            isTH
                ? `ไฟล์ "${batch.fileName}" (นำเข้าเวลา ${fmtTime(batch.createdAt)} โดย ${batch.createdBy})`
                : `File "${batch.fileName}" (imported ${fmtTime(batch.createdAt)} by ${batch.createdBy})`,
            '',
            isTH ? `• ลบรายการฝากของไฟล์นี้ ${plan.rowsToDelete.length} รายการ` : `• Delete ${plan.rowsToDelete.length} deposit records from this file`,
            isTH ? `• คืนยอดฝากของลูกค้า ${plan.ok.length} คน กลับเป็นค่าก่อนนำเข้า` : `• Revert deposit totals of ${plan.ok.length} customers`
        ];
        if (plan.conflicts.length > 0) {
            msg.push('', isTH
                ? `⚠️ ข้าม ${plan.conflicts.length} เคสที่เปลี่ยนแปลงหลังนำเข้า (ไม่เขียนทับ และเก็บรายการฝากของเคสนั้นไว้):`
                : `⚠️ Skipping ${plan.conflicts.length} records changed after import (kept as is):`);
            msg.push(describeConflicts(plan.conflicts, isTH ? 'TH' : 'EN'));
        }
        const ok = await confirmDialog(msg.join('\n'), {
            title: isTH ? 'ย้อนการนำเข้าไฟล์ยอดฝาก' : 'Undo deposit file import',
            confirmText: isTH ? 'ย้อนการนำเข้า' : 'Undo import',
            danger: true
        });
        if (!ok) return;

        // Someone may have changed data while the dialog was open
        plan = planDepositUndo(batch, latest.current.customers, latest.current.deletedCustomers);
        if (plan.ok.length === 0 && plan.rowsToDelete.length === 0) return blocked(batch, plan.conflicts);

        setBusyId(batch.id);
        try {
            // 1. Remove this file's transactions from the cloud first; stop if that fails
            const ids = plan.rowsToDelete.map(r => r.id).filter(id => id !== null && id !== undefined);
            if (supabaseClient && ids.length > 0) {
                for (let i = 0; i < ids.length; i += 100) {
                    const { error } = await supabaseClient.from('mc_deposits').delete().in('id', ids.slice(i, i + 100));
                    if (error) throw error;
                }
            }

            // 2. Revert only the deposit fields of untouched customers
            const nowIso = new Date().toISOString();
            const revertById = new Map(plan.ok.map(({ change }) => [change.id, change.before]));
            const reverted = plan.ok.map(({ current, change }) => ({ ...current, ...change.before, updatedBy: operator, updatedAt: nowIso }));
            setCustomers(prev => (Array.isArray(prev) ? prev : []).map(c =>
                revertById.has(c.id) ? { ...c, ...revertById.get(c.id), updatedBy: operator, updatedAt: nowIso } : c
            ));
            if (supabaseClient) reverted.forEach(c => pushCustomerToCloud(supabaseClient, c).catch(e => console.error(e)));

            // 3. Forget "uploaded by" markers of the removed rows
            try {
                const map = JSON.parse(localStorage.getItem('mc_deposit_uploaders') || '{}');
                plan.rowsToDelete.forEach(r => { delete map[depositSignature(r)]; });
                localStorage.setItem('mc_deposit_uploaders', JSON.stringify(map));
            } catch (e) {}

            const skipped = plan.conflicts.length > 0
                ? ` · ข้าม ${plan.conflicts.length} เคสที่เปลี่ยนแปลงหลังนำเข้า (${plan.conflicts.slice(0, 5).map(c => c.label).join(', ')}${plan.conflicts.length > 5 ? ' ...' : ''})`
                : '';
            finish(batch,
                { rowsDeleted: plan.rowsToDelete.length, customersReverted: plan.ok.length, skipped: plan.conflicts.length },
                `↩️ [${operator}] ย้อนการนำเข้าไฟล์ยอดฝาก "${batch.fileName}" (นำเข้าโดย ${batch.createdBy} เวลา ${fmtTime(batch.createdAt)}) · ลบรายการฝาก ${plan.rowsToDelete.length} รายการ · คืนยอดลูกค้า ${plan.ok.length} คน${skipped}`
            );
            notify.success(isTH
                ? `ย้อนการนำเข้าไฟล์ "${batch.fileName}" แล้ว: ลบรายการฝาก ${plan.rowsToDelete.length} รายการ, คืนยอดลูกค้า ${plan.ok.length} คน${plan.conflicts.length ? `, ข้าม ${plan.conflicts.length} เคส` : ''}`
                : `Undid "${batch.fileName}": ${plan.rowsToDelete.length} records removed, ${plan.ok.length} customers reverted`, { duration: 6000 });
        } catch (err) {
            console.error('Undo deposit import failed:', err);
            notify.error(isTH
                ? `ย้อนการนำเข้าไม่สำเร็จ: ${err.message || err} (ยังไม่มีข้อมูลใดถูกเปลี่ยน)`
                : `Undo failed: ${err.message || err} (nothing was changed)`);
        } finally {
            setBusyId(null);
        }
    };

    // ---------- Customer file ----------
    const undoCustomers = async (batch) => {
        let plan = planCustomerImportUndo(batch, latest.current.customers, latest.current.deletedCustomers);
        if (plan.ok.length === 0) {
            if (plan.conflicts.length > 0) return blocked(batch, plan.conflicts);
            notify.info(isTH ? `ลูกค้าจากไฟล์ "${batch.fileName}" ถูกลบออกไปหมดแล้ว` : `Customers from "${batch.fileName}" are already removed`);
            return;
        }

        const msg = [
            isTH
                ? `ไฟล์ "${batch.fileName}" (นำเข้าเวลา ${fmtTime(batch.createdAt)} โดย ${batch.createdBy})`
                : `File "${batch.fileName}" (imported ${fmtTime(batch.createdAt)} by ${batch.createdBy})`,
            '',
            isTH
                ? `• ย้ายลูกค้า ${plan.ok.length} คนจากไฟล์นี้ไปถังขยะ (กู้คืนได้จากหน้าถังขยะ)`
                : `• Move ${plan.ok.length} customers from this file to the recycle bin (restorable)`
        ];
        if (plan.conflicts.length > 0) {
            msg.push('', isTH
                ? `⚠️ ข้าม ${plan.conflicts.length} คนที่มีการทำงานต่อแล้วหลังนำเข้า (ไม่ลบงานของคนอื่น):`
                : `⚠️ Skipping ${plan.conflicts.length} customers already worked on after import:`);
            msg.push(describeConflicts(plan.conflicts, isTH ? 'TH' : 'EN'));
        }
        const ok = await confirmDialog(msg.join('\n'), {
            title: isTH ? 'ย้อนการนำเข้าไฟล์รายชื่อลูกค้า' : 'Undo customer file import',
            confirmText: isTH ? `ย้ายไปถังขยะ ${plan.ok.length} คน` : `Move ${plan.ok.length} to bin`
        });
        if (!ok) return;

        plan = planCustomerImportUndo(batch, latest.current.customers, latest.current.deletedCustomers);
        if (plan.ok.length === 0) return blocked(batch, plan.conflicts);

        const nowIso = new Date().toISOString();
        const softDeleted = plan.ok.map(c => ({ ...c, deletedAt: nowIso, deletedBy: operator, isDeleted: true }));
        const ids = new Set(softDeleted.map(c => c.id));
        setCustomers(prev => (Array.isArray(prev) ? prev : []).filter(c => !ids.has(c.id)));
        setDeletedCustomers(prev => [...softDeleted, ...(Array.isArray(prev) ? prev.filter(p => !ids.has(p.id)) : [])]);
        if (supabaseClient) softDeleted.forEach(c => pushCustomerToCloud(supabaseClient, c).catch(e => console.error(e)));

        const skipped = plan.conflicts.length > 0
            ? ` · ข้าม ${plan.conflicts.length} คนที่มีการทำงานต่อแล้ว (${plan.conflicts.slice(0, 5).map(c => c.label).join(', ')}${plan.conflicts.length > 5 ? ' ...' : ''})`
            : '';
        finish(batch,
            { customersRemoved: softDeleted.length, skipped: plan.conflicts.length },
            `↩️ [${operator}] ย้อนการนำเข้าไฟล์ลูกค้า "${batch.fileName}" (นำเข้าโดย ${batch.createdBy} เวลา ${fmtTime(batch.createdAt)}) · ย้ายลูกค้า ${softDeleted.length} คนไปถังขยะ${skipped}`
        );
        notify.success(isTH
            ? `ย้อนการนำเข้าไฟล์ "${batch.fileName}" แล้ว: ย้ายลูกค้า ${softDeleted.length} คนไปถังขยะ${plan.conflicts.length ? `, ข้าม ${plan.conflicts.length} คน` : ''}`
            : `Undid "${batch.fileName}": ${softDeleted.length} customers moved to bin`, { duration: 6000 });
    };

    const handleUndo = (batch) => (kind === 'deposit' ? undoDeposit(batch) : undoCustomers(batch));

    const light = theme === 'light';
    return (
        <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ padding: '8px', borderRadius: '10px', background: 'rgba(168, 85, 247, 0.15)', color: '#a855f7', border: '1px solid rgba(168, 85, 247, 0.3)', display: 'flex' }}>
                    <History size={18} />
                </div>
                <div>
                    <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 800 }}>
                        {isTH ? '📂 ไฟล์ที่นำเข้าวันนี้' : '📂 Files imported today'}
                    </h3>
                    <p style={{ margin: '2px 0 0', fontSize: '11.5px', color: 'var(--text-muted)' }}>
                        {isTH
                            ? 'นำเข้าไฟล์ผิด? กดย้อนได้ทั้งไฟล์ภายในวันนี้ เคสที่มีคนแก้ต่อแล้วจะถูกข้าม ไม่เขียนทับ'
                            : 'Imported the wrong file? Undo the whole file today. Records changed afterwards are skipped.'}
                    </p>
                </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {list.map(b => {
                    const undoable = isUndoableToday(b);
                    const busy = busyId === b.id;
                    const detail = kind === 'deposit'
                        ? (isTH
                            ? `${b.count} รายการ · ลูกค้าในพอร์ต ${(b.customerChanges || []).length} คน${canViewFinancials && b.totalAmount ? ` · ฿${Number(b.totalAmount).toLocaleString()}` : ''}`
                            : `${b.count} records · ${(b.customerChanges || []).length} matched${canViewFinancials && b.totalAmount ? ` · ฿${Number(b.totalAmount).toLocaleString()}` : ''}`)
                        : (isTH ? `${b.count} คน` : `${b.count} customers`);
                    return (
                        <div
                            key={b.id}
                            style={{
                                display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap',
                                padding: '10px 14px', borderRadius: '12px',
                                background: light ? '#f8fafc' : 'rgba(255,255,255,0.03)',
                                border: light ? '1px solid #e2e8f0' : '1px solid rgba(255,255,255,0.07)',
                                opacity: b.undoneAt ? 0.7 : 1
                            }}
                        >
                            <FileSpreadsheet size={18} style={{ color: '#34d399', flexShrink: 0 }} />
                            <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                                <div style={{ fontWeight: 700, fontSize: '13px', wordBreak: 'break-all', textDecoration: b.undoneAt ? 'line-through' : 'none' }}>
                                    {b.fileName || '-'}
                                </div>
                                <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
                                    🕒 {fmtTime(b.createdAt)} · {isTH ? 'โดย' : 'by'} {b.createdBy} · {detail}
                                </div>
                            </div>
                            {b.undoneAt ? (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 700, color: '#a855f7' }}>
                                    <CheckCircle2 size={14} />
                                    {isTH ? `ย้อนแล้ว ${fmtTime(b.undoneAt)} โดย ${b.undoneBy}` : `Undone ${fmtTime(b.undoneAt)} by ${b.undoneBy}`}
                                </span>
                            ) : (
                                <button
                                    type="button"
                                    className="btn btn-secondary"
                                    disabled={!undoable || !canUndo(b) || busy || busyId !== null}
                                    title={!canUndo(b)
                                        ? (isTH ? 'ย้อนได้เฉพาะผู้นำเข้าไฟล์หรือหัวหน้างาน' : 'Only the uploader or a supervisor can undo')
                                        : (isTH ? 'ย้อนการนำเข้าไฟล์นี้ทั้งไฟล์' : 'Undo this whole file')}
                                    onClick={() => handleUndo(b)}
                                    style={{ padding: '7px 14px', fontSize: '12px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#dc2626', borderColor: 'rgba(220, 38, 38, 0.35)' }}
                                >
                                    <RotateCcw size={14} className={busy ? 'spin' : undefined} />
                                    {busy ? (isTH ? 'กำลังย้อน...' : 'Undoing...') : (isTH ? 'ย้อนการนำเข้านี้' : 'Undo this import')}
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default ImportHistoryPanel;
