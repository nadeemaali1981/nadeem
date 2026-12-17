// @ts-nocheck
import type { Hono } from 'hono';
import db from './db';
import * as posDb from './posDb';

function canViewCostsAndAdminPos(user: any): boolean {
  if (!user) return false;
  if (user.role === 'owner' || user.role === 'accountant') return true;
  if (user.role === 'cashier') return false;
  // Custom / other roles: allow cost & admin views if they have profit-loss or suppliers or settings access
  const pages: string[] = Array.isArray(user.permissions?.pages) ? user.permissions.pages : [];
  return pages.includes('profit-loss') || pages.includes('suppliers') || pages.includes('settings');
}

export function registerPosRoutes(app: Hono) {
  // 1. Bootstrap (Products, Customers, Suppliers, Settings, Role flags)
  app.get('/api/pos/bootstrap', async (c) => {
    try {
      const user = c.get('erpUser');
      const isManager = canViewCostsAndAdminPos(user);
      const hideCost = !isManager;

      const [products, customers, suppliersRaw, settings, companySettings, recentSales, frequentReturnAlerts] = await Promise.all([
        posDb.getPosProducts({ hideCost }),
        posDb.getPosCustomers(),
        db.getSuppliersList().catch(() => []),
        posDb.getPosSettings(),
        db.getCompanySettings().catch(() => ({ company_name: 'نديم للحسابات', currency_symbol: 'د.أ' })),
        posDb.getPosSalesList({ limit: 15, hideCost }),
        posDb.getFrequentReturnAlerts().catch(() => [])
      ]);

      const categories = Array.from(
        new Set(products.map((p) => String(p.category || '').trim()).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b, 'ar'));

      const suppliers = Array.isArray(suppliersRaw)
        ? suppliersRaw.map((s: any) => ({ id: s.id ? Number(s.id) : null, name: String(s.name || '').trim() })).filter((s: any) => s.name)
        : [];

      return c.json({
        success: true,
        is_manager: isManager,
        role: user?.role || 'cashier',
        user_name: user?.full_name || user?.username || '',
        company: companySettings,
        settings,
        categories,
        products,
        customers,
        suppliers,
        recent_sales: recentSales,
        frequent_return_alerts: frequentReturnAlerts
      });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تحميل بيانات نظام نقاط البيع' }, 500);
    }
  });

  // 2. Seed Clothing Store Demo Data
  app.post('/api/pos/seed', async (c) => {
    try {
      const user = c.get('erpUser');
      const result = await posDb.seedPosSampleData(user?.full_name || user?.username || 'النظام');
      return c.json({ success: true, ...result });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تحميل البيانات التجريبية' }, 500);
    }
  });

  // 3. Products & Variants CRUD
  app.get('/api/pos/products', async (c) => {
    try {
      const user = c.get('erpUser');
      const hideCost = !canViewCostsAndAdminPos(user);
      const search = c.req.query('q') || '';
      const category = c.req.query('category') || 'all';
      const products = await posDb.getPosProducts({ hideCost, search, category });
      return c.json({ success: true, products });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب المنتجات' }, 500);
    }
  });

  app.get('/api/pos/lookup', async (c) => {
    try {
      const user = c.get('erpUser');
      const hideCost = !canViewCostsAndAdminPos(user);
      const q = c.req.query('q') || '';
      const variants = await posDb.lookupPosVariantByQuery(q, hideCost);
      return c.json({ success: true, variants });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر البحث في الأصناف' }, 500);
    }
  });

  app.post('/api/pos/products', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ إضافة المنتجات وتحديد التكاليف متاحة للإدارة فقط' }, 403);
      }
      const body = await c.req.json();
      const product = await posDb.createPosProduct(body, user?.full_name || user?.username || 'النظام');
      return c.json({ success: true, product }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حفظ المنتج' }, 400);
    }
  });

  app.put('/api/pos/products/:id', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ تعديل المنتجات والتكاليف متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      const body = await c.req.json();
      const product = await posDb.updatePosProduct(id, body, user?.full_name || user?.username || 'النظام');
      return c.json({ success: true, product });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تحديث المنتج' }, 400);
    }
  });

  app.delete('/api/pos/products/:id', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ حذف المنتجات متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      await posDb.deletePosProduct(id);
      return c.json({ success: true });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حذف المنتج' }, 400);
    }
  });

  app.delete('/api/pos/variants/:id', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ حذف المتغيرات متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      await posDb.deletePosVariant(id);
      return c.json({ success: true });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حذف المتغير' }, 400);
    }
  });

  // 4. POS Checkout & Sales History
  app.post('/api/pos/sales', async (c) => {
    try {
      const user = c.get('erpUser');
      const body = await c.req.json();
      const sale = await posDb.createPosSale(body, user);
      const hideCost = !canViewCostsAndAdminPos(user);
      if (hideCost) {
        sale.total_cost = 0;
        sale.gross_profit = 0;
        sale.items = sale.items.map((it) => ({ ...it, unit_cost: 0, line_profit: 0 }));
      }
      return c.json({ success: true, sale }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر إتمام عملية البيع' }, 400);
    }
  });

  app.get('/api/pos/sales', async (c) => {
    try {
      const user = c.get('erpUser');
      const hideCost = !canViewCostsAndAdminPos(user);
      const from = c.req.query('from') || '';
      const to = c.req.query('to') || '';
      const limit = parseInt(c.req.query('limit') || '50', 10);
      const customerId = c.req.query('customer_id') ? parseInt(c.req.query('customer_id')!, 10) : undefined;
      const sales = await posDb.getPosSalesList({ from, to, limit, customerId, hideCost });
      return c.json({ success: true, sales });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب الفواتير' }, 500);
    }
  });

  app.get('/api/pos/sales/by-number/:invoiceNumber', async (c) => {
    try {
      const user = c.get('erpUser');
      const hideCost = !canViewCostsAndAdminPos(user);
      const invoiceNumber = decodeURIComponent(c.req.param('invoiceNumber') || '').trim();
      const sale = await posDb.getPosSaleByNumber(invoiceNumber, hideCost);
      if (!sale) {
        return c.json({ success: false, error: 'لم يتم العثور على فاتورة بهذا الرقم' }, 404);
      }
      return c.json({ success: true, sale });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر البحث عن الفاتورة' }, 500);
    }
  });

  // 5. Returns & Exchanges (Allowed for Cashier & Manager)
  app.get('/api/pos/returns', async (c) => {
    try {
      const limit = parseInt(c.req.query('limit') || '50', 10);
      const returns = await posDb.getPosReturnsList(limit);
      return c.json({ success: true, returns });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب سجل المرتجعات' }, 500);
    }
  });

  app.post('/api/pos/returns', async (c) => {
    try {
      const user = c.get('erpUser');
      const body = await c.req.json();
      const record = await posDb.createPosReturnOrExchange(body, user);
      return c.json({ success: true, record }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تنفيذ المرتجع / التبديل' }, 400);
    }
  });

  // 6. Stock Movements, Manual Audit Adjustments & Supplier Purchases
  app.get('/api/pos/stock-movements', async (c) => {
    try {
      const user = c.get('erpUser');
      const hideCost = !canViewCostsAndAdminPos(user);
      const variantId = c.req.query('variant_id') ? parseInt(c.req.query('variant_id')!, 10) : undefined;
      const type = c.req.query('type') || 'all';
      const limit = parseInt(c.req.query('limit') || '100', 10);
      const movements = await posDb.getPosStockMovements({ variantId, type, limit, hideCost });
      return c.json({ success: true, movements });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب حركات المخزون' }, 500);
    }
  });

  app.post('/api/pos/stock-adjustment', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ جرد وتعديل المخزون متاح للإدارة فقط' }, 403);
      }
      const body = await c.req.json();
      const variant = await posDb.adjustPosVariantStock(body, user?.full_name || user?.username || 'مدير');
      return c.json({ success: true, variant });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تعديل المخزون' }, 400);
    }
  });

  app.post('/api/pos/purchases', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ توريد البضائع وتكاليف الموردين متاح للإدارة فقط' }, 403);
      }
      const body = await c.req.json();
      const result = await posDb.receivePosPurchaseFromSupplier(body, user?.full_name || user?.username || 'مدير');
      return c.json({ success: true, ...result }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر استلام فاتورة التوريد' }, 400);
    }
  });

  // 7. Customers (Reusing ERP contacts)
  app.get('/api/pos/customers', async (c) => {
    try {
      const q = c.req.query('q') || '';
      const customers = await posDb.getPosCustomers(q);
      return c.json({ success: true, customers });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب العملاء' }, 500);
    }
  });

  app.post('/api/pos/customers', async (c) => {
    try {
      const body = await c.req.json();
      const customer = await posDb.createPosCustomer(body);
      return c.json({ success: true, customer }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر إضافة العميل' }, 400);
    }
  });

  app.get('/api/pos/customers/:id/history', async (c) => {
    try {
      const user = c.get('erpUser');
      const hideCost = !canViewCostsAndAdminPos(user);
      const customerId = parseInt(c.req.param('id'), 10);
      const sales = await posDb.getPosSalesList({ customerId, limit: 100, hideCost });
      return c.json({ success: true, sales });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب سجل مشتريات العميل' }, 500);
    }
  });

  // 8. Dashboard & Reports
  app.get('/api/pos/dashboard', async (c) => {
    try {
      const user = c.get('erpUser');
      const hideCost = !canViewCostsAndAdminPos(user);
      const from = c.req.query('from') || '';
      const to = c.req.query('to') || '';
      const dashboard = await posDb.getPosDashboard({ from, to, hideCost });
      return c.json({ success: true, is_manager: !hideCost, dashboard });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تحميل لوحة التحكم' }, 500);
    }
  });

  // 9. POS Settings
  app.get('/api/pos/settings', async (c) => {
    try {
      const settings = await posDb.getPosSettings();
      return c.json({ success: true, settings });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب إعدادات POS' }, 500);
    }
  });

  app.put('/api/pos/settings', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ تعديل إعدادات الفاتورة متاح للإدارة فقط' }, 403);
      }
      const body = await c.req.json();
      const settings = await posDb.savePosSettings(body || {});
      return c.json({ success: true, settings });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حفظ إعدادات POS' }, 400);
    }
  });

  // 10. Profit-Share Partners & Quick Expenses (STRICT MANAGER-ONLY — 403 for Cashier!)
  app.get('/api/pos/partners/report', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ قسم الشركاء وحصص الأرباح محجوب عن الكاشير ومتاح للإدارة فقط' }, 403);
      }
      const from = c.req.query('from') || '';
      const to = c.req.query('to') || '';
      const report = await posDb.getPosProfitShareReport({ from, to });
      return c.json({ success: true, report });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تحميل تقرير الشركاء والأرباح' }, 500);
    }
  });

  app.post('/api/pos/partners', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ إدارة الشركاء متاحة للإدارة فقط' }, 403);
      }
      const body = await c.req.json();
      const partner = await posDb.createPosProfitPartner(body);
      return c.json({ success: true, partner }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر إضافة الشريك' }, 400);
    }
  });

  app.put('/api/pos/partners/:id', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ تعديل الشركاء متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      const body = await c.req.json();
      const partner = await posDb.updatePosProfitPartner(id, body);
      return c.json({ success: true, partner });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تعديل بيانات الشريك' }, 400);
    }
  });

  app.delete('/api/pos/partners/:id', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ حذف الشركاء متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      await posDb.deletePosProfitPartner(id);
      return c.json({ success: true });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حذف الشريك' }, 400);
    }
  });

  app.post('/api/pos/partners/payouts', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ تسجيل دفعات الشركاء متاح للإدارة فقط' }, 403);
      }
      const body = await c.req.json();
      const payout = await posDb.createPosPartnerPayout(body, user?.full_name || user?.username || 'المدير');
      return c.json({ success: true, payout }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تسجيل دفعة الشريك' }, 400);
    }
  });

  app.delete('/api/pos/partners/payouts/:id', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ حذف دفعات الشركاء متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      await posDb.deletePosPartnerPayout(id);
      return c.json({ success: true });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حذف الدفعة' }, 400);
    }
  });

  app.post('/api/pos/quick-expenses', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ إضافة مصاريف سريعة لتقرير الأرباح متاح للإدارة فقط' }, 403);
      }
      const body = await c.req.json();
      const expense = await posDb.createPosQuickExpense(body, user?.full_name || user?.username || 'المدير');
      return c.json({ success: true, expense }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر إضافة المصروف السريع' }, 400);
    }
  });

  app.delete('/api/pos/quick-expenses/:id', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ حذف المصروف متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      await posDb.deletePosQuickExpense(id);
      return c.json({ success: true });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حذف المصروف' }, 400);
    }
  });

  // 11. Shift Closing / Daily Z-Report (Cashier & Manager — zero cost/profit info)
  app.get('/api/pos/shift-summary', async (c) => {
    try {
      const date = c.req.query('date') || '';
      const result = await posDb.getPosShiftSummary(date);
      return c.json({ success: true, ...result });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب ملخص إغلاق الشفت' }, 500);
    }
  });

  app.post('/api/pos/shift-closings', async (c) => {
    try {
      const user = c.get('erpUser');
      const body = await c.req.json();
      const closing = await posDb.createPosShiftClosing(body, user);
      return c.json({ success: true, closing }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حفظ إغلاق الشفت' }, 400);
    }
  });

  // 12. Physical Stocktake / Inventory Audit (Manager-Only)
  app.get('/api/pos/stocktakes', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ جلسات جرد المخزون متاحة للإدارة فقط' }, 403);
      }
      const sessions = await posDb.listPosStocktakes(30);
      return c.json({ success: true, sessions });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب جلسات الجرد' }, 500);
    }
  });

  app.get('/api/pos/stocktakes/:id', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ جلسات جرد المخزون متاحة للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      const session = await posDb.getPosStocktakeById(id);
      if (!session) return c.json({ success: false, error: 'جلسة الجرد غير موجودة' }, 404);
      return c.json({ success: true, session });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر جلب تفاصيل الجرد' }, 500);
    }
  });

  app.post('/api/pos/stocktakes', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ بدء جلسة جرد متاح للإدارة فقط' }, 403);
      }
      const body = await c.req.json();
      const session = await posDb.createPosStocktakeSession(body || {}, user?.full_name || user?.username || 'المدير');
      return c.json({ success: true, session }, 201);
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر بدء جلسة الجرد' }, 400);
    }
  });

  app.put('/api/pos/stocktakes/:id/items', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ تعديل الجرد متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      const body = await c.req.json();
      const session = await posDb.updatePosStocktakeItems(id, Array.isArray(body?.items) ? body.items : [], body?.reason);
      return c.json({ success: true, session });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر حفظ الجرد' }, 400);
    }
  });

  app.post('/api/pos/stocktakes/:id/commit', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ اعتماد الجرد متاح للإدارة فقط' }, 403);
      }
      const id = parseInt(c.req.param('id'), 10);
      const body = await c.req.json().catch(() => ({}));
      const session = await posDb.commitPosStocktakeSession(
        id,
        body?.reason || 'تسوية جرد فعلي',
        user?.full_name || user?.username || 'المدير'
      );
      return c.json({ success: true, session });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر اعتماد الجرد' }, 400);
    }
  });

  // 13. Clean Reset for Go-Live (Strict Manager/Owner Guard + Double Confirmation)
  app.post('/api/pos/reset-go-live', async (c) => {
    try {
      const user = c.get('erpUser');
      if (!canViewCostsAndAdminPos(user)) {
        return c.json({ success: false, forbidden: true, error: '⛔ تصفير بيانات التجربة متاح للإدارة/المالك فقط' }, 403);
      }
      const body = await c.req.json();
      const result = await posDb.resetPosForGoLive(body || {});
      return c.json({ success: true, ...result });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || 'تعذر تنفيذ التصفير' }, 400);
    }
  });
}
