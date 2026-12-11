import { Router } from 'express';
import prisma from '../lib/prisma.js';
import { tradingRowsFor, DEFAULT_TRADING_FY } from './trading.js';
import { isOutOfScope, manualScopeEntry, autoScopeEntry, appendHistory } from '../lib/scope.js';

const router = Router();

// Helper: build Prisma where clause from filter query params
function buildProductWhere(query) {
  // Only products switched on in the taxonomy appear in the portal
  const where = { showInCatalog: true };
  if (query.category) where.category = query.category;
  if (query.family) where.family = query.family;
  if (query.productLine) where.productLine = query.productLine;
  if (query.q) {
    where.OR = [
      { name: { contains: query.q, mode: 'insensitive' } },
      { family: { contains: query.q, mode: 'insensitive' } },
      { productLine: { contains: query.q, mode: 'insensitive' } },
      { category: { contains: query.q, mode: 'insensitive' } },
    ];
  }
  return where;
}

// GET /api/products — list with filters + pagination
router.get('/', async (req, res, next) => {
  try {
    const { page = 1, limit = 30 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const take = parseInt(limit);

    const where = buildProductWhere(req.query);

    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        skip,
        take,
        orderBy: [{ category: 'asc' }, { family: 'asc' }, { productLine: 'asc' }, { name: 'asc' }],
      }),
      prisma.product.count({ where }),
    ]);

    // Compute unique counts
    const allFiltered = await prisma.product.findMany({
      where,
      select: { category: true, family: true, productLine: true },
    });
    const families = new Set(allFiltered.map((p) => p.family));
    const lines = new Set(allFiltered.map((p) => p.productLine));
    const categories = new Set(allFiltered.map((p) => p.category));

    res.json({
      data: products,
      total,
      page: parseInt(page),
      totalPages: Math.ceil(total / take),
      stats: {
        totalProducts: total,
        families: families.size,
        lines: lines.size,
        categories: categories.size,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/products/families — distinct families, optionally filtered by category
router.get('/families', async (req, res, next) => {
  try {
    const { category } = req.query;
    const where = { showInCatalog: true };
    if (category) where.category = category;
    const results = await prisma.product.findMany({
      where,
      select: { family: true },
      distinct: ['family'],
      orderBy: { family: 'asc' },
    });
    res.json(results.map((r) => r.family));
  } catch (err) {
    next(err);
  }
});

// GET /api/products/lines — distinct product lines, optionally filtered by category/family
router.get('/lines', async (req, res, next) => {
  try {
    const { category, family } = req.query;
    const where = { showInCatalog: true };
    if (category) where.category = category;
    if (family) where.family = family;
    const results = await prisma.product.findMany({
      where,
      select: { productLine: true },
      distinct: ['productLine'],
      orderBy: { productLine: 'asc' },
    });
    res.json(results.map((r) => r.productLine));
  } catch (err) {
    next(err);
  }
});

// GET /api/products/summary — per-category stats
router.get('/summary', async (req, res, next) => {
  try {
    const all = await prisma.product.findMany({
      where: { showInCatalog: true },
      select: { category: true, family: true, productLine: true },
      orderBy: { category: 'asc' },
    });
    const map = {};
    for (const p of all) {
      if (!map[p.category]) map[p.category] = { category: p.category, products: 0, families: new Set(), lines: new Set() };
      map[p.category].products++;
      map[p.category].families.add(p.family);
      map[p.category].lines.add(p.productLine);
    }
    res.json(Object.values(map).map((c) => ({
      category: c.category,
      products: c.products,
      families: c.families.size,
      lines: c.lines.size,
    })));
  } catch (err) { next(err); }
});

// GET /api/products/categories — distinct categories
router.get('/categories', async (req, res, next) => {
  try {
    const results = await prisma.product.findMany({
      where: { showInCatalog: true },
      select: { category: true },
      distinct: ['category'],
      orderBy: { category: 'asc' },
    });
    res.json(results.map((r) => r.category));
  } catch (err) {
    next(err);
  }
});

// GET /api/npd — all NPD stages with product info (supports filters)
router.get('/npd', async (req, res, next) => {
  try {
    const productWhere = buildProductWhere(req.query);
    const stages = await prisma.npdStage.findMany({
      where: Object.keys(productWhere).length ? { product: productWhere } : undefined,
      include: { product: { select: { id: true, name: true, category: true, family: true, productLine: true } } },
    });
    res.json(stages);
  } catch (err) { next(err); }
});

// Fields an initiative can be created/updated with, and how each is cleaned.
const INITIATIVE_FIELDS = {
  initiativeName: 'required', portfolio: 'required', productFamily: 'required',
  productLine: 'required', roadmapCategory: 'required', fy: 'required', quarter: 'required',
  status: 'text', market: 'text', roadmapHorizon: 'text', roadmapType: 'text',
  investmentCanvas: 'text', primaryInvestmentDriver: 'text', description: 'text',
  groupOwner: 'text', vbiReview: 'text', vbiTargetPortfolio: 'text', aiFlag: 'text',
  localItImpact: 'text', vbiResponse: 'text',
  capex: 'number', opex: 'number', stages: 'json', dbReview: 'review',
};

// Budget review stages and the outcomes VBI can record at each
export const DB_REVIEW_STAGES = ['day1', 'day2', 'day3', 'final'];
export const DB_REVIEW_OUTCOMES = ['Approved', 'Not approved'];

// Validates a { day1, day2, day3, final } budget review object. Returns { review } or { error }.
export function cleanDbReview(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { error: 'dbReview must be an object' };
  const review = {};
  for (const stage of DB_REVIEW_STAGES) {
    const outcome = v[stage] ?? null;
    if (outcome !== null && !DB_REVIEW_OUTCOMES.includes(outcome)) {
      return { error: `DB review ${stage} must be ${DB_REVIEW_OUTCOMES.join(' or ')}, or empty` };
    }
    review[stage] = outcome;
  }
  return { review };
}

// NPD-level VBI importance rolled up from its epics: any High → High; otherwise any
// Mid → Medium; otherwise all Low → Low. Unrated / no-response epics don't count.
export function npdImportance(epicLevels) {
  if (epicLevels.includes('High')) return 'High';
  if (epicLevels.includes('Mid')) return 'Medium';
  if (epicLevels.includes('Low')) return 'Low';
  return 'Not rated';
}

// Returns { data } or { error }. With partial=true, only the fields present are validated.
function cleanInitiative(body, partial) {
  const data = {};
  for (const [k, kind] of Object.entries(INITIATIVE_FIELDS)) {
    if (body[k] === undefined) {
      if (kind === 'required' && !partial) return { error: `${k} is required` };
      continue;
    }
    const v = body[k];
    if (kind === 'required') {
      if (typeof v !== 'string' || !v.trim()) return { error: `${k} cannot be empty` };
      data[k] = v.trim();
    } else if (kind === 'text') {
      data[k] = v == null || String(v).trim() === '' ? null : String(v).trim();
    } else if (kind === 'number') {
      if (v == null || v === '') data[k] = null;
      else if (isNaN(parseFloat(v))) return { error: `${k} must be a number` };
      else data[k] = parseFloat(v);
    } else if (kind === 'json') {
      if (v === null || typeof v !== 'object') return { error: `${k} must be an object` };
      data[k] = v;
    } else if (kind === 'review') {
      const { review, error } = cleanDbReview(v);
      if (error) return { error };
      data[k] = review;
    }
  }
  if (data.quarter && !['Q1', 'Q2', 'Q3', 'Q4'].includes(data.quarter)) return { error: 'quarter must be Q1–Q4' };
  if (data.fy && !/^FY\d{2}$/.test(data.fy)) return { error: 'fy must look like FY28' };
  if (data.status === null) delete data.status;
  if (data.market === null) delete data.market;
  return { data };
}

// POST /api/products/npd-initiatives — create new initiative
router.post('/npd-initiatives', async (req, res, next) => {
  try {
    const { data, error } = cleanInitiative(req.body, false);
    if (error) return res.status(400).json({ error });
    const initiative = await prisma.npdInitiative.create({
      data: { market: 'VBI', status: 'Not Started', ...data },
    });
    res.status(201).json(initiative);
  } catch (err) { next(err); }
});

// DELETE /api/products/npd-initiatives/:id
router.delete('/npd-initiatives/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
    // Epics reference initiatives by id string (no FK), so remove them explicitly
    await prisma.$transaction([
      prisma.npdEpic.deleteMany({ where: { initiativeId: String(id) } }),
      prisma.npdInitiative.delete({ where: { id } }),
    ]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// PUT /api/products/npd-initiatives/:id — update initiative fields (stages, status, etc.)
router.put('/npd-initiatives/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
    const { data, error } = cleanInitiative(req.body, true);
    if (error) return res.status(400).json({ error });
    if (data.dbReview) {
      // Log it when the review edit moves the initiative in or out of scope automatically
      const current = await prisma.npdInitiative.findUnique({ where: { id }, select: { dbReview: true, scopeHistory: true } });
      const entry = current && autoScopeEntry(current.dbReview, data.dbReview, req.user?.email);
      if (entry) data.scopeHistory = appendHistory(current.scopeHistory, entry);
    }
    const updated = await prisma.npdInitiative.update({ where: { id }, data });
    res.json(updated);
  } catch (err) { next(err); }
});

// PUT /api/products/npd-initiatives/:id/scope { status, reason } — mark an initiative out of scope
// by hand (or back to Active). It is kept, with the reason and full history of changes.
router.put('/npd-initiatives/:id/scope', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
    const current = await prisma.npdInitiative.findUnique({ where: { id }, select: { scopeStatus: true, scopeHistory: true } });
    if (!current) return res.status(404).json({ error: 'Not found' });
    const { entry, error } = manualScopeEntry(current, req.body, req.user?.email);
    if (error) return res.status(400).json({ error });
    const updated = await prisma.npdInitiative.update({
      where: { id },
      data: { scopeStatus: entry.status, scopeHistory: appendHistory(current.scopeHistory, entry) },
    });
    res.json(updated);
  } catch (err) { next(err); }
});

// GET /api/products/npd-initiatives — NPD roadmap initiatives (supports filters)
router.get('/npd-initiatives', async (req, res, next) => {
  try {
    const { category, family, productLine, q, fy, status, roadmapCategory } = req.query;
    const where = {};
    if (category) where.portfolio = category;
    if (family) where.productFamily = family;
    if (productLine) where.productLine = productLine;
    if (fy) where.fy = fy;
    if (status) where.status = status;
    if (roadmapCategory) where.roadmapCategory = roadmapCategory;
    if (q) {
      where.OR = [
        { initiativeName: { contains: q, mode: 'insensitive' } },
        { productFamily: { contains: q, mode: 'insensitive' } },
        { productLine: { contains: q, mode: 'insensitive' } },
        { portfolio: { contains: q, mode: 'insensitive' } },
        { investmentCanvas: { contains: q, mode: 'insensitive' } },
      ];
    }
    const [rows, epicCounts] = await Promise.all([
      prisma.npdInitiative.findMany({
        where,
        orderBy: [{ fy: 'asc' }, { quarter: 'asc' }, { portfolio: 'asc' }],
      }),
      prisma.npdEpic.findMany({ select: { initiativeId: true, vbiImportance: true, scopeStatus: true, dbReview: true } }),
    ]);
    // Epic count and the importance levels of each initiative's in-scope epics
    // (out-of-scope epics, by hand or by a 'Not approved' budget review, are kept but don't count)
    const epicsById = new Map();
    for (const c of epicCounts) {
      const e = epicsById.get(c.initiativeId) || { count: 0, outOfScope: 0, levels: [] };
      if (isOutOfScope(c)) { e.outOfScope += 1; epicsById.set(c.initiativeId, e); continue; }
      e.count += 1;
      if (c.vbiImportance) e.levels.push(c.vbiImportance);
      epicsById.set(c.initiativeId, e);
    }
    const initiatives = rows.map((i) => {
      const e = epicsById.get(String(i.id));
      return { ...i, epicCount: e?.count || 0, outOfScopeEpicCount: e?.outOfScope || 0, npdImportance: e?.count ? npdImportance(e.levels) : null };
    });

    // Compute summary stats
    const statusCounts = {};
    const categoryCounts = {};
    const portfolioCounts = {};
    const quarterCounts = {};
    for (const i of initiatives) {
      statusCounts[i.status] = (statusCounts[i.status] || 0) + 1;
      categoryCounts[i.roadmapCategory] = (categoryCounts[i.roadmapCategory] || 0) + 1;
      portfolioCounts[i.portfolio] = (portfolioCounts[i.portfolio] || 0) + 1;
      const key = `${i.fy} ${i.quarter}`;
      quarterCounts[key] = (quarterCounts[key] || 0) + 1;
    }

    res.json({
      initiatives,
      summary: { total: initiatives.length, statusCounts, categoryCounts, portfolioCounts, quarterCounts },
    });
  } catch (err) { next(err); }
});

// GET /api/costs — all costs with product info (supports filters)
router.get('/costs', async (req, res, next) => {
  try {
    const productWhere = buildProductWhere(req.query);
    const costs = await prisma.productCost.findMany({
      where: Object.keys(productWhere).length ? { product: productWhere } : undefined,
      include: { product: { select: { id: true, name: true, category: true, family: true } } },
      orderBy: { fy: 'desc' },
    });
    res.json(costs);
  } catch (err) { next(err); }
});

// GET /api/coverage — all coverage with product info (supports filters)
router.get('/coverage', async (req, res, next) => {
  try {
    const productWhere = buildProductWhere(req.query);
    const coverage = await prisma.countryCoverage.findMany({
      where: Object.keys(productWhere).length ? { product: productWhere } : undefined,
      include: { product: { select: { id: true, name: true, category: true } } },
    });
    res.json(coverage);
  } catch (err) { next(err); }
});

// GET /api/sla — all SLA data with product info (supports filters)
router.get('/sla', async (req, res, next) => {
  try {
    const productWhere = buildProductWhere(req.query);
    const sla = await prisma.slaData.findMany({
      where: Object.keys(productWhere).length ? { product: productWhere } : undefined,
      include: { product: { select: { id: true, name: true, category: true } } },
    });
    res.json(sla);
  } catch (err) { next(err); }
});

// GET /api/products/:id — full detail with all relations
router.get('/:id', async (req, res, next) => {
  try {
    const product = await prisma.product.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        costs: true,
        npd: true,
        trading: true,
        coverage: true,
        sla: true,
      },
    });
    if (!product) return res.status(404).json({ error: 'Product not found' });
    // The product's own business case if it has one, otherwise its product line's
    const bizCase = await prisma.businessCase.findUnique({
      where: { productFamily_productLine_productName: { productFamily: product.family, productLine: product.productLine, productName: product.name } },
    }) || await prisma.businessCase.findUnique({
      where: { productFamily_productLine_productName: { productFamily: product.family, productLine: product.productLine, productName: '' } },
    });
    // Products without uploaded trading data show the placeholder profile (flagged)
    res.json({ ...product, bizCase, trading: tradingRowsFor(product, product.trading, DEFAULT_TRADING_FY) });
  } catch (err) {
    next(err);
  }
});

// POST /api/products
router.post('/', async (req, res, next) => {
  try {
    const product = await prisma.product.create({ data: req.body });
    res.status(201).json(product);
  } catch (err) {
    next(err);
  }
});

// PUT /api/products/:id
router.put('/:id', async (req, res, next) => {
  try {
    const product = await prisma.product.update({
      where: { id: parseInt(req.params.id) },
      data: req.body,
    });
    res.json(product);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/:id/costs
router.get('/:id/costs', async (req, res, next) => {
  try {
    const costs = await prisma.productCost.findMany({
      where: { productId: parseInt(req.params.id) },
    });
    res.json(costs);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/:id/npd
router.get('/:id/npd', async (req, res, next) => {
  try {
    const npd = await prisma.npdStage.findUnique({
      where: { productId: parseInt(req.params.id) },
    });
    res.json(npd);
  } catch (err) {
    next(err);
  }
});

// PUT /api/products/:id/npd
router.put('/:id/npd', async (req, res, next) => {
  try {
    const npd = await prisma.npdStage.upsert({
      where: { productId: parseInt(req.params.id) },
      create: { productId: parseInt(req.params.id), ...req.body },
      update: req.body,
    });
    res.json(npd);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/:id/trading
router.get('/:id/trading', async (req, res, next) => {
  try {
    const trading = await prisma.tradingData.findMany({
      where: { productId: parseInt(req.params.id) },
    });
    res.json(trading);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/:id/coverage
router.get('/:id/coverage', async (req, res, next) => {
  try {
    const coverage = await prisma.countryCoverage.findMany({
      where: { productId: parseInt(req.params.id) },
    });
    res.json(coverage);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/:id/sla
router.get('/:id/sla', async (req, res, next) => {
  try {
    const sla = await prisma.slaData.findUnique({
      where: { productId: parseInt(req.params.id) },
    });
    res.json(sla);
  } catch (err) {
    next(err);
  }
});

// GET /api/products/:id/bizcase — the product's own business case, otherwise its line's
router.get('/:id/bizcase', async (req, res, next) => {
  try {
    const product = await prisma.product.findUnique({ where: { id: parseInt(req.params.id) }, select: { name: true, family: true, productLine: true } });
    if (!product) return res.status(404).json({ error: 'Product not found' });
    const key = (productName) => ({ productFamily_productLine_productName: { productFamily: product.family, productLine: product.productLine, productName } });
    const bc = await prisma.businessCase.findUnique({ where: key(product.name) }) || await prisma.businessCase.findUnique({ where: key('') });
    res.json(bc);
  } catch (err) {
    next(err);
  }
});

export default router;
