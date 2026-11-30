/**
 * Pure Staff Permission & Role Evaluation Utilities
 */

/**
 * Determines if an agent has supervisor privileges
 * @param {Object} agent 
 * @returns {boolean}
 */
export function isSupervisorAgent(agent) {
    if (!agent) return false;
    const role = String(agent.role || '').toLowerCase();
    return role.includes('supervisor') || role.includes('admin') || role.includes('หัวหน้า');
}

/**
 * Checks if an agent has permission to access a specific CRM view mode
 * @param {Object} agent 
 * @param {string} viewMode - 'supervisor', 'agent', 'upload-deposits', 'new-customer', 'audit', 'backoffice', 'audit-logs', 'recycle-bin'
 * @returns {boolean}
 */
export function canAccessViewMode(agent, viewMode) {
    if (!agent) return false;
    if (isSupervisorAgent(agent)) return true;

    const perms = agent.permissions || {};

    switch (viewMode) {
        case 'supervisor':
        case 'dashboard':
            return perms.canDashboard !== false;
        case 'agent':
        case 'follow-up':
            return perms.canFollowUp !== false;
        case 'upload-deposits':
        case 'upload':
            return true; // standard deposit upload access
        case 'new-customer':
            return perms.canNewCustomer !== false;
        case 'audit':
            return Boolean(perms.canAudit);
        case 'backoffice':
        case 'audit-logs':
        case 'recycle-bin':
            return Boolean(perms.canBackOffice);
        default:
            return true;
    }
}

/**
 * Advanced (granular) permission keys.
 * Unlike view-access permissions, these are honoured even for supervisors when set
 * explicitly to false, so a supervisor can be denied e.g. permanent delete.
 * When the key is missing, supervisors default to allowed; agents default to denied,
 * except canViewFinancials which defaults to allowed (pre-existing behaviour).
 */
export const ADVANCED_PERMISSION_KEYS = ['canExport', 'canViewFinancials', 'canPermanentDelete'];

const ACTION_TO_ADVANCED_KEY = {
    exportData: 'canExport',
    viewFinancials: 'canViewFinancials',
    permanentDelete: 'canPermanentDelete'
};

/**
 * Checks if an agent can perform a specific granular action
 * @param {Object} agent
 * @param {string} action - 'editCustomer', 'deleteCustomer', 'manageStaff',
 *                          'exportData', 'viewFinancials', 'permanentDelete'
 * @returns {boolean}
 */
export function canPerformAction(agent, action) {
    if (!agent) return false;
    const perms = agent.permissions || {};

    const advancedKey = ACTION_TO_ADVANCED_KEY[action];
    if (advancedKey) {
        // Permanent delete / purge is Supervisor-only, regardless of the stored flag.
        if (advancedKey === 'canPermanentDelete' && !isSupervisorAgent(agent)) return false;
        if (perms[advancedKey] === undefined || perms[advancedKey] === null) {
            // Same defaults as normalizeAgent: agents keep seeing money, nothing else.
            return isSupervisorAgent(agent) || advancedKey === 'canViewFinancials';
        }
        return Boolean(perms[advancedKey]);
    }

    if (isSupervisorAgent(agent)) return true;

    switch (action) {
        case 'editCustomer':
            return perms.canEdit !== false;
        case 'deleteCustomer':
            return Boolean(perms.canDelete || perms.canBackOffice);
        case 'manageStaff':
            return Boolean(perms.canBackOffice);
        default:
            return true;
    }
}

/**
 * Masks a monetary value for users without canViewFinancials.
 * @param {boolean} canView
 * @param {*} value - already formatted value to show when allowed
 * @returns {*}
 */
export function maskFinancial(canView, value) {
    return canView ? value : '•••••';
}

/**
 * Formats a baht amount as "฿1,234", or "฿•••••" when the viewer lacks canViewFinancials.
 * @param {number|string} value
 * @param {boolean} canView
 * @returns {string}
 */
export function formatMoney(value, canView = true) {
    if (!canView) return '฿•••••';
    return `฿${(Number(value) || 0).toLocaleString()}`;
}
