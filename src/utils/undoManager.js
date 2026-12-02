/**
 * Undo helpers (pure functions, no React).
 *
 * An undo entry records, for every customer an action touched, the record
 * before and after the action:
 *   { kind: 'update' | 'softDelete', label, items: [{ before, after }] }
 *
 * Before restoring we check each record is still exactly as this action left
 * it. If someone else (or another action) changed it since, that record is a
 * conflict and must NOT be overwritten.
 */

export const UNDO_WINDOW_MS = 10000;

const toMillis = (value) => {
    if (!value) return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
};

/** Timestamps equal regardless of format ("...Z" vs "...+00:00"). */
export const sameTimestamp = (a, b) => toMillis(a) === toMillis(b);

export const customerLabel = (c) =>
    (c && (c.username ? `@${c.username}` : (c.fullName || c.phone || c.id))) || '-';

/**
 * Splits an entry's items into the ones safe to restore and the conflicts.
 * @returns {{ ok: Array, conflicts: Array<{item, reason, changedBy}> }}
 */
export function splitUndoConflicts(entry, customers = [], deletedCustomers = []) {
    const ok = [];
    const conflicts = [];
    const activeById = new Map((customers || []).map(c => [c.id, c]));
    const deletedById = new Map((deletedCustomers || []).map(c => [c.id, c]));

    (entry?.items || []).forEach((item) => {
        const id = item.after?.id ?? item.before?.id;

        if (entry.kind === 'softDelete') {
            const inBin = deletedById.get(id);
            if (activeById.has(id)) {
                conflicts.push({ item, reason: 'restored', changedBy: activeById.get(id)?.updatedBy || null });
            } else if (!inBin) {
                conflicts.push({ item, reason: 'purged', changedBy: null });
            } else if (!sameTimestamp(inBin.deletedAt, item.after.deletedAt)) {
                conflicts.push({ item, reason: 'modified', changedBy: inBin.deletedBy || null });
            } else {
                ok.push(item);
            }
            return;
        }

        const current = activeById.get(id);
        if (!current) {
            conflicts.push({ item, reason: deletedById.has(id) ? 'deleted' : 'missing', changedBy: deletedById.get(id)?.deletedBy || null });
        } else if (!sameTimestamp(current.updatedAt, item.after.updatedAt)) {
            conflicts.push({ item, reason: 'modified', changedBy: current.updatedBy || null });
        } else {
            ok.push(item);
        }
    });

    return { ok, conflicts };
}

/** The record to write back: the "before" values, stamped as a new change by the undoer. */
export function buildRestoredCustomer(before, operator, nowIso = new Date().toISOString()) {
    return {
        ...before,
        deletedAt: null,
        deletedBy: null,
        isDeleted: false,
        updatedBy: operator,
        updatedAt: nowIso
    };
}

/** Build {before, after} pairs from two lists, keeping only ids in `ids`. */
export function pairChanges(beforeList, afterList, ids) {
    const idSet = new Set(ids);
    const afterById = new Map((afterList || []).map(c => [c.id, c]));
    return (beforeList || [])
        .filter(c => idSet.has(c.id) && afterById.has(c.id))
        .map(c => ({ before: c, after: afterById.get(c.id) }));
}
