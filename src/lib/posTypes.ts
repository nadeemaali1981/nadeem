export type PosLang = 'ar' | 'en';

export type PosSubTab =
  | 'checkout'
  | 'inventory'
  | 'returns'
  | 'purchases'
  | 'customers'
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
