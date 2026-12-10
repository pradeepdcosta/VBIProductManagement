// Layout of the NPD file ("NPD Actions & Epics" sheet): the columns of the NPD cycle file the
// team receives, followed by the portal's own columns. The NPD export writes this layout and the
// Admin → NPD Import reads it, so an exported file can be edited and imported back.

import { str, cellNumber, cellDate, isoDate, isBlank } from './sheets.js';

export const NPD_SHEET = 'NPD Actions & Epics';

// Budget review stages: portal key → file column. Cells hold Yes / No (or text starting with them).
export const REVIEW_COLUMNS = [
  { key: 'day1', header: 'VBI Review (Day 1)' },
  { key: 'day2', header: 'VBI Review (Day 2)' },
  { key: 'day3', header: 'VBI Review (Day 3)' },
  { key: 'final', header: 'VBI Review (Final)' },
];

// Columns of the NPD cycle file, in its order (budget review columns for Day 2/3/Final added)
export const NPD_FILE_COLUMNS = [
  'Level', 'NPD ID', 'Epic ID', 'Portfolio', 'Product Family', 'Product Line', 'NPD Action', 'Epic',
  'Investment Driver', 'Epic Category', 'Group Owner',
  'VBI Review (Day 1)', 'VBI Review (Day 2)', 'VBI Review (Day 3)', 'VBI Review (Final)',
  'VBI Target Portfolio?', 'AI?', 'Local IT Impact?', 'VBI NPD Action Response', 'ICID', 'Epic Details',
  'Group Accountability', 'VBI (Market) Accountability', 'VBI Importance', 'VBI Epic Response',
  '# Epics', 'High', 'Mid', 'Low', 'No response', 'Check Flag',
];

export const STAGES = [
  { key: 'concept', label: 'Concept' },
  { key: 'bizCase', label: 'Business Case' },
  { key: 'development', label: 'Development' },
  { key: 'deliveryReadiness', label: 'Delivery Readiness' },
  { key: 'regulatoryCompliance', label: 'Regulatory & Compliance' },
  { key: 'commercialApproval', label: 'Commercial Approval' },
  { key: 'gtm', label: 'GTM' },
  { key: 'channelPartner', label: 'Channel & Partner Readiness' },
  { key: 'salesEnable', label: 'Sales Enablement' },
  { key: 'launch', label: 'Launch' },
];
export const STAGE_STATUS_LABELS = {
  complete: 'Complete', 'in-progress': 'In Progress', 'at-risk': 'At Risk',
  planned: 'Planned', 'not-started': 'Not Started', 'not-applicable': 'Not Applicable',
};
const STAGE_STATUS_BY_LABEL = Object.fromEntries(Object.entries(STAGE_STATUS_LABELS).map(([k, v]) => [v.toLowerCase(), k]));

// Same statuses as the NPD Pipeline screen
export const INITIATIVE_STATUSES = ['On Track', 'Done', 'In Progress', 'Mobilise', 'DB Approved', 'Not Started', 'At Risk', 'Off-Track'];
export const ROADMAP_CATEGORIES = ['Product Launch', 'Feature Release', 'Technical Enabler', 'Product Rationalization', 'Aspirational', 'Service Launch'];
export const SCOPE_STATUSES = ['Active', 'Inactive', 'Deprioritised', 'Deferred', 'Removed from Scope'];

// Portal columns, after the file columns. Action rows use the initiative's values, epic rows the epic's.
export const PORTAL_COLUMNS = [
  'Portal ID', 'Quarter', 'Status', 'Roadmap Category',
  'Budget CapEx (€M)', 'Budget OpEx (€M)', 'Approved CapEx (€M)', 'Approved OpEx (€M)', 'Budget Approved On',
  'Scope Status', 'Scope Reason',
  ...STAGES.flatMap((s) => [`${s.label} – Status`, `${s.label} – Date`]),
];

export const ALL_NPD_COLUMNS = [...NPD_FILE_COLUMNS, ...PORTAL_COLUMNS];

const reviewCell = (outcome, originalText) => {
  if (outcome === 'Approved') return /^yes/i.test(originalText || '') ? originalText : 'Yes';
  if (outcome === 'Not approved') return /^no/i.test(originalText || '') ? originalText : 'No';
  return '';
};

function stageCells(stages) {
  const out = {};
  for (const s of STAGES) {
    const v = stages?.[s.key] || {};
    out[`${s.label} – Status`] = STAGE_STATUS_LABELS[v.status] || '';
    out[`${s.label} – Date`] = v.date ? String(v.date).slice(0, 10) : '';
  }
  return out;
}

const lastReason = (history) => {
  const manual = (Array.isArray(history) ? history : []).filter((h) => !h.auto);
  return manual.length ? manual[manual.length - 1].reason || '' : '';
};

// Row for an NPD action (initiative)
export function actionRow(i, epics) {
  const count = (lvl) => epics.filter((e) => e.vbiImportance === lvl).length;
  const row = {
    Level: 'NPD Action', 'NPD ID': i.externalId ?? '', 'Epic ID': '',
    Portfolio: i.portfolio, 'Product Family': i.productFamily, 'Product Line': i.productLine,
    'NPD Action': i.initiativeName, Epic: '', 'Investment Driver': i.primaryInvestmentDriver || '', 'Epic Category': '',
    'Group Owner': i.groupOwner || '',
    'VBI Target Portfolio?': i.vbiTargetPortfolio || '', 'AI?': i.aiFlag || '', 'Local IT Impact?': i.localItImpact || '',
    'VBI NPD Action Response': i.vbiResponse || '',
    '# Epics': epics.length, High: count('High'), Mid: count('Mid'), Low: count('Low'),
    'No response': epics.filter((e) => !e.vbiImportance || e.vbiImportance === 'No response').length,
    'Portal ID': i.id, Quarter: i.quarter, Status: i.status, 'Roadmap Category': i.roadmapCategory,
    'Budget CapEx (€M)': i.capex ?? '', 'Budget OpEx (€M)': i.opex ?? '',
    'Scope Status': i.scopeStatus || 'Active', 'Scope Reason': i.scopeStatus && i.scopeStatus !== 'Active' ? lastReason(i.scopeHistory) : '',
    ...stageCells(i.stages),
  };
  for (const r of REVIEW_COLUMNS) row[r.header] = reviewCell(i.dbReview?.[r.key], r.key === 'day1' ? i.vbiReview : '');
  return row;
}

// Row for an epic of that action
export function epicRow(i, e) {
  const row = {
    Level: 'Epic', 'NPD ID': i.externalId ?? '', 'Epic ID': e.externalEpicId ?? '',
    Portfolio: i.portfolio, 'Product Family': i.productFamily, 'Product Line': i.productLine,
    'NPD Action': i.initiativeName, Epic: e.epicName, 'Investment Driver': '', 'Epic Category': e.epicCategory || '',
    'VBI Target Portfolio?': e.vbiTargetPortfolio || '', 'Epic Details': e.description || '',
    'Group Accountability': e.groupAccountability || '', 'VBI (Market) Accountability': e.vbiAccountability || '',
    'VBI Importance': e.vbiImportance || '', 'VBI Epic Response': e.vbiResponse || '', 'Check Flag': e.checkFlag || '',
    'Portal ID': e.id, 'Approved CapEx (€M)': e.capex ?? '', 'Approved OpEx (€M)': e.opex ?? '',
    'Budget Approved On': isoDate(e.approvedOn),
    'Scope Status': e.scopeStatus || 'Active', 'Scope Reason': e.scopeStatus && e.scopeStatus !== 'Active' ? lastReason(e.scopeHistory) : '',
    ...stageCells(e.stages),
  };
  for (const r of REVIEW_COLUMNS) row[r.header] = reviewCell(e.dbReview?.[r.key], '');
  return row;
}

// ─── Reading the portal columns back ──────────────────────────────────────────

// Budget reviews in a row: only stages whose cell says Yes / No (blank = keep)
export function parseReviews(row) {
  const review = {};
  for (const [header, value] of Object.entries(row)) {
    const m = /^VBI Review \((Day ([123])|Final[^)]*)\)$/i.exec(str(header));
    if (!m) continue;
    const stage = m[2] ? `day${m[2]}` : 'final';
    const v = str(value).toLowerCase();
    if (v.startsWith('yes')) review[stage] = 'Approved';
    else if (v.startsWith('no')) review[stage] = 'Not approved';
  }
  return review;
}

// Portal values in a row (only non-blank cells). Returns { values, errors }.
// kind: 'action' | 'epic'
export function parsePortalColumns(row, kind) {
  const values = {};
  const errors = [];
  const where = `row ${row.__line}`;
  const num = (header, field) => {
    const n = cellNumber(row[header]);
    if (n === undefined) return;
    if (Number.isNaN(n) || n < 0) errors.push(`${where}: "${header}" must be a positive number`);
    else values[field] = n;
  };
  if (kind === 'action') {
    const q = str(row.Quarter).toUpperCase();
    if (q) { if (/^Q[1-4]$/.test(q)) values.quarter = q; else errors.push(`${where}: Quarter must be Q1–Q4`); }
    const status = str(row.Status);
    if (status) {
      const match = INITIATIVE_STATUSES.find((s) => s.toLowerCase() === status.toLowerCase());
      if (match) values.status = match; else errors.push(`${where}: Status must be one of ${INITIATIVE_STATUSES.join(', ')}`);
    }
    const cat = str(row['Roadmap Category']);
    if (cat) {
      const match = ROADMAP_CATEGORIES.find((c) => c.toLowerCase() === cat.toLowerCase());
      if (match) values.roadmapCategory = match; else errors.push(`${where}: Roadmap Category must be one of ${ROADMAP_CATEGORIES.join(', ')}`);
    }
    num('Budget CapEx (€M)', 'capex');
    num('Budget OpEx (€M)', 'opex');
  } else {
    num('Approved CapEx (€M)', 'capex');
    num('Approved OpEx (€M)', 'opex');
    const d = cellDate(row['Budget Approved On']);
    if (d === null) errors.push(`${where}: "Budget Approved On" is not a date`);
    else if (d) values.approvedOn = d;
  }
  const scope = str(row['Scope Status']);
  if (scope) {
    const match = SCOPE_STATUSES.find((s) => s.toLowerCase() === scope.toLowerCase());
    if (match) { values.scopeStatus = match; values.scopeReason = str(row['Scope Reason']); }
    else errors.push(`${where}: Scope Status must be one of ${SCOPE_STATUSES.join(', ')}`);
  }
  const stages = {};
  for (const s of STAGES) {
    const statusText = str(row[`${s.label} – Status`]);
    const date = cellDate(row[`${s.label} – Date`]);
    const stage = {};
    if (statusText) {
      const status = STAGE_STATUS_BY_LABEL[statusText.toLowerCase()];
      if (status) stage.status = status; else errors.push(`${where}: "${s.label} – Status" must be one of ${Object.values(STAGE_STATUS_LABELS).join(', ')}`);
    }
    if (date === null) errors.push(`${where}: "${s.label} – Date" is not a date`);
    else if (date) stage.date = date;
    if (Object.keys(stage).length) stages[s.key] = stage;
  }
  if (Object.keys(stages).length) values.stages = stages;
  const portalId = parseInt(row['Portal ID']);
  if (!isBlank(row['Portal ID']) && Number.isInteger(portalId)) values.portalId = portalId;
  return { values, errors };
}

// Merge imported stage values into existing stages (keeps owner / notes and untouched stages)
export function mergeStages(existing, incoming) {
  const out = { ...(existing || {}) };
  for (const [k, v] of Object.entries(incoming || {})) out[k] = { ...(out[k] || {}), ...v };
  return out;
}
