export type PosLang = 'ar' | 'en';

export type PosSubTab =
  | 'checkout'
  | 'inventory'
  | 'stocktake'
  | 'returns'
  | 'purchases'
  | 'customers'
  | 'shift'
  | 'partners'
  | 'dashboard';

export type PosDiscountType = 'percent' | 'fixed';
export type PosPaymentMethod = 'cash' | 'card' | 'mixed';
export type PosCardChannel = 'sales_visa' | 'sales_ittihad' | 'sales_ittihad_qr' | 'sales_cliq';

export interface PosVariant {
  id: number;
  branch_id: number;
  product_id: number;
  sku: string;
  barcode: string;
  color: string;
  size: string;
  cost_price: number;
  sale_price: number;
  discount_percent: number;
  stock_qty: number;
  min_stock_alert: number;
  created_at?: string;
  updated_at?: string;
  // Joined product info when flat
  product_name?: string;
  product_name_en?: string;
  model_code?: string;
  category?: string;
  brand?: string;
  season?: string;
  fabric?: string;
}

export interface PosProduct {
  id: number;
  branch_id: number;
  name: string;
  name_en: string;
  model_code: string;
  category: string;
  brand: string;
  season: string;
  fabric: string;
  description: string;
  image_url: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
  variants: PosVariant[];
  total_stock?: number;
  low_stock_count?: number;
}

export interface PosCartItem {
  variant_id: number;
  product_id: number;
  product_name: string;
  product_name_en: string;
  model_code: string;
  sku: string;
  barcode: string;
  color: string;
  size: string;
  unit_price: number;
  unit_cost: number;
  quantity: number;
  available_stock: number;
  discount_type: PosDiscountType;
  discount_value: number;
}

export interface PosSaleItem {
  id: number;
  sale_id: number;
  product_id: number;
  variant_id: number;
  product_name: string;
  model_code: string;
  sku: string;
  barcode: string;
  color: string;
  size: string;
  quantity: number;
  returned_qty: number;
  unit_cost: number;
  unit_price: number;
  discount_type: PosDiscountType;
  discount_value: number;
  discount_amount: number;
  line_total: number;
  line_profit: number;
}

export interface PosSale {
  id: number;
  branch_id: number;
  invoice_number: string;
  sale_date: string;
  day_name: string;
  customer_id: number | null;
  customer_name: string;
  customer_phone: string;
  cashier_user_id: number | null;
  cashier_name: string;
  subtotal: number;
  item_discount_total: number;
  invoice_discount_type: PosDiscountType;
  invoice_discount_value: number;
  invoice_discount_amount: number;
  tax_rate: number;
  tax_amount: number;
  total_amount: number;
  total_cost: number;
  gross_profit: number;
  payment_method: PosPaymentMethod;
  card_channel: PosCardChannel;
  paid_cash: number;
  paid_card: number;
  change_amount: number;
  status: 'completed' | 'partial_return' | 'returned';
  synced_to_daily: boolean;
  notes: string;
  created_at: string;
  items: PosSaleItem[];
}

export interface PosReturnItemPayload {
  sale_item_id: number;
  variant_id: number;
  quantity: number;
  product_name?: string;
  sku?: string;
  color?: string;
  size?: string;
  unit_refund?: number;
}

export interface PosExchangeItemPayload {
  variant_id: number;
  quantity: number;
  unit_price?: number;
  product_name?: string;
  sku?: string;
  color?: string;
  size?: string;
}

export interface PosReturnRecord {
  id: number;
  branch_id: number;
  return_number: string;
  original_sale_id: number;
  original_invoice_number: string;
  return_type: 'return' | 'exchange';
  return_date: string;
  customer_id: number | null;
  customer_name: string;
  processed_by_user_id: number | null;
  processed_by_name: string;
  returned_amount: number;
  exchange_amount: number;
  price_difference: number; // positive = customer pays extra, negative = store refunds customer
  refund_method: 'cash' | 'card';
  card_channel: PosCardChannel;
  reason: string;
  items_json: {
    returned_items: PosReturnItemPayload[];
    exchange_items: PosExchangeItemPayload[];
  };
  synced_to_daily: boolean;
  created_at: string;
}

export interface PosStockMovement {
  id: number;
  branch_id: number;
  variant_id: number;
  product_id: number;
  movement_type: 'purchase' | 'sale' | 'return' | 'exchange_in' | 'exchange_out' | 'adjustment' | 'seed';
  qty_change: number;
  qty_before: number;
  qty_after: number;
  unit_cost: number;
  reference_type: string;
  reference_id: number | null;
  reference_number: string;
  notes: string;
  created_by: string;
  created_at: string;
  // Joined
  product_name?: string;
  model_code?: string;
  sku?: string;
  color?: string;
  size?: string;
}

export interface PosCustomer {
  id: number;
  branch_id: number;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  total_orders: number;
  total_spent: number;
  last_order_date?: string | null;
  created_at?: string;
}

export interface PosSupplierOption {
  id: number | null;
  name: string;
}

export interface PosSettings {
  return_policy_ar: string;
  return_policy_en: string;
  receipt_footer_ar: string;
  receipt_footer_en: string;
  default_tax_rate: number;
  auto_sync_daily_journal: boolean;
  default_card_channel: PosCardChannel;
  store_phone: string;
  store_address: string;
  popular_sizes: string[];
}

export interface PosDashboardData {
  period: { from: string; to: string };
  today_sales: number;
  today_invoices: number;
  today_items_sold: number;
  today_profit: number | null;
  period_sales: number;
  period_returns: number;
  period_net_sales: number;
  period_invoices: number;
  period_items_sold: number;
  period_cogs: number | null;
  period_gross_profit: number | null;
  period_margin_percent: number | null;
  payment_breakdown: {
    cash: number;
    card: number;
    mixed_count: number;
  };
  top_products: Array<{
    product_id: number;
    product_name: string;
    model_code: string;
    category: string;
    qty_sold: number;
    revenue: number;
    profit: number | null;
  }>;
  top_sizes: Array<{ size: string; qty_sold: number; revenue: number }>;
  top_colors: Array<{ color: string; qty_sold: number; revenue: number }>;
  daily_trend: Array<{ sale_date: string; sales: number; invoices: number; profit: number | null }>;
  low_stock_variants: PosVariant[];
  frequent_return_alerts?: PosFrequentReturnAlert[];
  inventory_summary: {
    total_products: number;
    total_variants: number;
    total_pieces: number;
    low_stock_count: number;
    out_of_stock_count: number;
    inventory_cost_value: number | null;
    inventory_retail_value: number;
  };
}

export interface PosHeldCart {
  id: string;
  label: string;
  created_at: string;
  customer_id: string;
  customer_label: string;
  inv_discount_type: PosDiscountType;
  inv_discount_value: string;
  tax_rate: number;
  notes: string;
  items: PosCartItem[];
}

export interface PosProfitPartner {
  id: number;
  branch_id: number;
  name: string;
  phone: string;
  profit_share_percent: number;
  notes: string;
  is_active: boolean;
  created_at?: string;
  // Computed per selected period
  period_entitlement: number;
  period_paid: number;
  period_remaining: number;
  total_paid_all_time: number;
}

export interface PosPartnerPayout {
  id: number;
  branch_id: number;
  partner_id: number;
  partner_name: string;
  payout_date: string;
  amount: number;
  payment_method: string;
  period_from: string;
  period_to: string;
  notes: string;
  created_by: string;
  created_at: string;
}

export interface PosQuickExpense {
  id: number;
  branch_id: number;
  expense_date: string;
  category: string;
  description: string;
  amount: number;
  created_by: string;
  created_at: string;
}

export interface PosProfitShareReport {
  period: { from: string; to: string };
  gross_sales: number;
  returns_total: number;
  exchanges_total: number;
  net_sales: number;
  sales_cogs: number;
  returned_cogs: number;
  exchange_cogs: number;
  net_cogs: number;
  gross_profit: number;
  erp_operating_expenses: number;
  quick_expenses_total: number;
  total_operating_expenses: number;
  true_net_profit: number;
  total_partners_percent: number;
  owner_remaining_percent: number;
  partners: PosProfitPartner[];
  payouts: PosPartnerPayout[];
  quick_expenses: PosQuickExpense[];
}

export interface PosShiftSummary {
  shift_date: string;
  invoices_count: number;
  returns_count: number;
  net_items_sold: number;
  gross_sales: number;
  cash_sales: number;
  card_sales: number;
  visa_sales: number;
  ittihad_sales: number;
  ittihad_qr_sales: number;
  cliq_sales: number;
  cash_returns_net: number; // negative if store refunded cash, positive if customer paid extra cash on exchange
  card_returns_net: number;
  expected_cash_from_sales: number;
}

export interface PosShiftClosingRecord {
  id: number;
  branch_id: number;
  shift_date: string;
  closed_by_user_id: number | null;
  closed_by_name: string;
  opening_cash: number;
  cash_sales: number;
  card_sales: number;
  cliq_sales: number;
  other_card_sales: number;
  cash_returns: number;
  card_returns: number;
  expected_drawer_cash: number;
  actual_drawer_cash: number;
  variance_amount: number;
  invoices_count: number;
  returns_count: number;
  items_sold: number;
  notes: string;
  created_at: string;
}

export interface PosQuickReorderLine {
  variant_id: number;
  quantity: number;
  unit_cost: number;
}

export interface PosFrequentReturnAlert {
  product_id: number;
  product_name: string;
  model_code: string;
  category: string;
  total_sold_qty: number;
  total_returned_qty: number;
  return_events_count: number;
  return_rate_percent: number;
  top_sizes_returned: string[];
  top_reasons: string[];
}

export interface PosStocktakeItem {
  id: number;
  session_id: number;
  variant_id: number;
  product_id: number;
  product_name: string;
  model_code?: string;
  sku: string;
  barcode: string;
  color: string;
  size: string;
  system_qty: number;
  counted_qty: number;
  variance_qty: number;
  unit_cost: number;
  reason: string;
}

export interface PosStocktakeSession {
  id: number;
  branch_id: number;
  session_code: string;
  scope_category: string;
  scope_color: string;
  status: 'draft' | 'committed';
  total_variants: number;
  matched_count: number;
  shortage_count: number;
  overage_count: number;
  total_variance_qty: number;
  total_variance_cost: number;
  reason: string;
  created_by: string;
  committed_by: string;
  created_at: string;
  committed_at: string | null;
  items?: PosStocktakeItem[];
}
