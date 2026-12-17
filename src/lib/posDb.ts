// @ts-nocheck
import db, { pool, initSchema, withTransaction, resolveBranchId } from './db';
import { getAmmanDateString } from './ammanTime';
import type {
  PosCardChannel,
  PosDashboardData,
  PosFrequentReturnAlert,
  PosPartnerPayout,
  PosProduct,
  PosProfitPartner,
  PosProfitShareReport,
  PosQuickExpense,
  PosReturnRecord,
  PosSale,
  PosSettings,
  PosShiftClosingRecord,
  PosShiftSummary,
  PosStockMovement,
  PosStocktakeItem,
  PosStocktakeSession,
  PosVariant
} from './posTypes';

const DAY_NAMES_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const VALID_CARD_CHANNELS: PosCardChannel[] = [
  'sales_visa',
  'sales_ittihad',
  'sales_ittihad_qr',
  'sales_cliq'
];

export const DEFAULT_POS_SETTINGS: PosSettings = {
  return_policy_ar: 'يُسمح بالتبديل خلال 14 يوماً والاسترجاع خلال 7 أيام بشرط إحضار الفاتورة الأصلية وبقاء القطعة بحالتها الأصلية مع التاغ.',
  return_policy_en: 'Exchange within 14 days & return within 7 days with original receipt and unworn tags intact.',
  receipt_footer_ar: 'شكراً لتسوقكم معنا — نسعد بخدمتكم دائماً ✨',
  receipt_footer_en: 'Thank you for shopping with us! ✨',
  default_tax_rate: 0,
  auto_sync_daily_journal: true,
  default_card_channel: 'sales_visa',
  store_phone: '',
  store_address: '',
  popular_sizes: ['M', 'L', 'XL', '32', '34', '36', '48', '50']
};

function round2(n: any): number {
  const v = Number(n) || 0;
  return Math.round(v * 100) / 100;
}

function round3(n: any): number {
  const v = Number(n) || 0;
  return Math.round(v * 1000) / 1000;
}

function getArabicDayName(dateStr: string): string {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) {
    const dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
    if (!isNaN(dt.getTime())) return DAY_NAMES_AR[dt.getDay()];
  }
  return '';
}

function sanitizeCardChannel(raw: any): PosCardChannel {
  const str = String(raw || '').trim() as PosCardChannel;
  return VALID_CARD_CHANNELS.includes(str) ? str : 'sales_visa';
}

function generateAutoSku(modelCode: string, color: string, size: string, suffix?: string): string {
  const clean = (s: string) =>
    String(s || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9\u0621-\u064A]+/g, '')
      .slice(0, 6);
  const m = clean(modelCode) || 'PRD';
  const c = clean(color).slice(0, 3) || 'CLR';
  const sz = clean(size).slice(0, 4) || 'STD';
  const rnd = suffix || String(Math.floor(100 + Math.random() * 900));
  return `${m}-${c}-${sz}-${rnd}`;
}

function generateAutoBarcode(): string {
  const base = String(Date.now()).slice(-7) + String(Math.floor(10000 + Math.random() * 89999));
  return `628${base.slice(0, 10)}`;
}

let posSchemaReady = false;
let posSchemaPromise: Promise<void> | null = null;

export async function initPosSchema(): Promise<void> {
  if (posSchemaReady) return;
  if (posSchemaPromise) return posSchemaPromise;
  posSchemaPromise = (async () => {
    await initSchema();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS pos_products (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        name TEXT NOT NULL,
        name_en TEXT DEFAULT '',
        model_code TEXT DEFAULT '',
        category TEXT DEFAULT 'عام',
        brand TEXT DEFAULT '',
        season TEXT DEFAULT '',
        fabric TEXT DEFAULT '',
        description TEXT DEFAULT '',
        image_url TEXT DEFAULT '',
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_products_branch ON pos_products(branch_id);
      CREATE INDEX IF NOT EXISTS idx_pos_products_category ON pos_products(branch_id, category);

      CREATE TABLE IF NOT EXISTS pos_product_variants (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        product_id INTEGER NOT NULL REFERENCES pos_products(id) ON DELETE CASCADE,
        sku TEXT NOT NULL,
        barcode TEXT DEFAULT '',
        color TEXT DEFAULT '',
        size TEXT DEFAULT '',
        cost_price NUMERIC DEFAULT 0,
        sale_price NUMERIC DEFAULT 0,
        discount_percent NUMERIC DEFAULT 0,
        stock_qty INTEGER DEFAULT 0,
        min_stock_alert INTEGER DEFAULT 3,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_variants_branch ON pos_product_variants(branch_id);
      CREATE INDEX IF NOT EXISTS idx_pos_variants_product ON pos_product_variants(product_id);
      CREATE INDEX IF NOT EXISTS idx_pos_variants_sku ON pos_product_variants(branch_id, sku);
      CREATE INDEX IF NOT EXISTS idx_pos_variants_barcode ON pos_product_variants(branch_id, barcode);

      CREATE TABLE IF NOT EXISTS pos_sales (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        invoice_number TEXT NOT NULL,
        sale_date TEXT NOT NULL,
        day_name TEXT DEFAULT '',
        customer_id INTEGER NULL REFERENCES contacts(id) ON DELETE SET NULL,
        customer_name TEXT DEFAULT '',
        customer_phone TEXT DEFAULT '',
        cashier_user_id INTEGER NULL,
        cashier_name TEXT DEFAULT '',
        subtotal NUMERIC DEFAULT 0,
        item_discount_total NUMERIC DEFAULT 0,
        invoice_discount_type TEXT DEFAULT 'fixed',
        invoice_discount_value NUMERIC DEFAULT 0,
        invoice_discount_amount NUMERIC DEFAULT 0,
        tax_rate NUMERIC DEFAULT 0,
        tax_amount NUMERIC DEFAULT 0,
        total_amount NUMERIC DEFAULT 0,
        total_cost NUMERIC DEFAULT 0,
        gross_profit NUMERIC DEFAULT 0,
        payment_method TEXT DEFAULT 'cash',
        card_channel TEXT DEFAULT 'sales_visa',
        paid_cash NUMERIC DEFAULT 0,
        paid_card NUMERIC DEFAULT 0,
        change_amount NUMERIC DEFAULT 0,
        status TEXT DEFAULT 'completed',
        synced_to_daily BOOLEAN DEFAULT TRUE,
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_sales_branch_date ON pos_sales(branch_id, sale_date);
      CREATE INDEX IF NOT EXISTS idx_pos_sales_invoice ON pos_sales(branch_id, invoice_number);
      CREATE INDEX IF NOT EXISTS idx_pos_sales_customer ON pos_sales(customer_id);

      CREATE TABLE IF NOT EXISTS pos_sale_items (
        id SERIAL PRIMARY KEY,
        sale_id INTEGER NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL,
        variant_id INTEGER NOT NULL,
        product_name TEXT NOT NULL,
        model_code TEXT DEFAULT '',
        sku TEXT DEFAULT '',
        barcode TEXT DEFAULT '',
        color TEXT DEFAULT '',
        size TEXT DEFAULT '',
        quantity INTEGER NOT NULL DEFAULT 1,
        returned_qty INTEGER NOT NULL DEFAULT 0,
        unit_cost NUMERIC DEFAULT 0,
        unit_price NUMERIC DEFAULT 0,
        discount_type TEXT DEFAULT 'fixed',
        discount_value NUMERIC DEFAULT 0,
        discount_amount NUMERIC DEFAULT 0,
        line_total NUMERIC DEFAULT 0,
        line_profit NUMERIC DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_pos_sale_items_sale ON pos_sale_items(sale_id);
      CREATE INDEX IF NOT EXISTS idx_pos_sale_items_variant ON pos_sale_items(variant_id);

      CREATE TABLE IF NOT EXISTS pos_returns (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        return_number TEXT NOT NULL,
        original_sale_id INTEGER NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
        original_invoice_number TEXT NOT NULL,
        return_type TEXT NOT NULL DEFAULT 'return',
        return_date TEXT NOT NULL,
        customer_id INTEGER NULL REFERENCES contacts(id) ON DELETE SET NULL,
        customer_name TEXT DEFAULT '',
        processed_by_user_id INTEGER NULL,
        processed_by_name TEXT DEFAULT '',
        returned_amount NUMERIC DEFAULT 0,
        exchange_amount NUMERIC DEFAULT 0,
        price_difference NUMERIC DEFAULT 0,
        refund_method TEXT DEFAULT 'cash',
        card_channel TEXT DEFAULT 'sales_visa',
        reason TEXT DEFAULT '',
        items_json TEXT DEFAULT '{}',
        synced_to_daily BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_returns_branch_date ON pos_returns(branch_id, return_date);
      CREATE INDEX IF NOT EXISTS idx_pos_returns_sale ON pos_returns(original_sale_id);

      CREATE TABLE IF NOT EXISTS pos_stock_movements (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        variant_id INTEGER NOT NULL REFERENCES pos_product_variants(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES pos_products(id) ON DELETE CASCADE,
        movement_type TEXT NOT NULL,
        qty_change INTEGER NOT NULL,
        qty_before INTEGER NOT NULL DEFAULT 0,
        qty_after INTEGER NOT NULL DEFAULT 0,
        unit_cost NUMERIC DEFAULT 0,
        reference_type TEXT DEFAULT '',
        reference_id INTEGER NULL,
        reference_number TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_by TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_movements_branch ON pos_stock_movements(branch_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pos_movements_variant ON pos_stock_movements(variant_id);

      CREATE TABLE IF NOT EXISTS pos_profit_partners (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        name TEXT NOT NULL,
        phone TEXT DEFAULT '',
        profit_share_percent NUMERIC NOT NULL DEFAULT 0,
        notes TEXT DEFAULT '',
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_profit_partners_branch ON pos_profit_partners(branch_id);

      CREATE TABLE IF NOT EXISTS pos_partner_payouts (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        partner_id INTEGER NOT NULL REFERENCES pos_profit_partners(id) ON DELETE CASCADE,
        payout_date TEXT NOT NULL,
        amount NUMERIC NOT NULL DEFAULT 0,
        payment_method TEXT DEFAULT 'cash',
        period_from TEXT DEFAULT '',
        period_to TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_by TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_partner_payouts_branch ON pos_partner_payouts(branch_id, payout_date DESC);
      CREATE INDEX IF NOT EXISTS idx_pos_partner_payouts_partner ON pos_partner_payouts(partner_id);

      CREATE TABLE IF NOT EXISTS pos_quick_expenses (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        expense_date TEXT NOT NULL,
        category TEXT DEFAULT 'مصاريف تشغيلية',
        description TEXT NOT NULL,
        amount NUMERIC NOT NULL DEFAULT 0,
        created_by TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_quick_expenses_branch ON pos_quick_expenses(branch_id, expense_date DESC);

      CREATE TABLE IF NOT EXISTS pos_shift_closings (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        shift_date TEXT NOT NULL,
        closed_by_user_id INTEGER NULL,
        closed_by_name TEXT DEFAULT '',
        opening_cash NUMERIC DEFAULT 0,
        cash_sales NUMERIC DEFAULT 0,
        card_sales NUMERIC DEFAULT 0,
        cliq_sales NUMERIC DEFAULT 0,
        other_card_sales NUMERIC DEFAULT 0,
        cash_returns NUMERIC DEFAULT 0,
        card_returns NUMERIC DEFAULT 0,
        expected_drawer_cash NUMERIC DEFAULT 0,
        actual_drawer_cash NUMERIC DEFAULT 0,
        variance_amount NUMERIC DEFAULT 0,
        invoices_count INTEGER DEFAULT 0,
        returns_count INTEGER DEFAULT 0,
        items_sold INTEGER DEFAULT 0,
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pos_shift_closings_branch ON pos_shift_closings(branch_id, shift_date DESC);

      CREATE TABLE IF NOT EXISTS pos_stocktake_sessions (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        session_code TEXT NOT NULL,
        scope_category TEXT DEFAULT 'all',
        scope_color TEXT DEFAULT 'all',
        status TEXT NOT NULL DEFAULT 'draft',
        total_variants INTEGER DEFAULT 0,
        matched_count INTEGER DEFAULT 0,
        shortage_count INTEGER DEFAULT 0,
        overage_count INTEGER DEFAULT 0,
        total_variance_qty INTEGER DEFAULT 0,
        total_variance_cost NUMERIC DEFAULT 0,
        reason TEXT DEFAULT '',
        created_by TEXT DEFAULT '',
        committed_by TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        committed_at TIMESTAMP NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pos_stocktake_branch ON pos_stocktake_sessions(branch_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS pos_stocktake_items (
        id SERIAL PRIMARY KEY,
        session_id INTEGER NOT NULL REFERENCES pos_stocktake_sessions(id) ON DELETE CASCADE,
        variant_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL,
        product_name TEXT NOT NULL,
        model_code TEXT DEFAULT '',
        sku TEXT DEFAULT '',
        barcode TEXT DEFAULT '',
        color TEXT DEFAULT '',
        size TEXT DEFAULT '',
        system_qty INTEGER NOT NULL DEFAULT 0,
        counted_qty INTEGER NOT NULL DEFAULT 0,
        variance_qty INTEGER NOT NULL DEFAULT 0,
        unit_cost NUMERIC DEFAULT 0,
        reason TEXT DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_pos_stocktake_items_session ON pos_stocktake_items(session_id);
    `);
    posSchemaReady = true;
  })();
  try {
    await posSchemaPromise;
  } catch (err) {
    posSchemaPromise = null;
    throw err;
  }
}

// =========================================================================
// POS SETTINGS (Per-Branch in existing app_settings table)
// =========================================================================
export async function getPosSettings(explicitBranchId?: number | null): Promise<PosSettings> {
  await initPosSchema();
  const branchId = await resolveBranchId(explicitBranchId);
  const key = `pos_settings_branch_${branchId}`;
  const res = await pool.query('SELECT setting_value FROM app_settings WHERE setting_key = $1', [key]);
  const fallback =
    res.rows[0] ||
    (await pool.query('SELECT setting_value FROM app_settings WHERE setting_key = $1', ['pos_settings_v1'])).rows[0];
  if (!fallback?.setting_value) return { ...DEFAULT_POS_SETTINGS };
  try {
    const parsed = JSON.parse(fallback.setting_value);
    const popSizes = Array.isArray(parsed?.popular_sizes)
      ? parsed.popular_sizes.map((s: any) => String(s || '').trim()).filter(Boolean)
      : DEFAULT_POS_SETTINGS.popular_sizes;
    return {
      ...DEFAULT_POS_SETTINGS,
      ...parsed,
      default_tax_rate: Math.max(0, Math.min(100, Number(parsed?.default_tax_rate) || 0)),
      auto_sync_daily_journal: parsed?.auto_sync_daily_journal !== false,
      default_card_channel: sanitizeCardChannel(parsed?.default_card_channel),
      popular_sizes: popSizes.length > 0 ? popSizes : DEFAULT_POS_SETTINGS.popular_sizes
    };
  } catch {
    return { ...DEFAULT_POS_SETTINGS };
  }
}

export async function savePosSettings(payload: Partial<PosSettings>): Promise<PosSettings> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const current = await getPosSettings(branchId);
  const merged: PosSettings = {
    ...current,
    return_policy_ar: String(payload?.return_policy_ar ?? current.return_policy_ar).trim(),
    return_policy_en: String(payload?.return_policy_en ?? current.return_policy_en).trim(),
    receipt_footer_ar: String(payload?.receipt_footer_ar ?? current.receipt_footer_ar).trim(),
    receipt_footer_en: String(payload?.receipt_footer_en ?? current.receipt_footer_en).trim(),
    default_tax_rate: Math.max(0, Math.min(100, Number(payload?.default_tax_rate ?? current.default_tax_rate) || 0)),
    auto_sync_daily_journal:
      payload?.auto_sync_daily_journal !== undefined
        ? Boolean(payload.auto_sync_daily_journal)
        : current.auto_sync_daily_journal,
    default_card_channel: sanitizeCardChannel(payload?.default_card_channel ?? current.default_card_channel),
    store_phone: String(payload?.store_phone ?? current.store_phone).trim(),
    store_address: String(payload?.store_address ?? current.store_address).trim(),
    popular_sizes: Array.isArray(payload?.popular_sizes)
      ? payload.popular_sizes.map((s: any) => String(s || '').trim()).filter(Boolean)
      : current.popular_sizes
  };
  const key = `pos_settings_branch_${branchId}`;
  await pool.query(
    `INSERT INTO app_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
    [key, JSON.stringify(merged)]
  );
  return merged;
}

// =========================================================================
// DAILY JOURNAL AUTOMATIC SYNC HELPER (Zero duplication with existing ERP!)
// =========================================================================
async function syncDeltaToDailySheetTx(
  tx: any,
  branchId: number,
  dateStr: string,
  deltas: {
    cashDelta?: number;
    cardChannel?: PosCardChannel;
    cardDelta?: number;
    itemsDelta?: number;
  }
) {
  const cashDelta = round2(deltas.cashDelta || 0);
  const cardDelta = round2(deltas.cardDelta || 0);
  const itemsDelta = Math.trunc(Number(deltas.itemsDelta || 0));
  const cardCol = sanitizeCardChannel(deltas.cardChannel);

  if (cashDelta === 0 && cardDelta === 0 && itemsDelta === 0) return;

  let sheet = await tx.get(
    'SELECT * FROM daily_sheets WHERE branch_id = ? AND sheet_date = ?',
    [branchId, dateStr]
  );

  if (!sheet) {
    const dayName = getArabicDayName(dateStr);
    const salesCash = Math.max(0, cashDelta);
    const salesVisa = cardCol === 'sales_visa' ? Math.max(0, cardDelta) : 0;
    const salesIttihad = cardCol === 'sales_ittihad' ? Math.max(0, cardDelta) : 0;
    const salesIttihadQr = cardCol === 'sales_ittihad_qr' ? Math.max(0, cardDelta) : 0;
    const salesCliq = cardCol === 'sales_cliq' ? Math.max(0, cardDelta) : 0;
    const itemsCount = Math.max(0, itemsDelta);

    await tx.run(
      `INSERT INTO daily_sheets (
        branch_id, sheet_date, day_name,
        sales_cash, sales_delivery, sales_visa, sales_ittihad, sales_ittihad_qr, sales_cliq, sales_other,
        sales_items_count, notes
      ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?, '')`,
      [branchId, dateStr, dayName, salesCash, salesVisa, salesIttihad, salesIttihadQr, salesCliq, itemsCount]
    );
    return;
  }

  const nextCash = Math.max(0, round2(Number(sheet.sales_cash || 0) + cashDelta));
  const nextCard = Math.max(0, round2(Number(sheet[cardCol] || 0) + cardDelta));
  const nextItems = Math.max(0, Math.trunc(Number(sheet.sales_items_count || 0)) + itemsDelta);

  await tx.run(
    `UPDATE daily_sheets
     SET sales_cash = ?, ${cardCol} = ?, sales_items_count = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND branch_id = ?`,
    [nextCash, nextCard, nextItems, sheet.id, branchId]
  );
}

// =========================================================================
// PRODUCTS & VARIANTS CRUD
// =========================================================================
function mapVariantRow(r: any, hideCost = false): PosVariant {
  return {
    id: Number(r.id),
    branch_id: Number(r.branch_id),
    product_id: Number(r.product_id),
    sku: String(r.sku || ''),
    barcode: String(r.barcode || ''),
    color: String(r.color || ''),
    size: String(r.size || ''),
    cost_price: hideCost ? 0 : round3(r.cost_price),
    sale_price: round2(r.sale_price),
    discount_percent: round2(r.discount_percent),
    stock_qty: Math.trunc(Number(r.stock_qty || 0)),
    min_stock_alert: Math.trunc(Number(r.min_stock_alert ?? 3)),
    created_at: r.created_at,
    updated_at: r.updated_at,
    product_name: r.product_name,
    product_name_en: r.product_name_en,
    model_code: r.model_code,
    category: r.category,
    brand: r.brand,
    season: r.season,
    fabric: r.fabric
  };
}

export async function getPosProducts(options?: {
  hideCost?: boolean;
  includeInactive?: boolean;
  search?: string;
  category?: string;
}): Promise<PosProduct[]> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const hideCost = Boolean(options?.hideCost);

  const [prodRes, varRes] = await Promise.all([
    pool.query(
      `SELECT * FROM pos_products
       WHERE branch_id = $1 ${options?.includeInactive ? '' : 'AND is_active = TRUE'}
       ORDER BY id DESC`,
      [branchId]
    ),
    pool.query(
      `SELECT * FROM pos_product_variants
       WHERE branch_id = $1
       ORDER BY product_id DESC, id ASC`,
      [branchId]
    )
  ]);

  const variantsByProduct = new Map<number, PosVariant[]>();
  for (const vr of varRes.rows) {
    const pid = Number(vr.product_id);
    if (!variantsByProduct.has(pid)) variantsByProduct.set(pid, []);
    variantsByProduct.get(pid)!.push(mapVariantRow(vr, hideCost));
  }

  let products: PosProduct[] = prodRes.rows.map((p: any) => {
    const vars = variantsByProduct.get(Number(p.id)) || [];
    const totalStock = vars.reduce((acc, v) => acc + v.stock_qty, 0);
    const lowStockCount = vars.filter((v) => v.stock_qty <= v.min_stock_alert).length;
    return {
      id: Number(p.id),
      branch_id: Number(p.branch_id),
      name: String(p.name || ''),
      name_en: String(p.name_en || ''),
      model_code: String(p.model_code || ''),
      category: String(p.category || 'عام'),
      brand: String(p.brand || ''),
      season: String(p.season || ''),
      fabric: String(p.fabric || ''),
      description: String(p.description || ''),
      image_url: String(p.image_url || ''),
      is_active: p.is_active !== false,
      created_at: p.created_at,
      updated_at: p.updated_at,
      variants: vars,
      total_stock: totalStock,
      low_stock_count: lowStockCount
    };
  });

  if (options?.category && options.category !== 'all') {
    products = products.filter((p) => p.category === options.category);
  }
  if (options?.search && options.search.trim()) {
    const q = options.search.trim().toLowerCase();
    products = products.filter((p) => {
      const prodMatch =
        p.name.toLowerCase().includes(q) ||
        p.name_en.toLowerCase().includes(q) ||
        p.model_code.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q);
      if (prodMatch) return true;
      return p.variants.some(
        (v) =>
          v.sku.toLowerCase().includes(q) ||
          v.barcode.toLowerCase().includes(q) ||
          v.color.toLowerCase().includes(q) ||
          v.size.toLowerCase().includes(q)
      );
    });
  }

  return products;
}

export async function lookupPosVariantByQuery(query: string, hideCost = false): Promise<PosVariant[]> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const q = String(query || '').trim();
  if (!q) return [];
  const like = `%${q}%`;
  const res = await pool.query(
    `SELECT
       v.*,
       p.name AS product_name,
       p.name_en AS product_name_en,
       p.model_code,
       p.category,
       p.brand,
       p.season,
       p.fabric
     FROM pos_product_variants v
     INNER JOIN pos_products p ON p.id = v.product_id
     WHERE v.branch_id = $1 AND p.is_active = TRUE
       AND (
         LOWER(v.barcode) = LOWER($2)
         OR LOWER(v.sku) = LOWER($2)
         OR v.barcode ILIKE $3
         OR v.sku ILIKE $3
         OR p.name ILIKE $3
         OR p.name_en ILIKE $3
         OR p.model_code ILIKE $3
       )
     ORDER BY
       CASE WHEN LOWER(v.barcode) = LOWER($2) OR LOWER(v.sku) = LOWER($2) THEN 0 ELSE 1 END,
       v.stock_qty DESC,
       v.id ASC
     LIMIT 30`,
    [branchId, q, like]
  );
  return res.rows.map((r: any) => mapVariantRow(r, hideCost));
}

export async function createPosProduct(payload: any, actorName = 'النظام'): Promise<PosProduct> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const name = String(payload?.name || '').trim();
  if (!name) throw new Error('اسم المنتج مطلوب');

  const variantsInput = Array.isArray(payload?.variants) ? payload.variants : [];
  if (variantsInput.length === 0) {
    throw new Error('يجب إضافة متغير واحد على الأقل (لون / مقاس / سعر)');
  }

  const productId = await withTransaction(async (tx) => {
    const prodIns = await tx.run(
      `INSERT INTO pos_products (
        branch_id, name, name_en, model_code, category, brand, season, fabric, description, image_url, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE)`,
      [
        branchId,
        name,
        String(payload?.name_en || '').trim(),
        String(payload?.model_code || '').trim(),
        String(payload?.category || 'عام').trim() || 'عام',
        String(payload?.brand || '').trim(),
        String(payload?.season || '').trim(),
        String(payload?.fabric || '').trim(),
        String(payload?.description || '').trim(),
        String(payload?.image_url || '').trim()
      ]
    );
    const pid = Number(prodIns.lastInsertRowid);

    for (let i = 0; i < variantsInput.length; i++) {
      const v = variantsInput[i];
      const color = String(v?.color || '').trim() || 'افتراضي';
      const size = String(v?.size || '').trim() || 'Free';
      const sku = String(v?.sku || '').trim() || generateAutoSku(payload?.model_code || name, color, size, String(i + 1));
      const barcode = String(v?.barcode || '').trim() || generateAutoBarcode();
      const costPrice = Math.max(0, round3(v?.cost_price));
      const salePrice = Math.max(0, round2(v?.sale_price));
      const discountPercent = Math.max(0, Math.min(100, round2(v?.discount_percent)));
      const stockQty = Math.max(0, Math.trunc(Number(v?.stock_qty || 0)));
      const minAlert = Math.max(0, Math.trunc(Number(v?.min_stock_alert ?? 3)));

      const varIns = await tx.run(
        `INSERT INTO pos_product_variants (
          branch_id, product_id, sku, barcode, color, size,
          cost_price, sale_price, discount_percent, stock_qty, min_stock_alert
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [branchId, pid, sku, barcode, color, size, costPrice, salePrice, discountPercent, stockQty, minAlert]
      );
      const vid = Number(varIns.lastInsertRowid);

      if (stockQty > 0) {
        await tx.run(
          `INSERT INTO pos_stock_movements (
            branch_id, variant_id, product_id, movement_type,
            qty_change, qty_before, qty_after, unit_cost,
            reference_type, reference_id, reference_number, notes, created_by
          ) VALUES (?, ?, ?, 'adjustment', ?, 0, ?, ?, 'product_init', ?, ?, 'رصيد افتتاحي عند تعريف الصنف', ?)`,
          [branchId, vid, pid, stockQty, stockQty, costPrice, pid, sku, actorName]
        );
      }
    }
    return pid;
  });

  const allProducts = await getPosProducts({ includeInactive: true });
  return allProducts.find((p) => p.id === productId)!;
}

export async function updatePosProduct(productId: number, payload: any, actorName = 'النظام'): Promise<PosProduct> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const existing = await pool.query('SELECT * FROM pos_products WHERE id = $1 AND branch_id = $2', [productId, branchId]);
  if (!existing.rows[0]) throw new Error('المنتج غير موجود');

  await withTransaction(async (tx) => {
    await tx.run(
      `UPDATE pos_products SET
         name = ?, name_en = ?, model_code = ?, category = ?, brand = ?,
         season = ?, fabric = ?, description = ?, image_url = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND branch_id = ?`,
      [
        String(payload?.name ?? existing.rows[0].name).trim(),
        String(payload?.name_en ?? existing.rows[0].name_en).trim(),
        String(payload?.model_code ?? existing.rows[0].model_code).trim(),
        String(payload?.category ?? existing.rows[0].category).trim() || 'عام',
        String(payload?.brand ?? existing.rows[0].brand).trim(),
        String(payload?.season ?? existing.rows[0].season).trim(),
        String(payload?.fabric ?? existing.rows[0].fabric).trim(),
        String(payload?.description ?? existing.rows[0].description).trim(),
        String(payload?.image_url ?? existing.rows[0].image_url).trim(),
        productId,
        branchId
      ]
    );

    if (Array.isArray(payload?.variants)) {
      for (const v of payload.variants) {
        const color = String(v?.color || '').trim() || 'افتراضي';
        const size = String(v?.size || '').trim() || 'Free';
        const costPrice = Math.max(0, round3(v?.cost_price));
        const salePrice = Math.max(0, round2(v?.sale_price));
        const discountPercent = Math.max(0, Math.min(100, round2(v?.discount_percent)));
        const stockQty = Math.max(0, Math.trunc(Number(v?.stock_qty ?? 0)));
        const minAlert = Math.max(0, Math.trunc(Number(v?.min_stock_alert ?? 3)));

        if (v.id) {
          const oldVar = await tx.get(
            'SELECT * FROM pos_product_variants WHERE id = ? AND product_id = ? AND branch_id = ?',
            [Number(v.id), productId, branchId]
          );
          if (oldVar) {
            const oldQty = Math.trunc(Number(oldVar.stock_qty || 0));
            const diff = stockQty - oldQty;
            await tx.run(
              `UPDATE pos_product_variants SET
                 sku = ?, barcode = ?, color = ?, size = ?,
                 cost_price = ?, sale_price = ?, discount_percent = ?,
                 stock_qty = ?, min_stock_alert = ?, updated_at = CURRENT_TIMESTAMP
               WHERE id = ? AND branch_id = ?`,
              [
                String(v.sku || oldVar.sku).trim(),
                String(v.barcode ?? oldVar.barcode).trim(),
                color,
                size,
                costPrice,
                salePrice,
                discountPercent,
                stockQty,
                minAlert,
                Number(v.id),
                branchId
              ]
            );
            if (diff !== 0) {
              await tx.run(
                `INSERT INTO pos_stock_movements (
                  branch_id, variant_id, product_id, movement_type,
                  qty_change, qty_before, qty_after, unit_cost,
                  reference_type, reference_id, reference_number, notes, created_by
                ) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, 'product_edit', ?, ?, 'تعديل الكمية من بطاقة الصنف', ?)`,
                [branchId, Number(v.id), productId, diff, oldQty, stockQty, costPrice, productId, oldVar.sku, actorName]
              );
            }
          }
        } else {
          const sku = String(v.sku || '').trim() || generateAutoSku(payload?.model_code || existing.rows[0].name, color, size);
          const barcode = String(v.barcode || '').trim() || generateAutoBarcode();
          const varIns = await tx.run(
            `INSERT INTO pos_product_variants (
              branch_id, product_id, sku, barcode, color, size,
              cost_price, sale_price, discount_percent, stock_qty, min_stock_alert
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [branchId, productId, sku, barcode, color, size, costPrice, salePrice, discountPercent, stockQty, minAlert]
          );
          const vid = Number(varIns.lastInsertRowid);
          if (stockQty > 0) {
            await tx.run(
              `INSERT INTO pos_stock_movements (
                branch_id, variant_id, product_id, movement_type,
                qty_change, qty_before, qty_after, unit_cost,
                reference_type, reference_id, reference_number, notes, created_by
              ) VALUES (?, ?, ?, 'adjustment', ?, 0, ?, ?, 'variant_add', ?, ?, 'إضافة متغير جديد', ?)`,
              [branchId, vid, productId, stockQty, stockQty, costPrice, productId, sku, actorName]
            );
          }
        }
      }
    }
  });

  const allProducts = await getPosProducts({ includeInactive: true });
  return allProducts.find((p) => p.id === productId)!;
}

export async function deletePosProduct(productId: number): Promise<void> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const soldCheck = await pool.query(
    'SELECT COUNT(*)::int AS cnt FROM pos_sale_items WHERE product_id = $1',
    [productId]
  );
  if ((soldCheck.rows[0]?.cnt || 0) > 0) {
    // Soft archive so historical invoices remain intact
    await pool.query(
      'UPDATE pos_products SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND branch_id = $2',
      [productId, branchId]
    );
  } else {
    await pool.query('DELETE FROM pos_products WHERE id = $1 AND branch_id = $2', [productId, branchId]);
  }
}

export async function deletePosVariant(variantId: number): Promise<void> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const soldCheck = await pool.query(
    'SELECT COUNT(*)::int AS cnt FROM pos_sale_items WHERE variant_id = $1',
    [variantId]
  );
  if ((soldCheck.rows[0]?.cnt || 0) > 0) {
    throw new Error('لا يمكن حذف هذا المتغير لوجود فواتير مبيعات مرتبطة به؛ يمكنك تصفير كميته بدلاً من ذلك');
  }
  await pool.query('DELETE FROM pos_product_variants WHERE id = $1 AND branch_id = $2', [variantId, branchId]);
}

// =========================================================================
// POS CHECKOUT SALE (Atomic Transaction + Stock + Daily Journal Sync)
// =========================================================================
export async function createPosSale(
  payload: any,
  user?: { id?: number; full_name?: string; username?: string } | null
): Promise<PosSale> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const settings = await getPosSettings(branchId);

  const rawItems = Array.isArray(payload?.items) ? payload.items : [];
  if (rawItems.length === 0) throw new Error('السلة فارغة — يرجى إضافة قطعة واحدة على الأقل');

  const saleDate = String(payload?.sale_date || '').trim() || getAmmanDateString();
  const dayName = getArabicDayName(saleDate);
  const paymentMethod = ['cash', 'card', 'mixed'].includes(payload?.payment_method)
    ? payload.payment_method
    : 'cash';
  const cardChannel = sanitizeCardChannel(payload?.card_channel || settings.default_card_channel);
  const syncToDaily =
    payload?.synced_to_daily !== undefined
      ? Boolean(payload.synced_to_daily)
      : settings.auto_sync_daily_journal;

  const invDiscountType = payload?.invoice_discount_type === 'percent' ? 'percent' : 'fixed';
  const invDiscountValue = Math.max(0, round2(payload?.invoice_discount_value));
  const taxRate = Math.max(0, Math.min(100, round2(payload?.tax_rate ?? settings.default_tax_rate)));

  const cashierId = user?.id ? Number(user.id) : null;
  const cashierName = String(user?.full_name || user?.username || payload?.cashier_name || 'كاشير').trim();

  const saleId = await withTransaction(async (tx) => {
    // 1. Validate customer if provided
    let customerId: number | null = payload?.customer_id ? Number(payload.customer_id) : null;
    let customerName = String(payload?.customer_name || '').trim();
    let customerPhone = String(payload?.customer_phone || '').trim();
    if (customerId) {
      const cust = await tx.get(
        "SELECT id, name, phone FROM contacts WHERE id = ? AND branch_id = ? AND type = 'customer'",
        [customerId, branchId]
      );
      if (cust) {
        customerName = String(cust.name || customerName);
        customerPhone = String(cust.phone || customerPhone);
      } else {
        customerId = null;
      }
    }

    // 2. Lock & verify stock for each cart line
    const preparedLines: any[] = [];
    let subtotal = 0;
    let itemDiscountTotal = 0;
    let totalCost = 0;
    let totalPieces = 0;

    for (const line of rawItems) {
      const variantId = Number(line?.variant_id);
      const qty = Math.max(1, Math.trunc(Number(line?.quantity || 1)));
      const vr = await tx.get(
        `SELECT v.*, p.name AS product_name, p.model_code
         FROM pos_product_variants v
         INNER JOIN pos_products p ON p.id = v.product_id
         WHERE v.id = ? AND v.branch_id = ?
         FOR UPDATE OF v`,
        [variantId, branchId]
      );
      if (!vr) throw new Error(`الصنف غير موجود في المخزون (ID: ${variantId})`);
      const currentQty = Math.trunc(Number(vr.stock_qty || 0));
      if (currentQty < qty) {
        throw new Error(
          `الكمية المطلوبة (${qty}) أكبر من المتوفر (${currentQty}) للصنف: ${vr.product_name} (${vr.color} / ${vr.size})`
        );
      }

      const unitPrice = Math.max(0, round2(line?.unit_price !== undefined ? line.unit_price : vr.sale_price));
      const unitCost = Math.max(0, round3(vr.cost_price));
      const grossLine = round2(unitPrice * qty);

      const dType = line?.discount_type === 'percent' ? 'percent' : 'fixed';
      const dVal = Math.max(0, round2(line?.discount_value ?? (vr.discount_percent > 0 ? vr.discount_percent : 0)));
      const effectiveDType = line?.discount_type ? dType : vr.discount_percent > 0 ? 'percent' : 'fixed';
      const discAmt =
        effectiveDType === 'percent'
          ? round2(grossLine * (Math.min(100, dVal) / 100))
          : Math.min(grossLine, round2(dVal));

      const lineTotal = round2(grossLine - discAmt);
      const lineCost = round2(unitCost * qty);
      const lineProfit = round2(lineTotal - lineCost);

      subtotal = round2(subtotal + grossLine);
      itemDiscountTotal = round2(itemDiscountTotal + discAmt);
      totalCost = round2(totalCost + lineCost);
      totalPieces += qty;

      preparedLines.push({
        product_id: Number(vr.product_id),
        variant_id: Number(vr.id),
        product_name: String(vr.product_name),
        model_code: String(vr.model_code || ''),
        sku: String(vr.sku || ''),
        barcode: String(vr.barcode || ''),
        color: String(vr.color || ''),
        size: String(vr.size || ''),
        quantity: qty,
        qty_before: currentQty,
        qty_after: currentQty - qty,
        unit_cost: unitCost,
        unit_price: unitPrice,
        discount_type: effectiveDType,
        discount_value: dVal,
        discount_amount: discAmt,
        line_total: lineTotal,
        line_profit: lineProfit
      });
    }

    const afterItemDisc = round2(subtotal - itemDiscountTotal);
    const invoiceDiscountAmount =
      invDiscountType === 'percent'
        ? round2(afterItemDisc * (Math.min(100, invDiscountValue) / 100))
        : Math.min(afterItemDisc, round2(invDiscountValue));

    const taxableAmount = round2(Math.max(0, afterItemDisc - invoiceDiscountAmount));
    const taxAmount = round2(taxableAmount * (taxRate / 100));
    const totalAmount = round2(taxableAmount + taxAmount);
    const grossProfit = round2(taxableAmount - totalCost);

    // Payment calculation
    let paidCash = 0;
    let paidCard = 0;
    let changeAmount = 0;

    if (paymentMethod === 'cash') {
      const tendered = payload?.paid_cash !== undefined ? round2(payload.paid_cash) : totalAmount;
      if (tendered + 0.009 < totalAmount) {
        throw new Error('المبلغ النقدي المدفوع أقل من إجمالي الفاتورة');
      }
      paidCash = tendered;
      changeAmount = round2(Math.max(0, tendered - totalAmount));
    } else if (paymentMethod === 'card') {
      paidCard = totalAmount;
      paidCash = 0;
      changeAmount = 0;
    } else {
      // mixed
      paidCash = Math.max(0, round2(payload?.paid_cash));
      paidCard = Math.max(0, round2(payload?.paid_card));
      const paidSum = round2(paidCash + paidCard);
      if (paidSum + 0.009 < totalAmount) {
        throw new Error('مجموع الدفع النقدي والبطاقة أقل من إجمالي الفاتورة');
      }
      changeAmount = round2(Math.max(0, paidSum - totalAmount));
    }

    // Generate sequential invoice number: POS-YYYYMMDD-XXXX
    const dateCompact = saleDate.replace(/-/g, '');
    const countRow = await tx.get(
      'SELECT COUNT(*)::int AS cnt FROM pos_sales WHERE branch_id = ? AND sale_date = ?',
      [branchId, saleDate]
    );
    const seq = String((countRow?.cnt || 0) + 1).padStart(4, '0');
    const invoiceNumber = `POS-${dateCompact}-${seq}`;

    const saleIns = await tx.run(
      `INSERT INTO pos_sales (
        branch_id, invoice_number, sale_date, day_name,
        customer_id, customer_name, customer_phone,
        cashier_user_id, cashier_name,
        subtotal, item_discount_total,
        invoice_discount_type, invoice_discount_value, invoice_discount_amount,
        tax_rate, tax_amount, total_amount, total_cost, gross_profit,
        payment_method, card_channel, paid_cash, paid_card, change_amount,
        status, synced_to_daily, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`,
      [
        branchId,
        invoiceNumber,
        saleDate,
        dayName,
        customerId,
        customerName,
        customerPhone,
        cashierId,
        cashierName,
        subtotal,
        itemDiscountTotal,
        invDiscountType,
        invDiscountValue,
        invoiceDiscountAmount,
        taxRate,
        taxAmount,
        totalAmount,
        totalCost,
        grossProfit,
        paymentMethod,
        cardChannel,
        paidCash,
        paidCard,
        changeAmount,
        syncToDaily,
        String(payload?.notes || '').trim()
      ]
    );
    const newSaleId = Number(saleIns.lastInsertRowid);

    for (const line of preparedLines) {
      await tx.run(
        `INSERT INTO pos_sale_items (
          sale_id, product_id, variant_id, product_name, model_code, sku, barcode, color, size,
          quantity, returned_qty, unit_cost, unit_price,
          discount_type, discount_value, discount_amount, line_total, line_profit
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newSaleId,
          line.product_id,
          line.variant_id,
          line.product_name,
          line.model_code,
          line.sku,
          line.barcode,
          line.color,
          line.size,
          line.quantity,
          line.unit_cost,
          line.unit_price,
          line.discount_type,
          line.discount_value,
          line.discount_amount,
          line.line_total,
          line.line_profit
        ]
      );

      await tx.run(
        'UPDATE pos_product_variants SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND branch_id = ?',
        [line.qty_after, line.variant_id, branchId]
      );

      await tx.run(
        `INSERT INTO pos_stock_movements (
          branch_id, variant_id, product_id, movement_type,
          qty_change, qty_before, qty_after, unit_cost,
          reference_type, reference_id, reference_number, notes, created_by
        ) VALUES (?, ?, ?, 'sale', ?, ?, ?, ?, 'pos_sale', ?, ?, ?, ?)`,
        [
          branchId,
          line.variant_id,
          line.product_id,
          -line.quantity,
          line.qty_before,
          line.qty_after,
          line.unit_cost,
          newSaleId,
          invoiceNumber,
          `بيع POS (${line.color} / ${line.size})`,
          cashierName
        ]
      );
    }

    // 3. Auto-Sync to Daily Journal (net cash received + card received + pieces count)
    if (syncToDaily) {
      const netCashCollected = round2(Math.max(0, paidCash - changeAmount));
      const netCardCollected = round2(paidCard);
      await syncDeltaToDailySheetTx(tx, branchId, saleDate, {
        cashDelta: netCashCollected,
        cardChannel,
        cardDelta: netCardCollected,
        itemsDelta: totalPieces
      });
    }

    return newSaleId;
  });

  return (await getPosSaleById(saleId))!;
}

export async function getPosSaleById(saleId: number, hideCost = false): Promise<PosSale | null> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const sRes = await pool.query('SELECT * FROM pos_sales WHERE id = $1 AND branch_id = $2', [saleId, branchId]);
  if (!sRes.rows[0]) return null;
  const iRes = await pool.query('SELECT * FROM pos_sale_items WHERE sale_id = $1 ORDER BY id ASC', [saleId]);
  return mapSaleRow(sRes.rows[0], iRes.rows, hideCost);
}

export async function getPosSaleByNumber(invoiceNumber: string, hideCost = false): Promise<PosSale | null> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const clean = String(invoiceNumber || '').trim();
  if (!clean) return null;
  const sRes = await pool.query(
    'SELECT * FROM pos_sales WHERE branch_id = $1 AND LOWER(invoice_number) = LOWER($2) LIMIT 1',
    [branchId, clean]
  );
  if (!sRes.rows[0]) return null;
  const iRes = await pool.query('SELECT * FROM pos_sale_items WHERE sale_id = $1 ORDER BY id ASC', [sRes.rows[0].id]);
  return mapSaleRow(sRes.rows[0], iRes.rows, hideCost);
}

function mapSaleRow(s: any, items: any[], hideCost = false): PosSale {
  return {
    id: Number(s.id),
    branch_id: Number(s.branch_id),
    invoice_number: String(s.invoice_number),
    sale_date: String(s.sale_date),
    day_name: String(s.day_name || ''),
    customer_id: s.customer_id ? Number(s.customer_id) : null,
    customer_name: String(s.customer_name || ''),
    customer_phone: String(s.customer_phone || ''),
    cashier_user_id: s.cashier_user_id ? Number(s.cashier_user_id) : null,
    cashier_name: String(s.cashier_name || ''),
    subtotal: round2(s.subtotal),
    item_discount_total: round2(s.item_discount_total),
    invoice_discount_type: s.invoice_discount_type === 'percent' ? 'percent' : 'fixed',
    invoice_discount_value: round2(s.invoice_discount_value),
    invoice_discount_amount: round2(s.invoice_discount_amount),
    tax_rate: round2(s.tax_rate),
    tax_amount: round2(s.tax_amount),
    total_amount: round2(s.total_amount),
    total_cost: hideCost ? 0 : round2(s.total_cost),
    gross_profit: hideCost ? 0 : round2(s.gross_profit),
    payment_method: s.payment_method || 'cash',
    card_channel: sanitizeCardChannel(s.card_channel),
    paid_cash: round2(s.paid_cash),
    paid_card: round2(s.paid_card),
    change_amount: round2(s.change_amount),
    status: s.status || 'completed',
    synced_to_daily: Boolean(s.synced_to_daily),
    notes: String(s.notes || ''),
    created_at: s.created_at,
    items: items.map((it: any) => ({
      id: Number(it.id),
      sale_id: Number(it.sale_id),
      product_id: Number(it.product_id),
      variant_id: Number(it.variant_id),
      product_name: String(it.product_name),
      model_code: String(it.model_code || ''),
      sku: String(it.sku || ''),
      barcode: String(it.barcode || ''),
      color: String(it.color || ''),
      size: String(it.size || ''),
      quantity: Math.trunc(Number(it.quantity || 0)),
      returned_qty: Math.trunc(Number(it.returned_qty || 0)),
      unit_cost: hideCost ? 0 : round3(it.unit_cost),
      unit_price: round2(it.unit_price),
      discount_type: it.discount_type === 'percent' ? 'percent' : 'fixed',
      discount_value: round2(it.discount_value),
      discount_amount: round2(it.discount_amount),
      line_total: round2(it.line_total),
      line_profit: hideCost ? 0 : round2(it.line_profit)
    }))
  };
}

export async function getPosSalesList(options?: {
  from?: string;
  to?: string;
  limit?: number;
  customerId?: number;
  hideCost?: boolean;
}): Promise<PosSale[]> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const params: any[] = [branchId];
  let where = 'WHERE branch_id = $1';
  if (options?.from) {
    params.push(options.from);
    where += ` AND sale_date >= $${params.length}`;
  }
  if (options?.to) {
    params.push(options.to);
    where += ` AND sale_date <= $${params.length}`;
  }
  if (options?.customerId) {
    params.push(options.customerId);
    where += ` AND customer_id = $${params.length}`;
  }
  const lim = Math.min(200, Math.max(1, Number(options?.limit || 50)));
  params.push(lim);

  const sRes = await pool.query(
    `SELECT * FROM pos_sales ${where} ORDER BY id DESC LIMIT $${params.length}`,
    params
  );
  if (sRes.rows.length === 0) return [];
  const saleIds = sRes.rows.map((r: any) => Number(r.id));
  const iRes = await pool.query(
    'SELECT * FROM pos_sale_items WHERE sale_id = ANY($1::int[]) ORDER BY id ASC',
    [saleIds]
  );
  const itemsBySale = new Map<number, any[]>();
  for (const it of iRes.rows) {
    const sid = Number(it.sale_id);
    if (!itemsBySale.has(sid)) itemsBySale.set(sid, []);
    itemsBySale.get(sid)!.push(it);
  }
  return sRes.rows.map((s: any) => mapSaleRow(s, itemsBySale.get(Number(s.id)) || [], Boolean(options?.hideCost)));
}

// =========================================================================
// RETURNS & EXCHANGES (Atomic Transaction + Price Difference + Stock + Daily Sync)
// =========================================================================
export async function createPosReturnOrExchange(
  payload: any,
  user?: { id?: number; full_name?: string; username?: string } | null
): Promise<PosReturnRecord> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const settings = await getPosSettings(branchId);

  const originalSaleId = Number(payload?.original_sale_id);
  const returnedInput = Array.isArray(payload?.returned_items) ? payload.returned_items : [];
  const exchangeInput = Array.isArray(payload?.exchange_items) ? payload.exchange_items : [];

  if (!originalSaleId || returnedInput.length === 0) {
    throw new Error('يرجى تحديد الفاتورة الأصلية وقطعة واحدة على الأقل للإرجاع أو التبديل');
  }

  const returnType: 'return' | 'exchange' =
    payload?.return_type === 'exchange' || exchangeInput.length > 0 ? 'exchange' : 'return';
  const returnDate = String(payload?.return_date || '').trim() || getAmmanDateString();
  const refundMethod: 'cash' | 'card' = payload?.refund_method === 'card' ? 'card' : 'cash';
  const cardChannel = sanitizeCardChannel(payload?.card_channel || settings.default_card_channel);
  const syncToDaily =
    payload?.synced_to_daily !== undefined
      ? Boolean(payload.synced_to_daily)
      : settings.auto_sync_daily_journal;
  const actorName = String(user?.full_name || user?.username || 'كاشير').trim();
  const actorId = user?.id ? Number(user.id) : null;

  const returnId = await withTransaction(async (tx) => {
    const sale = await tx.get(
      'SELECT * FROM pos_sales WHERE id = ? AND branch_id = ? FOR UPDATE',
      [originalSaleId, branchId]
    );
    if (!sale) throw new Error('الفاتورة الأصلية غير موجودة');

    const saleItems = await tx.all(
      'SELECT * FROM pos_sale_items WHERE sale_id = ? ORDER BY id ASC',
      [originalSaleId]
    );
    const saleItemsMap = new Map<number, any>();
    for (const si of saleItems) saleItemsMap.set(Number(si.id), si);

    // Proportional invoice discount ratio so refund reflects exact paid amount per unit
    const afterItemDiscTotal = Math.max(0.01, round2(Number(sale.subtotal || 0) - Number(sale.item_discount_total || 0)));
    const invDiscRatio = round2(Number(sale.invoice_discount_amount || 0)) / afterItemDiscTotal;
    const taxMultiplier = 1 + (Number(sale.tax_rate || 0) / 100);

    let returnedAmount = 0;
    let returnedPieces = 0;
    const recordedReturns: any[] = [];

    for (const rItem of returnedInput) {
      const siId = Number(rItem?.sale_item_id);
      const qty = Math.max(1, Math.trunc(Number(rItem?.quantity || 1)));
      const si = saleItemsMap.get(siId);
      if (!si) throw new Error(`البند غير موجود في الفاتورة الأصلية (ID: ${siId})`);

      const remainingReturnable = Math.trunc(Number(si.quantity || 0)) - Math.trunc(Number(si.returned_qty || 0));
      if (qty > remainingReturnable) {
        throw new Error(`الكمية المراد إرجاعها (${qty}) تتجاوز المتبقي القابل للإرجاع (${remainingReturnable}) للصنف ${si.product_name}`);
      }

      const unitNetBeforeInvDisc = Number(si.line_total || 0) / Math.max(1, Number(si.quantity || 1));
      const unitRefund = round2(unitNetBeforeInvDisc * (1 - invDiscRatio) * taxMultiplier);
      const lineRefund = round2(unitRefund * qty);
      returnedAmount = round2(returnedAmount + lineRefund);
      returnedPieces += qty;

      // Update returned_qty on sale item
      await tx.run(
        'UPDATE pos_sale_items SET returned_qty = returned_qty + ? WHERE id = ?',
        [qty, siId]
      );

      // Restore variant stock
      const vr = await tx.get(
        'SELECT * FROM pos_product_variants WHERE id = ? AND branch_id = ? FOR UPDATE',
        [Number(si.variant_id), branchId]
      );
      if (vr) {
        const before = Math.trunc(Number(vr.stock_qty || 0));
        const after = before + qty;
        await tx.run(
          'UPDATE pos_product_variants SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [after, vr.id]
        );
        recordedReturns.push({
          sale_item_id: siId,
          variant_id: Number(si.variant_id),
          product_id: Number(si.product_id),
          product_name: si.product_name,
          sku: si.sku,
          color: si.color,
          size: si.size,
          quantity: qty,
          unit_refund: unitRefund,
          unit_cost: round3(vr.cost_price),
          qty_before: before,
          qty_after: after
        });
      }
    }

    // Handle exchange replacement items (deduct from inventory)
    let exchangeAmount = 0;
    let exchangePieces = 0;
    const recordedExchanges: any[] = [];

    if (returnType === 'exchange') {
      for (const exItem of exchangeInput) {
        const vid = Number(exItem?.variant_id);
        const qty = Math.max(1, Math.trunc(Number(exItem?.quantity || 1)));
        const vr = await tx.get(
          `SELECT v.*, p.name AS product_name, p.model_code
           FROM pos_product_variants v
           INNER JOIN pos_products p ON p.id = v.product_id
           WHERE v.id = ? AND v.branch_id = ?
           FOR UPDATE OF v`,
          [vid, branchId]
        );
        if (!vr) throw new Error(`الصنف البديل غير موجود (ID: ${vid})`);
        const before = Math.trunc(Number(vr.stock_qty || 0));
        if (before < qty) {
          throw new Error(`الكمية المتوفرة غير كافية للبديل: ${vr.product_name} (${vr.color}/${vr.size})`);
        }
        const defaultNetPrice = round2(Number(vr.sale_price || 0) * (1 - Number(vr.discount_percent || 0) / 100));
        const unitPrice = round2(exItem?.unit_price !== undefined ? exItem.unit_price : defaultNetPrice);
        const lineExTotal = round2(unitPrice * qty * taxMultiplier);
        exchangeAmount = round2(exchangeAmount + lineExTotal);
        exchangePieces += qty;

        const after = before - qty;
        await tx.run(
          'UPDATE pos_product_variants SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [after, vr.id]
        );

        recordedExchanges.push({
          variant_id: Number(vr.id),
          product_id: Number(vr.product_id),
          product_name: vr.product_name,
          sku: vr.sku,
          color: vr.color,
          size: vr.size,
          quantity: qty,
          unit_price: unitPrice,
          unit_cost: round3(vr.cost_price),
          qty_before: before,
          qty_after: after
        });
      }
    }

    // Price difference: positive => customer pays extra; negative => store refunds customer
    const priceDifference = round2(exchangeAmount - returnedAmount);

    // Update original sale status
    const updatedItems = await tx.all('SELECT quantity, returned_qty FROM pos_sale_items WHERE sale_id = ?', [originalSaleId]);
    const allReturned = updatedItems.every((it: any) => Number(it.returned_qty || 0) >= Number(it.quantity || 0));
    await tx.run(
      'UPDATE pos_sales SET status = ? WHERE id = ?',
      [allReturned ? 'returned' : 'partial_return', originalSaleId]
    );

    // Generate return number
    const dateCompact = returnDate.replace(/-/g, '');
    const cRow = await tx.get(
      'SELECT COUNT(*)::int AS cnt FROM pos_returns WHERE branch_id = ? AND return_date = ?',
      [branchId, returnDate]
    );
    const seq = String((cRow?.cnt || 0) + 1).padStart(3, '0');
    const returnNumber = `${returnType === 'exchange' ? 'EXC' : 'RET'}-${dateCompact}-${seq}`;

    const retIns = await tx.run(
      `INSERT INTO pos_returns (
        branch_id, return_number, original_sale_id, original_invoice_number,
        return_type, return_date, customer_id, customer_name,
        processed_by_user_id, processed_by_name,
        returned_amount, exchange_amount, price_difference,
        refund_method, card_channel, reason, items_json, synced_to_daily
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        branchId,
        returnNumber,
        originalSaleId,
        sale.invoice_number,
        returnType,
        returnDate,
        sale.customer_id || null,
        sale.customer_name || '',
        actorId,
        actorName,
        returnedAmount,
        exchangeAmount,
        priceDifference,
        refundMethod,
        cardChannel,
        String(payload?.reason || '').trim(),
        JSON.stringify({ returned_items: recordedReturns, exchange_items: recordedExchanges }),
        syncToDaily
      ]
    );
    const newRetId = Number(retIns.lastInsertRowid);

    // Log stock movements
    for (const r of recordedReturns) {
      await tx.run(
        `INSERT INTO pos_stock_movements (
          branch_id, variant_id, product_id, movement_type,
          qty_change, qty_before, qty_after, unit_cost,
          reference_type, reference_id, reference_number, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pos_return', ?, ?, ?, ?)`,
        [
          branchId,
          r.variant_id,
          r.product_id,
          returnType === 'exchange' ? 'exchange_in' : 'return',
          r.quantity,
          r.qty_before,
          r.qty_after,
          r.unit_cost,
          newRetId,
          returnNumber,
          `${returnType === 'exchange' ? 'مرتجع تبديل' : 'مرتجع فاتورة'} ${sale.invoice_number}`,
          actorName
        ]
      );
    }

    for (const ex of recordedExchanges) {
      await tx.run(
        `INSERT INTO pos_stock_movements (
          branch_id, variant_id, product_id, movement_type,
          qty_change, qty_before, qty_after, unit_cost,
          reference_type, reference_id, reference_number, notes, created_by
        ) VALUES (?, ?, ?, 'exchange_out', ?, ?, ?, ?, 'pos_return', ?, ?, ?, ?)`,
        [
          branchId,
          ex.variant_id,
          ex.product_id,
          -ex.quantity,
          ex.qty_before,
          ex.qty_after,
          ex.unit_cost,
          newRetId,
          returnNumber,
          `قطعة بديلة في تبديل ${sale.invoice_number}`,
          actorName
        ]
      );
    }

    // Sync price difference & pieces delta to Daily Journal
    if (syncToDaily) {
      const itemsDelta = exchangePieces - returnedPieces;
      await syncDeltaToDailySheetTx(tx, branchId, returnDate, {
        cashDelta: refundMethod === 'cash' ? priceDifference : 0,
        cardChannel,
        cardDelta: refundMethod === 'card' ? priceDifference : 0,
        itemsDelta
      });
    }

    return newRetId;
  });

  const rows = await getPosReturnsList(1, returnId);
  return rows[0];
}

export async function getPosReturnsList(limit = 50, exactId?: number): Promise<PosReturnRecord[]> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const res = exactId
    ? await pool.query('SELECT * FROM pos_returns WHERE id = $1 AND branch_id = $2', [exactId, branchId])
    : await pool.query('SELECT * FROM pos_returns WHERE branch_id = $1 ORDER BY id DESC LIMIT $2', [branchId, limit]);

  return res.rows.map((r: any) => {
    let parsed = { returned_items: [], exchange_items: [] };
    try {
      parsed = JSON.parse(r.items_json || '{}');
    } catch {}
    return {
      id: Number(r.id),
      branch_id: Number(r.branch_id),
      return_number: String(r.return_number),
      original_sale_id: Number(r.original_sale_id),
      original_invoice_number: String(r.original_invoice_number),
      return_type: r.return_type === 'exchange' ? 'exchange' : 'return',
      return_date: String(r.return_date),
      customer_id: r.customer_id ? Number(r.customer_id) : null,
      customer_name: String(r.customer_name || ''),
      processed_by_user_id: r.processed_by_user_id ? Number(r.processed_by_user_id) : null,
      processed_by_name: String(r.processed_by_name || ''),
      returned_amount: round2(r.returned_amount),
      exchange_amount: round2(r.exchange_amount),
      price_difference: round2(r.price_difference),
      refund_method: r.refund_method === 'card' ? 'card' : 'cash',
      card_channel: sanitizeCardChannel(r.card_channel),
      reason: String(r.reason || ''),
      items_json: {
        returned_items: Array.isArray(parsed?.returned_items) ? parsed.returned_items : [],
        exchange_items: Array.isArray(parsed?.exchange_items) ? parsed.exchange_items : []
      },
      synced_to_daily: Boolean(r.synced_to_daily),
      created_at: r.created_at
    };
  });
}

// =========================================================================
// STOCK MOVEMENTS, MANUAL ADJUSTMENTS & SUPPLIER PURCHASES (WEIGHTED AVG COST)
// =========================================================================
export async function getPosStockMovements(options?: {
  variantId?: number;
  type?: string;
  limit?: number;
  hideCost?: boolean;
}): Promise<PosStockMovement[]> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const params: any[] = [branchId];
  let where = 'WHERE m.branch_id = $1';

  if (options?.variantId) {
    params.push(options.variantId);
    where += ` AND m.variant_id = $${params.length}`;
  }
  if (options?.type && options.type !== 'all') {
    params.push(options.type);
    where += ` AND m.movement_type = $${params.length}`;
  }
  const lim = Math.min(300, Math.max(1, Number(options?.limit || 100)));
  params.push(lim);

  const res = await pool.query(
    `SELECT
       m.*,
       p.name AS product_name,
       p.model_code,
       v.sku,
       v.color,
       v.size
     FROM pos_stock_movements m
     INNER JOIN pos_product_variants v ON v.id = m.variant_id
     INNER JOIN pos_products p ON p.id = m.product_id
     ${where}
     ORDER BY m.id DESC
     LIMIT $${params.length}`,
    params
  );

  return res.rows.map((r: any) => ({
    id: Number(r.id),
    branch_id: Number(r.branch_id),
    variant_id: Number(r.variant_id),
    product_id: Number(r.product_id),
    movement_type: r.movement_type,
    qty_change: Math.trunc(Number(r.qty_change || 0)),
    qty_before: Math.trunc(Number(r.qty_before || 0)),
    qty_after: Math.trunc(Number(r.qty_after || 0)),
    unit_cost: options?.hideCost ? 0 : round3(r.unit_cost),
    reference_type: String(r.reference_type || ''),
    reference_id: r.reference_id ? Number(r.reference_id) : null,
    reference_number: String(r.reference_number || ''),
    notes: String(r.notes || ''),
    created_by: String(r.created_by || ''),
    created_at: r.created_at,
    product_name: String(r.product_name || ''),
    model_code: String(r.model_code || ''),
    sku: String(r.sku || ''),
    color: String(r.color || ''),
    size: String(r.size || '')
  }));
}

export async function adjustPosVariantStock(
  payload: { variant_id: number; mode: 'set' | 'delta'; quantity: number; notes?: string },
  actorName = 'مدير'
): Promise<PosVariant> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const variantId = Number(payload?.variant_id);
  const qtyVal = Math.trunc(Number(payload?.quantity || 0));

  const updated = await withTransaction(async (tx) => {
    const vr = await tx.get(
      'SELECT * FROM pos_product_variants WHERE id = ? AND branch_id = ? FOR UPDATE',
      [variantId, branchId]
    );
    if (!vr) throw new Error('المتغير غير موجود');

    const before = Math.trunc(Number(vr.stock_qty || 0));
    const after = payload.mode === 'set' ? Math.max(0, qtyVal) : Math.max(0, before + qtyVal);
    const change = after - before;

    await tx.run(
      'UPDATE pos_product_variants SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [after, variantId]
    );

    if (change !== 0) {
      await tx.run(
        `INSERT INTO pos_stock_movements (
          branch_id, variant_id, product_id, movement_type,
          qty_change, qty_before, qty_after, unit_cost,
          reference_type, reference_id, reference_number, notes, created_by
        ) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, 'stock_audit', ?, ?, ?, ?)`,
        [
          branchId,
          variantId,
          Number(vr.product_id),
          change,
          before,
          after,
          round3(vr.cost_price),
          variantId,
          vr.sku,
          String(payload?.notes || 'جرد / تعديل مخزون يدوي').trim(),
          actorName
        ]
      );
    }
    return { ...vr, stock_qty: after };
  });

  return mapVariantRow(updated, false);
}

/**
 * Receive purchase stock from an existing ERP Supplier:
 * 1. Updates variant stock_qty
 * 2. Computes Weighted Average Cost (متوسط التكلفة المرجح)
 * 3. Logs 'purchase' in pos_stock_movements
 * 4. Optionally creates a linked Supplier Invoice + Items in existing ERP `supplier_invoices` & `supplier_invoice_items`!
 */
export async function receivePosPurchaseFromSupplier(
  payload: any,
  actorName = 'مدير'
): Promise<{ supplier_invoice_id: number | null; total_cost: number; total_pieces: number }> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const items = Array.isArray(payload?.items) ? payload.items : [];
  if (items.length === 0) throw new Error('يرجى إضافة صنف واحد على الأقل للتوريد');

  const supplierId = payload?.supplier_id ? Number(payload.supplier_id) : null;
  const supplierName = String(payload?.supplier_name || '').trim();
  const invoiceDate = String(payload?.invoice_date || '').trim() || getAmmanDateString();
  const invoiceNumber = String(payload?.invoice_number || '').trim() || `PUR-${invoiceDate.replace(/-/g, '')}`;
  const paidAmount = Math.max(0, round2(payload?.paid_amount));
  const syncSupplierInvoice = payload?.sync_supplier_invoice !== false && Boolean(supplierId || supplierName);
  const notes = String(payload?.notes || '').trim();

  const invoiceLinesForErp: any[] = [];
  let totalCost = 0;
  let totalPieces = 0;

  // Step 1: Update variants with Weighted Average Cost & log stock movements
  await withTransaction(async (tx) => {
    for (const line of items) {
      const vid = Number(line?.variant_id);
      const addedQty = Math.max(1, Math.trunc(Number(line?.quantity || 0)));
      const purchaseUnitCost = Math.max(0, round3(line?.unit_cost));

      const vr = await tx.get(
        `SELECT v.*, p.name AS product_name, p.model_code, p.category, p.fabric, p.season
         FROM pos_product_variants v
         INNER JOIN pos_products p ON p.id = v.product_id
         WHERE v.id = ? AND v.branch_id = ?
         FOR UPDATE OF v`,
        [vid, branchId]
      );
      if (!vr) throw new Error(`الصنف غير موجود (ID: ${vid})`);

      const oldQty = Math.max(0, Math.trunc(Number(vr.stock_qty || 0)));
      const oldCost = Math.max(0, round3(vr.cost_price));
      const newQty = oldQty + addedQty;

      // Weighted Average Cost formula
      const newAvgCost =
        newQty > 0
          ? round3(((oldQty * oldCost) + (addedQty * purchaseUnitCost)) / newQty)
          : purchaseUnitCost;

      await tx.run(
        `UPDATE pos_product_variants
         SET stock_qty = ?, cost_price = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND branch_id = ?`,
        [newQty, newAvgCost, vid, branchId]
      );

      await tx.run(
        `INSERT INTO pos_stock_movements (
          branch_id, variant_id, product_id, movement_type,
          qty_change, qty_before, qty_after, unit_cost,
          reference_type, reference_id, reference_number, notes, created_by
        ) VALUES (?, ?, ?, 'purchase', ?, ?, ?, ?, 'supplier_purchase', ?, ?, ?, ?)`,
        [
          branchId,
          vid,
          Number(vr.product_id),
          addedQty,
          oldQty,
          newQty,
          purchaseUnitCost,
          supplierId,
          invoiceNumber,
          `توريد من المورد: ${supplierName || 'مورد'} (متوسط التكلفة الجديد: ${newAvgCost})`,
          actorName
        ]
      );

      const lineTotal = round2(addedQty * purchaseUnitCost);
      totalCost = round2(totalCost + lineTotal);
      totalPieces += addedQty;

      invoiceLinesForErp.push({
        item_category: vr.category || 'ملابس',
        fabric_description: vr.fabric || vr.color || '',
        model_description: `${vr.product_name} (${vr.color} / ${vr.size})`,
        model_number: vr.model_code || vr.sku,
        season: vr.season || '',
        quantity: addedQty,
        unit_price: purchaseUnitCost,
        line_total: lineTotal
      });
    }
  });

  // Step 2: Sync directly into existing ERP `supplier_invoices` + `supplier_invoice_items` (so Suppliers & Goods Cost reflect it!)
  let supplierInvoiceId: number | null = null;
  if (syncSupplierInvoice && (supplierId || supplierName)) {
    const createdInv = await db.createSupplierInvoice({
      supplier_id: supplierId,
      supplier_name: supplierName,
      invoice_date: invoiceDate,
      invoice_number: invoiceNumber,
      invoice_amount: totalCost,
      discount_amount: 0,
      return_amount: 0,
      paid_amount: paidAmount,
      notes: notes || `فاتورة توريد مخزون POS (${totalPieces} قطعة)`,
      items: invoiceLinesForErp
    });
    supplierInvoiceId = createdInv?.id ? Number(createdInv.id) : null;
  }

  return {
    supplier_invoice_id: supplierInvoiceId,
    total_cost: totalCost,
    total_pieces: totalPieces
  };
}

// =========================================================================
// CUSTOMERS (Reusing existing ERP `contacts` table with type = 'customer')
// =========================================================================
export async function getPosCustomers(search = '') {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const params: any[] = [branchId];
  let where = "WHERE c.branch_id = $1 AND c.type = 'customer'";
  if (search && search.trim()) {
    params.push(`%${search.trim()}%`);
    where += ` AND (c.name ILIKE $${params.length} OR COALESCE(c.phone, '') ILIKE $${params.length})`;
  }
  const res = await pool.query(
    `SELECT
       c.id, c.branch_id, c.name, COALESCE(c.phone, '') AS phone,
       COALESCE(c.email, '') AS email, COALESCE(c.address, '') AS address, c.created_at,
       COUNT(s.id)::int AS total_orders,
       COALESCE(SUM(s.total_amount), 0) AS total_spent,
       MAX(s.sale_date) AS last_order_date
     FROM contacts c
     LEFT JOIN pos_sales s ON s.customer_id = c.id AND s.branch_id = c.branch_id
     ${where}
     GROUP BY c.id
     ORDER BY total_spent DESC, c.id DESC`,
    params
  );

  return res.rows.map((r: any) => ({
    id: Number(r.id),
    branch_id: Number(r.branch_id),
    name: String(r.name),
    phone: String(r.phone || ''),
    email: String(r.email || ''),
    address: String(r.address || ''),
    total_orders: Math.trunc(Number(r.total_orders || 0)),
    total_spent: round2(r.total_spent),
    last_order_date: r.last_order_date || null,
    created_at: r.created_at
  }));
}

export async function createPosCustomer(payload: {
  name: string;
  phone?: string;
  email?: string;
  address?: string;
}) {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const name = String(payload?.name || '').trim();
  if (!name) throw new Error('اسم العميل مطلوب');
  const phone = String(payload?.phone || '').trim();

  const ins = await pool.query(
    `INSERT INTO contacts (branch_id, type, name, phone, email, address, opening_balance)
     VALUES ($1, 'customer', $2, $3, $4, $5, 0)
     RETURNING *`,
    [branchId, name, phone, String(payload?.email || '').trim(), String(payload?.address || '').trim()]
  );
  const c = ins.rows[0];
  return {
    id: Number(c.id),
    branch_id: Number(c.branch_id),
    name: String(c.name),
    phone: String(c.phone || ''),
    email: String(c.email || ''),
    address: String(c.address || ''),
    total_orders: 0,
    total_spent: 0,
    last_order_date: null,
    created_at: c.created_at
  };
}

// =========================================================================
// DASHBOARD ANALYTICS & REPORTS
// =========================================================================
export async function getPosDashboard(options?: {
  from?: string;
  to?: string;
  hideCost?: boolean;
}): Promise<PosDashboardData> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const hideCost = Boolean(options?.hideCost);

  const today = getAmmanDateString();
  const monthStart = `${today.slice(0, 7)}-01`;
  const from = String(options?.from || '').trim() || monthStart;
  const to = String(options?.to || '').trim() || today;

  const [
    todayRes,
    periodRes,
    returnsRes,
    topModelsRes,
    topSizesRes,
    topColorsRes,
    trendRes,
    lowStockRes,
    invSummaryRes
  ] = await Promise.all([
    pool.query(
      `SELECT
         COALESCE(SUM(s.total_amount), 0) AS sales,
         COUNT(s.id)::int AS invoices,
         COALESCE(SUM(s.gross_profit), 0) AS profit,
         COALESCE((SELECT SUM(si.quantity - si.returned_qty) FROM pos_sale_items si INNER JOIN pos_sales s2 ON s2.id = si.sale_id WHERE s2.branch_id = $1 AND s2.sale_date = $2), 0)::int AS items_sold
       FROM pos_sales s
       WHERE s.branch_id = $1 AND s.sale_date = $2`,
      [branchId, today]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(s.total_amount), 0) AS sales,
         COUNT(s.id)::int AS invoices,
         COALESCE(SUM(s.total_cost), 0) AS cogs,
         COALESCE(SUM(s.gross_profit), 0) AS profit,
         COALESCE(SUM(GREATEST(0, s.paid_cash - s.change_amount)), 0) AS cash_total,
         COALESCE(SUM(s.paid_card), 0) AS card_total,
         SUM(CASE WHEN s.payment_method = 'mixed' THEN 1 ELSE 0 END)::int AS mixed_count,
         COALESCE((SELECT SUM(si.quantity - si.returned_qty) FROM pos_sale_items si INNER JOIN pos_sales s2 ON s2.id = si.sale_id WHERE s2.branch_id = $1 AND s2.sale_date >= $2 AND s2.sale_date <= $3), 0)::int AS items_sold
       FROM pos_sales s
       WHERE s.branch_id = $1 AND s.sale_date >= $2 AND s.sale_date <= $3`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(returned_amount), 0) AS returned_total,
         COALESCE(SUM(exchange_amount), 0) AS exchange_total
       FROM pos_returns
       WHERE branch_id = $1 AND return_date >= $2 AND return_date <= $3`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT
         si.product_id,
         MAX(si.product_name) AS product_name,
         MAX(si.model_code) AS model_code,
         COALESCE(MAX(p.category), 'عام') AS category,
         SUM(si.quantity - si.returned_qty)::int AS qty_sold,
         COALESCE(SUM(si.line_total), 0) AS revenue,
         COALESCE(SUM(si.line_profit), 0) AS profit
       FROM pos_sale_items si
       INNER JOIN pos_sales s ON s.id = si.sale_id
       LEFT JOIN pos_products p ON p.id = si.product_id
       WHERE s.branch_id = $1 AND s.sale_date >= $2 AND s.sale_date <= $3
       GROUP BY si.product_id
       ORDER BY qty_sold DESC, revenue DESC
       LIMIT 8`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT
         COALESCE(NULLIF(si.size, ''), 'غير محدد') AS size,
         SUM(si.quantity - si.returned_qty)::int AS qty_sold,
         COALESCE(SUM(si.line_total), 0) AS revenue
       FROM pos_sale_items si
       INNER JOIN pos_sales s ON s.id = si.sale_id
       WHERE s.branch_id = $1 AND s.sale_date >= $2 AND s.sale_date <= $3
       GROUP BY 1
       ORDER BY qty_sold DESC
       LIMIT 8`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT
         COALESCE(NULLIF(si.color, ''), 'غير محدد') AS color,
         SUM(si.quantity - si.returned_qty)::int AS qty_sold,
         COALESCE(SUM(si.line_total), 0) AS revenue
       FROM pos_sale_items si
       INNER JOIN pos_sales s ON s.id = si.sale_id
       WHERE s.branch_id = $1 AND s.sale_date >= $2 AND s.sale_date <= $3
       GROUP BY 1
       ORDER BY qty_sold DESC
       LIMIT 8`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT
         sale_date,
         COALESCE(SUM(total_amount), 0) AS sales,
         COUNT(id)::int AS invoices,
         COALESCE(SUM(gross_profit), 0) AS profit
       FROM pos_sales
       WHERE branch_id = $1 AND sale_date >= $2 AND sale_date <= $3
       GROUP BY sale_date
       ORDER BY sale_date ASC`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT
         v.*, p.name AS product_name, p.name_en AS product_name_en,
         p.model_code, p.category, p.brand
       FROM pos_product_variants v
       INNER JOIN pos_products p ON p.id = v.product_id
       WHERE v.branch_id = $1 AND p.is_active = TRUE AND v.stock_qty <= v.min_stock_alert
       ORDER BY v.stock_qty ASC, v.id ASC
       LIMIT 30`,
      [branchId]
    ),
    pool.query(
      `SELECT
         COUNT(DISTINCT p.id)::int AS total_products,
         COUNT(v.id)::int AS total_variants,
         COALESCE(SUM(v.stock_qty), 0)::int AS total_pieces,
         SUM(CASE WHEN v.stock_qty > 0 AND v.stock_qty <= v.min_stock_alert THEN 1 ELSE 0 END)::int AS low_stock_count,
         SUM(CASE WHEN v.stock_qty <= 0 THEN 1 ELSE 0 END)::int AS out_of_stock_count,
         COALESCE(SUM(v.stock_qty * v.cost_price), 0) AS inv_cost,
         COALESCE(SUM(v.stock_qty * v.sale_price), 0) AS inv_retail
       FROM pos_products p
       LEFT JOIN pos_product_variants v ON v.product_id = p.id
       WHERE p.branch_id = $1 AND p.is_active = TRUE`,
      [branchId]
    )
  ]);

  const td = todayRes.rows[0] || {};
  const pd = periodRes.rows[0] || {};
  const rt = returnsRes.rows[0] || {};
  const inv = invSummaryRes.rows[0] || {};

  const periodSales = round2(pd.sales);
  const periodReturns = round2(Math.max(0, Number(rt.returned_total || 0) - Number(rt.exchange_total || 0)));
  const periodNetSales = round2(Math.max(0, periodSales - periodReturns));
  const periodCogs = round2(pd.cogs);
  const periodProfit = round2(pd.profit);
  const marginPct = periodSales > 0 ? round2((periodProfit / periodSales) * 100) : 0;

  const frequentReturnAlerts = await getFrequentReturnAlerts();

  return {
    period: { from, to },
    today_sales: round2(td.sales),
    today_invoices: Math.trunc(Number(td.invoices || 0)),
    today_items_sold: Math.trunc(Number(td.items_sold || 0)),
    today_profit: hideCost ? null : round2(td.profit),
    period_sales: periodSales,
    period_returns: periodReturns,
    period_net_sales: periodNetSales,
    period_invoices: Math.trunc(Number(pd.invoices || 0)),
    period_items_sold: Math.trunc(Number(pd.items_sold || 0)),
    period_cogs: hideCost ? null : periodCogs,
    period_gross_profit: hideCost ? null : periodProfit,
    period_margin_percent: hideCost ? null : marginPct,
    payment_breakdown: {
      cash: round2(pd.cash_total),
      card: round2(pd.card_total),
      mixed_count: Math.trunc(Number(pd.mixed_count || 0))
    },
    top_products: topModelsRes.rows.map((r: any) => ({
      product_id: Number(r.product_id),
      product_name: String(r.product_name),
      model_code: String(r.model_code || ''),
      category: String(r.category || ''),
      qty_sold: Math.trunc(Number(r.qty_sold || 0)),
      revenue: round2(r.revenue),
      profit: hideCost ? null : round2(r.profit)
    })),
    top_sizes: topSizesRes.rows.map((r: any) => ({
      size: String(r.size),
      qty_sold: Math.trunc(Number(r.qty_sold || 0)),
      revenue: round2(r.revenue)
    })),
    top_colors: topColorsRes.rows.map((r: any) => ({
      color: String(r.color),
      qty_sold: Math.trunc(Number(r.qty_sold || 0)),
      revenue: round2(r.revenue)
    })),
    daily_trend: trendRes.rows.map((r: any) => ({
      sale_date: String(r.sale_date),
      sales: round2(r.sales),
      invoices: Math.trunc(Number(r.invoices || 0)),
      profit: hideCost ? null : round2(r.profit)
    })),
    low_stock_variants: lowStockRes.rows.map((r: any) => mapVariantRow(r, hideCost)),
    frequent_return_alerts: frequentReturnAlerts,
    inventory_summary: {
      total_products: Math.trunc(Number(inv.total_products || 0)),
      total_variants: Math.trunc(Number(inv.total_variants || 0)),
      total_pieces: Math.trunc(Number(inv.total_pieces || 0)),
      low_stock_count: Math.trunc(Number(inv.low_stock_count || 0)),
      out_of_stock_count: Math.trunc(Number(inv.out_of_stock_count || 0)),
      inventory_cost_value: hideCost ? null : round2(inv.inv_cost),
      inventory_retail_value: round2(inv.inv_retail)
    }
  };
}

// =========================================================================
// PROFIT-SHARE PARTNERS (Manager-Only, Pure Net Profit Share — Separated from Assets/Capital)
// =========================================================================
export async function getPosProfitShareReport(options?: {
  from?: string;
  to?: string;
}): Promise<PosProfitShareReport> {
  await initPosSchema();
  const branchId = await resolveBranchId();

  const today = getAmmanDateString();
  const monthStart = `${today.slice(0, 7)}-01`;
  const from = String(options?.from || '').trim() || monthStart;
  const to = String(options?.to || '').trim() || today;

  const [salesRes, returnsRes, erpExpRes, quickExpRes, partnersRes, payoutsRes, allPayoutsRes] = await Promise.all([
    pool.query(
      `SELECT
         COALESCE(SUM(total_amount), 0) AS gross_sales,
         COALESCE(SUM(total_cost), 0) AS sales_cogs
       FROM pos_sales
       WHERE branch_id = $1 AND sale_date >= $2 AND sale_date <= $3`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT returned_amount, exchange_amount, price_difference, items_json
       FROM pos_returns
       WHERE branch_id = $1 AND return_date >= $2 AND return_date <= $3`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT COALESCE(SUM(i.amount1), 0) AS total_erp_expenses
       FROM daily_sheet_items i
       INNER JOIN daily_sheets s ON s.id = i.sheet_id
       WHERE s.branch_id = $1
         AND s.sheet_date >= $2 AND s.sheet_date <= $3
         AND i.category IN ('internal_expense', 'internal_expenses', 'employee_advance', 'employee_advances', 'operational_expense', 'fixed_expense', 'fixed_expenses')
         AND COALESCE(i.amount1, 0) > 0`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT * FROM pos_quick_expenses
       WHERE branch_id = $1 AND expense_date >= $2 AND expense_date <= $3
       ORDER BY expense_date DESC, id DESC`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT * FROM pos_profit_partners
       WHERE branch_id = $1 AND is_active = TRUE
       ORDER BY id ASC`,
      [branchId]
    ),
    pool.query(
      `SELECT pp.*, p.name AS partner_name
       FROM pos_partner_payouts pp
       INNER JOIN pos_profit_partners p ON p.id = pp.partner_id
       WHERE pp.branch_id = $1 AND pp.payout_date >= $2 AND pp.payout_date <= $3
       ORDER BY pp.payout_date DESC, pp.id DESC`,
      [branchId, from, to]
    ),
    pool.query(
      `SELECT partner_id, COALESCE(SUM(amount), 0) AS total_paid
       FROM pos_partner_payouts
       WHERE branch_id = $1
       GROUP BY partner_id`,
      [branchId]
    )
  ]);

  const grossSales = round2(salesRes.rows[0]?.gross_sales);
  const salesCogs = round2(salesRes.rows[0]?.sales_cogs);

  let returnsTotal = 0;
  let exchangesTotal = 0;
  let returnedCogs = 0;
  let exchangeCogs = 0;

  for (const r of returnsRes.rows) {
    returnsTotal = round2(returnsTotal + Number(r.returned_amount || 0));
    exchangesTotal = round2(exchangesTotal + Number(r.exchange_amount || 0));
    try {
      const parsed = JSON.parse(r.items_json || '{}');
      const rItems = Array.isArray(parsed?.returned_items) ? parsed.returned_items : [];
      const exItems = Array.isArray(parsed?.exchange_items) ? parsed.exchange_items : [];
      for (const it of rItems) {
        returnedCogs = round2(returnedCogs + Number(it.unit_cost || 0) * Number(it.quantity || 0));
      }
      for (const it of exItems) {
        exchangeCogs = round2(exchangeCogs + Number(it.unit_cost || 0) * Number(it.quantity || 0));
      }
    } catch {}
  }

  const netSales = round2(grossSales - returnsTotal + exchangesTotal);
  const netCogs = round2(Math.max(0, salesCogs - returnedCogs + exchangeCogs));
  const grossProfit = round2(netSales - netCogs);

  const erpOperatingExpenses = round2(erpExpRes.rows[0]?.total_erp_expenses);
  const quickExpenses: PosQuickExpense[] = quickExpRes.rows.map((e: any) => ({
    id: Number(e.id),
    branch_id: Number(e.branch_id),
    expense_date: String(e.expense_date),
    category: String(e.category || 'مصاريف تشغيلية'),
    description: String(e.description || ''),
    amount: round2(e.amount),
    created_by: String(e.created_by || ''),
    created_at: e.created_at
  }));
  const quickExpensesTotal = round2(quickExpenses.reduce((acc, e) => acc + e.amount, 0));
  const totalOperatingExpenses = round2(erpOperatingExpenses + quickExpensesTotal);

  const trueNetProfit = round2(grossProfit - totalOperatingExpenses);
  const distributableProfit = Math.max(0, trueNetProfit);

  const periodPaidByPartner = new Map<number, number>();
  const payouts: PosPartnerPayout[] = payoutsRes.rows.map((row: any) => {
    const pid = Number(row.partner_id);
    const amt = round2(row.amount);
    periodPaidByPartner.set(pid, round2((periodPaidByPartner.get(pid) || 0) + amt));
    return {
      id: Number(row.id),
      branch_id: Number(row.branch_id),
      partner_id: pid,
      partner_name: String(row.partner_name || ''),
      payout_date: String(row.payout_date),
      amount: amt,
      payment_method: String(row.payment_method || 'cash'),
      period_from: String(row.period_from || ''),
      period_to: String(row.period_to || ''),
      notes: String(row.notes || ''),
      created_by: String(row.created_by || ''),
      created_at: row.created_at
    };
  });

  const allTimePaidByPartner = new Map<number, number>();
  for (const row of allPayoutsRes.rows) {
    allTimePaidByPartner.set(Number(row.partner_id), round2(row.total_paid));
  }

  let totalPartnersPercent = 0;
  const partners: PosProfitPartner[] = partnersRes.rows.map((p: any) => {
    const id = Number(p.id);
    const pct = round2(p.profit_share_percent);
    totalPartnersPercent = round2(totalPartnersPercent + pct);
    const entitlement = round2(distributableProfit * (pct / 100));
    const periodPaid = round2(periodPaidByPartner.get(id) || 0);
    const periodRemaining = round2(entitlement - periodPaid);
    return {
      id,
      branch_id: Number(p.branch_id),
      name: String(p.name || ''),
      phone: String(p.phone || ''),
      profit_share_percent: pct,
      notes: String(p.notes || ''),
      is_active: p.is_active !== false,
      created_at: p.created_at,
      period_entitlement: entitlement,
      period_paid: periodPaid,
      period_remaining: periodRemaining,
      total_paid_all_time: round2(allTimePaidByPartner.get(id) || 0)
    };
  });

  return {
    period: { from, to },
    gross_sales: grossSales,
    returns_total: returnsTotal,
    exchanges_total: exchangesTotal,
    net_sales: netSales,
    sales_cogs: salesCogs,
    returned_cogs: returnedCogs,
    exchange_cogs: exchangeCogs,
    net_cogs: netCogs,
    gross_profit: grossProfit,
    erp_operating_expenses: erpOperatingExpenses,
    quick_expenses_total: quickExpensesTotal,
    total_operating_expenses: totalOperatingExpenses,
    true_net_profit: trueNetProfit,
    total_partners_percent: totalPartnersPercent,
    owner_remaining_percent: round2(Math.max(0, 100 - totalPartnersPercent)),
    partners,
    payouts,
    quick_expenses: quickExpenses
  };
}

export async function createPosProfitPartner(payload: {
  name: string;
  phone?: string;
  profit_share_percent: number;
  notes?: string;
}) {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const name = String(payload?.name || '').trim();
  const pct = round2(payload?.profit_share_percent);
  if (!name) throw new Error('اسم الشريك مطلوب');
  if (pct <= 0 || pct > 100) throw new Error('نسبة الشريك يجب أن تكون أكبر من 0 وأقل أو تساوي 100%');

  const existingSumRes = await pool.query(
    'SELECT COALESCE(SUM(profit_share_percent), 0) AS total_pct FROM pos_profit_partners WHERE branch_id = $1 AND is_active = TRUE',
    [branchId]
  );
  const currentSum = round2(existingSumRes.rows[0]?.total_pct);
  if (currentSum + pct > 100.001) {
    throw new Error(`مجموع نسب الشركاء سيتجاوز 100% (الحالي: ${currentSum}%، المتاح: ${round2(100 - currentSum)}%)`);
  }

  const ins = await pool.query(
    `INSERT INTO pos_profit_partners (branch_id, name, phone, profit_share_percent, notes, is_active)
     VALUES ($1, $2, $3, $4, $5, TRUE)
     RETURNING *`,
    [branchId, name, String(payload?.phone || '').trim(), pct, String(payload?.notes || '').trim()]
  );
  return ins.rows[0];
}

export async function updatePosProfitPartner(
  partnerId: number,
  payload: { name?: string; phone?: string; profit_share_percent?: number; notes?: string }
) {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const existing = await pool.query(
    'SELECT * FROM pos_profit_partners WHERE id = $1 AND branch_id = $2',
    [partnerId, branchId]
  );
  if (!existing.rows[0]) throw new Error('الشريك غير موجود');

  const pct =
    payload?.profit_share_percent !== undefined
      ? round2(payload.profit_share_percent)
      : round2(existing.rows[0].profit_share_percent);
  if (pct <= 0 || pct > 100) throw new Error('نسبة الشريك يجب أن تكون بين 0.01% و 100%');

  const otherSumRes = await pool.query(
    'SELECT COALESCE(SUM(profit_share_percent), 0) AS total_pct FROM pos_profit_partners WHERE branch_id = $1 AND is_active = TRUE AND id != $2',
    [branchId, partnerId]
  );
  const otherSum = round2(otherSumRes.rows[0]?.total_pct);
  if (otherSum + pct > 100.001) {
    throw new Error(`مجموع نسب الشركاء سيتجاوز 100% (المتاح: ${round2(100 - otherSum)}%)`);
  }

  const upd = await pool.query(
    `UPDATE pos_profit_partners
     SET name = $1, phone = $2, profit_share_percent = $3, notes = $4, updated_at = CURRENT_TIMESTAMP
     WHERE id = $5 AND branch_id = $6
     RETURNING *`,
    [
      String(payload?.name ?? existing.rows[0].name).trim(),
      String(payload?.phone ?? existing.rows[0].phone).trim(),
      pct,
      String(payload?.notes ?? existing.rows[0].notes).trim(),
      partnerId,
      branchId
    ]
  );
  return upd.rows[0];
}

export async function deletePosProfitPartner(partnerId: number): Promise<void> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  await pool.query('DELETE FROM pos_profit_partners WHERE id = $1 AND branch_id = $2', [partnerId, branchId]);
}

export async function createPosPartnerPayout(
  payload: {
    partner_id: number;
    payout_date?: string;
    amount: number;
    payment_method?: string;
    period_from?: string;
    period_to?: string;
    notes?: string;
  },
  actorName = 'المدير'
) {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const partnerId = Number(payload?.partner_id);
  const amount = round2(payload?.amount);
  if (!partnerId) throw new Error('يرجى اختيار الشريك');
  if (amount <= 0) throw new Error('يجب أن يكون مبلغ الدفعة أكبر من صفر');

  const pCheck = await pool.query(
    'SELECT id FROM pos_profit_partners WHERE id = $1 AND branch_id = $2',
    [partnerId, branchId]
  );
  if (!pCheck.rows[0]) throw new Error('الشريك غير موجود في هذا الفرع');

  const payoutDate = String(payload?.payout_date || '').trim() || getAmmanDateString();
  const ins = await pool.query(
    `INSERT INTO pos_partner_payouts (
      branch_id, partner_id, payout_date, amount, payment_method, period_from, period_to, notes, created_by
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    RETURNING *`,
    [
      branchId,
      partnerId,
      payoutDate,
      amount,
      String(payload?.payment_method || 'cash').trim(),
      String(payload?.period_from || '').trim(),
      String(payload?.period_to || '').trim(),
      String(payload?.notes || '').trim(),
      actorName
    ]
  );
  return ins.rows[0];
}

export async function deletePosPartnerPayout(payoutId: number): Promise<void> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  await pool.query('DELETE FROM pos_partner_payouts WHERE id = $1 AND branch_id = $2', [payoutId, branchId]);
}

export async function createPosQuickExpense(
  payload: { expense_date?: string; category?: string; description: string; amount: number },
  actorName = 'المدير'
) {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const description = String(payload?.description || '').trim();
  const amount = round2(payload?.amount);
  if (!description) throw new Error('بيان المصروف مطلوب');
  if (amount <= 0) throw new Error('قيمة المصروف يجب أن تكون أكبر من صفر');
  const expenseDate = String(payload?.expense_date || '').trim() || getAmmanDateString();
  const ins = await pool.query(
    `INSERT INTO pos_quick_expenses (branch_id, expense_date, category, description, amount, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      branchId,
      expenseDate,
      String(payload?.category || 'مصاريف تشغيلية').trim() || 'مصاريف تشغيلية',
      description,
      amount,
      actorName
    ]
  );
  return ins.rows[0];
}

export async function deletePosQuickExpense(expenseId: number): Promise<void> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  await pool.query('DELETE FROM pos_quick_expenses WHERE id = $1 AND branch_id = $2', [expenseId, branchId]);
}

// =========================================================================
// SHIFT CLOSING / DAILY Z-REPORT (Cashier + Manager Safe — Zero Cost/Profit Exposure)
// =========================================================================
export async function getPosShiftSummary(dateStr?: string): Promise<{
  summary: PosShiftSummary;
  closings: PosShiftClosingRecord[];
}> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const shiftDate = String(dateStr || '').trim() || getAmmanDateString();

  const [salesRes, returnsRes, closingsRes] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(s.id)::int AS invoices_count,
         COALESCE(SUM(s.total_amount), 0) AS gross_sales,
         COALESCE(SUM(GREATEST(0, s.paid_cash - s.change_amount)), 0) AS cash_sales,
         COALESCE(SUM(s.paid_card), 0) AS card_sales,
         COALESCE(SUM(CASE WHEN s.card_channel = 'sales_visa' THEN s.paid_card ELSE 0 END), 0) AS visa_sales,
         COALESCE(SUM(CASE WHEN s.card_channel = 'sales_ittihad' THEN s.paid_card ELSE 0 END), 0) AS ittihad_sales,
         COALESCE(SUM(CASE WHEN s.card_channel = 'sales_ittihad_qr' THEN s.paid_card ELSE 0 END), 0) AS ittihad_qr_sales,
         COALESCE(SUM(CASE WHEN s.card_channel = 'sales_cliq' THEN s.paid_card ELSE 0 END), 0) AS cliq_sales,
         COALESCE((SELECT SUM(si.quantity - si.returned_qty) FROM pos_sale_items si INNER JOIN pos_sales s2 ON s2.id = si.sale_id WHERE s2.branch_id = $1 AND s2.sale_date = $2), 0)::int AS net_items_sold
       FROM pos_sales s
       WHERE s.branch_id = $1 AND s.sale_date = $2`,
      [branchId, shiftDate]
    ),
    pool.query(
      `SELECT
         COUNT(id)::int AS returns_count,
         COALESCE(SUM(CASE WHEN refund_method = 'cash' THEN price_difference ELSE 0 END), 0) AS cash_returns_net,
         COALESCE(SUM(CASE WHEN refund_method = 'card' THEN price_difference ELSE 0 END), 0) AS card_returns_net
       FROM pos_returns
       WHERE branch_id = $1 AND return_date = $2`,
      [branchId, shiftDate]
    ),
    pool.query(
      `SELECT * FROM pos_shift_closings
       WHERE branch_id = $1
       ORDER BY shift_date DESC, id DESC
       LIMIT 30`,
      [branchId]
    )
  ]);

  const s = salesRes.rows[0] || {};
  const r = returnsRes.rows[0] || {};

  const cashSales = round2(s.cash_sales);
  const cashReturnsNet = round2(r.cash_returns_net);
  const expectedCashFromSales = round2(cashSales + cashReturnsNet);

  const summary: PosShiftSummary = {
    shift_date: shiftDate,
    invoices_count: Math.trunc(Number(s.invoices_count || 0)),
    returns_count: Math.trunc(Number(r.returns_count || 0)),
    net_items_sold: Math.trunc(Number(s.net_items_sold || 0)),
    gross_sales: round2(s.gross_sales),
    cash_sales: cashSales,
    card_sales: round2(s.card_sales),
    visa_sales: round2(s.visa_sales),
    ittihad_sales: round2(s.ittihad_sales),
    ittihad_qr_sales: round2(s.ittihad_qr_sales),
    cliq_sales: round2(s.cliq_sales),
    cash_returns_net: cashReturnsNet,
    card_returns_net: round2(r.card_returns_net),
    expected_cash_from_sales: expectedCashFromSales
  };

  const closings: PosShiftClosingRecord[] = closingsRes.rows.map((row: any) => ({
    id: Number(row.id),
    branch_id: Number(row.branch_id),
    shift_date: String(row.shift_date),
    closed_by_user_id: row.closed_by_user_id ? Number(row.closed_by_user_id) : null,
    closed_by_name: String(row.closed_by_name || ''),
    opening_cash: round2(row.opening_cash),
    cash_sales: round2(row.cash_sales),
    card_sales: round2(row.card_sales),
    cliq_sales: round2(row.cliq_sales),
    other_card_sales: round2(row.other_card_sales),
    cash_returns: round2(row.cash_returns),
    card_returns: round2(row.card_returns),
    expected_drawer_cash: round2(row.expected_drawer_cash),
    actual_drawer_cash: round2(row.actual_drawer_cash),
    variance_amount: round2(row.variance_amount),
    invoices_count: Math.trunc(Number(row.invoices_count || 0)),
    returns_count: Math.trunc(Number(row.returns_count || 0)),
    items_sold: Math.trunc(Number(row.items_sold || 0)),
    notes: String(row.notes || ''),
    created_at: row.created_at
  }));

  return { summary, closings };
}

export async function createPosShiftClosing(
  payload: { shift_date?: string; opening_cash?: number; actual_drawer_cash: number; notes?: string },
  user?: { id?: number; full_name?: string; username?: string } | null
): Promise<PosShiftClosingRecord> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const shiftDate = String(payload?.shift_date || '').trim() || getAmmanDateString();
  const openingCash = Math.max(0, round2(payload?.opening_cash));
  const actualDrawerCash = Math.max(0, round2(payload?.actual_drawer_cash));

  const { summary } = await getPosShiftSummary(shiftDate);
  const expectedDrawerCash = round2(openingCash + summary.expected_cash_from_sales);
  const varianceAmount = round2(actualDrawerCash - expectedDrawerCash);
  const otherCardSales = round2(summary.visa_sales + summary.ittihad_sales + summary.ittihad_qr_sales);

  const ins = await pool.query(
    `INSERT INTO pos_shift_closings (
      branch_id, shift_date, closed_by_user_id, closed_by_name,
      opening_cash, cash_sales, card_sales, cliq_sales, other_card_sales,
      cash_returns, card_returns, expected_drawer_cash, actual_drawer_cash, variance_amount,
      invoices_count, returns_count, items_sold, notes
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
    RETURNING *`,
    [
      branchId,
      shiftDate,
      user?.id ? Number(user.id) : null,
      String(user?.full_name || user?.username || 'كاشير').trim(),
      openingCash,
      summary.cash_sales,
      summary.card_sales,
      summary.cliq_sales,
      otherCardSales,
      summary.cash_returns_net,
      summary.card_returns_net,
      expectedDrawerCash,
      actualDrawerCash,
      varianceAmount,
      summary.invoices_count,
      summary.returns_count,
      summary.net_items_sold,
      String(payload?.notes || '').trim()
    ]
  );

  const row = ins.rows[0];
  return {
    id: Number(row.id),
    branch_id: Number(row.branch_id),
    shift_date: String(row.shift_date),
    closed_by_user_id: row.closed_by_user_id ? Number(row.closed_by_user_id) : null,
    closed_by_name: String(row.closed_by_name || ''),
    opening_cash: round2(row.opening_cash),
    cash_sales: round2(row.cash_sales),
    card_sales: round2(row.card_sales),
    cliq_sales: round2(row.cliq_sales),
    other_card_sales: round2(row.other_card_sales),
    cash_returns: round2(row.cash_returns),
    card_returns: round2(row.card_returns),
    expected_drawer_cash: round2(row.expected_drawer_cash),
    actual_drawer_cash: round2(row.actual_drawer_cash),
    variance_amount: round2(row.variance_amount),
    invoices_count: Math.trunc(Number(row.invoices_count || 0)),
    returns_count: Math.trunc(Number(row.returns_count || 0)),
    items_sold: Math.trunc(Number(row.items_sold || 0)),
    notes: String(row.notes || ''),
    created_at: row.created_at
  };
}

// =========================================================================
// SEED DATA FOR MENSWEAR CLOTHING STORE (ألبسة رجالية فقط)
// =========================================================================
export async function seedPosSampleData(actorName = 'النظام'): Promise<{
  products_created: number;
  variants_created: number;
  customers_created: number;
  removed_legacy_women_items: number;
}> {
  await initPosSchema();
  const branchId = await resolveBranchId();

  // Clean up any legacy women's demo product (e.g. DR-601) if it has no sales
  const legacyWomen = await pool.query(
    `SELECT id FROM pos_products
     WHERE branch_id = $1 AND (model_code = 'DR-601' OR category = 'ملابس نسائية')`,
    [branchId]
  );
  let removedLegacyWomen = 0;
  for (const row of legacyWomen.rows) {
    const soldCheck = await pool.query('SELECT COUNT(*)::int AS cnt FROM pos_sale_items WHERE product_id = $1', [row.id]);
    if ((soldCheck.rows[0]?.cnt || 0) === 0) {
      await pool.query('DELETE FROM pos_products WHERE id = $1 AND branch_id = $2', [row.id, branchId]);
    } else {
      await pool.query('UPDATE pos_products SET is_active = FALSE WHERE id = $1 AND branch_id = $2', [row.id, branchId]);
    }
    removedLegacyWomen++;
  }

  const existingModelsRes = await pool.query(
    'SELECT model_code FROM pos_products WHERE branch_id = $1 AND is_active = TRUE',
    [branchId]
  );
  const existingModels = new Set<string>(existingModelsRes.rows.map((r: any) => String(r.model_code || '').trim().toUpperCase()));

  const demoCatalog = [
    {
      name: 'قميص رسمي أوكسفورد قطن فاخر',
      name_en: 'Men Classic Oxford Formal Shirt',
      model_code: 'MSH-101',
      category: 'قمصان رسمية',
      brand: 'Nadeem Classic',
      season: 'كل المواسم',
      fabric: 'قطن 100% مصري',
      variants: [
        { sku: 'MSH101-WHT-M', barcode: '6281001010011', color: 'أبيض', size: 'M', cost_price: 9.5, sale_price: 22, discount_percent: 0, stock_qty: 14, min_stock_alert: 3 },
        { sku: 'MSH101-WHT-L', barcode: '6281001010028', color: 'أبيض', size: 'L', cost_price: 9.5, sale_price: 22, discount_percent: 0, stock_qty: 10, min_stock_alert: 3 },
        { sku: 'MSH101-SKY-L', barcode: '6281001010035', color: 'سماوي', size: 'L', cost_price: 9.5, sale_price: 22, discount_percent: 0, stock_qty: 2, min_stock_alert: 3 },
        { sku: 'MSH101-NVY-XL', barcode: '6281001010042', color: 'كحلي', size: 'XL', cost_price: 9.5, sale_price: 22, discount_percent: 10, stock_qty: 8, min_stock_alert: 3 }
      ]
    },
    {
      name: 'بنطلون قماش كلاسيك تركي',
      name_en: 'Men Classic Tailored Dress Trousers',
      model_code: 'MTR-108',
      category: 'بناطيل قماش',
      brand: 'Istanbul Tailor',
      season: 'كل المواسم',
      fabric: 'صوف بارد ليكرا',
      variants: [
        { sku: 'MTR108-CHR-32', barcode: '6281001080010', color: 'رمادي فحمي', size: '32', cost_price: 11.5, sale_price: 27, discount_percent: 0, stock_qty: 10, min_stock_alert: 3 },
        { sku: 'MTR108-BLK-34', barcode: '6281001080027', color: 'أسود', size: '34', cost_price: 11.5, sale_price: 27, discount_percent: 0, stock_qty: 13, min_stock_alert: 3 },
        { sku: 'MTR108-NVY-36', barcode: '6281001080034', color: 'كحلي', size: '36', cost_price: 11.5, sale_price: 27, discount_percent: 0, stock_qty: 2, min_stock_alert: 3 }
      ]
    },
    {
      name: 'بنطلون جينز سليم فيت رجالي',
      name_en: 'Men Slim Fit Turkish Denim Jeans',
      model_code: 'MJN-205',
      category: 'بناطيل جينز',
      brand: 'Istanbul Denim',
      season: 'كل المواسم',
      fabric: 'دنيم ليكرا مريح',
      variants: [
        { sku: 'MJN205-BLU-32', barcode: '6281002050015', color: 'أزرق داكن', size: '32', cost_price: 12, sale_price: 28, discount_percent: 0, stock_qty: 12, min_stock_alert: 3 },
        { sku: 'MJN205-BLU-34', barcode: '6281002050022', color: 'أزرق داكن', size: '34', cost_price: 12, sale_price: 28, discount_percent: 0, stock_qty: 15, min_stock_alert: 3 },
        { sku: 'MJN205-BLK-34', barcode: '6281002050039', color: 'أسود', size: '34', cost_price: 12.5, sale_price: 29, discount_percent: 0, stock_qty: 0, min_stock_alert: 3 },
        { sku: 'MJN205-BLK-36', barcode: '6281002050046', color: 'أسود', size: '36', cost_price: 12.5, sale_price: 29, discount_percent: 0, stock_qty: 7, min_stock_alert: 3 }
      ]
    },
    {
      name: 'تيشيرت بولو بيكيه رجالي',
      name_en: 'Men Pique Cotton Polo Shirt',
      model_code: 'MPL-302',
      category: 'بولو وتيشيرتات',
      brand: 'Nadeem Sport',
      season: 'صيفي',
      fabric: 'قطن بيكيه',
      variants: [
        { sku: 'MPL302-OLV-S', barcode: '6281003020013', color: 'زيتي', size: 'S', cost_price: 6.5, sale_price: 15, discount_percent: 0, stock_qty: 10, min_stock_alert: 3 },
        { sku: 'MPL302-OLV-M', barcode: '6281003020020', color: 'زيتي', size: 'M', cost_price: 6.5, sale_price: 15, discount_percent: 0, stock_qty: 18, min_stock_alert: 3 },
        { sku: 'MPL302-WHT-L', barcode: '6281003020037', color: 'أبيض', size: 'L', cost_price: 6.5, sale_price: 15, discount_percent: 0, stock_qty: 12, min_stock_alert: 3 }
      ]
    },
    {
      name: 'تيشيرت قطن كاجوال رجالي',
      name_en: 'Men Heavy Cotton Casual Tee',
      model_code: 'MTS-315',
      category: 'بولو وتيشيرتات',
      brand: 'Urban Line',
      season: 'صيفي / ربيعي',
      fabric: 'قطن كومباكت 240GSM',
      variants: [
        { sku: 'MTS315-BLK-M', barcode: '6281003150013', color: 'أسود', size: 'M', cost_price: 5.5, sale_price: 13, discount_percent: 0, stock_qty: 16, min_stock_alert: 4 },
        { sku: 'MTS315-BEG-L', barcode: '6281003150020', color: 'بيج', size: 'L', cost_price: 5.5, sale_price: 13, discount_percent: 0, stock_qty: 14, min_stock_alert: 4 },
        { sku: 'MTS315-NVY-XL', barcode: '6281003150037', color: 'كحلي', size: 'XL', cost_price: 5.5, sale_price: 13, discount_percent: 10, stock_qty: 3, min_stock_alert: 4 }
      ]
    },
    {
      name: 'جاكيت جلد بومبر رجالي',
      name_en: 'Men Leather Bomber Jacket',
      model_code: 'MJK-408',
      category: 'جاكيتات ومعاطف',
      brand: 'Nadeem Premium',
      season: 'شتوي',
      fabric: 'جلد فاخر مبطن',
      variants: [
        { sku: 'MJK408-BLK-L', barcode: '6281004080012', color: 'أسود', size: 'L', cost_price: 24, sale_price: 55, discount_percent: 0, stock_qty: 6, min_stock_alert: 2 },
        { sku: 'MJK408-BRN-XL', barcode: '6281004080029', color: 'بني', size: 'XL', cost_price: 24, sale_price: 55, discount_percent: 0, stock_qty: 4, min_stock_alert: 2 }
      ]
    },
    {
      name: 'بدلة رجالية رسمية سليم فيت (قطعتين)',
      name_en: 'Men 2-Piece Slim Fit Formal Suit',
      model_code: 'MSU-501',
      category: 'بدل رسمية',
      brand: 'Royal Tailor',
      season: 'كل المواسم',
      fabric: 'صوف تركي فاخر',
      variants: [
        { sku: 'MSU501-NVY-48', barcode: '6281005010010', color: 'كحلي ملكي', size: '48', cost_price: 45, sale_price: 110, discount_percent: 0, stock_qty: 5, min_stock_alert: 2 },
        { sku: 'MSU501-NVY-50', barcode: '6281005010027', color: 'كحلي ملكي', size: '50', cost_price: 45, sale_price: 110, discount_percent: 0, stock_qty: 6, min_stock_alert: 2 },
        { sku: 'MSU501-BLK-52', barcode: '6281005010034', color: 'أسود', size: '52', cost_price: 45, sale_price: 110, discount_percent: 0, stock_qty: 1, min_stock_alert: 2 }
      ]
    },
    {
      name: 'حزام جلد طبيعي رجالي كلاسيك',
      name_en: 'Men Genuine Leather Belt',
      model_code: 'MAC-601',
      category: 'إكسسوارات رجالية',
      brand: 'Nadeem Leather',
      season: 'كل المواسم',
      fabric: 'جلد طبيعي 100%',
      variants: [
        { sku: 'MAC601-BLK-115', barcode: '6281006010017', color: 'أسود', size: '115cm', cost_price: 4.5, sale_price: 12, discount_percent: 0, stock_qty: 15, min_stock_alert: 3 },
        { sku: 'MAC601-BRN-115', barcode: '6281006010024', color: 'بني', size: '115cm', cost_price: 4.5, sale_price: 12, discount_percent: 0, stock_qty: 12, min_stock_alert: 3 }
      ]
    }
  ];

  let productsCreated = 0;
  let variantsCreated = 0;

  for (const item of demoCatalog) {
    if (existingModels.has(item.model_code.toUpperCase())) continue;
    await createPosProduct(item, actorName);
    productsCreated++;
    variantsCreated += item.variants.length;
  }

  // Seed 3 sample menswear customers if none exist in contacts (type='customer')
  let customersCreated = 0;
  const custCount = await pool.query(
    "SELECT COUNT(*)::int AS cnt FROM contacts WHERE branch_id = $1 AND type = 'customer'",
    [branchId]
  );
  if ((custCount.rows[0]?.cnt || 0) === 0) {
    const sampleCustomers = [
      { name: 'أحمد العلي', phone: '0795123456', address: 'عمان - الشميساني' },
      { name: 'طارق حداد', phone: '0788654321', address: 'عمان - عبدون' },
      { name: 'خالد الزعبي', phone: '0777987654', address: 'الزرقاء - الجديد' }
    ];
    for (const c of sampleCustomers) {
      await createPosCustomer(c);
      customersCreated++;
    }
  }

  return {
    products_created: productsCreated,
    variants_created: variantsCreated,
    customers_created: customersCreated,
    removed_legacy_women_items: removedLegacyWomen
  };
}


// =========================================================================
// FREQUENT RETURN / EXCHANGE ANOMALY ALERTS (Detect Fit/Sizing Defects Early)
// =========================================================================
export async function getFrequentReturnAlerts(): Promise<PosFrequentReturnAlert[]> {
  await initPosSchema();
  const branchId = await resolveBranchId();

  const [soldRes, retRes] = await Promise.all([
    pool.query(
      `SELECT
         si.product_id,
         MAX(si.product_name) AS product_name,
         MAX(si.model_code) AS model_code,
         COALESCE(MAX(p.category), 'عام') AS category,
         COALESCE(SUM(si.quantity), 0)::int AS total_sold_qty,
         COALESCE(SUM(si.returned_qty), 0)::int AS total_returned_qty
       FROM pos_sale_items si
       INNER JOIN pos_sales s ON s.id = si.sale_id
       LEFT JOIN pos_products p ON p.id = si.product_id
       WHERE s.branch_id = $1
       GROUP BY si.product_id
       HAVING COALESCE(SUM(si.returned_qty), 0) >= 2`,
      [branchId]
    ),
    pool.query(
      `SELECT items_json, reason FROM pos_returns WHERE branch_id = $1 ORDER BY id DESC LIMIT 200`,
      [branchId]
    )
  ]);

  const eventsByProd = new Map<number, { events: number; sizes: Map<string, number>; reasons: Map<string, number> }>();
  for (const row of retRes.rows) {
    try {
      const parsed = JSON.parse(row.items_json || '{}');
      const rItems = Array.isArray(parsed?.returned_items) ? parsed.returned_items : [];
      const seenProdsInEvent = new Set<number>();
      for (const it of rItems) {
        const pid = Number(it.product_id || 0);
        if (!pid) continue;
        if (!eventsByProd.has(pid)) {
          eventsByProd.set(pid, { events: 0, sizes: new Map(), reasons: new Map() });
        }
        const entry = eventsByProd.get(pid)!;
        if (!seenProdsInEvent.has(pid)) {
          entry.events++;
          seenProdsInEvent.add(pid);
        }
        const sz = String(it.size || '').trim();
        if (sz) entry.sizes.set(sz, (entry.sizes.get(sz) || 0) + Number(it.quantity || 1));
        const rsn = String(row.reason || '').trim();
        if (rsn) entry.reasons.set(rsn, (entry.reasons.get(rsn) || 0) + 1);
      }
    } catch {}
  }

  return soldRes.rows
    .map((r: any) => {
      const pid = Number(r.product_id);
      const sold = Math.max(1, Math.trunc(Number(r.total_sold_qty || 0)));
      const ret = Math.trunc(Number(r.total_returned_qty || 0));
      const meta = eventsByProd.get(pid);
      const topSizes = meta
        ? Array.from(meta.sizes.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0])
        : [];
      const topReasons = meta
        ? Array.from(meta.reasons.entries()).sort((a, b) => b[1] - a[1]).slice(0, 2).map((x) => x[0])
        : [];
      return {
        product_id: pid,
        product_name: String(r.product_name || ''),
        model_code: String(r.model_code || ''),
        category: String(r.category || ''),
        total_sold_qty: sold,
        total_returned_qty: ret,
        return_events_count: meta?.events || ret,
        return_rate_percent: round2((ret / sold) * 100),
        top_sizes_returned: topSizes,
        top_reasons: topReasons
      };
    })
    .filter((a) => a.total_returned_qty >= 2 || a.return_rate_percent >= 20)
    .sort((a, b) => b.total_returned_qty - a.total_returned_qty);
}

// =========================================================================
// PHYSICAL STOCKTAKE / INVENTORY AUDIT (Non-Blocking Partial or Full Audit)
// =========================================================================
export async function listPosStocktakes(limit = 30): Promise<PosStocktakeSession[]> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const res = await pool.query(
    'SELECT * FROM pos_stocktake_sessions WHERE branch_id = $1 ORDER BY id DESC LIMIT $2',
    [branchId, limit]
  );
  return res.rows.map(mapStocktakeRow);
}

function mapStocktakeRow(r: any): PosStocktakeSession {
  return {
    id: Number(r.id),
    branch_id: Number(r.branch_id),
    session_code: String(r.session_code || ''),
    scope_category: String(r.scope_category || 'all'),
    scope_color: String(r.scope_color || 'all'),
    status: r.status === 'committed' ? 'committed' : 'draft',
    total_variants: Math.trunc(Number(r.total_variants || 0)),
    matched_count: Math.trunc(Number(r.matched_count || 0)),
    shortage_count: Math.trunc(Number(r.shortage_count || 0)),
    overage_count: Math.trunc(Number(r.overage_count || 0)),
    total_variance_qty: Math.trunc(Number(r.total_variance_qty || 0)),
    total_variance_cost: round2(r.total_variance_cost),
    reason: String(r.reason || ''),
    created_by: String(r.created_by || ''),
    committed_by: String(r.committed_by || ''),
    created_at: r.created_at,
    committed_at: r.committed_at || null
  };
}

export async function getPosStocktakeById(sessionId: number): Promise<PosStocktakeSession | null> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const sRes = await pool.query(
    'SELECT * FROM pos_stocktake_sessions WHERE id = $1 AND branch_id = $2',
    [sessionId, branchId]
  );
  if (!sRes.rows[0]) return null;
  const iRes = await pool.query(
    'SELECT * FROM pos_stocktake_items WHERE session_id = $1 ORDER BY id ASC',
    [sessionId]
  );
  const session = mapStocktakeRow(sRes.rows[0]);
  session.items = iRes.rows.map((it: any) => ({
    id: Number(it.id),
    session_id: Number(it.session_id),
    variant_id: Number(it.variant_id),
    product_id: Number(it.product_id),
    product_name: String(it.product_name || ''),
    model_code: String(it.model_code || ''),
    sku: String(it.sku || ''),
    barcode: String(it.barcode || ''),
    color: String(it.color || ''),
    size: String(it.size || ''),
    system_qty: Math.trunc(Number(it.system_qty || 0)),
    counted_qty: Math.trunc(Number(it.counted_qty || 0)),
    variance_qty: Math.trunc(Number(it.variance_qty || 0)),
    unit_cost: round3(it.unit_cost),
    reason: String(it.reason || '')
  }));
  return session;
}

export async function createPosStocktakeSession(
  payload: { scope_category?: string; scope_color?: string; reason?: string; start_from_zero?: boolean },
  actorName = 'المدير'
): Promise<PosStocktakeSession> {
  await initPosSchema();
  const branchId = await resolveBranchId();
  const scopeCategory = String(payload?.scope_category || 'all').trim() || 'all';
  const scopeColor = String(payload?.scope_color || 'all').trim() || 'all';
  const startFromZero = Boolean(payload?.start_from_zero);

  const params: any[] = [branchId];
  let where = 'WHERE v.branch_id = $1 AND p.is_active = TRUE';
  if (scopeCategory !== 'all') {
    params.push(scopeCategory);
    where += ` AND p.category = $${params.length}`;
  }
  if (scopeColor !== 'all') {
    params.push(scopeColor);
    where += ` AND v.color = $${params.length}`;
  }

  const varRes = await pool.query(
    `SELECT v.*, p.name AS product_name, p.model_code
     FROM pos_product_variants v
     INNER JOIN pos_products p ON p.id = v.product_id
     ${where}
     ORDER BY p.name ASC, v.color ASC, v.size ASC`,
    params
  );

  if (varRes.rows.length === 0) {
    throw new Error('لا توجد أصناف مطابقة لنطاق الجرد المحدد');
  }

  const dateCompact = getAmmanDateString().replace(/-/g, '');
  const countRow = await pool.query(
    'SELECT COUNT(*)::int AS cnt FROM pos_stocktake_sessions WHERE branch_id = $1',
    [branchId]
  );
  const seq = String((countRow.rows[0]?.cnt || 0) + 1).padStart(3, '0');
  const sessionCode = `AUD-${dateCompact}-${seq}`;

  const sessionId = await withTransaction(async (tx) => {
    const ins = await tx.run(
      `INSERT INTO pos_stocktake_sessions (
        branch_id, session_code, scope_category, scope_color, status,
        total_variants, matched_count, shortage_count, overage_count,
        total_variance_qty, total_variance_cost, reason, created_by
      ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, 0, ?, ?, ?, ?)`,
      [
        branchId,
        sessionCode,
        scopeCategory,
        scopeColor,
        varRes.rows.length,
        startFromZero ? 0 : varRes.rows.length,
        startFromZero ? varRes.rows.filter((r: any) => Number(r.stock_qty || 0) > 0).length : 0,
        startFromZero ? -varRes.rows.reduce((a: number, r: any) => a + Number(r.stock_qty || 0), 0) : 0,
        0,
        String(payload?.reason || 'جرد دوري للمخزون').trim(),
        actorName
      ]
    );
    const sid = Number(ins.lastInsertRowid);

    for (const v of varRes.rows) {
      const sysQty = Math.trunc(Number(v.stock_qty || 0));
      const initCount = startFromZero ? 0 : sysQty;
      const variance = initCount - sysQty;
      await tx.run(
        `INSERT INTO pos_stocktake_items (
          session_id, variant_id, product_id, product_name, model_code, sku, barcode,
          color, size, system_qty, counted_qty, variance_qty, unit_cost, reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
        [
          sid,
          Number(v.id),
          Number(v.product_id),
          String(v.product_name || ''),
          String(v.model_code || ''),
          String(v.sku || ''),
          String(v.barcode || ''),
          String(v.color || ''),
          String(v.size || ''),
          sysQty,
          initCount,
          variance,
          round3(v.cost_price)
        ]
      );
    }
    return sid;
  });

  return (await getPosStocktakeById(sessionId))!;
}

export async function updatePosStocktakeItems(
  sessionId: number,
  items: Array<{ id?: number; variant_id: number; counted_qty: number; reason?: string }>,
  sessionReason?: string
): Promise<PosStocktakeSession> {
  await initPosSchema();
  const branchId = await resolveBranchId();

  await withTransaction(async (tx) => {
    const sess = await tx.get(
      'SELECT * FROM pos_stocktake_sessions WHERE id = ? AND branch_id = ? FOR UPDATE',
      [sessionId, branchId]
    );
    if (!sess) throw new Error('جلسة الجرد غير موجودة');
    if (sess.status === 'committed') throw new Error('تم اعتماد جلسة الجرد هذه بالفعل ولا يمكن تعديلها');

    for (const line of items) {
      const counted = Math.max(0, Math.trunc(Number(line.counted_qty || 0)));
      const existing = await tx.get(
        'SELECT * FROM pos_stocktake_items WHERE session_id = ? AND variant_id = ?',
        [sessionId, Number(line.variant_id)]
      );
      if (existing) {
        const variance = counted - Math.trunc(Number(existing.system_qty || 0));
        await tx.run(
          'UPDATE pos_stocktake_items SET counted_qty = ?, variance_qty = ?, reason = ? WHERE id = ?',
          [counted, variance, String(line.reason ?? existing.reason ?? '').trim(), existing.id]
        );
      }
    }

    const allItems = await tx.all('SELECT * FROM pos_stocktake_items WHERE session_id = ?', [sessionId]);
    let matched = 0;
    let shortage = 0;
    let overage = 0;
    let totalVarQty = 0;
    let totalVarCost = 0;
    for (const it of allItems) {
      const vq = Math.trunc(Number(it.variance_qty || 0));
      if (vq === 0) matched++;
      else if (vq < 0) shortage++;
      else overage++;
      totalVarQty += vq;
      totalVarCost = round2(totalVarCost + vq * Number(it.unit_cost || 0));
    }

    await tx.run(
      `UPDATE pos_stocktake_sessions
       SET matched_count = ?, shortage_count = ?, overage_count = ?,
           total_variance_qty = ?, total_variance_cost = ?,
           reason = COALESCE(NULLIF(?, ''), reason)
       WHERE id = ?`,
      [matched, shortage, overage, totalVarQty, totalVarCost, String(sessionReason || '').trim(), sessionId]
    );
  });

  return (await getPosStocktakeById(sessionId))!;
}

export async function commitPosStocktakeSession(
  sessionId: number,
  defaultReason = 'تسوية جرد فعلي',
  actorName = 'المدير'
): Promise<PosStocktakeSession> {
  await initPosSchema();
  const branchId = await resolveBranchId();

  await withTransaction(async (tx) => {
    const sess = await tx.get(
      'SELECT * FROM pos_stocktake_sessions WHERE id = ? AND branch_id = ? FOR UPDATE',
      [sessionId, branchId]
    );
    if (!sess) throw new Error('جلسة الجرد غير موجودة');
    if (sess.status === 'committed') throw new Error('تم اعتماد جلسة الجرد مسبقاً');

    const items = await tx.all('SELECT * FROM pos_stocktake_items WHERE session_id = ? ORDER BY id ASC', [sessionId]);
    let matched = 0;
    let shortage = 0;
    let overage = 0;
    let totalVarQty = 0;
    let totalVarCost = 0;

    for (const it of items) {
      const vr = await tx.get(
        'SELECT * FROM pos_product_variants WHERE id = ? AND branch_id = ? FOR UPDATE',
        [Number(it.variant_id), branchId]
      );
      if (!vr) continue;

      const liveSystemQty = Math.trunc(Number(vr.stock_qty || 0));
      const countedQty = Math.max(0, Math.trunc(Number(it.counted_qty || 0)));
      const diff = countedQty - liveSystemQty;
      const unitCost = round3(vr.cost_price);

      // Update item snapshot against live qty at commit time
      await tx.run(
        'UPDATE pos_stocktake_items SET system_qty = ?, variance_qty = ?, unit_cost = ? WHERE id = ?',
        [liveSystemQty, diff, unitCost, it.id]
      );

      if (diff === 0) matched++;
      else if (diff < 0) shortage++;
      else overage++;
      totalVarQty += diff;
      totalVarCost = round2(totalVarCost + diff * unitCost);

      if (diff !== 0) {
        await tx.run(
          'UPDATE pos_product_variants SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [countedQty, vr.id]
        );
        const itemReason = String(it.reason || defaultReason || sess.reason || 'تسوية جرد فعلي').trim();
        await tx.run(
          `INSERT INTO pos_stock_movements (
            branch_id, variant_id, product_id, movement_type,
            qty_change, qty_before, qty_after, unit_cost,
            reference_type, reference_id, reference_number, notes, created_by
          ) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, 'stocktake', ?, ?, ?, ?)`,
          [
            branchId,
            Number(vr.id),
            Number(vr.product_id),
            diff,
            liveSystemQty,
            countedQty,
            unitCost,
            sessionId,
            sess.session_code,
            `جرد فعلي (${sess.session_code}): ${itemReason}`,
            actorName
          ]
        );
      }
    }

    await tx.run(
      `UPDATE pos_stocktake_sessions
       SET status = 'committed',
           matched_count = ?, shortage_count = ?, overage_count = ?,
           total_variance_qty = ?, total_variance_cost = ?,
           committed_by = ?, committed_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [matched, shortage, overage, totalVarQty, totalVarCost, actorName, sessionId]
    );
  });

  return (await getPosStocktakeById(sessionId))!;
}

// =========================================================================
// CLEAN RESET FOR GO-LIVE (Protected by Double Confirmation — Never Touches Users/Settings)
// =========================================================================
export async function resetPosForGoLive(payload: {
  mode: 'transactions_only' | 'full_branch_clean';
  zero_stock_quantities?: boolean;
  clear_daily_sales?: boolean;
  confirm_text: string;
}): Promise<{
  mode: string;
  branch_id: number;
  cleared_sales: number;
  cleared_returns: number;
  cleared_movements: number;
  cleared_products: number;
}> {
  await initPosSchema();
  const branchId = await resolveBranchId();

  const confirmText = String(payload?.confirm_text || '').trim();
  const validPhrases = ['تصفير للبدء الفعلي', 'RESET GO-LIVE', 'reset go-live'];
  if (!validPhrases.includes(confirmText)) {
    throw new Error('كلمة التأكيد غير مطابقة — يرجى كتابة "تصفير للبدء الفعلي" بالضبط للمتابعة');
  }

  const mode = payload?.mode === 'full_branch_clean' ? 'full_branch_clean' : 'transactions_only';

  return await withTransaction(async (tx) => {
    const salesCnt = await tx.get('SELECT COUNT(*)::int AS cnt FROM pos_sales WHERE branch_id = ?', [branchId]);
    const retCnt = await tx.get('SELECT COUNT(*)::int AS cnt FROM pos_returns WHERE branch_id = ?', [branchId]);
    const movCnt = await tx.get('SELECT COUNT(*)::int AS cnt FROM pos_stock_movements WHERE branch_id = ?', [branchId]);
    const prodCnt = await tx.get('SELECT COUNT(*)::int AS cnt FROM pos_products WHERE branch_id = ?', [branchId]);

    // 1. Always clear transactional POS records for active branch
    await tx.run('DELETE FROM pos_returns WHERE branch_id = ?', [branchId]);
    await tx.run('DELETE FROM pos_sales WHERE branch_id = ?', [branchId]);
    await tx.run('DELETE FROM pos_stock_movements WHERE branch_id = ?', [branchId]);
    await tx.run('DELETE FROM pos_shift_closings WHERE branch_id = ?', [branchId]);
    await tx.run('DELETE FROM pos_partner_payouts WHERE branch_id = ?', [branchId]);
    await tx.run('DELETE FROM pos_quick_expenses WHERE branch_id = ?', [branchId]);
    await tx.run('DELETE FROM pos_stocktake_sessions WHERE branch_id = ?', [branchId]);

    let clearedProducts = 0;
    if (mode === 'full_branch_clean') {
      await tx.run('DELETE FROM pos_products WHERE branch_id = ?', [branchId]);
      await tx.run('DELETE FROM pos_profit_partners WHERE branch_id = ?', [branchId]);
      await tx.run("DELETE FROM contacts WHERE branch_id = ? AND type = 'customer'", [branchId]);
      clearedProducts = Number(prodCnt?.cnt || 0);
    } else if (payload?.zero_stock_quantities !== false) {
      await tx.run('UPDATE pos_product_variants SET stock_qty = 0, updated_at = CURRENT_TIMESTAMP WHERE branch_id = ?', [branchId]);
    }

    if (payload?.clear_daily_sales) {
      await tx.run(
        `UPDATE daily_sheets
         SET sales_cash = 0, sales_delivery = 0, sales_visa = 0, sales_ittihad = 0,
             sales_ittihad_qr = 0, sales_cliq = 0, sales_other = 0, sales_items_count = 0,
             updated_at = CURRENT_TIMESTAMP
         WHERE branch_id = ?`,
        [branchId]
      );
    }

    return {
      mode,
      branch_id: branchId,
      cleared_sales: Number(salesCnt?.cnt || 0),
      cleared_returns: Number(retCnt?.cnt || 0),
      cleared_movements: Number(movCnt?.cnt || 0),
      cleared_products: clearedProducts
    };
  });
}
