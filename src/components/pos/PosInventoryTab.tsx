'use client';
import React, { useState, useMemo } from 'react';
import type { PosLang, PosProduct, PosQuickReorderLine, PosSettings, PosVariant } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';
import { exportRowsToCsv, exportRowsToExcel } from '@/lib/posExport';
import PosBarcodeLabelModal, { BarcodeLabelTarget } from './PosBarcodeLabelModal';

interface PosInventoryTabProps {
  lang: PosLang;
  isManager: boolean;
  products: PosProduct[];
  categories: string[];
  settings: PosSettings;
  companyName: string;
  currencySymbol: string;
  onRefresh: () => Promise<void>;
  onSeedDemo: () => Promise<void>;
  onQuickReorder: (lines: PosQuickReorderLine[]) => void;
  seeding: boolean;
}

interface VariantDraft {
  id?: number;
  color: string;
  size: string;
  sku: string;
  barcode: string;
  cost_price: string;
  sale_price: string;
  discount_percent: string;
  stock_qty: string;
  min_stock_alert: string;
}

const EMPTY_VARIANT = (): VariantDraft => ({
  color: '',
  size: '',
  sku: '',
  barcode: '',
  cost_price: '',
  sale_price: '',
  discount_percent: '0',
  stock_qty: '0',
  min_stock_alert: '3'
});

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosInventoryTab({
  lang,
  isManager,
  products,
  categories,
  settings,
  companyName,
  currencySymbol,
  onRefresh,
  onSeedDemo,
  onQuickReorder,
  seeding
}: PosInventoryTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';

  const [viewMode, setViewMode] = useState<'table' | 'matrix'>('matrix');
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out' | 'gap'>('all');
  const [selectedVariantIds, setSelectedVariantIds] = useState<Record<number, boolean>>({});
  const [barcodeModalItems, setBarcodeModalItems] = useState<BarcodeLabelTarget[]>([]);

  // Product modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [modelCode, setModelCode] = useState('');
  const [category, setCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [season, setSeason] = useState('');
  const [fabric, setFabric] = useState('');
  const [variantsDraft, setVariantsDraft] = useState<VariantDraft[]>([EMPTY_VARIANT()]);
  const [saving, setSaving] = useState(false);

  // Stock adjustment modal
  const [adjustVariant, setAdjustVariant] = useState<PosVariant | null>(null);
  const [adjustMode, setAdjustMode] = useState<'set' | 'delta'>('delta');
  const [adjustQty, setAdjustQty] = useState('');
  const [adjustNotes, setAdjustNotes] = useState('');
  const [adjustSaving, setAdjustSaving] = useState(false);

  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const popularSet = useMemo(
    () => new Set((settings.popular_sizes || ['M', 'L', 'XL', '32', '34', '36', '48', '50']).map((s) => s.trim().toUpperCase())),
    [settings.popular_sizes]
  );

  // Detect models where a popular size hit 0 while other variants of the same model still have stock
  const popularGapAlerts = useMemo(() => {
    const gaps: Array<{
      product: PosProduct;
      missingVariants: PosVariant[];
      remainingStock: number;
    }> = [];
    for (const p of products) {
      const totalStock = p.variants.reduce((acc, v) => acc + v.stock_qty, 0);
      if (totalStock <= 0) continue;
      const missingPopular = p.variants.filter(
        (v) => v.stock_qty <= 0 && popularSet.has(String(v.size || '').trim().toUpperCase())
      );
      if (missingPopular.length > 0) {
        gaps.push({ product: p, missingVariants: missingPopular, remainingStock: totalStock });
      }
    }
    return gaps;
  }, [products, popularSet]);

  const popularGapProductIds = useMemo(() => new Set(popularGapAlerts.map((g) => g.product.id)), [popularGapAlerts]);

  const lowAndGapReorderLines = useMemo<PosQuickReorderLine[]>(() => {
    const lines: PosQuickReorderLine[] = [];
    for (const p of products) {
      for (const v of p.variants) {
        const isPop = popularSet.has(String(v.size || '').trim().toUpperCase());
        if (v.stock_qty <= v.min_stock_alert || (isPop && v.stock_qty <= 0)) {
          const targetQty = Math.max(v.min_stock_alert * 3, isPop ? 8 : 5);
          const suggested = Math.max(3, targetQty - Math.max(0, v.stock_qty));
          lines.push({
            variant_id: v.id,
            quantity: suggested,
            unit_cost: v.cost_price
          });
        }
      }
    }
    return lines;
  }, [products, popularSet]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (catFilter !== 'all' && p.category !== catFilter) return false;
      if (stockFilter === 'low' && !p.variants.some((v) => v.stock_qty > 0 && v.stock_qty <= v.min_stock_alert)) {
        return false;
      }
      if (stockFilter === 'out' && !p.variants.some((v) => v.stock_qty <= 0)) {
        return false;
      }
      if (stockFilter === 'gap' && !popularGapProductIds.has(p.id)) {
        return false;
      }
      if (!q) return true;
      if (
        p.name.toLowerCase().includes(q) ||
        p.name_en.toLowerCase().includes(q) ||
        p.model_code.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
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
  }, [products, search, catFilter, stockFilter, popularGapProductIds]);

  const handleExportInventory = (format: 'xlsx' | 'csv') => {
    const rows: Record<string, any>[] = [];
    for (const p of filteredProducts) {
      for (const v of p.variants) {
        const row: Record<string, any> = {
          [isAr ? 'الموديل' : 'Model']: p.model_code,
          [isAr ? 'المنتج' : 'Product']: p.name,
          [isAr ? 'القسم' : 'Category']: p.category,
          [isAr ? 'الماركة' : 'Brand']: p.brand,
          [isAr ? 'اللون' : 'Color']: v.color,
          [isAr ? 'المقاس' : 'Size']: v.size,
          SKU: v.sku,
          [isAr ? 'الباركود' : 'Barcode']: v.barcode,
          [isAr ? 'سعر البيع' : 'Sale Price']: v.sale_price,
          [isAr ? 'الكمية' : 'Stock Qty']: v.stock_qty,
          [isAr ? 'حد التنبيه' : 'Min Alert']: v.min_stock_alert
        };
        if (isManager) {
          row[isAr ? 'سعر التكلفة' : 'Cost Price'] = v.cost_price;
          row[isAr ? 'قيمة المخزون بالتكلفة' : 'Cost Value'] = Math.round(v.cost_price * v.stock_qty * 100) / 100;
        }
        rows.push(row);
      }
    }
    if (format === 'xlsx') exportRowsToExcel('pos-inventory', 'Inventory', rows);
    else exportRowsToCsv('pos-inventory', rows);
  };

  const openCreateModal = () => {
    setEditingId(null);
    setName('');
    setNameEn('');
    setModelCode('');
    setCategory(categories[0] || 'قمصان رجالي');
    setBrand('');
    setSeason('كل المواسم');
    setFabric('');
    setVariantsDraft([EMPTY_VARIANT()]);
    setModalOpen(true);
  };

  const openEditModal = (p: PosProduct) => {
    setEditingId(p.id);
    setName(p.name);
    setNameEn(p.name_en);
    setModelCode(p.model_code);
    setCategory(p.category);
    setBrand(p.brand);
    setSeason(p.season);
    setFabric(p.fabric);
    setVariantsDraft(
      p.variants.length > 0
        ? p.variants.map((v) => ({
            id: v.id,
            color: v.color,
            size: v.size,
            sku: v.sku,
            barcode: v.barcode,
            cost_price: String(v.cost_price),
            sale_price: String(v.sale_price),
            discount_percent: String(v.discount_percent),
            stock_qty: String(v.stock_qty),
            min_stock_alert: String(v.min_stock_alert)
          }))
        : [EMPTY_VARIANT()]
    );
    setModalOpen(true);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setMsg(null);
    try {
      const payload = {
        name: name.trim(),
        name_en: nameEn.trim(),
        model_code: modelCode.trim(),
        category: category.trim() || 'عام',
        brand: brand.trim(),
        season: season.trim(),
        fabric: fabric.trim(),
        variants: variantsDraft.map((v) => ({
          id: v.id,
          color: v.color.trim() || 'افتراضي',
          size: v.size.trim() || 'Free',
          sku: v.sku.trim(),
          barcode: v.barcode.trim(),
          cost_price: parseFloat(v.cost_price) || 0,
          sale_price: parseFloat(v.sale_price) || 0,
          discount_percent: parseFloat(v.discount_percent) || 0,
          stock_qty: parseInt(v.stock_qty, 10) || 0,
          min_stock_alert: parseInt(v.min_stock_alert, 10) || 3
        }))
      };

      const url = editingId ? `/api/pos/products/${editingId}` : '/api/pos/products';
      const method = editingId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل حفظ المنتج');
      setModalOpen(false);
      setMsg({ type: 'ok', text: isAr ? '✅ تم حفظ المنتج ومتغيراته بنجاح' : '✅ Product saved successfully' });
      await onRefresh();
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProduct = async (p: PosProduct) => {
    const ok = window.confirm(
      isAr ? `هل تريد حذف/أرشفة المنتج "${p.name}"؟` : `Delete/archive product "${p.name_en || p.name}"?`
    );
    if (!ok) return;
    try {
      const res = await fetch(`/api/pos/products/${p.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل الحذف');
      await onRefresh();
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    }
  };

  const handleQuickAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustVariant) return;
    setAdjustSaving(true);
    try {
      const res = await fetch('/api/pos/stock-adjustment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variant_id: adjustVariant.id,
          mode: adjustMode,
          quantity: parseInt(adjustQty, 10) || 0,
          notes: adjustNotes.trim()
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'فشل تعديل المخزون');
      setAdjustVariant(null);
      setAdjustQty('');
      setAdjustNotes('');
      setMsg({ type: 'ok', text: isAr ? '✅ تم تحديث كمية المخزون وتسجيل حركة الجرد' : '✅ Stock adjusted & logged' });
      await onRefresh();
    } catch (err: any) {
      setMsg({ type: 'err', text: err?.message || 'Error' });
    } finally {
      setAdjustSaving(false);
    }
  };

  const selectedCount = Object.values(selectedVariantIds).filter(Boolean).length;

  const openBatchBarcodes = () => {
    const picked: BarcodeLabelTarget[] = [];
    for (const p of products) {
      for (const v of p.variants) {
        if (selectedVariantIds[v.id]) {
          picked.push({
            variant_id: v.id,
            product_name: isAr ? p.name : p.name_en || p.name,
            model_code: p.model_code,
            color: v.color,
            size: v.size,
            sku: v.sku,
            barcode: v.barcode,
            sale_price: v.sale_price,
            discount_percent: v.discount_percent,
            stock_qty: v.stock_qty
          });
        }
      }
    }
    if (picked.length > 0) setBarcodeModalItems(picked);
  };

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      {/* Action & Filter Bar */}
      <div className="card" style={{ padding: '0.85rem', marginBottom: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '0.7rem' }}>
          <div style={{ fontWeight: 900, fontSize: '1rem', color: '#0f172a' }}>
            👕 {t.tabInventory} ({products.length})
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
            {isManager && lowAndGapReorderLines.length > 0 && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ background: '#fff7ed', borderColor: '#fdba74', color: '#c2410c', fontWeight: 800 }}
                onClick={() => onQuickReorder(lowAndGapReorderLines)}
              >
                🚚 {isAr ? `إعادة طلب النواقص (${lowAndGapReorderLines.length})` : `Quick Reorder (${lowAndGapReorderLines.length})`}
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => handleExportInventory('xlsx')}
              title="Export Excel"
            >
              📊 Excel
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => handleExportInventory('csv')}
              title="Export CSV"
            >
              📄 CSV
            </button>
            {selectedCount > 0 && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ background: '#eff6ff', borderColor: '#93c5fd', color: '#1d4ed8', fontWeight: 800 }}
                onClick={openBatchBarcodes}
              >
                🏷️ {t.batchPrintBarcodes} ({selectedCount})
              </button>
            )}
            {isManager && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={seeding} onClick={onSeedDemo}>
                ✨ {seeding ? t.processing : isAr ? 'تحديث كتالوج الألبسة الرجالية التجريبي' : 'Load Menswear Demo Catalog'}
              </button>
            )}
            {isManager && (
              <button type="button" className="btn btn-primary btn-sm" onClick={openCreateModal} style={{ fontWeight: 800 }}>
                {t.addProductBtn}
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* View Mode Toggle: Matrix vs Table */}
          <div style={{ display: 'inline-flex', background: '#f1f5f9', borderRadius: '8px', padding: '2px', border: '1px solid #cbd5e1' }}>
            <button
              type="button"
              onClick={() => setViewMode('matrix')}
              style={{
                padding: '5px 10px',
                borderRadius: '6px',
                border: 'none',
                background: viewMode === 'matrix' ? '#2563eb' : 'transparent',
                color: viewMode === 'matrix' ? '#fff' : '#334155',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              🧩 {isAr ? 'مصفوفة المقاسات والألوان' : 'Size-Color Matrix'}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              style={{
                padding: '5px 10px',
                borderRadius: '6px',
                border: 'none',
                background: viewMode === 'table' ? '#2563eb' : 'transparent',
                color: viewMode === 'table' ? '#fff' : '#334155',
                fontWeight: 800,
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              📋 {isAr ? 'جدول تفصيلي' : 'Detailed Table'}
            </button>
          </div>
          <input
            type="text"
            className="form-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.searchPlaceholder}
            style={{ flex: 1, minWidth: '200px', height: '36px' }}
          />
          <select
            className="form-input"
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            style={{ height: '36px', fontWeight: 700 }}
          >
            <option value="all">{t.allCategories}</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <div style={{ display: 'inline-flex', gap: '0.3rem', flexWrap: 'wrap' }}>
            {(['all', 'gap', 'low', 'out'] as const).map((sf) => (
              <button
                key={sf}
                type="button"
                onClick={() => setStockFilter(sf)}
                style={{
                  height: '36px',
                  padding: '0 10px',
                  borderRadius: '8px',
                  border: '1px solid',
                  borderColor: stockFilter === sf ? '#2563eb' : sf === 'gap' && popularGapAlerts.length > 0 ? '#f97316' : '#cbd5e1',
                  background: stockFilter === sf ? '#eff6ff' : sf === 'gap' && popularGapAlerts.length > 0 ? '#fff7ed' : '#fff',
                  color: stockFilter === sf ? '#1d4ed8' : sf === 'gap' && popularGapAlerts.length > 0 ? '#c2410c' : '#334155',
                  fontWeight: 800,
                  fontSize: '0.77rem',
                  cursor: 'pointer'
                }}
              >
                {sf === 'all'
                  ? isAr ? 'الكل' : 'All'
                  : sf === 'gap'
                    ? `🔥 ${isAr ? `نفاد مقاس شائع (${popularGapAlerts.length})` : `Popular Size Gap (${popularGapAlerts.length})`}`
                    : sf === 'low'
                      ? `⚠️ ${t.lowStock}`
                      : `⛔ ${t.outOfStock}`}
              </button>
            ))}
          </div>
        </div>

        {/* Popular Size Gap Alerts Banner */}
        {popularGapAlerts.length > 0 && (
          <div
            style={{
              marginTop: '0.65rem',
              padding: '0.65rem 0.85rem',
              background: '#fff7ed',
              border: '1.5px solid #fb923c',
              borderRadius: '10px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.5rem'
            }}
          >
            <div>
              <div style={{ fontWeight: 900, fontSize: '0.86rem', color: '#9a3412' }}>
                🔥 {isAr ? `تنبيه ذكي: نفاد مقاسات شائعة في ${popularGapAlerts.length} موديل رغم توفر باقي المقاسات!` : `Smart Alert: Popular sizes out of stock in ${popularGapAlerts.length} model(s)!`}
              </div>
              <div style={{ fontSize: '0.77rem', color: '#7c2d12', marginTop: '2px' }}>
                {popularGapAlerts
                  .slice(0, 4)
                  .map(
                    (g) =>
                      `${g.product.name} (${g.missingVariants.map((mv) => `${mv.color}/${mv.size}`).join('، ')})`
                  )
                  .join(' • ')}
              </div>
            </div>
            {isManager && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ background: '#ea580c', borderColor: '#c2410c', fontWeight: 800 }}
                onClick={() => {
                  const gapLines: PosQuickReorderLine[] = popularGapAlerts.flatMap((g) =>
                    g.missingVariants.map((mv) => ({
                      variant_id: mv.id,
                      quantity: Math.max(6, mv.min_stock_alert * 3),
                      unit_cost: mv.cost_price
                    }))
                  );
                  onQuickReorder(gapLines);
                }}
              >
                🚚 {isAr ? 'طلب المقاسات الناقصة فوراً من المورد' : 'Reorder Missing Sizes Now'}
              </button>
            )}
          </div>
        )}

        {msg && (
          <div
            style={{
              marginTop: '0.6rem',
              padding: '0.5rem 0.75rem',
              borderRadius: '8px',
              fontSize: '0.82rem',
              fontWeight: 700,
              background: msg.type === 'ok' ? '#ecfdf5' : '#fef2f2',
              color: msg.type === 'ok' ? '#047857' : '#b91c1c'
            }}
          >
            {msg.text}
          </div>
        )}
      </div>

      {/* SIZE-COLOR MATRIX VIEW */}
      {viewMode === 'matrix' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '0.8rem' }}>
          {filteredProducts.length === 0 ? (
            <div className="card" style={{ padding: '2rem', textAlign: 'center', color: '#64748b' }}>
              {t.noData}
            </div>
          ) : (
            filteredProducts.map((p) => {
              const colors = Array.from(new Set(p.variants.map((v) => v.color || '-')));
              const sizes = Array.from(new Set(p.variants.map((v) => v.size || '-')));
              const hasGap = popularGapProductIds.has(p.id);
              const modelReorderLines: PosQuickReorderLine[] = p.variants
                .filter((v) => v.stock_qty <= v.min_stock_alert)
                .map((v) => ({
                  variant_id: v.id,
                  quantity: Math.max(4, v.min_stock_alert * 3 - v.stock_qty),
                  unit_cost: v.cost_price
                }));

              return (
                <div
                  key={p.id}
                  className="card"
                  style={{
                    padding: '0.8rem',
                    marginBottom: 0,
                    border: hasGap ? '1.5px solid #fb923c' : '1px solid #e2e8f0'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', marginBottom: '0.55rem' }}>
                    <div>
                      <div style={{ fontWeight: 900, fontSize: '0.92rem', color: '#0f172a' }}>
                        {isAr ? p.name : p.name_en || p.name}{' '}
                        {hasGap && (
                          <span style={{ background: '#ffedd5', color: '#c2410c', fontSize: '0.7rem', padding: '2px 7px', borderRadius: '10px', fontWeight: 900 }}>
                            🔥 {isAr ? 'المقاس الشائع نفد' : 'Popular Size Out'}
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                        {p.category} • {p.model_code} {p.brand ? `• ${p.brand}` : ''} • {isAr ? 'الإجمالي:' : 'Total:'} <b>{p.total_stock || 0}</b>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                      {isManager && modelReorderLines.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ fontSize: '0.72rem', padding: '2px 7px', background: '#fff7ed', borderColor: '#fdba74', color: '#c2410c', fontWeight: 800 }}
                          onClick={() => onQuickReorder(modelReorderLines)}
                        >
                          🚚 {isAr ? 'إعادة طلب' : 'Reorder'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ fontSize: '0.72rem', padding: '2px 7px', color: '#0369a1' }}
                        onClick={() =>
                          setBarcodeModalItems(
                            p.variants.map((v) => ({
                              variant_id: v.id,
                              product_name: isAr ? p.name : p.name_en || p.name,
                              model_code: p.model_code,
                              color: v.color,
                              size: v.size,
                              sku: v.sku,
                              barcode: v.barcode,
                              sale_price: v.sale_price,
                              discount_percent: v.discount_percent,
                              stock_qty: v.stock_qty
                            }))
                          )
                        }
                      >
                        🏷️
                      </button>
                      {isManager && (
                        <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem', padding: '2px 7px' }} onClick={() => openEditModal(p)}>
                          ✏️
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="table-responsive">
                    <table className="custom-table" style={{ fontSize: '0.8rem' }}>
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'center', background: '#f8fafc' }}>{t.color} \ {t.size}</th>
                          {sizes.map((sz) => {
                            const isPop = popularSet.has(sz.trim().toUpperCase());
                            return (
                              <th key={sz} style={{ textAlign: 'center', background: isPop ? '#eff6ff' : '#f8fafc', color: isPop ? '#1d4ed8' : '#334155' }}>
                                {sz} {isPop ? '★' : ''}
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {colors.map((clr) => (
                          <tr key={clr}>
                            <td style={{ fontWeight: 800, background: '#f8fafc', whiteSpace: 'nowrap' }}>{clr}</td>
                            {sizes.map((sz) => {
                              const v = p.variants.find((x) => (x.color || '-') === clr && (x.size || '-') === sz);
                              if (!v) {
                                return (
                                  <td key={sz} style={{ textAlign: 'center', color: '#cbd5e1', background: '#fafafa' }}>
                                    —
                                  </td>
                                );
                              }
                              const out = v.stock_qty <= 0;
                              const low = !out && v.stock_qty <= v.min_stock_alert;
                              const isPopOut = out && popularSet.has(sz.trim().toUpperCase());
                              return (
                                <td
                                  key={sz}
                                  onClick={() => {
                                    if (isManager) {
                                      setAdjustVariant({ ...v, product_name: p.name });
                                      setAdjustMode('delta');
                                      setAdjustQty('');
                                      setAdjustNotes('');
                                    }
                                  }}
                                  title={`${v.sku} | ${fmt(v.sale_price)} ${currencySymbol}${isManager ? ' (انقر للجرد السريع)' : ''}`}
                                  style={{
                                    textAlign: 'center',
                                    fontWeight: 900,
                                    cursor: isManager ? 'pointer' : 'default',
                                    background: isPopOut ? '#fecaca' : out ? '#fee2e2' : low ? '#fef3c7' : '#dcfce7',
                                    color: out ? '#991b1b' : low ? '#b45309' : '#15803d',
                                    border: isPopOut ? '2px solid #dc2626' : undefined
                                  }}
                                >
                                  <div>{v.stock_qty}</div>
                                  <div style={{ fontSize: '0.67rem', fontWeight: 700, opacity: 0.85 }}>{fmt(v.sale_price)}</div>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Products & Variants Detailed Table */}
      {viewMode === 'table' && (
      <div className="card" style={{ padding: '0.85rem', marginBottom: 0 }}>
        <div className="table-responsive">
          <table className="custom-table">
            <thead>
              <tr>
                <th style={{ width: '34px', textAlign: 'center' }}>🏷️</th>
                <th>{t.productName} / {t.modelCode}</th>
                <th>{t.category}</th>
                <th>{t.color} / {t.size}</th>
                <th>{t.sku} / {t.barcode}</th>
                {isManager && <th style={{ textAlign: 'center' }}>{t.costPrice}</th>}
                <th style={{ textAlign: 'center' }}>{t.salePrice}</th>
                <th style={{ textAlign: 'center' }}>{t.stockQty}</th>
                <th style={{ textAlign: 'center' }}>{t.actions}</th>
              </tr>
            </thead>
            <tbody>
              {filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={isManager ? 9 : 8} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                    {t.noData}
                  </td>
                </tr>
              ) : (
                filteredProducts.flatMap((p) =>
                  p.variants.map((v, idx) => {
                    const out = v.stock_qty <= 0;
                    const low = !out && v.stock_qty <= v.min_stock_alert;
                    return (
                      <tr key={v.id}>
                        <td style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            checked={Boolean(selectedVariantIds[v.id])}
                            onChange={(e) =>
                              setSelectedVariantIds((prev) => ({ ...prev, [v.id]: e.target.checked }))
                            }
                            title={isAr ? 'تحديد للطباعة المجمّعة للباركود' : 'Select for batch barcode print'}
                          />
                        </td>
                        {idx === 0 && (
                          <td rowSpan={p.variants.length} style={{ verticalAlign: 'top', background: '#f8fafc', fontWeight: 800 }}>
                            <div>{isAr ? p.name : p.name_en || p.name}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: 600 }}>
                              {p.model_code} {p.brand ? `• ${p.brand}` : ''} {p.fabric ? `• ${p.fabric}` : ''}
                            </div>
                            {isManager && (
                              <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.45rem' }}>
                                <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem', padding: '2px 8px' }} onClick={() => openEditModal(p)}>
                                  ✏️ {t.edit}
                                </button>
                                <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.72rem', padding: '2px 8px', color: '#dc2626' }} onClick={() => handleDeleteProduct(p)}>
                                  🗑️
                                </button>
                              </div>
                            )}
                          </td>
                        )}
                        {idx === 0 && (
                          <td rowSpan={p.variants.length} style={{ verticalAlign: 'top', fontWeight: 700, color: '#334155' }}>
                            {p.category}
                          </td>
                        )}
                        <td style={{ fontWeight: 700 }}>
                          <span style={{ color: '#0f172a' }}>{v.color}</span> /{' '}
                          <span style={{ color: '#1d4ed8', fontWeight: 800 }}>{v.size}</span>
                        </td>
                        <td style={{ fontSize: '0.78rem', fontFamily: 'monospace', color: '#475569' }}>
                          <div>{v.sku}</div>
                          <div style={{ color: '#94a3b8' }}>{v.barcode}</div>
                        </td>
                        {isManager && (
                          <td style={{ textAlign: 'center', fontWeight: 700, color: '#475569' }}>
                            {fmt(v.cost_price)} {currencySymbol}
                          </td>
                        )}
                        <td style={{ textAlign: 'center', fontWeight: 800, color: '#059669' }}>
                          {fmt(v.sale_price)} {currencySymbol}
                          {v.discount_percent > 0 && (
                            <span style={{ display: 'block', fontSize: '0.7rem', color: '#dc2626' }}>
                              -{v.discount_percent}%
                            </span>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '3px 10px',
                              borderRadius: '14px',
                              fontWeight: 900,
                              fontSize: '0.82rem',
                              background: out ? '#fee2e2' : low ? '#fef3c7' : '#dcfce7',
                              color: out ? '#b91c1c' : low ? '#b45309' : '#15803d'
                            }}
                          >
                            {v.stock_qty}
                          </span>
                        </td>
                        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: '4px', alignItems: 'center' }}>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              style={{ fontSize: '0.73rem', padding: '3px 7px', background: '#f0f9ff', borderColor: '#bae6fd', color: '#0369a1', fontWeight: 700 }}
                              onClick={() =>
                                setBarcodeModalItems([
                                  {
                                    variant_id: v.id,
                                    product_name: isAr ? p.name : p.name_en || p.name,
                                    model_code: p.model_code,
                                    color: v.color,
                                    size: v.size,
                                    sku: v.sku,
                                    barcode: v.barcode,
                                    sale_price: v.sale_price,
                                    discount_percent: v.discount_percent,
                                    stock_qty: v.stock_qty
                                  }
                                ])
                              }
                            >
                              🏷️ {t.printBarcode}
                            </button>
                            {isManager && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ fontSize: '0.73rem', padding: '3px 7px' }}
                                onClick={() => {
                                  setAdjustVariant({ ...v, product_name: p.name });
                                  setAdjustMode('delta');
                                  setAdjustQty('');
                                  setAdjustNotes('');
                                }}
                              >
                                ⚖️ {t.adjustStockBtn}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Add / Edit Product + Variants Modal */}
      {modalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.55)',
            zIndex: 9998,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
          onClick={() => setModalOpen(false)}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: '14px',
              width: '920px',
              maxWidth: '96vw',
              maxHeight: '92vh',
              overflowY: 'auto',
              padding: '1.1rem',
              boxShadow: '0 24px 60px rgba(15,23,42,0.3)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
              <h3 style={{ margin: 0, fontWeight: 900, color: '#0f172a' }}>
                {editingId ? (isAr ? '✏️ تعديل المنتج ومتغيراته' : '✏️ Edit Product & Variants') : t.addProductBtn}
              </h3>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setModalOpen(false)}>✕</button>
            </div>

            <form onSubmit={handleSaveProduct}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '0.6rem', marginBottom: '0.85rem' }}>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.productName} *</label>
                  <input type="text" className="form-input" required value={name} onChange={(e) => setName(e.target.value)} style={{ width: '100%' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.productNameEn}</label>
                  <input type="text" className="form-input" value={nameEn} onChange={(e) => setNameEn(e.target.value)} style={{ width: '100%' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.modelCode}</label>
                  <input type="text" className="form-input" value={modelCode} onChange={(e) => setModelCode(e.target.value)} placeholder="SH-101" style={{ width: '100%' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.category}</label>
                  <input type="text" className="form-input" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="قمصان رجالي" style={{ width: '100%' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.brand}</label>
                  <input type="text" className="form-input" value={brand} onChange={(e) => setBrand(e.target.value)} style={{ width: '100%' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.season}</label>
                  <input type="text" className="form-input" value={season} onChange={(e) => setSeason(e.target.value)} style={{ width: '100%' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>{t.fabric}</label>
                  <input type="text" className="form-input" value={fabric} onChange={(e) => setFabric(e.target.value)} style={{ width: '100%' }} />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
                <div style={{ fontWeight: 800, fontSize: '0.9rem', color: '#1e3a8a' }}>{t.variantsTitle}</div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setVariantsDraft((prev) => [...prev, EMPTY_VARIANT()])}
                >
                  {t.addVariantRow}
                </button>
              </div>

              <div className="table-responsive" style={{ marginBottom: '0.9rem' }}>
                <table className="custom-table">
                  <thead>
                    <tr>
                      <th>{t.color}</th>
                      <th>{t.size}</th>
                      <th>{t.sku}</th>
                      <th>{t.barcode}</th>
                      <th>{t.costPrice}</th>
                      <th>{t.salePrice}</th>
                      <th>{t.discountPct}</th>
                      <th>{t.stockQty}</th>
                      <th>{t.minAlert}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {variantsDraft.map((vd, i) => (
                      <tr key={i}>
                        <td>
                          <input type="text" className="table-input" placeholder="أسود" value={vd.color} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, color: e.target.value } : x)))} />
                        </td>
                        <td>
                          <input type="text" className="table-input" placeholder="M / 34" style={{ width: '64px' }} value={vd.size} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, size: e.target.value } : x)))} />
                        </td>
                        <td>
                          <input type="text" className="table-input" placeholder="Auto" style={{ width: '95px' }} value={vd.sku} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, sku: e.target.value } : x)))} />
                        </td>
                        <td>
                          <input type="text" className="table-input" placeholder="Auto" style={{ width: '115px' }} value={vd.barcode} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, barcode: e.target.value } : x)))} />
                        </td>
                        <td>
                          <input type="number" step="any" min="0" className="table-input" style={{ width: '72px' }} value={vd.cost_price} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, cost_price: e.target.value } : x)))} />
                        </td>
                        <td>
                          <input type="number" step="any" min="0" className="table-input" style={{ width: '72px' }} value={vd.sale_price} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, sale_price: e.target.value } : x)))} />
                        </td>
                        <td>
                          <input type="number" step="any" min="0" max="100" className="table-input" style={{ width: '55px' }} value={vd.discount_percent} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, discount_percent: e.target.value } : x)))} />
                        </td>
                        <td>
                          <input type="number" min="0" className="table-input" style={{ width: '60px' }} value={vd.stock_qty} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, stock_qty: e.target.value } : x)))} />
                        </td>
                        <td>
                          <input type="number" min="0" className="table-input" style={{ width: '55px' }} value={vd.min_stock_alert} onChange={(e) => setVariantsDraft((p) => p.map((x, idx) => (idx === i ? { ...x, min_stock_alert: e.target.value } : x)))} />
                        </td>
                        <td>
                          {variantsDraft.length > 1 && !vd.id && (
                            <button type="button" onClick={() => setVariantsDraft((p) => p.filter((_, idx) => idx !== i))} style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 900 }}>
                              ✕
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setModalOpen(false)}>
                  {t.cancel}
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving} style={{ fontWeight: 800 }}>
                  {saving ? t.processing : `💾 ${t.save}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock Audit / Adjustment Modal */}
      {adjustVariant && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.55)',
            zIndex: 9998,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
          onClick={() => setAdjustVariant(null)}
        >
          <div
            style={{ background: '#fff', borderRadius: '12px', width: '420px', maxWidth: '94vw', padding: '1rem' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 0.65rem', fontWeight: 900 }}>
              ⚖️ {t.adjustStockBtn}
            </h3>
            <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#334155', marginBottom: '0.75rem' }}>
              {adjustVariant.product_name} ({adjustVariant.color} / {adjustVariant.size}) —{' '}
              <span style={{ color: '#1d4ed8' }}>{isAr ? 'الرصيد الحالي:' : 'Current:'} {adjustVariant.stock_qty}</span>
            </div>
            <form onSubmit={handleQuickAdjustSubmit} style={{ display: 'grid', gap: '0.6rem' }}>
              <select
                className="form-input"
                value={adjustMode}
                onChange={(e) => setAdjustMode(e.target.value as 'set' | 'delta')}
              >
                <option value="delta">{isAr ? 'إضافة / خصم كمية (مثال: +5 أو -2)' : 'Add / Subtract Delta (+5 or -2)'}</option>
                <option value="set">{isAr ? 'تحديد الرصيد الفعلي بعد الجرد' : 'Set Exact Counted Stock'}</option>
              </select>
              <input
                type="number"
                required
                className="form-input"
                placeholder={adjustMode === 'delta' ? '+5 / -2' : String(adjustVariant.stock_qty)}
                value={adjustQty}
                onChange={(e) => setAdjustQty(e.target.value)}
              />
              <input
                type="text"
                className="form-input"
                placeholder={isAr ? 'ملاحظات الجرد (مثال: جرد شهري / تالف)' : 'Audit note'}
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAdjustVariant(null)}>
                  {t.cancel}
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={adjustSaving}>
                  {adjustSaving ? t.processing : t.save}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Barcode Labels 40x25mm Print Modal */}
      {barcodeModalItems.length > 0 && (
        <PosBarcodeLabelModal
          items={barcodeModalItems}
          lang={lang}
          companyName={companyName}
          currencySymbol={currencySymbol}
          onClose={() => setBarcodeModalItems([])}
        />
      )}
    </div>
  );
}
