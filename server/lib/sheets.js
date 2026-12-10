// Shared helpers for Excel import / export.
//
// Rule for every dataset: the export writes exactly the layout its import reads (same sheet,
// same column names), so a file can be exported, edited in Excel and imported back.
// Imports match records exactly (IDs or full names, never partial names), update instead of
// duplicating, and treat a blank cell as "leave as is" — never as "erase".

import XLSX from 'xlsx';
import prisma from './prisma.js';

export const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
export const orNull = (v) => str(v) || null;
export const isBlank = (v) => str(v) === '';
// Text compared the way Excel round-trips it: line-break style and outer spaces don't count
const normText = (v) => (v === null || v === undefined ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\r*\n|\r+/g, '\n').trim());
export const sameText = (a, b) => normText(a) === normText(b);

// Number from a cell: undefined when blank (= keep), NaN when not a number.
// Accepts "1,234.5", "€1.2" and accounting negatives "(1.5)".
export function cellNumber(v) {
  if (isBlank(v)) return undefined;
  if (typeof v === 'number') return v;
  let s = str(v).replace(/[€,\s]/g, '');
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  const n = Number(s);
  return Number.isFinite(n) ? sign * n : NaN;
}

// Date from a cell as YYYY-MM-DD: undefined when blank, null when not a date
export function cellDate(v) {
  if (isBlank(v)) return undefined;
  const d = v instanceof Date ? v : new Date(str(v));
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

export const isoDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

// Find the sheet whose header row contains every required column, and return its rows as
// objects keyed by header (header may not be on the first row). Preferred sheet name first.
export function readSheet(buffer, requiredHeaders, preferredName) {
  const wb = XLSX.read(buffer, { cellDates: true });
  const names = preferredName ? [...wb.SheetNames].sort((a, b) => (b === preferredName) - (a === preferredName)) : wb.SheetNames;
  for (const name of names) {
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
    const headerIdx = grid.findIndex((row) => requiredHeaders.every((h) => row.map(str).includes(h)));
    if (headerIdx === -1) continue;
    const headers = grid[headerIdx].map(str);
    const rows = grid.slice(headerIdx + 1)
      .map((row, i) => ({ row, line: headerIdx + i + 2 })) // Excel row number, for messages
      .filter(({ row }) => row.some((c) => str(c)))
      .map(({ row, line }) => Object.assign(
        Object.fromEntries(headers.filter(Boolean).map((h) => [h, row[headers.indexOf(h)] instanceof Date ? row[headers.indexOf(h)].toISOString().slice(0, 10) : row[headers.indexOf(h)]])),
        { __line: line },
      ));
    return { sheetName: name, headers, rows };
  }
  return null;
}

export function requireSheet(buffer, requiredHeaders, preferredName) {
  const sheet = readSheet(buffer, requiredHeaders, preferredName);
  if (!sheet) throw Object.assign(new Error(`This file doesn't have the expected columns (${requiredHeaders.join(', ')}). Export the data from the portal to get the right layout.`), { status: 400 });
  return sheet;
}

// Build a sheet from column definitions [{ header, width }] and row objects keyed by header
export function sheetFromRows(columns, rows, { filter = true } = {}) {
  const headers = columns.map((c) => c.header);
  const aoa = [headers, ...rows.map((r) => headers.map((h) => (r[h] === null || r[h] === undefined ? '' : r[h])))];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = columns.map((c) => ({ wch: c.width || Math.max(12, c.header.length + 2) }));
  if (filter && rows.length) ws['!autofilter'] = { ref: ws['!ref'] };
  return ws;
}

export function sendWorkbook(res, filename, sheets) {
  const wb = XLSX.utils.book_new();
  for (const { name, ws } of sheets) XLSX.utils.book_append_sheet(wb, ws, name.replace(/[\\/?*[\]:]/g, '').slice(0, 31));
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}

export const stamp = () => new Date().toISOString().slice(0, 10);

// ─── Product matching (exact only) ────────────────────────────────────────────
// Columns that identify a product in the trading / coverage / SLA files
export const PRODUCT_ID_COLUMNS = [
  { header: 'Product Offering ID', width: 18 },
  { header: 'Product Name', width: 40 },
  { header: 'Portfolio', width: 24 },
  { header: 'Product Family', width: 26 },
  { header: 'Product Line', width: 30 },
];

export const productIdCells = (p) => ({
  'Product Offering ID': p.offeringId || '',
  'Product Name': p.name,
  Portfolio: p.category,
  'Product Family': p.family,
  'Product Line': p.productLine,
});

// Returns match(row) → product | null. By Offering ID; otherwise by exact name (ignoring case),
// narrowed by family / line when the name is not unique.
export async function productMatcher() {
  const products = await prisma.product.findMany({ select: { id: true, offeringId: true, name: true, category: true, family: true, productLine: true } });
  const byId = new Map(products.filter((p) => p.offeringId).map((p) => [p.offeringId, p]));
  const key = (s) => str(s).toLowerCase();
  const byName = new Map();
  for (const p of products) byName.set(key(p.name), [...(byName.get(key(p.name)) || []), p]);
  return (row) => {
    const id = str(row['Product Offering ID']);
    if (id && byId.has(id)) return byId.get(id);
    let candidates = byName.get(key(row['Product Name'])) || [];
    if (candidates.length > 1 && !isBlank(row['Product Family'])) candidates = candidates.filter((p) => key(p.family) === key(row['Product Family']));
    if (candidates.length > 1 && !isBlank(row['Product Line'])) candidates = candidates.filter((p) => key(p.productLine) === key(row['Product Line']));
    return candidates.length === 1 ? candidates[0] : null;
  };
}

export const describeRow = (row) => `row ${row.__line}${str(row['Product Name']) ? ` (${str(row['Product Name'])})` : ''}`;
