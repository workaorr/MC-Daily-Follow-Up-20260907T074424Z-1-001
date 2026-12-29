// Checks deposit date parsing end to end (file -> SheetJS -> parser) in Thai time.
// Run:  $env:TZ='Asia/Bangkok'; node scripts/test-deposit-dates.mjs
import * as XLSX from 'xlsx';
import { parseDepositDate, detectDayMonthOrder, canonicalDepositDate, localDateString } from '../src/utils/depositDate.js';
import { readDepositSheet } from '../src/utils/depositFile.js';

let failed = 0;
const eq = (got, want, label) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
};

// Same read path as UploadDepositsView
const parseFile = (buf, name = 'file.csv') => {
  const { rawRows: raw } = readDepositSheet(XLSX, new Uint8Array(buf), name);
  const order = detectDayMonthOrder(raw.map(r => r.date ?? r['วันที่'] ?? ''));
  return raw.map(r => {
    const p = parseDepositDate(r.date ?? r['วันที่'] ?? '', r['เวลา'] ?? r.time ?? '', { order });
    return p.ok ? p.value : `ERR ${p.reason}`;
  });
};

console.log('TZ offset (min):', new Date().getTimezoneOffset(), '(Bangkok = -420)');

// 1. CSV in the app's own template format and common Thai formats
const csv = [
  'username,amount,date,เวลา',
  'a,100,2026-11-05,',                  // template: date only
  'b,100,2026-11-05 10:04:00,',         // ISO with time in one cell
  'c,100,05/11/2026,',                  // Thai day-first
  'd,100,5/11/2569,09:15',              // Buddhist year + separate time column
  'e,100,2026-11-10,9:15:22',           // separate time, not zero padded
  'f,100,5 พ.ย. 2569,',                 // Thai month name
  'g,100,31/02/2026,',                  // impossible date -> error
  'h,100,,'                             // no date -> today
].join('\n');
eq(parseFile(Buffer.from(csv)), [
  '2026-11-05', '2026-11-05 10:04:00', '2026-11-05', '2026-11-05 09:15:00',
  '2026-11-10 09:15:22', '2026-11-05', 'ERR วันที่ [31/02/2026] ไม่ถูกต้อง', localDateString()
], 'CSV: no day shift, day-first, Buddhist year, time kept, bad date rejected');

// 2. CSV written month-first (US export) is detected from a row with day > 12
const csvUS = 'username,amount,date\na,1,11/05/2026\nb,1,11/25/2026\n';
eq(parseFile(Buffer.from(csvUS)), ['2026-11-05', '2026-11-25'], 'CSV: month-first file detected (11/25)');

// 3. Real Excel file: date cells are serial numbers with a date format
const ws = XLSX.utils.aoa_to_sheet([['username', 'amount', 'date', 'เวลา'], ['a', 100, null, null], ['b', 100, null, null], ['c', 100, null, null]]);
const serial = (y, m, d, hh = 0, mm = 0) => (Date.UTC(y, m - 1, d, hh, mm) / 86400000) + 25569;
ws.C2 = { t: 'n', v: serial(2026, 11, 5), z: 'd/m/yyyy' };
ws.C3 = { t: 'n', v: serial(2026, 11, 5, 23, 30), z: 'd/m/yyyy h:mm' };
ws.C4 = { t: 'n', v: serial(2026, 11, 5), z: 'm/d/yy' }; ws.D4 = { t: 'n', v: 0.5, z: 'h:mm' };
const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'S');
const xbuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
// 3b. CSV saved by Thai Excel as plain "CSV" (windows-874 / TIS-620, no BOM)
const thaiCsv = 'username,amount,วันที่,เวลา\nz,100,5 พ.ย. 2569,14:05\n';
const tis620 = Uint8Array.from([...thaiCsv].map(ch => { const c = ch.charCodeAt(0); return c >= 0x0E01 && c <= 0x0E5B ? c - 0x0E01 + 0xA1 : c; }));
eq(parseFile(tis620), ['2026-11-05 14:05:00'], 'CSV in Thai Windows encoding: Thai headers and month names read correctly');

eq(parseFile(xbuf, 'file.xlsx'), ['2026-11-05', '2026-11-05 23:30:00', '2026-11-05 12:00:00'], 'XLSX: serial dates, late-night time and time column, any display format');

// 4. Old stored formats compare equal for the duplicate check
eq([canonicalDepositDate('2026-11-10 9:15:22'), canonicalDepositDate('2026-11-10 09:15:22'), canonicalDepositDate('2026-11-10 09:15'), canonicalDepositDate('2026-11-10')],
   ['2026-11-10 09:15:22', '2026-11-10 09:15:22', '2026-11-10 09:15:00', '2026-11-10'], 'canonical form of stored dates');

// 5. Today is local, not UTC (matters between 00:00 and 07:00 in Thailand)
const early = new Date(2026, 11, 14, 3, 0, 0); // 03:00 local = 20:00 UTC on the 13th
eq(localDateString(early), '2026-12-14', 'today at 03:00 Thai time is still the 14th');

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0;
