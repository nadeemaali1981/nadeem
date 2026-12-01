'use client';
import React, { memo, useState, useEffect, useMemo, useCallback } from 'react';

interface SoldItemsRow {
  id: string | number;
  source: 'opening' | 'daily_sheet' | 'manual';
  movement_date: string;
  day_name: string;
  opening_balance: number;
  items_count: number;
  credit: number;
  credit_description: string;
  debit: number;
  debit_description: string;
  available_balance: number;
  sheet_date: string;
  can_delete: boolean;
}

interface SoldItemsSummary {
  total_opening: number;
  total_items: number;
  total_credit: number;
  total_debit: number;
  total_available: number;
  count: number;
}

const DAY_NAMES = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function getTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getArabicDayName(dateStr: string): string {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) {
    const dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
    if (!isNaN(dt.getTime())) return DAY_NAMES[dt.getDay()];
  }
  return '';
}

function formatMoneyNum(val: number): string {
  const n = Number(val) || 0;
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function SoldItemsLedgerContent() {
  const [rows, setRows] = useState<SoldItemsRow[]>([]);
  const [summary, setSummary] = useState<SoldItemsSummary>({
    total_opening: 0,
    total_items: 0,
    total_credit: 0,
    total_debit: 0,
    total_available: 0,
    count: 0,
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  // Add movement form
  const [formDate, setFormDate] = useState<string>(getTodayStr());
  const [formOpening, setFormOpening] = useState<string>('');
  const [formCredit, setFormCredit] = useState<string>('');
  const [formCreditDesc, setFormCreditDesc] = useState<string>('');
  const [formDebit, setFormDebit] = useState<string>('');
  const [formDebitDesc, setFormDebitDesc] = useState<string>('');

  // Filters
  const [filterFrom, setFilterFrom] = useState<string>('');
  const [filterTo, setFilterTo] = useState<string>('');
  const [filterDay, setFilterDay] = useState<string>('all');
  const [filterType, setFilterType] = useState<string>('all'); // all | opening | credit | debit
  const [filterSearch, setFilterSearch] = useState<string>('');

  const loadLedger = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/modules/sold-items-ledger');
      if (res.ok) {
        const data = await res.json();
        setRows(Array.isArray(data.rows) ? data.rows : []);
        setSummary(
          data.summary || {
            total_opening: 0,
            total_items: 0,
            total_credit: 0,
            total_debit: 0,
            total_available: 0,
            count: 0,
          }
        );
      }
    } catch (err) {
      console.error('Error loading sold items ledger:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as any).loadSoldItemsLedger = loadLedger;
  }, [loadLedger]);

  const filteredRows = useMemo(() => {
    const q = filterSearch.trim().toLowerCase();
    return rows.filter((r) => {
      if (filterFrom && r.movement_date && r.movement_date < filterFrom) return false;
      if (filterTo && r.movement_date && r.movement_date > filterTo) return false;
      if (filterDay !== 'all' && r.day_name !== filterDay) return false;

      if (filterType === 'opening' && !(r.opening_balance !== 0)) return false;
      if (filterType === 'credit' && !(r.credit > 0)) return false;
      if (filterType === 'debit' && !(r.debit > 0)) return false;

      if (q) {
        const hay = [
          r.day_name,
          r.movement_date,
          r.credit_description,
          r.debit_description,
          String(r.items_count || ''),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, filterFrom, filterTo, filterDay, filterType, filterSearch]);

  const filteredTotals = useMemo(() => {
    let opening = 0;
    let items = 0;
    let credit = 0;
    let debit = 0;
    filteredRows.forEach((r) => {
      opening += Number(r.opening_balance || 0);
      items += Number(r.items_count || 0);
      credit += Number(r.credit || 0);
      debit += Number(r.debit || 0);
    });
    const available = Math.round((opening + credit - debit) * 100) / 100;
    return {
      opening: Math.round(opening * 100) / 100,
      items,
      credit: Math.round(credit * 100) / 100,
      debit: Math.round(debit * 100) / 100,
      available,
    };
  }, [filteredRows]);

  const setQuickDate = (range: 'today' | 'week' | 'month' | 'year' | 'all') => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    if (range === 'today') {
      const t = fmt(now);
      setFilterFrom(t);
      setFilterTo(t);
    } else if (range === 'week') {
      const start = new Date(now);
      start.setDate(now.getDate() - 6);
      setFilterFrom(fmt(start));
      setFilterTo(fmt(now));
    } else if (range === 'month') {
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
    setFilterFrom('');
    setFilterTo('');
    setFilterDay('all');
    setFilterType('all');
    setFilterSearch('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const opVal = parseFloat(formOpening) || 0;
    const crVal = parseFloat(formCredit) || 0;
    const dbVal = parseFloat(formDebit) || 0;

    if (opVal === 0 && crVal <= 0 && dbVal <= 0) {
      alert('يرجى إدخال مبلغ في خانة الرصيد الافتتاحي أو دائن (+) أو مدين (-)');
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/modules/sold-items-ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          movement_date: formDate || getTodayStr(),
          day_name: getArabicDayName(formDate || getTodayStr()),
          opening_balance: opVal,
          credit: crVal,
          credit_description: formCreditDesc.trim(),
          debit: dbVal,
          debit_description: formDebitDesc.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر حفظ الحركة');

      setFormOpening('');
      setFormCredit('');
      setFormCreditDesc('');
      setFormDebit('');
      setFormDebitDesc('');
      setRows(Array.isArray(data.rows) ? data.rows : []);
      if (data.summary) setSummary(data.summary);

      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('تم حفظ الحركة في جدول عدد القطع المباعة بنجاح');
      }
    } catch (err: any) {
      alert(err.message || 'حدث خطأ أثناء الحفظ');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number | string) => {
    if (!confirm('هل أنت متأكد من حذف هذه الحركة؟')) return;
    try {
      const res = await fetch(`/api/modules/sold-items-ledger/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر الحذف');
      setRows(Array.isArray(data.rows) ? data.rows : []);
      if (data.summary) setSummary(data.summary);
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('تم حذف الحركة بنجاح');
      }
    } catch (err: any) {
      alert(err.message || 'خطأ أثناء الحذف');
    }
  };

  const goBackToExpenses = () => {
    if (typeof (window as any).openExpensesMainPage === 'function') {
      (window as any).openExpensesMainPage();
    } else if (typeof (window as any).switchTab === 'function') {
      (window as any).switchTab('expenses');
    }
  };

  const openDailyDate = (sheetDate: string) => {
    if (!sheetDate) return;
    if (typeof (window as any).selectHistoryDay === 'function') {
      (window as any).selectHistoryDay(sheetDate);
    }
    if (typeof (window as any).switchTab === 'function') {
      (window as any).switchTab('daily');
    }
  };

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
            stroke="#be185d"
            strokeWidth="2.3"
          >
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
            <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
            <line x1="12" y1="22.08" x2="12" y2="12" />
          </svg>
          جدول عدد القطع المباعة (متفرع من المصاريف الثابتة)
        </span>
        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={goBackToExpenses}>
            ⬅️ رجوع لسجل المصاريف
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadLedger}>
            🔄 تحديث البيانات
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
            🖨️ طباعة
          </button>
        </div>
      </div>

      {/* Expenses Sub-Navigation Strip */}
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
        <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#475569' }}>
          📑 فروع صفحة المصاريف:
        </span>
        <button
          type="button"
          onClick={goBackToExpenses}
          style={{
            padding: '5px 13px',
            fontSize: '0.82rem',
            fontWeight: 700,
            borderRadius: '7px',
            cursor: 'pointer',
            border: '1px solid #cbd5e1',
            background: '#f8fafc',
            color: '#334155',
          }}
        >
          💳 سجل المصاريف (التشغيلية والثابتة)
        </button>
        <button
          type="button"
          style={{
            padding: '5px 13px',
            fontSize: '0.82rem',
            fontWeight: 800,
            borderRadius: '7px',
            cursor: 'pointer',
            border: '1.5px solid #be185d',
            background: '#be185d',
            color: '#ffffff',
            boxShadow: '0 2px 4px rgba(190,24,93,0.22)',
          }}
        >
          📦 جدول عدد القطع المباعة (تحت المصاريف الثابتة)
        </button>
      </div>

      {/* Formula Info Banner */}
      <div
        style={{
          marginBottom: '0.75rem',
          padding: '0.65rem 1rem',
          borderRadius: '8px',
          background: '#fdf2f8',
          border: '1px solid #fbcfe8',
          borderRight: '4px solid #be185d',
          fontSize: '0.82rem',
          color: '#831843',
          fontWeight: 700,
          lineHeight: 1.55,
        }}
      >
        📐 <b>معادلة التعبئة التلقائية:</b> يتم نقل <b>عدد القطع المباعة</b> تلقائياً من دفتر اليومية، وتعبئة خانة{' '}
        <b>الدائن (+)</b> تلقائياً بمعادلة (<code>عدد القطع المباعة × 0.1</code>) مع بيان <b>&quot;عدد قطع مباعة&quot;</b> —{' '}
        و<b>إجمالي المتوفر</b> = <code>الرصيد الافتتاحي + إجمالي الدائن − إجمالي المدين</code>.
      </div>

      {/* KPI Cards */}
      <div
        className="module-kpi-grid"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', marginBottom: '0.85rem' }}
      >
        <div className="kpi-card" style={{ borderRight: '4px solid #d97706', background: '#fffbeb', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#92400e', fontSize: '0.82rem' }}>🏛️ الرصيد الافتتاحي</span>
          <span className="kpi-value" style={{ color: '#b45309', fontSize: '1.35rem' }}>
            {formatMoneyNum(filteredTotals.opening)}
          </span>
        </div>
        <div className="kpi-card" style={{ borderRight: '4px solid #be185d', background: '#fdf2f8', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#9d174d', fontSize: '0.82rem' }}>📦 إجمالي القطع المباعة</span>
          <span className="kpi-value" style={{ color: '#be185d', fontSize: '1.35rem' }}>
            {filteredTotals.items.toLocaleString()}
          </span>
        </div>
        <div className="kpi-card" style={{ borderRight: '4px solid #059669', background: '#ecfdf5', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#065f46', fontSize: '0.82rem' }}>➕ إجمالي الدائن (القطع × 0.1)</span>
          <span className="kpi-value" style={{ color: '#059669', fontSize: '1.35rem' }}>
            +{formatMoneyNum(filteredTotals.credit)}
          </span>
        </div>
        <div className="kpi-card" style={{ borderRight: '4px solid #dc2626', background: '#fef2f2', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#991b1b', fontSize: '0.82rem' }}>➖ إجمالي المدين</span>
          <span className="kpi-value" style={{ color: '#dc2626', fontSize: '1.35rem' }}>
            -{formatMoneyNum(filteredTotals.debit)}
          </span>
        </div>
        <div className="kpi-card" style={{ borderRight: '4px solid #1e40af', background: '#eff6ff', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#1e3a8a', fontSize: '0.82rem' }}>💰 إجمالي المتوفر (دائن − مدين)</span>
          <span
            className="kpi-value"
            style={{
              color: filteredTotals.available >= 0 ? '#1d4ed8' : '#dc2626',
              fontSize: '1.4rem',
            }}
          >
            {formatMoneyNum(filteredTotals.available)}
          </span>
        </div>
      </div>

      {/* Form: Add Opening Balance / Debit / Manual Credit */}
      <div
        className="card"
        style={{
          marginBottom: '0.85rem',
          border: '1px solid #fbcfe8',
          boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
        }}
      >
        <div
          className="card-header"
          style={{ background: '#fdf2f8', borderBottom: '1px solid #fbcfe8', padding: '0.55rem 0.9rem' }}
        >
          <span className="card-title" style={{ color: '#9d174d', fontWeight: 800, fontSize: '0.88rem' }}>
            📝 تسجيل رصيد افتتاحي أو حركة مدين (-) / دائن (+)
          </span>
          <span style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 600 }}>
            (حركات عدد القطع المباعة × 0.1 تُضاف تلقائياً من دفتر اليومية)
          </span>
        </div>
        <form onSubmit={handleSubmit} style={{ padding: '0.85rem 0.95rem' }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: '0.65rem',
              alignItems: 'end',
            }}
          >
            <div className="form-group">
              <label>التاريخ ({getArabicDayName(formDate) || 'اليوم'}):</label>
              <input
                type="date"
                className="form-input"
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label style={{ color: '#b45309' }}>رصيد افتتاحي:</label>
              <input
                type="number"
                step="any"
                className="form-input"
                style={{ textAlign: 'center', fontWeight: 800, borderColor: '#fde68a', background: '#fffbeb', color: '#b45309' }}
                placeholder="0.00"
                value={formOpening}
                onChange={(e) => setFormOpening(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label style={{ color: '#047857' }}>دائن (+) [إضافي]:</label>
              <input
                type="number"
                step="any"
                min="0"
                className="form-input"
                style={{ textAlign: 'center', fontWeight: 800, borderColor: '#a7f3d0', background: '#f0fdf4', color: '#047857' }}
                placeholder="0.00"
                value={formCredit}
                onChange={(e) => setFormCredit(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label style={{ color: '#047857' }}>البيان (بيان الدائن):</label>
              <input
                type="text"
                className="form-input"
                placeholder="بيان الدائن (اختياري)"
                value={formCreditDesc}
                onChange={(e) => setFormCreditDesc(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label style={{ color: '#b91c1c' }}>مدين (-) [يُخصم من المتوفر]:</label>
              <input
                type="number"
                step="any"
                min="0"
                className="form-input"
                style={{ textAlign: 'center', fontWeight: 800, borderColor: '#fecaca', background: '#fef2f2', color: '#b91c1c' }}
                placeholder="0.00"
                value={formDebit}
                onChange={(e) => setFormDebit(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label style={{ color: '#b91c1c' }}>البيان (بيان المدين):</label>
              <input
                type="text"
                className="form-input"
                placeholder="مثال: صرف / سحب / تغطية مصروف..."
                value={formDebitDesc}
                onChange={(e) => setFormDebitDesc(e.target.value)}
              />
            </div>

            <div>
              <button
                type="submit"
                disabled={saving}
                className="btn btn-primary"
                style={{ width: '100%', height: '32px', background: '#be185d', borderColor: '#9d174d', fontWeight: 800 }}
              >
                {saving ? 'جاري الحفظ...' : '💾 تثبيت الحركة'}
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* Filters Bar */}
      <div className="sales-filters-card" style={{ marginBottom: '0.75rem' }}>
        <div className="filters-row" style={{ gap: '0.55rem' }}>
          <div className="filter-item">
            <label>من تاريخ:</label>
            <input
              type="date"
              className="form-input"
              style={{ height: '29px' }}
              value={filterFrom}
              onChange={(e) => setFilterFrom(e.target.value)}
            />
          </div>
          <div className="filter-item">
            <label>إلى تاريخ:</label>
            <input
              type="date"
              className="form-input"
              style={{ height: '29px' }}
              value={filterTo}
              onChange={(e) => setFilterTo(e.target.value)}
            />
          </div>
          <div className="filter-item">
            <label>اليوم:</label>
            <select
              className="form-input"
              style={{ height: '29px', fontWeight: 600 }}
              value={filterDay}
              onChange={(e) => setFilterDay(e.target.value)}
            >
              <option value="all">كل الأيام</option>
              <option value="السبت">السبت</option>
              <option value="الأحد">الأحد</option>
              <option value="الإثنين">الإثنين</option>
              <option value="الثلاثاء">الثلاثاء</option>
              <option value="الأربعاء">الأربعاء</option>
              <option value="الخميس">الخميس</option>
              <option value="الجمعة">الجمعة</option>
            </select>
          </div>
          <div className="filter-item">
            <label>النوع:</label>
            <select
              className="form-input"
              style={{ height: '29px', fontWeight: 600 }}
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
            >
              <option value="all">الكل</option>
              <option value="opening">🏛️ رصيد افتتاحي</option>
              <option value="credit">➕ دائن (عدد قطع مباعة)</option>
              <option value="debit">➖ مدين</option>
            </select>
          </div>
          <div className="filter-item" style={{ flex: 1, minWidth: '170px' }}>
            <label>البيان:</label>
            <input
              type="text"
              className="form-input"
              style={{ height: '29px', width: '100%' }}
              placeholder="🔍 بحث في البيان أو التاريخ..."
              value={filterSearch}
              onChange={(e) => setFilterSearch(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('today')}>
              اليوم
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('week')}>
              الأسبوع
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('month')}>
              الشهر
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('year')}>
              السنة
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('all')}>
              الكل
            </button>
            <button type="button" className="btn btn-danger btn-sm" onClick={resetFilters}>
              إعادة ضبط
            </button>
          </div>
        </div>
      </div>

      {/* Main Sold Items Ledger Table */}
      <div className="card" style={{ marginBottom: 0 }}>
        <div
          className="card-header"
          style={{
            background: '#9d174d',
            color: '#ffffff',
            borderBottom: '2px solid #831843',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.4rem',
          }}
        >
          <span className="card-title" style={{ color: '#ffffff' }}>
            📦 جدول عدد القطع المباعة وحساب المتوفر ({filteredRows.length} حركة)
          </span>
          <span style={{ fontSize: '0.77rem', color: '#fce7f3', fontWeight: 700 }}>
            إجمالي المتوفر الكلي: {formatMoneyNum(summary.total_available)}
          </span>
        </div>

        <div className="table-responsive" style={{ maxHeight: '68vh', overflowY: 'auto' }}>
          <table className="custom-table" style={{ fontSize: '0.83rem', minWidth: '980px' }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 5 }}>
              <tr>
                <th style={{ width: '40px' }}>#</th>
                <th style={{ width: '105px', background: '#fef3c7', color: '#92400e' }}>رصيد افتتاحي</th>
                <th style={{ width: '88px' }}>اليوم</th>
                <th style={{ width: '105px' }}>التاريخ</th>
                <th style={{ width: '115px', background: '#fce7f3', color: '#9d174d' }}>عدد القطع المباعة</th>
                <th style={{ width: '105px', background: '#dcfce7', color: '#166534' }}>دائن (+)</th>
                <th style={{ background: '#f0fdf4', color: '#166534' }}>البيان (بيان الدائن)</th>
                <th style={{ width: '105px', background: '#fee2e2', color: '#991b1b' }}>مدين (-)</th>
                <th style={{ background: '#fef2f2', color: '#991b1b' }}>البيان (بيان المدين)</th>
                <th style={{ width: '120px', background: '#dbeafe', color: '#1e3a8a' }}>إجمالي المتوفر</th>
                <th style={{ width: '75px' }}>إجراء</th>
              </tr>
            </thead>
            <tbody>
              {loading && filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={11} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                    جاري تحميل جدول عدد القطع المباعة...
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={11} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                    لا توجد حركات مسجلة تطابق الفلاتر الحالية.
                  </td>
                </tr>
              ) : (
                filteredRows.map((r, idx) => {
                  const isOpening = r.source === 'opening';
                  const isDaily = r.source === 'daily_sheet';
                  return (
                    <tr
                      key={String(r.id)}
                      style={{
                        background: isOpening ? '#fffbeb' : isDaily ? '#ffffff' : '#fefce8',
                      }}
                    >
                      <td style={{ textAlign: 'center', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                      <td
                        style={{
                          textAlign: 'center',
                          fontWeight: 800,
                          color: r.opening_balance !== 0 ? '#b45309' : '#cbd5e1',
                          background: r.opening_balance !== 0 ? '#fffbeb' : undefined,
                          direction: 'ltr',
                        }}
                      >
                        {r.opening_balance !== 0 ? formatMoneyNum(r.opening_balance) : '-'}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 700, color: '#1e293b' }}>
                        {r.day_name || '-'}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {r.movement_date || '-'}
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          fontWeight: 800,
                          color: r.items_count > 0 ? '#be185d' : '#cbd5e1',
                          background: r.items_count > 0 ? '#fdf2f8' : undefined,
                        }}
                      >
                        {r.items_count > 0 ? r.items_count.toLocaleString() : '-'}
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          fontWeight: 800,
                          color: r.credit > 0 ? '#059669' : '#cbd5e1',
                          background: r.credit > 0 ? '#f0fdf4' : undefined,
                          direction: 'ltr',
                        }}
                      >
                        {r.credit > 0 ? `+${formatMoneyNum(r.credit)}` : '-'}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 700, color: '#1e293b', padding: '0.35rem 0.5rem' }}>
                        {r.credit_description || <span style={{ color: '#cbd5e1' }}>-</span>}
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          fontWeight: 800,
                          color: r.debit > 0 ? '#dc2626' : '#cbd5e1',
                          background: r.debit > 0 ? '#fef2f2' : undefined,
                          direction: 'ltr',
                        }}
                      >
                        {r.debit > 0 ? `-${formatMoneyNum(r.debit)}` : '-'}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 600, color: '#1e293b', padding: '0.35rem 0.5rem' }}>
                        {r.debit_description || <span style={{ color: '#cbd5e1' }}>-</span>}
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          fontWeight: 900,
                          color: r.available_balance >= 0 ? '#1e40af' : '#dc2626',
                          background: '#eff6ff',
                          direction: 'ltr',
                        }}
                      >
                        {formatMoneyNum(r.available_balance)}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        {isDaily && r.sheet_date ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '2px 7px', fontSize: '0.73rem' }}
                            onClick={() => openDailyDate(r.sheet_date)}
                            title="فتح دفتر اليومية لهذا اليوم"
                          >
                            اليومية
                          </button>
                        ) : r.can_delete ? (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            style={{ padding: '2px 7px', fontSize: '0.73rem' }}
                            onClick={() => handleDelete(r.id)}
                            title="حذف الحركة"
                          >
                            🗑️
                          </button>
                        ) : (
                          <span style={{ color: '#94a3b8' }}>-</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {filteredRows.length > 0 && (
              <tfoot
                style={{
                  background: '#f1f5f9',
                  fontWeight: 900,
                  borderTop: '2px solid #94a3b8',
                  position: 'sticky',
                  bottom: 0,
                  zIndex: 4,
                }}
              >
                <tr>
                  <td style={{ textAlign: 'center' }}>Σ</td>
                  <td style={{ textAlign: 'center', color: '#b45309', background: '#fef3c7', direction: 'ltr' }}>
                    {formatMoneyNum(filteredTotals.opening)}
                  </td>
                  <td colSpan={2} style={{ textAlign: 'center', padding: '0.55rem' }}>
                    المجموع ({filteredRows.length} حركة)
                  </td>
                  <td style={{ textAlign: 'center', color: '#be185d', background: '#fce7f3' }}>
                    {filteredTotals.items.toLocaleString()}
                  </td>
                  <td style={{ textAlign: 'center', color: '#059669', background: '#dcfce7', direction: 'ltr' }}>
                    +{formatMoneyNum(filteredTotals.credit)}
                  </td>
                  <td style={{ textAlign: 'center', color: '#64748b', fontSize: '0.76rem' }}>
                    إجمالي المتوفر المفلتر:
                  </td>
                  <td style={{ textAlign: 'center', color: '#dc2626', background: '#fee2e2', direction: 'ltr' }}>
                    -{formatMoneyNum(filteredTotals.debit)}
                  </td>
                  <td style={{ textAlign: 'center', fontWeight: 800, color: '#1e40af', direction: 'ltr' }}>
                    {formatMoneyNum(filteredTotals.available)}
                  </td>
                  <td style={{ textAlign: 'center', color: '#1e40af', background: '#dbeafe', direction: 'ltr' }}>
                    {formatMoneyNum(summary.total_available)}
                  </td>
                  <td></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </>
  );
}

const SoldItemsLedgerSection = memo(function SoldItemsLedgerSection() {
  return (
    <div id="tabSoldItemsLedgerView" className="module-view" style={{ display: 'none' }}>
      <SoldItemsLedgerContent />
    </div>
  );
});

export default SoldItemsLedgerSection;
