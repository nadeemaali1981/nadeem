'use client';
import React, { memo, useState, useEffect, useMemo, useCallback } from 'react';
import { BRANCH_CHANGED_EVENT } from '@/lib/branchClient';

interface RawGoodsItem {
  id: number;
  invoice_id: number;
  supplier_id: number | null;
  supplier_name: string;
  invoice_date: string;
  invoice_number: string;
  item_category: string;
  fabric_description: string;
  model_description: string;
  model_number: string;
  season: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

interface GroupedGoodsRow {
  key: string;
  item_category: string;
  fabric_description: string;
  model_description: string;
  total_quantity: number;
  total_cost: number;
  avg_unit_cost: number;
  min_unit_price: number;
  max_unit_price: number;
  invoices_count: number;
  lines_count: number;
  suppliers: string[];
  last_purchase_date: string;
  entries: RawGoodsItem[];
}

function normalizeText(val: string | undefined | null): string {
  return String(val || '').replace(/\s+/g, ' ').trim();
}

function compareArabicAlpha(a: string, b: string): number {
  const sa = normalizeText(a);
  const sb = normalizeText(b);
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  return sa.localeCompare(sb, 'ar', { sensitivity: 'base', numeric: true });
}

function formatMoney(val: number): string {
  const n = Number(val) || 0;
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatUnitCost(val: number): string {
  const n = Number(val) || 0;
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
}

function formatQty(val: number): string {
  const n = Number(val) || 0;
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function GoodsCostContent() {
  const [rawItems, setRawItems] = useState<RawGoodsItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  // Filters
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [filterFabric, setFilterFabric] = useState<string>('all');
  const [filterSupplier, setFilterSupplier] = useState<string>('all');
  const [filterFrom, setFilterFrom] = useState<string>('');
  const [filterTo, setFilterTo] = useState<string>('');

  const loadReport = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/modules/suppliers/goods-cost', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'تعذر تحميل بيانات حساب تكلفة البضائع');
      }
      setRawItems(Array.isArray(data.raw_items) ? data.raw_items : []);
    } catch (err: any) {
      console.error('Error loading goods cost report:', err);
      setErrorMsg(err?.message || 'حدث خطأ أثناء تحميل بيانات حساب تكلفة البضائع');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as any).loadGoodsCostReport = loadReport;
    const onBranchChanged = () => {
      setRawItems([]);
      setExpandedKeys({});
      loadReport();
    };
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
    return () => {
      window.removeEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
    };
  }, [loadReport]);

  // Distinct dropdown options sorted alphabetically in Arabic
  const filterOptions = useMemo(() => {
    const categories = new Set<string>();
    const fabrics = new Set<string>();
    const suppliers = new Set<string>();
    rawItems.forEach((it) => {
      if (it.item_category) categories.add(it.item_category);
      if (it.fabric_description) fabrics.add(it.fabric_description);
      if (it.supplier_name) suppliers.add(it.supplier_name);
    });
    return {
      categories: Array.from(categories).sort(compareArabicAlpha),
      fabrics: Array.from(fabrics).sort(compareArabicAlpha),
      suppliers: Array.from(suppliers).sort(compareArabicAlpha),
    };
  }, [rawItems]);

  // Filter raw items first (so date / supplier / category / fabric / search filters accurately recompute averages)
  const filteredRawItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rawItems.filter((it) => {
      if (filterFrom && it.invoice_date && it.invoice_date < filterFrom) return false;
      if (filterTo && it.invoice_date && it.invoice_date > filterTo) return false;
      if (filterCategory !== 'all' && it.item_category !== filterCategory) return false;
      if (filterFabric !== 'all' && it.fabric_description !== filterFabric) return false;
      if (filterSupplier !== 'all' && it.supplier_name !== filterSupplier) return false;

      if (q) {
        const hay = [
          it.item_category,
          it.fabric_description,
          it.model_description,
          it.supplier_name,
          it.invoice_number,
          it.invoice_date,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rawItems, filterFrom, filterTo, filterCategory, filterFabric, filterSupplier, searchQuery]);

  // Group strictly by (item_category + fabric_description + model_description) — excluding model_number & season
  // Sorted alphabetically in Arabic
  const groupedRows = useMemo<GroupedGoodsRow[]>(() => {
    const map = new Map<
      string,
      {
        key: string;
        item_category: string;
        fabric_description: string;
        model_description: string;
        total_quantity: number;
        total_cost: number;
        min_unit_price: number | null;
        max_unit_price: number | null;
        invoice_ids: Set<number>;
        supplier_names: Set<string>;
        last_purchase_date: string;
        entries: RawGoodsItem[];
      }
    >();

    for (const it of filteredRawItems) {
      const cat = normalizeText(it.item_category);
      const fab = normalizeText(it.fabric_description);
      const mod = normalizeText(it.model_description);
      const key = `${cat.toLowerCase()}|||${fab.toLowerCase()}|||${mod.toLowerCase()}`;

      let g = map.get(key);
      if (!g) {
        g = {
          key,
          item_category: cat,
          fabric_description: fab,
          model_description: mod,
          total_quantity: 0,
          total_cost: 0,
          min_unit_price: null,
          max_unit_price: null,
          invoice_ids: new Set<number>(),
          supplier_names: new Set<string>(),
          last_purchase_date: '',
          entries: [],
        };
        map.set(key, g);
      }

      const qty = Number(it.quantity) || 0;
      const unitPrice = Number(it.unit_price) || 0;
      const lineTotal =
        Number(it.line_total) > 0
          ? Number(it.line_total)
          : Math.round(qty * unitPrice * 100) / 100;

      g.total_quantity += qty;
      g.total_cost += lineTotal;
      if (it.invoice_id > 0) g.invoice_ids.add(it.invoice_id);
      if (it.supplier_name) g.supplier_names.add(it.supplier_name);
      if (it.invoice_date && (!g.last_purchase_date || it.invoice_date > g.last_purchase_date)) {
        g.last_purchase_date = it.invoice_date;
      }
      if (unitPrice > 0) {
        if (g.min_unit_price === null || unitPrice < g.min_unit_price) g.min_unit_price = unitPrice;
        if (g.max_unit_price === null || unitPrice > g.max_unit_price) g.max_unit_price = unitPrice;
      }
      g.entries.push(it);
    }

    const result: GroupedGoodsRow[] = Array.from(map.values()).map((g) => {
      const totalQty = Math.round(g.total_quantity * 100) / 100;
      const totalCost = Math.round(g.total_cost * 100) / 100;
      const avgUnitCost = totalQty > 0 ? Math.round((totalCost / totalQty) * 1000) / 1000 : 0;
      return {
        key: g.key,
        item_category: g.item_category,
        fabric_description: g.fabric_description,
        model_description: g.model_description,
        total_quantity: totalQty,
        total_cost: totalCost,
        avg_unit_cost: avgUnitCost,
        min_unit_price: g.min_unit_price ?? 0,
        max_unit_price: g.max_unit_price ?? 0,
        invoices_count: g.invoice_ids.size,
        lines_count: g.entries.length,
        suppliers: Array.from(g.supplier_names).sort(compareArabicAlpha),
        last_purchase_date: g.last_purchase_date,
        entries: g.entries,
      };
    });

    // Arabic alphabetical sort: الصنف -> وصف الخامة/القماش -> وصف الموديل
    result.sort((a, b) => {
      const c1 = compareArabicAlpha(a.item_category, b.item_category);
      if (c1 !== 0) return c1;
      const c2 = compareArabicAlpha(a.fabric_description, b.fabric_description);
      if (c2 !== 0) return c2;
      return compareArabicAlpha(a.model_description, b.model_description);
    });

    return result;
  }, [filteredRawItems]);

  const summary = useMemo(() => {
    const invIds = new Set<number>();
    let totalQty = 0;
    let totalCost = 0;
    filteredRawItems.forEach((it) => {
      if (it.invoice_id > 0) invIds.add(it.invoice_id);
      const qty = Number(it.quantity) || 0;
      const unitPrice = Number(it.unit_price) || 0;
      const lineTotal =
        Number(it.line_total) > 0
          ? Number(it.line_total)
          : Math.round(qty * unitPrice * 100) / 100;
      totalQty += qty;
      totalCost += lineTotal;
    });
    const roundedQty = Math.round(totalQty * 100) / 100;
    const roundedCost = Math.round(totalCost * 100) / 100;
    const overallAvg = roundedQty > 0 ? Math.round((roundedCost / roundedQty) * 1000) / 1000 : 0;
    return {
      totalGroups: groupedRows.length,
      totalInvoices: invIds.size,
      totalLines: filteredRawItems.length,
      totalQuantity: roundedQty,
      totalCost: roundedCost,
      overallAvg,
    };
  }, [filteredRawItems, groupedRows]);

  const setQuickDate = (range: 'month' | 'year' | 'all') => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    if (range === 'month') {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      setFilterFrom(fmt(first));
      setFilterTo(fmt(last));
    } else if (range === 'year') {
      setFilterFrom(`${now.getFullYear()}-01-01`);
      setFilterTo(`${now.getFullYear()}-12-31`);
    } else {
      setFilterFrom('');
      setFilterTo('');
    }
  };

  const resetFilters = () => {
    setSearchQuery('');
    setFilterCategory('all');
    setFilterFabric('all');
    setFilterSupplier('all');
    setFilterFrom('');
    setFilterTo('');
  };

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const goBackToSuppliers = () => {
    if (typeof (window as any).openSuppliersMainPage === 'function') {
      (window as any).openSuppliersMainPage();
    } else if (typeof (window as any).switchTab === 'function') {
      (window as any).switchTab('suppliers');
    }
  };

  const openInvoiceDetails = (invoiceId: number) => {
    if (!invoiceId) return;
    if (typeof (window as any).openViewSupplierInvoiceModal === 'function') {
      (window as any).openViewSupplierInvoiceModal(invoiceId);
    }
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    filterCategory !== 'all' ||
    filterFabric !== 'all' ||
    filterSupplier !== 'all' ||
    Boolean(filterFrom) ||
    Boolean(filterTo);

  return (
    <>
      {/* Header */}
      <div className="module-header" style={{ flexWrap: 'wrap', gap: '0.6rem' }}>
        <span className="module-title">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#1d4ed8"
            strokeWidth="2.3"
          >
            <rect x="4" y="2" width="16" height="20" rx="2" />
            <line x1="8" y1="6" x2="16" y2="6" />
            <line x1="8" y1="11" x2="10" y2="11" />
            <line x1="14" y1="11" x2="16" y2="11" />
            <line x1="8" y1="15" x2="10" y2="15" />
            <line x1="14" y1="15" x2="16" y2="15" />
            <line x1="8" y1="19" x2="16" y2="19" />
          </svg>
          حساب تكلفة البضائع (متفرع من الموردين)
        </span>
        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={goBackToSuppliers}>
            ⬅️ رجوع لإدارة الموردين
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadReport}>
            🔄 تحديث البيانات
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
            🖨️ طباعة
          </button>
        </div>
      </div>

      {/* Suppliers Sub-Navigation Strip */}
      <div
        className="card"
        style={{
          marginBottom: '0.75rem',
          padding: '0.55rem 0.9rem',
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '10px',
          display: 'flex',
          gap: '0.5rem',
          flexWrap: 'wrap',
          alignItems: 'center',
        }}
      >
        <span style={{ fontSize: '11pt', fontWeight: 700, color: '#334155' }}>
          📑 فروع صفحة الموردين:
        </span>
        <button type="button" onClick={goBackToSuppliers} className="btn btn-secondary btn-sm">
          🚚 إدارة الموردين وكشوفات الحساب
        </button>
        <button type="button" className="btn btn-primary btn-sm">
          🧮 حساب تكلفة البضائع
        </button>
      </div>

      {/* Formula Info Banner */}
      <div
        style={{
          marginBottom: '0.85rem',
          padding: '0.75rem 1.05rem',
          borderRadius: '8px',
          background: '#eef3f9',
          border: '1px solid #c5d4e6',
          borderRight: '4px solid #1d4ed8',
          fontSize: '10.5pt',
          color: '#1e293b',
          fontWeight: 600,
          lineHeight: 1.6,
        }}
      >
        📐 <b>آلية حساب تكلفة البضائع:</b> يتم تجميع جميع الأصناف المشتراة من فواتير الموردين حسب تطابق{' '}
        <b>(الصنف + وصف الخامة / القماش + وصف الموديل)</b> مع استثناء رقم الموديل والموسم، مرتّبة{' '}
        <b>أبجدياً</b> — ومعادلة التكلفة:{' '}
        <code>تكلفة القطعة = إجمالي ثمن الصنف من جميع الفواتير ÷ إجمالي العدد من جميع الفواتير</code>.
      </div>

      {/* KPI Cards */}
      <div className="module-kpi-grid">
        <div className="kpi-card mod-kpi-navy">
          <span className="kpi-title">عدد الأصناف المجمّعة</span>
          <span className="kpi-value" style={{ color: '#1e3a8a' }}>
            {summary.totalGroups.toLocaleString()}
          </span>
        </div>
        <div className="kpi-card mod-kpi-slate">
          <span className="kpi-title">عدد الفواتير / البنود</span>
          <span className="kpi-value" style={{ color: '#334155' }}>
            {summary.totalInvoices.toLocaleString()}{' '}
            <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#64748b' }}>
              ({summary.totalLines} بند)
            </span>
          </span>
        </div>
        <div className="kpi-card mod-kpi-amber">
          <span className="kpi-title">إجمالي العدد (قطعة)</span>
          <span className="kpi-value" style={{ color: '#b45309' }}>
            {formatQty(summary.totalQuantity)}
          </span>
        </div>
        <div className="kpi-card mod-kpi-green">
          <span className="kpi-title">إجمالي ثمن البضائع</span>
          <span className="kpi-value" style={{ color: '#047857', direction: 'ltr' }}>
            {formatMoney(summary.totalCost)}
          </span>
        </div>
        <div className="kpi-card mod-kpi-navy" style={{ background: '#eff6ff' }}>
          <span className="kpi-title">المتوسط العام لتكلفة القطعة</span>
          <span className="kpi-value" style={{ color: '#1d4ed8', direction: 'ltr' }}>
            {formatUnitCost(summary.overallAvg)}
          </span>
        </div>
      </div>

      {/* Filters Bar */}
      <div
        className="card"
        style={{
          marginBottom: '0.85rem',
          padding: '0.8rem 1rem',
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '10px',
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: '0.65rem',
            alignItems: 'end',
          }}
        >
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>🔍 بحث سريع:</label>
            <input
              type="text"
              className="form-input"
              placeholder="صنف، خامة، موديل، مورد..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>الصنف:</label>
            <select
              className="form-input"
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value)}
            >
              <option value="all">الكل ({filterOptions.categories.length})</option>
              {filterOptions.categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>وصف الخامة / القماش:</label>
            <select
              className="form-input"
              value={filterFabric}
              onChange={(e) => setFilterFabric(e.target.value)}
            >
              <option value="all">الكل ({filterOptions.fabrics.length})</option>
              {filterOptions.fabrics.map((fab) => (
                <option key={fab} value={fab}>
                  {fab}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>المورد:</label>
            <select
              className="form-input"
              value={filterSupplier}
              onChange={(e) => setFilterSupplier(e.target.value)}
            >
              <option value="all">كل الموردين ({filterOptions.suppliers.length})</option>
              {filterOptions.suppliers.map((sup) => (
                <option key={sup} value={sup}>
                  {sup}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>من تاريخ:</label>
            <input
              type="date"
              className="form-input"
              value={filterFrom}
              onChange={(e) => setFilterFrom(e.target.value)}
            />
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: '0.82rem', fontWeight: 700 }}>إلى تاريخ:</label>
            <input
              type="date"
              className="form-input"
              value={filterTo}
              onChange={(e) => setFilterTo(e.target.value)}
            />
          </div>
        </div>

        <div
          style={{
            marginTop: '0.65rem',
            display: 'flex',
            gap: '0.45rem',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setQuickDate('month')}
            >
              هذا الشهر
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setQuickDate('year')}
            >
              هذه السنة
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setQuickDate('all')}
            >
              كل الفترات
            </button>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ color: '#b91c1c', borderColor: '#fca5a5', background: '#fef2f2' }}
              onClick={resetFilters}
            >
              ✖️ مسح الفلاتر
            </button>
          )}
        </div>
      </div>

      {/* Error Message */}
      {errorMsg && (
        <div
          style={{
            marginBottom: '0.85rem',
            padding: '0.75rem 1rem',
            borderRadius: '8px',
            background: '#fef2f2',
            border: '1px solid #fca5a5',
            color: '#991b1b',
            fontWeight: 700,
          }}
        >
          ❌ {errorMsg}
        </div>
      )}

      {/* Main Aggregated Table */}
      <div className="card">
        <div
          className="card-header mod-header-light"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}
        >
          <span className="card-title">
            📊 جدول حساب تكلفة البضائع المجمّع (مرتّب أبجدياً)
          </span>
          <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#475569' }}>
            إجمالي الصفوف: {groupedRows.length} صنف مطابِق
          </span>
        </div>

        <div className="table-responsive">
          <table className="custom-table" style={{ marginBottom: 0 }}>
            <thead>
              <tr>
                <th style={{ width: '48px', textAlign: 'center' }}>#</th>
                <th style={{ textAlign: 'right' }}>الصنف</th>
                <th style={{ textAlign: 'right' }}>وصف الخامة / القماش</th>
                <th style={{ textAlign: 'right' }}>وصف الموديل</th>
                <th style={{ textAlign: 'center', width: '95px' }}>الفواتير</th>
                <th style={{ textAlign: 'center', width: '115px' }}>إجمالي العدد</th>
                <th style={{ textAlign: 'center', width: '135px' }}>إجمالي الثمن</th>
                <th
                  style={{
                    textAlign: 'center',
                    width: '155px',
                    background: '#dbeafe',
                    color: '#1e3a8a',
                  }}
                >
                  تكلفة القطعة (الثمن ÷ العدد)
                </th>
                <th style={{ textAlign: 'center', width: '135px' }}>نطاق السعر</th>
                <th style={{ textAlign: 'center', width: '105px' }}>التفاصيل</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={10} style={{ textAlign: 'center', padding: '2.2rem', color: '#64748b', fontWeight: 700 }}>
                    ⏳ جاري تحميل وتجميع فواتير الموردين...
                  </td>
                </tr>
              ) : groupedRows.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ textAlign: 'center', padding: '2.2rem', color: '#94a3b8', fontWeight: 700 }}>
                    {rawItems.length === 0
                      ? 'لا توجد بنود فواتير موردين مسجلة لهذا الفرع حتى الآن.'
                      : 'لا توجد نتائج مطابقة لمعايير البحث أو التصفية الحالية.'}
                  </td>
                </tr>
              ) : (
                groupedRows.map((row, idx) => {
                  const isExpanded = Boolean(expandedKeys[row.key]);
                  const hasPriceSpread =
                    row.min_unit_price > 0 &&
                    row.max_unit_price > 0 &&
                    Math.abs(row.max_unit_price - row.min_unit_price) > 0.001;

                  return (
                    <React.Fragment key={row.key}>
                      <tr
                        style={{
                          background: isExpanded ? '#f8fafc' : undefined,
                          cursor: 'pointer',
                        }}
                        onClick={() => toggleExpand(row.key)}
                      >
                        <td style={{ textAlign: 'center', fontWeight: 700, color: '#64748b' }}>
                          {idx + 1}
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 800, color: '#1e3a8a' }}>
                          {row.item_category || <span style={{ color: '#94a3b8' }}>—</span>}
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 600, color: '#334155' }}>
                          {row.fabric_description || <span style={{ color: '#94a3b8' }}>—</span>}
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 600, color: '#1e293b' }}>
                          {row.model_description || <span style={{ color: '#94a3b8' }}>—</span>}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '2px 8px',
                              borderRadius: '12px',
                              background: '#f1f5f9',
                              border: '1px solid #cbd5e1',
                              fontSize: '0.82rem',
                              fontWeight: 800,
                              color: '#334155',
                            }}
                          >
                            {row.invoices_count} فاتورة
                          </span>
                        </td>
                        <td
                          style={{
                            textAlign: 'center',
                            fontWeight: 800,
                            color: '#b45309',
                            direction: 'ltr',
                          }}
                        >
                          {formatQty(row.total_quantity)}
                        </td>
                        <td
                          style={{
                            textAlign: 'center',
                            fontWeight: 800,
                            color: '#047857',
                            direction: 'ltr',
                          }}
                        >
                          {formatMoney(row.total_cost)}
                        </td>
                        <td
                          style={{
                            textAlign: 'center',
                            fontWeight: 900,
                            fontSize: '0.98rem',
                            color: '#1e3a8a',
                            background: '#eff6ff',
                            direction: 'ltr',
                          }}
                        >
                          {formatUnitCost(row.avg_unit_cost)}
                        </td>
                        <td
                          style={{
                            textAlign: 'center',
                            fontSize: '0.8rem',
                            color: '#475569',
                            fontWeight: 600,
                            direction: 'ltr',
                          }}
                        >
                          {hasPriceSpread
                            ? `${formatMoney(row.min_unit_price)} – ${formatMoney(row.max_unit_price)}`
                            : row.min_unit_price > 0
                              ? formatMoney(row.min_unit_price)
                              : '—'}
                        </td>
                        <td
                          style={{ textAlign: 'center' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleExpand(row.key);
                          }}
                        >
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ fontSize: '0.78rem', padding: '0.22rem 0.55rem' }}
                          >
                            {isExpanded ? '▲ إخفاء' : '▼ الفواتير'}
                          </button>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr>
                          <td colSpan={10} style={{ background: '#f8fafc', padding: '0.75rem 1rem' }}>
                            <div
                              style={{
                                marginBottom: '0.5rem',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                flexWrap: 'wrap',
                                gap: '0.5rem',
                                fontSize: '0.84rem',
                                fontWeight: 700,
                                color: '#334155',
                              }}
                            >
                              <span>
                                📋 تفاصيل البنود الداخلة في الحساب ({row.lines_count} بند من{' '}
                                {row.invoices_count} فاتورة) — الموردون:{' '}
                                <span style={{ color: '#1d4ed8' }}>
                                  {row.suppliers.length > 0 ? row.suppliers.join(' ، ') : '—'}
                                </span>
                              </span>
                              <span style={{ color: '#1e3a8a', direction: 'ltr' }}>
                                {formatMoney(row.total_cost)} ÷ {formatQty(row.total_quantity)} ={' '}
                                {formatUnitCost(row.avg_unit_cost)}
                              </span>
                            </div>

                            <div
                              className="table-responsive"
                              style={{
                                border: '1px solid #cbd5e1',
                                borderRadius: '8px',
                                background: '#ffffff',
                              }}
                            >
                              <table className="custom-table" style={{ marginBottom: 0, fontSize: '0.84rem' }}>
                                <thead>
                                  <tr style={{ background: '#f1f5f9' }}>
                                    <th style={{ textAlign: 'center', width: '42px' }}>#</th>
                                    <th style={{ textAlign: 'center' }}>التاريخ</th>
                                    <th style={{ textAlign: 'center' }}>رقم الفاتورة</th>
                                    <th style={{ textAlign: 'right' }}>المورد</th>
                                    <th style={{ textAlign: 'center' }}>رقم الموديل</th>
                                    <th style={{ textAlign: 'center' }}>الموسم</th>
                                    <th style={{ textAlign: 'center' }}>العدد</th>
                                    <th style={{ textAlign: 'center' }}>السعر الإفرادي</th>
                                    <th style={{ textAlign: 'center' }}>الإجمالي</th>
                                    <th style={{ textAlign: 'center', width: '95px' }}>الفاتورة</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {row.entries.map((entry, eIdx) => (
                                    <tr key={`${entry.invoice_id}_${entry.id}_${eIdx}`}>
                                      <td style={{ textAlign: 'center', color: '#64748b', fontWeight: 700 }}>
                                        {eIdx + 1}
                                      </td>
                                      <td style={{ textAlign: 'center', fontWeight: 600 }}>
                                        {entry.invoice_date || '—'}
                                      </td>
                                      <td style={{ textAlign: 'center', fontWeight: 800, color: '#0369a1' }}>
                                        {entry.invoice_number || 'بدون رقم'}
                                      </td>
                                      <td style={{ textAlign: 'right', fontWeight: 700, color: '#1e293b' }}>
                                        {entry.supplier_name || '—'}
                                      </td>
                                      <td style={{ textAlign: 'center', color: '#0f766e', fontWeight: 700 }}>
                                        {entry.model_number || '—'}
                                      </td>
                                      <td style={{ textAlign: 'center', color: '#92400e', fontWeight: 600 }}>
                                        {entry.season || '—'}
                                      </td>
                                      <td
                                        style={{
                                          textAlign: 'center',
                                          fontWeight: 800,
                                          color: '#b45309',
                                          direction: 'ltr',
                                        }}
                                      >
                                        {formatQty(entry.quantity)}
                                      </td>
                                      <td
                                        style={{
                                          textAlign: 'center',
                                          fontWeight: 700,
                                          color: '#334155',
                                          direction: 'ltr',
                                        }}
                                      >
                                        {formatMoney(entry.unit_price)}
                                      </td>
                                      <td
                                        style={{
                                          textAlign: 'center',
                                          fontWeight: 800,
                                          color: '#047857',
                                          direction: 'ltr',
                                        }}
                                      >
                                        {formatMoney(entry.line_total)}
                                      </td>
                                      <td style={{ textAlign: 'center' }}>
                                        <button
                                          type="button"
                                          className="btn btn-secondary btn-sm"
                                          style={{ fontSize: '0.75rem', padding: '0.18rem 0.5rem' }}
                                          onClick={() => openInvoiceDetails(entry.invoice_id)}
                                        >
                                          👁️ عرض
                                        </button>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>

            {groupedRows.length > 0 && (
              <tfoot>
                <tr
                  style={{
                    background: '#f1f5f9',
                    fontWeight: 900,
                    borderTop: '2px solid #cbd5e1',
                  }}
                >
                  <td colSpan={4} style={{ textAlign: 'right', color: '#1e293b' }}>
                    الإجمالي العام ({summary.totalGroups} صنف مجمّع)
                  </td>
                  <td style={{ textAlign: 'center', color: '#334155' }}>
                    {summary.totalInvoices} فاتورة
                  </td>
                  <td style={{ textAlign: 'center', color: '#b45309', direction: 'ltr' }}>
                    {formatQty(summary.totalQuantity)}
                  </td>
                  <td style={{ textAlign: 'center', color: '#047857', direction: 'ltr' }}>
                    {formatMoney(summary.totalCost)}
                  </td>
                  <td
                    style={{
                      textAlign: 'center',
                      color: '#1e3a8a',
                      background: '#dbeafe',
                      fontSize: '0.98rem',
                      direction: 'ltr',
                    }}
                  >
                    {formatUnitCost(summary.overallAvg)}
                  </td>
                  <td colSpan={2} style={{ textAlign: 'center', color: '#64748b' }}>
                    —
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </>
  );
}

const GoodsCostSection = memo(function GoodsCostSection() {
  return (
    <div id="tabGoodsCostView" className="module-view" style={{ display: 'none' }}>
      <GoodsCostContent />
    </div>
  );
});

export default GoodsCostSection;
