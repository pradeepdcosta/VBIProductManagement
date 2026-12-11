// Excel imports (Import / Export page). Each import reads exactly the file its export writes
// (see lib/dataFormats.js), so a file can be exported, edited in Excel and uploaded back.
//
// Rules for every import:
//  - The whole file is checked first; if any row has a problem nothing is saved and the
//    problems are listed.
//  - Records are matched exactly (Request ID, Product Offering ID or full product name,
//    family + product line) — never by partial names — and updated, not duplicated.
//  - A blank cell means "leave as is", never "erase" (business case sheets are the exception:
//    a P&L sheet is the whole business case).
// Product taxonomy and NPD cycles are imported from Admin.

import { Router } from 'express';
import multer from 'multer';
import XLSX from 'xlsx';
import prisma from '../lib/prisma.js';
import { BIZCASE_ROWS, calculate, cleanValues, valuesFromLines, linesForStorage } from '../lib/bizcase.js';
import { str, isBlank, sameText, cellNumber, requireSheet, productMatcher, describeRow } from '../lib/sheets.js';
import {
  TRADING_SHEET, TRADING_FIGURES, TRADING_REGIONS,
  COST_SHEET, COST_INPUTS,
  COVERAGE_SHEET, COUNTRIES, COVERAGE_STATUSES,
  SLA_SHEET, SLA_FIELDS,
  REQUEST_SHEET, REQUEST_STATUSES, REQUEST_PRIORITIES,
} from '../lib/dataFormats.js';
import { cleanBreakdown, saveLineBreakdown, emptyBreakdown, breakdownFromColumns } from './costs.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const MAX_LISTED = 25;
const fail = (status, message, problems) => Object.assign(new Error(message), { status, problems });

function needFile(req) {
  if (!req.file) throw fail(400, 'No file was uploaded');
  return req.file.buffer;
}

// Reject the whole file when any row has a problem
function rejectIfProblems(problems) {
  if (problems.length === 0) return;
  const listed = problems.slice(0, MAX_LISTED);
  const more = problems.length > MAX_LISTED ? ` …and ${problems.length - MAX_LISTED} more` : '';
  throw fail(400, `Nothing was imported — ${problems.length} row${problems.length === 1 ? ' has a problem' : 's have problems'}: ${listed.join('; ')}${more}`, problems);
}

const summary = (label, counts) => {
  const parts = [];
  if (counts.created) parts.push(`${counts.created} added`);
  if (counts.updated) parts.push(`${counts.updated} updated`);
  if (counts.unchanged) parts.push(`${counts.unchanged} unchanged`);
  if (counts.skipped) parts.push(`${counts.skipped} blank rows skipped`);
  return { ...counts, imported: (counts.created || 0) + (counts.updated || 0), message: `${label}: ${parts.join(', ') || 'nothing to import'}` };
};

const sameNumber = (a, b) => (a ?? null) === (b ?? null) || (a != null && b != null && Math.abs(a - b) < 1e-9);
const pick = (list, value) => list.find((x) => x.toLowerCase() === str(value).toLowerCase());

// Route wrapper: problems found while checking become a 400 with the list
const handle = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message, problems: err.problems });
    next(err);
  }
};

// ─── Trading ──────────────────────────────────────────────────────────────────
// One row per product × region × FY; matched exactly, updated in place (no duplicates).
router.post('/trading', upload.single('file'), handle(async (req) => {
  const { rows } = requireSheet(needFile(req), ['Product Name', 'Region', 'FY'], TRADING_SHEET);
  const match = await productMatcher();
  const problems = [];
  const changes = new Map(); // key product|region|fy → { productId, region, fy, values }
  let skipped = 0;

  for (const row of rows) {
    const values = {};
    for (const f of TRADING_FIGURES) {
      const n = cellNumber(row[f.header]);
      if (Number.isNaN(n)) problems.push(`${describeRow(row)}: "${f.header}" must be a number`);
      else if (n !== undefined) values[f.field] = n;
    }
    if (Object.keys(values).length === 0) { skipped++; continue; } // a blank row of the export
    const product = match(row);
    if (!product) { problems.push(`${describeRow(row)}: product not found in the portal`); continue; }
    const region = pick(TRADING_REGIONS, row.Region);
    if (!region) { problems.push(`${describeRow(row)}: Region must be one of ${TRADING_REGIONS.join(', ')}`); continue; }
    const fy = str(row.FY).toUpperCase();
    if (!/^FY\d{2}$/.test(fy)) { problems.push(`${describeRow(row)}: FY must look like FY28`); continue; }
    const key = `${product.id}|${region}|${fy}`;
    if (changes.has(key)) { problems.push(`${describeRow(row)}: ${product.name} / ${region} / ${fy} appears more than once in the file`); continue; }
    changes.set(key, { productId: product.id, region, fy, values });
  }
  rejectIfProblems(problems);

  const counts = { created: 0, updated: 0, unchanged: 0, skipped };
  await prisma.$transaction(async (tx) => {
    for (const { productId, region, fy, values } of changes.values()) {
      const existing = await tx.tradingData.findMany({ where: { productId, region, fy } });
      if (existing.length === 0) {
        await tx.tradingData.create({ data: { productId, region, fy, actualEur: 0, targetEur: 0, ...values } });
        counts.created++;
      } else if (existing.every((e) => Object.entries(values).every(([k, v]) => sameNumber(e[k], v)))) {
        counts.unchanged++;
      } else {
        await tx.tradingData.updateMany({ where: { productId, region, fy }, data: values });
        counts.updated++;
      }
    }
  }, { timeout: 120000 });
  return summary('Trading figures', counts);
}));

// ─── Costs (one row per product line) ─────────────────────────────────────────
// Same figures as the cost sheet; totals are recalculated, the "calculated" columns are ignored.
router.post('/costs', upload.single('file'), handle(async (req) => {
  const { rows } = requireSheet(needFile(req), ['Product Family', 'Product Line', 'FY'], COST_SHEET);
  const lines = await prisma.product.findMany({
    where: { showInCatalog: true },
    select: { family: true, productLine: true },
    distinct: ['family', 'productLine'],
  });
  const lineKey = (family, line) => `${str(family).toLowerCase()}|${str(line).toLowerCase()}`;
  const byKey = new Map(lines.map((l) => [lineKey(l.family, l.productLine), l]));
  const problems = [];
  const changes = new Map();
  let skipped = 0;

  for (const row of rows) {
    const where = `row ${row.__line}${str(row['Product Line']) ? ` (${str(row['Product Line'])})` : ''}`;
    const given = {};
    for (const c of COST_INPUTS) {
      const n = cellNumber(row[c.header]);
      if (Number.isNaN(n)) problems.push(`${where}: "${c.header}" must be a number`);
      else if (n !== undefined) given[c.header] = { path: c.path, value: n };
    }
    if (Object.keys(given).length === 0) { skipped++; continue; }
    const line = byKey.get(lineKey(row['Product Family'], row['Product Line']));
    if (!line) { problems.push(`${where}: product family / line not found in the catalog`); continue; }
    const fy = str(row.FY).toUpperCase();
    if (!/^FY\d{2}$/.test(fy)) { problems.push(`${where}: FY must look like FY28`); continue; }
    const key = `${lineKey(line.family, line.productLine)}|${fy}`;
    if (changes.has(key)) { problems.push(`${where}: ${line.productLine} / ${fy} appears more than once in the file`); continue; }
    changes.set(key, { line, fy, given, where });
  }
  rejectIfProblems(problems);

  // Start from what is stored, apply the filled-in cells, validate like the cost sheet does
  const ready = [];
  for (const { line, fy, given, where } of changes.values()) {
    const stored = await prisma.costAllocation.findUnique({
      where: { serviceTower_serviceOffering_fy: { serviceTower: line.family, serviceOffering: line.productLine, fy } },
    });
    const before = stored ? (stored.breakdown || breakdownFromColumns(stored)) : emptyBreakdown();
    const next = JSON.parse(JSON.stringify(before));
    for (const { path, value } of Object.values(given)) (next[path[0]] ??= {})[path[1]] = value;
    const { breakdown, error } = cleanBreakdown(next);
    if (error) { problems.push(`${where}: ${error}`); continue; }
    ready.push({ line, fy, breakdown, unchanged: stored && JSON.stringify(cleanBreakdown(before).breakdown) === JSON.stringify(breakdown), isNew: !stored });
  }
  rejectIfProblems(problems);

  const counts = { created: 0, updated: 0, unchanged: 0, skipped };
  for (const r of ready) {
    if (r.unchanged) { counts.unchanged++; continue; }
    await saveLineBreakdown(r.line, r.fy, r.breakdown);
    counts[r.isNew ? 'created' : 'updated']++;
  }
  return summary('Product line costs', counts);
}));

// ─── Country coverage ─────────────────────────────────────────────────────────
router.post('/coverage', upload.single('file'), handle(async (req) => {
  const { rows, headers } = requireSheet(needFile(req), ['Product Name'], COVERAGE_SHEET);
  const countries = COUNTRIES.filter((c) => headers.includes(c));
  if (countries.length === 0) throw fail(400, `This file has no country columns (${COUNTRIES.join(', ')}). Export Country Coverage from the portal to get the right layout.`);
  const match = await productMatcher();
  const problems = [];
  const changes = [];
  let skipped = 0;

  for (const row of rows) {
    const values = {};
    for (const c of countries) {
      if (isBlank(row[c])) continue;
      const raw = str(row[c]).toLowerCase().replace(/^n\/a$/, 'na');
      if (!COVERAGE_STATUSES.includes(raw)) problems.push(`${describeRow(row)}: ${c} must be one of ${COVERAGE_STATUSES.join(', ')}`);
      else values[c] = raw;
    }
    if (Object.keys(values).length === 0) { skipped++; continue; }
    const product = match(row);
    if (!product) { problems.push(`${describeRow(row)}: product not found in the portal`); continue; }
    changes.push({ product, values });
  }
  rejectIfProblems(problems);

  const counts = { created: 0, updated: 0, unchanged: 0, skipped };
  await prisma.$transaction(async (tx) => {
    for (const { product, values } of changes) {
      const existing = await tx.countryCoverage.findMany({ where: { productId: product.id } });
      for (const [countryCode, status] of Object.entries(values)) {
        const e = existing.find((x) => x.countryCode === countryCode);
        if (e && e.status === status) { counts.unchanged++; continue; }
        await tx.countryCoverage.upsert({
          where: { productId_countryCode: { productId: product.id, countryCode } },
          create: { productId: product.id, countryCode, status },
          update: { status },
        });
        counts[e ? 'updated' : 'created']++;
      }
    }
  }, { timeout: 120000 });
  return summary('Country coverage entries', counts);
}));

// ─── SLA ──────────────────────────────────────────────────────────────────────
router.post('/sla', upload.single('file'), handle(async (req) => {
  const { rows } = requireSheet(needFile(req), ['Product Name', 'Availability'], SLA_SHEET);
  const match = await productMatcher();
  const problems = [];
  const changes = [];
  let skipped = 0;

  for (const row of rows) {
    const values = {};
    for (const f of SLA_FIELDS) if (!isBlank(row[f.header])) values[f.field] = str(row[f.header]);
    if (Object.keys(values).length === 0) { skipped++; continue; }
    const product = match(row);
    if (!product) { problems.push(`${describeRow(row)}: product not found in the portal`); continue; }
    changes.push({ product, values });
  }
  rejectIfProblems(problems);

  const counts = { created: 0, updated: 0, unchanged: 0, skipped };
  await prisma.$transaction(async (tx) => {
    for (const { product, values } of changes) {
      const e = await tx.slaData.findUnique({ where: { productId: product.id } });
      if (e && Object.entries(values).every(([k, v]) => sameText(e[k], v))) { counts.unchanged++; continue; }
      await tx.slaData.upsert({
        where: { productId: product.id },
        create: { productId: product.id, availability: '', mttr: '', responseTime: '', supportHours: '', ...values },
        update: values,
      });
      counts[e ? 'updated' : 'created']++;
    }
  }, { timeout: 120000 });
  return summary('SLAs', counts);
}));

// ─── Product requests ─────────────────────────────────────────────────────────
// Updates Status, Priority and VBI feedback by Request ID. Requests aren't created or deleted
// here, and what the requester wrote isn't changed.
router.post('/requests', upload.single('file'), handle(async (req) => {
  const { rows } = requireSheet(needFile(req), ['Request ID', 'Status', 'Priority'], REQUEST_SHEET);
  const existing = new Map((await prisma.featureRequest.findMany({ select: { id: true, status: true, priority: true, vbiFeedback: true } })).map((r) => [r.id, r]));
  const problems = [];
  const changes = [];
  const seen = new Set();
  let skipped = 0;

  for (const row of rows) {
    const where = `row ${row.__line}`;
    const id = Number(str(row['Request ID']));
    if (!Number.isInteger(id) || id <= 0) { problems.push(`${where}: Request ID must be a number from the export`); continue; }
    const current = existing.get(id);
    if (!current) { problems.push(`${where}: request ${id} doesn't exist in the portal`); continue; }
    if (seen.has(id)) { problems.push(`${where}: request ${id} appears more than once in the file`); continue; }
    seen.add(id);
    const values = {};
    if (!isBlank(row.Status)) {
      const s = pick(REQUEST_STATUSES, row.Status);
      if (!s) problems.push(`${where} (request ${id}): Status must be one of ${REQUEST_STATUSES.join(', ')}`);
      else values.status = s;
    }
    if (!isBlank(row.Priority)) {
      const p = pick(REQUEST_PRIORITIES, row.Priority);
      if (!p) problems.push(`${where} (request ${id}): Priority must be one of ${REQUEST_PRIORITIES.join(', ')}`);
      else values.priority = p;
    }
    const feedback = row['VBI Product & Services Feedback'];
    if (!isBlank(feedback)) values.vbiFeedback = String(feedback).trim();
    if (Object.keys(values).length === 0) { skipped++; continue; }
    changes.push({ id, changed: Object.fromEntries(Object.entries(values).filter(([k, v]) => !sameText(current[k], v))) });
  }
  rejectIfProblems(problems);

  const counts = { updated: 0, unchanged: 0, skipped };
  await prisma.$transaction(async (tx) => {
    for (const { id, changed } of changes) {
      if (Object.keys(changed).length === 0) { counts.unchanged++; continue; }
      await tx.featureRequest.update({ where: { id }, data: changed });
      counts.updated++;
    }
  });
  return summary('Product requests', counts);
}));

// ─── Business cases ───────────────────────────────────────────────────────────
// Reads every "P&L" sheet: B1 product line, D1 product family, row 2 the product (B2, blank for the
// product line's own case) and whether it is included in the product line total (D2 Yes / No),
// header on row 3, one row per P&L line, then the FY27-FY31 summary (Payback in years). A template, a single export or the
// export of all business cases can be uploaded. The query's productFamily + productLine pick
// the line for a single-sheet file (Business Case page).

function parseBizcaseSheet(rows, sheetName) {
  const headerIdx = rows.findIndex((r) => str(r?.[0]) === 'Business Case P&L');
  const dataStart = headerIdx >= 0 ? headerIdx + 1 : 3;
  const summaryIdx = rows.findIndex((r, i) => i >= dataStart && str(r?.[0]) === 'FY27-FY31');
  const end = summaryIdx > 0 ? summaryIdx : rows.length;
  const problems = [];
  const num = (v, what) => {
    const s = str(v).replace(/%$/, '');
    if (s === '' || /^n\/?a$/i.test(s)) return null;
    const n = cellNumber(s);
    if (Number.isNaN(n)) { problems.push(`${sheetName}: ${what} must be a number`); return null; }
    return n;
  };
  const lineItems = [];
  for (let i = dataStart; i < end; i++) {
    const label = str(rows[i]?.[0]);
    if (!label) continue;
    const vals = [1, 2, 3, 4, 5].map((c) => num(rows[i]?.[c], `"${label}" FY${26 + c}`));
    lineItems.push({ lineItem: label, fy27: vals[0], fy28: vals[1], fy29: vals[2], fy30: vals[3], fy31: vals[4] });
  }
  const metrics = { npv: null, roi: null, irr: null, paybackMonths: null };
  if (summaryIdx > 0) {
    for (let i = summaryIdx + 1; i < rows.length; i++) {
      const label = str(rows[i]?.[0]).toLowerCase();
      const v = rows[i]?.[1];
      if (label === 'npv') metrics.npv = num(v, 'NPV');
      if (label === 'roi') metrics.roi = num(v, 'RoI');
      if (label === 'irr') metrics.irr = num(v, 'IRR');
      if (label === 'payback') {
        const years = num(str(v).replace(/\s*(years?|yrs?)$/i, ''), 'Payback (years)');
        metrics.paybackMonths = years == null ? null : Math.round(years * 12);
      }
    }
  }
  return { lineItems, metrics, problems };
}

router.post('/bizcase', upload.single('file'), handle(async (req) => {
  const wb = XLSX.read(needFile(req));
  const names = wb.SheetNames.filter((n) => n.includes('P&L'));
  if (names.length === 0) names.push(wb.SheetNames.find((n) => n !== 'Instructions') || wb.SheetNames[0]);
  const catalogLines = await prisma.product.findMany({
    where: { showInCatalog: true },
    select: { family: true, productLine: true, name: true },
  });
  const lower = (s) => str(s).toLowerCase();
  const problems = [];
  const ready = [];
  const seen = new Set();

  for (const sheetName of names) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
    let line;
    if (req.query.productFamily && req.query.productLine && names.length === 1) {
      line = catalogLines.find((l) => l.family === String(req.query.productFamily) && l.productLine === String(req.query.productLine));
      if (!line) { problems.push('The selected product line is not in the catalog'); continue; }
    } else {
      const name = str(rows[0]?.[1]);
      const family = str(rows[0]?.[2]).toLowerCase().startsWith('family') ? str(rows[0]?.[3]) : '';
      if (!name) { problems.push(`${sheetName}: put the product line in cell B1 (and its family in D1)`); continue; }
      let matches = catalogLines.filter((l) => lower(l.productLine) === lower(name));
      if (matches.length === 0) matches = catalogLines.filter((l) => lower(l.name) === lower(name)); // a product name
      if (family) matches = matches.filter((l) => lower(l.family) === lower(family));
      const distinct = [...new Map(matches.map((l) => [`${l.family}|${l.productLine}`, l])).values()];
      if (distinct.length === 0) { problems.push(`${sheetName}: "${name}"${family ? ` in family "${family}"` : ''} is not a product line in the catalog`); continue; }
      if (distinct.length > 1) { problems.push(`${sheetName}: "${name}" is a product line in more than one family — put the family in cell D1`); continue; }
      line = distinct[0];
    }
    // Product case: row 2 "Product:" in A2, the catalog product's name in B2 (or the product chosen on upload)
    let productName = '';
    let include;
    const askedProduct = names.length === 1 ? str(req.query.productName) : '';
    const fileProduct = lower(rows[1]?.[0]).startsWith('product') ? str(rows[1]?.[1]) : '';
    if (askedProduct || fileProduct) {
      const wanted = askedProduct || fileProduct;
      const product = catalogLines.find((l) => l.family === line.family && l.productLine === line.productLine && lower(l.name) === lower(wanted));
      if (!product) { problems.push(`${sheetName}: "${wanted}" is not a catalog product of ${line.productLine}`); continue; }
      productName = product.name;
      if (lower(rows[1]?.[2]).startsWith('include')) {
        const v = lower(rows[1]?.[3]);
        if (['yes', 'y'].includes(v)) include = true;
        else if (['no', 'n'].includes(v)) include = false;
        else if (v) { problems.push(`${sheetName}: "Include in product line total" (D2) must be Yes or No`); continue; }
      }
    }
    const key = `${line.family}|${line.productLine}|${productName}`;
    const label = productName ? `${productName} (${line.productLine})` : line.productLine;
    if (seen.has(key)) { problems.push(`${sheetName}: ${label} appears on more than one sheet`); continue; }
    seen.add(key);
    const parsed = parseBizcaseSheet(rows, sheetName);
    problems.push(...parsed.problems);
    const { values, error } = cleanValues(valuesFromLines(parsed.lineItems));
    if (error) { problems.push(`${sheetName}: ${error}`); continue; }
    ready.push({ line, productName, include, label, values, metrics: parsed.metrics });
  }
  rejectIfProblems(problems);

  await prisma.$transaction(async (tx) => {
    for (const { line, productName, include, values, metrics } of ready) {
      const stored = linesForStorage(calculate(values));
      const bizCase = await tx.businessCase.upsert({
        where: { productFamily_productLine_productName: { productFamily: line.family, productLine: line.productLine, productName } },
        // a new product case starts standalone unless the file says to include it
        create: { productFamily: line.family, productLine: line.productLine, productName, includeInLine: include ?? false, status: 'Draft', ...metrics },
        update: { ...metrics, ...(include === undefined ? {} : { includeInLine: include }) },
      });
      await tx.businessCaseLine.deleteMany({ where: { businessCaseId: bizCase.id } });
      await tx.businessCaseLine.createMany({ data: stored.map((l) => ({ businessCaseId: bizCase.id, ...l })) });
    }
  });

  const filled = (v) => BIZCASE_ROWS.filter((r) => r.input && Object.values(v[r.lineItem]).some((x) => x != null)).length;
  const message = ready.length === 1
    ? `Imported business case for "${ready[0].label}" (${filled(ready[0].values)} input lines; totals recalculated)`
    : `Imported ${ready.length} business cases (totals recalculated)`;
  return { imported: ready.length, message };
}));

export default router;
