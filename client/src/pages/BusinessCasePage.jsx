import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Pencil, Upload, Download, Plus, ChevronRight, ChevronDown } from 'lucide-react';
import useProductStore from '../store/useProductStore.js';

// Business cases exist for a whole product line and/or for single products of the line.
// A product case is standalone unless "Include in product line total" is on; the product line
// total is the line's own case plus the included product cases.

const FY_LABELS = { fy27: 'FY27 (€m)', fy28: 'FY28 (€m)', fy29: 'FY29 (€m)', fy30: 'FY30 (€m)', fy31: 'FY31 (€m)' };

const SECTION_COLORS = {
  Revenue: 'bg-red-50',
  'Cost of Sale': 'bg-orange-50',
  Margin: 'bg-yellow-50',
  OpEx: 'bg-purple-50',
  EBITDA: 'bg-green-50',
  CapEx: 'bg-blue-50',
  'Cash Flow': 'bg-emerald-50',
};

const STATUS_STYLE = {
  Approved: 'bg-green-600 text-white',
  'In Review': 'bg-yellow-400 text-black',
  Draft: 'bg-gray-500 text-white',
};

async function sendJson(url, method = 'GET', body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function fmtVal(v, percent) {
  if (v == null) return '-';
  if (percent) return `${v.toFixed(1)}%`;
  if (v < 0) return `(${Math.abs(v).toFixed(1)})`;
  return v.toFixed(1);
}

// Same formulas as the server (lib/bizcase.js), driven by the template it sends
function calculate(rows, fyKeys, values) {
  const round = (n, dp = 4) => Math.round(n * 10 ** dp) / 10 ** dp;
  const out = {};
  for (const row of rows) {
    if (row.input) {
      out[row.lineItem] = Object.fromEntries(fyKeys.map((fy) => [fy, values?.[row.lineItem]?.[fy] ?? null]));
      continue;
    }
    const { op, of } = row.formula;
    out[row.lineItem] = Object.fromEntries(fyKeys.map((fy) => {
      const parts = of.map((item) => out[item]?.[fy] ?? null);
      if (parts.every((v) => v == null)) return [fy, null];
      if (op === 'sum') return [fy, round(parts.reduce((s, v) => s + (v || 0), 0))];
      if (op === 'sub') return [fy, round((parts[0] || 0) - (parts[1] || 0))];
      if (op === 'pct') return [fy, parts[0] == null || !parts[1] ? null : round((parts[0] / parts[1]) * 100, 1)];
      return [fy, null];
    }));
  }
  return out;
}

const rowTotal = (cells, fyKeys) => {
  const present = fyKeys.map((fy) => cells?.[fy]).filter((v) => v != null);
  return present.length ? present.reduce((s, v) => s + v, 0) : null;
};

// Draft values are strings while editing
const toDraft = (values) => JSON.parse(JSON.stringify(values || {}), (k, v) => (typeof v === 'number' ? String(v) : v === null ? '' : v));
const fromDraft = (draft) => JSON.parse(JSON.stringify(draft || {}), (k, v) => (typeof v === 'string' ? (v.trim() === '' ? null : Number(v)) : v));

const targetParams = (t) => {
  const p = new URLSearchParams({ productFamily: t.productFamily, productLine: t.productLine });
  if (t.productName) p.set('productName', t.productName);
  return p.toString();
};
const targetBody = (t) => ({ productFamily: t.productFamily, productLine: t.productLine, productName: t.productName || undefined });

/* ─── Status: Draft → [Submit for review] → In Review ⇄ Approved (slider) ─── */
function StatusControl({ status, busy, onChange }) {
  if (!status) return null;
  if (status === 'Draft') {
    return (
      <div className="flex items-center gap-2">
        <span className={`px-2.5 py-1 rounded-full text-[0.6875rem] font-semibold ${STATUS_STYLE.Draft}`}>Draft</span>
        <button
          disabled={busy}
          onClick={() => onChange('In Review')}
          className="bg-yellow-400 hover:bg-yellow-300 text-black text-xs font-semibold rounded-md px-3 py-1.5 disabled:opacity-50"
        >
          Submit for review
        </button>
      </div>
    );
  }
  const approved = status === 'Approved';
  return (
    <div className="flex items-center gap-3">
      <span className={`px-2.5 py-1 rounded-full text-[0.6875rem] font-semibold ${approved ? 'bg-white/15 text-white/60' : STATUS_STYLE['In Review']}`}>In Review</span>
      <button
        type="button"
        role="switch"
        aria-checked={approved}
        aria-label="Approved"
        disabled={busy}
        onClick={() => onChange(approved ? 'In Review' : 'Approved')}
        className={`relative w-11 h-6 rounded-full transition-colors disabled:opacity-50 ${approved ? 'bg-green-500' : 'bg-white/25'}`}
        title={approved ? 'Slide back to In Review' : 'Slide to approve'}
      >
        <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${approved ? 'translate-x-5' : ''}`} />
      </button>
      <span className={`text-xs font-semibold ${approved ? 'text-green-400' : 'text-white/60'}`}>Approved</span>
      <button disabled={busy} onClick={() => onChange('Draft')} className="text-[0.6875rem] text-white/50 hover:text-white underline ml-1">Back to draft</button>
    </div>
  );
}

/* ─── Include a product case in the product line total, or keep it standalone ─── */
function IncludeToggle({ included, busy, onChange, dark = false }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={included}
      disabled={busy}
      onClick={(e) => { e.stopPropagation(); onChange(!included); }}
      title={included ? 'Added into the product line total — click to make it standalone' : 'Standalone — click to add it into the product line total'}
      className="flex items-center gap-2 disabled:opacity-50"
    >
      <span className={`relative w-9 h-5 rounded-full transition-colors ${included ? 'bg-green-500' : dark ? 'bg-white/25' : 'bg-gray-300'}`}>
        <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${included ? 'translate-x-4' : ''}`} />
      </span>
      <span className={`text-[0.6875rem] font-semibold whitespace-nowrap ${included ? (dark ? 'text-green-400' : 'text-green-700') : dark ? 'text-white/70' : 'text-vf-muted'}`}>
        {included ? 'Included in product line total' : 'Standalone'}
      </span>
    </button>
  );
}

function InclusionBadge({ included }) {
  return included
    ? <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-semibold bg-green-50 text-green-700 border border-green-200 whitespace-nowrap">In line total</span>
    : <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-semibold bg-gray-50 text-vf-muted border border-vf-border whitespace-nowrap">Standalone</span>;
}

/* ─── The P&L table (read-only, or editable input rows) ─── */
function PnlTable({ rows, fyKeys, calc, editing = false, draft = {}, setCell }) {
  let lastSection = '';
  return (
    <table className="w-full text-xs border-collapse">
      <thead>
        <tr className="bg-vf-red text-white">
          <th className="text-left px-3 py-2 font-semibold text-[0.6875rem] w-[280px]">Business Case P&L</th>
          {fyKeys.map((fy) => <th key={fy} className="text-right px-3 py-2 font-semibold text-[0.6875rem] w-[100px]">{FY_LABELS[fy]}</th>)}
          <th className="text-right px-3 py-2 font-semibold text-[0.6875rem] w-[110px]">Total FY27-FY31 (€m)</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const newSection = row.section !== lastSection;
          lastSection = row.section;
          const cells = calc[row.lineItem];
          const total = row.percent ? null : rowTotal(cells, fyKeys);
          return (
            <tr
              key={row.lineItem}
              className={`border-b border-[#f0eeea] ${row.isTotal ? `font-semibold ${SECTION_COLORS[row.section] || ''}` : ''} ${newSection ? 'border-t border-t-vf-border' : ''} ${!editing ? 'hover:bg-[#fdf9f9]' : ''}`}
            >
              <td className={`px-3 py-1.5 ${row.isTotal ? 'text-vf-dark' : row.input ? 'text-vf-text pl-6' : 'text-vf-muted pl-6 italic'}`}>
                {row.lineItem}
              </td>
              {fyKeys.map((fy) => (
                <td key={fy} className="px-3 py-1 text-right font-mono">
                  {editing && row.input ? (
                    <input
                      type="number"
                      step="any"
                      inputMode="decimal"
                      aria-label={`${row.lineItem} ${fy.toUpperCase()}`}
                      max={row.sign === 'negative' ? 0 : undefined}
                      min={row.sign === 'positive' ? 0 : undefined}
                      value={draft[row.lineItem]?.[fy] ?? ''}
                      onChange={(e) => setCell(row.lineItem, fy, e.target.value)}
                      className="w-full max-w-[90px] ml-auto block text-right font-mono text-xs border border-vf-border rounded px-1.5 py-0.5 bg-white focus:outline-none focus:border-vf-red [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                    />
                  ) : (
                    <span className={cells[fy] != null && cells[fy] < 0 ? 'text-red-600' : ''}>{fmtVal(cells[fy], row.percent)}</span>
                  )}
                </td>
              ))}
              <td className={`px-3 py-1.5 text-right font-mono font-semibold ${total != null && total < 0 ? 'text-red-600' : ''}`}>
                {row.percent ? '' : fmtVal(total)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/* ─── Products of a line with their business cases ─── */
function LineProductsPanel({ line, products, busyName, onOpen, onInclude }) {
  const withCase = products.filter((p) => p.case);
  return (
    <div className="bg-white border border-vf-border rounded-[10px] overflow-hidden mt-4">
      <div className="px-4 py-3 border-b border-vf-border bg-vf-surface flex items-center gap-3">
        <div>
          <div className="text-[0.8125rem] font-semibold text-vf-dark">Products in {line.productLine}</div>
          <div className="text-[0.6875rem] text-vf-muted mt-0.5">
            {products.length} product{products.length === 1 ? '' : 's'} · {withCase.length} with their own business case · {withCase.filter((p) => p.case.includeInLine).length} included in the product line total
          </div>
        </div>
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-vf-border text-[0.625rem] text-vf-muted uppercase tracking-wide">
            <th className="text-left px-4 py-2 font-semibold">Product</th>
            <th className="text-center px-4 py-2 font-semibold w-28">Business case</th>
            <th className="text-left px-4 py-2 font-semibold w-72">Product line total</th>
            <th className="px-4 py-2 w-28" />
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.name} className="border-b border-[#f0eeea] last:border-b-0 hover:bg-[#fdf9f9] cursor-pointer" onClick={() => onOpen(p.name)}>
              <td className="px-4 py-2.5">
                <span className={p.case ? 'font-medium text-vf-dark' : 'text-vf-text'}>{p.name}</span>
                {!p.inCatalog && <span className="ml-2 text-[0.625rem] text-amber-700 font-semibold">no longer in the catalog</span>}
              </td>
              <td className="px-4 py-2.5 text-center">
                {p.case
                  ? <span className={`px-2 py-0.5 rounded-full text-[0.625rem] font-semibold ${STATUS_STYLE[p.case.status] || 'bg-gray-500 text-white'}`}>{p.case.status}</span>
                  : <span className="text-vf-muted">—</span>}
              </td>
              <td className="px-4 py-2.5">
                {p.case
                  ? <IncludeToggle included={p.case.includeInLine} busy={busyName === p.name} onChange={(v) => onInclude(p.name, v)} />
                  : <span className="text-[0.6875rem] text-vf-muted">Covered by the product line case</span>}
              </td>
              <td className="px-4 py-2.5 text-right">
                <span className="text-[0.6875rem] font-semibold text-vf-red">{p.case ? 'Open →' : '+ Create'}</span>
              </td>
            </tr>
          ))}
          {products.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-vf-muted">No catalog products in this line.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/* ─── Detail: a product line's business case (with its products and total), or one product's ─── */
function BusinessCaseDetail({ target, template, onBack, onOpenProduct, onOpenLine, onChanged }) {
  const showToast = useProductStore((s) => s.showToast);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({});
  const [metrics, setMetrics] = useState({ npv: '', roi: '', irr: '', paybackYears: '', summary: '' });
  const [busy, setBusy] = useState(false);
  const [busyName, setBusyName] = useState(null);
  const [error, setError] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [view, setView] = useState('total'); // line page: 'total' | 'own'

  const isProduct = !!target.productName;
  const { rows, fyKeys } = template;

  const load = async () => {
    setLoading(true);
    setError(null);
    try { setData(await sendJson(`/api/business-cases/line?${targetParams(target)}`)); } catch (err) { setError(err.message); }
    setLoading(false);
  };
  useEffect(() => { setEditing(false); setView('total'); load(); }, [target.key]);

  const bc = data?.case;
  const total = !isProduct ? data?.total : null;
  const showTotal = !!total && view === 'total' && !editing;

  const startEdit = () => {
    setDraft(toDraft(bc?.values || {}));
    setMetrics({
      npv: bc?.npv ?? '', roi: bc?.roi ?? '', irr: bc?.irr ?? '', paybackYears: bc?.paybackYears ?? '', summary: bc?.summary || '',
    });
    setError(null);
    setView('own');
    setEditing(true);
  };

  const values = editing ? fromDraft(draft) : bc?.values;
  const calc = useMemo(() => calculate(rows, fyKeys, values), [rows, fyKeys, values]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await sendJson('/api/business-cases/line', 'PUT', { ...targetBody(target), values: fromDraft(draft), ...metrics });
      setEditing(false);
      showToast(bc ? 'Business case saved' : isProduct ? 'Product business case created (Draft, standalone)' : 'Business case created (Draft)');
      await load();
      onChanged();
    } catch (err) { setError(err.message); }
    setBusy(false);
  };

  const changeStatus = async (status) => {
    setBusy(true);
    setError(null);
    try {
      const res = await sendJson('/api/business-cases/line/status', 'PUT', { ...targetBody(target), status });
      setData((d) => ({ ...d, case: res.case }));
      showToast(`Status: ${status}`);
      onChanged();
    } catch (err) { setError(err.message); }
    setBusy(false);
  };

  // Include / exclude a product case (this product's, or one listed on the line page)
  const setInclude = async (productName, include) => {
    setBusyName(productName);
    setError(null);
    try {
      await sendJson('/api/business-cases/line/include', 'PUT', { productFamily: target.productFamily, productLine: target.productLine, productName, include });
      showToast(include ? `${productName} is now included in the ${target.productLine} total` : `${productName} is now standalone`);
      await load();
      onChanged();
    } catch (err) { setError(err.message); }
    setBusyName(null);
  };

  const remove = async () => {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setBusy(true);
    try {
      await sendJson(`/api/business-cases/line?${targetParams(target)}`, 'DELETE');
      setEditing(false);
      setConfirmDelete(false);
      showToast('Business case deleted');
      await load();
      onChanged();
    } catch (err) { setError(err.message); }
    setBusy(false);
  };

  const cancel = () => { setEditing(false); setError(null); };
  const setCell = (item, fy, v) => setDraft((d) => ({ ...d, [item]: { ...(d[item] || {}), [fy]: v } }));
  const metricInput = (key, label, suffix) => (
    <div>
      <div className="text-[0.625rem] text-vf-muted">{label}</div>
      {editing ? (
        <input
          type="number" step="any" value={metrics[key]} onChange={(e) => setMetrics((m) => ({ ...m, [key]: e.target.value }))}
          className="w-24 border border-vf-border rounded px-1.5 py-0.5 text-sm font-mono text-right focus:outline-none focus:border-vf-red"
        />
      ) : (
        <div className="text-sm font-semibold font-mono">{bc?.[key] != null ? `${key === 'npv' ? '€' : ''}${Number(bc[key]).toFixed(1)}${suffix}` : '—'}</div>
      )}
    </div>
  );

  const ownLabel = isProduct ? 'this product' : 'this product line';
  const emptyMessage = isProduct
    ? 'No business case for this product yet'
    : total ? 'No business case at product line level' : 'No business case for this product line yet';
  const emptyHint = isProduct
    ? 'Create one for this product. It starts standalone; switch on "Include in product line total" to add it into the line.'
    : total ? 'The product line total is made up of the included product cases only. Create a line-level case for anything not tied to one product.' : 'Create one here, or upload the filled-in template from the business case list. Products can also have their own business cases (below).';

  return (
    <div>
      <div className="mb-4 flex items-center gap-3 text-xs">
        <button className="text-vf-red font-semibold hover:underline cursor-pointer" onClick={onBack}>← Back to business cases</button>
        {isProduct && (
          <>
            <span className="text-vf-muted">/</span>
            <button className="text-vf-red font-semibold hover:underline cursor-pointer" onClick={onOpenLine}>{target.productLine}</button>
          </>
        )}
      </div>

      <div className="bg-white border border-vf-border rounded-[10px] overflow-hidden">
        {/* Header */}
        <div className="bg-vf-dark text-white px-5 py-4 flex items-center justify-between gap-4 flex-wrap">
          <div>
            <div className="text-[0.625rem] text-gray-400 uppercase tracking-wide">{isProduct ? 'Product business case' : 'Product line'}</div>
            <div className="text-[0.9375rem] font-semibold">{isProduct ? target.productName : target.productLine}</div>
            <div className="text-[0.6875rem] text-gray-400 mt-0.5">
              {isProduct ? `Product line: ${target.productLine} · ` : ''}{target.productFamily} · {target.portfolio} · VBI Business Case P&L
            </div>
          </div>
          <div className="flex items-center gap-4 flex-wrap">
            {isProduct && bc && <IncludeToggle dark included={bc.includeInLine} busy={busyName === target.productName} onChange={(v) => setInclude(target.productName, v)} />}
            {!showTotal && <StatusControl status={bc?.status} busy={busy} onChange={changeStatus} />}
            {bc && !editing && !showTotal && (
              <button onClick={startEdit} className="flex items-center gap-1.5 bg-white/10 hover:bg-white/20 text-white text-xs font-medium rounded-md px-3 py-1.5">
                <Pencil size={12} /> Edit business case
              </button>
            )}
          </div>
        </div>

        {/* Line page: total vs the line's own case */}
        {total && !editing && (
          <div className="flex border-b border-vf-border bg-vf-surface px-3">
            {[['total', 'Product line total'], ['own', 'Product line level case']].map(([k, label]) => (
              <button
                key={k}
                onClick={() => setView(k)}
                className={`px-3 py-2.5 text-xs font-semibold border-b-2 -mb-px ${view === k ? 'border-vf-red text-vf-dark' : 'border-transparent text-vf-muted hover:text-vf-dark'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {editing && (
          <div className="bg-amber-50 border-b border-amber-200 px-5 py-2.5 flex items-center gap-3 text-xs flex-wrap">
            <span className="font-semibold text-amber-900">{bc ? 'Editing' : 'New'} business case for {ownLabel} (€m)</span>
            <span className="text-amber-800">Enter Revenue and Cost of Sale as positive, OpEx and CapEx as negative. Totals, margins, EBITDA and cash flow are calculated.</span>
            <div className="flex-1" />
            {bc && (
              <button
                onClick={remove}
                onBlur={() => setConfirmDelete(false)}
                disabled={busy}
                className={`px-2.5 py-1 rounded font-medium ${confirmDelete ? 'bg-red-600 text-white' : 'text-red-700 border border-red-200 hover:bg-red-50'}`}
              >
                {confirmDelete ? 'Confirm — delete business case' : 'Delete'}
              </button>
            )}
            <button onClick={cancel} disabled={busy} className="px-2.5 py-1 text-vf-muted hover:text-vf-dark">Cancel</button>
            <button onClick={save} disabled={busy} className="bg-vf-red text-white rounded-md px-4 py-1.5 font-semibold hover:bg-vf-red-hover disabled:opacity-50">
              {busy ? 'Saving…' : bc ? 'Save business case' : 'Create business case'}
            </button>
          </div>
        )}
        {error && <div className="mx-5 mt-3 bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 rounded-lg">{error}</div>}

        {loading ? (
          <div className="px-4 py-10 text-center text-vf-muted text-sm">Loading…</div>
        ) : showTotal ? (
          <>
            <div className="px-5 py-2.5 text-xs bg-green-50 border-b border-green-200 text-green-900">
              <span className="font-semibold">Product line total</span> = {total.includesLineCase ? 'the product line level case + ' : ''}
              {total.includedProducts.length} included product case{total.includedProducts.length === 1 ? '' : 's'}: {total.includedProducts.join(', ')}.
              <span className="text-green-800"> Standalone product cases are not added in. Calculated — edit the individual cases.</span>
            </div>
            <PnlTable rows={rows} fyKeys={fyKeys} calc={total.calculated} />
            <div className="border-t border-vf-border px-4 py-3 bg-vf-surface text-xs">
              <span className="text-[0.6875rem] font-semibold text-vf-muted uppercase tracking-wide mr-3">FY27-FY31 Summary</span>
              NPV (sum of the cases): <span className="font-semibold font-mono">{total.npv != null ? `€${total.npv.toFixed(1)}M` : '—'}</span>
              <span className="text-vf-muted ml-3">RoI, IRR and payback are shown on each case — they can’t be added up.</span>
            </div>
          </>
        ) : !bc && !editing ? (
          <div className="px-4 py-12 text-center">
            <div className="text-sm font-medium text-vf-dark mb-1">{emptyMessage}</div>
            <div className="text-xs text-vf-muted mb-4 max-w-xl mx-auto">{emptyHint}</div>
            <button onClick={startEdit} className="inline-flex items-center gap-1.5 bg-vf-red text-white rounded-md px-4 py-2 text-xs font-semibold hover:bg-vf-red-hover">
              <Plus size={13} /> Create business case
            </button>
          </div>
        ) : (
          <>
            <PnlTable rows={rows} fyKeys={fyKeys} calc={calc} editing={editing} draft={draft} setCell={setCell} />

            {/* Summary metrics */}
            <div className="border-t border-vf-border px-4 py-3 bg-vf-surface">
              <div className="text-[0.6875rem] font-semibold text-vf-muted uppercase tracking-wide mb-2">FY27-FY31 Summary</div>
              <div className="grid grid-cols-4 gap-4 max-w-2xl">
                {metricInput('npv', 'NPV (€m)', 'M')}
                {metricInput('roi', 'RoI (%)', '%')}
                {metricInput('irr', 'IRR (%)', '%')}
                {metricInput('paybackYears', 'Payback (years)', ' yrs')}
              </div>
              <div className="mt-3">
                <div className="text-[0.625rem] text-vf-muted mb-1">Summary</div>
                {editing ? (
                  <textarea
                    rows={3}
                    value={metrics.summary}
                    onChange={(e) => setMetrics((m) => ({ ...m, summary: e.target.value }))}
                    className="w-full max-w-3xl border border-vf-border rounded px-2.5 py-1.5 text-xs focus:outline-none focus:border-vf-red resize-y bg-white"
                    placeholder="Investment rationale, key assumptions, risks…"
                  />
                ) : (
                  <p className="text-xs text-vf-text leading-relaxed max-w-3xl whitespace-pre-line">{bc?.summary || <span className="text-vf-muted italic">No summary yet.</span>}</p>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {!isProduct && data?.products && (
        <LineProductsPanel line={target} products={data.products} busyName={busyName} onOpen={onOpenProduct} onInclude={setInclude} />
      )}
    </div>
  );
}

/* ─── List of product lines, each with its products ─── */
function CaseDot({ hasCase, hasPnl }) {
  if (hasPnl) return <span className="inline-block w-2 h-2 rounded-full bg-green-500" title="P&L entered" />;
  if (hasCase) return <span className="inline-block w-2 h-2 rounded-full bg-yellow-400" title="Business case without P&L figures" />;
  return <span className="inline-block w-2 h-2 rounded-full bg-gray-300" title="No business case" />;
}

const StatusPill = ({ status }) => (status
  ? <span className={`px-2 py-0.5 rounded-full text-[0.625rem] font-semibold ${STATUS_STYLE[status] || 'bg-gray-500 text-white'}`}>{status}</span>
  : <span className="text-vf-muted">—</span>);

export default function BusinessCasePage() {
  const { filters, getFilterParams, showToast } = useProductStore();
  const [data, setData] = useState({ rows: [], summary: {} });
  const [template, setTemplate] = useState(null);
  const [loading, setLoading] = useState(true);
  // ?line=<family>|<product line>[&product=<name>] opens that business case (e.g. from the product drawer)
  const [searchParams, setSearchParams] = useSearchParams();
  const [selected, setSelectedState] = useState(() => ({ key: searchParams.get('line'), product: searchParams.get('product') }));
  const select = (key, product = null) => {
    setSelectedState({ key, product });
    const p = {};
    if (key) p.line = key;
    if (key && product) p.product = product;
    setSearchParams(p, { replace: true });
  };
  const [expanded, setExpanded] = useState(() => new Set());
  const [reloadKey, setReloadKey] = useState(0);

  // Upload state
  const [showUpload, setShowUpload] = useState(false);
  const [uploadCat, setUploadCat] = useState('');
  const [uploadFam, setUploadFam] = useState('');
  const [uploadLineKey, setUploadLineKey] = useState('');
  const [uploadProduct, setUploadProduct] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => {
    sendJson('/api/business-cases/template').then(setTemplate).catch((err) => showToast(err.message, 'warning'));
  }, [showToast]);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const qs = getFilterParams();
        setData(await sendJson(`/api/business-cases${qs ? '?' + qs : ''}`));
      } catch (err) { showToast(err.message, 'warning'); }
      setLoading(false);
    })();
  }, [filters.category, filters.family, filters.productLine, filters.q, reloadKey]);

  const { rows, summary } = data;
  const selectedLine = selected.key && rows.find((r) => r.key === selected.key);
  const toggle = (key) => setExpanded((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  // Upload: pick the product line by category → family → line, then optionally one product
  const uploadCategories = [...new Set(rows.map((r) => r.portfolio))].sort();
  const uploadFamilies = [...new Set(rows.filter((r) => !uploadCat || r.portfolio === uploadCat).map((r) => r.productFamily))].sort();
  const uploadLines = rows.filter((r) => (!uploadCat || r.portfolio === uploadCat) && (!uploadFam || r.productFamily === uploadFam))
    .sort((a, b) => a.productLine.localeCompare(b.productLine));
  const uploadTarget = rows.find((r) => r.key === uploadLineKey);

  const handleUpload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!uploadTarget) { showToast('Select a product line first', 'warning'); return; }
    if (!file) { showToast('Select a file to upload', 'warning'); return; }
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const p = new URLSearchParams({ productFamily: uploadTarget.productFamily, productLine: uploadTarget.productLine });
      if (uploadProduct) p.set('productName', uploadProduct);
      const res = await fetch(`/api/upload/bizcase?${p}`, { method: 'POST', body: formData });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Upload failed');
      showToast(json.message || 'Business case uploaded');
      setShowUpload(false);
      setUploadLineKey('');
      setUploadProduct('');
      if (fileRef.current) fileRef.current.value = '';
      setReloadKey((k) => k + 1);
    } catch (err) { showToast(err.message, 'warning'); }
    setUploading(false);
  };

  const handleDownloadTemplate = async () => {
    try {
      const res = await fetch('/api/export/bizcase-template');
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'vbi_business_case_template.xlsx';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Template downloaded');
    } catch { showToast('Download failed', 'warning'); }
  };

  if (selectedLine && template) {
    const target = {
      key: `${selectedLine.key}|${selected.product || ''}`,
      productFamily: selectedLine.productFamily,
      productLine: selectedLine.productLine,
      portfolio: selectedLine.portfolio,
      productName: selected.product || null,
    };
    return (
      <div className="p-5">
        <BusinessCaseDetail
          target={target}
          template={template}
          onBack={() => select(null)}
          onOpenLine={() => select(selectedLine.key)}
          onOpenProduct={(name) => select(selectedLine.key, name)}
          onChanged={() => setReloadKey((k) => k + 1)}
        />
      </div>
    );
  }

  const selectCls = 'w-full border border-vf-border rounded-md px-2.5 py-1.5 text-xs bg-white';
  const th = 'px-4 py-2.5 font-semibold text-[0.6875rem] text-vf-muted uppercase tracking-wide';

  return (
    <div className="p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h2 className="text-base font-semibold">Business Cases</h2>
          {summary.lines > 0 && (
            <div className="text-[0.6875rem] text-vf-muted mt-0.5">
              {summary.withCase} of {summary.lines} product lines have a product line business case
              {summary.byStatus && ` · ${summary.byStatus.Approved} approved · ${summary.byStatus['In Review']} in review · ${summary.byStatus.Draft} draft`}
              {` · ${summary.productCases || 0} product business case${summary.productCases === 1 ? '' : 's'}`}
            </div>
          )}
        </div>
        <div className="flex gap-2">
          <button className="flex items-center gap-1.5 border border-vf-border bg-white rounded-md px-3 py-1.5 text-xs cursor-pointer font-sans text-vf-muted hover:bg-vf-surface" onClick={handleDownloadTemplate}>
            <Download size={12} /> Download Template
          </button>
          <button className="flex items-center gap-1.5 bg-vf-red text-white rounded-md px-3 py-1.5 text-xs cursor-pointer font-sans font-semibold hover:bg-red-700" onClick={() => setShowUpload(!showUpload)}>
            <Upload size={12} /> {showUpload ? 'Cancel' : 'Upload Business Case'}
          </button>
        </div>
      </div>

      {showUpload && (
        <div className="bg-white border border-vf-border rounded-[10px] p-4 mb-4">
          <div className="text-[0.8125rem] font-semibold mb-3">Upload Business Case</div>
          <div className="grid grid-cols-5 gap-3 items-end">
            <div>
              <label className="text-[0.6875rem] text-vf-muted block mb-1">Category</label>
              <select className={selectCls} value={uploadCat} onChange={(e) => { setUploadCat(e.target.value); setUploadFam(''); setUploadLineKey(''); setUploadProduct(''); }}>
                <option value="">All Categories</option>
                {uploadCategories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[0.6875rem] text-vf-muted block mb-1">Family</label>
              <select className={selectCls} value={uploadFam} onChange={(e) => { setUploadFam(e.target.value); setUploadLineKey(''); setUploadProduct(''); }}>
                <option value="">All Families</option>
                {uploadFamilies.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[0.6875rem] text-vf-muted block mb-1">Product Line ({uploadLines.length})</label>
              <select className={selectCls} value={uploadLineKey} onChange={(e) => { setUploadLineKey(e.target.value); setUploadProduct(''); }}>
                <option value="">Select a product line…</option>
                {uploadLines.map((l) => <option key={l.key} value={l.key}>{l.productLine}{uploadFam ? '' : ` (${l.productFamily})`}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[0.6875rem] text-vf-muted block mb-1">For</label>
              <select className={selectCls} value={uploadProduct} onChange={(e) => setUploadProduct(e.target.value)} disabled={!uploadTarget}>
                <option value="">The whole product line</option>
                {(uploadTarget?.products || []).filter((p) => p.inCatalog).map((p) => <option key={p.name} value={p.name}>Product: {p.name}</option>)}
              </select>
            </div>
            <div className="flex gap-2 items-end">
              <div className="flex-1">
                <label className="text-[0.6875rem] text-vf-muted block mb-1">File (.xlsx)</label>
                <input ref={fileRef} type="file" accept=".xlsx" className="w-full border border-vf-border rounded-md px-2 py-1 text-xs bg-white" />
              </div>
              <button className="bg-vf-red text-white rounded-md px-4 py-1.5 text-xs cursor-pointer font-sans font-semibold hover:bg-red-700 disabled:opacity-50" onClick={handleUpload} disabled={uploading}>
                {uploading ? 'Uploading…' : 'Upload'}
              </button>
            </div>
          </div>
          <div className="text-[0.625rem] text-vf-muted mt-2">Upload the filled-in template. Only the input lines are read; totals, margins, EBITDA and cash flow are recalculated. Replaces that business case's existing P&L. A new product business case starts standalone (or as set in cell D2 of the file).</div>
        </div>
      )}

      {loading && rows.length === 0 ? (
        <div className="text-center py-8 text-vf-muted text-sm">Loading...</div>
      ) : rows.length === 0 ? (
        <div className="text-center py-12 text-vf-muted text-sm">No product lines match the current filters</div>
      ) : (
        <div className="bg-white border border-vf-border rounded-[10px] overflow-hidden">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-vf-surface border-b border-vf-border">
                <th className={`text-left ${th}`}>Product line / product</th>
                <th className={`text-left ${th}`}>Category</th>
                <th className={`text-left ${th}`}>Family</th>
                <th className={`text-center ${th}`}>Business case</th>
                <th className={`text-center ${th}`}>Status</th>
                <th className={`text-left ${th}`}>Product cases</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const open = expanded.has(r.key);
                const startsNoCase = i > 0 && (rows[i - 1].hasCase || rows[i - 1].productCases) && !r.hasCase && !r.productCases;
                return (
                  <Fragment key={r.key}>
                    <tr
                      className={`border-b border-[#f0eeea] transition-colors hover:bg-[#fdf9f9] cursor-pointer ${r.hasCase || r.productCases ? '' : 'text-vf-muted'} ${startsNoCase ? 'border-t-2 border-t-vf-border' : ''}`}
                      onClick={() => select(r.key)}
                    >
                      <td className={`px-4 py-2.5 font-medium ${r.hasCase || r.productCases ? 'text-vf-dark' : ''}`}>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={(e) => { e.stopPropagation(); toggle(r.key); }}
                            className="p-0.5 rounded hover:bg-vf-surface text-vf-muted"
                            title={open ? 'Hide products' : `Show the ${r.products.length} products`}
                          >
                            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          </button>
                          {r.productLine}
                          <span className="text-[0.625rem] text-vf-muted font-normal">· {r.products.length} product{r.products.length === 1 ? '' : 's'}</span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-vf-muted">{r.portfolio}</td>
                      <td className="px-4 py-2.5 text-vf-muted">{r.productFamily}</td>
                      <td className="px-4 py-2.5 text-center"><CaseDot hasCase={r.hasCase} hasPnl={r.hasPnl} /></td>
                      <td className="px-4 py-2.5 text-center"><StatusPill status={r.status} /></td>
                      <td className="px-4 py-2.5 text-[0.6875rem]">
                        {r.productCases
                          ? <span className="text-vf-dark">{r.productCases} · <span className="text-green-700 font-semibold">{r.includedCases} in line total</span>{r.productCases - r.includedCases ? ` · ${r.productCases - r.includedCases} standalone` : ''}</span>
                          : <span className="text-vf-muted">—</span>}
                      </td>
                    </tr>
                    {open && r.products.map((p) => (
                      <tr key={`${r.key}|${p.name}`} className="border-b border-[#f0eeea] bg-[#fcfbfa] hover:bg-[#fdf9f9] cursor-pointer" onClick={() => select(r.key, p.name)}>
                        <td className="pl-12 pr-4 py-2">
                          <span className="text-[0.5625rem] font-bold uppercase tracking-wider text-vf-muted mr-2">Product</span>
                          <span className={p.case ? 'font-medium text-vf-dark' : 'text-vf-text'}>{p.name}</span>
                          {!p.inCatalog && <span className="ml-2 text-[0.625rem] text-amber-700 font-semibold">no longer in the catalog</span>}
                        </td>
                        <td className="px-4 py-2" />
                        <td className="px-4 py-2" />
                        <td className="px-4 py-2 text-center"><CaseDot hasCase={!!p.case} hasPnl={p.case?.hasPnl} /></td>
                        <td className="px-4 py-2 text-center"><StatusPill status={p.case?.status} /></td>
                        <td className="px-4 py-2">
                          {p.case ? <InclusionBadge included={p.case.includeInLine} /> : <span className="text-[0.6875rem] text-vf-muted">Covered by the line case</span>}
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center gap-5 mt-3 text-[0.6875rem] text-vf-muted flex-wrap">
        <span className="font-semibold text-vf-dark">Business case:</span>
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-500" /> P&L entered</span>
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-yellow-400" /> Created, P&L figures not yet entered</span>
        <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-gray-300" /> None yet</span>
        <span className="flex items-center gap-1.5"><InclusionBadge included /> added into the product line total</span>
        <span className="flex items-center gap-1.5"><InclusionBadge included={false} /> kept separate</span>
        <span className="ml-auto">Click a product line or product to open, create or edit its business case →</span>
      </div>
    </div>
  );
}
