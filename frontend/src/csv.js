// CSV and Excel download helpers.
import { xlsxBlob } from './xlsx.js';

// CSV cell: quote everything, double inner quotes, and neutralise spreadsheet formulas
// (a plain number such as -12.5 is safe and stays a number).
const cell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function downloadCsv(name, header, rows) {
  const text = [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  saveBlob(name, new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
}

function saveBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

// format: 'csv' or 'xlsx'; numeric: indexes of the number columns (Excel).
export function downloadTable(format, { name, header, rows, numeric }) {
  if (format === 'xlsx') saveBlob(`${name}.xlsx`, xlsxBlob(header, rows, numeric));
  else downloadCsv(`${name}.csv`, header, rows);
}

// "2026-12-28 21:30:00" in India time, which spreadsheets can sort.
export const istStamp = (d) => new Date(new Date(d).getTime() + 5.5 * 3600000).toISOString().slice(0, 19).replace('T', ' ');

export const today = () => new Date().toISOString().slice(0, 10);
