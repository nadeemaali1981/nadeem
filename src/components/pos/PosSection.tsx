'use client';
import React, { memo, useState, useEffect, useCallback } from 'react';
import { BRANCH_CHANGED_EVENT } from '@/lib/branchClient';
import { getPosText } from '@/lib/posI18n';
import type {
  PosCustomer,
  PosFrequentReturnAlert,
  PosLang,
  PosProduct,
  PosQuickReorderLine,
  PosSale,
  PosSettings,
  PosSubTab,
  PosSupplierOption
} from '@/lib/posTypes';
import PosCheckoutTab from './PosCheckoutTab';
import PosInventoryTab from './PosInventoryTab';
import PosStocktakeTab from './PosStocktakeTab';
import PosReturnsTab from './PosReturnsTab';
import PosPurchasesTab from './PosPurchasesTab';
import PosCustomersTab from './PosCustomersTab';
import PosShiftClosingTab from './PosShiftClosingTab';
import PosPartnersTab from './PosPartnersTab';
import PosDashboardTab from './PosDashboardTab';
import PosReceiptModal from './PosReceiptModal';

const DEFAULT_SETTINGS: PosSettings = {
  return_policy_ar: 'يُسمح بالتبديل خلال 14 يوماً والاسترجاع خلال 7 أيام مع الفاتورة الأصلية وبقاء التاغ.',
  return_policy_en: 'Exchange within 14 days & return within 7 days with original receipt and tags.',
  receipt_footer_ar: 'شكراً لتسوقكم معنا ✨',
  receipt_footer_en: 'Thank you for shopping with us! ✨',
  default_tax_rate: 0,
  auto_sync_daily_journal: true,
  default_card_channel: 'sales_visa',
  store_phone: '',
  store_address: '',
  popular_sizes: ['M', 'L', 'XL', '32', '34', '36', '48', '50']
};

function PosWorkspaceContent() {
  const [lang, setLang] = useState<PosLang>('ar');
  const [activeSubTab, setActiveSubTab] = useState<PosSubTab>('checkout');
  const [loading, setLoading] = useState(false);
  const [seeding, setSeeding] = useState(false);

  const [isManager, setIsManager] = useState(true);
  const [companyName, setCompanyName] = useState('نديم للحسابات');
  const [currencySymbol, setCurrencySymbol] = useState('د.أ');
  const [settings, setSettings] = useState<PosSettings>(DEFAULT_SETTINGS);
  const [products, setProducts] = useState<PosProduct[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [customers, setCustomers] = useState<PosCustomer[]>([]);
  const [suppliers, setSuppliers] = useState<PosSupplierOption[]>([]);
  const [recentSales, setRecentSales] = useState<PosSale[]>([]);
  const [frequentReturnAlerts, setFrequentReturnAlerts] = useState<PosFrequentReturnAlert[]>([]);
  const [pendingReorderLines, setPendingReorderLines] = useState<PosQuickReorderLine[]>([]);

  const [receiptSale, setReceiptSale] = useState<PosSale | null>(null);
  const [lastSale, setLastSale] = useState<PosSale | null>(null);

  const t = getPosText(lang);
  const dir = lang === 'ar' ? 'rtl' : 'ltr';

  const loadBootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/pos/bootstrap', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data.success) {
        setIsManager(Boolean(data.is_manager));
        setCompanyName(data.company?.company_name || 'نديم للحسابات');
        setCurrencySymbol(data.company?.currency_symbol || 'د.أ');
        setSettings(data.settings || DEFAULT_SETTINGS);
        setProducts(Array.isArray(data.products) ? data.products : []);
        setCategories(Array.isArray(data.categories) ? data.categories : []);
        setCustomers(Array.isArray(data.customers) ? data.customers : []);
        setSuppliers(Array.isArray(data.suppliers) ? data.suppliers : []);
        const salesList = Array.isArray(data.recent_sales) ? data.recent_sales : [];
        setRecentSales(salesList);
        setFrequentReturnAlerts(Array.isArray(data.frequent_return_alerts) ? data.frequent_return_alerts : []);
        if (salesList.length > 0 && !lastSale) {
          setLastSale(salesList[0]);
        }
      }
    } catch (err) {
      console.error('POS bootstrap error:', err);
    } finally {
      setLoading(false);
    }
  }, [lastSale]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as any).loadPosTab = loadBootstrap;
    const onBranchChanged = () => {
      setProducts([]);
      setRecentSales([]);
      setLastSale(null);
      loadBootstrap();
    };
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
    return () => {
      window.removeEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
    };
  }, [loadBootstrap]);

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const res = await fetch('/api/pos/seed', { method: 'POST' });
      if (res.ok) {
        await loadBootstrap();
      }
    } finally {
      setSeeding(false);
    }
  };

  const handleSaleCompleted = async (sale: PosSale) => {
    setLastSale(sale);
    setReceiptSale(sale);
    await loadBootstrap();
    // Refresh Daily Journal in background if mounted
    if (sale.synced_to_daily && typeof (window as any).reloadDailyJournalForBranch === 'function') {
      try {
        (window as any).reloadDailyJournalForBranch();
      } catch {}
    }
  };

  const lowStockAlertCount = products.reduce(
    (acc, p) => acc + p.variants.filter((v) => v.stock_qty <= v.min_stock_alert).length,
    0
  );

  const handleQuickReorder = (lines: PosQuickReorderLine[]) => {
    if (!isManager || !lines || lines.length === 0) return;
    setPendingReorderLines(lines);
    setActiveSubTab('purchases');
  };

  const subTabs: Array<{ key: PosSubTab; icon: string; label: string; badge?: number; managerOnly?: boolean }> = [
    { key: 'checkout', icon: '🖥️', label: t.tabCheckout },
    { key: 'inventory', icon: '👕', label: t.tabInventory, badge: lowStockAlertCount > 0 ? lowStockAlertCount : undefined },
    { key: 'stocktake', icon: '📋', label: t.tabStocktake, managerOnly: !isManager },
    { key: 'returns', icon: '🔄', label: t.tabReturns, badge: frequentReturnAlerts.length > 0 ? frequentReturnAlerts.length : undefined },
    { key: 'purchases', icon: '🚚', label: t.tabPurchases, managerOnly: !isManager },
    { key: 'customers', icon: '👥', label: t.tabCustomers },
    { key: 'shift', icon: '🧾', label: t.tabShift },
    { key: 'partners', icon: '🤝', label: t.tabPartners, managerOnly: !isManager },
    { key: 'dashboard', icon: '📊', label: t.tabDashboard }
  ];

  return (
    <div dir={dir} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      {/* Top POS Module Header */}
      <div
        className="card"
        style={{
          padding: '0.85rem 1.05rem',
          marginBottom: 0,
          background: 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%)',
          color: '#ffffff',
          border: 'none'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '1.25rem', fontWeight: 900 }}>🛍️ {t.appTitle}</span>
              <span
                style={{
                  fontSize: '0.74rem',
                  fontWeight: 800,
                  padding: '2px 10px',
                  borderRadius: '20px',
                  background: isManager ? 'rgba(250, 204, 21, 0.2)' : 'rgba(16, 185, 129, 0.2)',
                  color: isManager ? '#fde047' : '#6ee7b7',
                  border: `1px solid ${isManager ? 'rgba(250, 204, 21, 0.4)' : 'rgba(16, 185, 129, 0.4)'}`
                }}
              >
                {isManager ? `👑 ${t.roleManager}` : `🧾 ${t.roleCashier}`}
              </span>
              {settings.auto_sync_daily_journal && (
                <span
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    padding: '2px 9px',
                    borderRadius: '20px',
                    background: 'rgba(56, 189, 248, 0.18)',
                    color: '#bae6fd'
                  }}
                >
                  🔗 {t.syncedBadge}
                </span>
              )}
            </div>
            <div style={{ fontSize: '0.8rem', color: '#cbd5e1', marginTop: '3px' }}>{t.appSubtitle}</div>
          </div>

          <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setLang((l) => (l === 'ar' ? 'en' : 'ar'))}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid rgba(255,255,255,0.3)',
                background: 'rgba(255,255,255,0.12)',
                color: '#ffffff',
                fontWeight: 800,
                fontSize: '0.8rem',
                cursor: 'pointer'
              }}
            >
              🌐 {t.langToggle}
            </button>
            <button
              type="button"
              onClick={loadBootstrap}
              disabled={loading}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid rgba(255,255,255,0.3)',
                background: 'rgba(255,255,255,0.12)',
                color: '#ffffff',
                fontWeight: 800,
                fontSize: '0.8rem',
                cursor: 'pointer'
              }}
            >
              🔄 {loading ? '...' : lang === 'ar' ? 'تحديث' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* Sub-Navigation Pills */}
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginTop: '0.8rem' }}>
          {subTabs
            .filter((st) => !st.managerOnly)
            .map((st) => {
              const active = activeSubTab === st.key;
              return (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => setActiveSubTab(st.key)}
                  style={{
                    padding: '7px 14px',
                    borderRadius: '9px',
                    border: 'none',
                    background: active ? '#ffffff' : 'rgba(255,255,255,0.12)',
                    color: active ? '#1e3a8a' : '#e2e8f0',
                    fontWeight: 800,
                    fontSize: '0.84rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    transition: 'all 0.15s'
                  }}
                >
                  <span>{st.icon}</span>
                  <span>{st.label}</span>
                  {st.badge !== undefined && (
                    <span
                      style={{
                        background: '#ef4444',
                        color: '#fff',
                        borderRadius: '12px',
                        padding: '0 6px',
                        fontSize: '0.7rem',
                        fontWeight: 900
                      }}
                    >
                      {st.badge}
                    </span>
                  )}
                </button>
              );
            })}
        </div>
      </div>

      {/* Active Sub-Tab Body */}
      {activeSubTab === 'checkout' && (
        <PosCheckoutTab
          lang={lang}
          products={products}
          categories={categories}
          customers={customers}
          settings={settings}
          currencySymbol={currencySymbol}
          lastSale={lastSale}
          onSaleCompleted={handleSaleCompleted}
          onCustomerCreated={(cust) => setCustomers((prev) => [cust, ...prev])}
          onOpenReceipt={(sale) => setReceiptSale(sale)}
          onSeedDemo={handleSeedDemo}
          seeding={seeding}
        />
      )}

      {activeSubTab === 'inventory' && (
        <PosInventoryTab
          lang={lang}
          isManager={isManager}
          products={products}
          categories={categories}
          settings={settings}
          companyName={companyName}
          currencySymbol={currencySymbol}
          onRefresh={loadBootstrap}
          onSeedDemo={handleSeedDemo}
          onQuickReorder={handleQuickReorder}
          seeding={seeding}
        />
      )}

      {activeSubTab === 'stocktake' && isManager && (
        <PosStocktakeTab
          lang={lang}
          products={products}
          categories={categories}
          currencySymbol={currencySymbol}
          onStockCommitted={loadBootstrap}
        />
      )}

      {activeSubTab === 'returns' && (
        <PosReturnsTab
          lang={lang}
          products={products}
          recentSales={recentSales}
          frequentReturnAlerts={frequentReturnAlerts}
          settings={settings}
          currencySymbol={currencySymbol}
          onReturnProcessed={loadBootstrap}
          onOpenReceipt={(sale) => setReceiptSale(sale)}
        />
      )}

      {activeSubTab === 'purchases' && (
        <PosPurchasesTab
          lang={lang}
          isManager={isManager}
          products={products}
          suppliers={suppliers}
          currencySymbol={currencySymbol}
          prefillLines={pendingReorderLines}
          onPrefillConsumed={() => setPendingReorderLines([])}
          onStockUpdated={loadBootstrap}
        />
      )}

      {activeSubTab === 'customers' && (
        <PosCustomersTab
          lang={lang}
          customers={customers}
          currencySymbol={currencySymbol}
          onCustomerCreated={(cust) => setCustomers((prev) => [cust, ...prev])}
          onOpenReceipt={(sale) => setReceiptSale(sale)}
        />
      )}

      {activeSubTab === 'shift' && (
        <PosShiftClosingTab
          lang={lang}
          companyName={companyName}
          currencySymbol={currencySymbol}
        />
      )}

      {activeSubTab === 'partners' && isManager && (
        <PosPartnersTab
          lang={lang}
          currencySymbol={currencySymbol}
        />
      )}

      {activeSubTab === 'dashboard' && (
        <PosDashboardTab
          lang={lang}
          isManager={isManager}
          currencySymbol={currencySymbol}
          settings={settings}
          onSettingsSaved={(next) => setSettings(next)}
          onQuickReorder={handleQuickReorder}
          onGoLiveResetComplete={loadBootstrap}
        />
      )}

      {/* Thermal 80mm / A4 Receipt Print Modal */}
      <PosReceiptModal
        sale={receiptSale}
        lang={lang}
        companyName={companyName}
        currencySymbol={currencySymbol}
        settings={settings}
        onClose={() => setReceiptSale(null)}
      />
    </div>
  );
}

// Memoized outer shell so switchTab()'s imperative display toggle is never overwritten by React re-renders
const PosSection = memo(function PosSection() {
  return (
    <div id="tabPosView" className="module-view" style={{ display: 'none' }}>
      <PosWorkspaceContent />
    </div>
  );
});

export default PosSection;
