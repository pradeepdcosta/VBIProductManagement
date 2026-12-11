// Excel exports. Each export writes exactly the layout its import reads (see lib/dataFormats.js,
// lib/npdFormat.js), so a file can be exported, edited in Excel and imported back.

import { Router } from 'express';
import XLSX from 'xlsx';
import prisma from '../lib/prisma.js';
import { BIZCASE_ROWS } from '../lib/bizcase.js';
import { sheetFromRows, sendWorkbook, stamp, productIdCells, isoDate } from '../lib/sheets.js';
import {
  TAXONOMY_SHEET, TAXONOMY_FILE_COLUMNS, TAXONOMY_SHOW_COLUMN,
  TRADING_SHEET, TRADING_COLUMNS, TRADING_FIGURES, TRADING_REGIONS,
  COST_SHEET, COST_COLUMNS, COST_INPUTS, COST_TOTALS,
  COVERAGE_SHEET, COVERAGE_COLUMNS, COUNTRIES,
  SLA_SHEET, SLA_COLUMNS, SLA_FIELDS,
  REQUEST_SHEET, REQUEST_COLUMNS,
} from '../lib/dataFormats.js';
import { NPD_SHEET, ALL_NPD_COLUMNS, actionRow, epicRow } from '../lib/npdFormat.js';
import { DEFAULT_TRADING_FY } from './trading.js';
import { breakdownFromColumns, totals, DEFAULT_COST_FY } from './costs.js';

const router = Router();
const fyParam = (v, fallback) => (/^FY\d{2}$/.test(String(v || '').toUpperCase()) ? String(v).toUpperCase() : fallback);
const catalogProducts = () => prisma.product.findMany({
  where: { showInCatalog: true },
  orderBy: [{ category: 'asc' }, { family: 'asc' }, { productLine: 'asc' }, { name: 'asc' }],
});

// GET /api/export/years — the years that have data, per dataset (the year pickers use these,
// so no year is fixed in the code)
router.get('/years', async (req, res, next) => {
  try {
    const distinct = async (model) => (await prisma[model].findMany({ select: { fy: true }, distinct: ['fy'] })).map((r) => r.fy).filter(Boolean).sort();
    res.json({ npd: await distinct('npdInitiative'), trading: await distinct('tradingData'), costs: await distinct('costAllocation') });
  } catch (err) { next(err); }
});

// GET /api/export/taxonomy — every product (shown and hidden) in the taxonomy file layout.
// Re-import with Admin → Product Taxonomy. (/catalog is the same file, kept for old links.)
async function exportTaxonomy(req, res, next) {
  try {
    const products = await prisma.product.findMany({ orderBy: [{ category: 'asc' }, { family: 'asc' }, { productLine: 'asc' }, { name: 'asc' }] });
    const rows = products.map((p) => {
      const original = p.taxonomy && typeof p.taxonomy === 'object' ? p.taxonomy : {};
      const row = Object.fromEntries(TAXONOMY_FILE_COLUMNS.map((c) => [c, original[c] ?? '']));
      // Current portal values win over the originally uploaded ones
      Object.assign(row, {
        'Product Offering ID': p.offeringId || '',
        'Product Name': p.name,
        'Product Portfolio Name': p.category,
        'Product Family Name': p.family,
        'Product Line Name': p.productLine,
        Market: p.market || '',
        'Main Lifecycle Stage': p.mainLifecycle || '',
        'Lifecycle Stage': p.lifecycleStage || '',
        'VBI Portal List': p.portalList || '',
        'New VBI Checked': p.vbiChecked || '',
        'Product Manager Email': p.managerEmail || '',
        'Product Offering Description': p.description || '',
        [TAXONOMY_SHOW_COLUMN]: p.showInCatalog ? 'Yes' : 'No',
      });
      return row;
    });
    const columns = [...TAXONOMY_FILE_COLUMNS, TAXONOMY_SHOW_COLUMN].map((h) => ({ header: h, width: ['Product Name', 'Product Offering Description'].includes(h) ? 40 : 18 }));
    sendWorkbook(res, `vbi_product_taxonomy_${stamp()}.xlsx`, [{ name: TAXONOMY_SHEET, ws: sheetFromRows(columns, rows) }]);
  } catch (err) { next(err); }
}
router.get('/taxonomy', exportTaxonomy);
router.get('/catalog', exportTaxonomy);

// GET /api/export/npd?fy=FY28 — the NPD cycle in the NPD file layout (actions and their epics)
// plus the portal's columns. Re-import with Admin → NPD Import for the same year.
router.get('/npd', async (req, res, next) => {
  try {
    const fy = fyParam(req.query.fy, 'FY28');
    const initiatives = await prisma.npdInitiative.findMany({
      where: { fy },
      orderBy: [{ externalId: 'asc' }, { id: 'asc' }],
    });
    const epics = await prisma.npdEpic.findMany({
      where: { initiativeId: { in: initiatives.map((i) => String(i.id)) } },
      orderBy: [{ externalEpicId: 'asc' }, { id: 'asc' }],
    });
    const rows = [];
    for (const i of initiatives) {
      const own = epics.filter((e) => e.initiativeId === String(i.id));
      rows.push(actionRow(i, own));
      for (const e of own) rows.push(epicRow(i, e));
    }
    const wide = ['NPD Action', 'Epic', 'Epic Details', 'VBI NPD Action Response', 'VBI Epic Response', 'Group Accountability', 'VBI (Market) Accountability'];
    const columns = ALL_NPD_COLUMNS.map((h) => ({ header: h, width: wide.includes(h) ? 40 : Math.max(12, Math.min(28, h.length + 2)) }));
    sendWorkbook(res, `vbi_npd_${fy}_${stamp()}.xlsx`, [{ name: NPD_SHEET, ws: sheetFromRows(columns, rows) }]);
  } catch (err) { next(err); }
});

// GET /api/export/costs?fy=FY28 — Cost Management, one row per catalog product line.
// Lines without figures yet are listed with blank cells (placeholders are never exported).
router.get('/costs', async (req, res, next) => {
  try {
    const fy = fyParam(req.query.fy, DEFAULT_COST_FY);
    const lines = await prisma.product.findMany({
      where: { showInCatalog: true },
      select: { category: true, family: true, productLine: true },
      distinct: ['family', 'productLine'],
      orderBy: [{ category: 'asc' }, { family: 'asc' }, { productLine: 'asc' }],
    });
    const stored = await prisma.costAllocation.findMany({ where: { fy } });
    const byLine = new Map(stored.map((s) => [`${s.serviceTower}|${s.serviceOffering}`, s]));
    const rows = lines.map((l) => {
      const row = { Portfolio: l.category, 'Product Family': l.family, 'Product Line': l.productLine, FY: fy };
      const s = byLine.get(`${l.family}|${l.productLine}`);
      if (s) {
        const b = s.breakdown || breakdownFromColumns(s);
        for (const c of COST_INPUTS) row[c.header] = b[c.path[0]]?.[c.path[1]] ?? 0;
        const t = totals(b);
        for (const c of COST_TOTALS) row[c.header] = t[c.field];
      }
      return row;
    });
    sendWorkbook(res, `vbi_costs_${fy}_${stamp()}.xlsx`, [{ name: COST_SHEET, ws: sheetFromRows(COST_COLUMNS, rows) }]);
  } catch (err) { next(err); }
});

// GET /api/export/trading?fy=FY28 — every catalog product × region, with real figures where
// they have been loaded and blank cells otherwise (placeholders are never exported).
router.get('/trading', async (req, res, next) => {
  try {
    const fy = fyParam(req.query.fy, DEFAULT_TRADING_FY);
    const products = await prisma.product.findMany({
      where: { showInCatalog: true },
      include: { trading: { where: { fy } } },
      orderBy: [{ category: 'asc' }, { family: 'asc' }, { productLine: 'asc' }, { name: 'asc' }],
    });
    const rows = [];
    for (const p of products) {
      for (const region of TRADING_REGIONS) {
        const t = p.trading.find((x) => x.region === region);
        const row = { ...productIdCells(p), Region: region, FY: fy };
        if (t) for (const f of TRADING_FIGURES) row[f.header] = t[f.field] ?? '';
        rows.push(row);
      }
    }
    sendWorkbook(res, `vbi_trading_${fy}_${stamp()}.xlsx`, [{ name: TRADING_SHEET, ws: sheetFromRows(TRADING_COLUMNS, rows) }]);
  } catch (err) { next(err); }
});

// GET /api/export/coverage — every catalog product with its status per country
router.get('/coverage', async (req, res, next) => {
  try {
    const products = await prisma.product.findMany({
      where: { showInCatalog: true },
      include: { coverage: true },
      orderBy: [{ category: 'asc' }, { family: 'asc' }, { productLine: 'asc' }, { name: 'asc' }],
    });
    const rows = products.map((p) => {
      const row = productIdCells(p);
      for (const c of COUNTRIES) row[c] = p.coverage.find((x) => x.countryCode === c)?.status || '';
      return row;
    });
    sendWorkbook(res, `vbi_country_coverage_${stamp()}.xlsx`, [{ name: COVERAGE_SHEET, ws: sheetFromRows(COVERAGE_COLUMNS, rows) }]);
  } catch (err) { next(err); }
});

// GET /api/export/sla — every catalog product with its SLA
router.get('/sla', async (req, res, next) => {
  try {
    const products = await prisma.product.findMany({
      where: { showInCatalog: true },
      include: { sla: true },
      orderBy: [{ category: 'asc' }, { family: 'asc' }, { productLine: 'asc' }, { name: 'asc' }],
    });
    const rows = products.map((p) => {
      const row = productIdCells(p);
      for (const f of SLA_FIELDS) row[f.header] = p.sla?.[f.field] || '';
      return row;
    });
    sendWorkbook(res, `vbi_sla_${stamp()}.xlsx`, [{ name: SLA_SHEET, ws: sheetFromRows(SLA_COLUMNS, rows) }]);
  } catch (err) { next(err); }
});

// ─── Business cases ───────────────────────────────────────────────────────────
// One "P&L" sheet per business case: B1 product line, D1 product family, B2 the product (blank for
// the product line's own case), D2 whether a product case is included in the product line total,
// header on row 3, one row per P&L line, then the FY27-FY31 summary (Payback in years).

function bizcaseSheet({ productLine = '', productFamily = '', productName = '', includeInLine = false, status = '', lines = [], npv = '', roi = '', irr = '', paybackMonths = null }, template = false) {
  const byItem = new Map(lines.map((l) => [l.lineItem, l]));
  const aoa = [
    ['Product Line:', productLine, 'Family:', productFamily, 'Status:', status, ''],
    ['Product:', productName, 'Include in product line total:', productName ? (includeInLine ? 'Yes' : 'No') : '', template ? '← leave Product blank for a product line business case' : ''],
    ['Business Case P&L', 'FY27 (€m)', 'FY28 (€m)', 'FY29 (€m)', 'FY30 (€m)', 'FY31 (€m)', 'Total FY27-FY31 (€m)'],
  ];
  for (const row of BIZCASE_ROWS) {
    const l = byItem.get(row.lineItem) || {};
    const vals = ['fy27', 'fy28', 'fy29', 'fy30', 'fy31'].map((k) => l[k] ?? '');
    const sum = vals.filter((v) => v !== '').reduce((s, v) => s + v, 0);
    aoa.push([row.lineItem, ...vals, row.percent || vals.every((v) => v === '') ? '' : Math.round(sum * 10000) / 10000]);
  }
  aoa.push(['']);
  aoa.push(['FY27-FY31']);
  aoa.push(['NPV', npv ?? '']);
  aoa.push(['RoI', roi ?? '']);
  aoa.push(['IRR', irr ?? '']);
  aoa.push(['Payback', paybackMonths != null ? Math.round((paybackMonths / 12) * 10) / 10 : '']);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 45 }, { wch: 14 }, { wch: 14 }, { wch: 22 }, { wch: 12 }, { wch: 12 }, { wch: 20 }];
  return ws;
}

// GET /api/export/bizcase-template — blank P&L with instructions
router.get('/bizcase-template', async (req, res, next) => {
  try {
    const instructions = XLSX.utils.aoa_to_sheet([
      ['VBI Business Case P&L Template'],
      [''],
      ['Instructions:'],
      ['1. On the "P&L" sheet, fill in the Product Line in cell B1 and its Product Family in D1 (as in the catalog), or choose the line when uploading from the Business Case page'],
      ['   For a business case of one product: put the product name (as in the catalog) in B2, and Yes / No in D2 to include it in the product line total or keep it standalone'],
      ['   Leave B2 blank for the business case of the whole product line'],
      ['2. Enter values in the FY27-FY31 columns (in €M)'],
      ['3. Fill in the summary at the bottom (NPV, RoI, IRR, Payback in years)'],
      ['4. Upload via Import / Export → Business Cases, or from the Business Case page'],
      [''],
      ['Notes:'],
      ['- Revenue and Cost of Sale are positive numbers; OpEx and CapEx are costs, entered as negatives e.g. -1.5 or (1.5)'],
      ['- Total, margin, EBITDA and cash-flow rows are calculated by the portal; only the input lines are read'],
      ['- An export of several business cases (one sheet each) can be edited and uploaded back in one go'],
    ]);
    instructions['!cols'] = [{ wch: 120 }];
    sendWorkbook(res, 'vbi_business_case_template.xlsx', [
      { name: 'Instructions', ws: instructions },
      { name: 'P&L', ws: bizcaseSheet({}, true) },
    ]);
  } catch (err) { next(err); }
});

// GET /api/export/bizcase — every business case, one P&L sheet each (same layout as the template)
router.get('/bizcase', async (req, res, next) => {
  try {
    const cases = await prisma.businessCase.findMany({
      include: { lines: true },
      orderBy: [{ productFamily: 'asc' }, { productLine: 'asc' }, { productName: 'asc' }],
    });
    if (cases.length === 0) return res.status(404).json({ error: 'There are no business cases to export yet' });
    const used = new Set();
    const sheets = cases.map((bc) => {
      // Sheet names: "P&L - <line>", max 31 characters, unique
      let name = `P&L - ${bc.productName || bc.productLine}`.replace(/[\\/?*[\]:]/g, '').slice(0, 31);
      for (let n = 2; used.has(name); n++) name = `${name.slice(0, 27)} (${n})`;
      used.add(name);
      return { name, ws: bizcaseSheet(bc) };
    });
    sendWorkbook(res, `vbi_business_cases_${stamp()}.xlsx`, sheets);
  } catch (err) { next(err); }
});

// GET /api/export/requests — every product request, one row each. The private magic-link
// tokens are deliberately left out (they grant edit access). Re-importing updates Status,
// Priority and VBI feedback by Request ID.
router.get('/requests', async (req, res, next) => {
  try {
    const requests = await prisma.featureRequest.findMany({ orderBy: { createdAt: 'desc' } });
    const rows = requests.map((r) => ({
      'Request ID': r.id,
      'Date Submitted': isoDate(r.createdAt),
      Month: isoDate(r.createdAt).slice(0, 7),
      Type: r.type,
      Title: r.title,
      Status: r.status,
      Priority: r.priority,
      'Product Category': r.category || '',
      'Product Family': r.productFamily || '',
      'Product Line': r.productLine || '',
      'Product Name': r.productName,
      'Deal / Account': r.dealAccount || '',
      'Submitter Name': r.submitterName || '',
      'Submitter Email': r.submitterEmail || '',
      Description: r.description || '',
      'Business Justification': r.justification || '',
      'VBI Product & Services Feedback': r.vbiFeedback || '',
    }));
    sendWorkbook(res, `vbi_product_requests_${stamp()}.xlsx`, [{ name: REQUEST_SHEET, ws: sheetFromRows(REQUEST_COLUMNS, rows) }]);
  } catch (err) { next(err); }
});

export default router;
