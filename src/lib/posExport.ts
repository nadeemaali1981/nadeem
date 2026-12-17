'use client';
import * as XLSX from 'xlsx';

export function exportRowsToExcel(
  filenameBase: string,
  sheetName: string,
  rows: Record<string, any>[]
): void {
  if (!rows || rows.length === 0) return;
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31) || 'Report');
  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `${filenameBase}-${today}.xlsx`);
}

export function exportRowsToCsv(
  filenameBase: string,
  rows: Record<string, any>[]
): void {
  if (!rows || rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const escapeCell = (val: any) => {
    const str = String(val ?? '').replace(/"/g, '""');
    return `"${str}"`;
  };
  const csvLines = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => headers.map((h) => escapeCell(r[h])).join(','))
  ];
  // UTF-8 BOM so Arabic opens cleanly in Excel
  const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const today = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `${filenameBase}-${today}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
