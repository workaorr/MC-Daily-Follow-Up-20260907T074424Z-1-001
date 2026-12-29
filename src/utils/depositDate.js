/**
 * Deposit date/time parsing for uploaded deposit files.
 *
 * Rules:
 * - Never goes through toISOString(): that converts to UTC and moved Thai (UTC+7) dates one day back.
 * - Slash/dash dates without a 4-digit year first are read day-first (Thai convention: 05/11/2026 = 5 Nov),
 *   unless the file clearly uses month-first (some row has a second number > 12).
 * - Buddhist years are converted (2569 -> 2026, 69 -> 2026).
 * - Excel serial numbers are converted with UTC arithmetic (no time zone involved).
 * - Output: "YYYY-MM-DD" or "YYYY-MM-DD HH:MM:SS".
 */

const pad2 = (n) => String(n).padStart(2, '0');

const THAI_MONTHS = [
  ['ม.ค.', 'มกราคม', 'มค'], ['ก.พ.', 'กุมภาพันธ์', 'กพ'], ['มี.ค.', 'มีนาคม', 'มีค'], ['เม.ย.', 'เมษายน', 'เมย'],
  ['พ.ค.', 'พฤษภาคม', 'พค'], ['มิ.ย.', 'มิถุนายน', 'มิย'], ['ก.ค.', 'กรกฎาคม', 'กค'], ['ส.ค.', 'สิงหาคม', 'สค'],
  ['ก.ย.', 'กันยายน', 'กย'], ['ต.ค.', 'ตุลาคม', 'ตค'], ['พ.ย.', 'พฤศจิกายน', 'พย'], ['ธ.ค.', 'ธันวาคม', 'ธค']
];
const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Today in the browser's local time zone as YYYY-MM-DD (not UTC). */
export const localDateString = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

const normYear = (y) => {
  let n = Number(y);
  if (String(y).length <= 2) n = n >= 60 ? 2500 + n - 543 : 2000 + n; // 69 -> BE 2569 -> 2026; 26 -> 2026
  if (n >= 2400) n -= 543; // Buddhist era
  return n;
};

const isValidYmd = (y, m, d) => {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1)) return false;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= days;
};

/** Parses a time like "9:15", "09:15:22", "9.15", "2:05 PM", "14:00 น." -> "HH:MM:SS" or null. */
export function parseTimeText(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    // Excel time fraction (0.5 = 12:00) or a full serial with a time part
    const frac = raw - Math.floor(raw);
    if (frac <= 0) return null;
    const secs = Math.round(frac * 86400) % 86400;
    return `${pad2(Math.floor(secs / 3600))}:${pad2(Math.floor((secs % 3600) / 60))}:${pad2(secs % 60)}`;
  }
  const s = String(raw).trim();
  const m = s.match(/(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  const ap = (m[4] || '').toLowerCase().replace(/\./g, '');
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59 || sec > 59) return null;
  return `${pad2(h)}:${pad2(min)}:${pad2(sec)}`;
}

/**
 * Looks at all slash/dash dates of a file and decides the order of the first two numbers.
 * Returns 'DMY' (default, Thai) or 'MDY' when some row can only be month-first.
 */
export function detectDayMonthOrder(rawValues) {
  let dmyEvidence = 0;
  let mdyEvidence = 0;
  for (const v of rawValues || []) {
    if (typeof v !== 'string') continue;
    const m = v.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) dmyEvidence++;
    if (b > 12 && a <= 12) mdyEvidence++;
  }
  return mdyEvidence > 0 && dmyEvidence === 0 ? 'MDY' : 'DMY';
}

/**
 * Parses a date cell (string, Excel serial number, or Date) plus an optional separate time cell.
 * @returns {{ ok: true, value: string } | { ok: false, reason: string }}
 *          value is "YYYY-MM-DD" or "YYYY-MM-DD HH:MM:SS"
 */
export function parseDepositDate(rawDate, rawTime, { order = 'DMY', today = localDateString() } = {}) {
  let y; let mo; let d; let time = null;

  const empty = rawDate === null || rawDate === undefined || String(rawDate).trim() === '';
  if (empty) {
    [y, mo, d] = today.split('-').map(Number);
  } else if (rawDate instanceof Date) {
    if (isNaN(rawDate.getTime())) return { ok: false, reason: 'วันที่ไม่ถูกต้อง' };
    y = rawDate.getFullYear(); mo = rawDate.getMonth() + 1; d = rawDate.getDate();
    const hh = rawDate.getHours(); const mm = rawDate.getMinutes(); const ss = rawDate.getSeconds();
    if (hh || mm || ss) time = `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
  } else if (typeof rawDate === 'number' || /^\d{5}(\.\d+)?$/.test(String(rawDate).trim())) {
    const serial = Number(rawDate);
    if (!(serial > 20000 && serial < 80000)) return { ok: false, reason: `วันที่ [${rawDate}] ไม่ใช่วันที่` };
    const dt = new Date(Math.round((serial - 25569) * 86400) * 1000); // UTC arithmetic
    y = dt.getUTCFullYear(); mo = dt.getUTCMonth() + 1; d = dt.getUTCDate();
    time = parseTimeText(serial);
  } else {
    const s = String(rawDate).trim().replace(/\s+/g, ' ');
    let m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T,]+(.*))?$/))) {
      y = normYear(m[1]); mo = Number(m[2]); d = Number(m[3]);
      time = parseTimeText(m[4]);
    } else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:[ T,]+(.*))?$/))) {
      const a = Number(m[1]); const b = Number(m[2]);
      y = normYear(m[3]);
      // A value > 12 decides it for this row; otherwise follow the file's order (day-first by default)
      if (a > 12) { d = a; mo = b; }
      else if (b > 12) { mo = a; d = b; }
      else if (order === 'MDY') { mo = a; d = b; }
      else { d = a; mo = b; }
      time = parseTimeText(m[4]);
    } else if ((m = s.match(/^(\d{1,2})\s*([^\d\s]+)\s*(\d{2,4})(?:[ ,]+(.*))?$/))) {
      // "5 พ.ย. 2569", "5 Nov 2026", "05-Nov-26"
      const name = m[2].replace(/[-,]/g, '').trim().toLowerCase();
      let idx = THAI_MONTHS.findIndex(names => names.some(n => n.toLowerCase() === name || n.replace(/\./g, '') === name.replace(/\./g, '')));
      if (idx < 0) idx = EN_MONTHS.findIndex(n => name.startsWith(n));
      if (idx < 0) return { ok: false, reason: `อ่านเดือน [${m[2]}] ไม่ออก` };
      d = Number(m[1]); mo = idx + 1; y = normYear(m[3]);
      time = parseTimeText(m[4]);
    } else {
      return { ok: false, reason: `รูปแบบวันที่ [${s}] ไม่รองรับ (ใช้ ปปปป-ดด-วว หรือ วว/ดด/ปปปป)` };
    }
  }

  if (!isValidYmd(y, mo, d)) return { ok: false, reason: `วันที่ [${empty ? today : rawDate}] ไม่ถูกต้อง` };

  const extraTime = parseTimeText(rawTime);
  if (extraTime) time = extraTime;
  else if (rawTime !== null && rawTime !== undefined && String(rawTime).trim() !== '' && !time) {
    return { ok: false, reason: `เวลา [${rawTime}] ไม่ถูกต้อง` };
  }

  const date = `${y}-${pad2(mo)}-${pad2(d)}`;
  return { ok: true, value: time ? `${date} ${time}` : date };
}

/**
 * Canonical form of a stored deposit_date for duplicate checks:
 * "2026-11-10 9:15:22" and "2026-11-10 09:15:22" and "2026-11-10 09:15" all compare equal.
 */
export function canonicalDepositDate(value) {
  const s = String(value || '').trim();
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](.*))?$/);
  if (!m) return s;
  const date = `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  const t = parseTimeText(m[4]);
  return t ? `${date} ${t}` : date;
}

/** YYYY-MM-DD shifted by n days (UTC arithmetic on the date only). */
export function shiftDate(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}
