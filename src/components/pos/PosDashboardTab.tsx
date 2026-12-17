'use client';
import React, { useState, useEffect, useCallback } from 'react';
import type { PosCardChannel, PosDashboardData, PosLang, PosSettings } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';

interface PosDashboardTabProps {
  lang: PosLang;
  isManager: boolean;
  currencySymbol: string;
  settings: PosSettings;
  onSettingsSaved: (next: PosSettings) => void;
}

function fmt(val: number | null | undefined): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosDashboardTab({
  lang,
  isManager,
  currencySymbol,
  settings,
  onSettingsSaved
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
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState('');

  useEffect(() => {
    setPolicyAr(settings.return_policy_ar);
    setPolicyEn(settings.return_policy_en);
    setFooterAr(settings.receipt_footer_ar);
    setStorePhone(settings.store_phone);
    setStoreAddress(settings.store_address);
    setDefaultTax(String(settings.default_tax_rate || 0));
    setAutoSync(settings.auto_sync_daily_journal !== false);
    setDefaultChannel(settings.default_card_channel || 'sales_visa');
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
          default_card_channel: defaultChannel
        })
      });
      const json = await res.json();
      if (res.ok && json.success) {
        onSettingsSaved(json.settings);
        setSettingsMsg(isAr ? '✅ تم حفظ إعدادات الفاتورة والربط بنجاح' : '✅ Settings saved');
      }
    } finally {
      setSavingSettings(false);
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
          </div>
        </div>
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

          {/* Low & Out of Stock Alerts */}
          <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
            <div style={{ fontWeight: 900, fontSize: '0.94rem', color: '#b45309', marginBottom: '0.6rem' }}>
              ⚠️ {t.lowStockAlerts} ({data.low_stock_variants.length})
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
    </div>
  );
}
