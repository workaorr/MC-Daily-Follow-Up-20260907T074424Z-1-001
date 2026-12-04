/**
 * Import batches: one record per file import, so a whole file can be undone the same day.
 *
 * deposit batch:   { kind:'deposit', depositRows:[{id, username, amount, deposit_date}],
 *                    customerChanges:[{id, username, label, before:{...}, after:{...}}] }
 * customers batch: { kind:'customers', createdCustomers:[{id, username, label, fingerprint}] }
 *
 * Undo only touches what is still exactly as the import left it; anything changed
 * afterwards (by anyone) is skipped and reported, never overwritten.
 */

const KEY = 'mc_import_batches';
const MAX_BATCHES = 20;
const EVENT = 'mc-import-batches-changed';

const norm = (u) => String(u ?? '').trim().toLowerCase();
const str = (v) => String(v ?? '').trim();
const num = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;

export const localDayKey = (d = new Date()) => {
    const x = new Date(d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

export const isUndoableToday = (batch) => Boolean(batch) && !batch.undoneAt && localDayKey(batch.createdAt) === localDayKey();

export const loadImportBatches = () => {
    try {
        const arr = JSON.parse(localStorage.getItem(KEY) || '[]');
        return Array.isArray(arr) ? arr : [];
    } catch (e) {
        return [];
    }
};

const saveImportBatches = (list) => {
    // Keep today's batches only (older ones can no longer be undone)
    const today = localDayKey();
    const kept = list.filter(b => localDayKey(b.createdAt) === today).slice(0, MAX_BATCHES);
    try {
        localStorage.setItem(KEY, JSON.stringify(kept));
    } catch (e) {
        console.warn('Cannot save import history:', e);
    }
    window.dispatchEvent(new Event(EVENT));
    return kept;
};

export const subscribeImportBatches = (fn) => {
    const handler = () => fn(loadImportBatches());
    window.addEventListener(EVENT, handler);
    window.addEventListener('storage', handler);
    return () => {
        window.removeEventListener(EVENT, handler);
        window.removeEventListener('storage', handler);
    };
};

export const recordImportBatch = (batch) => {
    const entry = {
        id: `imp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        ...batch
    };
    saveImportBatches([entry, ...loadImportBatches()]);
    return entry;
};

export const updateImportBatch = (id, patch) => {
    saveImportBatches(loadImportBatches().map(b => (b.id === id ? { ...b, ...patch } : b)));
};

// Count follow-up ticks / notes inside follow-up maps (ignoring internal "_" keys)
const countMarks = (obj) => {
    let n = 0;
    const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        Object.entries(o).forEach(([k, v]) => {
            if (k.startsWith('_')) return;
            if (v && typeof v === 'object') walk(v);
            else if (v) n++;
        });
    };
    walk(obj);
    return n;
};

/** The fields someone would change when working a lead; used to detect "touched since import". */
export const customerFingerprint = (c) => JSON.stringify([
    norm(c?.username), str(c?.fullName), str(c?.phone), str(c?.createdBy), str(c?.lineLek), str(c?.notes),
    num(c?.totalDeposit), Boolean(c?.hasDeposited),
    countMarks(c?.followUp) + countMarks(c?.followUpByMonth) > 0
]);

export const depositFields = (c) => ({
    hasDeposited: Boolean(c?.hasDeposited),
    returnedDepositAmount: num(c?.returnedDepositAmount),
    totalDeposit: num(c?.totalDeposit)
});

export const depositSignature = (d) => `${norm(d.username)}_${parseFloat(d.amount || 0)}_${d.deposit_date}`;

/**
 * Deposit file undo plan.
 * A customer is reverted only if its deposit fields are still what this import set.
 * Deposit rows of skipped customers are kept, so totals and transaction records stay consistent.
 */
export const planDepositUndo = (batch, customers = [], deletedCustomers = []) => {
    const byId = new Map(customers.map(c => [c.id, c]));
    const deletedIds = new Set(deletedCustomers.map(c => c.id));
    const activeUsernames = new Set(customers.map(c => norm(c.username)).filter(Boolean));

    const ok = [];
    const conflicts = [];
    (batch.customerChanges || []).forEach(ch => {
        const cur = byId.get(ch.id);
        if (!cur) {
            conflicts.push({ label: ch.label, username: ch.username, reason: deletedIds.has(ch.id) ? 'deleted' : 'missing' });
            return;
        }
        const now = depositFields(cur);
        if (now.totalDeposit !== num(ch.after.totalDeposit) || now.hasDeposited !== Boolean(ch.after.hasDeposited)) {
            conflicts.push({ label: ch.label, username: ch.username, reason: 'modified', changedBy: cur.updatedBy || null });
            return;
        }
        ok.push({ change: ch, current: cur });
    });

    const matched = new Set((batch.customerChanges || []).map(c => norm(c.username)));
    const blocked = new Set(conflicts.map(c => norm(c.username)));
    const rowsToDelete = [];
    const rowsKept = [];
    const addedLater = new Set();
    (batch.depositRows || []).forEach(row => {
        const u = norm(row.username);
        if (blocked.has(u)) {
            rowsKept.push(row);
        } else if (!matched.has(u) && activeUsernames.has(u)) {
            // Was a new user at import time, but is now a customer (e.g. quick-added from this file)
            rowsKept.push(row);
            if (!addedLater.has(u)) {
                addedLater.add(u);
                conflicts.push({ label: `@${row.username}`, username: row.username, reason: 'addedLater' });
            }
        } else {
            rowsToDelete.push(row);
        }
    });

    return { ok, conflicts, rowsToDelete, rowsKept };
};

/**
 * Customer file undo plan: customers untouched since import go back to the recycle bin.
 */
export const planCustomerImportUndo = (batch, customers = [], deletedCustomers = []) => {
    const byId = new Map(customers.map(c => [c.id, c]));
    const deletedIds = new Set(deletedCustomers.map(c => c.id));
    const ok = [];
    const conflicts = [];
    const alreadyGone = [];
    (batch.createdCustomers || []).forEach(item => {
        const cur = byId.get(item.id);
        if (!cur) {
            alreadyGone.push({ ...item, reason: deletedIds.has(item.id) ? 'inBin' : 'purged' });
        } else if (customerFingerprint(cur) !== item.fingerprint) {
            conflicts.push({ label: item.label, username: item.username, reason: 'modified', changedBy: cur.updatedBy || null });
        } else {
            ok.push(cur);
        }
    });
    return { ok, conflicts, alreadyGone };
};

export const describeConflicts = (conflicts, lang = 'TH', max = 5) => {
    const reasonText = {
        modified: lang === 'TH' ? 'ถูกแก้ไขหลังนำเข้า' : 'changed after import',
        deleted: lang === 'TH' ? 'ถูกย้ายไปถังขยะแล้ว' : 'moved to recycle bin',
        missing: lang === 'TH' ? 'ไม่พบในระบบแล้ว' : 'no longer exists',
        addedLater: lang === 'TH' ? 'ถูกเพิ่มเป็นลูกค้าภายหลัง' : 'added as customer later'
    };
    const shown = conflicts.slice(0, max).map(c =>
        `• ${c.label} — ${reasonText[c.reason] || c.reason}${c.changedBy ? ` (${lang === 'TH' ? 'โดย' : 'by'} ${c.changedBy})` : ''}`
    );
    if (conflicts.length > max) shown.push(lang === 'TH' ? `• และอีก ${conflicts.length - max} เคส` : `• and ${conflicts.length - max} more`);
    return shown.join('\n');
};
