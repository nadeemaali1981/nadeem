'use client';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { PosLang, PosProduct, PosStocktakeItem, PosStocktakeSession } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';

interface PosStocktakeTabProps {
  lang: PosLang;
  products: PosProduct[];
  categories: string[];
  currencySymbol: string;
  onStockCommitted: () => Promise<void>;
}

const AUDIT_REASONS = [
  'جرد دوري للمخزون',
  'تلف بضاعة',
  'فقد / عجز غير مبرر',
  'خطأ إدخال سابق',
  'خطأ تبديل أو باركود'
];

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosStocktakeTab({
  lang,
  products,
  categories,
  currencySymbol,
  onStockCommitted
}: PosStocktakeTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';
  const barcodeInputRef = useRef<HTMLInputElement | null>(null);

  const [sessions, setSessions] = useState<PosStocktakeSession[]>([]);
  const [activeSession, setActiveSession] = useState<PosStocktakeSession | null>(null);
  const [draftItems, setDraftItems] = useState<PosStocktakeItem[]>([]);

  // New session form
  const [scopeCategory, setScopeCategory] = useState('all');
  const [scopeColor, setScopeColor] = useState('all');
  const [startFromZero, setStartFromZero] = useState(true);
  const [sessionReason, setSessionReason] = useState('جرد دوري للمخزون');
  const [creating, setCreating] = useState(false);

  // Barcode scan & filter inside active session
  const [scanCode, setScanCode] = useState('');
  const [lastScannedVariantId, setLastScannedVariantId] = useState<number | null>(null);
  const [onlyVariance, setOnlyVariance] = useState(false);

  const [saving, setSaving] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const allColors = useMemo(() => {
    const s = new Set<string>();
    products.forEach((p) => p.variants.forEach((v) => v.color && s.add(v.color)));
    return Array.from(s).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [products]);

  const loadSessions = useCallback(async () => {
    try {
      const res = await fetch('/api/pos/stocktakes', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && Array.isArray(data.sessions)) {
        setSessions(data.sessions);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const openSession = async (id: number) => {
    const res = await fetch(`/api/pos/stocktakes/${id}`, { cache: 'no-store' });
    const data = await res.json();
    if (res.ok && data.session) {
      setActiveSession(data.session);
      setDraftItems(data.session.items || []);
      setSessionReason(data.session.reason || 'جرد دوري للمخزون');
      setTimeout(() => barcodeInputRef.current?.focus(), 100);
    }
  };

  const handleStartSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setMsg(null);
    try {
      const res = await fetch('/api/pos/stocktakes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope_category: scopeCategory,
          scope_color: scopeColor,
          start_from_zero: startFromZero,
          reason: sessionReason
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'تعذر بدء جلسة الجرد');
      setActiveSession(data.session);
      setDraftItems(data.session.items || []);
      await loadSessions();
      setMsg({
        type: 'ok',
        text: isAr
          ? `✅ تم بدء جلسة الجرد ${data.session.session_code} (${data.session.total_variants} متغير) — شاشة الكاشير تعمل بشكل طبيعي دون توقف`
          : `✅ Audit session ${data.session.session_code} started`
      });
      setTimeout(() => barcodeInputRef.current?.focus(), 120);
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setCreating(false);
    }
  };

  // Scan barcode to increment counted_qty by +1 immediately
  const handleBarcodeScan = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = scanCode.trim().toLowerCase();
    if (!q || !activeSession || activeSession.status === 'committed') return;

    const matchIdx = draftItems.findIndex(
      (it) => it.barcode.toLowerCase() === q || it.sku.toLowerCase() === q
    );
    if (matchIdx === -1) {
      setMsg({
        type: 'err',
        text: isAr ? `⚠️ الباركود "${scanCode.trim()}" غير موجود ضمن نطاق جلسة الجرد الحالية` : `Barcode "${scanCode.trim()}" not in this audit scope`
      });
      setScanCode('');
      return;
    }

    const matched = draftItems[matchIdx];
    const nextCount = matched.counted_qty + 1;
    setDraftItems((prev) =>
      prev.map((it, idx) =>
        idx === matchIdx
          ? { ...it, counted_qty: nextCount, variance_qty: nextCount - it.system_qty }
          : it
      )
    );
    setLastScannedVariantId(matched.variant_id);
    setMsg({
      type: 'ok',
      text: isAr
        ? `✅ +1 جرد: ${matched.product_name} (${matched.color}/${matched.size}) → المجرود الآن: ${nextCount}`
        : `✅ +1 counted: ${matched.product_name} → ${nextCount}`
    });
    setScanCode('');
  };

  const handleSaveDraft = async () => {
    if (!activeSession || activeSession.status === 'committed') return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/pos/stocktakes/${activeSession.id}/items`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: sessionReason,
          items: draftItems.map((it) => ({
            variant_id: it.variant_id,
            counted_qty: it.counted_qty,
            reason: it.reason
          }))
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل حفظ المسودة');
      setActiveSession(data.session);
      setDraftItems(data.session.items || []);
      await loadSessions();
      setMsg({ type: 'ok', text: isAr ? '💾 تم حفظ مسودة الجرد بنجاح' : '💾 Audit draft saved' });
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSaving(false);
    }
  };

  const handleCommitSession = async () => {
    if (!activeSession || activeSession.status === 'committed') return;
    const ok = window.confirm(
      isAr
        ? `هل أنت متأكد من اعتماد جلسة الجرد ${activeSession.session_code}؟ سيتم تحديث أرصدة المخزون الفعلي وتسجيل كافة الفروقات في سجل حركات المخزون.`
        : `Commit audit ${activeSession.session_code}? Stock quantities will be reconciled and logged.`
    );
    if (!ok) return;

    setCommitting(true);
    setMsg(null);
    try {
      // Save latest counts first
      await fetch(`/api/pos/stocktakes/${activeSession.id}/items`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: sessionReason,
          items: draftItems.map((it) => ({
            variant_id: it.variant_id,
            counted_qty: it.counted_qty,
            reason: it.reason
          }))
        })
      });

      const res = await fetch(`/api/pos/stocktakes/${activeSession.id}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: sessionReason })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل اعتماد الجرد');
      setActiveSession(data.session);
      setDraftItems(data.session.items || []);
      await Promise.all([loadSessions(), onStockCommitted()]);
      setMsg({
        type: 'ok',
        text: isAr
          ? `✅ تم اعتماد الجرد ${data.session.session_code} وتحديث المخزون وتسجيل حركات التسوية بنجاح!`
          : `✅ Stocktake ${data.session.session_code} committed & stock updated!`
      });
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setCommitting(false);
    }
  };

  const liveStats = useMemo(() => {
    let matched = 0;
    let shortage = 0;
    let overage = 0;
    let totalVarQty = 0;
    let totalVarCost = 0;
    for (const it of draftItems) {
      const diff = it.counted_qty - it.system_qty;
      if (diff === 0) matched++;
      else if (diff < 0) shortage++;
      else overage++;
      totalVarQty += diff;
      totalVarCost += diff * (it.unit_cost || 0);
    }
    return { matched, shortage, overage, totalVarQty, totalVarCost };
  }, [draftItems]);

  const visibleItems = useMemo(() => {
    if (!onlyVariance) return draftItems;
    return draftItems.filter((it) => it.counted_qty !== it.system_qty);
  }, [draftItems, onlyVariance]);

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      {/* Start New Stocktake Session Card */}
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
        <div style={{ fontWeight: 900, fontSize: '1rem', color: '#0f172a', marginBottom: '0.6rem' }}>
          📋 {isAr ? 'جرد المخزون الفعلي وتسوية الفروقات (Stocktake / Audit)' : 'Physical Inventory Stocktake & Audit'}
        </div>
        <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '0.7rem' }}>
          {isAr
            ? 'ابدأ جرداً جزئياً (لقسم أو لون محدد) أو شاملاً دون إيقاف شاشة الكاشير — وامسح الباركود لزيادة العد (+1) أو أدخل الكمية يدوياً.'
            : 'Run partial (by category/color) or full stocktake without stopping POS checkout. Scan barcodes (+1) or enter counts manually.'}
        </div>

        <form onSubmit={handleStartSession} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.55rem', alignItems: 'end' }}>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 700 }}>{isAr ? 'نطاق القسم' : 'Category Scope'}</label>
            <select className="form-input" value={scopeCategory} onChange={(e) => setScopeCategory(e.target.value)} style={{ width: '100%' }}>
              <option value="all">{isAr ? 'كل الأقسام (جرد شامل)' : 'All Categories (Full)'}</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 700 }}>{isAr ? 'نطاق اللون' : 'Color Scope'}</label>
            <select className="form-input" value={scopeColor} onChange={(e) => setScopeColor(e.target.value)} style={{ width: '100%' }}>
              <option value="all">{isAr ? 'كل الألوان' : 'All Colors'}</option>
              {allColors.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.76rem', fontWeight: 700 }}>{isAr ? 'سبب التسوية الافتراضي' : 'Default Reason'}</label>
            <select className="form-input" value={sessionReason} onChange={(e) => setSessionReason(e.target.value)} style={{ width: '100%' }}>
              {AUDIT_REASONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', fontWeight: 700, color: '#1e3a8a', height: '36px' }}>
            <input type="checkbox" checked={startFromZero} onChange={(e) => setStartFromZero(e.target.checked)} />
            <span>{isAr ? 'بدء العد من 0 (للماسح الضوئي)' : 'Start counts at 0 (Barcode Scan)'}</span>
          </label>
          <button type="submit" className="btn btn-primary btn-sm" disabled={creating} style={{ height: '38px', fontWeight: 800 }}>
            ➕ {creating ? t.processing : isAr ? 'بدء جلسة جرد جديدة' : 'Start New Stocktake'}
          </button>
        </form>

        {msg && (
          <div
            style={{
              marginTop: '0.65rem',
              padding: '0.55rem 0.8rem',
              borderRadius: '8px',
              fontWeight: 700,
              fontSize: '0.83rem',
              background: msg.type === 'ok' ? '#ecfdf5' : '#fef2f2',
              color: msg.type === 'ok' ? '#047857' : '#b91c1c'
            }}
          >
            {msg.text}
          </div>
        )}
      </div>

      {/* Active Audit Counting Workspace */}
      {activeSession && (
        <div className="card" style={{ padding: '0.9rem', marginBottom: 0, border: '1.5px solid #93c5fd' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '0.7rem' }}>
            <div>
              <span style={{ fontWeight: 900, fontSize: '1.02rem', color: '#1e3a8a' }}>
                🔍 {activeSession.session_code}
              </span>
              <span
                style={{
                  marginInlineStart: '0.5rem',
                  padding: '2px 9px',
                  borderRadius: '12px',
                  fontSize: '0.74rem',
                  fontWeight: 800,
                  background: activeSession.status === 'committed' ? '#dcfce7' : '#fef3c7',
                  color: activeSession.status === 'committed' ? '#15803d' : '#b45309'
                }}
              >
                {activeSession.status === 'committed' ? (isAr ? 'معتمد ومُسوّى' : 'Committed') : isAr ? 'مسودة قيد العد' : 'Draft / Counting'}
              </span>
            </div>

            {activeSession.status === 'draft' && (
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-secondary btn-sm" disabled={saving} onClick={handleSaveDraft}>
                  💾 {saving ? t.processing : isAr ? 'حفظ المسودة' : 'Save Draft'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={committing}
                  onClick={handleCommitSession}
                  style={{ background: '#059669', borderColor: '#047857', fontWeight: 900 }}
                >
                  ✅ {committing ? t.processing : isAr ? 'اعتماد الجرد وتسوية المخزون' : 'Commit & Reconcile Stock'}
                </button>
              </div>
            )}
          </div>

          {/* Live Variance KPIs */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <div style={{ padding: '0.55rem', background: '#ecfdf5', borderRadius: '8px', textAlign: 'center' }}>
              <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#065f46' }}>{isAr ? 'مطابق' : 'Matched'}</div>
              <div style={{ fontSize: '1.2rem', fontWeight: 900, color: '#047857' }}>{liveStats.matched}</div>
            </div>
            <div style={{ padding: '0.55rem', background: '#fef2f2', borderRadius: '8px', textAlign: 'center' }}>
              <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#991b1b' }}>{isAr ? 'أصناف بعجز' : 'Shortages'}</div>
              <div style={{ fontSize: '1.2rem', fontWeight: 900, color: '#dc2626' }}>{liveStats.shortage}</div>
            </div>
            <div style={{ padding: '0.55rem', background: '#eff6ff', borderRadius: '8px', textAlign: 'center' }}>
              <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#1e40af' }}>{isAr ? 'أصناف بزيادة' : 'Overages'}</div>
              <div style={{ fontSize: '1.2rem', fontWeight: 900, color: '#2563eb' }}>{liveStats.overage}</div>
            </div>
            <div style={{ padding: '0.55rem', background: '#f8fafc', borderRadius: '8px', textAlign: 'center', border: '1px solid #cbd5e1' }}>
              <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#334155' }}>{isAr ? 'صافي فارق التكلفة' : 'Net Cost Variance'}</div>
              <div style={{ fontSize: '1.1rem', fontWeight: 900, color: liveStats.totalVarCost < 0 ? '#dc2626' : '#059669' }}>
                {liveStats.totalVarCost > 0 ? '+' : ''}{fmt(liveStats.totalVarCost)} {currencySymbol}
              </div>
            </div>
          </div>

          {/* Barcode Scan Box (+1 Auto-Increment) */}
          {activeSession.status === 'draft' && (
            <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.7rem' }}>
              <input
                ref={barcodeInputRef}
                type="text"
                className="form-input"
                value={scanCode}
                onChange={(e) => setScanCode(e.target.value)}
                onKeyDown={handleBarcodeScan}
                placeholder={isAr ? '🔫 امسح الباركود أو اكتب SKU واضغط Enter لزيادة العد (+1) تلقائياً...' : '🔫 Scan barcode / SKU + Enter to increment count (+1)...'}
                style={{ flex: 1, minWidth: '260px', height: '40px', border: '2px solid #2563eb', fontWeight: 700 }}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 700 }}>
                <input type="checkbox" checked={onlyVariance} onChange={(e) => setOnlyVariance(e.target.checked)} />
                <span>{isAr ? 'إظهار الأصناف ذات الفروقات فقط' : 'Show variances only'}</span>
              </label>
            </div>
          )}

          {/* Items Count Table */}
          <div className="table-responsive" style={{ maxHeight: '55vh', overflowY: 'auto' }}>
            <table className="custom-table">
              <thead>
                <tr>
                  <th>{t.item}</th>
                  <th>{t.color} / {t.size}</th>
                  <th>{t.barcode}</th>
                  <th style={{ textAlign: 'center' }}>{isAr ? 'رصيد النظام' : 'System Qty'}</th>
                  <th style={{ textAlign: 'center', width: '130px' }}>{isAr ? 'العدد الفعلي' : 'Counted Qty'}</th>
                  <th style={{ textAlign: 'center' }}>{isAr ? 'الفارق' : 'Variance'}</th>
                  <th>{isAr ? 'سبب التسوية' : 'Reason'}</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((it) => {
                  const diff = it.counted_qty - it.system_qty;
                  const isLast = lastScannedVariantId === it.variant_id;
                  return (
                    <tr key={it.variant_id} style={{ background: isLast ? '#ecfdf5' : undefined }}>
                      <td style={{ fontWeight: 700 }}>{it.product_name}</td>
                      <td>{it.color} / <b>{it.size}</b></td>
                      <td style={{ fontFamily: 'monospace', fontSize: '0.76rem' }}>{it.barcode || it.sku}</td>
                      <td style={{ textAlign: 'center', fontWeight: 800 }}>{it.system_qty}</td>
                      <td style={{ textAlign: 'center' }}>
                        <input
                          type="number"
                          min={0}
                          disabled={activeSession.status === 'committed'}
                          className="table-input"
                          style={{ width: '80px', textAlign: 'center', fontWeight: 900 }}
                          value={it.counted_qty}
                          onChange={(e) => {
                            const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                            setDraftItems((prev) =>
                              prev.map((x) =>
                                x.variant_id === it.variant_id
                                  ? { ...x, counted_qty: val, variance_qty: val - x.system_qty }
                                  : x
                              )
                            );
                          }}
                        />
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span
                          style={{
                            padding: '2px 9px',
                            borderRadius: '12px',
                            fontWeight: 900,
                            fontSize: '0.8rem',
                            background: diff === 0 ? '#dcfce7' : diff < 0 ? '#fee2e2' : '#dbeafe',
                            color: diff === 0 ? '#15803d' : diff < 0 ? '#b91c1c' : '#1d4ed8'
                          }}
                        >
                          {diff === 0 ? (isAr ? 'مطابق' : 'OK') : diff > 0 ? `+${diff}` : diff}
                        </span>
                      </td>
                      <td>
                        <select
                          disabled={activeSession.status === 'committed' || diff === 0}
                          className="table-input"
                          value={it.reason || sessionReason}
                          onChange={(e) =>
                            setDraftItems((prev) =>
                              prev.map((x) =>
                                x.variant_id === it.variant_id ? { ...x, reason: e.target.value } : x
                              )
                            )
                          }
                        >
                          {AUDIT_REASONS.map((r) => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Previous Stocktake Sessions Log */}
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
        <div style={{ fontWeight: 900, fontSize: '0.94rem', marginBottom: '0.55rem' }}>
          🗂️ {isAr ? 'سجل جلسات الجرد السابقة' : 'Stocktake Sessions History'}
        </div>
        <div className="table-responsive">
          <table className="custom-table">
            <thead>
              <tr>
                <th>{isAr ? 'رقم الجلسة' : 'Code'}</th>
                <th>{isAr ? 'النطاق' : 'Scope'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'الحالة' : 'Status'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'الأصناف' : 'Variants'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'عجز / زيادة' : 'Short / Over'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'أثر التكلفة' : 'Cost Impact'}</th>
                <th style={{ textAlign: 'center' }}>{t.actions}</th>
              </tr>
            </thead>
            <tbody>
              {sessions.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: '1.2rem', color: '#64748b' }}>{t.noData}</td>
                </tr>
              ) : (
                sessions.map((s) => (
                  <tr key={s.id}>
                    <td style={{ fontWeight: 800, color: '#1d4ed8' }}>{s.session_code}</td>
                    <td>{s.scope_category === 'all' ? (isAr ? 'شامل' : 'All') : s.scope_category} {s.scope_color !== 'all' ? `• ${s.scope_color}` : ''}</td>
                    <td style={{ textAlign: 'center' }}>
                      <span style={{ padding: '2px 8px', borderRadius: '10px', fontSize: '0.75rem', fontWeight: 800, background: s.status === 'committed' ? '#dcfce7' : '#fef3c7', color: s.status === 'committed' ? '#15803d' : '#b45309' }}>
                        {s.status === 'committed' ? (isAr ? 'معتمد' : 'Committed') : isAr ? 'مسودة' : 'Draft'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 700 }}>{s.total_variants}</td>
                    <td style={{ textAlign: 'center', fontWeight: 700 }}>
                      <span style={{ color: '#dc2626' }}>{s.shortage_count}</span> / <span style={{ color: '#2563eb' }}>{s.overage_count}</span>
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 800, color: s.total_variance_cost < 0 ? '#dc2626' : '#059669' }}>
                      {fmt(s.total_variance_cost)} {currencySymbol}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => openSession(s.id)}>
                        {s.status === 'draft' ? (isAr ? 'استكمال الجرد' : 'Resume') : isAr ? 'عرض' : 'View'}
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
