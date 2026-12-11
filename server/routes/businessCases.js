import { Router } from 'express';
import prisma from '../lib/prisma.js';
import {
  BIZCASE_ROWS, BIZCASE_STATUSES, FY_KEYS,
  calculate, cleanValues, valuesFromLines, linesForStorage, sumValues,
} from '../lib/bizcase.js';

// Business cases for the product lines behind catalog products, and for single products.
//  - A product line case: productName = ''.
//  - A product case: productName = the catalog product's name (within that family + line).
//    It is standalone unless includeInLine is on; then it is added into the product line total.
//  - Product line total = the line's own case + the included product cases.
const router = Router();

// Approved first, then In Review, Draft, then lines with no business case
const STATUS_RANK = { Approved: 0, 'In Review': 1, Draft: 2 };
const FY_SELECT = Object.fromEntries(FY_KEYS.map((fy) => [fy, true]));

const clean = (v) => String(v ?? '').trim();

async function catalogProducts(query) {
  const where = { showInCatalog: true };
  if (query.category) where.category = query.category;
  if (query.family) where.family = query.family;
  if (query.productLine) where.productLine = query.productLine;
  if (query.q) {
    where.OR = ['name', 'family', 'productLine', 'category'].map((f) => ({ [f]: { contains: query.q, mode: 'insensitive' } }));
  }
  return prisma.product.findMany({
    where,
    select: { id: true, name: true, category: true, family: true, productLine: true },
    orderBy: [{ family: 'asc' }, { productLine: 'asc' }, { name: 'asc' }],
  });
}

async function findCatalogLine(productFamily, productLine) {
  const family = clean(productFamily);
  const line = clean(productLine);
  if (!family || !line) return null;
  return prisma.product.findFirst({
    where: { showInCatalog: true, family, productLine: line },
    select: { category: true, family: true, productLine: true },
  });
}

// The line (and product, when productName is given) a request refers to, or an error message
async function findTarget(src) {
  const line = await findCatalogLine(src.productFamily, src.productLine);
  if (!line) return { error: 'Product line not found in the catalog' };
  const productName = clean(src.productName);
  if (productName) {
    const product = await prisma.product.findFirst({
      where: { showInCatalog: true, family: line.family, productLine: line.productLine, name: productName },
      select: { id: true, name: true },
    });
    if (!product) return { error: `"${productName}" is not a catalog product of ${line.productLine}` };
  }
  return { line, productName };
}

const caseKey = (family, line, productName = '') => ({
  productFamily_productLine_productName: { productFamily: family, productLine: line, productName },
});
const hasFigures = (lines) => lines.some((l) => FY_KEYS.some((fy) => l[fy] != null));

// Shape a stored case for the page: typed values, calculated P&L, summary metrics
function presentCase(bc) {
  if (!bc) return null;
  const values = valuesFromLines(bc.lines);
  return {
    id: bc.id,
    productName: bc.productName || null,
    includeInLine: bc.includeInLine,
    status: bc.status,
    npv: bc.npv,
    roi: bc.roi,
    irr: bc.irr,
    paybackYears: bc.paybackMonths != null ? Math.round((bc.paybackMonths / 12) * 10) / 10 : null,
    summary: bc.summary,
    updatedAt: bc.updatedAt,
    hasPnl: hasFigures(bc.lines),
    values,
    calculated: calculate(values),
  };
}

const header = (line, productName) => ({
  productLine: line.productLine, productFamily: line.family, portfolio: line.category, productName: productName || null,
});

// Products of a line with their business cases (cases for products no longer in the catalog
// are listed too, so they can still be opened or deleted)
function productEntries(names, cases) {
  const byName = new Map(cases.filter((c) => c.productName).map((c) => [c.productName, c]));
  const entries = names.map((name) => ({ name, inCatalog: true, case: byName.get(name) || null }));
  for (const c of byName.values()) if (!names.includes(c.productName)) entries.push({ name: c.productName, inCatalog: false, case: c });
  return entries.map((e) => ({
    name: e.name,
    inCatalog: e.inCatalog,
    case: e.case ? { status: e.case.status, includeInLine: e.case.includeInLine, hasPnl: hasFigures(e.case.lines) } : null,
  }));
}

// GET /api/business-cases/template — P&L rows, formulas and statuses for the page
router.get('/template', (req, res) => {
  res.json({ rows: BIZCASE_ROWS, fyKeys: FY_KEYS, statuses: BIZCASE_STATUSES });
});

// GET /api/business-cases — one row per catalog product line (with its products), cases first
router.get('/', async (req, res, next) => {
  try {
    const products = await catalogProducts(req.query);
    const lines = new Map();
    for (const p of products) {
      const key = `${p.family}|${p.productLine}`;
      if (!lines.has(key)) lines.set(key, { family: p.family, productLine: p.productLine, category: p.category, names: [] });
      lines.get(key).names.push(p.name);
    }
    const cases = await prisma.businessCase.findMany({
      where: { productLine: { in: [...new Set(products.map((p) => p.productLine))] } },
      select: { productFamily: true, productLine: true, productName: true, includeInLine: true, status: true, updatedAt: true, lines: { select: FY_SELECT } },
    });
    const rows = [...lines.entries()].map(([key, l]) => {
      const own = cases.filter((c) => `${c.productFamily}|${c.productLine}` === key);
      const lineCase = own.find((c) => !c.productName);
      const productList = productEntries(l.names, own);
      const withCase = productList.filter((p) => p.case);
      return {
        key,
        productLine: l.productLine,
        productFamily: l.family,
        portfolio: l.category,
        status: lineCase?.status || null,
        hasCase: !!lineCase,
        hasPnl: !!lineCase && hasFigures(lineCase.lines),
        updatedAt: lineCase?.updatedAt || null,
        products: productList,
        productCases: withCase.length,
        includedCases: withCase.filter((p) => p.case.includeInLine).length,
      };
    });
    const rank = (r) => (r.hasCase ? STATUS_RANK[r.status] ?? 3 : r.productCases ? 4 : 9);
    rows.sort((a, b) => rank(a) - rank(b) || a.productFamily.localeCompare(b.productFamily) || a.productLine.localeCompare(b.productLine));
    res.json({
      rows,
      summary: {
        lines: rows.length,
        withCase: rows.filter((r) => r.hasCase).length,
        productCases: rows.reduce((s, r) => s + r.productCases, 0),
        byStatus: Object.fromEntries(BIZCASE_STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length])),
      },
    });
  } catch (err) { next(err); }
});

// GET /api/business-cases/line?productFamily=&productLine=[&productName=]
// Without productName: the line's own case, its products with their cases, and the line total
// (own case + included product cases). With productName: that product's case.
router.get('/line', async (req, res, next) => {
  try {
    const line = await findCatalogLine(req.query.productFamily, req.query.productLine);
    if (!line) return res.status(404).json({ error: 'Product line not found in the catalog' });
    const productName = clean(req.query.productName);
    if (productName) {
      const bc = await prisma.businessCase.findUnique({ where: caseKey(line.family, line.productLine, productName), include: { lines: true } });
      return res.json({ ...header(line, productName), case: presentCase(bc) });
    }
    const [cases, names] = await Promise.all([
      prisma.businessCase.findMany({ where: { productFamily: line.family, productLine: line.productLine }, include: { lines: true } }),
      prisma.product.findMany({ where: { showInCatalog: true, family: line.family, productLine: line.productLine }, select: { name: true }, orderBy: { name: 'asc' } }),
    ]);
    const own = cases.find((c) => !c.productName) || null;
    const included = cases.filter((c) => c.productName && c.includeInLine);
    let total = null;
    if (included.length) {
      const values = sumValues([...(own ? [valuesFromLines(own.lines)] : []), ...included.map((c) => valuesFromLines(c.lines))]);
      total = {
        includesLineCase: !!own,
        includedProducts: included.map((c) => c.productName).sort(),
        npv: [own, ...included].some((c) => c?.npv != null) ? [own, ...included].reduce((s, c) => s + (c?.npv || 0), 0) : null,
        values,
        calculated: calculate(values),
      };
    }
    res.json({ ...header(line, null), case: presentCase(own), products: productEntries(names.map((n) => n.name), cases), total });
  } catch (err) { next(err); }
});

const optionalNumber = (v, label) => {
  if (v === '' || v == null) return { value: null };
  const n = Number(v);
  return Number.isFinite(n) ? { value: n } : { error: `${label} must be a number` };
};

// PUT /api/business-cases/line { productFamily, productLine, productName?, values, npv, roi, irr, paybackYears, summary }
// Create or update a line's (or product's) P&L and summary metrics. A new case starts as Draft,
// and a new product case starts standalone. Calculated rows are re-derived, never trusted.
router.put('/line', async (req, res, next) => {
  try {
    const { line, productName, error: targetError } = await findTarget(req.body);
    if (targetError) return res.status(404).json({ error: targetError });

    const { values, error } = cleanValues(req.body.values || {});
    if (error) return res.status(400).json({ error });

    const metrics = {};
    for (const [k, label] of [['npv', 'NPV'], ['roi', 'RoI'], ['irr', 'IRR'], ['paybackYears', 'Payback']]) {
      const { value, error: e } = optionalNumber(req.body[k], label);
      if (e) return res.status(400).json({ error: e });
      metrics[k] = value;
    }
    if (metrics.paybackYears != null && metrics.paybackYears < 0) return res.status(400).json({ error: "Payback can't be negative" });

    const data = {
      npv: metrics.npv,
      roi: metrics.roi,
      irr: metrics.irr,
      paybackMonths: metrics.paybackYears != null ? Math.round(metrics.paybackYears * 12) : null,
      summary: String(req.body.summary || '').trim() || null,
    };
    const stored = linesForStorage(calculate(values));

    const bc = await prisma.$transaction(async (tx) => {
      const saved = await tx.businessCase.upsert({
        where: caseKey(line.family, line.productLine, productName),
        create: { productFamily: line.family, productLine: line.productLine, productName, status: 'Draft', ...data },
        update: data,
      });
      await tx.businessCaseLine.deleteMany({ where: { businessCaseId: saved.id } });
      await tx.businessCaseLine.createMany({ data: stored.map((l) => ({ businessCaseId: saved.id, ...l })) });
      return tx.businessCase.findUnique({ where: { id: saved.id }, include: { lines: true } });
    });

    res.json({ ...header(line, productName), case: presentCase(bc) });
  } catch (err) { next(err); }
});

const keyFrom = (src) => caseKey(clean(src.productFamily), clean(src.productLine), clean(src.productName));
const notFound = (src) => (clean(src.productName) ? 'This product has no business case yet' : 'This product line has no business case yet');

// PUT /api/business-cases/line/status { productFamily, productLine, productName?, status } — Draft / In Review / Approved
router.put('/line/status', async (req, res, next) => {
  try {
    if (!BIZCASE_STATUSES.includes(req.body.status)) {
      return res.status(400).json({ error: `Status must be one of: ${BIZCASE_STATUSES.join(', ')}` });
    }
    const bc = await prisma.businessCase.update({ where: keyFrom(req.body), data: { status: req.body.status }, include: { lines: true } });
    res.json({ case: presentCase(bc) });
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: notFound(req.body) });
    next(err);
  }
});

// PUT /api/business-cases/line/include { productFamily, productLine, productName, include } —
// add a product's case into the product line total, or make it standalone again
router.put('/line/include', async (req, res, next) => {
  try {
    if (!clean(req.body.productName)) return res.status(400).json({ error: 'productName is required (only product cases can be included in a line)' });
    if (typeof req.body.include !== 'boolean') return res.status(400).json({ error: 'include must be true or false' });
    const bc = await prisma.businessCase.update({ where: keyFrom(req.body), data: { includeInLine: req.body.include }, include: { lines: true } });
    res.json({ case: presentCase(bc) });
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: notFound(req.body) });
    next(err);
  }
});

// DELETE /api/business-cases/line?productFamily=&productLine=[&productName=] — remove a business case
router.delete('/line', async (req, res, next) => {
  try {
    await prisma.businessCase.delete({ where: keyFrom(req.query) });
    res.json({ ok: true });
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: notFound(req.query).replace(' yet', '') });
    next(err);
  }
});

export default router;
