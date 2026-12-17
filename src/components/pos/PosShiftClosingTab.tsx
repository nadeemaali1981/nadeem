'use client';
import React, { useState, useEffect, useCallback } from 'react';
import type { PosLang, PosShiftClosingRecord, PosShiftSummary } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';

interface PosShiftClosingTabProps {
  lang: PosLang;
  companyName: string;
  currencySymbol: string;
}

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export default function PosShiftClosingTab({
  lang,
  companyName,
  currencySymbol
}: PosShiftClosingTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';

  const today = new Date().toISOString().slice(0, 10);
  const [shiftDate, setShiftDate] = useState(today);
  const [summary, setSummary] = useState<PosShiftSummary | null>(null);
  const [closings, setClosings] = useState<PosShiftClosingRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const [openingCash, setOpeningCash] = useState('0');
  const [actualCash, setActualCash] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadShift = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/pos/shift-summary?date=${encodeURIComponent(shiftDate)}`, { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data.success) {
        setSummary(data.summary);
        setClosings(Array.isArray(data.closings) ? data.closings : []);
      }
    } finally {
      setLoading(false);
    }
  }, [shiftDate]);

  useEffect(() => {
    loadShift();
  }, [loadShift]);

  const openingNum = Math.max(0, parseFloat(openingCash) || 0);
  const expectedDrawerCash = summary ? round2(openingNum + summary.expected_cash_from_sales) : openingNum;
  const hasActualInput = actualCash.trim() !== '';
  const actualNum = Math.max(0, parseFloat(actualCash) || 0);
  const variance = round2(actualNum - expectedDrawerCash);

  const handleSaveClosing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasActualInput) {
      setMsg({ type: 'err', text: isAr ? 'يرجى إدخال المبلغ الفعلي الموجود في الدرج' : 'Enter actual cash counted in drawer' });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/pos/shift-closings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shift_date: shiftDate,
          opening_cash: openingNum,
          actual_drawer_cash: actualNum,
          notes: notes.trim()
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل حفظ إغلاق الشفت');
      setMsg({
        type: 'ok',
        text: isAr
          ? `✅ تم حفظ تقرير إغلاق الشفت (${shiftDate}) بنجاح`
          : `✅ Shift Z-Report (${shiftDate}) saved successfully`
      });
      setNotes('');
      await loadShift();
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSaving(false);
    }
  };

  const printZReport = (rec: {
    shift_date: string;
    closed_by_name?: string;
    opening_cash: number;
    cash_sales: number;
    card_sales: number;
    cliq_sales: number;
    cash_returns: number;
    card_returns: number;
    expected_drawer_cash: number;
    actual_drawer_cash: number;
    variance_amount: number;
    invoices_count: number;
    returns_count: number;
    items_sold: number;
    notes?: string;
  }) => {
    const varLabel =
      rec.variance_amount === 0
        ? isAr ? 'مطابق تماماً' : 'Balanced'
        : rec.variance_amount > 0
          ? isAr ? 'زيادة في الصندوق' : 'Overage'
          : isAr ? 'عجز في الصندوق' : 'Shortage';

    const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${isAr ? 'rtl' : 'ltr'}">
<head>
  <meta charset="utf-8" />
  <title>Z-Report ${rec.shift_date}</title>
  <style>
    @page { size: 80mm auto; margin: 3mm; }
    body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; width: 74mm; margin: 0; padding: 4px; font-size: 11.5px; color: #0f172a; }
    .center { text-align: center; }
    .line { border-top: 1px dashed #64748b; margin: 7px 0; }
    .row { display: flex; justify-content: space-between; margin: 3px 0; }
    .bold { font-weight: 800; }
    .big { font-size: 13.5px; font-weight: 900; padding: 4px 0; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; margin: 5px 0; }
  </style>
</head>
<body>
  <div class="center">
    <div style="font-size:15px; font-weight:900;">${companyName}</div>
    <div class="bold">${isAr ? 'تقرير إغلاق الشفت / الصندوق (Z-Report)' : 'SHIFT CLOSING / Z-REPORT'}</div>
    <div>${rec.shift_date}</div>
    ${rec.closed_by_name ? `<div>${t.cashier}: ${rec.closed_by_name}</div>` : ''}
  </div>
  <div class="line"></div>
  <div class="row"><span>${isAr ? 'عدد الفواتير:' : 'Invoices:'}</span><b>${rec.invoices_count}</b></div>
  <div class="row"><span>${isAr ? 'عمليات المرتجع/التبديل:' : 'Returns/Exchanges:'}</span><b>${rec.returns_count}</b></div>
  <div class="row"><span>${isAr ? 'صافي القطع المباعة:' : 'Net Items Sold:'}</span><b>${rec.items_sold}</b></div>
  <div class="line"></div>
  <div class="row"><span>${isAr ? 'رصيد بداية الدرج:' : 'Opening Drawer:'}</span><span>${fmt(rec.opening_cash)} ${currencySymbol}</span></div>
  <div class="row"><span>${isAr ? 'مبيعات الكاش:' : 'Cash Sales:'}</span><span>${fmt(rec.cash_sales)} ${currencySymbol}</span></div>
  <div class="row"><span>${isAr ? 'صافي مرتجع/تبديل الكاش:' : 'Cash Returns/Exch:'}</span><span>${fmt(rec.cash_returns)} ${currencySymbol}</span></div>
  <div class="row"><span>${isAr ? 'مبيعات البطاقة / الفيزا:' : 'Card / Visa:'}</span><span>${fmt(rec.card_sales - rec.cliq_sales)} ${currencySymbol}</span></div>
  <div class="row"><span>${isAr ? 'مبيعات كليك (CliQ):' : 'CliQ Sales:'}</span><span>${fmt(rec.cliq_sales)} ${currencySymbol}</span></div>
  <div class="line"></div>
  <div class="row bold"><span>${isAr ? 'النقد المتوقع بالدرج:' : 'Expected Drawer:'}</span><span>${fmt(rec.expected_drawer_cash)} ${currencySymbol}</span></div>
  <div class="row bold"><span>${isAr ? 'المبلغ الفعلي بالدرج:' : 'Actual Counted:'}</span><span>${fmt(rec.actual_drawer_cash)} ${currencySymbol}</span></div>
  <div class="row big"><span>${varLabel}:</span><span>${rec.variance_amount > 0 ? '+' : ''}${fmt(rec.variance_amount)} ${currencySymbol}</span></div>
  ${rec.notes ? `<div style="margin-top:6px;"><b>${isAr ? 'ملاحظات:' : 'Notes:'}</b> ${rec.notes}</div>` : ''}
</body>
</html>`;

    const win = window.open('', '_blank', 'width=420,height=640');
    if (!win) return;
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 220);
  };

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      {/* Date Selector Bar */}
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
          <div>
            <div style={{ fontWeight: 900, fontSize: '1.02rem', color: '#0f172a' }}>
              🧾 {isAr ? 'تقرير إغلاق الشفت / الصندوق اليومي (Shift Closing / Z-Report)' : 'Daily Shift Closing / Z-Report'}
            </div>
            <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
              {isAr ? 'ملخص الكاش والبطاقة وكليك والمرتجعات ومطابقة الدرج الفعلي لاكتشاف أي عجز أو زيادة فوراً' : 'Reconcile cash drawer, card/CliQ sales, returns, and variance'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
            <input type="date" className="form-input" value={shiftDate} onChange={(e) => setShiftDate(e.target.value)} style={{ height: '34px' }} />
            <button type="button" className="btn btn-primary btn-sm" onClick={loadShift} disabled={loading}>
              🔄 {loading ? t.processing : isAr ? 'تحديث' : 'Refresh'}
            </button>
          </div>
        </div>
      </div>

      {/* Live Shift Summary KPIs */}
      {summary && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: '0.65rem' }}>
            <div className="kpi-card" style={{ borderInlineStart: '4px solid #059669', background: '#ecfdf5', padding: '0.85rem' }}>
              <span className="kpi-title" style={{ color: '#065f46', fontWeight: 800 }}>💵 {isAr ? 'مبيعات الكاش' : 'Cash Sales'}</span>
              <span className="kpi-value" style={{ color: '#047857', fontWeight: 900, fontSize: '1.35rem' }}>
                {fmt(summary.cash_sales)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.73rem', color: '#065f46' }}>
                {isAr ? `صافي مرتجع/تبديل كاش: ${fmt(summary.cash_returns_net)}` : `Cash ret/exch: ${fmt(summary.cash_returns_net)}`}
              </span>
            </div>

            <div className="kpi-card" style={{ borderInlineStart: '4px solid #2563eb', background: '#eff6ff', padding: '0.85rem' }}>
              <span className="kpi-title" style={{ color: '#1e40af', fontWeight: 800 }}>💳 {isAr ? 'البطاقة (فيزا / الاتحاد / QR)' : 'Card / Visa / QR'}</span>
              <span className="kpi-value" style={{ color: '#1d4ed8', fontWeight: 900, fontSize: '1.35rem' }}>
                {fmt(summary.visa_sales + summary.ittihad_sales + summary.ittihad_qr_sales)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.73rem', color: '#1e3a8a' }}>
                Visa: {fmt(summary.visa_sales)} • {isAr ? 'اتحاد' : 'Ittihad'}: {fmt(summary.ittihad_sales + summary.ittihad_qr_sales)}
              </span>
            </div>

            <div className="kpi-card" style={{ borderInlineStart: '4px solid #7c3aed', background: '#f5f3ff', padding: '0.85rem' }}>
              <span className="kpi-title" style={{ color: '#5b21b6', fontWeight: 800 }}>⚡ {isAr ? 'مبيعات كليك (CliQ)' : 'CliQ Sales'}</span>
              <span className="kpi-value" style={{ color: '#6d28d9', fontWeight: 900, fontSize: '1.35rem' }}>
                {fmt(summary.cliq_sales)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.73rem', color: '#5b21b6' }}>
                {isAr ? `إجمالي الإلكتروني: ${fmt(summary.card_sales)}` : `Total Electronic: ${fmt(summary.card_sales)}`}
              </span>
            </div>

            <div className="kpi-card" style={{ borderInlineStart: '4px solid #0284c7', background: '#f0f9ff', padding: '0.85rem' }}>
              <span className="kpi-title" style={{ color: '#0369a1', fontWeight: 800 }}>🧾 {isAr ? 'الفواتير والمرتجعات' : 'Activity Summary'}</span>
              <span className="kpi-value" style={{ color: '#0c4a6e', fontWeight: 900, fontSize: '1.35rem' }}>
                {summary.invoices_count} {isAr ? 'فاتورة' : 'inv'}
              </span>
              <span style={{ fontSize: '0.73rem', color: '#0369a1' }}>
                {summary.net_items_sold} {isAr ? 'قطعة مباعة' : 'pcs sold'} • {summary.returns_count} {isAr ? 'مرتجع/تبديل' : 'returns'}
              </span>
            </div>
          </div>

          {/* Cash Drawer Count & Reconciliation Form */}
          <div className="card" style={{ padding: '0.95rem', marginBottom: 0, border: '1.5px solid #93c5fd' }}>
            <div style={{ fontWeight: 900, fontSize: '0.96rem', color: '#1e3a8a', marginBottom: '0.7rem' }}>
              🔐 {isAr ? 'مطابقة درج الكاش وإغلاق الشفت' : 'Cash Drawer Reconciliation & Close Shift'}
            </div>

            <form onSubmit={handleSaveClosing} style={{ display: 'grid', gap: '0.75rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.65rem' }}>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 800, color: '#334155' }}>
                    {isAr ? 'رصيد بداية الشفت في الدرج (فكّة)' : 'Opening Drawer Cash'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="form-input"
                    value={openingCash}
                    onChange={(e) => setOpeningCash(e.target.value)}
                    style={{ width: '100%', height: '38px', fontWeight: 800, fontSize: '0.95rem', textAlign: 'center' }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 800, color: '#1d4ed8' }}>
                    {isAr ? 'المبلغ المتوقع في الدرج (تلقائي)' : 'Expected Drawer Cash'}
                  </label>
                  <div
                    style={{
                      height: '38px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: '#eff6ff',
                      border: '1.5px solid #bfdbfe',
                      borderRadius: '8px',
                      fontWeight: 900,
                      fontSize: '1.05rem',
                      color: '#1d4ed8'
                    }}
                  >
                    {fmt(expectedDrawerCash)} {currencySymbol}
                  </div>
                </div>

                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 800, color: '#059669' }}>
                    {isAr ? 'المبلغ الفعلي الموجود في الدرج *' : 'Actual Cash Counted in Drawer *'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    className="form-input"
                    placeholder={fmt(expectedDrawerCash)}
                    value={actualCash}
                    onChange={(e) => setActualCash(e.target.value)}
                    style={{ width: '100%', height: '38px', fontWeight: 900, fontSize: '1rem', textAlign: 'center', border: '2px solid #10b981' }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: 800, color: '#334155' }}>
                    {isAr ? 'الفارق (عجز / زيادة)' : 'Drawer Variance'}
                  </label>
                  <div
                    style={{
                      height: '38px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderRadius: '8px',
                      fontWeight: 900,
                      fontSize: '0.96rem',
                      background: !hasActualInput ? '#f1f5f9' : variance === 0 ? '#dcfce7' : variance > 0 ? '#dbeafe' : '#fee2e2',
                      color: !hasActualInput ? '#64748b' : variance === 0 ? '#15803d' : variance > 0 ? '#1d4ed8' : '#b91c1c',
                      border: `1.5px solid ${!hasActualInput ? '#cbd5e1' : variance === 0 ? '#86efac' : variance > 0 ? '#93c5fd' : '#fca5a5'}`
                    }}
                  >
                    {!hasActualInput
                      ? isAr ? 'أدخل المبلغ الفعلي' : 'Enter actual count'
                      : variance === 0
                        ? `✅ ${isAr ? 'مطابق 100%' : 'Balanced (0.00)'}`
                        : variance > 0
                          ? `⬆️ ${isAr ? 'زيادة' : 'Overage'}: +${fmt(variance)} ${currencySymbol}`
                          : `⬇️ ${isAr ? 'عجز' : 'Shortage'}: ${fmt(variance)} ${currencySymbol}`}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  className="form-input"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={isAr ? 'ملاحظات إغلاق الشفت (اختياري)...' : 'Shift closing notes...'}
                  style={{ flex: 1, minWidth: '220px', height: '38px' }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ height: '38px', fontWeight: 800 }}
                  onClick={() =>
                    printZReport({
                      shift_date: shiftDate,
                      opening_cash: openingNum,
                      cash_sales: summary.cash_sales,
                      card_sales: summary.card_sales,
                      cliq_sales: summary.cliq_sales,
                      cash_returns: summary.cash_returns_net,
                      card_returns: summary.card_returns_net,
                      expected_drawer_cash: expectedDrawerCash,
                      actual_drawer_cash: hasActualInput ? actualNum : expectedDrawerCash,
                      variance_amount: hasActualInput ? variance : 0,
                      invoices_count: summary.invoices_count,
                      returns_count: summary.returns_count,
                      items_sold: summary.net_items_sold,
                      notes
                    })
                  }
                >
                  🖨️ {isAr ? 'طباعة Z-Report' : 'Print Z-Report'}
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving} style={{ height: '38px', fontWeight: 800 }}>
                  ✅ {saving ? t.processing : isAr ? 'اعتماد وحفظ إغلاق الشفت' : 'Save Shift Closing'}
                </button>
              </div>
            </form>

            {msg && (
              <div
                style={{
                  marginTop: '0.6rem',
                  padding: '0.5rem 0.75rem',
                  borderRadius: '8px',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  background: msg.type === 'ok' ? '#ecfdf5' : '#fef2f2',
                  color: msg.type === 'ok' ? '#047857' : '#b91c1c'
                }}
              >
                {msg.text}
              </div>
            )}
          </div>
        </>
      )}

      {/* Previous Shift Closings Log */}
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
        <div style={{ fontWeight: 900, fontSize: '0.94rem', color: '#0f172a', marginBottom: '0.6rem' }}>
          📋 {isAr ? 'سجل إغلاقات الشفت السابقة' : 'Shift Closing History'}
        </div>
        <div className="table-responsive">
          <table className="custom-table">
            <thead>
              <tr>
                <th>{t.date}</th>
                <th>{t.cashier}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'كاش' : 'Cash'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'بطاقة / كليك' : 'Card / CliQ'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'المتوقع بالدرج' : 'Expected'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'الفعلي بالدرج' : 'Actual'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'الفارق' : 'Variance'}</th>
                <th style={{ textAlign: 'center' }}>{t.actions}</th>
              </tr>
            </thead>
            <tbody>
              {closings.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '1.3rem', color: '#64748b' }}>
                    {t.noData}
                  </td>
                </tr>
              ) : (
                closings.map((c) => (
                  <tr key={c.id}>
                    <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{c.shift_date}</td>
                    <td style={{ fontWeight: 600 }}>{c.closed_by_name}</td>
                    <td style={{ textAlign: 'center', fontWeight: 700, color: '#059669' }}>{fmt(c.cash_sales)}</td>
                    <td style={{ textAlign: 'center', fontWeight: 700, color: '#2563eb' }}>{fmt(c.card_sales)}</td>
                    <td style={{ textAlign: 'center', fontWeight: 700 }}>{fmt(c.expected_drawer_cash)}</td>
                    <td style={{ textAlign: 'center', fontWeight: 800 }}>{fmt(c.actual_drawer_cash)}</td>
                    <td style={{ textAlign: 'center' }}>
                      <span
                        style={{
                          padding: '2px 9px',
                          borderRadius: '12px',
                          fontWeight: 900,
                          fontSize: '0.78rem',
                          background: c.variance_amount === 0 ? '#dcfce7' : c.variance_amount > 0 ? '#dbeafe' : '#fee2e2',
                          color: c.variance_amount === 0 ? '#15803d' : c.variance_amount > 0 ? '#1d4ed8' : '#b91c1c'
                        }}
                      >
                        {c.variance_amount === 0
                          ? isAr ? 'مطابق' : 'OK'
                          : `${c.variance_amount > 0 ? '+' : ''}${fmt(c.variance_amount)}`}
                      </span>
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ fontSize: '0.74rem' }}
                        onClick={() => printZReport(c)}
                      >
                        🖨️ Z-Report
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
