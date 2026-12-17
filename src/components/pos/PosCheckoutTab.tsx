'use client';
import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import type {
  PosCardChannel,
  PosCartItem,
  PosCustomer,
  PosDiscountType,
  PosHeldCart,
  PosLang,
  PosPaymentMethod,
  PosProduct,
  PosSale,
  PosSettings,
  PosVariant
} from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';
import { branchStorageKey } from '@/lib/branchClient';

interface PosCheckoutTabProps {
  lang: PosLang;
  products: PosProduct[];
  categories: string[];
  customers: PosCustomer[];
  settings: PosSettings;
  currencySymbol: string;
  lastSale: PosSale | null;
  onSaleCompleted: (sale: PosSale) => void;
  onCustomerCreated: (cust: PosCustomer) => void;
  onOpenReceipt: (sale: PosSale) => void;
  onSeedDemo: () => Promise<void>;
  seeding: boolean;
}

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

const CARD_CHANNELS: Array<{ value: PosCardChannel; labelAr: string; labelEn: string }> = [
  { value: 'sales_visa', labelAr: '💳 فيزا / NETWORK', labelEn: '💳 Visa / Network' },
  { value: 'sales_ittihad', labelAr: '🏦 فيزا / الاتحاد', labelEn: '🏦 Ittihad Visa' },
  { value: 'sales_ittihad_qr', labelAr: '📱 الاتحاد / QR', labelEn: '📱 Ittihad QR' },
  { value: 'sales_cliq', labelAr: '⚡ كليك (CliQ)', labelEn: '⚡ CliQ' }
];

export default function PosCheckoutTab({
  lang,
  products,
  categories,
  customers,
  settings,
  currencySymbol,
  lastSale,
  onSaleCompleted,
  onCustomerCreated,
  onOpenReceipt,
  onSeedDemo,
  seeding
}: PosCheckoutTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [cart, setCart] = useState<PosCartItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [quickCustOpen, setQuickCustOpen] = useState(false);
  const [quickCustName, setQuickCustName] = useState('');
  const [quickCustPhone, setQuickCustPhone] = useState('');

  const [invDiscountType, setInvDiscountType] = useState<PosDiscountType>('fixed');
  const [invDiscountValue, setInvDiscountValue] = useState<string>('');
  const [taxRate, setTaxRate] = useState<number>(settings.default_tax_rate || 0);

  const [paymentMethod, setPaymentMethod] = useState<PosPaymentMethod>('cash');
  const [cardChannel, setCardChannel] = useState<PosCardChannel>(settings.default_card_channel || 'sales_visa');
  const [paidCashInput, setPaidCashInput] = useState<string>('');
  const [paidCardInput, setPaidCardInput] = useState<string>('');
  const [syncToDaily, setSyncToDaily] = useState<boolean>(settings.auto_sync_daily_journal !== false);
  const [saleNotes, setSaleNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [heldCarts, setHeldCarts] = useState<PosHeldCart[]>([]);
  const [showHeldPanel, setShowHeldPanel] = useState(false);
  const [inspectProduct, setInspectProduct] = useState<PosProduct | null>(null);

  const loadHeldCarts = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(branchStorageKey('pos_held_carts_v1'));
      const parsed = raw ? JSON.parse(raw) : [];
      setHeldCarts(Array.isArray(parsed) ? parsed : []);
    } catch {
      setHeldCarts([]);
    }
  }, []);

  const persistHeldCarts = useCallback((next: PosHeldCart[]) => {
    setHeldCarts(next);
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(branchStorageKey('pos_held_carts_v1'), JSON.stringify(next));
    } catch {}
  }, []);

  useEffect(() => {
    loadHeldCarts();
  }, [loadHeldCarts, products.length]);

  useEffect(() => {
    setTaxRate(settings.default_tax_rate || 0);
    setSyncToDaily(settings.auto_sync_daily_journal !== false);
    setCardChannel(settings.default_card_channel || 'sales_visa');
  }, [settings]);

  const showNotice = useCallback((type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
    setTimeout(() => {
      setFeedback((prev) => (prev?.text === text ? null : prev));
    }, 3800);
  }, []);

  const handleHoldCart = useCallback(() => {
    if (cart.length === 0) {
      showNotice('err', isAr ? 'السلة فارغة — لا يوجد ما يتم تعليقه' : 'Cart is empty');
      return;
    }
    const cust = customers.find((c) => String(c.id) === selectedCustomerId);
    const nowTime = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const entry: PosHeldCart = {
      id: `HOLD-${Date.now()}`,
      label: cust ? cust.name : `${isAr ? 'زبون معلق' : 'Held'} #${heldCarts.length + 1}`,
      created_at: nowTime,
      customer_id: selectedCustomerId,
      customer_label: cust ? cust.name : t.walkInCustomer,
      inv_discount_type: invDiscountType,
      inv_discount_value: invDiscountValue,
      tax_rate: taxRate,
      notes: saleNotes,
      items: cart
    };
    persistHeldCarts([entry, ...heldCarts]);
    setCart([]);
    setSelectedCustomerId('');
    setInvDiscountValue('');
    setPaidCashInput('');
    setPaidCardInput('');
    setSaleNotes('');
    showNotice('ok', isAr ? `⏸️ تم تعليق الفاتورة (${entry.label}) بنجاح` : `⏸️ Cart held (${entry.label})`);
  }, [
    cart,
    customers,
    selectedCustomerId,
    heldCarts,
    invDiscountType,
    invDiscountValue,
    taxRate,
    saleNotes,
    isAr,
    t.walkInCustomer,
    persistHeldCarts,
    showNotice
  ]);

  const handleResumeHeldCart = (held: PosHeldCart) => {
    if (cart.length > 0) {
      const swap = window.confirm(
        isAr
          ? 'السلة الحالية تحتوي على أصناف. هل تريد تعليق السلة الحالية تلقائياً واسترجاع هذه الفاتورة؟'
          : 'Current cart is not empty. Hold current cart and resume this one?'
      );
      if (!swap) return;
      const cust = customers.find((c) => String(c.id) === selectedCustomerId);
      const nowTime = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      const currentEntry: PosHeldCart = {
        id: `HOLD-${Date.now()}`,
        label: cust ? cust.name : `${isAr ? 'زبون معلق' : 'Held'} #${heldCarts.length + 1}`,
        created_at: nowTime,
        customer_id: selectedCustomerId,
        customer_label: cust ? cust.name : t.walkInCustomer,
        inv_discount_type: invDiscountType,
        inv_discount_value: invDiscountValue,
        tax_rate: taxRate,
        notes: saleNotes,
        items: cart
      };
      persistHeldCarts([currentEntry, ...heldCarts.filter((h) => h.id !== held.id)]);
    } else {
      persistHeldCarts(heldCarts.filter((h) => h.id !== held.id));
    }

    setCart(held.items);
    setSelectedCustomerId(held.customer_id || '');
    setInvDiscountType(held.inv_discount_type || 'fixed');
    setInvDiscountValue(held.inv_discount_value || '');
    setTaxRate(held.tax_rate ?? settings.default_tax_rate ?? 0);
    setSaleNotes(held.notes || '');
    setPaidCashInput('');
    setPaidCardInput('');
    setShowHeldPanel(false);
    showNotice('ok', isAr ? `▶️ تم استرجاع الفاتورة المعلّقة (${held.label})` : `▶️ Resumed cart (${held.label})`);
  };

  const handleDeleteHeldCart = (id: string) => {
    persistHeldCarts(heldCarts.filter((h) => h.id !== id));
  };

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategory !== 'all' && p.category !== selectedCategory) return false;
      if (!q) return true;
      if (
        p.name.toLowerCase().includes(q) ||
        p.name_en.toLowerCase().includes(q) ||
        p.model_code.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q)
      ) {
        return true;
      }
      return p.variants.some(
        (v) =>
          v.sku.toLowerCase().includes(q) ||
          v.barcode.toLowerCase().includes(q) ||
          v.color.toLowerCase().includes(q) ||
          v.size.toLowerCase().includes(q)
      );
    });
  }, [products, search, selectedCategory]);

  const addVariantToCart = useCallback(
    (product: PosProduct, variant: PosVariant) => {
      if (variant.stock_qty <= 0) {
        showNotice('err', isAr ? `نفد مخزون: ${product.name} (${variant.color} / ${variant.size})` : `Out of stock: ${product.name_en || product.name}`);
        return;
      }
      setCart((prev) => {
        const existing = prev.find((c) => c.variant_id === variant.id);
        if (existing) {
          if (existing.quantity >= variant.stock_qty) {
            showNotice('err', isAr ? `وصلت للحد الأقصى المتوفر بالمخزون (${variant.stock_qty})` : `Max available stock reached (${variant.stock_qty})`);
            return prev;
          }
          return prev.map((c) =>
            c.variant_id === variant.id ? { ...c, quantity: c.quantity + 1 } : c
          );
        }
        return [
          ...prev,
          {
            variant_id: variant.id,
            product_id: product.id,
            product_name: product.name,
            product_name_en: product.name_en || product.name,
            model_code: product.model_code,
            sku: variant.sku,
            barcode: variant.barcode,
            color: variant.color,
            size: variant.size,
            unit_price: variant.sale_price,
            unit_cost: variant.cost_price,
            quantity: 1,
            available_stock: variant.stock_qty,
            discount_type: variant.discount_percent > 0 ? 'percent' : 'fixed',
            discount_value: variant.discount_percent > 0 ? variant.discount_percent : 0
          }
        ];
      });
    },
    [isAr, showNotice]
  );

  // Barcode / SKU Enter-to-add
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const q = search.trim().toLowerCase();
    if (!q) return;
    for (const p of products) {
      const exact = p.variants.find(
        (v) => v.barcode.toLowerCase() === q || v.sku.toLowerCase() === q
      );
      if (exact) {
        e.preventDefault();
        addVariantToCart(p, exact);
        setSearch('');
        return;
      }
    }
    // If only 1 product and 1 in-stock variant matches
    if (filteredProducts.length === 1) {
      const inStockVars = filteredProducts[0].variants.filter((v) => v.stock_qty > 0);
      if (inStockVars.length === 1) {
        e.preventDefault();
        addVariantToCart(filteredProducts[0], inStockVars[0]);
        setSearch('');
      }
    }
  };

  // Cart totals calculation
  const totals = useMemo(() => {
    let subtotal = 0;
    let itemDiscountTotal = 0;
    let totalPieces = 0;

    for (const item of cart) {
      const gross = round2(item.unit_price * item.quantity);
      const disc =
        item.discount_type === 'percent'
          ? round2(gross * (Math.min(100, Math.max(0, item.discount_value)) / 100))
          : Math.min(gross, round2(Math.max(0, item.discount_value)));
      subtotal = round2(subtotal + gross);
      itemDiscountTotal = round2(itemDiscountTotal + disc);
      totalPieces += item.quantity;
    }

    const afterItemDisc = round2(subtotal - itemDiscountTotal);
    const invDiscNum = Math.max(0, parseFloat(invDiscountValue) || 0);
    const invoiceDiscountAmount =
      invDiscountType === 'percent'
        ? round2(afterItemDisc * (Math.min(100, invDiscNum) / 100))
        : Math.min(afterItemDisc, round2(invDiscNum));

    const taxable = round2(Math.max(0, afterItemDisc - invoiceDiscountAmount));
    const taxAmount = round2(taxable * (Math.max(0, taxRate) / 100));
    const grandTotal = round2(taxable + taxAmount);

    const cashNum = paidCashInput === '' ? (paymentMethod === 'cash' ? grandTotal : 0) : Math.max(0, parseFloat(paidCashInput) || 0);
    const cardNum =
      paymentMethod === 'card'
        ? grandTotal
        : paymentMethod === 'mixed'
          ? (paidCardInput === '' ? Math.max(0, round2(grandTotal - cashNum)) : Math.max(0, parseFloat(paidCardInput) || 0))
          : 0;

    const totalTendered = round2(cashNum + cardNum);
    const changeDue = round2(Math.max(0, totalTendered - grandTotal));
    const remainingDue = round2(Math.max(0, grandTotal - totalTendered));

    return {
      subtotal,
      itemDiscountTotal,
      invoiceDiscountAmount,
      taxAmount,
      grandTotal,
      totalPieces,
      cashNum,
      cardNum,
      changeDue,
      remainingDue
    };
  }, [cart, invDiscountType, invDiscountValue, taxRate, paymentMethod, paidCashInput, paidCardInput]);

  const handleCheckout = useCallback(async () => {
    if (cart.length === 0 || submitting) return;
    if (totals.remainingDue > 0.01) {
      showNotice('err', isAr ? `المبلغ المدفوع أقل من الإجمالي بمقدار ${fmt(totals.remainingDue)}` : `Amount tendered is short by ${fmt(totals.remainingDue)}`);
      return;
    }
    setSubmitting(true);
    try {
      const cust = customers.find((c) => String(c.id) === selectedCustomerId);
      const res = await fetch('/api/pos/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: cust ? cust.id : null,
          customer_name: cust ? cust.name : '',
          customer_phone: cust ? cust.phone : '',
          invoice_discount_type: invDiscountType,
          invoice_discount_value: parseFloat(invDiscountValue) || 0,
          tax_rate: taxRate,
          payment_method: paymentMethod,
          card_channel: cardChannel,
          paid_cash: paymentMethod === 'card' ? 0 : totals.cashNum,
          paid_card: paymentMethod === 'cash' ? 0 : totals.cardNum,
          synced_to_daily: syncToDaily,
          notes: saleNotes,
          items: cart.map((c) => ({
            variant_id: c.variant_id,
            quantity: c.quantity,
            unit_price: c.unit_price,
            discount_type: c.discount_type,
            discount_value: c.discount_value
          }))
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'فشل حفظ الفاتورة');
      }
      setCart([]);
      setInvDiscountValue('');
      setPaidCashInput('');
      setPaidCardInput('');
      setSaleNotes('');
      showNotice(
        'ok',
        isAr
          ? `✅ تم إصدار الفاتورة ${data.sale.invoice_number} بنجاح${syncToDaily ? ' وترحيلها لدفتر اليومية' : ''}`
          : `✅ Invoice ${data.sale.invoice_number} completed`
      );
      onSaleCompleted(data.sale);
    } catch (err: any) {
      showNotice('err', err?.message || 'حدث خطأ أثناء إتمام البيع');
    } finally {
      setSubmitting(false);
    }
  }, [
    cart,
    submitting,
    totals,
    customers,
    selectedCustomerId,
    invDiscountType,
    invDiscountValue,
    taxRate,
    paymentMethod,
    cardChannel,
    syncToDaily,
    saleNotes,
    isAr,
    showNotice,
    onSaleCompleted
  ]);

  // Keyboard shortcuts for cashier speed
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const posEl = document.getElementById('tabPosView');
      if (!posEl || posEl.style.display === 'none') return;
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'F4') {
        e.preventDefault();
        handleCheckout();
      } else if (e.key === 'F7') {
        e.preventDefault();
        handleHoldCart();
      } else if (e.key === 'F8') {
        e.preventDefault();
        setCart([]);
        setInvDiscountValue('');
        setPaidCashInput('');
        setPaidCardInput('');
      } else if (e.key === 'F9' && lastSale) {
        e.preventDefault();
        onOpenReceipt(lastSale);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCheckout, handleHoldCart, lastSale, onOpenReceipt]);

  const handleQuickAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCustName.trim()) return;
    try {
      const res = await fetch('/api/pos/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: quickCustName.trim(), phone: quickCustPhone.trim() })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'Error');
      onCustomerCreated(data.customer);
      setSelectedCustomerId(String(data.customer.id));
      setQuickCustName('');
      setQuickCustPhone('');
      setQuickCustOpen(false);
      showNotice('ok', isAr ? 'تمت إضافة العميل وربطه بالفاتورة' : 'Customer added');
    } catch (err: any) {
      showNotice('err', err?.message || 'Error');
    }
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.55fr) minmax(340px, 1fr)', gap: '0.85rem', alignItems: 'start' }} className="pos-checkout-grid">
      {/* LEFT / MAIN: Product Catalog & Fast Variant Picker */}
      <div className="card" style={{ padding: '0.85rem', marginBottom: 0 }}>
        {/* Search + Barcode + Shortcuts */}
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.65rem' }}>
          <div style={{ flex: 1, minWidth: '220px', position: 'relative' }}>
            <input
              ref={searchInputRef}
              type="text"
              className="form-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder={t.searchPlaceholder}
              style={{
                width: '100%',
                height: '40px',
                fontSize: '0.92rem',
                fontWeight: 600,
                padding: '0 0.85rem',
                borderRadius: '10px',
                border: '2px solid #cbd5e1'
              }}
            />
          </div>
          {lastSale && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ height: '40px', fontWeight: 700 }}
              onClick={() => onOpenReceipt(lastSale)}
            >
              🧾 {t.reprintLast}
            </button>
          )}
        </div>

        {/* Category filter pills */}
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
          <button
            type="button"
            onClick={() => setSelectedCategory('all')}
            style={{
              padding: '5px 12px',
              borderRadius: '20px',
              border: '1px solid',
              borderColor: selectedCategory === 'all' ? '#2563eb' : '#cbd5e1',
              background: selectedCategory === 'all' ? '#2563eb' : '#f8fafc',
              color: selectedCategory === 'all' ? '#fff' : '#334155',
              fontWeight: 700,
              fontSize: '0.8rem',
              cursor: 'pointer'
            }}
          >
            {t.allCategories} ({products.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              style={{
                padding: '5px 12px',
                borderRadius: '20px',
                border: '1px solid',
                borderColor: selectedCategory === cat ? '#2563eb' : '#cbd5e1',
                background: selectedCategory === cat ? '#2563eb' : '#f8fafc',
                color: selectedCategory === cat ? '#fff' : '#334155',
                fontWeight: 700,
                fontSize: '0.8rem',
                cursor: 'pointer'
              }}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Quick Variant Availability Summary inside Cashier (suggest alternatives fast!) */}
        {inspectProduct && (
          <div
            style={{
              marginBottom: '0.75rem',
              padding: '0.7rem 0.85rem',
              background: '#f0f9ff',
              border: '1.5px solid #38bdf8',
              borderRadius: '10px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
              <div style={{ fontWeight: 900, fontSize: '0.88rem', color: '#0369a1' }}>
                📏 {isAr ? 'ملخص توفر الألوان والمقاسات:' : 'Live Color & Size Availability:'}{' '}
                <span style={{ color: '#0f172a' }}>{isAr ? inspectProduct.name : inspectProduct.name_en || inspectProduct.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setInspectProduct(null)}
                style={{ border: 'none', background: 'none', cursor: 'pointer', fontWeight: 900, color: '#0369a1' }}
              >
                ✕
              </button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
              {inspectProduct.variants.map((v) => {
                const out = v.stock_qty <= 0;
                const netPrice = v.discount_percent > 0 ? round2(v.sale_price * (1 - v.discount_percent / 100)) : v.sale_price;
                return (
                  <button
                    key={v.id}
                    type="button"
                    disabled={out}
                    onClick={() => addVariantToCart(inspectProduct, v)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: '8px',
                      border: '1px solid',
                      borderColor: out ? '#fca5a5' : '#7dd3fc',
                      background: out ? '#fef2f2' : '#ffffff',
                      color: out ? '#991b1b' : '#0f172a',
                      cursor: out ? 'not-allowed' : 'pointer',
                      fontSize: '0.78rem',
                      fontWeight: 800
                    }}
                  >
                    {v.color} / <span style={{ color: '#1d4ed8' }}>{v.size}</span> —{' '}
                    <span style={{ color: out ? '#dc2626' : '#059669' }}>
                      {out ? (isAr ? 'نفد' : 'Out') : `${v.stock_qty} ${isAr ? 'متوفر' : 'avail'}`}
                    </span>{' '}
                    ({fmt(netPrice)})
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Empty Catalog CTA */}
        {products.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '3rem 1rem', background: '#f8fafc', borderRadius: '12px', border: '1px dashed #cbd5e1' }}>
            <div style={{ fontSize: '2.4rem', marginBottom: '0.5rem' }}>👕</div>
            <div style={{ fontWeight: 800, fontSize: '1rem', color: '#1e293b', marginBottom: '0.4rem' }}>
              {isAr ? 'لا توجد منتجات ألبسة مضافة لهذا الفرع بعد' : 'No clothing products found in this branch yet'}
            </div>
            <p style={{ fontSize: '0.84rem', color: '#64748b', marginBottom: '1rem' }}>
              {isAr
                ? 'يمكنك تحميل كتالوج ألبسة رجالية تجريبي جاهز (قمصان رسمية، بناطيل قماش وجينز، بولو، تيشيرتات، جاكيتات، بدل، وإكسسوارات رجالية مع الألوان والمقاسات والباركود) للاختبار الفوري.'
                : 'Load ready-to-test menswear store demo catalog with colors, sizes, SKUs & barcodes.'}
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={seeding}
              onClick={onSeedDemo}
              style={{ fontWeight: 800 }}
            >
              ✨ {seeding ? t.processing : t.seedDemoBtn}
            </button>
          </div>
        ) : filteredProducts.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '2rem', color: '#64748b', fontWeight: 700 }}>
            {t.noData}
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(235px, 1fr))',
              gap: '0.7rem',
              maxHeight: '68vh',
              overflowY: 'auto',
              padding: '2px'
            }}
          >
            {filteredProducts.map((prod) => (
              <div
                key={prod.id}
                style={{
                  border: '1px solid #e2e8f0',
                  borderRadius: '12px',
                  padding: '0.75rem',
                  background: '#ffffff',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                  boxShadow: '0 1px 3px rgba(15,23,42,0.04)'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.4rem' }}>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '0.9rem', color: '#0f172a', lineHeight: 1.3 }}>
                      {isAr ? prod.name : prod.name_en || prod.name}
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: '2px' }}>
                      {prod.category} {prod.model_code ? `• ${prod.model_code}` : ''} {prod.brand ? `• ${prod.brand}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
                    <button
                      type="button"
                      onClick={() => setInspectProduct(prod)}
                      title={isAr ? 'عرض توفر كل الألوان والمقاسات لهذا الموديل' : 'View all colors & sizes'}
                      style={{
                        border: '1px solid #bae6fd',
                        background: '#f0f9ff',
                        color: '#0369a1',
                        borderRadius: '10px',
                        padding: '2px 6px',
                        fontSize: '0.7rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      📏
                    </button>
                    <span
                      style={{
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        padding: '2px 7px',
                        borderRadius: '12px',
                        background: (prod.total_stock || 0) > 0 ? '#ecfdf5' : '#fef2f2',
                        color: (prod.total_stock || 0) > 0 ? '#047857' : '#b91c1c',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {prod.total_stock || 0} {isAr ? 'قطعة' : 'pcs'}
                    </span>
                  </div>
                </div>

                {/* Variant Chips (One-click add to cart) */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '2px' }}>
                  {prod.variants.map((v) => {
                    const out = v.stock_qty <= 0;
                    const low = !out && v.stock_qty <= v.min_stock_alert;
                    const netPrice = v.discount_percent > 0 ? round2(v.sale_price * (1 - v.discount_percent / 100)) : v.sale_price;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => {
                          if (out) {
                            setInspectProduct(prod);
                            showNotice(
                              'err',
                              isAr
                                ? `نفد المقاس (${v.color}/${v.size}) — تم عرض البدائل المتوفرة للموديل أعلاه`
                                : `Size out of stock — showing available alternatives above`
                            );
                          } else {
                            addVariantToCart(prod, v);
                          }
                        }}
                        title={`SKU: ${v.sku} | Barcode: ${v.barcode} | Stock: ${v.stock_qty}`}
                        style={{
                          padding: '5px 8px',
                          borderRadius: '8px',
                          border: '1px solid',
                          borderColor: out ? '#fecaca' : low ? '#fcd34d' : '#cbd5e1',
                          background: out ? '#fef2f2' : low ? '#fffbeb' : '#f8fafc',
                          color: out ? '#991b1b' : '#0f172a',
                          cursor: 'pointer',
                          opacity: out ? 0.72 : 1,
                          textAlign: isAr ? 'right' : 'left',
                          fontSize: '0.75rem',
                          transition: 'all 0.12s',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '1px'
                        }}
                      >
                        <span style={{ fontWeight: 800 }}>
                          {v.color} / <span style={{ color: '#1d4ed8' }}>{v.size}</span>
                        </span>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#059669' }}>
                          {fmt(netPrice)} {currencySymbol}
                          <span style={{ color: low ? '#d97706' : '#64748b', marginInlineStart: '4px' }}>
                            ({v.stock_qty})
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* RIGHT: Active Sale Cart & Payment Panel */}
      <div
        className="card"
        style={{
          padding: '0.85rem',
          marginBottom: 0,
          border: '1.5px solid #bfdbfe',
          background: '#ffffff',
          position: 'sticky',
          top: '0.75rem'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem', gap: '0.35rem', flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 900, fontSize: '1rem', color: '#0f172a' }}>
            🛒 {t.cartTitle}{' '}
            <span style={{ fontSize: '0.8rem', color: '#2563eb' }}>({totals.totalPieces})</span>
          </div>
          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{
                background: heldCarts.length > 0 ? '#fffbeb' : '#f8fafc',
                borderColor: heldCarts.length > 0 ? '#fcd34d' : '#cbd5e1',
                color: heldCarts.length > 0 ? '#b45309' : '#475569',
                fontWeight: 800
              }}
              onClick={() => setShowHeldPanel((s) => !s)}
            >
              ⏸️ {t.heldCartsTitle} ({heldCarts.length})
            </button>
            {cart.length > 0 && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ color: '#0369a1', borderColor: '#bae6fd', background: '#f0f9ff', fontWeight: 800 }}
                  onClick={handleHoldCart}
                >
                  ⏸️ {t.holdCartBtn}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ color: '#dc2626', borderColor: '#fecaca', background: '#fef2f2' }}
                  onClick={() => setCart([])}
                >
                  🗑️ {t.clearCart}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Held Carts Drawer */}
        {showHeldPanel && (
          <div
            style={{
              marginBottom: '0.65rem',
              padding: '0.6rem',
              background: '#fffbeb',
              border: '1.5px solid #fcd34d',
              borderRadius: '10px',
              display: 'grid',
              gap: '0.45rem'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 800, fontSize: '0.82rem', color: '#92400e' }}>
              <span>⏸️ {t.heldCartsTitle} ({heldCarts.length})</span>
              <button type="button" onClick={() => setShowHeldPanel(false)} style={{ border: 'none', background: 'none', cursor: 'pointer', fontWeight: 900, color: '#92400e' }}>✕</button>
            </div>
            {heldCarts.length === 0 ? (
              <div style={{ fontSize: '0.78rem', color: '#78350f', textAlign: 'center', padding: '0.4rem' }}>
                {isAr ? 'لا توجد فواتير معلّقة حالياً' : 'No held carts right now'}
              </div>
            ) : (
              heldCarts.map((h) => {
                const hPieces = h.items.reduce((a, b) => a + b.quantity, 0);
                const hTotal = h.items.reduce((a, b) => a + b.unit_price * b.quantity, 0);
                return (
                  <div
                    key={h.id}
                    style={{
                      background: '#fff',
                      border: '1px solid #fde68a',
                      borderRadius: '8px',
                      padding: '0.45rem 0.6rem',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.5rem'
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: '0.82rem', color: '#0f172a' }}>
                        {h.label} <span style={{ color: '#64748b', fontWeight: 600 }}>({h.created_at})</span>
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#475569' }}>
                        {hPieces} {isAr ? 'قطعة' : 'pcs'} • {fmt(hTotal)} {currencySymbol}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.3rem' }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        style={{ fontSize: '0.74rem', padding: '3px 8px', fontWeight: 800 }}
                        onClick={() => handleResumeHeldCart(h)}
                      >
                        ▶️ {t.resumeCart}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ fontSize: '0.74rem', padding: '3px 7px', color: '#dc2626' }}
                        onClick={() => handleDeleteHeldCart(h.id)}
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Customer Selector */}
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', marginBottom: '0.6rem' }}>
          <select
            className="form-input"
            value={selectedCustomerId}
            onChange={(e) => setSelectedCustomerId(e.target.value)}
            style={{ flex: 1, height: '34px', fontSize: '0.82rem', fontWeight: 600 }}
          >
            <option value="">👤 {t.walkInCustomer}</option>
            {customers.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name} {c.phone ? `— ${c.phone}` : ''}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ height: '34px', whiteSpace: 'nowrap' }}
            onClick={() => setQuickCustOpen((o) => !o)}
          >
            {t.addQuickCustomer}
          </button>
        </div>

        {quickCustOpen && (
          <form
            onSubmit={handleQuickAddCustomer}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr auto',
              gap: '0.35rem',
              marginBottom: '0.6rem',
              padding: '0.5rem',
              background: '#eff6ff',
              borderRadius: '8px',
              border: '1px solid #bfdbfe'
            }}
          >
            <input
              type="text"
              className="form-input"
              placeholder={t.customerName}
              value={quickCustName}
              onChange={(e) => setQuickCustName(e.target.value)}
              required
              style={{ height: '30px', fontSize: '0.8rem' }}
            />
            <input
              type="text"
              className="form-input"
              placeholder={t.customerPhone}
              value={quickCustPhone}
              onChange={(e) => setQuickCustPhone(e.target.value)}
              style={{ height: '30px', fontSize: '0.8rem' }}
            />
            <button type="submit" className="btn btn-primary btn-sm" style={{ height: '30px' }}>
              {t.save}
            </button>
          </form>
        )}

        {/* Cart Items List */}
        <div
          style={{
            minHeight: '140px',
            maxHeight: '260px',
            overflowY: 'auto',
            border: '1px solid #e2e8f0',
            borderRadius: '10px',
            background: '#f8fafc',
            padding: '0.45rem',
            marginBottom: '0.65rem'
          }}
        >
          {cart.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '2.2rem 0.75rem', color: '#64748b', fontSize: '0.84rem', fontWeight: 600 }}>
              {t.cartEmpty}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {cart.map((item) => {
                const gross = round2(item.unit_price * item.quantity);
                const disc =
                  item.discount_type === 'percent'
                    ? round2(gross * (Math.min(100, item.discount_value) / 100))
                    : Math.min(gross, round2(item.discount_value));
                const lineNet = round2(gross - disc);
                return (
                  <div
                    key={item.variant_id}
                    style={{
                      background: '#fff',
                      border: '1px solid #e2e8f0',
                      borderRadius: '8px',
                      padding: '0.45rem 0.55rem'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.35rem' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: '0.83rem', color: '#0f172a' }}>
                          {isAr ? item.product_name : item.product_name_en}
                        </div>
                        <div style={{ fontSize: '0.73rem', color: '#64748b' }}>
                          {item.color} / {item.size} • {fmt(item.unit_price)} {currencySymbol}
                        </div>
                      </div>
                      <div style={{ fontWeight: 900, fontSize: '0.88rem', color: '#1d4ed8', whiteSpace: 'nowrap' }}>
                        {fmt(lineNet)}
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.35rem', gap: '0.35rem', flexWrap: 'wrap' }}>
                      {/* Qty controls */}
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev
                                .map((c) => (c.variant_id === item.variant_id ? { ...c, quantity: c.quantity - 1 } : c))
                                .filter((c) => c.quantity > 0)
                            )
                          }
                          style={{ width: '24px', height: '24px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f1f5f9', fontWeight: 900, cursor: 'pointer' }}
                        >
                          -
                        </button>
                        <span style={{ minWidth: '24px', textAlign: 'center', fontWeight: 800, fontSize: '0.85rem' }}>
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.variant_id === item.variant_id && c.quantity < c.available_stock
                                  ? { ...c, quantity: c.quantity + 1 }
                                  : c
                              )
                            )
                          }
                          style={{ width: '24px', height: '24px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f1f5f9', fontWeight: 900, cursor: 'pointer' }}
                        >
                          +
                        </button>
                      </div>

                      {/* Item discount */}
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                        <select
                          value={item.discount_type}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.variant_id === item.variant_id
                                  ? { ...c, discount_type: e.target.value as PosDiscountType }
                                  : c
                              )
                            )
                          }
                          style={{ height: '24px', fontSize: '0.72rem', border: '1px solid #cbd5e1', borderRadius: '5px' }}
                        >
                          <option value="percent">%</option>
                          <option value="fixed">{currencySymbol}</option>
                        </select>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={item.discount_value || ''}
                          placeholder={isAr ? 'خصم' : 'Disc'}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.variant_id === item.variant_id
                                  ? { ...c, discount_value: Math.max(0, parseFloat(e.target.value) || 0) }
                                  : c
                              )
                            )
                          }
                          style={{ width: '54px', height: '24px', fontSize: '0.74rem', textAlign: 'center', border: '1px solid #cbd5e1', borderRadius: '5px' }}
                        />
                        <button
                          type="button"
                          onClick={() => setCart((prev) => prev.filter((c) => c.variant_id !== item.variant_id))}
                          style={{ border: 'none', background: 'transparent', color: '#dc2626', cursor: 'pointer', fontWeight: 800, fontSize: '0.85rem' }}
                          title={t.delete}
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Invoice Discount & Tax */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: '0.4rem', marginBottom: '0.55rem' }}>
          <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
            <select
              className="form-input"
              value={invDiscountType}
              onChange={(e) => setInvDiscountType(e.target.value as PosDiscountType)}
              style={{ width: '92px', height: '32px', fontSize: '0.76rem', fontWeight: 700 }}
            >
              <option value="fixed">{t.fixedAmount}</option>
              <option value="percent">{t.percent}</option>
            </select>
            <input
              type="number"
              min="0"
              step="any"
              className="form-input"
              placeholder={t.invoiceDiscount}
              value={invDiscountValue}
              onChange={(e) => setInvDiscountValue(e.target.value)}
              style={{ flex: 1, height: '32px', fontSize: '0.8rem' }}
            />
          </div>
          <input
            type="number"
            min="0"
            max="100"
            step="any"
            className="form-input"
            title={t.tax}
            placeholder={`${t.tax} %`}
            value={taxRate || ''}
            onChange={(e) => setTaxRate(Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)))}
            style={{ height: '32px', fontSize: '0.8rem', textAlign: 'center' }}
          />
        </div>

        {/* Summary Box */}
        <div style={{ background: '#f8fafc', borderRadius: '10px', padding: '0.6rem 0.75rem', border: '1px solid #e2e8f0', marginBottom: '0.65rem', fontSize: '0.82rem', display: 'grid', gap: '3px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#475569' }}>
            <span>{t.subtotal}:</span>
            <span>{fmt(totals.subtotal)} {currencySymbol}</span>
          </div>
          {(totals.itemDiscountTotal + totals.invoiceDiscountAmount) > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#dc2626', fontWeight: 700 }}>
              <span>{isAr ? 'إجمالي الخصومات' : 'Total Discounts'}:</span>
              <span>-{fmt(totals.itemDiscountTotal + totals.invoiceDiscountAmount)} {currencySymbol}</span>
            </div>
          )}
          {totals.taxAmount > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#475569' }}>
              <span>{t.tax} ({taxRate}%):</span>
              <span>{fmt(totals.taxAmount)} {currencySymbol}</span>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '1.15rem', fontWeight: 900, color: '#0f172a', borderTop: '1.5px solid #cbd5e1', paddingTop: '5px', marginTop: '3px' }}>
            <span>{t.grandTotal}:</span>
            <span style={{ color: '#1d4ed8' }}>{fmt(totals.grandTotal)} {currencySymbol}</span>
          </div>
        </div>

        {/* Payment Method Selector */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.35rem', marginBottom: '0.55rem' }}>
          {(['cash', 'card', 'mixed'] as PosPaymentMethod[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setPaymentMethod(m);
                if (m === 'cash') {
                  setPaidCardInput('');
                } else if (m === 'card') {
                  setPaidCashInput('');
                  setPaidCardInput(String(totals.grandTotal));
                }
              }}
              style={{
                padding: '7px 4px',
                borderRadius: '8px',
                border: '1.5px solid',
                borderColor: paymentMethod === m ? '#2563eb' : '#cbd5e1',
                background: paymentMethod === m ? '#eff6ff' : '#ffffff',
                color: paymentMethod === m ? '#1d4ed8' : '#334155',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              {m === 'cash' ? t.payCash : m === 'card' ? t.payCard : t.payMixed}
            </button>
          ))}
        </div>

        {/* Card Channel for Daily Journal */}
        {(paymentMethod === 'card' || paymentMethod === 'mixed') && (
          <div style={{ marginBottom: '0.5rem' }}>
            <select
              className="form-input"
              value={cardChannel}
              onChange={(e) => setCardChannel(e.target.value as PosCardChannel)}
              style={{ width: '100%', height: '32px', fontSize: '0.8rem', fontWeight: 700 }}
            >
              {CARD_CHANNELS.map((ch) => (
                <option key={ch.value} value={ch.value}>
                  {isAr ? ch.labelAr : ch.labelEn}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Tender Inputs */}
        {paymentMethod === 'cash' && (
          <div style={{ marginBottom: '0.55rem' }}>
            <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
              <input
                type="number"
                min="0"
                step="any"
                className="form-input"
                placeholder={`${t.paidCash} (${fmt(totals.grandTotal)})`}
                value={paidCashInput}
                onChange={(e) => setPaidCashInput(e.target.value)}
                style={{ flex: 1, height: '36px', fontWeight: 800, fontSize: '0.92rem', textAlign: 'center' }}
              />
              {[10, 20, 50].map((bill) => (
                <button
                  key={bill}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ height: '36px', padding: '0 8px', fontWeight: 800 }}
                  onClick={() => setPaidCashInput(String(bill))}
                >
                  {bill}
                </button>
              ))}
            </div>
          </div>
        )}

        {paymentMethod === 'mixed' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem', marginBottom: '0.55rem' }}>
            <input
              type="number"
              min="0"
              step="any"
              className="form-input"
              placeholder={t.paidCash}
              value={paidCashInput}
              onChange={(e) => {
                setPaidCashInput(e.target.value);
                const c = Math.max(0, parseFloat(e.target.value) || 0);
                setPaidCardInput(String(Math.max(0, round2(totals.grandTotal - c))));
              }}
              style={{ height: '34px', fontWeight: 700, textAlign: 'center' }}
            />
            <input
              type="number"
              min="0"
              step="any"
              className="form-input"
              placeholder={t.paidCard}
              value={paidCardInput}
              onChange={(e) => setPaidCardInput(e.target.value)}
              style={{ height: '34px', fontWeight: 700, textAlign: 'center' }}
            />
          </div>
        )}

        {/* Change / Remaining indicator */}
        {cart.length > 0 && (totals.changeDue > 0 || totals.remainingDue > 0) && (
          <div
            style={{
              padding: '0.45rem 0.7rem',
              borderRadius: '8px',
              marginBottom: '0.55rem',
              fontWeight: 800,
              fontSize: '0.88rem',
              display: 'flex',
              justifyContent: 'space-between',
              background: totals.remainingDue > 0 ? '#fef2f2' : '#ecfdf5',
              color: totals.remainingDue > 0 ? '#b91c1c' : '#047857',
              border: `1px solid ${totals.remainingDue > 0 ? '#fecaca' : '#a7f3d0'}`
            }}
          >
            <span>{totals.remainingDue > 0 ? t.remainingDue : t.changeDue}:</span>
            <span>{fmt(totals.remainingDue > 0 ? totals.remainingDue : totals.changeDue)} {currencySymbol}</span>
          </div>
        )}

        {/* Sync to Daily Journal Checkbox */}
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            fontSize: '0.78rem',
            fontWeight: 700,
            color: '#0f766e',
            marginBottom: '0.6rem',
            cursor: 'pointer'
          }}
        >
          <input
            type="checkbox"
            checked={syncToDaily}
            onChange={(e) => setSyncToDaily(e.target.checked)}
          />
          <span>🔗 {t.syncDailyToggle}</span>
        </label>

        {feedback && (
          <div
            style={{
              padding: '0.5rem 0.7rem',
              borderRadius: '8px',
              marginBottom: '0.55rem',
              fontSize: '0.82rem',
              fontWeight: 700,
              background: feedback.type === 'ok' ? '#ecfdf5' : '#fef2f2',
              color: feedback.type === 'ok' ? '#047857' : '#b91c1c',
              border: `1px solid ${feedback.type === 'ok' ? '#a7f3d0' : '#fecaca'}`
            }}
          >
            {feedback.text}
          </div>
        )}

        <button
          type="button"
          disabled={cart.length === 0 || submitting}
          onClick={handleCheckout}
          style={{
            width: '100%',
            height: '46px',
            borderRadius: '10px',
            border: 'none',
            background: cart.length === 0 || submitting ? '#94a3b8' : 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)',
            color: '#ffffff',
            fontWeight: 900,
            fontSize: '0.96rem',
            cursor: cart.length === 0 || submitting ? 'not-allowed' : 'pointer',
            boxShadow: '0 4px 14px rgba(37, 99, 235, 0.25)'
          }}
        >
          {submitting ? t.processing : `✅ ${t.completeSale}`}
        </button>

        <div style={{ marginTop: '0.55rem', fontSize: '0.72rem', color: '#64748b', textAlign: 'center', fontWeight: 600 }}>
          ⌨️ {t.shortcutsHelp}
        </div>
      </div>
    </div>
  );
}
