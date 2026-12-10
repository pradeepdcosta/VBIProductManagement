import { Router } from 'express';
import multer from 'multer';
import XLSX from 'xlsx';
import prisma from '../lib/prisma.js';
import { STANDARD_ACTIVITIES } from './npdEpics.js';
import { readSheet as readSheetShared, sameText, isBlank } from '../lib/sheets.js';
import { TAXONOMY_SHOW_COLUMN } from '../lib/dataFormats.js';
import { parsePortalColumns, parseReviews, mergeStages, STAGES } from '../lib/npdFormat.js';
import { autoScopeEntry, appendHistory } from '../lib/scope.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];

// ─── Helpers ──────────────────────────────────────────────────────────────────

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const orNull = (v) => str(v) || null;

// Find the sheet whose header row contains every required column, and return
// its rows as objects keyed by header. Header may not be on the first row.
function readSheet(buffer, requiredHeaders) {
  const wb = XLSX.read(buffer, { cellDates: true });
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
    const headerIdx = grid.findIndex((row) => requiredHeaders.every((h) => row.map(str).includes(h)));
    if (headerIdx === -1) continue;
    const headers = grid[headerIdx].map(str);
    const rows = grid.slice(headerIdx + 1)
      .filter((row) => row.some((c) => str(c)))
      .map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i] instanceof Date ? row[i].toISOString().slice(0, 10) : row[i]])));
    return { sheetName: name, rows };
  }
  return null;
}

function requireFile(req, res) {
  if (!req.file) {
    res.status(400).json({ error: 'No file uploaded' });
    return false;
  }
  return true;
}

// ─── Product taxonomy ─────────────────────────────────────────────────────────

const TAXONOMY_HEADERS = ['Product Offering ID', 'Product Name', 'Product Portfolio Name', 'Product Family Name', 'Product Line Name'];

// A product is shown in the catalog when VBI Portal List = Yes, or the
// New VBI Checked review says Yes / Move to VBI.
function defaultVisibility(portalList, vbiChecked) {
  const p = portalList.toLowerCase();
  const c = vbiChecked.toLowerCase();
  return p === 'yes' || c === 'yes' || c === 'move to vbi';
}

function parseYesNo(v) {
  const t = str(v).toLowerCase();
  if (['yes', 'y', 'true'].includes(t)) return true;
  if (['no', 'n', 'false'].includes(t)) return false;
  return undefined;
}

// Visibility of an imported row: the file's Show in Catalog, else a choice made in the portal,
// else the Yes / Move to VBI rule. override = remembered on future uploads.
function importedVisibility(p, match) {
  const saved = match?.taxonomy?._visibilityOverride;
  const show = typeof p.fileShow === 'boolean' ? p.fileShow : typeof saved === 'boolean' ? saved : p.defaultShow;
  // a choice made in the portal stays remembered while the file agrees with it
  return { show, override: show === saved || show !== p.defaultShow ? show : undefined };
}

function parseTaxonomyRow(r) {
  const portalList = str(r['VBI Portal List']);
  const vbiChecked = str(r['New VBI Checked']);
  const managerEmail = orNull(r['Product Manager Email']);
  return {
    offeringId: str(r['Product Offering ID']),
    name: str(r['Product Name']),
    category: str(r['Product Portfolio Name']) || 'Unassigned',
    family: str(r['Product Family Name']) || 'Unassigned',
    productLine: str(r['Product Line Name']) || 'Unassigned',
    market: orNull(r['Market']),
    mainLifecycle: orNull(r['Main Lifecycle Stage']),
    lifecycleStage: orNull(r['Lifecycle Stage']),
    status: str(r['Main Lifecycle Stage']) || 'Live',
    portalList: portalList || null,
    vbiChecked: vbiChecked || null,
    managerEmail,
    owner: managerEmail ? managerEmail.split(';')[0].trim() : 'VBI Product Team',
    description: orNull(r['Product Offering Description']),
    taxonomy: Object.fromEntries(Object.entries(r).filter(([k]) => k && k !== TAXONOMY_SHOW_COLUMN).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])),
    defaultShow: defaultVisibility(portalList, vbiChecked),
    // "Show in Catalog" (written by the portal's taxonomy export): Yes / No sets visibility
    // explicitly; blank, or the original taxonomy file without that column, follows the rule.
    fileShow: parseYesNo(r[TAXONOMY_SHOW_COLUMN]),
  };
}

// Work out what an import would do, without writing anything.
async function planTaxonomy(buffer) {
  const sheet = readSheet(buffer, TAXONOMY_HEADERS);
  if (!sheet) throw Object.assign(new Error(`No sheet with columns: ${TAXONOMY_HEADERS.join(', ')}`), { status: 400 });

  const incoming = sheet.rows.map(parseTaxonomyRow).filter((p) => p.offeringId && p.name);
  const existing = await prisma.product.findMany({
    include: { sla: { select: { id: true } }, _count: { select: { costs: true, trading: true, coverage: true } } },
  });

  const byOffering = new Map(existing.filter((p) => p.offeringId).map((p) => [p.offeringId, p]));
  // Legacy products (no offering ID) can be adopted by name so their linked data survives.
  // Names are compared ignoring case, spaces and punctuation ("IPVPN" = "IP-VPN").
  const nameKey = (n) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
  const hasLinkedData = (p) => p.sla || p._count.costs || p._count.trading || p._count.coverage;
  const legacyByName = new Map();
  for (const p of existing.filter((e) => !e.offeringId)) {
    const k = nameKey(p.name);
    // Where duplicate legacy names exist, prefer the one carrying linked data
    if (!legacyByName.has(k) || (!hasLinkedData(legacyByName.get(k)) && hasLinkedData(p))) legacyByName.set(k, p);
  }

  // When a name appears twice in the file, let the row shown in the catalog adopt the legacy product.
  const ordered = [...incoming].sort((a, b) => Number(b.defaultShow) - Number(a.defaultShow));
  const claimed = new Set();
  const actions = [];
  for (const p of ordered) {
    let match = byOffering.get(p.offeringId);
    let matchedBy = 'offeringId';
    if (!match) {
      const legacy = legacyByName.get(nameKey(p.name));
      if (legacy && !claimed.has(legacy.id)) { match = legacy; matchedBy = 'name'; }
    }
    if (match) claimed.add(match.id);
    actions.push({ product: p, match, matchedBy });
  }

  // Products added by hand in Admin are kept even though the file doesn't list them
  const isManual = (p) => p.taxonomy?._source === 'manual';
  const unclaimed = existing.filter((p) => !claimed.has(p.id));
  const toDelete = unclaimed.filter((p) => !isManual(p));
  const keptManual = unclaimed.filter(isManual);
  const hasLinked = hasLinkedData;
  const shown = actions.filter((a) => importedVisibility(a.product, a.match).show);

  const byPortfolio = {};
  for (const a of shown) byPortfolio[a.product.category] = (byPortfolio[a.product.category] || 0) + 1;

  return {
    sheetName: sheet.sheetName,
    actions,
    toDelete,
    summary: {
      rowsInFile: incoming.length,
      toCreate: actions.filter((a) => !a.match).length,
      toUpdate: actions.filter((a) => a.match).length,
      adoptedByName: actions.filter((a) => a.matchedBy === 'name' && a.match).length,
      toDelete: toDelete.length,
      keptAddedInPortal: keptManual.map((p) => p.name),
      shownInCatalog: shown.length + keptManual.filter((p) => p.showInCatalog).length,
      hiddenInCatalog: incoming.length - shown.length + keptManual.filter((p) => !p.showInCatalog).length,
      shownByPortfolio: byPortfolio,
      linkedDataKept: actions.filter((a) => a.match && hasLinked(a.match)).map((a) => a.product.name),
      linkedDataLost: toDelete.filter(hasLinked).map((p) => p.name),
    },
  };
}

// True when an import row would not change a stored product (so it isn't rewritten)
function productUnchanged(current, data) {
  return Object.entries(data).every(([k, v]) => {
    if (k === 'taxonomy') {
      const a = current.taxonomy || {};
      return [...new Set([...Object.keys(a), ...Object.keys(v || {})])].every((t) => (typeof a[t] === 'boolean' || typeof v?.[t] === 'boolean' ? a[t] === v?.[t] : sameText(a[t], v?.[t])));
    }
    return typeof v === 'boolean' ? current[k] === v : sameText(current[k], v);
  });
}

// POST /api/admin/taxonomy?apply=1 — upload the product taxonomy.
// Without apply=1 it only returns the preview.
router.post('/taxonomy', upload.single('file'), async (req, res, next) => {
  try {
    if (!requireFile(req, res)) return;
    const plan = await planTaxonomy(req.file.buffer);
    if (req.query.apply !== '1') return res.json({ preview: true, ...plan.summary });

    await prisma.$transaction(async (tx) => {
      for (const { product: p, match } of plan.actions) {
        const { show, override } = importedVisibility(p, match);
        const taxonomy = { ...p.taxonomy };
        if (typeof override === 'boolean') taxonomy._visibilityOverride = override;
        if (match?.taxonomy?._source) taxonomy._source = match.taxonomy._source; // added in portal
        const data = {
          offeringId: p.offeringId,
          name: p.name,
          category: p.category,
          family: p.family,
          productLine: p.productLine,
          market: p.market,
          mainLifecycle: p.mainLifecycle,
          lifecycleStage: p.lifecycleStage,
          status: p.status,
          portalList: p.portalList,
          vbiChecked: p.vbiChecked,
          managerEmail: p.managerEmail,
          owner: p.owner,
          description: p.description,
          taxonomy,
          showInCatalog: show,
        };
        if (match && productUnchanged(match, data)) continue;
        if (match) await tx.product.update({ where: { id: match.id }, data });
        else await tx.product.create({ data });
      }
      if (plan.toDelete.length) {
        await tx.product.deleteMany({ where: { id: { in: plan.toDelete.map((p) => p.id) } } });
      }
    }, { timeout: 120000 });

    res.json({ preview: false, ...plan.summary, message: `Taxonomy imported: ${plan.summary.rowsInFile} products, ${plan.summary.shownInCatalog} shown in catalog` });
  } catch (err) { next(err); }
});

// GET /api/admin/products — full taxonomy list (shown and hidden)
router.get('/products', async (req, res, next) => {
  try {
    const products = await prisma.product.findMany({
      select: ADMIN_PRODUCT_SELECT,
      orderBy: [{ category: 'asc' }, { family: 'asc' }, { productLine: 'asc' }, { name: 'asc' }],
    });
    res.json(products.map(toAdminProduct));
  } catch (err) { next(err); }
});

const ADMIN_PRODUCT_SELECT = {
  id: true, offeringId: true, name: true, category: true, family: true, productLine: true,
  market: true, mainLifecycle: true, lifecycleStage: true, portalList: true, vbiChecked: true,
  managerEmail: true, description: true, showInCatalog: true, taxonomy: true,
};

function toAdminProduct({ taxonomy, ...p }) {
  return {
    ...p,
    manualVisibility: typeof taxonomy?._visibilityOverride === 'boolean',
    addedInPortal: taxonomy?._source === 'manual',
  };
}

// Editable product fields → matching column in the taxonomy file, so the stored
// copy of the row stays consistent with what the portal shows.
const PRODUCT_FIELDS = {
  offeringId: 'Product Offering ID',
  name: 'Product Name',
  category: 'Product Portfolio Name',
  family: 'Product Family Name',
  productLine: 'Product Line Name',
  market: 'Market',
  mainLifecycle: 'Main Lifecycle Stage',
  lifecycleStage: 'Lifecycle Stage',
  portalList: 'VBI Portal List',
  vbiChecked: 'New VBI Checked',
  managerEmail: 'Product Manager Email',
  description: 'Product Offering Description',
};
const REQUIRED_PRODUCT_FIELDS = ['name', 'category', 'family', 'productLine'];

// Validate an admin product form and build the Prisma data for it.
function buildProductData(body, current) {
  const values = {};
  for (const k of Object.keys(PRODUCT_FIELDS)) {
    if (body[k] !== undefined) values[k] = str(body[k]) || null;
    else if (current) values[k] = current[k] ?? null;
    else values[k] = null;
  }
  for (const k of REQUIRED_PRODUCT_FIELDS) {
    if (!values[k]) return { error: `${k === 'productLine' ? 'Product line' : k[0].toUpperCase() + k.slice(1)} is required` };
  }
  if (values.managerEmail && !values.managerEmail.split(';').every((e) => /^\S+@\S+\.\S+$/.test(e.trim()))) {
    return { error: 'Product manager email is not a valid email address' };
  }

  const taxonomy = { ...(current?.taxonomy || {}) };
  for (const [k, column] of Object.entries(PRODUCT_FIELDS)) taxonomy[column] = values[k] ?? '';
  if (!current) taxonomy._source = 'manual';

  // Visibility: follow the Yes / Move to VBI rule unless the admin chose otherwise
  const ruleShow = defaultVisibility(values.portalList || '', values.vbiChecked || '');
  let showInCatalog = ruleShow;
  if (typeof body.showInCatalog === 'boolean') showInCatalog = body.showInCatalog;
  else if (typeof taxonomy._visibilityOverride === 'boolean') showInCatalog = taxonomy._visibilityOverride;
  if (showInCatalog === ruleShow) delete taxonomy._visibilityOverride;
  else taxonomy._visibilityOverride = showInCatalog;

  return {
    data: {
      ...values,
      status: values.mainLifecycle || 'Live',
      owner: values.managerEmail ? values.managerEmail.split(';')[0].trim() : 'VBI Product Team',
      showInCatalog,
      taxonomy,
    },
  };
}

function productWriteError(err, res, next) {
  if (err.code === 'P2002') return res.status(409).json({ error: 'Another product already uses that Product Offering ID' });
  if (err.code === 'P2025') return res.status(404).json({ error: 'Product not found' });
  return next(err);
}

// POST /api/admin/products — add a product by hand (kept on future taxonomy uploads)
router.post('/products', async (req, res, next) => {
  try {
    const { data, error } = buildProductData(req.body, null);
    if (error) return res.status(400).json({ error });
    const created = await prisma.product.create({ data, select: ADMIN_PRODUCT_SELECT });
    res.status(201).json(toAdminProduct(created));
  } catch (err) { productWriteError(err, res, next); }
});

// PUT /api/admin/products/:id — edit a product's taxonomy fields
router.put('/products/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
    const current = await prisma.product.findUnique({ where: { id }, select: ADMIN_PRODUCT_SELECT });
    if (!current) return res.status(404).json({ error: 'Product not found' });
    const { data, error } = buildProductData(req.body, current);
    if (error) return res.status(400).json({ error });
    const updated = await prisma.product.update({ where: { id }, data, select: ADMIN_PRODUCT_SELECT });
    res.json(toAdminProduct(updated));
  } catch (err) { productWriteError(err, res, next); }
});

// DELETE /api/admin/products/:id — removes the product and its linked data
router.delete('/products/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
    await prisma.product.delete({ where: { id } });
    res.json({ ok: true });
  } catch (err) { productWriteError(err, res, next); }
});

// PATCH /api/admin/products/:id — show/hide a product in the catalog.
// The manual choice is remembered and survives future taxonomy uploads.
router.patch('/products/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id) || typeof req.body.showInCatalog !== 'boolean') return res.status(400).json({ error: 'id and boolean showInCatalog required' });
    const current = await prisma.product.findUnique({ where: { id }, select: { taxonomy: true } });
    if (!current) return res.status(404).json({ error: 'Product not found' });
    const updated = await prisma.product.update({
      where: { id },
      data: { showInCatalog: req.body.showInCatalog, taxonomy: { ...(current.taxonomy || {}), _visibilityOverride: req.body.showInCatalog } },
      select: ADMIN_PRODUCT_SELECT,
    });
    res.json(toAdminProduct(updated));
  } catch (err) { next(err); }
});

// ─── NPD cycle import ─────────────────────────────────────────────────────────

const NPD_HEADERS = ['Level', 'NPD ID', 'NPD Action'];

const EPIC_CATEGORY_TO_ROADMAP = {
  'new product development': 'Product Launch',
  'market expansion': 'Product Launch',
  'new capability/feature': 'Feature Release',
  'cx improvement': 'Feature Release',
  'technical enabler/enhancement': 'Technical Enabler',
  'cross portfolio': 'Technical Enabler',
  'compliance': 'Technical Enabler',
  'simplification/cost saving': 'Product Rationalization',
  'rationalisation': 'Product Rationalization',
  'innovation/seedcorn': 'Aspirational',
};

const DRIVER_TO_ROADMAP = {
  'new product': 'Product Launch',
  'market expansion': 'Product Launch',
  'product enhancements': 'Feature Release',
  'technical enabler': 'Technical Enabler',
  'rationalisation': 'Product Rationalization',
  'simplification/ cost saving': 'Product Rationalization',
  'simplification/cost saving': 'Product Rationalization',
  'innovation/ seedcorn': 'Aspirational',
  'innovation/seedcorn': 'Aspirational',
};

// Roadmap category = most common category across the action's epics, with the
// investment driver counted twice and used to break ties.
function inferRoadmapCategory(driver, epics) {
  const fromDriver = DRIVER_TO_ROADMAP[driver.toLowerCase()];
  const votes = {};
  for (const e of epics) {
    const c = EPIC_CATEGORY_TO_ROADMAP[str(e['Epic Category']).toLowerCase()];
    if (c) votes[c] = (votes[c] || 0) + 1;
  }
  if (fromDriver) votes[fromDriver] = (votes[fromDriver] || 0) + 2;
  const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1] || (a[0] === fromDriver ? -1 : b[0] === fromDriver ? 1 : 0));
  return ranked[0]?.[0] || fromDriver || 'Feature Release';
}

// Reads the NPD file: the NPD cycle's own columns plus the portal's columns written by the NPD
// export (Portal ID, quarter, status, category, budgets, scope, stage gates, epic budget reviews).
// Action rows have Level = NPD Action; epic rows Level = Epic, linked to their action by NPD ID
// (or, when that is blank, to the action row above them).
function parseNpd(buffer) {
  const sheet = readSheetShared(buffer, NPD_HEADERS);
  if (!sheet) throw Object.assign(new Error(`No sheet with columns: ${NPD_HEADERS.join(', ')}`), { status: 400 });

  const problems = [];
  const actions = [];
  const byExt = new Map();
  const pendingEpics = [];
  let previous = null;
  let placeholderEpics = 0;

  for (const r of sheet.rows) {
    const level = str(r.Level).toLowerCase();
    if (level === 'npd action') {
      const externalId = parseInt(r['NPD ID']) || null;
      const portal = parsePortalColumns(r, 'action');
      problems.push(...portal.errors);
      previous = null;
      if (!str(r['NPD Action'])) { problems.push(`row ${r.__line}: NPD Action is blank`); continue; }
      if (!externalId && !portal.values.portalId) { problems.push(`row ${r.__line}: NPD ID is blank`); continue; }
      if (externalId && byExt.has(externalId)) { problems.push(`row ${r.__line}: NPD ID ${externalId} appears on more than one NPD Action row`); continue; }
      const driver = str(r['Investment Driver']);
      const action = {
        externalId,
        line: r.__line,
        portal: portal.values,
        reviews: parseReviews(r),
        fields: {
          market: 'VBI',
          portfolio: str(r.Portfolio) || 'Unassigned',
          productFamily: str(r['Product Family']) || 'Unassigned',
          productLine: str(r['Product Line']) || 'Unassigned',
          initiativeName: str(r['NPD Action']),
          primaryInvestmentDriver: driver || null,
          groupOwner: orNull(r['Group Owner']),
          vbiReview: orNull(r['VBI Review (Day 1)']),
          vbiTargetPortfolio: orNull(r['VBI Target Portfolio?']),
          aiFlag: orNull(r['AI?']),
          localItImpact: orNull(r['Local IT Impact?']),
          vbiResponse: orNull(r['VBI NPD Action Response']),
        },
        driver,
        epicRows: [],
        epics: [],
      };
      actions.push(action);
      if (externalId) byExt.set(externalId, action);
      previous = action;
    } else if (level === 'epic') {
      if (!str(r.Epic)) { placeholderEpics++; continue; }
      pendingEpics.push({ r, previous });
    }
  }

  for (const { r, previous: above } of pendingEpics) {
    const ext = parseInt(r['NPD ID']);
    const parent = ext ? byExt.get(ext) : above;
    if (!parent) { problems.push(`row ${r.__line}: epic "${str(r.Epic)}" has no NPD Action row${ext ? ` with NPD ID ${ext}` : ' above it'}`); continue; }
    const portal = parsePortalColumns(r, 'epic');
    problems.push(...portal.errors);
    parent.epicRows.push(r);
    parent.epics.push({
      line: r.__line,
      portal: portal.values,
      reviews: parseReviews(r),
      fields: {
        externalEpicId: parseInt(r['Epic ID']) || null,
        epicName: str(r.Epic),
        description: orNull(r['Epic Details']),
        epicCategory: orNull(r['Epic Category']),
        vbiTargetPortfolio: orNull(r['VBI Target Portfolio?']),
        groupAccountability: orNull(r['Group Accountability']),
        vbiAccountability: orNull(r['VBI (Market) Accountability']),
        vbiImportance: orNull(r['VBI Importance']),
        vbiResponse: orNull(r['VBI Epic Response']),
        checkFlag: orNull(r['Check Flag']),
      },
    });
  }
  for (const a of actions) a.roadmapCategory = inferRoadmapCategory(a.driver, a.epicRows);

  if (problems.length) {
    const listed = problems.slice(0, 25).join('; ');
    throw Object.assign(new Error(`Nothing was imported — ${problems.length} problem${problems.length === 1 ? '' : 's'} in the file: ${listed}${problems.length > 25 ? ` …and ${problems.length - 25} more` : ''}`), { status: 400, problems });
  }
  return { sheetName: sheet.sheetName, actions, placeholderEpics };
}

// Spread new actions across Q1–Q4, interleaving portfolios so each quarter gets a mix.
function staggerQuarters(actions) {
  const sorted = [...actions].sort((a, b) => a.fields.portfolio.localeCompare(b.fields.portfolio) || (a.externalId || 0) - (b.externalId || 0));
  const quarterOf = new Map();
  sorted.forEach((a, i) => quarterOf.set(a, QUARTERS[i % QUARTERS.length]));
  return quarterOf;
}

// ─── Working out the changes ──────────────────────────────────────────────────

const REVIEW_KEYS = ['day1', 'day2', 'day3', 'final'];
const FIELD_LABELS = {
  portfolio: 'Portfolio', productFamily: 'Product Family', productLine: 'Product Line', initiativeName: 'NPD Action',
  primaryInvestmentDriver: 'Investment Driver', groupOwner: 'Group Owner', vbiReview: 'VBI Review (Day 1) text',
  vbiTargetPortfolio: 'VBI Target Portfolio?', aiFlag: 'AI?', localItImpact: 'Local IT Impact?', vbiResponse: 'Response',
  epicName: 'Epic', description: 'Epic Details', epicCategory: 'Epic Category', groupAccountability: 'Group Accountability',
  vbiAccountability: 'VBI (Market) Accountability', vbiImportance: 'VBI Importance', checkFlag: 'Check Flag',
  quarter: 'Quarter', status: 'Status', roadmapCategory: 'Roadmap Category', capex: 'CapEx (€M)', opex: 'OpEx (€M)',
  approvedOn: 'Budget Approved On', scopeStatus: 'Scope', stages: 'Stage gates', dbReview: 'Budget reviews',
};
const shortText = (v) => {
  if (v === null || v === undefined || v === '') return '(blank)';
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  return s.length > 40 ? `${s.slice(0, 37)}…` : s;
};
const sameValue = (a, b) => {
  if (a instanceof Date || b instanceof Date) return (a ? new Date(a).toISOString().slice(0, 10) : null) === (b ? new Date(b).toISOString().slice(0, 10) : null);
  if (typeof a === 'number' || typeof b === 'number') return a != null && b != null ? Math.abs(a - b) < 1e-9 : (a ?? null) === (b ?? null);
  return sameText(a, b);
};
const reviewsDiffer = (a, b) => REVIEW_KEYS.some((k) => (a?.[k] ?? null) !== (b?.[k] ?? null));

// Imported stage values on top of the stored ones (a date of the same day is left as stored)
function mergeStageValues(existing, incoming) {
  const merged = mergeStages(existing, incoming);
  for (const [k, v] of Object.entries(incoming || {})) {
    const before = existing?.[k]?.date;
    if (v.date && before && String(before).slice(0, 10) === v.date) merged[k].date = before;
  }
  return merged;
}
const stagesDiffer = (a, b) => STAGES.some((s) => ['status', 'date'].some((f) => (a?.[s.key]?.[f] ?? null) !== (b?.[s.key]?.[f] ?? null)));

// Update data for an existing initiative / epic: file columns and portal columns that are filled
// in and differ from what is stored (a blank cell never erases). Also the scope history entries.
function updateFor(current, item, kind, by) {
  const data = {};
  const changed = [];
  const set = (field, value) => {
    if (value === null || value === undefined || value === '') return; // blank = keep
    if (sameValue(current[field], value)) return;
    data[field] = value;
    changed.push(`${FIELD_LABELS[field] || field} ${shortText(current[field])} → ${shortText(value)}`);
  };
  for (const [k, v] of Object.entries(item.fields)) {
    if (k === 'market' || k === 'externalEpicId') continue;
    // The export writes a plain Yes / No for a Day 1 review set in the portal — not new text
    if (k === 'vbiReview' && isBlank(current.vbiReview) && /^(yes|no)$/i.test(str(v))) continue;
    set(k, v);
  }
  const p = item.portal;
  if (kind === 'action') { set('quarter', p.quarter); set('status', p.status); set('roadmapCategory', p.roadmapCategory); }
  set('capex', p.capex);
  set('opex', p.opex);
  if (kind === 'epic' && p.approvedOn) set('approvedOn', new Date(p.approvedOn));
  if (p.stages) {
    const merged = mergeStageValues(current.stages, p.stages);
    if (stagesDiffer(current.stages, merged)) { data.stages = merged; changed.push('stage gates updated'); }
  }
  // Budget reviews: stages in the file are added to (not replacing) stages set in the portal
  let review = current.dbReview;
  if (Object.keys(item.reviews).length) {
    const merged = { ...(current.dbReview || {}), ...item.reviews };
    if (reviewsDiffer(current.dbReview, merged)) {
      review = merged;
      data.dbReview = { day1: null, day2: null, day3: null, final: null, ...merged };
      changed.push(`budget reviews ${REVIEW_KEYS.filter((k) => (current.dbReview?.[k] ?? null) !== (merged[k] ?? null)).map((k) => `${k} → ${merged[k]}`).join(', ')}`);
    }
  }
  // Scope: a manual change from the file is logged like one made on screen; a review change can
  // also take it out of / back into scope automatically
  const entries = [];
  if (p.scopeStatus && p.scopeStatus !== (current.scopeStatus || 'Active')) {
    data.scopeStatus = p.scopeStatus;
    entries.push({ status: p.scopeStatus, from: current.scopeStatus || 'Active', reason: p.scopeReason || 'Changed by NPD import', by: by || null, at: new Date().toISOString() });
    changed.push(`scope ${current.scopeStatus || 'Active'} → ${p.scopeStatus}`);
  }
  const auto = data.dbReview ? autoScopeEntry(current.dbReview, review, by) : null;
  if (auto) { entries.push(auto); changed.push(auto.status.toLowerCase()); }
  if (entries.length) data.scopeHistory = entries.reduce((h, e) => appendHistory(h, e), current.scopeHistory);
  return { data, changed };
}

// Data for a new initiative / epic
function createFor(item, kind, by, defaults) {
  const p = item.portal;
  const fields = Object.fromEntries(Object.entries(item.fields).filter(([, v]) => v !== null && v !== undefined));
  const data = { ...fields, ...defaults };
  if (kind === 'action') {
    if (p.quarter) data.quarter = p.quarter;
    if (p.status) data.status = p.status;
    if (p.roadmapCategory) data.roadmapCategory = p.roadmapCategory;
  }
  if (p.capex !== undefined) data.capex = p.capex;
  if (p.opex !== undefined) data.opex = p.opex;
  if (kind === 'epic' && p.approvedOn) data.approvedOn = new Date(p.approvedOn);
  if (p.stages) data.stages = p.stages;
  if (Object.keys(item.reviews).length || kind === 'action') data.dbReview = { day1: null, day2: null, day3: null, final: null, ...item.reviews };
  const entries = [];
  if (p.scopeStatus && p.scopeStatus !== 'Active') {
    data.scopeStatus = p.scopeStatus;
    entries.push({ status: p.scopeStatus, from: 'Active', reason: p.scopeReason || 'Set by NPD import', by: by || null, at: new Date().toISOString() });
  }
  const auto = autoScopeEntry({}, item.reviews, by);
  if (auto) entries.push(auto);
  if (entries.length) data.scopeHistory = entries;
  return data;
}

async function planNpd(buffer, fy, by) {
  const parsed = parseNpd(buffer);
  const existing = await prisma.npdInitiative.findMany({ where: { fy } });
  const byExt = new Map(existing.filter((e) => e.externalId != null).map((e) => [e.externalId, e]));
  const byId = new Map(existing.map((e) => [e.id, e]));
  const epics = await prisma.npdEpic.findMany({ where: { initiativeId: { in: existing.map((e) => String(e.id)) } } });

  const matched = new Set();
  const plan = [];
  const changes = [];
  const label = (a) => (a.externalId ? `NPD ${a.externalId}` : `Portal ID ${a.portal.portalId}`);
  for (const a of parsed.actions) {
    let found = a.externalId ? byExt.get(a.externalId) : null;
    // Portal ID: for rows without an NPD ID, or an initiative added in the portal
    if (!found && a.portal.portalId) {
      const byPortal = byId.get(a.portal.portalId);
      if (byPortal && (byPortal.externalId == null || byPortal.externalId === a.externalId) && !matched.has(byPortal.id)) found = byPortal;
    }
    if (found) matched.add(found.id);
    const step = { action: a, found, update: found ? updateFor(found, a, 'action', by) : null, epics: [] };
    if (step.update?.changed.length) changes.push(`${label(a)} "${shortText(a.fields.initiativeName)}": ${step.update.changed.join('; ')}`);

    const own = found ? epics.filter((e) => e.initiativeId === String(found.id)) : [];
    const epicByExt = new Map(own.filter((e) => e.externalEpicId != null).map((e) => [e.externalEpicId, e]));
    const epicById = new Map(own.map((e) => [e.id, e]));
    const claimed = new Set();
    for (const e of a.epics) {
      let match = e.fields.externalEpicId != null ? epicByExt.get(e.fields.externalEpicId) : null;
      if (!match && e.portal.portalId) {
        const byPortal = epicById.get(e.portal.portalId);
        if (byPortal && (byPortal.externalEpicId == null || byPortal.externalEpicId === e.fields.externalEpicId) && !claimed.has(byPortal.id)) match = byPortal;
      }
      if (match) claimed.add(match.id);
      const update = match ? updateFor(match, e, 'epic', by) : null;
      if (update?.changed.length) changes.push(`${label(a)} epic "${shortText(e.fields.epicName)}": ${update.changed.join('; ')}`);
      step.epics.push({ epic: e, match, update });
    }
    plan.push(step);
  }

  const newActions = plan.filter((s) => !s.found).map((s) => s.action);
  const quarterOf = staggerQuarters(newActions.filter((a) => !a.portal.quarter));
  const categories = {};
  for (const a of newActions) {
    const c = a.portal.roadmapCategory || a.roadmapCategory;
    categories[c] = (categories[c] || 0) + 1;
  }
  const allEpics = plan.flatMap((s) => s.epics);

  return {
    plan,
    quarterOf,
    summary: {
      fy,
      sheetName: parsed.sheetName,
      actionsInFile: parsed.actions.length,
      epicsInFile: allEpics.length,
      placeholderEpicsSkipped: parsed.placeholderEpics,
      initiativesToCreate: newActions.length,
      initiativesToUpdate: plan.filter((s) => s.found && s.update.changed.length).length,
      initiativesUnchanged: plan.filter((s) => s.found && !s.update.changed.length).length,
      epicsToCreate: allEpics.filter((e) => !e.match).length,
      epicsToUpdate: allEpics.filter((e) => e.match && e.update.changed.length).length,
      changeCount: changes.length,
      changes: changes.slice(0, 200),
      inDatabaseNotInFile: existing.filter((e) => !matched.has(e.id)).map((e) => e.initiativeName),
      newByRoadmapCategory: categories,
    },
  };
}

// POST /api/admin/npd?fy=FY28&apply=1 — import an NPD cycle (actions + epics) for one year.
// Without apply=1 it only returns the preview, listing every change it would make.
// Re-importing updates what the file fills in (including the portal's own columns from an NPD
// export); a blank cell keeps what the portal has, and nothing is deleted.
router.post('/npd', upload.single('file'), async (req, res, next) => {
  try {
    if (!requireFile(req, res)) return;
    const fy = str(req.query.fy).toUpperCase();
    if (!/^FY\d{2}$/.test(fy)) return res.status(400).json({ error: 'fy must look like FY28' });

    const by = req.user?.email;
    const { plan, quarterOf, summary } = await planNpd(req.file.buffer, fy, by);
    if (req.query.apply !== '1') return res.json({ preview: true, ...summary });

    let epicsCreated = 0, epicsUpdated = 0;
    await prisma.$transaction(async (tx) => {
      for (const step of plan) {
        const a = step.action;
        let initiative = step.found;
        if (!initiative) {
          initiative = await tx.npdInitiative.create({
            data: createFor(a, 'action', by, {
              externalId: a.externalId,
              fy,
              quarter: quarterOf.get(a) || 'Q1',
              status: 'Not Started',
              roadmapCategory: a.roadmapCategory,
              stages: {},
            }),
          });
        } else if (Object.keys(step.update.data).length) {
          await tx.npdInitiative.update({ where: { id: initiative.id }, data: step.update.data });
        }
        const initiativeId = String(initiative.id);
        for (const { epic, match, update } of step.epics) {
          if (match) {
            if (Object.keys(update.data).length) { await tx.npdEpic.update({ where: { id: match.id }, data: update.data }); epicsUpdated++; }
          } else {
            await tx.npdEpic.create({ data: { ...createFor(epic, 'epic', by, {}), initiativeId, activities: { create: STANDARD_ACTIVITIES } } });
            epicsCreated++;
          }
        }
      }
    }, { timeout: 180000 });

    res.json({
      preview: false, ...summary, epicsCreated, epicsUpdated,
      message: `${fy} NPD imported: ${summary.initiativesToCreate} new and ${summary.initiativesToUpdate} updated initiatives, ${epicsCreated} new and ${epicsUpdated} updated epics`,
    });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message, problems: err.problems });
    next(err);
  }
});

export default router;
