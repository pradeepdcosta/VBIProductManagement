import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Upload, FileSpreadsheet } from 'lucide-react';
import useProductStore from '../store/useProductStore.js';

// Every dataset is exported and imported in the same layout: export a file, edit it in Excel,
// upload it back. Blank cells are left as they are; nothing is imported if any row has a problem.
const DATASETS = [
  {
    key: 'taxonomy', label: 'Product taxonomy', emoji: '🗂️',
    desc: 'Every product (shown and hidden) in the taxonomy file layout, with a Show in Catalog column.',
    exportUrl: '/api/export/taxonomy', adminImport: 'Product Taxonomy',
  },
  {
    key: 'npd', label: 'NPD cycle', emoji: '🚀', years: 'npd',
    desc: 'NPD actions and their epics, plus the portal columns: quarter, status, budgets, scope, stage gates and budget reviews.',
    exportUrl: '/api/export/npd', adminImport: 'NPD Import',
  },
  {
    key: 'trading', label: 'Trading performance', emoji: '📈', years: 'trading',
    desc: 'Every catalog product × region for the year. Fill in the figures (€M); blank rows are skipped.',
    exportUrl: '/api/export/trading', importUrl: '/api/upload/trading',
  },
  {
    key: 'costs', label: 'Product line costs', emoji: '💰', years: 'costs',
    desc: 'One row per product line with the cost sheet’s input lines (€). Totals are recalculated on upload.',
    exportUrl: '/api/export/costs', importUrl: '/api/upload/costs',
  },
  {
    key: 'coverage', label: 'Country coverage', emoji: '🌍',
    desc: 'Every catalog product with available / partial / unavailable / na per country.',
    exportUrl: '/api/export/coverage', importUrl: '/api/upload/coverage',
  },
  {
    key: 'sla', label: 'SLA', emoji: '⭐',
    desc: 'Every catalog product with availability, MTTR, response time, support hours, escalation and review frequency.',
    exportUrl: '/api/export/sla', importUrl: '/api/upload/sla',
  },
  {
    key: 'bizcase', label: 'Business cases', emoji: '📊',
    desc: 'One P&L sheet per business case (product line in B1, family in D1). Upload one sheet or the whole export — each sheet replaces that business case’s P&L.',
    exportUrl: '/api/export/bizcase', importUrl: '/api/upload/bizcase', templateUrl: '/api/export/bizcase-template',
  },
  {
    key: 'requests', label: 'Product requests', emoji: '📝',
    desc: 'Every request with its details. Uploading updates Status, Priority and VBI feedback by Request ID.',
    exportUrl: '/api/export/requests', importUrl: '/api/upload/requests',
  },
];

// Financial year of a date, as used by the portal (April – March): Dec 2026 → FY27
function currentFy(d = new Date()) {
  const yy = (d.getFullYear() + (d.getMonth() >= 3 ? 1 : 0)) % 100;
  return `FY${String(yy).padStart(2, '0')}`;
}

async function download(url, fallbackName) {
  const res = await fetch(url);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Export failed');
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  URL.revokeObjectURL(href);
}

function DatasetRow({ ds, yearOptions }) {
  const { showToast } = useProductStore();
  const inputRef = useRef(null);
  const [fy, setFy] = useState('');
  const [busy, setBusy] = useState(null);
  const [outcome, setOutcome] = useState(null); // { ok, message, problems }

  useEffect(() => {
    if (yearOptions?.length && !yearOptions.includes(fy)) setFy(yearOptions[yearOptions.length - 1]);
  }, [yearOptions, fy]);

  const runExport = async (url, label) => {
    setBusy('export');
    try {
      await download(url, `vbi_${ds.key}.xlsx`);
      showToast(`Exported ${label}`);
    } catch (err) {
      showToast(err.message, 'warning');
    }
    setBusy(null);
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy('import');
    setOutcome(null);
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await fetch(ds.importUrl, { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setOutcome({ ok: true, message: data.message || 'Imported' });
        showToast(data.message || `Imported ${ds.label}`);
      } else {
        setOutcome({ ok: false, message: data.problems?.length ? `Nothing was imported — ${data.problems.length} row${data.problems.length === 1 ? ' has a problem' : 's have problems'}:` : (data.error || 'Import failed'), problems: data.problems });
      }
    } catch {
      setOutcome({ ok: false, message: 'Import failed — the server could not be reached' });
    }
    setBusy(null);
  };

  const btn = 'flex items-center gap-1.5 border border-vf-border bg-white rounded-md px-3 py-1.5 text-xs font-semibold text-vf-dark hover:bg-vf-surface disabled:opacity-40 whitespace-nowrap';
  const exportUrl = ds.years ? `${ds.exportUrl}?fy=${fy}` : ds.exportUrl;

  return (
    <div className="border-b border-vf-border last:border-b-0 px-4 py-3.5">
      <div className="flex items-start gap-3">
        <div className="text-[1.5rem] leading-none mt-0.5">{ds.emoji}</div>
        <div className="flex-1 min-w-0">
          <div className="text-[0.8125rem] font-semibold text-vf-dark">{ds.label}</div>
          <div className="text-[0.6875rem] text-vf-muted mt-0.5 leading-relaxed">{ds.desc}</div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {ds.years && (
            <select
              value={fy}
              onChange={(e) => setFy(e.target.value)}
              className="border border-vf-border rounded-md px-2 py-1.5 text-xs bg-white focus:outline-none focus:border-vf-red"
              title="Year to export"
            >
              {(yearOptions || []).map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          )}
          <button className={btn} disabled={!!busy || (ds.years && !fy)} onClick={() => runExport(exportUrl, ds.label)}>
            <Download size={13} /> {busy === 'export' ? 'Exporting…' : 'Export'}
          </button>
          {ds.templateUrl && (
            <button className={btn} disabled={!!busy} onClick={() => runExport(ds.templateUrl, `${ds.label} template`)}>
              <FileSpreadsheet size={13} /> Template
            </button>
          )}
          {ds.importUrl ? (
            <>
              <input ref={inputRef} type="file" accept=".xlsx" className="hidden" onChange={handleUpload} />
              <button className={`${btn} border-vf-red text-vf-red hover:bg-red-50`} disabled={!!busy} onClick={() => inputRef.current?.click()}>
                <Upload size={13} /> {busy === 'import' ? 'Importing…' : 'Import'}
              </button>
            </>
          ) : (
            <Link to="/admin" className={`${btn} text-vf-muted`} title={`Import from Admin → ${ds.adminImport} (with a preview first)`}>
              <Upload size={13} /> Import in Admin
            </Link>
          )}
        </div>
      </div>
      {outcome && (
        <div className={`mt-2.5 ml-9 text-xs px-3 py-2 rounded-lg border ${outcome.ok ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
          <div className="flex items-start justify-between gap-3">
            <span className="font-semibold">{outcome.message}</span>
            <button onClick={() => setOutcome(null)} className="text-[0.6875rem] opacity-70 hover:opacity-100">Dismiss</button>
          </div>
          {outcome.problems?.length > 0 && (
            <ul className="mt-1.5 list-disc pl-4 space-y-0.5 max-h-48 overflow-y-auto">
              {outcome.problems.slice(0, 100).map((p, i) => <li key={i}>{p}</li>)}
              {outcome.problems.length > 100 && <li>…and {outcome.problems.length - 100} more</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export default function ImportExport() {
  const [years, setYears] = useState(null);

  useEffect(() => {
    fetch('/api/export/years').then((r) => (r.ok ? r.json() : {})).then(setYears).catch(() => setYears({}));
  }, []);

  // Year choices come from the data: the years each dataset has, else any year in the portal
  const yearOptions = useMemo(() => {
    if (!years) return {};
    const all = [...new Set([...(years.npd || []), ...(years.trading || []), ...(years.costs || [])])].sort();
    const fallback = all.length ? all : [currentFy()];
    return Object.fromEntries(['npd', 'trading', 'costs'].map((k) => [k, years[k]?.length ? years[k] : fallback]));
  }, [years]);

  return (
    <div className="p-5">
      <h2 className="text-base font-semibold mb-1">Import / Export</h2>
      <p className="text-xs text-vf-muted mb-4 max-w-3xl leading-relaxed">
        Each file is exported and imported in the same layout: export it, edit it in Excel and import it back.
        Records are matched exactly and updated (never duplicated), a blank cell leaves the portal’s value as it is,
        and if any row has a problem nothing is imported and the rows are listed.
      </p>
      <div className="bg-white border border-vf-border rounded-[10px] overflow-hidden">
        {DATASETS.map((ds) => (
          <DatasetRow key={ds.key} ds={ds} yearOptions={ds.years ? yearOptions[ds.years] : null} />
        ))}
      </div>
    </div>
  );
}
