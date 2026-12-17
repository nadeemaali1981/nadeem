'use client';
import React, { useState, useEffect, useCallback } from 'react';
import type { PosCardChannel, PosDashboardData, PosLang, PosQuickReorderLine, PosSettings } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';
import { exportRowsToCsv, exportRowsToExcel } from '@/lib/posExport';

interface PosDashboardTabProps {
  lang: PosLang;
  isManager: boolean;
  currencySymbol: string;
  settings: PosSettings;
  onSettingsSaved: (next: PosSettings) => void;
  onQuickReorder: (lines: PosQuickReorderLine[]) => void;
  onGoLiveResetComplete: () => Promise<void>;
}

function fmt(val: number | null | undefined): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosDashboardTab({
  lang,
  isManager,
  currencySymbol,
  settings,
  onSettingsSaved,
  onQuickReorder,
  onGoLiveResetComplete
}: PosDashboardTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;

  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(today);
  const [data, setData] = useState<PosDashboardData | null>(null);
  const [loading, setLoading] = useState(false);

  // Settings form state
  const [policyAr, setPolicyAr] = useState(settings.return_policy_ar);
  const [policyEn, setPolicyEn] = useState(settings.return_policy_en);
  const [footerAr, setFooterAr] = useState(settings.receipt_footer_ar);
  const [storePhone, setStorePhone] = useState(settings.store_phone);
  const [storeAddress, setStoreAddress] = useState(settings.store_address);
  const [defaultTax, setDefaultTax] = useState(String(settings.default_tax_rate || 0));
  const [autoSync, setAutoSync] = useState(settings.auto_sync_daily_journal !== false);
  const [defaultChannel, setDefaultChannel] = useState<PosCardChannel>(settings.default_card_channel || 'sales_visa');
  const [popularSizesText, setPopularSizesText] = useState((settings.popular_sizes || ['M', 'L', 'XL', '32', '34', '36', '48', '50']).join(', '));
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState('');

  // Go-Live Reset Modal state
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetMode, setResetMode] = useState<'transactions_only' | 'full_branch_clean'>('transactions_only');
  const [zeroStockQty, setZeroStockQty] = useState(true);
  const [clearDailySales, setClearDailySales] = useState(false);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetMsg, setResetMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setPolicyAr(settings.return_policy_ar);
    setPolicyEn(settings.return_policy_en);
    setFooterAr(settings.receipt_footer_ar);
    setStorePhone(settings.store_phone);
    setStoreAddress(settings.store_address);
    setDefaultTax(String(settings.default_tax_rate || 0));
    setAutoSync(settings.auto_sync_daily_journal !== false);
    setDefaultChannel(settings.default_card_channel || 'sales_visa');
    setPopularSizesText((settings.popular_sizes || ['M', 'L', 'XL', '32', '34', '36', '48', '50']).join(', '));
  }, [settings]);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/pos/dashboard?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`);
      const json = await res.json();
      if (res.ok && json.dashboard) {
        setData(json.dashboard);
      }
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsMsg('');
    try {
      const parsedSizes = popularSizesText
        .split(/[,،\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch('/api/pos/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          return_policy_ar: policyAr,
          return_policy_en: policyEn,
          receipt_footer_ar: footerAr,
          store_phone: storePhone,
          store_address: storeAddress,
          default_tax_rate: parseFloat(defaultTax) || 0,
          auto_sync_daily_journal: autoSync,
          default_card_channel: defaultChannel,
          popular_sizes: parsedSizes
        })
      });
      const json = await res.json();
      if (res.ok && json.success) {
        onSettingsSaved(json.settings);
        setSettingsMsg(isAr ? '✅ تم حفظ إعدادات الفاتورة والمقاسات الشائعة والربط بنجاح' : '✅ Settings saved');
      }
    } finally {
      setSavingSettings(false);
    }
  };

  const handleExportSalesReport = async (format: 'xlsx' | 'csv') => {
    try {
      const res = await fetch(`/api/pos/sales?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}&limit=200`);
      const json = await res.json();
      const salesList = Array.isArray(json.sales) ? json.sales : [];
      if (salesList.length === 0) {
        alert(isAr ? 'لا توجد فواتير في هذه الفترة للتصدير' : 'No invoices in this period');
        return;
      }
      const rows = salesList.map((s: any) => {
        const row: Record<string, any> = {
          [isAr ? 'رقم الفاتورة' : 'Invoice #']: s.invoice_number,
          [isAr ? 'التاريخ' : 'Date']: s.sale_date,
          [isAr ? 'العميل' : 'Customer']: s.customer_name || (isAr ? 'عابر' : 'Walk-in'),
          [isAr ? 'الكاشير' : 'Cashier']: s.cashier_name,
          [isAr ? 'طريقة الدفع' : 'Payment']: s.payment_method,
          [isAr ? 'المجموع الفرعي' : 'Subtotal']: s.subtotal,
          [isAr ? 'الخصومات' : 'Discounts']: (s.item_discount_total || 0) + (s.invoice_discount_amount || 0),
          [isAr ? 'الإجمالي' : 'Total']: s.total_amount,
          [isAr ? 'الحالة' : 'Status']: s.status
        };
        if (isManager) {
          row[isAr ? 'التكلفة' : 'COGS'] = s.total_cost;
          row[isAr ? 'مجمل الربح' : 'Gross Profit'] = s.gross_profit;
        }
        return row;
      });
      if (format === 'xlsx') exportRowsToExcel(`pos-sales-${fromDate}-to-${toDate}`, 'POS_Sales', rows);
      else exportRowsToCsv(`pos-sales-${fromDate}-to-${toDate}`, rows);
    } catch {}
  };

  const handleRunGoLiveReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetting(true);
    setResetMsg(null);
    try {
      const res = await fetch('/api/pos/reset-go-live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: resetMode,
          zero_stock_quantities: zeroStockQty,
          clear_daily_sales: clearDailySales,
          confirm_text: confirmPhrase.trim()
        })
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || 'تعذر تنفيذ التصفير');
      }
      setResetModalOpen(false);
      setConfirmPhrase('');
      setResetMsg({
        type: 'ok',
        text: isAr
          ? `✅ تم التصفير بنجاح للبدء الفعلي (تم مسح ${json.cleared_sales} فاتورة، ${json.cleared_returns} مرتجع، ${json.cleared_movements} حركة مخزون${json.cleared_products ? `، ${json.cleared_products} منتج` : ''}) مع الحفاظ الكامل على المستخدمين وإعدادات النظام.`
          : `✅ Go-Live Reset complete (cleared ${json.cleared_sales} sales, ${json.cleared_returns} returns, ${json.cleared_movements} movements).`
      });
      await Promise.all([loadDashboard(), onGoLiveResetComplete()]);
    } catch (err: any) {
      setResetMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setResetting(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      {/* Date Range Bar */}
      <div className="card" style={{ padding: '0.85rem', marginBottom: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
          <div style={{ fontWeight: 900, fontSize: '1rem', color: '#0f172a' }}>
            📊 {t.dashboardTitle}
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="date" className="form-input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} style={{ height: '34px' }} />
            <span style={{ fontWeight: 700, color: '#64748b' }}>→</span>
            <input type="date" className="form-input" value={toDate} onChange={(e) => setToDate(e.target.value)} style={{ height: '34px' }} />
            <button type="button" className="btn btn-primary btn-sm" onClick={loadDashboard} disabled={loading}>
              🔄 {loading ? t.processing : isAr ? 'تحديث' : 'Refresh'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExportSalesReport('xlsx')}>
              📊 Excel
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExportSalesReport('csv')}>
              📄 CSV
            </button>
          </div>
        </div>
        {resetMsg && (
          <div style={{ marginTop: '0.6rem', padding: '0.55rem 0.8rem', borderRadius: '8px', fontWeight: 700, fontSize: '0.82rem', background: resetMsg.type === 'ok' ? '#ecfdf5' : '#fef2f2', color: resetMsg.type === 'ok' ? '#047857' : '#b91c1c' }}>
            {resetMsg.text}
          </div>
        )}
        {!isManager && (
          <div style={{ marginTop: '0.55rem', padding: '0.45rem 0.7rem', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', fontSize: '0.8rem', fontWeight: 700, color: '#92400e' }}>
            🔒 {t.managerOnlyNotice}
          </div>
        )}
      </div>

      {data && (
        <>
          {/* KPI Cards Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.7rem' }}>
            <div className="kpi-card" style={{ borderInlineStart: '4px solid #2563eb', background: '#eff6ff', padding: '0.9rem' }}>
              <span className="kpi-title" style={{ color: '#1e40af', fontWeight: 800 }}>💵 {t.todaySales}</span>
              <span className="kpi-value" style={{ color: '#1d4ed8', fontWeight: 900, fontSize: '1.45rem' }}>
                {fmt(data.today_sales)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.76rem', color: '#475569', fontWeight: 700 }}>
                {data.today_invoices} {isAr ? 'فاتورة' : 'invoices'} • {data.today_items_sold} {isAr ? 'قطعة' : 'pcs'}
              </span>
            </div>

            <div className="kpi-card" style={{ borderInlineStart: '4px solid #0284c7', background: '#f0f9ff', padding: '0.9rem' }}>
              <span className="kpi-title" style={{ color: '#0369a1', fontWeight: 800 }}>🛍️ {t.periodSales}</span>
              <span className="kpi-value" style={{ color: '#0c4a6e', fontWeight: 900, fontSize: '1.45rem' }}>
                {fmt(data.period_net_sales)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.76rem', color: '#475569', fontWeight: 700 }}>
                {data.period_invoices} {isAr ? 'فاتورة' : 'invoices'} • {isAr ? 'نقدي' : 'Cash'}: {fmt(data.payment_breakdown.cash)} | {isAr ? 'بطاقة' : 'Card'}: {fmt(data.payment_breakdown.card)}
              </span>
            </div>

            {isManager && (
              <div className="kpi-card" style={{ borderInlineStart: '4px solid #059669', background: '#ecfdf5', padding: '0.9rem' }}>
                <span className="kpi-title" style={{ color: '#065f46', fontWeight: 800 }}>📈 {t.approxProfit}</span>
                <span className="kpi-value" style={{ color: '#047857', fontWeight: 900, fontSize: '1.45rem' }}>
                  {fmt(data.period_gross_profit)} {currencySymbol}
                </span>
                <span style={{ fontSize: '0.76rem', color: '#065f46', fontWeight: 700 }}>
                  {t.profitMargin}: {data.period_margin_percent ?? 0}% • {isAr ? 'تكلفة المباع' : 'COGS'}: {fmt(data.period_cogs)}
                </span>
              </div>
            )}

            <div className="kpi-card" style={{ borderInlineStart: '4px solid #d97706', background: '#fffbeb', padding: '0.9rem' }}>
              <span className="kpi-title" style={{ color: '#92400e', fontWeight: 800 }}>📦 {isAr ? 'حالة المخزون' : 'Stock Health'}</span>
              <span className="kpi-value" style={{ color: '#b45309', fontWeight: 900, fontSize: '1.45rem' }}>
                {data.inventory_summary.total_pieces} {isAr ? 'قطعة' : 'pcs'}
              </span>
              <span style={{ fontSize: '0.76rem', color: '#92400e', fontWeight: 700 }}>
                ⚠️ {data.inventory_summary.low_stock_count} {t.lowStock} • ⛔ {data.inventory_summary.out_of_stock_count} {t.outOfStock}
              </span>
            </div>
          </div>

          {/* Top Sellers Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '0.85rem' }}>
            {/* Top Models */}
            <div className="card" style={{ padding: '0.85rem', marginBottom: 0 }}>
              <div style={{ fontWeight: 900, fontSize: '0.92rem', marginBottom: '0.6rem', color: '#0f172a' }}>
                🏆 {t.topModels}
              </div>
              {data.top_products.length === 0 ? (
                <div style={{ color: '#64748b', fontSize: '0.84rem' }}>{t.noData}</div>
              ) : (
                <div style={{ display: 'grid', gap: '0.45rem' }}>
                  {data.top_products.map((p, idx) => (
                    <div key={p.product_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.45rem 0.6rem', background: '#f8fafc', borderRadius: '8px', fontSize: '0.82rem' }}>
                      <div>
                        <b>{idx + 1}. {p.product_name}</b>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>{p.category} {p.model_code ? `• ${p.model_code}` : ''}</div>
                      </div>
                      <div style={{ textAlign: isAr ? 'left' : 'right' }}>
                        <div style={{ fontWeight: 800, color: '#1d4ed8' }}>{p.qty_sold} {isAr ? 'قطعة' : 'pcs'}</div>
                        <div style={{ fontSize: '0.74rem', color: '#059669', fontWeight: 700 }}>{fmt(p.revenue)} {currencySymbol}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Top Sizes & Colors */}
            <div className="card" style={{ padding: '0.85rem', marginBottom: 0 }}>
              <div style={{ fontWeight: 900, fontSize: '0.92rem', marginBottom: '0.55rem', color: '#0f172a' }}>
                📏 {t.topSizes} & 🎨 {t.topColors}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                <div>
                  <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#1e40af', marginBottom: '0.35rem' }}>{t.size}</div>
                  {data.top_sizes.length === 0 ? (
                    <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>-</div>
                  ) : (
                    data.top_sizes.map((s) => (
                      <div key={s.size} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', padding: '3px 0', borderBottom: '1px dashed #e2e8f0' }}>
                        <b>{s.size}</b>
                        <span style={{ color: '#2563eb', fontWeight: 700 }}>{s.qty_sold}</span>
                      </div>
                    ))
                  )}
                </div>
                <div>
                  <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#047857', marginBottom: '0.35rem' }}>{t.color}</div>
                  {data.top_colors.length === 0 ? (
                    <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>-</div>
                  ) : (
                    data.top_colors.map((c) => (
                      <div key={c.color} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', padding: '3px 0', borderBottom: '1px dashed #e2e8f0' }}>
                        <b>{c.color}</b>
                        <span style={{ color: '#059669', fontWeight: 700 }}>{c.qty_sold}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Low & Out of Stock Alerts + Quick Reorder */}
          <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.6rem' }}>
              <div style={{ fontWeight: 900, fontSize: '0.94rem', color: '#b45309' }}>
                ⚠️ {t.lowStockAlerts} ({data.low_stock_variants.length})
              </div>
              {isManager && data.low_stock_variants.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ background: '#ea580c', borderColor: '#c2410c', fontWeight: 800 }}
                  onClick={() =>
                    onQuickReorder(
                      data.low_stock_variants.map((v) => ({
                        variant_id: v.id,
                        quantity: Math.max(5, v.min_stock_alert * 3 - Math.max(0, v.stock_qty)),
                        unit_cost: v.cost_price
                      }))
                    )
                  }
                >
                  🚚 {isAr ? `نقل النواقص لطلب المورد (${data.low_stock_variants.length})` : `Quick Reorder (${data.low_stock_variants.length})`}
                </button>
              )}
            </div>
            <div className="table-responsive">
              <table className="custom-table">
                <thead>
                  <tr>
                    <th>{t.item}</th>
                    <th>{t.color} / {t.size}</th>
                    <th>{t.sku}</th>
                    <th style={{ textAlign: 'center' }}>{t.stockQty}</th>
                    <th style={{ textAlign: 'center' }}>{t.minAlert}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.low_stock_variants.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: '1rem', color: '#059669', fontWeight: 700 }}>
                        ✅ {isAr ? 'جميع المقاسات والألوان متوفرة بمخزون آمن' : 'All sizes & colors are well stocked'}
                      </td>
                    </tr>
                  ) : (
                    data.low_stock_variants.map((v) => (
                      <tr key={v.id}>
                        <td style={{ fontWeight: 700 }}>{v.product_name}</td>
                        <td>{v.color} / <b>{v.size}</b></td>
                        <td style={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>{v.sku}</td>
                        <td style={{ textAlign: 'center' }}>
                          <span style={{ padding: '2px 9px', borderRadius: '12px', fontWeight: 900, background: v.stock_qty <= 0 ? '#fee2e2' : '#fef3c7', color: v.stock_qty <= 0 ? '#b91c1c' : '#b45309' }}>
                            {v.stock_qty}
                          </span>
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 700, color: '#64748b' }}>{v.min_stock_alert}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          {/* Frequent Return / Exchange Anomaly Insights */}
          {Array.isArray(data.frequent_return_alerts) && data.frequent_return_alerts.length > 0 && (
            <div className="card" style={{ padding: '0.9rem', marginBottom: 0, border: '1.5px solid #fca5a5', background: '#fff5f5' }}>
              <div style={{ fontWeight: 900, fontSize: '0.94rem', color: '#991b1b', marginBottom: '0.55rem' }}>
                🚨 {isAr ? 'تنبيه الموديلات ذات المرتجع / التبديل المتكرر (فحص المقاس والقالب قبل الطلب القادم)' : 'Frequent Return / Exchange Alerts (Check Sizing & Fit)'}
              </div>
              <div className="table-responsive">
                <table className="custom-table">
                  <thead>
                    <tr>
                      <th>{t.item}</th>
                      <th style={{ textAlign: 'center' }}>{isAr ? 'مباع' : 'Sold'}</th>
                      <th style={{ textAlign: 'center' }}>{isAr ? 'مرتجع / مبدّل' : 'Returned'}</th>
                      <th style={{ textAlign: 'center' }}>{isAr ? 'نسبة المرتجع' : 'Rate %'}</th>
                      <th>{isAr ? 'أكثر المقاسات المسترجعة' : 'Top Returned Sizes'}</th>
                      <th>{isAr ? 'الأسباب المسجلة' : 'Recorded Reasons'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.frequent_return_alerts.map((al) => (
                      <tr key={al.product_id}>
                        <td style={{ fontWeight: 800 }}>{al.product_name} <span style={{ color: '#64748b', fontSize: '0.75rem' }}>({al.model_code})</span></td>
                        <td style={{ textAlign: 'center', fontWeight: 700 }}>{al.total_sold_qty}</td>
                        <td style={{ textAlign: 'center', fontWeight: 900, color: '#dc2626' }}>{al.total_returned_qty}</td>
                        <td style={{ textAlign: 'center', fontWeight: 900, color: '#991b1b' }}>{al.return_rate_percent}%</td>
                        <td style={{ fontWeight: 700 }}>{al.top_sizes_returned.join('، ') || '-'}</td>
                        <td style={{ fontSize: '0.78rem' }}>{al.top_reasons.join(' • ') || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Manager Receipt & Sync Settings */}
      {isManager && (
        <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
          <div style={{ fontWeight: 900, fontSize: '0.95rem', color: '#0f172a', marginBottom: '0.7rem' }}>
            ⚙️ {t.posSettingsTitle}
          </div>
          <form onSubmit={handleSaveSettings} style={{ display: 'grid', gap: '0.65rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.6rem' }}>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{isAr ? 'هاتف المتجر (يظهر بالفاتورة)' : 'Store Phone'}</label>
                <input type="text" className="form-input" value={storePhone} onChange={(e) => setStorePhone(e.target.value)} style={{ width: '100%' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{isAr ? 'عنوان المتجر (يظهر بالفاتورة)' : 'Store Address'}</label>
                <input type="text" className="form-input" value={storeAddress} onChange={(e) => setStoreAddress(e.target.value)} style={{ width: '100%' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{isAr ? 'الضريبة الافتراضية %' : 'Default Tax %'}</label>
                <input type="number" step="any" min="0" max="100" className="form-input" value={defaultTax} onChange={(e) => setDefaultTax(e.target.value)} style={{ width: '100%' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.cardChannel}</label>
                <select className="form-input" value={defaultChannel} onChange={(e) => setDefaultChannel(e.target.value as PosCardChannel)} style={{ width: '100%' }}>
                  <option value="sales_visa">فيزا / NETWORK</option>
                  <option value="sales_ittihad">فيزا / الاتحاد</option>
                  <option value="sales_ittihad_qr">الاتحاد / QR</option>
                  <option value="sales_cliq">كليك</option>
                </select>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>
                  🔥 {isAr ? 'المقاسات الشائعة لتنبيه «المقاس الشائع نفد» (مفصولة بفاصلة)' : 'Popular Sizes for Gap Alerts (comma-separated)'}
                </label>
                <input
                  type="text"
                  className="form-input"
                  value={popularSizesText}
                  onChange={(e) => setPopularSizesText(e.target.value)}
                  placeholder="M, L, XL, 32, 34, 36, 48, 50"
                  style={{ width: '100%', direction: 'ltr', textAlign: isAr ? 'right' : 'left' }}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.policyTitle} (عربي)</label>
                <textarea className="form-input" rows={2} value={policyAr} onChange={(e) => setPolicyAr(e.target.value)} style={{ width: '100%' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.policyTitle} (English)</label>
                <textarea className="form-input" rows={2} value={policyEn} onChange={(e) => setPolicyEn(e.target.value)} style={{ width: '100%' }} />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.82rem', fontWeight: 700, color: '#0f766e' }}>
                <input type="checkbox" checked={autoSync} onChange={(e) => setAutoSync(e.target.checked)} />
                <span>🔗 {t.syncDailyToggle}</span>
              </label>
              <button type="submit" className="btn btn-primary btn-sm" disabled={savingSettings} style={{ fontWeight: 800 }}>
                💾 {savingSettings ? t.processing : t.save}
              </button>
            </div>
            {settingsMsg && <div style={{ color: '#047857', fontWeight: 700, fontSize: '0.82rem' }}>{settingsMsg}</div>}
          </form>
        </div>
      )}

      {/* Clean Reset for Go-Live (Manager Only — Protected by Double Confirmation) */}
      {isManager && (
        <div className="card" style={{ padding: '0.9rem', marginBottom: 0, border: '1.5px solid #fecaca', background: '#fff5f5' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.65rem' }}>
            <div>
              <div style={{ fontWeight: 900, fontSize: '0.95rem', color: '#991b1b' }}>
                🚀 {isAr ? 'تصفير بيانات الاختبار وتجهيز الافتتاح الفعلي (Clean Reset for Go-Live)' : 'Clean Reset for Go-Live'}
              </div>
              <div style={{ fontSize: '0.78rem', color: '#7f1d1d', marginTop: '2px' }}>
                {isAr
                  ? 'يمسح فواتير وحركات الاختبار للفرع الحالي فقط مع الحفاظ التام على المستخدمين والصلاحيات والفروع وإعدادات النظام — محمي بتأكيد مزدوج.'
                  : 'Safely cleans demo POS transactions for the active branch without touching users, branches, or system settings.'}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ background: '#dc2626', color: '#fff', borderColor: '#b91c1c', fontWeight: 800 }}
              onClick={() => {
                setConfirmPhrase('');
                setResetMsg(null);
                setResetModalOpen(true);
              }}
            >
              🧹 {isAr ? 'بدء التصفير للتشغيل الفعلي...' : 'Open Go-Live Reset...'}
            </button>
          </div>
        </div>
      )}

      {/* Double Confirmation Go-Live Reset Modal */}
      {resetModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.65)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
          onClick={() => setResetModalOpen(false)}
        >
          <div
            style={{ background: '#fff', borderRadius: '14px', width: '500px', maxWidth: '95vw', padding: '1.1rem', boxShadow: '0 24px 60px rgba(15,23,42,0.35)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 0.5rem', color: '#991b1b', fontWeight: 900 }}>
              ⚠️ {isAr ? 'تأكيد مزدوج — تصفير بيانات الاختبار للفرع الحالي' : 'Double Confirmation — Clean Reset for Go-Live'}
            </h3>
            <p style={{ fontSize: '0.82rem', color: '#475569', marginBottom: '0.8rem', lineHeight: 1.5 }}>
              {isAr
                ? 'لن يتم مسح المستخدمين أو الصلاحيات أو الفروع أو إعدادات الشركة. اختر نطاق التصفير المطلوب ثم اكتب عبارة التأكيد:'
                : 'Users, permissions, branches, and company settings will NOT be deleted. Choose reset scope and type the confirmation phrase:'}
            </p>
            <form onSubmit={handleRunGoLiveReset} style={{ display: 'grid', gap: '0.65rem' }}>
              <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', padding: '0.6rem', borderRadius: '8px', border: resetMode === 'transactions_only' ? '2px solid #2563eb' : '1px solid #cbd5e1', background: '#f8fafc', cursor: 'pointer' }}>
                <input type="radio" checked={resetMode === 'transactions_only'} onChange={() => setResetMode('transactions_only')} />
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.84rem' }}>{isAr ? 'إبقاء المنتجات والأصناف وتصفير المبيعات والتجارب فقط (موصى به)' : 'Keep Products — Clear Transactions Only (Recommended)'}</div>
                  <div style={{ fontSize: '0.75rem', color: '#64748b' }}>{isAr ? 'يمسح فواتير البيع، المرتجعات، حركات المخزون، إغلاقات الشفت، ودفعات الشركاء التجريبية.' : 'Clears sales, returns, stock movements, shift closings & test payouts.'}</div>
                </div>
              </label>

              {resetMode === 'transactions_only' && (
                <label style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', fontSize: '0.8rem', fontWeight: 700, paddingInlineStart: '1rem' }}>
                  <input type="checkbox" checked={zeroStockQty} onChange={(e) => setZeroStockQty(e.target.checked)} />
                  <span>{isAr ? 'تصفير كميات المخزون للمتغيرات لتبدأ الجرد الافتتاحي من 0' : 'Zero out variant stock quantities for fresh opening count'}</span>
                </label>
              )}

              <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', padding: '0.6rem', borderRadius: '8px', border: resetMode === 'full_branch_clean' ? '2px solid #dc2626' : '1px solid #cbd5e1', background: '#fff5f5', cursor: 'pointer' }}>
                <input type="radio" checked={resetMode === 'full_branch_clean'} onChange={() => setResetMode('full_branch_clean')} />
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#991b1b' }}>{isAr ? 'تصفير شامل (بما فيه المنتجات التجريبية والعملاء والشركاء)' : 'Full Clean (Also remove demo products, customers & POS partners)'}</div>
                  <div style={{ fontSize: '0.75rem', color: '#7f1d1d' }}>{isAr ? 'مناسب للبدء من صفحة بيضاء تماماً وإدخال بضاعتك الحقيقية من الصفر.' : 'Start completely blank before adding real products.'}</div>
                </div>
              </label>

              <label style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', fontSize: '0.8rem', fontWeight: 700, color: '#92400e' }}>
                <input type="checkbox" checked={clearDailySales} onChange={(e) => setClearDailySales(e.target.checked)} />
                <span>{isAr ? 'تصفير خانات المبيعات المرحلة في دفتر اليومية لهذا الفرع أيضاً (اختياري)' : 'Also zero synced daily_sheets sales for this branch (optional)'}</span>
              </label>

              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: 800, color: '#991b1b' }}>
                  {isAr ? 'اكتب عبارة التأكيد بالضبط: تصفير للبدء الفعلي' : 'Type exact phrase: RESET GO-LIVE'}
                </label>
                <input
                  type="text"
                  required
                  className="form-input"
                  value={confirmPhrase}
                  onChange={(e) => setConfirmPhrase(e.target.value)}
                  placeholder={isAr ? 'تصفير للبدء الفعلي' : 'RESET GO-LIVE'}
                  style={{ width: '100%', border: '2px solid #dc2626', fontWeight: 800, marginTop: '4px' }}
                />
              </div>

              {resetMsg && resetMsg.type === 'err' && (
                <div style={{ color: '#b91c1c', fontWeight: 700, fontSize: '0.8rem' }}>{resetMsg.text}</div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.35rem' }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setResetModalOpen(false)}>
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={resetting}
                  style={{ background: '#dc2626', borderColor: '#b91c1c', fontWeight: 900 }}
                >
                  {resetting ? t.processing : isAr ? '🚨 تأكيد وتنفيذ التصفير' : '🚨 Confirm Reset'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
