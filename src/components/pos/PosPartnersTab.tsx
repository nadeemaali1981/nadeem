'use client';
import React, { useState, useEffect, useCallback } from 'react';
import type { PosLang, PosProfitPartner, PosProfitShareReport } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';
import { exportRowsToCsv, exportRowsToExcel } from '@/lib/posExport';

interface PosPartnersTabProps {
  lang: PosLang;
  currencySymbol: string;
}

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosPartnersTab({ lang, currencySymbol }: PosPartnersTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;

  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(today);
  const [report, setReport] = useState<PosProfitShareReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Add/Edit Partner Form
  const [editingPartnerId, setEditingPartnerId] = useState<number | null>(null);
  const [pName, setPName] = useState('');
  const [pPhone, setPPhone] = useState('');
  const [pPercent, setPPercent] = useState('');
  const [pNotes, setPNotes] = useState('');
  const [savingPartner, setSavingPartner] = useState(false);

  // Payout Form
  const [payPartnerId, setPayPartnerId] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(today);
  const [payMethod, setPayMethod] = useState('cash');
  const [payNotes, setPayNotes] = useState('');
  const [savingPayout, setSavingPayout] = useState(false);

  // Quick Operating Expense Form
  const [expDate, setExpDate] = useState(today);
  const [expCat, setExpCat] = useState('إيجار / كهرباء / تشغيل');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [savingExp, setSavingExp] = useState(false);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/pos/partners/report?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`,
        { cache: 'no-store' }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'تعذر تحميل تقرير الشركاء والأرباح');
      }
      setReport(data.report);
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleSavePartner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pName.trim()) return;
    setSavingPartner(true);
    setMsg(null);
    try {
      const url = editingPartnerId ? `/api/pos/partners/${editingPartnerId}` : '/api/pos/partners';
      const method = editingPartnerId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: pName.trim(),
          phone: pPhone.trim(),
          profit_share_percent: parseFloat(pPercent) || 0,
          notes: pNotes.trim()
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل حفظ الشريك');
      setEditingPartnerId(null);
      setPName('');
      setPPhone('');
      setPPercent('');
      setPNotes('');
      setMsg({ type: 'ok', text: isAr ? '✅ تم حفظ بيانات ونسبة الشريك بنجاح' : '✅ Partner saved' });
      await loadReport();
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSavingPartner(false);
    }
  };

  const handleEditPartner = (p: PosProfitPartner) => {
    setEditingPartnerId(p.id);
    setPName(p.name);
    setPPhone(p.phone);
    setPPercent(String(p.profit_share_percent));
    setPNotes(p.notes);
  };

  const handleDeletePartner = async (p: PosProfitPartner) => {
    const ok = window.confirm(
      isAr ? `حذف الشريك "${p.name}" وجميع دفعاته المسجلة؟` : `Delete partner "${p.name}" and payouts?`
    );
    if (!ok) return;
    const res = await fetch(`/api/pos/partners/${p.id}`, { method: 'DELETE' });
    if (res.ok) await loadReport();
  };

  const handleAddPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payPartnerId || !(parseFloat(payAmount) > 0)) return;
    setSavingPayout(true);
    setMsg(null);
    try {
      const res = await fetch('/api/pos/partners/payouts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partner_id: Number(payPartnerId),
          payout_date: payDate,
          amount: parseFloat(payAmount),
          payment_method: payMethod,
          period_from: fromDate,
          period_to: toDate,
          notes: payNotes.trim()
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل تسجيل الدفعة');
      setPayAmount('');
      setPayNotes('');
      setMsg({ type: 'ok', text: isAr ? '✅ تم تسجيل دفعة الشريك وتحديث الرصيد المتبقي' : '✅ Payout recorded' });
      await loadReport();
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSavingPayout(false);
    }
  };

  const handleDeletePayout = async (id: number) => {
    const ok = window.confirm(isAr ? 'هل تريد حذف هذه الدفعة؟' : 'Delete this payout?');
    if (!ok) return;
    const res = await fetch(`/api/pos/partners/payouts/${id}`, { method: 'DELETE' });
    if (res.ok) await loadReport();
  };

  const handleAddQuickExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expDesc.trim() || !(parseFloat(expAmount) > 0)) return;
    setSavingExp(true);
    setMsg(null);
    try {
      const res = await fetch('/api/pos/quick-expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expense_date: expDate,
          category: expCat.trim(),
          description: expDesc.trim(),
          amount: parseFloat(expAmount)
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل إضافة المصروف');
      setExpDesc('');
      setExpAmount('');
      setMsg({ type: 'ok', text: isAr ? '✅ تمت إضافة المصروف السريع وتحديث صافي الربح فوراً' : '✅ Quick expense added' });
      await loadReport();
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSavingExp(false);
    }
  };

  const handleDeleteQuickExpense = async (id: number) => {
    const res = await fetch(`/api/pos/quick-expenses/${id}`, { method: 'DELETE' });
    if (res.ok) await loadReport();
  };

  const handleExportPartners = (format: 'xlsx' | 'csv') => {
    if (!report) return;
    const rows: Record<string, any>[] = [
      {
        [isAr ? 'البند / الشريك' : 'Item / Partner']: isAr ? 'صافي المبيعات (بعد المرتجع والتبديل)' : 'Net Sales',
        [isAr ? 'النسبة %' : 'Share %']: '',
        [isAr ? 'المبلغ / المستحق' : 'Amount / Entitlement']: report.net_sales,
        [isAr ? 'المدفوع' : 'Paid']: '',
        [isAr ? 'المتبقي' : 'Remaining']: ''
      },
      {
        [isAr ? 'البند / الشريك' : 'Item / Partner']: isAr ? 'تكلفة البضاعة المباعة الصافية' : 'Net COGS',
        [isAr ? 'النسبة %' : 'Share %']: '',
        [isAr ? 'المبلغ / المستحق' : 'Amount / Entitlement']: -report.net_cogs,
        [isAr ? 'المدفوع' : 'Paid']: '',
        [isAr ? 'المتبقي' : 'Remaining']: ''
      },
      {
        [isAr ? 'البند / الشريك' : 'Item / Partner']: isAr ? 'إجمالي المصاريف التشغيلية' : 'Operating Expenses',
        [isAr ? 'النسبة %' : 'Share %']: '',
        [isAr ? 'المبلغ / المستحق' : 'Amount / Entitlement']: -report.total_operating_expenses,
        [isAr ? 'المدفوع' : 'Paid']: '',
        [isAr ? 'المتبقي' : 'Remaining']: ''
      },
      {
        [isAr ? 'البند / الشريك' : 'Item / Partner']: isAr ? 'صافي الربح الحقيقي للفترة' : 'True Net Profit',
        [isAr ? 'النسبة %' : 'Share %']: '100%',
        [isAr ? 'المبلغ / المستحق' : 'Amount / Entitlement']: report.true_net_profit,
        [isAr ? 'المدفوع' : 'Paid']: '',
        [isAr ? 'المتبقي' : 'Remaining']: ''
      },
      ...report.partners.map((p) => ({
        [isAr ? 'البند / الشريك' : 'Item / Partner']: `${isAr ? 'شريك:' : 'Partner:'} ${p.name}`,
        [isAr ? 'النسبة %' : 'Share %']: `${p.profit_share_percent}%`,
        [isAr ? 'المبلغ / المستحق' : 'Amount / Entitlement']: p.period_entitlement,
        [isAr ? 'المدفوع' : 'Paid']: p.period_paid,
        [isAr ? 'المتبقي' : 'Remaining']: p.period_remaining
      }))
    ];
    if (format === 'xlsx') exportRowsToExcel(`pos-profit-partners-${fromDate}-to-${toDate}`, 'ProfitShares', rows);
    else exportRowsToCsv(`pos-profit-partners-${fromDate}-to-${toDate}`, rows);
  };

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      {/* Header & Period Filter */}
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0, border: '1.5px solid #fde68a', background: '#fffdf5' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.65rem' }}>
          <div>
            <div style={{ fontWeight: 900, fontSize: '1.05rem', color: '#78350f' }}>
              🤝 {isAr ? 'قسم الشركاء وحصص صافي الأرباح (للإدارة فقط)' : 'Profit-Share Partners (Manager Only)'}
            </div>
            <div style={{ fontSize: '0.78rem', color: '#92400e', fontWeight: 700, marginTop: '2px' }}>
              {isAr
                ? '🔒 محجوب تماماً عن الكاشير • تُحتسب نسب الشركاء من صافي الربح الحقيقي فقط وبفصل تام عن أصول ورأس مال المحل'
                : '🔒 Hidden from cashiers • Partner percentages apply ONLY to true net profit (fully separated from store assets & capital)'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="date" className="form-input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} style={{ height: '34px' }} />
            <span style={{ fontWeight: 700, color: '#64748b' }}>→</span>
            <input type="date" className="form-input" value={toDate} onChange={(e) => setToDate(e.target.value)} style={{ height: '34px' }} />
            <button type="button" className="btn btn-primary btn-sm" onClick={loadReport} disabled={loading}>
              🔄 {loading ? t.processing : isAr ? 'احتساب الأرباح' : 'Recalculate'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExportPartners('xlsx')}>
              📊 Excel
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExportPartners('csv')}>
              📄 CSV
            </button>
          </div>
        </div>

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

      {/* Real Net Profit Breakdown */}
      {report && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: '0.65rem' }}>
            <div className="kpi-card" style={{ borderInlineStart: '4px solid #2563eb', background: '#eff6ff', padding: '0.85rem' }}>
              <span className="kpi-title" style={{ color: '#1e40af', fontWeight: 800 }}>
                1. {isAr ? 'صافي المبيعات (بعد المرتجع والتبديل)' : 'Net Sales (After Returns)'}
              </span>
              <span className="kpi-value" style={{ color: '#1d4ed8', fontWeight: 900, fontSize: '1.35rem' }}>
                {fmt(report.net_sales)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.73rem', color: '#475569' }}>
                {isAr ? `مبيعات ${fmt(report.gross_sales)} − مرتجع ${fmt(report.returns_total)} + تبديل ${fmt(report.exchanges_total)}` : `Gross ${fmt(report.gross_sales)}`}
              </span>
            </div>

            <div className="kpi-card" style={{ borderInlineStart: '4px solid #dc2626', background: '#fef2f2', padding: '0.85rem' }}>
              <span className="kpi-title" style={{ color: '#991b1b', fontWeight: 800 }}>
                2. {isAr ? 'تكلفة البضاعة المباعة (بعد المرتجع)' : 'Net COGS (After Returns)'}
              </span>
              <span className="kpi-value" style={{ color: '#b91c1c', fontWeight: 900, fontSize: '1.35rem' }}>
                -{fmt(report.net_cogs)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.73rem', color: '#7f1d1d' }}>
                {isAr ? `مجمل الربح قبل المصاريف: ${fmt(report.gross_profit)}` : `Gross Profit: ${fmt(report.gross_profit)}`}
              </span>
            </div>

            <div className="kpi-card" style={{ borderInlineStart: '4px solid #d97706', background: '#fffbeb', padding: '0.85rem' }}>
              <span className="kpi-title" style={{ color: '#92400e', fontWeight: 800 }}>
                3. {isAr ? 'المصاريف التشغيلية للفترة' : 'Operating Expenses'}
              </span>
              <span className="kpi-value" style={{ color: '#b45309', fontWeight: 900, fontSize: '1.35rem' }}>
                -{fmt(report.total_operating_expenses)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.73rem', color: '#78350f' }}>
                {isAr ? `من اليومية: ${fmt(report.erp_operating_expenses)} + سريعة: ${fmt(report.quick_expenses_total)}` : `ERP: ${fmt(report.erp_operating_expenses)} + Quick: ${fmt(report.quick_expenses_total)}`}
              </span>
            </div>

            <div
              className="kpi-card"
              style={{
                borderInlineStart: `4px solid ${report.true_net_profit >= 0 ? '#059669' : '#dc2626'}`,
                background: report.true_net_profit >= 0 ? '#ecfdf5' : '#fef2f2',
                padding: '0.85rem'
              }}
            >
              <span className="kpi-title" style={{ color: report.true_net_profit >= 0 ? '#065f46' : '#991b1b', fontWeight: 900 }}>
                💎 {isAr ? 'صافي الربح الحقيقي للفترة' : 'True Net Profit'}
              </span>
              <span className="kpi-value" style={{ color: report.true_net_profit >= 0 ? '#047857' : '#b91c1c', fontWeight: 900, fontSize: '1.45rem' }}>
                {fmt(report.true_net_profit)} {currencySymbol}
              </span>
              <span style={{ fontSize: '0.73rem', fontWeight: 700, color: '#334155' }}>
                {isAr
                  ? `الشركاء: ${report.total_partners_percent}% • حصة المالك المتبقية: ${report.owner_remaining_percent}%`
                  : `Partners: ${report.total_partners_percent}% • Owner: ${report.owner_remaining_percent}%`}
              </span>
            </div>
          </div>

          {/* Partners Management & Entitlements Table */}
          <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
            <div style={{ fontWeight: 900, fontSize: '0.96rem', color: '#0f172a', marginBottom: '0.65rem' }}>
              👥 {isAr ? 'الشركاء والمستحق من صافي الربح (منفصل عن الأصول ورأس المال)' : 'Profit-Share Partners & Entitlements'}
            </div>

            {/* Add / Edit Partner Form */}
            <form
              onSubmit={handleSavePartner}
              style={{
                display: 'grid',
                gridTemplateColumns: '1.2fr 0.9fr 0.8fr 1.2fr auto',
                gap: '0.45rem',
                marginBottom: '0.8rem',
                padding: '0.65rem',
                background: '#f8fafc',
                borderRadius: '10px',
                border: '1px solid #e2e8f0'
              }}
            >
              <input type="text" required className="form-input" placeholder={isAr ? 'اسم الشريك *' : 'Partner Name *'} value={pName} onChange={(e) => setPName(e.target.value)} />
              <input type="text" className="form-input" placeholder={t.customerPhone} value={pPhone} onChange={(e) => setPPhone(e.target.value)} />
              <input type="number" step="any" min="0.01" max="100" required className="form-input" placeholder={isAr ? 'النسبة % (مثال 20)' : 'Share % (e.g. 20)'} value={pPercent} onChange={(e) => setPPercent(e.target.value)} />
              <input type="text" className="form-input" placeholder={isAr ? 'ملاحظات (نسبة من الربح فقط)' : 'Notes'} value={pNotes} onChange={(e) => setPNotes(e.target.value)} />
              <div style={{ display: 'flex', gap: '0.3rem' }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={savingPartner} style={{ fontWeight: 800 }}>
                  {savingPartner ? '...' : editingPartnerId ? t.save : isAr ? '+ إضافة شريك' : '+ Add Partner'}
                </button>
                {editingPartnerId && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setEditingPartnerId(null);
                      setPName('');
                      setPPhone('');
                      setPPercent('');
                      setPNotes('');
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>
            </form>

            <div className="table-responsive">
              <table className="custom-table">
                <thead>
                  <tr>
                    <th>{isAr ? 'الشريك' : 'Partner'}</th>
                    <th style={{ textAlign: 'center' }}>{isAr ? 'نسبة الربح فقط %' : 'Profit Share %'}</th>
                    <th style={{ textAlign: 'center' }}>{isAr ? 'المستحق للفترة' : 'Period Share'}</th>
                    <th style={{ textAlign: 'center' }}>{isAr ? 'المسلّم بالفترة' : 'Paid (Period)'}</th>
                    <th style={{ textAlign: 'center' }}>{isAr ? 'الرصيد المتبقي' : 'Remaining Balance'}</th>
                    <th style={{ textAlign: 'center' }}>{isAr ? 'إجمالي المسلّم تاريخياً' : 'Total Paid'}</th>
                    <th style={{ textAlign: 'center' }}>{t.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.partners.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', padding: '1.4rem', color: '#64748b' }}>
                        {isAr ? 'لم يتم إضافة شركاء أرباح بعد — أضف شريكاً وحدد نسبته من صافي الربح أعلاه.' : 'No profit-share partners added yet.'}
                      </td>
                    </tr>
                  ) : (
                    report.partners.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <div style={{ fontWeight: 800 }}>{p.name}</div>
                          <div style={{ fontSize: '0.73rem', color: '#64748b' }}>{p.phone} {p.notes ? `• ${p.notes}` : ''}</div>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <span style={{ background: '#dbeafe', color: '#1d4ed8', padding: '3px 10px', borderRadius: '14px', fontWeight: 900 }}>
                            {p.profit_share_percent}%
                          </span>
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 800, color: '#059669' }}>
                          {fmt(p.period_entitlement)} {currencySymbol}
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 700, color: '#2563eb' }}>
                          {fmt(p.period_paid)} {currencySymbol}
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 900, color: p.period_remaining > 0 ? '#b45309' : '#047857' }}>
                          {fmt(p.period_remaining)} {currencySymbol}
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 600, color: '#475569' }}>
                          {fmt(p.total_paid_all_time)} {currencySymbol}
                        </td>
                        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                          <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem', marginInlineEnd: '4px' }} onClick={() => handleEditPartner(p)}>
                            ✏️
                          </button>
                          <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem', color: '#dc2626' }} onClick={() => handleDeletePartner(p)}>
                            🗑️
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Two columns: Partner Payouts + Quick Operating Expenses */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '0.85rem' }}>
            {/* Partner Payouts */}
            <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
              <div style={{ fontWeight: 900, fontSize: '0.94rem', color: '#0f172a', marginBottom: '0.6rem' }}>
                💸 {isAr ? 'تسجيل دفعة مسلّمة لشريك وسجل الدفعات' : 'Partner Payouts Ledger'}
              </div>
              <form onSubmit={handleAddPayout} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem', marginBottom: '0.75rem', padding: '0.6rem', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <select className="form-input" required value={payPartnerId} onChange={(e) => setPayPartnerId(e.target.value)}>
                  <option value="">-- {isAr ? 'اختر الشريك' : 'Select Partner'} --</option>
                  {report.partners.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name} ({isAr ? 'المتبقي' : 'Rem'}: {fmt(p.period_remaining)})
                    </option>
                  ))}
                </select>
                <input type="number" step="any" min="0.01" required className="form-input" placeholder={isAr ? 'المبلغ المسلّم' : 'Payout Amount'} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
                <input type="date" className="form-input" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
                <select className="form-input" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                  <option value="cash">{isAr ? '💵 نقدي' : '💵 Cash'}</option>
                  <option value="bank">{isAr ? '🏦 تحويل بنكي / كليك' : '🏦 Bank / CliQ'}</option>
                </select>
                <input type="text" className="form-input" style={{ gridColumn: '1 / -1' }} placeholder={isAr ? 'ملاحظات الدفعة (مثال: دفعة أرباح شهر...)' : 'Payout notes'} value={payNotes} onChange={(e) => setPayNotes(e.target.value)} />
                <button type="submit" className="btn btn-primary btn-sm" disabled={savingPayout} style={{ gridColumn: '1 / -1', fontWeight: 800 }}>
                  {savingPayout ? t.processing : isAr ? '✅ تسليم دفعة للشريك' : '✅ Record Payout'}
                </button>
              </form>

              <div className="table-responsive">
                <table className="custom-table">
                  <thead>
                    <tr>
                      <th>{t.date}</th>
                      <th>{isAr ? 'الشريك' : 'Partner'}</th>
                      <th style={{ textAlign: 'center' }}>{isAr ? 'المبلغ' : 'Amount'}</th>
                      <th>{isAr ? 'ملاحظات' : 'Notes'}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.payouts.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: '1rem', color: '#64748b' }}>{t.noData}</td>
                      </tr>
                    ) : (
                      report.payouts.map((po) => (
                        <tr key={po.id}>
                          <td style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>{po.payout_date}</td>
                          <td style={{ fontWeight: 700 }}>{po.partner_name}</td>
                          <td style={{ textAlign: 'center', fontWeight: 800, color: '#2563eb' }}>{fmt(po.amount)}</td>
                          <td style={{ fontSize: '0.78rem' }}>{po.notes || '-'}</td>
                          <td>
                            <button type="button" onClick={() => handleDeletePayout(po.id)} style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 900 }}>✕</button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Quick Operating Expenses */}
            <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
              <div style={{ fontWeight: 900, fontSize: '0.94rem', color: '#0f172a', marginBottom: '0.6rem' }}>
                🧾 {isAr ? 'مصاريف تشغيلية سريعة إضافية (تخصم من صافي الربح)' : 'Quick Period Operating Expenses'}
              </div>
              <form onSubmit={handleAddQuickExpense} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem', marginBottom: '0.75rem', padding: '0.6rem', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <input type="date" className="form-input" value={expDate} onChange={(e) => setExpDate(e.target.value)} />
                <input type="number" step="any" min="0.01" required className="form-input" placeholder={isAr ? 'المبلغ' : 'Amount'} value={expAmount} onChange={(e) => setExpAmount(e.target.value)} />
                <input type="text" className="form-input" placeholder={isAr ? 'التصنيف (إيجار، كهرباء...)' : 'Category'} value={expCat} onChange={(e) => setExpCat(e.target.value)} />
                <input type="text" required className="form-input" placeholder={isAr ? 'بيان المصروف *' : 'Expense description *'} value={expDesc} onChange={(e) => setExpDesc(e.target.value)} />
                <button type="submit" className="btn btn-secondary btn-sm" disabled={savingExp} style={{ gridColumn: '1 / -1', fontWeight: 800 }}>
                  {savingExp ? t.processing : isAr ? '+ إضافة مصروف سريع للفترة' : '+ Add Quick Expense'}
                </button>
              </form>

              <div className="table-responsive">
                <table className="custom-table">
                  <thead>
                    <tr>
                      <th>{t.date}</th>
                      <th>{isAr ? 'البيان' : 'Description'}</th>
                      <th style={{ textAlign: 'center' }}>{isAr ? 'المبلغ' : 'Amount'}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.quick_expenses.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', padding: '1rem', color: '#64748b' }}>
                          {isAr ? 'لا توجد مصاريف سريعة إضافية (يتم احتساب مصاريف دفتر اليومية تلقائياً)' : 'No quick expenses (ERP Daily expenses are auto-included)'}
                        </td>
                      </tr>
                    ) : (
                      report.quick_expenses.map((qe) => (
                        <tr key={qe.id}>
                          <td style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>{qe.expense_date}</td>
                          <td>
                            <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>{qe.description}</div>
                            <div style={{ fontSize: '0.72rem', color: '#64748b' }}>{qe.category}</div>
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 800, color: '#dc2626' }}>{fmt(qe.amount)}</td>
                          <td>
                            <button type="button" onClick={() => handleDeleteQuickExpense(qe.id)} style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 900 }}>✕</button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
