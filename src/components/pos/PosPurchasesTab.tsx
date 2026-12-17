'use client';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import type {
  PosLang,
  PosProduct,
  PosQuickReorderLine,
  PosStockMovement,
  PosSupplierOption
} from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';

interface PosPurchasesTabProps {
  lang: PosLang;
  isManager: boolean;
  products: PosProduct[];
  suppliers: PosSupplierOption[];
  currencySymbol: string;
  prefillLines?: PosQuickReorderLine[];
  onPrefillConsumed?: () => void;
  onStockUpdated: () => Promise<void>;
}

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosPurchasesTab({
  lang,
  isManager,
  products,
  suppliers,
  currencySymbol,
  prefillLines,
  onPrefillConsumed,
  onStockUpdated
}: PosPurchasesTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';

  const [movements, setMovements] = useState<PosStockMovement[]>([]);
  const [typeFilter, setTypeFilter] = useState('all');
  const [loadingMoves, setLoadingMoves] = useState(false);

  // Purchase intake form
  const [selectedSupplier, setSelectedSupplier] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [paidAmount, setPaidAmount] = useState('');
  const [syncSupplierInv, setSyncSupplierInv] = useState(true);
  const [notes, setNotes] = useState('');
  const [purchaseLines, setPurchaseLines] = useState<Array<{ variant_id: string; quantity: string; unit_cost: string }>>([
    { variant_id: '', quantity: '10', unit_cost: '' }
  ]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const flatVariants = useMemo(() => {
    const out: Array<{ id: number; label: string; cost: number; stock: number }> = [];
    for (const p of products) {
      for (const v of p.variants) {
        out.push({
          id: v.id,
          label: `${isAr ? p.name : p.name_en || p.name} (${v.color} / ${v.size}) — ${v.sku} [${isAr ? 'مخزون' : 'Qty'}: ${v.stock_qty}]`,
          cost: v.cost_price,
          stock: v.stock_qty
        });
      }
    }
    return out;
  }, [products, isAr]);

  const loadMovements = useCallback(async () => {
    setLoadingMoves(true);
    try {
      const res = await fetch(`/api/pos/stock-movements?type=${encodeURIComponent(typeFilter)}&limit=120`);
      const data = await res.json();
      if (res.ok && Array.isArray(data.movements)) {
        setMovements(data.movements);
      }
    } finally {
      setLoadingMoves(false);
    }
  }, [typeFilter]);

  useEffect(() => {
    loadMovements();
  }, [loadMovements]);

  useEffect(() => {
    if (prefillLines && prefillLines.length > 0) {
      setPurchaseLines(
        prefillLines.map((l) => ({
          variant_id: String(l.variant_id),
          quantity: String(l.quantity),
          unit_cost: String(l.unit_cost)
        }))
      );
      setMsg({
        type: 'ok',
        text: isAr
          ? `🚚 تم تحميل ${prefillLines.length} صنف/متغير ناقص تلقائياً مع الكميات المقترحة — اختر المورد ثم اضغط استلام البضاعة`
          : `🚚 Pre-filled ${prefillLines.length} low-stock variant(s) with suggested reorder quantities`
      });
      onPrefillConsumed?.();
    }
  }, [prefillLines, isAr, onPrefillConsumed]);

  const totalPurchaseCost = useMemo(() => {
    return purchaseLines.reduce((acc, l) => {
      const q = Math.max(0, parseInt(l.quantity, 10) || 0);
      const c = Math.max(0, parseFloat(l.unit_cost) || 0);
      return acc + q * c;
    }, 0);
  }, [purchaseLines]);

  const handleReceiveStock = async (e: React.FormEvent) => {
    e.preventDefault();
    const validItems = purchaseLines
      .filter((l) => l.variant_id && parseInt(l.quantity, 10) > 0)
      .map((l) => ({
        variant_id: Number(l.variant_id),
        quantity: parseInt(l.quantity, 10),
        unit_cost: parseFloat(l.unit_cost) || 0
      }));
    if (validItems.length === 0) {
      setMsg({ type: 'err', text: isAr ? 'يرجى اختيار صنف واحد على الأقل مع الكمية' : 'Select at least one variant with quantity' });
      return;
    }

    setSaving(true);
    setMsg(null);
    try {
      const suppObj = suppliers.find((s) => s.name === selectedSupplier);
      const res = await fetch('/api/pos/purchases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplier_id: suppObj?.id || null,
          supplier_name: selectedSupplier.trim(),
          invoice_number: invoiceNumber.trim(),
          paid_amount: parseFloat(paidAmount) || 0,
          sync_supplier_invoice: syncSupplierInv && Boolean(selectedSupplier.trim()),
          notes: notes.trim(),
          items: validItems
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل استلام البضاعة');

      setPurchaseLines([{ variant_id: '', quantity: '10', unit_cost: '' }]);
      setInvoiceNumber('');
      setPaidAmount('');
      setNotes('');
      setMsg({
        type: 'ok',
        text: isAr
          ? `✅ تم توريد ${data.total_pieces} قطعة بتكلفة ${fmt(data.total_cost)} ${currencySymbol} وتحديث متوسط التكلفة${data.supplier_invoice_id ? ' وترحيلها لصفحة الموردين وتكلفة البضائع!' : ''}`
          : `✅ Received ${data.total_pieces} pcs (${fmt(data.total_cost)} ${currencySymbol}) & updated Weighted Average Cost`
      });
      await Promise.all([onStockUpdated(), loadMovements()]);
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSaving(false);
    }
  };

  const movementBadge = (type: string) => {
    const map: Record<string, { ar: string; en: string; bg: string; color: string }> = {
      purchase: { ar: 'توريد مشتريات', en: 'Purchase', bg: '#dcfce7', color: '#15803d' },
      sale: { ar: 'بيع POS', en: 'POS Sale', bg: '#dbeafe', color: '#1d4ed8' },
      return: { ar: 'مرتجع', en: 'Return', bg: '#fef3c7', color: '#b45309' },
      exchange_in: { ar: 'تبديل (دخول)', en: 'Exchange In', bg: '#e0f2fe', color: '#0369a1' },
      exchange_out: { ar: 'تبديل (خروج)', en: 'Exchange Out', bg: '#ede9fe', color: '#6d28d9' },
      adjustment: { ar: 'جرد / تعديل', en: 'Adjustment', bg: '#f1f5f9', color: '#334155' }
    };
    const m = map[type] || map.adjustment;
    return (
      <span style={{ background: m.bg, color: m.color, padding: '2px 8px', borderRadius: '10px', fontWeight: 800, fontSize: '0.74rem' }}>
        {isAr ? m.ar : m.en}
      </span>
    );
  };

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      {/* Supplier Stock Receiving Card (Manager only) */}
      {isManager ? (
        <div className="card" style={{ padding: '0.95rem', marginBottom: 0 }}>
          <div style={{ fontWeight: 900, fontSize: '1rem', color: '#0f172a', marginBottom: '0.7rem' }}>
            🚚 {t.purchasesTitle}
          </div>

          <form onSubmit={handleReceiveStock}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '0.6rem', marginBottom: '0.75rem' }}>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.supplier}</label>
                <input
                  list="posErpSuppliersList"
                  className="form-input"
                  value={selectedSupplier}
                  onChange={(e) => setSelectedSupplier(e.target.value)}
                  placeholder={isAr ? 'اختر مورد أو اكتب اسمه...' : 'Select or type supplier...'}
                  style={{ width: '100%' }}
                />
                <datalist id="posErpSuppliersList">
                  {suppliers.map((s, idx) => (
                    <option key={idx} value={s.name} />
                  ))}
                </datalist>
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.supplierInvoiceNo}</label>
                <input type="text" className="form-input" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder="INV-2026-..." style={{ width: '100%' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.paidToSupplier}</label>
                <input type="number" step="any" min="0" className="form-input" value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} placeholder="0.00" style={{ width: '100%' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{isAr ? 'ملاحظات' : 'Notes'}</label>
                <input type="text" className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} style={{ width: '100%' }} />
              </div>
            </div>

            <div className="table-responsive" style={{ marginBottom: '0.7rem' }}>
              <table className="custom-table">
                <thead>
                  <tr>
                    <th>{isAr ? 'الصنف والمتغير (لون / مقاس)' : 'Product Variant'}</th>
                    <th style={{ width: '110px', textAlign: 'center' }}>{t.qty}</th>
                    <th style={{ width: '130px', textAlign: 'center' }}>{t.costPrice}</th>
                    <th style={{ width: '120px', textAlign: 'center' }}>{t.total}</th>
                    <th style={{ width: '40px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {purchaseLines.map((line, i) => {
                    const lineTot = (parseInt(line.quantity, 10) || 0) * (parseFloat(line.unit_cost) || 0);
                    return (
                      <tr key={i}>
                        <td>
                          <select
                            className="table-input"
                            value={line.variant_id}
                            onChange={(e) => {
                              const vid = e.target.value;
                              const fv = flatVariants.find((v) => String(v.id) === vid);
                              setPurchaseLines((prev) =>
                                prev.map((x, idx) =>
                                  idx === i
                                    ? { ...x, variant_id: vid, unit_cost: x.unit_cost || (fv ? String(fv.cost) : '') }
                                    : x
                                )
                              );
                            }}
                          >
                            <option value="">-- {isAr ? 'اختر القطعة (لون / مقاس)' : 'Select variant'} --</option>
                            {flatVariants.map((fv) => (
                              <option key={fv.id} value={String(fv.id)}>
                                {fv.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            type="number"
                            min="1"
                            className="table-input"
                            style={{ textAlign: 'center', fontWeight: 700 }}
                            value={line.quantity}
                            onChange={(e) =>
                              setPurchaseLines((prev) =>
                                prev.map((x, idx) => (idx === i ? { ...x, quantity: e.target.value } : x))
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            className="table-input"
                            style={{ textAlign: 'center', fontWeight: 700 }}
                            value={line.unit_cost}
                            onChange={(e) =>
                              setPurchaseLines((prev) =>
                                prev.map((x, idx) => (idx === i ? { ...x, unit_cost: e.target.value } : x))
                              )
                            }
                          />
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 800, color: '#1d4ed8' }}>
                          {fmt(lineTot)} {currencySymbol}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {purchaseLines.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setPurchaseLines((prev) => prev.filter((_, idx) => idx !== i))}
                              style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 900 }}
                            >
                              ✕
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPurchaseLines((prev) => [...prev, { variant_id: '', quantity: '10', unit_cost: '' }])}
                >
                  + {isAr ? 'إضافة سطر صنف' : 'Add Item Line'}
                </button>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', fontWeight: 700, color: '#0f766e' }}>
                  <input type="checkbox" checked={syncSupplierInv} onChange={(e) => setSyncSupplierInv(e.target.checked)} />
                  <span>🔗 {t.syncSupplierInvoice}</span>
                </label>
              </div>
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                <span style={{ fontWeight: 900, fontSize: '0.95rem', color: '#0f172a' }}>
                  {t.total}: <span style={{ color: '#1d4ed8' }}>{fmt(totalPurchaseCost)} {currencySymbol}</span>
                </span>
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving} style={{ fontWeight: 800, height: '38px' }}>
                  📦 {saving ? t.processing : t.receiveStockBtn}
                </button>
              </div>
            </div>
          </form>

          {msg && (
            <div
              style={{
                marginTop: '0.65rem',
                padding: '0.55rem 0.8rem',
                borderRadius: '8px',
                fontSize: '0.83rem',
                fontWeight: 700,
                background: msg.type === 'ok' ? '#ecfdf5' : '#fef2f2',
                color: msg.type === 'ok' ? '#047857' : '#b91c1c'
              }}
            >
              {msg.text}
            </div>
          )}
        </div>
      ) : (
        <div className="card" style={{ padding: '0.85rem', marginBottom: 0, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontWeight: 700 }}>
          🔒 {t.managerOnlyNotice}
        </div>
      )}

      {/* Stock Movements Ledger */}
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.65rem' }}>
          <div style={{ fontWeight: 900, fontSize: '0.96rem', color: '#0f172a' }}>
            📒 {t.stockMovementsTitle}
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
            <select
              className="form-input"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              style={{ height: '32px', fontSize: '0.8rem', fontWeight: 700 }}
            >
              <option value="all">{isAr ? 'كل الحركات' : 'All Movements'}</option>
              <option value="purchase">{isAr ? 'توريد مشتريات' : 'Purchases'}</option>
              <option value="sale">{isAr ? 'مبيعات POS' : 'POS Sales'}</option>
              <option value="return">{isAr ? 'مرتجعات' : 'Returns'}</option>
              <option value="exchange_in">{isAr ? 'تبديل (دخول)' : 'Exchange In'}</option>
              <option value="exchange_out">{isAr ? 'تبديل (خروج)' : 'Exchange Out'}</option>
              <option value="adjustment">{isAr ? 'جرد وتعديلات' : 'Adjustments'}</option>
            </select>
            <button type="button" className="btn btn-secondary btn-sm" onClick={loadMovements}>
              🔄
            </button>
          </div>
        </div>

        <div className="table-responsive">
          <table className="custom-table">
            <thead>
              <tr>
                <th>{t.date}</th>
                <th>{isAr ? 'النوع' : 'Type'}</th>
                <th>{t.item}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'التغيير' : 'Delta'}</th>
                <th style={{ textAlign: 'center' }}>{isAr ? 'قبل → بعد' : 'Before → After'}</th>
                {isManager && <th style={{ textAlign: 'center' }}>{t.costPrice}</th>}
                <th>{isAr ? 'المرجع والملاحظات' : 'Reference & Notes'}</th>
              </tr>
            </thead>
            <tbody>
              {loadingMoves ? (
                <tr>
                  <td colSpan={isManager ? 7 : 6} style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>
                    {t.processing}
                  </td>
                </tr>
              ) : movements.length === 0 ? (
                <tr>
                  <td colSpan={isManager ? 7 : 6} style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>
                    {t.noData}
                  </td>
                </tr>
              ) : (
                movements.map((m) => (
                  <tr key={m.id}>
                    <td style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                      {String(m.created_at || '').slice(0, 16).replace('T', ' ')}
                    </td>
                    <td>{movementBadge(m.movement_type)}</td>
                    <td>
                      <div style={{ fontWeight: 700 }}>{m.product_name}</div>
                      <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                        {m.color} / {m.size} • {m.sku}
                      </div>
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 900, color: m.qty_change >= 0 ? '#059669' : '#dc2626', direction: 'ltr' }}>
                      {m.qty_change > 0 ? `+${m.qty_change}` : m.qty_change}
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 700, fontSize: '0.8rem', direction: 'ltr' }}>
                      {m.qty_before} → {m.qty_after}
                    </td>
                    {isManager && (
                      <td style={{ textAlign: 'center', fontWeight: 600 }}>
                        {fmt(m.unit_cost)}
                      </td>
                    )}
                    <td style={{ fontSize: '0.8rem' }}>
                      <b>{m.reference_number}</b> {m.notes ? `— ${m.notes}` : ''}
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
