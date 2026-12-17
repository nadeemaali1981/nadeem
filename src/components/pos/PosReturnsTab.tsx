'use client';
import React, { useState, useMemo, useEffect, useCallback } from 'react';
import type {
  PosCardChannel,
  PosFrequentReturnAlert,
  PosLang,
  PosProduct,
  PosReturnRecord,
  PosSale,
  PosSettings
} from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';

interface PosReturnsTabProps {
  lang: PosLang;
  products: PosProduct[];
  recentSales: PosSale[];
  frequentReturnAlerts: PosFrequentReturnAlert[];
  settings: PosSettings;
  currencySymbol: string;
  onReturnProcessed: () => void;
  onOpenReceipt: (sale: PosSale) => void;
}

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export default function PosReturnsTab({
  lang,
  products,
  recentSales,
  frequentReturnAlerts,
  settings,
  currencySymbol,
  onReturnProcessed,
  onOpenReceipt
}: PosReturnsTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';

  const [invoiceQuery, setInvoiceQuery] = useState('');
  const [foundSale, setFoundSale] = useState<PosSale | null>(null);
  const [searching, setSearching] = useState(false);

  const [mode, setMode] = useState<'return' | 'exchange'>('exchange');
  const [selectedReturnQtys, setSelectedReturnQtys] = useState<Record<number, number>>({});
  const [exchangeCart, setExchangeCart] = useState<
    Array<{ variant_id: number; label: string; unit_price: number; quantity: number; stock_qty: number }>
  >([]);
  const [exchangeSearch, setExchangeSearch] = useState('');
  const [refundMethod, setRefundMethod] = useState<'cash' | 'card'>('cash');
  const [cardChannel, setCardChannel] = useState<PosCardChannel>(settings.default_card_channel || 'sales_visa');
  const [reason, setReason] = useState('');
  const [syncToDaily, setSyncToDaily] = useState(settings.auto_sync_daily_journal !== false);

  const [returnsHistory, setReturnsHistory] = useState<PosReturnRecord[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadReturns = useCallback(async () => {
    try {
      const res = await fetch('/api/pos/returns?limit=40');
      const data = await res.json();
      if (res.ok && Array.isArray(data.returns)) {
        setReturnsHistory(data.returns);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadReturns();
  }, [loadReturns]);

  const lookupInvoice = async (numOverride?: string) => {
    const q = (numOverride ?? invoiceQuery).trim();
    if (!q) return;
    setSearching(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/pos/sales/by-number/${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        setFoundSale(null);
        throw new Error(data?.error || 'الفاتورة غير موجودة');
      }
      setFoundSale(data.sale);
      setInvoiceQuery(data.sale.invoice_number);
      setSelectedReturnQtys({});
      setExchangeCart([]);
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSearching(false);
    }
  };

  // Flatten available variants for exchange picker
  const flatVariants = useMemo(() => {
    const q = exchangeSearch.trim().toLowerCase();
    const list: Array<{ variant_id: number; label: string; sku: string; price: number; stock: number }> = [];
    for (const p of products) {
      for (const v of p.variants) {
        if (v.stock_qty <= 0) continue;
        const netPrice = v.discount_percent > 0 ? round2(v.sale_price * (1 - v.discount_percent / 100)) : v.sale_price;
        const label = `${isAr ? p.name : p.name_en || p.name} (${v.color} / ${v.size})`;
        if (!q || label.toLowerCase().includes(q) || v.sku.toLowerCase().includes(q) || v.barcode.toLowerCase().includes(q)) {
          list.push({ variant_id: v.id, label, sku: v.sku, price: netPrice, stock: v.stock_qty });
        }
      }
    }
    return list.slice(0, 25);
  }, [products, exchangeSearch, isAr]);

  const calc = useMemo(() => {
    if (!foundSale) return { returnedAmount: 0, exchangeAmount: 0, priceDiff: 0 };
    const afterItemDiscTotal = Math.max(0.01, round2(foundSale.subtotal - foundSale.item_discount_total));
    const invDiscRatio = foundSale.invoice_discount_amount / afterItemDiscTotal;
    const taxMult = 1 + (foundSale.tax_rate || 0) / 100;

    let returnedAmount = 0;
    for (const item of foundSale.items) {
      const q = selectedReturnQtys[item.id] || 0;
      if (q > 0) {
        const unitNet = item.line_total / Math.max(1, item.quantity);
        const unitRefund = round2(unitNet * (1 - invDiscRatio) * taxMult);
        returnedAmount = round2(returnedAmount + unitRefund * q);
      }
    }

    let exchangeAmount = 0;
    if (mode === 'exchange') {
      for (const ex of exchangeCart) {
        exchangeAmount = round2(exchangeAmount + round2(ex.unit_price * ex.quantity * taxMult));
      }
    }

    return {
      returnedAmount,
      exchangeAmount,
      priceDiff: round2(exchangeAmount - returnedAmount)
    };
  }, [foundSale, selectedReturnQtys, exchangeCart, mode]);

  const handleSubmit = async () => {
    if (!foundSale) return;
    const returnedItems = Object.entries(selectedReturnQtys)
      .filter(([, q]) => q > 0)
      .map(([saleItemId, qty]) => {
        const item = foundSale.items.find((i) => i.id === Number(saleItemId));
        return {
          sale_item_id: Number(saleItemId),
          variant_id: item?.variant_id,
          quantity: qty
        };
      });

    if (returnedItems.length === 0) {
      setMsg({ type: 'err', text: isAr ? 'يرجى تحديد قطعة واحدة على الأقل للإرجاع' : 'Select at least one item to return' });
      return;
    }
    if (mode === 'exchange' && exchangeCart.length === 0) {
      setMsg({ type: 'err', text: isAr ? 'يرجى اختيار القطعة البديلة للتبديل أو التحويل لوضع مرتجع فقط' : 'Pick a replacement item or switch to Return Only' });
      return;
    }

    setSubmitting(true);
    setMsg(null);
    try {
      const res = await fetch('/api/pos/returns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          original_sale_id: foundSale.id,
          return_type: mode,
          returned_items: returnedItems,
          exchange_items:
            mode === 'exchange'
              ? exchangeCart.map((e) => ({ variant_id: e.variant_id, quantity: e.quantity, unit_price: e.unit_price }))
              : [],
          refund_method: refundMethod,
          card_channel: cardChannel,
          reason,
          synced_to_daily: syncToDaily
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل العملية');

      setMsg({
        type: 'ok',
        text: isAr
          ? `✅ تم تسجيل العملية ${data.record.return_number} وتحديث المخزون فوراً`
          : `✅ Return/Exchange ${data.record.return_number} completed`
      });
      await lookupInvoice(foundSale.invoice_number);
      await loadReturns();
      onReturnProcessed();
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      {/* Invoice Lookup Bar */}
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
        <div style={{ fontWeight: 900, fontSize: '1rem', color: '#0f172a', marginBottom: '0.65rem' }}>
          🔄 {t.returnsTitle}
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="text"
            className="form-input"
            value={invoiceQuery}
            onChange={(e) => setInvoiceQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && lookupInvoice()}
            placeholder={t.searchInvoicePlaceholder}
            style={{ flex: 1, minWidth: '240px', height: '38px', fontWeight: 700 }}
          />
          <button type="button" className="btn btn-primary" disabled={searching} onClick={() => lookupInvoice()}>
            🔍 {searching ? t.processing : t.searchBtn}
          </button>
        </div>

        {/* Quick pick from recent invoices */}
        {recentSales.length > 0 && (
          <div style={{ marginTop: '0.65rem', display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#64748b' }}>{t.recentInvoices}:</span>
            {recentSales.slice(0, 6).map((s) => (
              <button
                key={s.id}
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.75rem', padding: '3px 9px' }}
                onClick={() => lookupInvoice(s.invoice_number)}
              >
                {s.invoice_number} ({fmt(s.total_amount)})
              </button>
            ))}
          </div>
        )}

        {msg && (
          <div
            style={{
              marginTop: '0.65rem',
              padding: '0.55rem 0.8rem',
              borderRadius: '8px',
              fontWeight: 700,
              fontSize: '0.84rem',
              background: msg.type === 'ok' ? '#ecfdf5' : '#fef2f2',
              color: msg.type === 'ok' ? '#047857' : '#b91c1c',
              border: `1px solid ${msg.type === 'ok' ? '#a7f3d0' : '#fecaca'}`
            }}
          >
            {msg.text}
          </div>
        )}

        {/* Frequent Return/Exchange Anomaly Alert Banner */}
        {frequentReturnAlerts.length > 0 && (
          <div
            style={{
              marginTop: '0.65rem',
              padding: '0.6rem 0.85rem',
              background: '#fef2f2',
              border: '1.5px solid #f87171',
              borderRadius: '10px'
            }}
          >
            <div style={{ fontWeight: 900, fontSize: '0.84rem', color: '#991b1b', marginBottom: '0.25rem' }}>
              🚨 {isAr ? 'تنبيه استرجاع / تبديل متكرر لنفس الموديل (تحقق من القالب أو المقاس):' : 'Frequent Return/Exchange Alert (Check Fit/Sizing):'}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
              {frequentReturnAlerts.slice(0, 5).map((al) => (
                <span
                  key={al.product_id}
                  style={{
                    background: '#fff',
                    border: '1px solid #fecaca',
                    borderRadius: '8px',
                    padding: '3px 8px',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    color: '#7f1d1d'
                  }}
                >
                  {al.product_name} ({al.total_returned_qty} {isAr ? 'مرتجع' : 'ret'} • {al.return_rate_percent}%)
                  {al.top_sizes_returned.length > 0 ? ` [${al.top_sizes_returned.join(', ')}]` : ''}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Active Invoice Return / Exchange Workspace */}
      {foundSale && (
        <div className="card" style={{ padding: '0.9rem', marginBottom: 0, border: '1.5px solid #93c5fd' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <div>
              <span style={{ fontWeight: 900, fontSize: '1rem', color: '#1e3a8a' }}>
                🧾 {foundSale.invoice_number}
              </span>
              <span style={{ fontSize: '0.82rem', color: '#64748b', marginInlineStart: '0.75rem' }}>
                {foundSale.sale_date} • {foundSale.customer_name || t.walkInCustomer} • {fmt(foundSale.total_amount)} {currencySymbol}
              </span>
            </div>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onOpenReceipt(foundSale)}
              >
                🖨️ {t.printNow}
              </button>
              <button
                type="button"
                onClick={() => setMode('exchange')}
                style={{
                  padding: '5px 12px',
                  borderRadius: '8px',
                  border: '1.5px solid',
                  borderColor: mode === 'exchange' ? '#2563eb' : '#cbd5e1',
                  background: mode === 'exchange' ? '#eff6ff' : '#fff',
                  color: mode === 'exchange' ? '#1d4ed8' : '#334155',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  cursor: 'pointer'
                }}
              >
                🔁 {t.exchangeMode}
              </button>
              <button
                type="button"
                onClick={() => setMode('return')}
                style={{
                  padding: '5px 12px',
                  borderRadius: '8px',
                  border: '1.5px solid',
                  borderColor: mode === 'return' ? '#dc2626' : '#cbd5e1',
                  background: mode === 'return' ? '#fef2f2' : '#fff',
                  color: mode === 'return' ? '#b91c1c' : '#334155',
                  fontWeight: 800,
                  fontSize: '0.8rem',
                  cursor: 'pointer'
                }}
              >
                ↩️ {t.returnMode}
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: mode === 'exchange' ? '1fr 1fr' : '1fr', gap: '0.85rem' }}>
            {/* Step 1: Select items to return */}
            <div>
              <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#b91c1c', marginBottom: '0.45rem' }}>
                {t.selectItemsToReturn}
              </div>
              <div className="table-responsive">
                <table className="custom-table">
                  <thead>
                    <tr>
                      <th>{t.item}</th>
                      <th style={{ textAlign: 'center' }}>{isAr ? 'مباع / مرتجع' : 'Sold / Ret'}</th>
                      <th style={{ textAlign: 'center' }}>{isAr ? 'كمية الإرجاع' : 'Return Qty'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {foundSale.items.map((it) => {
                      const avail = Math.max(0, it.quantity - it.returned_qty);
                      return (
                        <tr key={it.id}>
                          <td>
                            <div style={{ fontWeight: 700 }}>{it.product_name}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                              {it.color} / {it.size} • {fmt(it.line_total / Math.max(1, it.quantity))} {currencySymbol}
                            </div>
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 700 }}>
                            {it.quantity} / <span style={{ color: '#dc2626' }}>{it.returned_qty}</span>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <input
                              type="number"
                              min={0}
                              max={avail}
                              disabled={avail === 0}
                              value={selectedReturnQtys[it.id] || 0}
                              onChange={(e) => {
                                const v = Math.max(0, Math.min(avail, parseInt(e.target.value, 10) || 0));
                                setSelectedReturnQtys((prev) => ({ ...prev, [it.id]: v }));
                              }}
                              className="table-input"
                              style={{ width: '70px', textAlign: 'center', fontWeight: 800 }}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Step 2: Replacement items if Exchange */}
            {mode === 'exchange' && (
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#047857', marginBottom: '0.45rem' }}>
                  {t.selectReplacementItems}
                </div>
                <input
                  type="text"
                  className="form-input"
                  value={exchangeSearch}
                  onChange={(e) => setExchangeSearch(e.target.value)}
                  placeholder={t.searchPlaceholder}
                  style={{ width: '100%', height: '34px', marginBottom: '0.45rem' }}
                />
                <div style={{ maxHeight: '160px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0.35rem', display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.5rem' }}>
                  {flatVariants.map((fv) => (
                    <button
                      key={fv.variant_id}
                      type="button"
                      onClick={() =>
                        setExchangeCart((prev) => {
                          const ex = prev.find((x) => x.variant_id === fv.variant_id);
                          if (ex) {
                            return prev.map((x) =>
                              x.variant_id === fv.variant_id && x.quantity < fv.stock
                                ? { ...x, quantity: x.quantity + 1 }
                                : x
                            );
                          }
                          return [...prev, { variant_id: fv.variant_id, label: fv.label, unit_price: fv.price, quantity: 1, stock_qty: fv.stock }];
                        })
                      }
                      style={{
                        padding: '4px 8px',
                        borderRadius: '7px',
                        border: '1px solid #cbd5e1',
                        background: '#f8fafc',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      + {fv.label} — <span style={{ color: '#059669' }}>{fmt(fv.price)}</span> ({fv.stock})
                    </button>
                  ))}
                </div>

                {exchangeCart.length > 0 && (
                  <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '8px', padding: '0.5rem', display: 'grid', gap: '4px' }}>
                    {exchangeCart.map((ex) => (
                      <div key={ex.variant_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', fontWeight: 700 }}>
                        <span>{ex.label} × {ex.quantity}</span>
                        <span>
                          {fmt(ex.unit_price * ex.quantity)} {currencySymbol}{' '}
                          <button
                            type="button"
                            onClick={() => setExchangeCart((prev) => prev.filter((x) => x.variant_id !== ex.variant_id))}
                            style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 900 }}
                          >
                            ✕
                          </button>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Price Difference Summary & Submit */}
          <div
            style={{
              marginTop: '0.85rem',
              padding: '0.75rem 1rem',
              background: '#f8fafc',
              borderRadius: '10px',
              border: '1px solid #cbd5e1',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: '0.65rem',
              alignItems: 'center'
            }}
          >
            <div>
              <div style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: 700 }}>{t.returnedValue}</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 900, color: '#dc2626' }}>{fmt(calc.returnedAmount)} {currencySymbol}</div>
            </div>
            {mode === 'exchange' && (
              <div>
                <div style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: 700 }}>{t.exchangeValue}</div>
                <div style={{ fontSize: '1.05rem', fontWeight: 900, color: '#059669' }}>{fmt(calc.exchangeAmount)} {currencySymbol}</div>
              </div>
            )}
            <div>
              <div style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: 700 }}>
                {calc.priceDiff > 0 ? t.customerPaysExtra : calc.priceDiff < 0 ? t.storeRefunds : t.evenExchange}
              </div>
              <div style={{ fontSize: '1.15rem', fontWeight: 900, color: calc.priceDiff > 0 ? '#1d4ed8' : calc.priceDiff < 0 ? '#b91c1c' : '#0f766e' }}>
                {fmt(Math.abs(calc.priceDiff))} {currencySymbol}
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              <select
                className="form-input"
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value as 'cash' | 'card')}
                style={{ height: '34px', fontSize: '0.8rem', fontWeight: 700 }}
              >
                <option value="cash">{t.payCash}</option>
                <option value="card">{t.payCard}</option>
              </select>
              {refundMethod === 'card' && (
                <select
                  className="form-input"
                  value={cardChannel}
                  onChange={(e) => setCardChannel(e.target.value as PosCardChannel)}
                  style={{ height: '34px', fontSize: '0.8rem' }}
                >
                  <option value="sales_visa">فيزا / NETWORK</option>
                  <option value="sales_ittihad">فيزا / الاتحاد</option>
                  <option value="sales_ittihad_qr">الاتحاد / QR</option>
                  <option value="sales_cliq">كليك</option>
                </select>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.65rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              className="form-input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t.returnReason}
              style={{ flex: 1, minWidth: '220px', height: '36px' }}
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 700, color: '#0f766e' }}>
              <input type="checkbox" checked={syncToDaily} onChange={(e) => setSyncToDaily(e.target.checked)} />
              <span>{t.syncDailyToggle}</span>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting}
              onClick={handleSubmit}
              style={{ fontWeight: 800, height: '38px' }}
            >
              ✅ {submitting ? t.processing : t.confirmReturn}
            </button>
          </div>
        </div>
      )}

      {/* Returns & Exchanges History Table */}
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
        <div style={{ fontWeight: 800, fontSize: '0.92rem', color: '#0f172a', marginBottom: '0.55rem' }}>
          📋 {isAr ? 'سجل عمليات التبديل والمرتجعات السابقة' : 'Returns & Exchanges History'}
        </div>
        <div className="table-responsive">
          <table className="custom-table">
            <thead>
              <tr>
                <th>#</th>
                <th>{t.date}</th>
                <th>{t.invoiceNo}</th>
                <th>{isAr ? 'النوع' : 'Type'}</th>
                <th>{t.returnedValue}</th>
                <th>{t.exchangeValue}</th>
                <th>{t.priceDifference}</th>
                <th>{t.returnReason}</th>
              </tr>
            </thead>
            <tbody>
              {returnsHistory.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>
                    {t.noData}
                  </td>
                </tr>
              ) : (
                returnsHistory.map((r) => (
                  <tr key={r.id}>
                    <td style={{ fontWeight: 800 }}>{r.return_number}</td>
                    <td>{r.return_date}</td>
                    <td style={{ fontWeight: 700, color: '#2563eb' }}>{r.original_invoice_number}</td>
                    <td>
                      <span
                        className="badge"
                        style={{
                          background: r.return_type === 'exchange' ? '#dbeafe' : '#fee2e2',
                          color: r.return_type === 'exchange' ? '#1d4ed8' : '#b91c1c',
                          fontWeight: 700
                        }}
                      >
                        {r.return_type === 'exchange' ? (isAr ? 'تبديل' : 'Exchange') : isAr ? 'مرتجع' : 'Return'}
                      </span>
                    </td>
                    <td style={{ color: '#dc2626', fontWeight: 700 }}>{fmt(r.returned_amount)}</td>
                    <td style={{ color: '#059669', fontWeight: 700 }}>{fmt(r.exchange_amount)}</td>
                    <td style={{ fontWeight: 800, color: r.price_difference >= 0 ? '#1d4ed8' : '#b91c1c' }}>
                      {r.price_difference > 0 ? `+${fmt(r.price_difference)}` : fmt(r.price_difference)} {currencySymbol}
                    </td>
                    <td>{r.reason || '-'}</td>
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
