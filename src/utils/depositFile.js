/**
 * Reads the first sheet of an uploaded deposit file.
 * - CSV is decoded as UTF-8 (BOM or not); if that fails, as Thai Windows (windows-874 / TIS-620),
 *   which is what Thai Excel uses for plain "CSV". SheetJS alone treats BOM-less CSV as Latin-1,
 *   which garbles Thai headers such as "เวลา" and Thai month names.
 * - raw: true keeps CSV text as typed (no automatic US-style date conversion); Excel date cells stay
 *   serial numbers, converted later without time zones.
 * @returns {{ rows: object[], rawRows: object[] }} formatted rows and raw rows (same order)
 */
export function readDepositSheet(XLSX, bytes, fileName = '') {
  let workbook;
  if (/\.(csv|txt)$/i.test(fileName)) {
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) {
      text = new TextDecoder('windows-874').decode(bytes);
    }
    workbook = XLSX.read(text, { type: 'string', raw: true });
  } else {
    workbook = XLSX.read(bytes, { type: 'array', raw: true });
  }
  const worksheet = workbook.Sheets[workbook.SheetNames[0]];
  return {
    rows: XLSX.utils.sheet_to_json(worksheet, { raw: false }),
    rawRows: XLSX.utils.sheet_to_json(worksheet, { raw: true })
  };
}
