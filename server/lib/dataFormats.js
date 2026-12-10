// Column layouts of the portal's Excel files. Each export writes these columns and the matching
// import reads them — one definition per dataset, so the two can't drift apart.

import { PRODUCT_ID_COLUMNS } from './sheets.js';
import { REGIONS } from '../routes/trading.js';

// ─── Product taxonomy (Admin → Product Taxonomy) ──────────────────────────────
// The "Prd List View" sheet of the taxonomy file, plus the portal's catalogue visibility.
export const TAXONOMY_SHEET = 'Prd List View';
export const TAXONOMY_FILE_COLUMNS = [
  'Product Offering ID', 'Match with Ignite data', 'Product Name', 'Prd Opp List (OSR)', 'Prd Opp List (MAOV%)',
  'New VBI Checked', 'VBI Portal List', 'Group Proposition ID', 'Group Proposition Name', 'Product Portfolio ID',
  'Product Portfolio Name', 'Product Family ID', 'Product Family Name', 'Product Line ID', 'Product Line Name', 'Market',
  'Main Lifecycle Stage', 'Lifecycle Stage', 'Finance Product Group (L1) ID', 'Finance Product Group (L1) Name',
  'Finance Product Category (L2) ID', 'Finance Product Category (L2) Name', 'Finance Product Cluster (L3) ID',
  'Finance Product Cluster (L3) Name', 'Finance Product Node (L4) ID', 'Finance Product Node (L4) Name',
  'Beyond Connectivity', 'Development Model', 'Product Manager Email', 'Creation Date', 'Update Date',
  'Forecast Retirement', 'Stop Sell Date', 'Retired/Dropped Date', 'Product Offering Description', 'Market Segment',
  'Product Categorisation', 'Vendor', 'External Product Record',
];
export const TAXONOMY_SHOW_COLUMN = 'Show in Catalog';

// ─── Trading performance ──────────────────────────────────────────────────────
export const TRADING_SHEET = 'Trading';
export const TRADING_FIGURES = [
  { header: 'AOV Target (€M)', field: 'aovTarget' },
  { header: 'AOV Won YTD (€M)', field: 'aovWonYtd' },
  { header: 'AOV Pipeline Open (€M)', field: 'aovPipelineOpen' },
  { header: 'AOV Pipeline Opened YTD (€M)', field: 'aovPipelineOpenedYtd' },
  { header: 'Revenue Target (€M)', field: 'targetEur' },
  { header: 'Revenue YTD (€M)', field: 'actualEur' },
  { header: 'PY Revenue (€M)', field: 'pyActualEur' },
];
export const TRADING_COLUMNS = [
  ...PRODUCT_ID_COLUMNS,
  { header: 'Region', width: 22 },
  { header: 'FY', width: 8 },
  ...TRADING_FIGURES.map((f) => ({ header: f.header, width: 16 })),
];
export const TRADING_REGIONS = REGIONS;

// ─── Cost management (one row per product line) ───────────────────────────────
// Amounts in €; the cost sheet's input lines. Calculated totals are exported for reference
// and ignored on import.
const sectionInputs = (sec, label) => [
  { header: `${label} Direct FTE – Opex (€)`, path: [sec, 'directFte'] },
  { header: `${label} VOIS FTE – Opex (€)`, path: [sec, 'voisFte'] },
  { header: `${label} External – Opex (€)`, path: [sec, 'external'] },
  { header: `${label} Depreciation (€)`, path: [sec, 'depreciation'] },
  { header: `${label} Manual Adjs (Accounting) – Opex (€)`, path: [sec, 'manualAdj'], allowNegative: true },
  { header: `${label} Cross Portfolio Allocations – Opex (€)`, path: [sec, 'crossOpex'] },
  { header: `${label} Cross Portfolio Allocations – Dep (€)`, path: [sec, 'crossDep'] },
  { header: `${label} Indirect Allocations – Opex (€)`, path: [sec, 'indirectOpex'] },
  { header: `${label} Indirect Allocations – Dep (€)`, path: [sec, 'indirectDep'] },
];
export const COST_SHEET = 'Costs';
export const COST_INPUTS = [
  ...sectionInputs('ps', 'P&S'),
  ...sectionInputs('ppe', 'PPE'),
  { header: 'Commercial (€)', path: ['alloc', 'commercial'] },
  { header: 'Directorate (SAMs Allocation) (€)', path: ['alloc', 'directorate'] },
  { header: 'VSOL (€)', path: ['alloc', 'vsol'] },
  { header: 'Networks (€)', path: ['alloc', 'networks'] },
  { header: 'P&S FTE (headcount)', path: ['fte', 'ps'] },
  { header: 'PPE FTE (headcount)', path: ['fte', 'ppe'] },
];
export const COST_TOTALS = [
  { header: 'P&S Total – calculated (€)', field: 'psTotal' },
  { header: 'PPE Total – calculated (€)', field: 'ppeTotal' },
  { header: 'Product Total – calculated (€)', field: 'totalProduct' },
  { header: 'Allocations – calculated (€)', field: 'allocations' },
  { header: 'Grand Total – calculated (€)', field: 'grandTotal' },
];
export const COST_COLUMNS = [
  { header: 'Portfolio', width: 24 },
  { header: 'Product Family', width: 26 },
  { header: 'Product Line', width: 34 },
  { header: 'FY', width: 8 },
  ...COST_INPUTS.map((c) => ({ header: c.header, width: 20 })),
  ...COST_TOTALS.map((c) => ({ header: c.header, width: 20 })),
];

// ─── Country coverage ─────────────────────────────────────────────────────────
export const COVERAGE_SHEET = 'Coverage';
export const COUNTRIES = ['UK', 'DE', 'IT', 'ES', 'NL', 'PT', 'US', 'ZA', 'IN', 'AU', 'JP', 'SG', 'AE', 'NG'];
export const COVERAGE_STATUSES = ['available', 'partial', 'unavailable', 'na'];
export const COVERAGE_COLUMNS = [...PRODUCT_ID_COLUMNS, ...COUNTRIES.map((c) => ({ header: c, width: 12 }))];

// ─── SLA ──────────────────────────────────────────────────────────────────────
export const SLA_SHEET = 'SLA';
export const SLA_FIELDS = [
  { header: 'Availability', field: 'availability' },
  { header: 'MTTR', field: 'mttr' },
  { header: 'Response Time', field: 'responseTime' },
  { header: 'Support Hours', field: 'supportHours' },
  { header: 'Escalation', field: 'escalation' },
  { header: 'Review Frequency', field: 'reviewFreq' },
];
export const SLA_COLUMNS = [...PRODUCT_ID_COLUMNS, ...SLA_FIELDS.map((f) => ({ header: f.header, width: 20 }))];

// ─── Product requests ─────────────────────────────────────────────────────────
// Re-importing updates Status, Priority and VBI feedback (by Request ID); the request itself isn't changed.
export const REQUEST_SHEET = 'Product Requests';
export const REQUEST_STATUSES = ['Open', 'In Review', 'Approved', 'Declined', 'Completed'];
export const REQUEST_PRIORITIES = ['High', 'Medium', 'Low'];
export const REQUEST_COLUMNS = [
  { header: 'Request ID', width: 10 }, { header: 'Date Submitted', width: 14 }, { header: 'Month', width: 9 },
  { header: 'Type', width: 22 }, { header: 'Title', width: 45 }, { header: 'Status', width: 11 }, { header: 'Priority', width: 9 },
  { header: 'Product Category', width: 22 }, { header: 'Product Family', width: 24 }, { header: 'Product Line', width: 26 },
  { header: 'Product Name', width: 28 }, { header: 'Deal / Account', width: 24 }, { header: 'Submitter Name', width: 20 },
  { header: 'Submitter Email', width: 28 }, { header: 'Description', width: 60 }, { header: 'Business Justification', width: 60 },
  { header: 'VBI Product & Services Feedback', width: 60 },
];
