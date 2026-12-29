// Supabase Client Factory & Dynamic Connection Manager
import { createClient } from '@supabase/supabase-js';
import { SUPABASE_CONFIG } from '../constants/config';

export const getStoredSupabaseCredentials = () => {
    let url = SUPABASE_CONFIG.DEFAULT_URL;
    let key = SUPABASE_CONFIG.DEFAULT_KEY;
    try {
        const savedUrl = localStorage.getItem('mc_supabase_url');
        const savedKey = localStorage.getItem('mc_supabase_key');
        if (savedUrl && savedUrl.trim()) url = savedUrl.trim();
        if (savedKey && savedKey.trim()) key = savedKey.trim();
    } catch (e) {}
    return { url, key };
};

export const createSupabaseInstance = (url, key) => {
    if (!url || !key) return null;
    try {
        return createClient(url.trim(), key.trim(), {
            auth: {
                persistSession: true,
                autoRefreshToken: true
            }
        });
    } catch (e) {
        console.error('Supabase client initialization error:', e);
        return null;
    }
};

const initialCreds = getStoredSupabaseCredentials();
export const supabase = createSupabaseInstance(initialCreds.url, initialCreds.key);

/**
 * Reads every row of a query page by page.
 * Supabase returns at most `max-rows` (1000 by default) per request and silently drops the rest,
 * so a single select() stops seeing old rows once a table grows past that.
 * `buildQuery` must return a fresh, stably ordered query each call (order by a unique column last).
 * Stops at the first empty page, so it also works if the server's max-rows is smaller than pageSize.
 * @returns {Promise<{ data: any[] | null, error: any }>}
 */
export const fetchAllRows = async (buildQuery, pageSize = 1000) => {
    const all = [];
    for (let from = 0; ; from += pageSize) {
        const { data, error } = await buildQuery().range(from, from + pageSize - 1);
        if (error) return { data: null, error };
        if (!Array.isArray(data) || data.length === 0) break;
        all.push(...data);
        if (from > 1000000) break; // safety stop
    }
    return { data: all, error: null };
};

/**
 * Builds the mc_customers row for a customer object (the app's camelCase shape).
 */
export const buildCustomerPayload = (cust) => {
    const cleanFollowUp = {
        ...(typeof cust.followUp === 'object' && cust.followUp !== null ? cust.followUp : {}),
        ...(typeof cust.followUpByMonth === 'object' && cust.followUpByMonth !== null ? cust.followUpByMonth : {})
    };
    if (cust.nextFollowUpDate) {
        cleanFollowUp._meta = {
            ...(cleanFollowUp._meta || {}),
            nextFollowUpDate: cust.nextFollowUpDate
        };
    }
    if (cust.cycleNumber || cust.cycleStartDaysCount) {
        cleanFollowUp._cycle = {
            cycleNumber: cust.cycleNumber || 1,
            cycleStartDaysCount: cust.cycleStartDaysCount || 0,
            reactivatedAt: cust.reactivatedAt || null,
            reactivatedBy: cust.reactivatedBy || null,
            reactivatedReason: cust.reactivatedReason || null
        };
    }

    // Soft-delete (Recycle Bin) marker: the loader reads `_archived.isArchived`
    // from follow_up / follow_up_by_month, so it must be written to both,
    // and cleared on restore so a stale marker can't resurrect the deletion.
    const isSoftDeleted = Boolean(cust.isDeleted || cust.deletedAt);
    const archivedMeta = isSoftDeleted
        ? {
            isArchived: true,
            archivedAt: cust.deletedAt || new Date().toISOString(),
            archivedBy: cust.deletedBy || cust.updatedBy || 'Supervisor'
        }
        : null;
    cleanFollowUp._archived = archivedMeta;
    const cleanFollowUpByMonth = {
        ...(typeof cust.followUpByMonth === 'object' && cust.followUpByMonth !== null ? cust.followUpByMonth : {}),
        _archived: archivedMeta
    };

    return {
        id: cust.id,
        created_at: cust.createdAt || new Date().toISOString(),
        username: cust.username && String(cust.username).trim() ? String(cust.username).trim() : null,
        full_name: cust.fullName ? String(cust.fullName).trim() : '',
        phone: cust.phone || '',
        line_oa: cust.lineOA || '',
        line_lek: cust.lineLek || 'รอแอด',
        source_channel: cust.sourceChannel || 'Facebook',
        total_deposit: parseFloat(cust.totalDeposit || 0) || 0,
        created_by: cust.createdBy || 'ระบบกลาง',
        campaign_month: cust.campaignMonth || new Date().toISOString().substring(0, 7),
        follow_up: cleanFollowUp,
        follow_up_by_month: cleanFollowUpByMonth,
        notes: cust.notes || '',
        has_deposited: Boolean(cust.hasDeposited),
        returned_deposit_amount: parseFloat(cust.returnedDepositAmount || 0) || 0,
        referrer: cust.referrer || '',
        updated_by: cust.updatedBy || null,
        updated_at: cust.updatedAt || new Date().toISOString()
    };
};

const JSON_COLUMNS = ['follow_up', 'follow_up_by_month'];
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const sameJson = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);

/**
 * JSON merge patch (RFC 7396) that turns `from` into `to`: only changed keys, null = removed.
 * Returns undefined when nothing changed.
 */
export const jsonMergeDiff = (from, to) => {
    if (!isPlainObject(from) || !isPlainObject(to)) {
        return sameJson(from, to) ? undefined : (to === undefined ? null : clone(to));
    }
    const patch = {};
    Object.keys(to).forEach(k => {
        if (to[k] === null || to[k] === undefined) {
            if (from[k] !== null && from[k] !== undefined) patch[k] = null;
            return;
        }
        const d = jsonMergeDiff(from[k], to[k]);
        if (d !== undefined) patch[k] = d;
    });
    Object.keys(from).forEach(k => {
        if (!(k in to) && from[k] !== null && from[k] !== undefined) patch[k] = null;
    });
    return Object.keys(patch).length ? patch : undefined;
};

/** Applies a JSON merge patch (same rules as public.mc_jsonb_merge_patch in the database). */
export const applyJsonMergePatch = (target, patch) => {
    if (patch === undefined) return clone(target);
    if (!isPlainObject(patch)) return clone(patch);
    const result = isPlainObject(target) ? clone(target) : {};
    Object.keys(patch).forEach(k => {
        if (patch[k] === null) delete result[k];
        else result[k] = applyJsonMergePatch(result[k], patch[k]);
    });
    return result;
};

/**
 * What the server is known to hold for each customer (as a payload), from the last load,
 * realtime event or successful save. Saves send only the difference from this, so they
 * don't overwrite fields that someone else changed in the meantime.
 */
const serverBase = new Map();
const baseKey = (id) => String(id);

/** Call with customer objects as just read from the server (load / realtime). */
export const rememberCustomerBase = (custOrList) => {
    (Array.isArray(custOrList) ? custOrList : [custOrList]).forEach(c => {
        if (c && c.id !== undefined && c.id !== null) serverBase.set(baseKey(c.id), clone(buildCustomerPayload(c)));
    });
};
export const forgetCustomerBase = (id) => serverBase.delete(baseKey(id));

/** Changed plain columns and JSON patches between two payloads. */
export const diffCustomerPayload = (base, payload) => {
    const set = {};
    Object.keys(payload).forEach(col => {
        if (col === 'id' || JSON_COLUMNS.includes(col)) return;
        if (!sameJson(base[col], payload[col])) set[col] = payload[col];
    });
    const followUp = jsonMergeDiff(base.follow_up || {}, payload.follow_up || {});
    const followUpByMonth = jsonMergeDiff(base.follow_up_by_month || {}, payload.follow_up_by_month || {});
    return { set, followUp, followUpByMonth };
};

const RPC_MISSING = (error) => {
    const msg = String((error && (error.message || error.hint || error.details)) || '');
    return Boolean(error) && (error.code === 'PGRST202' || error.code === '42883' || /mc_patch_customer/.test(msg) && /(find|exist|schema cache)/i.test(msg));
};
let patchRpcAvailable = true;

// Missing optional columns on older databases: drop them and retry
const stripMissingColumn = (row, error) => {
    const msg = String((error && error.message) || '');
    const optional = ['referrer', 'line_oa', 'line_lek', 'returned_deposit_amount', 'follow_up_by_month', 'next_follow_up_date', 'updated_by', 'updated_at'];
    const hit = optional.filter(c => c in row && msg.includes(c));
    hit.forEach(c => delete row[c]);
    return hit.length > 0;
};

const upsertFullRow = async (supabaseClient, payload) => {
    const row = { ...payload };
    let { error } = await supabaseClient.from('mc_customers').upsert(row, { onConflict: 'id' });
    for (let i = 0; error && i < 4 && stripMissingColumn(row, error); i++) {
        ({ error } = await supabaseClient.from('mc_customers').upsert(row, { onConflict: 'id' }));
    }
    if (error) throw error;
};

/** Fallback when the database function is not installed: read the JSON columns, merge, update only changed columns. */
const patchWithoutRpc = async (supabaseClient, id, diff) => {
    const update = { ...diff.set };
    const jsonCols = [diff.followUp !== undefined && 'follow_up', diff.followUpByMonth !== undefined && 'follow_up_by_month'].filter(Boolean);
    if (jsonCols.length) {
        const { data, error } = await supabaseClient.from('mc_customers').select(jsonCols.join(', ')).eq('id', id).maybeSingle();
        if (error) throw error;
        if (!data) return false;
        if (diff.followUp !== undefined) update.follow_up = applyJsonMergePatch(data.follow_up || {}, diff.followUp);
        if (diff.followUpByMonth !== undefined) update.follow_up_by_month = applyJsonMergePatch(data.follow_up_by_month || {}, diff.followUpByMonth);
    }
    if (Object.keys(update).length === 0) return true;
    let res = await supabaseClient.from('mc_customers').update(update).eq('id', id).select('id');
    for (let i = 0; res.error && i < 4 && stripMissingColumn(update, res.error); i++) {
        res = await supabaseClient.from('mc_customers').update(update).eq('id', id).select('id');
    }
    if (res.error) throw res.error;
    return Array.isArray(res.data) ? res.data.length > 0 : true;
};

// One save at a time per customer, so quick successive edits arrive in order
const pushQueues = new Map();

const pushCustomerNow = async (supabaseClient, cust) => {
    const payload = buildCustomerPayload(cust);
    const key = baseKey(cust.id);
    const base = serverBase.get(key);
    const numericId = Number(cust.id);

    // New customer (or never loaded from the server): write the whole row
    if (!base || !Number.isSafeInteger(numericId)) {
        await upsertFullRow(supabaseClient, payload);
        serverBase.set(key, clone(payload));
        return { success: true, mode: 'upsert' };
    }

    const diff = diffCustomerPayload(base, payload);
    if (Object.keys(diff.set).length === 0 && diff.followUp === undefined && diff.followUpByMonth === undefined) {
        return { success: true, mode: 'unchanged' };
    }

    let found;
    if (patchRpcAvailable) {
        const { data, error } = await supabaseClient.rpc('mc_patch_customer', {
            p_id: numericId,
            p_set: diff.set,
            p_follow_up: diff.followUp === undefined ? null : diff.followUp,
            p_follow_up_by_month: diff.followUpByMonth === undefined ? null : diff.followUpByMonth
        });
        if (error && RPC_MISSING(error)) {
            patchRpcAvailable = false;
            console.warn('mc_patch_customer not installed; using read-merge-update fallback (run supabase/customer_patch_merge.sql)');
        } else if (error) {
            throw error;
        } else {
            found = data !== false;
        }
    }
    if (found === undefined) found = await patchWithoutRpc(supabaseClient, numericId, diff);

    if (!found) {
        // Deleted on the server by someone else: don't bring it back
        serverBase.delete(key);
        return { success: false, error: new Error('customer no longer exists on the server'), mode: 'missing' };
    }

    serverBase.set(key, {
        ...base,
        ...clone(diff.set),
        follow_up: applyJsonMergePatch(base.follow_up || {}, diff.followUp),
        follow_up_by_month: applyJsonMergePatch(base.follow_up_by_month || {}, diff.followUpByMonth)
    });
    return { success: true, mode: 'patch' };
};

export const pushCustomerToCloud = (supabaseClient, cust) => {
    if (!supabaseClient || !cust) return Promise.resolve({ success: false });
    const key = baseKey(cust.id);
    const snapshot = clone(cust);
    const prev = pushQueues.get(key) || Promise.resolve();
    const job = prev
        .catch(() => {})
        .then(() => pushCustomerNow(supabaseClient, snapshot))
        .catch(err => {
            console.warn('pushCustomerToCloud error:', err);
            return { success: false, error: err };
        });
    pushQueues.set(key, job);
    job.finally(() => { if (pushQueues.get(key) === job) pushQueues.delete(key); });
    return job;
};

export const pushAgentToCloud = async (supabaseClient, agent) => {
    if (!supabaseClient || !agent || !agent.name) return;
    try {
        const payload = {
            name: agent.name.trim(),
            role: agent.role || 'AGENT',
            login_username: (agent.loginUsername || '').trim(),
            permissions: {
                ...(agent.permissions || {}),
                isLocked: Boolean(agent.isLocked),
                lockedReason: agent.lockedReason || null,
                lockedAt: agent.lockedAt || null
            },
            is_active: agent.isActive !== false
        };
        if (agent.id && typeof agent.id === 'number' && agent.id < 1000000000) {
            payload.id = agent.id;
        }

        let { error } = await supabaseClient
            .from('mc_agents')
            .upsert(payload, { onConflict: 'name' });

        if (error && (error.message.includes('permissions') || error.message.includes('is_active') || error.code === '42703')) {
            delete payload.permissions;
            delete payload.is_active;
            const res = await supabaseClient
                .from('mc_agents')
                .upsert(payload, { onConflict: 'name' });
            error = res.error;
        }

        if (error) throw error;
        return { success: true };
    } catch (err) {
        console.warn('pushAgentToCloud error:', err);
        return { success: false, error: err };
    }
};
