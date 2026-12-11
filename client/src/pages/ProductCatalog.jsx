import { useEffect, useState } from 'react';
import { ChevronRight, ArrowLeft, Layers } from 'lucide-react';
import useProductStore from '../store/useProductStore.js';

// Product portfolios from the product taxonomy (unknown ones sort last, styled neutral)
const CATEGORY_ORDER = [
  'Fixed Connectivity',
  'Mobility',
  'Internet Of Things',
  'Cloud & Edge Computing',
  'Cybersecurity',
  'Unified Communications',
  'Services',
  'Digital Solutions',
  'Digital Apps',
  'Network API',
];

const CATEGORY_STYLE = {
  'Fixed Connectivity':     { bg: '#e8f4fe', text: '#1355a0', border: '#b8d8fc' },
  'Mobility':               { bg: '#e8fef0', text: '#1a6b3a', border: '#b0e8c8' },
  'Internet Of Things':     { bg: '#fef3e8', text: '#8a4a00', border: '#f8d8a0' },
  'Cloud & Edge Computing': { bg: '#e8f0fe', text: '#1a3a90', border: '#b0c8f8' },
  'Cybersecurity':          { bg: '#f0e8fe', text: '#5a1a90', border: '#d0b0f8' },
  'Unified Communications': { bg: '#feeae8', text: '#8a1a10', border: '#f8c0b8' },
  'Services':               { bg: '#f0fee8', text: '#1a5a10', border: '#b8e8b0' },
  'Digital Solutions':      { bg: '#e8fbfe', text: '#0f5f6b', border: '#b0e4ee' },
  'Digital Apps':           { bg: '#fdeaf4', text: '#8a1a5a', border: '#f4c0dc' },
  'Network API':            { bg: '#f3f0e6', text: '#5c4a12', border: '#e2d8b4' },
  'Other':                  { bg: '#f0eeea', text: '#4a4a42', border: '#d8d4d0' },
};

function getStyle(category) {
  return CATEGORY_STYLE[category] || CATEGORY_STYLE['Other'];
}

// Display-only grouping: these small portfolios share one "Other" tile.
// Products keep their real portfolio everywhere else.
const DISPLAY_GROUP = {
  'Digital Solutions': 'Other',
  'Digital Apps': 'Other',
  'Network API': 'Other',
};

// Merge per-portfolio summary rows into display tiles; each tile lists its member portfolios
function toDisplayTiles(summary) {
  const tiles = new Map();
  for (const row of summary) {
    const label = DISPLAY_GROUP[row.category] || row.category;
    const tile = tiles.get(label) || { category: label, members: [], products: 0, families: 0, lines: 0 };
    tile.members.push(row.category);
    tile.products += row.products;
    tile.families += row.families;
    tile.lines += row.lines;
    tiles.set(label, tile);
  }
  return [...tiles.values()];
}

export default function ProductCatalog() {
  const { openDrawer } = useProductStore();
  const [view, setView] = useState('categories'); // 'categories' | 'products'
  const [summary, setSummary] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [categoryProducts, setCategoryProducts] = useState([]);
  const [loadingCat, setLoadingCat] = useState(false);
  const [summaryLoading, setSummaryLoading] = useState(true);

  useEffect(() => {
    fetch('/api/products/summary')
      .then(r => r.json())
      .then(data => { setSummary(Array.isArray(data) ? data : []); setSummaryLoading(false); })
      .catch(() => setSummaryLoading(false));
  }, []);

  const openCategory = async (cat) => {
    setSelectedCategory(cat);
    setView('products');
    setLoadingCat(true);
    try {
      const lists = await Promise.all(cat.members.map(async (member) => {
        const res = await fetch(`/api/products?category=${encodeURIComponent(member)}&limit=999`);
        const json = await res.json();
        return Array.isArray(json.data) ? json.data : [];
      }));
      setCategoryProducts(lists.flat());
    } catch {
      setCategoryProducts([]);
    } finally {
      setLoadingCat(false);
    }
  };

  const goBack = () => {
    setView('categories');
    setSelectedCategory(null);
    setCategoryProducts([]);
  };

  // Group products by family (prefixed with the real portfolio inside a combined tile)
  const isCombined = (selectedCategory?.members.length || 0) > 1;
  const byFamily = categoryProducts.reduce((acc, p) => {
    const key = isCombined ? `${p.category} › ${p.family}` : p.family;
    (acc[key] = acc[key] || []).push(p);
    return acc;
  }, {});

  // Within each family, group by product line: Family → Product line → Products
  const linesOf = (products) => Object.entries(products.reduce((acc, p) => {
    (acc[p.productLine || 'Unassigned'] = acc[p.productLine || 'Unassigned'] || []).push(p);
    return acc;
  }, {})).sort(([a], [b]) => a.localeCompare(b));
  const lineCount = new Set(categoryProducts.map((p) => `${p.family}|${p.productLine}`)).size;

  const tiles = toDisplayTiles(summary);
  const totalProducts = summary.reduce((s, c) => s + c.products, 0);

  return (
    <div className="p-5">
      {view === 'categories' ? (
        <>
          {/* Top stats */}
          <div className="grid grid-cols-3 gap-3 mb-6">
            <div className="bg-white border border-vf-border rounded-[10px] px-5 py-4">
              <div className="text-2xl font-semibold text-vf-dark">{totalProducts || '—'}</div>
              <div className="text-[0.6875rem] text-vf-muted mt-0.5 uppercase tracking-wide font-medium">Total Products</div>
            </div>
            <div className="bg-white border border-vf-border rounded-[10px] px-5 py-4">
              <div className="text-2xl font-semibold text-vf-dark">{tiles.length || '—'}</div>
              <div className="text-[0.6875rem] text-vf-muted mt-0.5 uppercase tracking-wide font-medium">Categories</div>
            </div>
            <div className="bg-white border border-vf-border rounded-[10px] px-5 py-4">
              <div className="text-2xl font-semibold text-vf-dark">
                {summary.reduce((s, c) => s + c.families, 0) || '—'}
              </div>
              <div className="text-[0.6875rem] text-vf-muted mt-0.5 uppercase tracking-wide font-medium">Product Families</div>
            </div>
          </div>

          {/* Category cards */}
          <div className="grid grid-cols-4 gap-4">
            {summaryLoading
              ? Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="bg-white border border-vf-border rounded-xl p-5 animate-pulse h-36" />
                ))
              : [...tiles].sort((a, b) => {
                const ai = CATEGORY_ORDER.indexOf(a.category);
                const bi = CATEGORY_ORDER.indexOf(b.category);
                return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
              }).map((cat) => {
                  const s = getStyle(cat.category);
                  return (
                    <button
                      key={cat.category}
                      onClick={() => openCategory(cat)}
                      className="bg-white border border-vf-border rounded-xl p-5 text-left hover:shadow-md transition-all hover:-translate-y-0.5 group cursor-pointer"
                    >
                      {/* Colour strip */}
                      <div
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[0.6875rem] font-semibold mb-3"
                        style={{ background: s.bg, color: s.text, border: `1px solid ${s.border}` }}
                      >
                        <Layers size={11} />
                        {cat.category}
                      </div>

                      <div className="flex items-end justify-between">
                        <div>
                          <div className="text-2xl font-bold text-vf-dark">{cat.products}</div>
                          <div className="text-[0.6875rem] text-vf-muted mt-0.5">products</div>
                        </div>
                        <ChevronRight
                          size={18}
                          className="text-vf-muted group-hover:text-vf-red group-hover:translate-x-0.5 transition-all"
                        />
                      </div>

                      <div className="flex gap-3 mt-3 pt-3 border-t border-vf-border">
                        <div>
                          <div className="text-[0.8125rem] font-semibold text-vf-dark">{cat.families}</div>
                          <div className="text-[0.625rem] text-vf-muted uppercase tracking-wide">Families</div>
                        </div>
                        <div className="w-px bg-vf-border" />
                        <div>
                          <div className="text-[0.8125rem] font-semibold text-vf-dark">{cat.lines}</div>
                          <div className="text-[0.625rem] text-vf-muted uppercase tracking-wide">Lines</div>
                        </div>
                      </div>
                    </button>
                  );
                })}
          </div>
        </>
      ) : (
        <>
          {/* Breadcrumb + back */}
          <div className="flex items-center gap-3 mb-5">
            <button
              onClick={goBack}
              className="flex items-center gap-1.5 text-xs text-vf-muted hover:text-vf-text transition-colors font-medium"
            >
              <ArrowLeft size={14} />
              All Categories
            </button>
            <ChevronRight size={13} className="text-vf-muted" />
            {selectedCategory && (
              <span
                className="px-2.5 py-1 rounded-full text-[0.6875rem] font-semibold"
                style={{
                  background: getStyle(selectedCategory.category).bg,
                  color: getStyle(selectedCategory.category).text,
                  border: `1px solid ${getStyle(selectedCategory.category).border}`,
                }}
              >
                {selectedCategory.category}
              </span>
            )}
            <span className="text-[0.6875rem] text-vf-muted ml-auto">
              {Object.keys(byFamily).length} families · {lineCount} product lines · {categoryProducts.length} products
            </span>
          </div>

          {loadingCat ? (
            <div className="grid grid-cols-2 gap-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="bg-white border border-vf-border rounded-xl p-4 animate-pulse h-32" />
              ))}
            </div>
          ) : (
            <div className="space-y-5">
              {Object.entries(byFamily).sort(([a], [b]) => a.localeCompare(b)).map(([family, products]) => (
                <div key={family} className="bg-white border border-vf-border rounded-xl overflow-hidden">
                  {/* Family header */}
                  <div className="flex items-center gap-2 px-5 py-3 border-b border-vf-border bg-vf-surface">
                    <span className="text-[0.5625rem] font-bold uppercase tracking-wider text-vf-muted">Product family</span>
                    <span className="text-[0.8125rem] font-semibold text-vf-dark">{family}</span>
                    <span className="ml-auto text-[0.6875rem] text-vf-muted">
                      {linesOf(products).length} product line{linesOf(products).length === 1 ? '' : 's'} · {products.length} product{products.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  {/* One block per product line */}
                  <div className="divide-y divide-vf-border">
                    {linesOf(products).map(([line, items]) => (
                      <div key={line} className="flex">
                        <div className="w-56 flex-shrink-0 px-5 py-3 border-r border-vf-border bg-[#fcfbfa]">
                          <div className="text-[0.5625rem] font-bold uppercase tracking-wider text-vf-muted">Product line</div>
                          <div className="text-[0.75rem] font-semibold text-vf-dark mt-0.5 leading-snug">{line}</div>
                          <div className="text-[0.625rem] text-vf-muted mt-0.5">{items.length} product{items.length === 1 ? '' : 's'}</div>
                        </div>
                        <div className="flex-1 grid grid-cols-3">
                          {items.map((p) => (
                            <div
                              key={p.id}
                              onClick={() => openDrawer(p.id)}
                              className="px-4 py-3 cursor-pointer hover:bg-[#fdf9f9] transition-colors group border-b border-r border-vf-border/60"
                            >
                              <div className="text-[0.8125rem] font-medium text-vf-text group-hover:text-vf-red transition-colors leading-snug">
                                {p.name}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
