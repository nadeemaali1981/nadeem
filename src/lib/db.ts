// @ts-nocheck
import historicalData from "./historicalData";
import { calculateMonthlyPayroll, calculatePayrollRates, computeNextEmployeeNumber, computeNextEmployeeNumberDetails } from "./payroll";
import { normalizeCompanySettings } from "./companySettings";
import {
  normalizeArrivalHHMM,
  resolveClosestScheduledArrival,
  isSuggestedOrDefaultArrival
} from "./ammanTime";
export { calculateMonthlyPayroll, calculatePayrollRates, computeNextEmployeeNumber, computeNextEmployeeNumberDetails };
export type { PayrollCalculationInput, PayrollCalculationResult } from "./payroll";
import { Pool } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

// Per-request multi-branch context (concurrency-safe via AsyncLocalStorage)
const branchAsyncStorage = new AsyncLocalStorage<{ branchId: number | null; scope: 'branch' | 'all' }>();
let cachedDefaultBranchId: number | null = null;

function runWithBranchContext(branchId, scope, fn) {
  const normalizedId = Number.isInteger(Number(branchId)) && Number(branchId) > 0 ? Number(branchId) : null;
  const normalizedScope = scope === 'all' ? 'all' : 'branch';
  return branchAsyncStorage.run({ branchId: normalizedId, scope: normalizedScope }, fn);
}

function getContextScope(explicitScope = null) {
  if (explicitScope === 'all' || explicitScope === 'branch') return explicitScope;
  return branchAsyncStorage.getStore()?.scope || 'branch';
}

async function getDefaultBranchId() {
  if (cachedDefaultBranchId && cachedDefaultBranchId > 0) return cachedDefaultBranchId;
  const row = await get('SELECT id FROM branches WHERE is_default = TRUE ORDER BY id ASC LIMIT 1')
    || await get('SELECT id FROM branches WHERE is_active = TRUE ORDER BY id ASC LIMIT 1')
    || await get('SELECT id FROM branches ORDER BY id ASC LIMIT 1');
  if (row?.id) {
    cachedDefaultBranchId = Number(row.id);
    return cachedDefaultBranchId;
  }
  return 1;
}

async function resolveBranchId(explicitBranchId = null) {
  const num = explicitBranchId !== null && explicitBranchId !== undefined && explicitBranchId !== ''
    ? Number(explicitBranchId)
    : Number(branchAsyncStorage.getStore()?.branchId || 0);
  if (Number.isInteger(num) && num > 0) return num;
  return await getDefaultBranchId();
}

// Load .env file if present
try {
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile();
  } else {
    const envPath = path.join(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      const lines = fs.readFileSync(envPath, 'utf8').split('\n');
      for (const line of lines) {
        const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
        if (match) {
          const key = match[1];
          let val = (match[2] || '').trim();
          if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
          if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
          if (!process.env[key]) process.env[key] = val;
        }
      }
    }
  }
} catch (e) {}

// Sanitize DATABASE_URL if password has brackets or points to IPv6 direct connection
function sanitizeDatabaseUrl(url) {
  if (!url) return '';
  // Remove accidental [brackets] around the password, e.g. user:[password]@host
  return url.replace(/:\[([^\]]+)\]@/, ':$1@');
}

const SUPABASE_DEFAULT_URL = '';
const DATABASE_URL = sanitizeDatabaseUrl(process.env.DATABASE_URL || process.env.SUPABASE_URL || SUPABASE_DEFAULT_URL);

if (!DATABASE_URL) {
  throw new Error('DATABASE_URL environment variable is missing for PostgreSQL driver');
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  },
  max: process.env.AWS_LAMBDA_FUNCTION_NAME ? 3 : 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle Supabase PostgreSQL client:', err);
});

// Helper: Convert SQLite '?' placeholders to PostgreSQL '$1', '$2', ...
function toPg(sql) {
  let paramIndex = 1;
  let pgSql = sql.replace(/\?/g, () => `$${paramIndex++}`);
  // Replace SQLite GROUP_CONCAT with PostgreSQL STRING_AGG
  pgSql = pgSql.replace(/GROUP_CONCAT\(([^,]+),\s*([^)]+)\)/gi, 'STRING_AGG($1, $2)');
  return pgSql;
}

// Database Operations Helpers
async function get(sql, params = []) {
  const pgSql = toPg(sql);
  const res = await pool.query(pgSql, params);
  return res.rows[0] || null;
}

async function all(sql, params = []) {
  const pgSql = toPg(sql);
  const res = await pool.query(pgSql, params);
  return res.rows;
}

async function run(sql, params = []) {
  let pgSql = toPg(sql);
  const isInsert = /^\s*INSERT\s+INTO/i.test(pgSql);
  if (isInsert && !/RETURNING/i.test(pgSql)) {
    pgSql += ' RETURNING id';
  }
  const res = await pool.query(pgSql, params);
  return {
    lastInsertRowid: res.rows[0] ? res.rows[0].id : null,
    changes: res.rowCount
  };
}

async function exec(sql) {
  return await pool.query(sql);
}

// Execute operations in a safe PostgreSQL transaction
async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tx = {
      get: async (sql, params = []) => {
        const res = await client.query(toPg(sql), params);
        return res.rows[0] || null;
      },
      all: async (sql, params = []) => {
        const res = await client.query(toPg(sql), params);
        return res.rows;
      },
      run: async (sql, params = []) => {
        let pgSql = toPg(sql);
        if (/^\s*INSERT\s+INTO/i.test(pgSql) && !/RETURNING/i.test(pgSql)) {
          pgSql += ' RETURNING id';
        }
        const res = await client.query(pgSql, params);
        return {
          lastInsertRowid: res.rows[0] ? res.rows[0].id : null,
          changes: res.rowCount
        };
      },
      exec: async (sql) => client.query(sql)
    };
    const result = await callback(tx);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Auto Initialize PostgreSQL Schema
let schemaInitialized = false;
let schemaInitPromise = null;
async function initSchema() {
  if (schemaInitialized || process.env.SKIP_SCHEMA_INIT === '1') return;
  if (schemaInitPromise) return schemaInitPromise;
  schemaInitPromise = (async () => {
  try {
    await exec(`
      CREATE TABLE IF NOT EXISTS app_settings (
        setting_key TEXT PRIMARY KEY,
        setting_value TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS branches (
        id SERIAL PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        phone TEXT DEFAULT '',
        address TEXT DEFAULT '',
        manager_name TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        is_default BOOLEAN DEFAULT FALSE,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS branch_transfers (
        id SERIAL PRIMARY KEY,
        transfer_code TEXT UNIQUE NOT NULL,
        transfer_type TEXT NOT NULL DEFAULT 'balance',
        from_branch_id INTEGER NOT NULL REFERENCES branches(id),
        to_branch_id INTEGER NOT NULL REFERENCES branches(id),
        entity_type TEXT DEFAULT '',
        source_record_id INTEGER NULL,
        target_record_id INTEGER NULL,
        amount NUMERIC DEFAULT 0,
        notes TEXT DEFAULT '',
        status TEXT DEFAULT 'completed',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_branch_transfers_branches ON branch_transfers(from_branch_id, to_branch_id);

      CREATE TABLE IF NOT EXISTS accounts (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        nature TEXT NOT NULL,
        parent_code TEXT,
        description TEXT,
        is_system INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS contacts (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        phone TEXT,
        email TEXT,
        tax_number TEXT,
        address TEXT,
        opening_balance NUMERIC DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS supplier_invoices (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        supplier_id INTEGER,
        supplier_name TEXT NOT NULL,
        invoice_date TEXT NOT NULL,
        invoice_number TEXT DEFAULT '',
        invoice_amount NUMERIC DEFAULT 0,
        discount_amount NUMERIC DEFAULT 0,
        return_amount NUMERIC DEFAULT 0,
        opening_balance NUMERIC DEFAULT 0,
        paid_amount NUMERIC DEFAULT 0,
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS supplier_invoice_items (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES supplier_invoices(id) ON DELETE CASCADE,
        item_category TEXT DEFAULT '',
        fabric_description TEXT DEFAULT '',
        model_description TEXT DEFAULT '',
        model_number TEXT DEFAULT '',
        season TEXT DEFAULT '',
        quantity NUMERIC DEFAULT 0,
        unit_price NUMERIC DEFAULT 0,
        line_total NUMERIC DEFAULT 0,
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_supplier_invoice_items_inv ON supplier_invoice_items(invoice_id);

      CREATE TABLE IF NOT EXISTS journal_entries (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        entry_number TEXT NOT NULL,
        entry_date TEXT NOT NULL,
        description TEXT,
        reference_type TEXT,
        reference_id INTEGER,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS journal_entry_lines (
        id SERIAL PRIMARY KEY,
        entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL REFERENCES accounts(id),
        account_code TEXT NOT NULL,
        account_name TEXT NOT NULL,
        description TEXT,
        debit REAL DEFAULT 0,
        credit REAL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS invoices (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        invoice_number TEXT NOT NULL,
        type TEXT NOT NULL,
        contact_id INTEGER REFERENCES contacts(id),
        contact_name TEXT NOT NULL,
        invoice_date TEXT NOT NULL,
        payment_method TEXT NOT NULL,
        subtotal REAL NOT NULL,
        tax_amount REAL NOT NULL,
        total_amount REAL NOT NULL,
        notes TEXT,
        journal_entry_id INTEGER REFERENCES journal_entries(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS invoice_items (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        item_name TEXT NOT NULL,
        quantity REAL NOT NULL,
        unit_price REAL NOT NULL,
        tax_rate REAL DEFAULT 15,
        tax_amount REAL NOT NULL,
        total REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS vouchers (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        voucher_number TEXT NOT NULL,
        type TEXT NOT NULL,
        voucher_date TEXT NOT NULL,
        amount REAL NOT NULL,
        payment_method TEXT NOT NULL,
        contact_id INTEGER REFERENCES contacts(id),
        contact_name TEXT,
        target_account_id INTEGER NOT NULL REFERENCES accounts(id),
        description TEXT,
        journal_entry_id INTEGER REFERENCES journal_entries(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS daily_sheets (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        sheet_date TEXT NOT NULL,
        day_name TEXT,
        sales_cash REAL DEFAULT 0,
        sales_delivery REAL DEFAULT 0,
        sales_visa REAL DEFAULT 0,
        sales_ittihad REAL DEFAULT 0,
        sales_ittihad_qr REAL DEFAULT 0,
        sales_cliq REAL DEFAULT 0,
        sales_items_count INTEGER DEFAULT 0,
        deposit_personal REAL DEFAULT 0,
        deposit_business REAL DEFAULT 0,
        deposit_owner_hand REAL DEFAULT 0,
        deposit_personal_date TEXT DEFAULT '',
        deposit_business_date TEXT DEFAULT '',
        deposit_owner_hand_date TEXT DEFAULT '',
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS daily_sheet_items (
        id SERIAL PRIMARY KEY,
        sheet_id INTEGER NOT NULL REFERENCES daily_sheets(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        col1 TEXT,
        col2 TEXT,
        col3 TEXT,
        col4 TEXT,
        col5 TEXT,
        amount1 REAL DEFAULT 0,
        amount2 REAL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_pg_daily_sheets_sheet_date ON daily_sheets(sheet_date);
      CREATE INDEX IF NOT EXISTS idx_pg_daily_sheet_items_sheet_id ON daily_sheet_items(sheet_id);
      CREATE INDEX IF NOT EXISTS idx_pg_daily_sheet_items_category ON daily_sheet_items(category);

      CREATE TABLE IF NOT EXISTS checks (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        check_number TEXT NOT NULL,
        section TEXT NOT NULL DEFAULT 'suppliers',
        type TEXT NOT NULL DEFAULT 'outgoing',
        party_name TEXT NOT NULL,
        bank_name TEXT NOT NULL,
        due_date TEXT NOT NULL,
        day_name TEXT DEFAULT '',
        amount REAL NOT NULL,
        paid_amount NUMERIC DEFAULT 0,
        status TEXT DEFAULT 'pending',
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS check_payments (
        id SERIAL PRIMARY KEY,
        check_id INTEGER NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
        payment_date TEXT NOT NULL,
        amount NUMERIC NOT NULL DEFAULT 0,
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_check_payments_check_id ON check_payments(check_id);

      CREATE TABLE IF NOT EXISTS partners (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        name TEXT NOT NULL,
        share_percentage REAL DEFAULT 0,
        capital REAL DEFAULT 0,
        drawings REAL DEFAULT 0,
        phone TEXT,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS investments (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'تطوير وتوسع',
        initial_amount REAL NOT NULL,
        current_value REAL DEFAULT 0,
        returns REAL DEFAULT 0,
        start_date TEXT NOT NULL,
        status TEXT DEFAULT 'active',
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS imports (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        shipment_number TEXT NOT NULL,
        supplier_name TEXT NOT NULL,
        item_description TEXT NOT NULL,
        quantity REAL DEFAULT 1,
        goods_cost REAL NOT NULL,
        shipping_customs_cost REAL DEFAULT 0,
        total_cost REAL NOT NULL,
        arrival_date TEXT,
        status TEXT DEFAULT 'in_transit',
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS employees (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        employee_id TEXT NOT NULL,
        name TEXT NOT NULL,
        job_title TEXT DEFAULT 'موظف مبيعات',
        phone TEXT,
        salary REAL DEFAULT 0,
        extra_allowance NUMERIC DEFAULT 0,
        hire_date TEXT,
        current_year_start_date TEXT DEFAULT '',
        official_hire_date TEXT DEFAULT '',
        daily_working_hours NUMERIC DEFAULT 8,
        monthly_working_hours NUMERIC DEFAULT 240,
        home_address TEXT DEFAULT '',
        emergency_phone TEXT DEFAULT '',
        employment_status TEXT DEFAULT 'على رأس عمله',
        termination_date TEXT DEFAULT '',
        social_security_status TEXT DEFAULT 'مستجد',
        leave_carryover_days NUMERIC DEFAULT 0,
        leave_carryover_year INTEGER DEFAULT 0,
        overtime_purpose_hours TEXT DEFAULT '',
        social_security_salary NUMERIC DEFAULT 0,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS employee_files (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        mime_type TEXT DEFAULT 'application/octet-stream',
        file_size INTEGER DEFAULT 0,
        file_data TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_employee_files_emp ON employee_files(employee_id);

      CREATE TABLE IF NOT EXISTS employee_leaves (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        leave_year INTEGER NOT NULL DEFAULT 2026,
        leave_days NUMERIC DEFAULT 0,
        from_date TEXT DEFAULT '',
        to_date TEXT DEFAULT '',
        cashed_days NUMERIC DEFAULT 0,
        cash_value NUMERIC DEFAULT 0,
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_employee_leaves_emp ON employee_leaves(employee_id);

      CREATE TABLE IF NOT EXISTS employee_attendance (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        work_date TEXT DEFAULT '',
        scheduled_arrival_time TEXT DEFAULT '',
        check_in TEXT DEFAULT '',
        break_out TEXT DEFAULT '',
        break_in TEXT DEFAULT '',
        check_out TEXT DEFAULT '',
        official_holiday TEXT DEFAULT '',
        leave_status TEXT DEFAULT '',
        holiday_hours NUMERIC DEFAULT 0,
        work_hours NUMERIC DEFAULT 0,
        first_leave_hours NUMERIC DEFAULT 0,
        second_leave_hours NUMERIC DEFAULT 0,
        final_work_hours NUMERIC DEFAULT 0,
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_employee_attendance_emp_date ON employee_attendance(employee_id, work_date);

      CREATE TABLE IF NOT EXISTS employee_monthly_entitlements (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        ent_year INTEGER NOT NULL DEFAULT 2026,
        ent_month INTEGER NOT NULL,
        month_hours_wage NUMERIC DEFAULT 0,
        month_minutes_wage NUMERIC DEFAULT 0,
        overtime_hours_amount NUMERIC DEFAULT 0,
        overtime_minutes_amount NUMERIC DEFAULT 0,
        holiday_hours_amount NUMERIC DEFAULT 0,
        holiday_minutes_amount NUMERIC DEFAULT 0,
        ministerial_overtime_diff NUMERIC DEFAULT 0,
        remaining_annual_leave_value NUMERIC DEFAULT 0,
        extra_allowance NUMERIC DEFAULT 0,
        social_security_entitlement NUMERIC DEFAULT 0,
        sales_commission NUMERIC DEFAULT 0,
        deduction_social_security NUMERIC DEFAULT 0,
        deduction_advances NUMERIC DEFAULT 0,
        deduction_incomplete_hours NUMERIC DEFAULT 0,
        notes TEXT DEFAULT '',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(employee_id, ent_year, ent_month)
      );
      CREATE INDEX IF NOT EXISTS idx_emp_monthly_ent_emp_year ON employee_monthly_entitlements(employee_id, ent_year, ent_month);

      CREATE TABLE IF NOT EXISTS employee_social_security_history (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        effective_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'مستجد',
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_emp_ss_hist_emp_date ON employee_social_security_history(employee_id, effective_date);

      CREATE TABLE IF NOT EXISTS cash_opening_movements (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        movement_date TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        credit NUMERIC DEFAULT 0,
        debit NUMERIC DEFAULT 0,
        balance_after NUMERIC DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_cash_movements_date ON cash_opening_movements(movement_date);

      CREATE TABLE IF NOT EXISTS extra_revenue_opening_movements (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        movement_date TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        credit NUMERIC DEFAULT 0,
        debit NUMERIC DEFAULT 0,
        balance_after NUMERIC DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_extra_rev_movements_date ON extra_revenue_opening_movements(movement_date);

      CREATE TABLE IF NOT EXISTS media_assets (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        entity_type TEXT NOT NULL DEFAULT 'product',
        entity_id TEXT DEFAULT '',
        title TEXT DEFAULT '',
        mime_type TEXT DEFAULT 'image/webp',
        original_size INTEGER DEFAULT 0,
        compressed_size INTEGER DEFAULT 0,
        compression_ratio REAL DEFAULT 0,
        width INTEGER DEFAULT 0,
        height INTEGER DEFAULT 0,
        thumb_data TEXT DEFAULT '',
        image_data TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_media_entity ON media_assets (entity_type, entity_id);

      CREATE TABLE IF NOT EXISTS bank_accounts (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        name TEXT NOT NULL,
        bank_name TEXT DEFAULT '',
        account_number TEXT DEFAULT '',
        opening_balance NUMERIC DEFAULT 0,
        linked_deposit_field TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS bank_transactions (
        id SERIAL PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
        tx_date TEXT NOT NULL,
        day_name TEXT DEFAULT '',
        credit NUMERIC DEFAULT 0,
        credit_description TEXT DEFAULT '',
        debit NUMERIC DEFAULT 0,
        debit_description TEXT DEFAULT '',
        linked_expense_type TEXT DEFAULT '',
        linked_expense_category TEXT DEFAULT '',
        daily_sheet_id INTEGER NULL,
        daily_item_id INTEGER NULL,
        source_type TEXT DEFAULT 'manual',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_bank_tx_account_date ON bank_transactions(account_id, tx_date);

      CREATE TABLE IF NOT EXISTS sold_items_movements (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        movement_date TEXT NOT NULL,
        day_name TEXT DEFAULT '',
        opening_balance NUMERIC DEFAULT 0,
        credit NUMERIC DEFAULT 0,
        credit_description TEXT DEFAULT '',
        debit NUMERIC DEFAULT 0,
        debit_description TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sold_items_movements_date ON sold_items_movements(movement_date);
    `);

    try {
      await exec(`
        ALTER TABLE daily_sheets ADD COLUMN IF NOT EXISTS sales_items_count INTEGER DEFAULT 0;
        ALTER TABLE daily_sheets ADD COLUMN IF NOT EXISTS sales_other REAL DEFAULT 0;
        ALTER TABLE daily_sheets ADD COLUMN IF NOT EXISTS deposit_personal_date TEXT DEFAULT '';
        ALTER TABLE daily_sheets ADD COLUMN IF NOT EXISTS deposit_business_date TEXT DEFAULT '';
        ALTER TABLE daily_sheets ADD COLUMN IF NOT EXISTS deposit_owner_hand REAL DEFAULT 0;
        ALTER TABLE daily_sheets ADD COLUMN IF NOT EXISTS deposit_owner_hand_date TEXT DEFAULT '';
        ALTER TABLE contacts ADD COLUMN IF NOT EXISTS opening_balance NUMERIC DEFAULT 0;
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS current_year_start_date TEXT DEFAULT '';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS official_hire_date TEXT DEFAULT '';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS daily_working_hours NUMERIC DEFAULT 8;
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS monthly_working_hours NUMERIC DEFAULT 240;
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS home_address TEXT DEFAULT '';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS emergency_phone TEXT DEFAULT '';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS employment_status TEXT DEFAULT 'على رأس عمله';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS termination_date TEXT DEFAULT '';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS social_security_status TEXT DEFAULT 'مستجد';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS extra_allowance NUMERIC DEFAULT 0;
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS leave_carryover_days NUMERIC DEFAULT 0;
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS leave_carryover_year INTEGER DEFAULT 0;
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS overtime_purpose_hours TEXT DEFAULT '';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS social_security_salary NUMERIC DEFAULT 0;
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS scheduled_arrival_time TEXT DEFAULT '09:00';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS scheduled_arrival_time_2 TEXT DEFAULT '';
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS lunch_free_minutes INTEGER DEFAULT NULL;
        ALTER TABLE employees ADD COLUMN IF NOT EXISTS lunch_break_allowed BOOLEAN DEFAULT TRUE;
        ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS scheduled_arrival_time TEXT DEFAULT '';
        ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS lunch_out TEXT DEFAULT '';
        ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS lunch_in TEXT DEFAULT '';
        ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS lunch_break_hours NUMERIC DEFAULT 0;
        UPDATE employees SET current_year_start_date = hire_date WHERE (current_year_start_date IS NULL OR current_year_start_date = '') AND hire_date IS NOT NULL AND hire_date != '';
        UPDATE employees SET employment_status = 'على رأس عمله' WHERE employment_status IS NULL OR employment_status = '';
        UPDATE employees SET social_security_status = 'مستجد' WHERE social_security_status IS NULL OR social_security_status = '';
        UPDATE employees SET monthly_working_hours = COALESCE(daily_working_hours, 8) * 30 WHERE COALESCE(daily_working_hours, 0) > 0;
        ALTER TABLE checks ADD COLUMN IF NOT EXISTS section TEXT DEFAULT 'suppliers';
        ALTER TABLE checks ADD COLUMN IF NOT EXISTS paid_amount NUMERIC DEFAULT 0;
        ALTER TABLE checks ADD COLUMN IF NOT EXISTS day_name TEXT DEFAULT '';
        UPDATE checks SET section = 'suppliers' WHERE section IS NULL OR section = '';
        UPDATE checks SET paid_amount = 0 WHERE paid_amount IS NULL;
        UPDATE checks SET status = 'collected' WHERE amount > 0 AND COALESCE(paid_amount, 0) >= amount AND status = 'pending';
        ALTER TABLE check_payments ADD COLUMN IF NOT EXISTS daily_sheet_id INTEGER;
        CREATE INDEX IF NOT EXISTS idx_check_payments_daily_sheet_id ON check_payments(daily_sheet_id);
        ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS daily_sheet_id INTEGER;
        ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS daily_item_id INTEGER;
        ALTER TABLE bank_transactions ADD COLUMN IF NOT EXISTS source_type TEXT DEFAULT 'manual';
        UPDATE bank_transactions SET source_type = 'manual' WHERE source_type IS NULL OR source_type = '';
        CREATE INDEX IF NOT EXISTS idx_bank_tx_daily_sheet ON bank_transactions(daily_sheet_id);
        CREATE INDEX IF NOT EXISTS idx_bank_tx_daily_item ON bank_transactions(daily_item_id);
      `);
    } catch (migErr) {
      console.warn('PostgreSQL column migration note:', migErr.message);
    }

    // Multi-Branch Migration: ensure default branch exists, add branch_id to all tables,
    // backfill NULL rows safely without losing any data, and upgrade single-column UNIQUE constraints to composite (branch_id, col).
    const defaultBranchId = await ensureDefaultBranchAndMigrate();
    cachedDefaultBranchId = defaultBranchId;

    await seedDefaultAccounts(defaultBranchId);
    await ensureDefaultBankAccounts(defaultBranchId);
    await syncExistingDailyBankDeposits();
    await seedModuleData(defaultBranchId);
    await seedHistoricalSales(false, defaultBranchId);
    schemaInitialized = true;
    console.log(`✅ [Supabase PostgreSQL] Multi-Branch schema initialized (default branch #${defaultBranchId})!`);
  } catch (err) {
    schemaInitPromise = null;
    console.error('❌ [Supabase PostgreSQL] Schema initialization error:', err);
  }
  })();
  return schemaInitPromise;
}

const BRANCH_SCOPED_TABLES = [
  'accounts',
  'contacts',
  'supplier_invoices',
  'journal_entries',
  'invoices',
  'vouchers',
  'daily_sheets',
  'checks',
  'partners',
  'investments',
  'imports',
  'employees',
  'cash_opening_movements',
  'extra_revenue_opening_movements',
  'media_assets',
  'bank_accounts',
  'sold_items_movements'
];

async function ensureDefaultBranchAndMigrate() {
  let defaultBranch = await get('SELECT * FROM branches WHERE is_default = TRUE ORDER BY id ASC LIMIT 1');
  if (!defaultBranch) {
    const anyBranch = await get('SELECT * FROM branches ORDER BY id ASC LIMIT 1');
    if (anyBranch) {
      await run('UPDATE branches SET is_default = TRUE, is_active = TRUE WHERE id = ?', [anyBranch.id]);
      defaultBranch = { ...anyBranch, is_default: true, is_active: true };
    } else {
      // Derive initial default branch name from existing company_system_settings or attendance_qr_settings
      let initialName = 'نديم للحسابات';
      try {
        const compRow = await get("SELECT setting_value FROM app_settings WHERE setting_key = 'company_system_settings'");
        if (compRow?.setting_value) {
          const parsed = JSON.parse(compRow.setting_value);
          if (parsed?.company_name && String(parsed.company_name).trim()) {
            initialName = String(parsed.company_name).trim();
          }
        } else {
          const attRow = await get("SELECT setting_value FROM app_settings WHERE setting_key = 'attendance_qr_settings'");
          if (attRow?.setting_value) {
            const parsed = JSON.parse(attRow.setting_value);
            if (parsed?.shop_name && String(parsed.shop_name).trim()) {
              initialName = String(parsed.shop_name).trim();
            }
          }
        }
      } catch {}

      const ins = await run(
        `INSERT INTO branches (code, name, phone, address, manager_name, notes, is_default, is_active)
         VALUES ('BR-001', ?, '', '', '', 'الفرع الرئيسي الافتراضي (مرتبط تلقائياً بجميع البيانات السابقة)', TRUE, TRUE)`,
        [initialName]
      );
      defaultBranch = await get('SELECT * FROM branches WHERE id = ?', [ins.lastInsertRowid]);
    }
  }

  const defId = Number(defaultBranch.id);

  // Add branch_id column, backfill NULLs to default branch, and add index for every branch-scoped table
  for (const tbl of BRANCH_SCOPED_TABLES) {
    try {
      await exec(`
        ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES branches(id);
        UPDATE ${tbl} SET branch_id = ${defId} WHERE branch_id IS NULL;
        CREATE INDEX IF NOT EXISTS idx_${tbl}_branch_id ON ${tbl}(branch_id);
      `);
    } catch (e) {
      console.warn(`Branch migration note for ${tbl}:`, e.message);
    }
  }

  // Upgrade single-column UNIQUE constraints to composite (branch_id, col) so every branch has independent numbering & dates
  const compositeUniques = [
    { table: 'accounts', col: 'code', name: 'uq_accounts_branch_code' },
    { table: 'journal_entries', col: 'entry_number', name: 'uq_journal_entries_branch_num' },
    { table: 'invoices', col: 'invoice_number', name: 'uq_invoices_branch_num' },
    { table: 'vouchers', col: 'voucher_number', name: 'uq_vouchers_branch_num' },
    { table: 'daily_sheets', col: 'sheet_date', name: 'uq_daily_sheets_branch_date' },
    { table: 'checks', col: 'check_number', name: 'uq_checks_branch_num' },
    { table: 'imports', col: 'shipment_number', name: 'uq_imports_branch_num' },
    { table: 'employees', col: 'employee_id', name: 'uq_employees_branch_empid' }
  ];

  for (const uq of compositeUniques) {
    try {
      await exec(`
        DO $$
        DECLARE
          con_rec RECORD;
          idx_rec RECORD;
        BEGIN
          -- Drop any single-column UNIQUE constraint on (${uq.col})
          FOR con_rec IN
            SELECT c.conname
            FROM pg_constraint c
            JOIN pg_class t ON t.oid = c.conrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE t.relname = '${uq.table}'
              AND n.nspname = current_schema()
              AND c.contype = 'u'
              AND array_length(c.conkey, 1) = 1
              AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum = c.conkey[1]) = '${uq.col}'
          LOOP
            EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', '${uq.table}', con_rec.conname);
          END LOOP;

          -- Drop any standalone single-column UNIQUE index on (${uq.col})
          FOR idx_rec IN
            SELECT i.relname AS idxname
            FROM pg_index ix
            JOIN pg_class t ON t.oid = ix.indrelid
            JOIN pg_class i ON i.oid = ix.indexrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE t.relname = '${uq.table}'
              AND n.nspname = current_schema()
              AND ix.indisunique = TRUE
              AND ix.indisprimary = FALSE
              AND ix.indnkeyatts = 1
              AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum = ix.indkey[0]) = '${uq.col}'
          LOOP
            EXECUTE format('DROP INDEX IF EXISTS %I', idx_rec.idxname);
          END LOOP;

          -- Ensure composite UNIQUE constraint (branch_id, ${uq.col}) exists
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = '${uq.name}'
          ) THEN
            EXECUTE 'ALTER TABLE ${uq.table} ADD CONSTRAINT ${uq.name} UNIQUE (branch_id, ${uq.col})';
          END IF;
        END $$;
      `);
    } catch (uqErr) {
      console.warn(`Composite unique migration note for ${uq.table}(branch_id, ${uq.col}):`, uqErr.message);
    }
  }

  return defId;
}

// Seed default Chart of Accounts for a specific branch if empty
async function seedDefaultAccounts(explicitBranchId = null) {
  const branchId = await resolveBranchId(explicitBranchId);
  const row = await get('SELECT COUNT(*) as count FROM accounts WHERE branch_id = ?', [branchId]);
  if (row && parseInt(row.count, 10) > 0) return;

  const defaultAccounts = [
    { code: '1', name: 'الأصول', type: 'asset', nature: 'debit', parent_code: null, is_system: 1 },
    { code: '11', name: 'الأصول المتداولة', type: 'asset', nature: 'debit', parent_code: '1', is_system: 1 },
    { code: '1101', name: 'الصندوق / الخزينة النقدية', type: 'asset', nature: 'debit', parent_code: '11', is_system: 1 },
    { code: '1102', name: 'الحساب البنكي', type: 'asset', nature: 'debit', parent_code: '11', is_system: 1 },
    { code: '1103', name: 'العملاء (الذمم المدينة)', type: 'asset', nature: 'debit', parent_code: '11', is_system: 1 },
    { code: '1104', name: 'ضريبة القيمة المضافة مدخلات (مشتريات)', type: 'asset', nature: 'debit', parent_code: '11', is_system: 1 },
    { code: '1105', name: 'المخزون السلعي', type: 'asset', nature: 'debit', parent_code: '11', is_system: 1 },
    { code: '12', name: 'الأصول غير المتداولة (الثابتة)', type: 'asset', nature: 'debit', parent_code: '1', is_system: 1 },
    { code: '1201', name: 'الآلات والمعدات', type: 'asset', nature: 'debit', parent_code: '12', is_system: 1 },
    { code: '1202', name: 'الأثاث والتجهيزات المكتبية', type: 'asset', nature: 'debit', parent_code: '12', is_system: 1 },

    { code: '2', name: 'الخصوم والالتزامات', type: 'liability', nature: 'credit', parent_code: null, is_system: 1 },
    { code: '21', name: 'الخصوم المتداولة', type: 'liability', nature: 'credit', parent_code: '2', is_system: 1 },
    { code: '2101', name: 'الموردون (الذمم الدائنة)', type: 'liability', nature: 'credit', parent_code: '21', is_system: 1 },
    { code: '2102', name: 'ضريبة القيمة المضافة مخرجات (مبيعات)', type: 'liability', nature: 'credit', parent_code: '21', is_system: 1 },
    { code: '2103', name: 'مصروفات مستحقة الدفع', type: 'liability', nature: 'credit', parent_code: '21', is_system: 1 },

    { code: '3', name: 'حقوق الملكية', type: 'equity', nature: 'credit', parent_code: null, is_system: 1 },
    { code: '3101', name: 'رأس المال', type: 'equity', nature: 'credit', parent_code: '3', is_system: 1 },
    { code: '3102', name: 'الأرباح والخسائر المبقاة', type: 'equity', nature: 'credit', parent_code: '3', is_system: 1 },
    { code: '3103', name: 'جاري المالك / الشركاء', type: 'equity', nature: 'credit', parent_code: '3', is_system: 1 },

    { code: '4', name: 'الإيرادات', type: 'revenue', nature: 'credit', parent_code: null, is_system: 1 },
    { code: '4101', name: 'إيراد المبيعات', type: 'revenue', nature: 'credit', parent_code: '4', is_system: 1 },
    { code: '4102', name: 'إيرادات خدمات واستشارات', type: 'revenue', nature: 'credit', parent_code: '4', is_system: 1 },
    { code: '4103', name: 'إيرادات أخرى متنوعة', type: 'revenue', nature: 'credit', parent_code: '4', is_system: 1 },

    { code: '5', name: 'المصروفات', type: 'expense', nature: 'debit', parent_code: null, is_system: 1 },
    { code: '5101', name: 'تكلفة المبيعات والمشتريات', type: 'expense', nature: 'debit', parent_code: '5', is_system: 1 },
    { code: '5201', name: 'مصروفات الرواتب والأجور', type: 'expense', nature: 'debit', parent_code: '5', is_system: 1 },
    { code: '5202', name: 'مصروف إيجار المقر', type: 'expense', nature: 'debit', parent_code: '5', is_system: 1 },
    { code: '5203', name: 'مصاريف كهرباء ومياه واتصالات', type: 'expense', nature: 'debit', parent_code: '5', is_system: 1 },
    { code: '5204', name: 'مصاريف دعاية وتسويق', type: 'expense', nature: 'debit', parent_code: '5', is_system: 1 },
    { code: '5205', name: 'مصاريف صيانة وضيافة', type: 'expense', nature: 'debit', parent_code: '5', is_system: 1 },
    { code: '5206', name: 'مصاريف بنكية ورسوم حكومية', type: 'expense', nature: 'debit', parent_code: '5', is_system: 1 }
  ];

  for (const acc of defaultAccounts) {
    await run(
      'INSERT INTO accounts (branch_id, code, name, type, nature, parent_code, is_system) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (branch_id, code) DO NOTHING',
      [branchId, acc.code, acc.name, acc.type, acc.nature, acc.parent_code, acc.is_system]
    );
  }
}

async function seedModuleData(explicitBranchId = null) {
  if (process.env.SEED_SAMPLE_DATA !== '1') return;
  const branchId = await resolveBranchId(explicitBranchId);
  const checkCount = await get('SELECT COUNT(*) as count FROM checks WHERE branch_id = ?', [branchId]);
  if (checkCount && parseInt(checkCount.count, 10) === 0) {
    await run(`
      INSERT INTO checks (branch_id, check_number, type, party_name, bank_name, due_date, amount, status, notes)
      VALUES 
      (?, 'CHK-9901', 'incoming', 'شركة الأفق للتجارة', 'بنك الرياض', '2026-11-25', 1850, 'pending', 'دفعة من فاتورة المبيعات رقم INV-0001'),
      (?, 'CHK-1022', 'outgoing', 'شركة التوريدات العالمية', 'البنك الأهلي', '2026-12-05', 1200, 'pending', 'دفعة مشتريات مواد خام')
    `, [branchId, branchId]);
  }

  const partnerCount = await get('SELECT COUNT(*) as count FROM partners WHERE branch_id = ?', [branchId]);
  if (partnerCount && parseInt(partnerCount.count, 10) === 0) {
    await run(`
      INSERT INTO partners (branch_id, name, share_percentage, capital, drawings, phone, notes)
      VALUES 
      (?, 'نديم علي (الشريك المؤسس)', 60, 30000, 2500, '0500000001', 'الإدارة والتنفيذ'),
      (?, 'سامر عبد الله (شريك ممول)', 40, 20000, 1000, '0500000002', 'شريك ممول صامت')
    `, [branchId, branchId]);
  }

  const investCount = await get('SELECT COUNT(*) as count FROM investments WHERE branch_id = ?', [branchId]);
  if (investCount && parseInt(investCount.count, 10) === 0) {
    await run(`
      INSERT INTO investments (branch_id, title, category, initial_amount, current_value, returns, start_date, status, notes)
      VALUES 
      (?, 'توسعة وتجهيز الفرع الجديد', 'توسع أعمال وتجهيزات', 15000, 18500, 3500, '2026-06-01', 'active', 'تجهيزات ديكور وبضاعة أولية')
    `, [branchId]);
  }

  const importCount = await get('SELECT COUNT(*) as count FROM imports WHERE branch_id = ?', [branchId]);
  if (importCount && parseInt(importCount.count, 10) === 0) {
    await run(`
      INSERT INTO imports (branch_id, shipment_number, supplier_name, item_description, quantity, goods_cost, shipping_customs_cost, total_cost, arrival_date, status, notes)
      VALUES 
      (?, 'SHP-2026-08', 'شركة العطور الفرنسية Parfums Paris', 'زيوت عطرية وزجاجات فاخرة', 250, 4200, 650, 4850, '2026-11-28', 'customs', 'في مرحلة التخليص الجمركي')
    `, [branchId]);
  }

  const empCount = await get('SELECT COUNT(*) as count FROM employees WHERE branch_id = ?', [branchId]);
  if (empCount && parseInt(empCount.count, 10) === 0) {
    await run(`
      INSERT INTO employees (branch_id, employee_id, name, job_title, phone, salary, hire_date, notes)
      VALUES 
      (?, 'EMP-001', 'أحمد سامي', 'مسؤول مبيعات', '0781112233', 450, '2026-01-15', 'دوام كامل'),
      (?, 'EMP-002', 'عمر خالد', 'كاشير ومبيعات', '0782223344', 400, '2026-03-01', 'دوام كامل')
    `, [branchId, branchId]);
  }
}

async function seedHistoricalSales(force = false, explicitBranchId = null) {
  try {
    if (!force) {
      return { success: true, message: 'التلقائي متوقف للحفاظ على تصفير البيانات إلا عند الطلب الصريح' };
    }
    await initSchema();
    const branchId = await resolveBranchId(explicitBranchId);
    let records = null;
    try {
      records = historicalData;
    } catch (e) {
      const jsonPath = path.join(__dirname, 'historical_sales.json');
      if (fs.existsSync(jsonPath)) {
        records = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      }
    }

    if (!records || !records.length) {
      return { success: false, message: 'ملف البيانات التاريخية غير موجود' };
    }

    console.log(`⚡ [Supabase] Seeding ${records.length} historical daily sheets into branch #${branchId}...`);

    await withTransaction(async (tx) => {
      for (const r of records) {
        await tx.run(`
          INSERT INTO daily_sheets (
            branch_id, sheet_date, day_name, sales_cash, sales_delivery, sales_visa,
            sales_ittihad, sales_ittihad_qr, sales_cliq, sales_other, sales_items_count,
            deposit_personal, deposit_business, deposit_personal_date, deposit_business_date,
            notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '', '', '')
          ON CONFLICT (branch_id, sheet_date) DO UPDATE SET
            sales_cash = EXCLUDED.sales_cash,
            sales_delivery = EXCLUDED.sales_delivery,
            sales_visa = EXCLUDED.sales_visa,
            sales_ittihad = EXCLUDED.sales_ittihad,
            sales_ittihad_qr = EXCLUDED.sales_ittihad_qr,
            sales_cliq = EXCLUDED.sales_cliq,
            sales_other = EXCLUDED.sales_other,
            sales_items_count = EXCLUDED.sales_items_count
        `, [
          branchId,
          r.sheet_date,
          r.day_name,
          r.sales_cash,
          r.sales_delivery,
          r.sales_visa,
          r.sales_ittihad,
          r.sales_ittihad_qr,
          r.sales_cliq,
          Number(r.sales_other || 0),
          Number(r.sales_items_count || 0)
        ]);
      }
    });
    console.log(`✅ [Supabase] Historical sales seeded successfully into branch #${branchId}!`);
    return { success: true, count: records.length, branch_id: branchId, message: 'تم إدخال كافة بيانات السنة بنجاح في الفرع النشط!' };
  } catch (err) {
    console.warn('Warning seeding historical sales to Supabase:', err.message);
    return { success: false, error: err.message };
  }
}

// Collision-safe unique code helpers (Branch-Scoped & Future Cross-Branch Transfer Ready)
async function resolveUniqueCodeInBranch(table, column, candidate, explicitBranchId = null, prefix = 'REC', queryExecutor = null) {
  const branchId = await resolveBranchId(explicitBranchId);
  const qGet = queryExecutor ? queryExecutor.get : get;
  const cleanCandidate = String(candidate || '').trim();
  if (cleanCandidate) {
    const exists = await qGet(`SELECT id FROM ${table} WHERE branch_id = ? AND ${column} = ? LIMIT 1`, [branchId, cleanCandidate]);
    if (!exists) return cleanCandidate;
    // Collision detected (e.g. during a cross-branch transfer): append deterministic suffix
    for (let attempt = 1; attempt <= 999; attempt++) {
      const suffixed = `${cleanCandidate}-B${branchId}-${attempt}`;
      const taken = await qGet(`SELECT id FROM ${table} WHERE branch_id = ? AND ${column} = ? LIMIT 1`, [branchId, suffixed]);
      if (!taken) return suffixed;
    }
  }
  return await generateNextNumber(prefix, table, column, branchId, queryExecutor);
}

async function generateNextNumber(prefix, table, column, explicitBranchId = null, queryExecutor = null) {
  const branchId = await resolveBranchId(explicitBranchId);
  const qAll = queryExecutor ? queryExecutor.all : all;
  const rows = await qAll(`SELECT ${column} FROM ${table} WHERE branch_id = ? AND ${column} LIKE ?`, [branchId, `${prefix}-%`]);
  let maxNum = 0;
  const existingSet = new Set();
  for (const r of (rows || [])) {
    const val = String(r[column] || '').trim();
    existingSet.add(val);
    const m = val.match(new RegExp(`^${prefix}-(\\d+)$`));
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  let nextNum = maxNum + 1;
  while (existingSet.has(`${prefix}-${String(nextNum).padStart(4, '0')}`)) {
    nextNum += 1;
  }
  return `${prefix}-${String(nextNum).padStart(4, '0')}`;
}

// ----------------------------------------------------
// 0. Branches Management (إدارة الفروع)
// ----------------------------------------------------
async function generateNextBranchCode() {
  const rows = await all('SELECT code FROM branches');
  let maxNum = 0;
  const used = new Set();
  for (const r of (rows || [])) {
    const c = String(r.code || '').trim().toUpperCase();
    used.add(c);
    const m = c.match(/^BR-(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  let next = maxNum + 1;
  while (used.has(`BR-${String(next).padStart(3, '0')}`)) next++;
  return `BR-${String(next).padStart(3, '0')}`;
}

async function getBranches(includeInactive = true) {
  await initSchema();
  const whereClause = includeInactive ? '' : 'WHERE b.is_active = TRUE';
  const rows = await all(`
    SELECT
      b.*,
      (SELECT COUNT(*) FROM daily_sheets ds WHERE ds.branch_id = b.id) AS daily_sheets_count,
      (SELECT COUNT(*) FROM employees e WHERE e.branch_id = b.id) AS employees_count,
      (SELECT COUNT(*) FROM bank_accounts ba WHERE ba.branch_id = b.id) AS banks_count,
      (SELECT COUNT(*) FROM checks ch WHERE ch.branch_id = b.id) AS checks_count,
      (SELECT COUNT(*) FROM contacts ct WHERE ct.branch_id = b.id AND ct.type = 'supplier') AS suppliers_count
    FROM branches b
    ${whereClause}
    ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC
  `);
  return (rows || []).map(b => ({
    id: Number(b.id),
    code: String(b.code || ''),
    name: String(b.name || ''),
    phone: String(b.phone || ''),
    address: String(b.address || ''),
    manager_name: String(b.manager_name || ''),
    notes: String(b.notes || ''),
    is_default: Boolean(b.is_default),
    is_active: b.is_active !== false,
    created_at: b.created_at,
    updated_at: b.updated_at,
    stats: {
      daily_sheets: Number(b.daily_sheets_count || 0),
      employees: Number(b.employees_count || 0),
      banks: Number(b.banks_count || 0),
      checks: Number(b.checks_count || 0),
      suppliers: Number(b.suppliers_count || 0)
    }
  }));
}

async function getBranchById(id) {
  await initSchema();
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return null;
  const b = await get('SELECT * FROM branches WHERE id = ?', [numId]);
  if (!b) return null;
  return {
    id: Number(b.id),
    code: String(b.code || ''),
    name: String(b.name || ''),
    phone: String(b.phone || ''),
    address: String(b.address || ''),
    manager_name: String(b.manager_name || ''),
    notes: String(b.notes || ''),
    is_default: Boolean(b.is_default),
    is_active: b.is_active !== false,
    created_at: b.created_at,
    updated_at: b.updated_at
  };
}

async function createBranch(data = {}) {
  await initSchema();
  const name = String(data.name || '').trim();
  if (!name) throw new Error('يرجى إدخال اسم الفرع');

  const duplicateName = await get('SELECT id FROM branches WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1', [name]);
  if (duplicateName) {
    throw new Error(`يوجد فرع آخر مسجل بنفس الاسم "${name}"، يرجى اختيار اسم مختلف`);
  }

  let code = String(data.code || '').trim().toUpperCase();
  if (!code) {
    code = await generateNextBranchCode();
  } else {
    const dupCode = await get('SELECT id FROM branches WHERE UPPER(TRIM(code)) = ? LIMIT 1', [code]);
    if (dupCode) throw new Error(`رمز الفرع "${code}" مستخدم مسبقاً`);
  }

  const phone = String(data.phone || '').trim();
  const address = String(data.address || '').trim();
  const managerName = String(data.manager_name || '').trim();
  const notes = String(data.notes || '').trim();
  const makeDefault = Boolean(data.is_default);

  const res = await run(
    `INSERT INTO branches (code, name, phone, address, manager_name, notes, is_default, is_active, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, TRUE, CURRENT_TIMESTAMP)`,
    [code, name, phone, address, managerName, notes, makeDefault]
  );
  const newBranchId = Number(res.lastInsertRowid);

  if (makeDefault) {
    await run('UPDATE branches SET is_default = FALSE WHERE id <> ?', [newBranchId]);
    cachedDefaultBranchId = newBranchId;
  }

  // Provision independent default chart of accounts, default bank accounts, and copy expense categories template
  await seedDefaultAccounts(newBranchId);
  await ensureDefaultBankAccounts(newBranchId);
  try {
    const defaultExpDefs = await getExpenseDefinitions(await getDefaultBranchId());
    await saveExpenseDefinitions({
      operational: Array.isArray(defaultExpDefs?.operational) ? defaultExpDefs.operational : [],
      fixed: Array.isArray(defaultExpDefs?.fixed) ? defaultExpDefs.fixed : [],
      paymentChannels: Array.isArray(defaultExpDefs?.paymentChannels) ? defaultExpDefs.paymentChannels : [],
      employees: [],
      suppliers: []
    }, newBranchId);
  } catch (e) {
    console.warn('Branch default expense definitions note:', e.message);
  }

  return await getBranchById(newBranchId);
}

async function updateBranch(id, data = {}) {
  await initSchema();
  const branchId = Number(id);
  const existing = await get('SELECT * FROM branches WHERE id = ?', [branchId]);
  if (!existing) throw new Error('الفرع غير موجود');

  const name = data.name !== undefined ? String(data.name).trim() : String(existing.name || '');
  if (!name) throw new Error('اسم الفرع لا يمكن أن يكون فارغاً');

  const dupName = await get('SELECT id FROM branches WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id <> ? LIMIT 1', [name, branchId]);
  if (dupName) {
    throw new Error(`يوجد فرع آخر مسجل بنفس الاسم "${name}"`);
  }

  const code = data.code !== undefined && String(data.code).trim()
    ? String(data.code).trim().toUpperCase()
    : String(existing.code || '');
  const dupCode = await get('SELECT id FROM branches WHERE UPPER(TRIM(code)) = ? AND id <> ? LIMIT 1', [code, branchId]);
  if (dupCode) throw new Error(`رمز الفرع "${code}" مستخدم مسبقاً`);

  const phone = data.phone !== undefined ? String(data.phone).trim() : String(existing.phone || '');
  const address = data.address !== undefined ? String(data.address).trim() : String(existing.address || '');
  const managerName = data.manager_name !== undefined ? String(data.manager_name).trim() : String(existing.manager_name || '');
  const notes = data.notes !== undefined ? String(data.notes).trim() : String(existing.notes || '');

  let isDefault = data.is_default !== undefined ? Boolean(data.is_default) : Boolean(existing.is_default);
  let isActive = data.is_active !== undefined ? Boolean(data.is_active) : (existing.is_active !== false);

  if (existing.is_default && !isDefault) {
    throw new Error('لا يمكن إلغاء صفة الفرع الافتراضي مباشرة — قم بتعيين فرع آخر كافتراضي أولاً');
  }
  if (isDefault) {
    isActive = true;
  }
  if (!isActive) {
    const activeOthers = await get('SELECT COUNT(*) as cnt FROM branches WHERE is_active = TRUE AND id <> ?', [branchId]);
    if (!activeOthers || Number(activeOthers.cnt || 0) === 0) {
      throw new Error('لا يمكن تعطيل الفرع النشط الوحيد في النظام');
    }
  }

  await run(
    `UPDATE branches
     SET code = ?, name = ?, phone = ?, address = ?, manager_name = ?, notes = ?,
         is_default = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [code, name, phone, address, managerName, notes, isDefault, isActive, branchId]
  );

  if (isDefault) {
    await run('UPDATE branches SET is_default = FALSE WHERE id <> ?', [branchId]);
    cachedDefaultBranchId = branchId;
  }

  return await getBranchById(branchId);
}

async function toggleBranchStatus(id, isActive) {
  return await updateBranch(id, { is_active: Boolean(isActive) });
}

async function deleteBranch(id, { force = false } = {}) {
  await initSchema();
  const branchId = Number(id);
  const existing = await get('SELECT * FROM branches WHERE id = ?', [branchId]);
  if (!existing) throw new Error('الفرع غير موجود');
  if (existing.is_default) {
    throw new Error('لا يمكن حذف الفرع الافتراضي (الرئيسي). يمكنك تعديل اسمه أو تعيين فرع آخر كافتراضي أولاً.');
  }

  // Count operational records before deleting
  const counts = await get(`
    SELECT
      (SELECT COUNT(*) FROM daily_sheets WHERE branch_id = ?) AS daily_sheets,
      (SELECT COUNT(*) FROM employees WHERE branch_id = ?) AS employees,
      (SELECT COUNT(*) FROM checks WHERE branch_id = ?) AS checks,
      (SELECT COUNT(*) FROM supplier_invoices WHERE branch_id = ?) AS supplier_invoices,
      (SELECT COUNT(*) FROM bank_transactions bt JOIN bank_accounts ba ON ba.id = bt.account_id WHERE ba.branch_id = ?) AS bank_tx,
      (SELECT COUNT(*) FROM cash_opening_movements WHERE branch_id = ?) AS cash_mv,
      (SELECT COUNT(*) FROM extra_revenue_opening_movements WHERE branch_id = ?) AS extra_mv,
      (SELECT COUNT(*) FROM sold_items_movements WHERE branch_id = ?) AS sold_mv,
      (SELECT COUNT(*) FROM journal_entries WHERE branch_id = ?) AS journals,
      (SELECT COUNT(*) FROM invoices WHERE branch_id = ?) AS invoices,
      (SELECT COUNT(*) FROM vouchers WHERE branch_id = ?) AS vouchers,
      (SELECT COUNT(*) FROM partners WHERE branch_id = ?) AS partners,
      (SELECT COUNT(*) FROM investments WHERE branch_id = ?) AS investments,
      (SELECT COUNT(*) FROM imports WHERE branch_id = ?) AS imports
  `, Array(14).fill(branchId));

  const totalDataRecords = Object.values(counts || {}).reduce((acc, v) => acc + Number(v || 0), 0);
  if (totalDataRecords > 0 && !force) {
    throw new Error(
      `لا يمكن حذف الفرع "${existing.name}" مباشرة لاحتوائه على ${totalDataRecords} سجل/حركة مالية أو إدارية. يُنصح بـ "تعطيل الفرع" للحفاظ على البيانات والتقارير، أو تأكيد الحذف النهائي.`
    );
  }

  await withTransaction(async (tx) => {
    await tx.run('DELETE FROM check_payments WHERE check_id IN (SELECT id FROM checks WHERE branch_id = ?)', [branchId]);
    await tx.run('DELETE FROM daily_sheet_items WHERE sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?)', [branchId]);
    await tx.run('DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE branch_id = ?)', [branchId]);
    await tx.run('DELETE FROM journal_entry_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE branch_id = ?)', [branchId]);
    await tx.run('DELETE FROM bank_transactions WHERE account_id IN (SELECT id FROM bank_accounts WHERE branch_id = ?)', [branchId]);
    for (const tbl of ['vouchers', 'invoices', 'journal_entries', 'supplier_invoices', 'contacts', 'daily_sheets', 'checks', 'partners', 'investments', 'imports', 'employees', 'cash_opening_movements', 'extra_revenue_opening_movements', 'media_assets', 'bank_accounts', 'sold_items_movements', 'accounts']) {
      await tx.run(`DELETE FROM ${tbl} WHERE branch_id = ?`, [branchId]);
    }
    try {
      await tx.run('DELETE FROM terminal_devices WHERE branch_id = ?', [branchId]);
    } catch {}
    await tx.run('DELETE FROM branch_transfers WHERE from_branch_id = ? OR to_branch_id = ?', [branchId, branchId]);
    await tx.run('DELETE FROM app_settings WHERE setting_key LIKE ?', [`%:branch:${branchId}`]);
    await tx.run('DELETE FROM branches WHERE id = ?', [branchId]);
  });

  return { success: true, deleted_id: branchId, message: `تم حذف الفرع "${existing.name}" بنجاح` };
}

// ----------------------------------------------------
// 1. Chart of Accounts
// ----------------------------------------------------
async function getAccounts() {
  await initSchema();
  const branchId = await resolveBranchId();
  await seedDefaultAccounts(branchId);
  const accounts = await all('SELECT * FROM accounts WHERE branch_id = ? ORDER BY code ASC', [branchId]);
  const balances = await all(`
    SELECT l.account_id,
           SUM(l.debit) as total_debit,
           SUM(l.credit) as total_credit
    FROM journal_entry_lines l
    JOIN journal_entries j ON j.id = l.entry_id
    WHERE j.branch_id = ?
    GROUP BY l.account_id
  `, [branchId]);

  const balanceMap = {};
  for (const b of balances) {
    balanceMap[b.account_id] = {
      debit: Number(b.total_debit || 0),
      credit: Number(b.total_credit || 0)
    };
  }

  return accounts.map(acc => {
    const b = balanceMap[acc.id] || { debit: 0, credit: 0 };
    const netBalance = acc.nature === 'debit' ? (b.debit - b.credit) : (b.credit - b.debit);
    return {
      ...acc,
      total_debit: b.debit,
      total_credit: b.credit,
      current_balance: Math.round(netBalance * 100) / 100
    };
  });
}

async function createAccount(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const res = await run(
    'INSERT INTO accounts (branch_id, code, name, type, nature, parent_code, description, is_system) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
    [branchId, data.code, data.name, data.type, data.nature, data.parent_code || null, data.description || '']
  );
  return { id: res.lastInsertRowid, branch_id: branchId, ...data };
}

// ----------------------------------------------------
// 2. Journal Entries (القيود اليومية)
// ----------------------------------------------------
async function createJournalEntry(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  let totalDebit = 0;
  let totalCredit = 0;

  for (const line of (data.lines || [])) {
    totalDebit += Number(line.debit || 0);
    totalCredit += Number(line.credit || 0);
  }

  totalDebit = Math.round(totalDebit * 100) / 100;
  totalCredit = Math.round(totalCredit * 100) / 100;

  if (Math.abs(totalDebit - totalCredit) > 0.001) {
    throw new Error(`القيد غير متوازن! مجموع المدين (${totalDebit}) لا يساوي مجموع الدائن (${totalCredit})`);
  }
  if (totalDebit <= 0) {
    throw new Error('يجب أن تكون قيمة القيد أكبر من صفر');
  }

  const entryNumber = data.entry_number
    ? await resolveUniqueCodeInBranch('journal_entries', 'entry_number', data.entry_number, branchId, 'JV')
    : await generateNextNumber('JV', 'journal_entries', 'entry_number', branchId);

  return await withTransaction(async (tx) => {
    const entryRes = await tx.run(
      'INSERT INTO journal_entries (branch_id, entry_number, entry_date, description, reference_type, reference_id) VALUES (?, ?, ?, ?, ?, ?)',
      [
        branchId,
        entryNumber,
        data.entry_date || new Date().toISOString().split('T')[0],
        data.description || '',
        data.reference_type || 'manual',
        data.reference_id || null
      ]
    );
    const entryId = entryRes.lastInsertRowid;

    for (const line of data.lines) {
      const acc = await tx.get('SELECT code, name FROM accounts WHERE id = ? AND branch_id = ?', [line.account_id, branchId]);
      if (!acc) throw new Error(`الحساب غير موجود في هذا الفرع: ${line.account_id}`);

      await tx.run(
        'INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          entryId,
          line.account_id,
          acc.code,
          acc.name,
          line.description || data.description || '',
          Number(line.debit || 0),
          Number(line.credit || 0)
        ]
      );
    }

    return { id: entryId, branch_id: branchId, entry_number: entryNumber };
  });
}

async function getJournalEntries(limit = 100) {
  await initSchema();
  const branchId = await resolveBranchId();
  const entries = await all(`
    SELECT j.*,
           (SELECT SUM(debit) FROM journal_entry_lines WHERE entry_id = j.id) as total_amount
    FROM journal_entries j
    WHERE j.branch_id = ?
    ORDER BY j.entry_date DESC, j.id DESC
    LIMIT ?
  `, [branchId, limit]);

  for (const entry of entries) {
    entry.lines = await all('SELECT * FROM journal_entry_lines WHERE entry_id = ? ORDER BY id ASC', [entry.id]);
  }
  return entries;
}

// ----------------------------------------------------
// 3. Invoices (الفواتير)
// ----------------------------------------------------
async function createInvoice(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const prefix = data.type === 'sales' ? 'INV' : 'BILL';
  const invoiceNumber = data.invoice_number
    ? await resolveUniqueCodeInBranch('invoices', 'invoice_number', data.invoice_number, branchId, prefix)
    : await generateNextNumber(prefix, 'invoices', 'invoice_number', branchId);

  let subtotal = 0;
  let taxAmount = 0;
  let totalAmount = 0;

  const preparedItems = (data.items || []).map(item => {
    const qty = Number(item.quantity);
    const price = Number(item.unit_price);
    const lineSubtotal = qty * price;
    const taxRate = item.tax_rate !== undefined ? Number(item.tax_rate) : 15;
    const lineTax = Math.round(lineSubtotal * (taxRate / 100) * 100) / 100;
    const lineTotal = lineSubtotal + lineTax;

    subtotal += lineSubtotal;
    taxAmount += lineTax;
    totalAmount += lineTotal;

    return {
      ...item,
      quantity: qty,
      unit_price: price,
      tax_rate: taxRate,
      tax_amount: lineTax,
      total: lineTotal
    };
  });

  subtotal = Math.round(subtotal * 100) / 100;
  taxAmount = Math.round(taxAmount * 100) / 100;
  totalAmount = Math.round(totalAmount * 100) / 100;

  return await withTransaction(async (tx) => {
    const invRes = await tx.run(
      'INSERT INTO invoices (branch_id, invoice_number, type, contact_id, contact_name, invoice_date, payment_method, subtotal, tax_amount, total_amount, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        branchId,
        invoiceNumber,
        data.type,
        data.contact_id || null,
        data.contact_name || (data.type === 'sales' ? 'عميل نقدي' : 'مورد عام'),
        data.invoice_date || new Date().toISOString().split('T')[0],
        data.payment_method || 'cash',
        subtotal,
        taxAmount,
        totalAmount,
        data.notes || ''
      ]
    );
    const invoiceId = invRes.lastInsertRowid;

    for (const item of preparedItems) {
      await tx.run(
        'INSERT INTO invoice_items (invoice_id, item_name, quantity, unit_price, tax_rate, tax_amount, total) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [invoiceId, item.item_name, item.quantity, item.unit_price, item.tax_rate, item.tax_amount, item.total]
      );
    }

    // Auto journal entry
    const cashAcc = await tx.get("SELECT id, code, name FROM accounts WHERE code = '1101' AND branch_id = ?", [branchId]);
    const bankAcc = await tx.get("SELECT id, code, name FROM accounts WHERE code = '1102' AND branch_id = ?", [branchId]);
    const custAcc = await tx.get("SELECT id, code, name FROM accounts WHERE code = '1103' AND branch_id = ?", [branchId]);
    const suppAcc = await tx.get("SELECT id, code, name FROM accounts WHERE code = '2101' AND branch_id = ?", [branchId]);
    const salesAcc = await tx.get("SELECT id, code, name FROM accounts WHERE code = '4101' AND branch_id = ?", [branchId]);
    const purchaseAcc = await tx.get("SELECT id, code, name FROM accounts WHERE code = '5101' AND branch_id = ?", [branchId]);
    const vatOutputAcc = await tx.get("SELECT id, code, name FROM accounts WHERE code = '2102' AND branch_id = ?", [branchId]);
    const vatInputAcc = await tx.get("SELECT id, code, name FROM accounts WHERE code = '1104' AND branch_id = ?", [branchId]);

    const entryNumber = await generateNextNumber('JV', 'journal_entries', 'entry_number', branchId, tx);
    const entryDesc = data.type === 'sales'
      ? `فاتورة مبيعات رقم ${invoiceNumber} - ${data.contact_name || 'عميل نقدي'}`
      : `فاتورة مشتريات رقم ${invoiceNumber} - ${data.contact_name || 'مورد عام'}`;

    const entryRes = await tx.run(
      'INSERT INTO journal_entries (branch_id, entry_number, entry_date, description, reference_type, reference_id) VALUES (?, ?, ?, ?, ?, ?)',
      [
        branchId,
        entryNumber,
        data.invoice_date || new Date().toISOString().split('T')[0],
        entryDesc,
        data.type === 'sales' ? 'sales_invoice' : 'purchase_invoice',
        invoiceId
      ]
    );
    const entryId = entryRes.lastInsertRowid;

    await tx.run('UPDATE invoices SET journal_entry_id = ? WHERE id = ?', [entryId, invoiceId]);

    if (data.type === 'sales') {
      let debitTargetAcc = cashAcc;
      if (data.payment_method === 'bank') debitTargetAcc = bankAcc;
      if (data.payment_method === 'credit') debitTargetAcc = custAcc;

      await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entryId, debitTargetAcc.id, debitTargetAcc.code, debitTargetAcc.name, entryDesc, totalAmount, 0]);
      await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entryId, salesAcc.id, salesAcc.code, salesAcc.name, 'إيراد مبيعات فاتورة ' + invoiceNumber, 0, subtotal]);
      if (taxAmount > 0) {
        await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [entryId, vatOutputAcc.id, vatOutputAcc.code, vatOutputAcc.name, 'ضريبة قيمة مضافة مخرجات فاتورة ' + invoiceNumber, 0, taxAmount]);
      }
    } else {
      let creditTargetAcc = cashAcc;
      if (data.payment_method === 'bank') creditTargetAcc = bankAcc;
      if (data.payment_method === 'credit') creditTargetAcc = suppAcc;

      await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entryId, purchaseAcc.id, purchaseAcc.code, purchaseAcc.name, 'تكلفة مشتريات فاتورة ' + invoiceNumber, subtotal, 0]);
      if (taxAmount > 0) {
        await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [entryId, vatInputAcc.id, vatInputAcc.code, vatInputAcc.name, 'ضريبة قيمة مضافة مدخلات فاتورة ' + invoiceNumber, taxAmount, 0]);
      }
      await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entryId, creditTargetAcc.id, creditTargetAcc.code, creditTargetAcc.name, entryDesc, 0, totalAmount]);
    }

    return { id: invoiceId, branch_id: branchId, invoice_number: invoiceNumber, journal_entry_id: entryId };
  });
}

async function getInvoices(type = 'sales', limit = 100) {
  await initSchema();
  const branchId = await resolveBranchId();
  const invoices = await all('SELECT * FROM invoices WHERE branch_id = ? AND type = ? ORDER BY invoice_date DESC, id DESC LIMIT ?', [branchId, type, limit]);
  for (const inv of invoices) {
    inv.items = await all('SELECT * FROM invoice_items WHERE invoice_id = ?', [inv.id]);
  }
  return invoices;
}

// ----------------------------------------------------
// 4. Vouchers (سندات القبض والصرف)
// ----------------------------------------------------
async function createVoucher(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const prefix = data.type === 'receipt' ? 'RV' : 'PV';
  const voucherNumber = data.voucher_number
    ? await resolveUniqueCodeInBranch('vouchers', 'voucher_number', data.voucher_number, branchId, prefix)
    : await generateNextNumber(prefix, 'vouchers', 'voucher_number', branchId);
  const amount = Number(data.amount);

  if (amount <= 0) throw new Error('مبلغ السند يجب أن يكون أكبر من صفر');

  const targetAcc = await get('SELECT id, code, name FROM accounts WHERE id = ? AND branch_id = ?', [data.target_account_id, branchId]);
  if (!targetAcc) throw new Error('الحساب المستهدف غير موجود في هذا الفرع');

  const cashAcc = await get("SELECT id, code, name FROM accounts WHERE code = '1101' AND branch_id = ?", [branchId]);
  const bankAcc = await get("SELECT id, code, name FROM accounts WHERE code = '1102' AND branch_id = ?", [branchId]);
  const sourceAcc = data.payment_method === 'bank' ? bankAcc : cashAcc;

  return await withTransaction(async (tx) => {
    const vRes = await tx.run(
      'INSERT INTO vouchers (branch_id, voucher_number, type, voucher_date, amount, payment_method, contact_id, contact_name, target_account_id, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        branchId,
        voucherNumber,
        data.type,
        data.voucher_date || new Date().toISOString().split('T')[0],
        amount,
        data.payment_method || 'cash',
        data.contact_id || null,
        data.contact_name || '',
        data.target_account_id,
        data.description || ''
      ]
    );
    const voucherId = vRes.lastInsertRowid;

    const entryNumber = await generateNextNumber('JV', 'journal_entries', 'entry_number', branchId, tx);
    const entryDesc = `${data.type === 'receipt' ? 'سند قبض' : 'سند صرف'} رقم ${voucherNumber} - ${data.description || ''}`;

    const entryRes = await tx.run(
      'INSERT INTO journal_entries (branch_id, entry_number, entry_date, description, reference_type, reference_id) VALUES (?, ?, ?, ?, ?, ?)',
      [
        branchId,
        entryNumber,
        data.voucher_date || new Date().toISOString().split('T')[0],
        entryDesc,
        data.type === 'receipt' ? 'receipt_voucher' : 'payment_voucher',
        voucherId
      ]
    );
    const entryId = entryRes.lastInsertRowid;

    await tx.run('UPDATE vouchers SET journal_entry_id = ? WHERE id = ?', [entryId, voucherId]);

    if (data.type === 'receipt') {
      await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entryId, sourceAcc.id, sourceAcc.code, sourceAcc.name, entryDesc, amount, 0]);
      await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entryId, targetAcc.id, targetAcc.code, targetAcc.name, entryDesc, 0, amount]);
    } else {
      await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entryId, targetAcc.id, targetAcc.code, targetAcc.name, entryDesc, amount, 0]);
      await tx.run('INSERT INTO journal_entry_lines (entry_id, account_id, account_code, account_name, description, debit, credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [entryId, sourceAcc.id, sourceAcc.code, sourceAcc.name, entryDesc, 0, amount]);
    }

    return { id: voucherId, branch_id: branchId, voucher_number: voucherNumber, journal_entry_id: entryId };
  });
}

async function getVouchers(type = 'receipt', limit = 100) {
  await initSchema();
  const branchId = await resolveBranchId();
  return await all(`
    SELECT v.*, a.name as target_account_name, a.code as target_account_code
    FROM vouchers v
    JOIN accounts a ON a.id = v.target_account_id
    WHERE v.branch_id = ? AND v.type = ?
    ORDER BY v.voucher_date DESC, v.id DESC
    LIMIT ?
  `, [branchId, type, limit]);
}

// ----------------------------------------------------
// 5. Contacts (العملاء والموردون)
// ----------------------------------------------------
async function getContacts(type = null) {
  await initSchema();
  const branchId = await resolveBranchId();
  if (type) {
    return await all('SELECT * FROM contacts WHERE branch_id = ? AND type = ? ORDER BY name ASC', [branchId, type]);
  }
  return await all('SELECT * FROM contacts WHERE branch_id = ? ORDER BY name ASC', [branchId]);
}

async function createContact(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const opening_balance = Number(data.opening_balance || 0);
  const res = await run(
    'INSERT INTO contacts (branch_id, type, name, phone, email, tax_number, address, opening_balance) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [branchId, data.type, data.name, data.phone || '', data.email || '', data.tax_number || '', data.address || '', opening_balance]
  );
  return { id: res.lastInsertRowid, branch_id: branchId, ...data, opening_balance };
}

// ----------------------------------------------------
// 6. Reports (التقارير المالية)
// ----------------------------------------------------
async function getTrialBalance() {
  await initSchema();
  const branchId = await resolveBranchId();
  const accounts = await all('SELECT * FROM accounts WHERE branch_id = ? ORDER BY code ASC', [branchId]);
  const balances = await all(`
    SELECT l.account_id,
           SUM(l.debit) as total_debit,
           SUM(l.credit) as total_credit
    FROM journal_entry_lines l
    JOIN journal_entries j ON j.id = l.entry_id
    WHERE j.branch_id = ?
    GROUP BY l.account_id
  `, [branchId]);

  const balanceMap = {};
  for (const b of balances) {
    balanceMap[b.account_id] = {
      debit: Number(b.total_debit || 0),
      credit: Number(b.total_credit || 0)
    };
  }

  let grandDebit = 0;
  let grandCredit = 0;

  const rows = accounts.map(acc => {
    const b = balanceMap[acc.id] || { debit: 0, credit: 0 };
    const diff = b.debit - b.credit;

    let netDebit = 0;
    let netCredit = 0;

    if (diff > 0) {
      netDebit = diff;
    } else if (diff < 0) {
      netCredit = Math.abs(diff);
    }

    grandDebit += netDebit;
    grandCredit += netCredit;

    return {
      id: acc.id,
      code: acc.code,
      name: acc.name,
      type: acc.type,
      total_debit: Math.round(b.debit * 100) / 100,
      total_credit: Math.round(b.credit * 100) / 100,
      net_debit: Math.round(netDebit * 100) / 100,
      net_credit: Math.round(netCredit * 100) / 100
    };
  });

  return {
    rows,
    total_debit: Math.round(grandDebit * 100) / 100,
    total_credit: Math.round(grandCredit * 100) / 100,
    is_balanced: Math.abs(grandDebit - grandCredit) < 0.01
  };
}

async function getGeneralLedger(accountId, startDate = null, endDate = null) {
  await initSchema();
  const branchId = await resolveBranchId();
  const account = await get('SELECT * FROM accounts WHERE id = ? AND branch_id = ?', [accountId, branchId]);
  if (!account) throw new Error('الحساب غير موجود في هذا الفرع');

  let query = `
    SELECT l.*, j.entry_number, j.entry_date, j.description as entry_desc
    FROM journal_entry_lines l
    JOIN journal_entries j ON j.id = l.entry_id
    WHERE l.account_id = ? AND j.branch_id = ?
  `;
  const params = [accountId, branchId];

  if (startDate) {
    query += ' AND j.entry_date >= ?';
    params.push(startDate);
  }
  if (endDate) {
    query += ' AND j.entry_date <= ?';
    params.push(endDate);
  }

  query += ' ORDER BY j.entry_date ASC, j.id ASC, l.id ASC';

  const lines = await all(query, params);

  let runningBalance = 0;
  const entriesWithBalance = lines.map(line => {
    if (account.nature === 'debit') {
      runningBalance += (line.debit - line.credit);
    } else {
      runningBalance += (line.credit - line.debit);
    }
    return {
      ...line,
      running_balance: Math.round(runningBalance * 100) / 100
    };
  });

  return {
    account,
    lines: entriesWithBalance,
    final_balance: Math.round(runningBalance * 100) / 100
  };
}

async function getIncomeStatement() {
  await initSchema();
  const branchId = await resolveBranchId();
  const accounts = await all("SELECT * FROM accounts WHERE branch_id = ? AND type IN ('revenue', 'expense') ORDER BY code ASC", [branchId]);
  const balances = await all(`
    SELECT l.account_id,
           SUM(l.debit) as total_debit,
           SUM(l.credit) as total_credit
    FROM journal_entry_lines l
    JOIN journal_entries j ON j.id = l.entry_id
    WHERE j.branch_id = ?
    GROUP BY l.account_id
  `, [branchId]);

  const balanceMap = {};
  for (const b of balances) {
    balanceMap[b.account_id] = {
      debit: Number(b.total_debit || 0),
      credit: Number(b.total_credit || 0)
    };
  }

  let totalRevenues = 0;
  let totalExpenses = 0;
  const revenues = [];
  const expenses = [];

  for (const acc of accounts) {
    const b = balanceMap[acc.id] || { debit: 0, credit: 0 };
    if (acc.type === 'revenue') {
      const net = b.credit - b.debit;
      totalRevenues += net;
      revenues.push({ ...acc, amount: Math.round(net * 100) / 100 });
    } else {
      const net = b.debit - b.credit;
      totalExpenses += net;
      expenses.push({ ...acc, amount: Math.round(net * 100) / 100 });
    }
  }

  const netIncome = totalRevenues - totalExpenses;
  return {
    revenues,
    expenses,
    total_revenues: Math.round(totalRevenues * 100) / 100,
    total_expenses: Math.round(totalExpenses * 100) / 100,
    net_income: Math.round(netIncome * 100) / 100
  };
}

async function getBalanceSheet() {
  await initSchema();
  const branchId = await resolveBranchId();
  const accounts = await all("SELECT * FROM accounts WHERE branch_id = ? AND type IN ('asset', 'liability', 'equity') ORDER BY code ASC", [branchId]);
  const balances = await all(`
    SELECT l.account_id,
           SUM(l.debit) as total_debit,
           SUM(l.credit) as total_credit
    FROM journal_entry_lines l
    JOIN journal_entries j ON j.id = l.entry_id
    WHERE j.branch_id = ?
    GROUP BY l.account_id
  `, [branchId]);

  const balanceMap = {};
  for (const b of balances) {
    balanceMap[b.account_id] = {
      debit: Number(b.total_debit || 0),
      credit: Number(b.total_credit || 0)
    };
  }

  const inc = await getIncomeStatement();
  const currentNetIncome = inc.net_income;

  let totalAssets = 0;
  let totalLiabilities = 0;
  let totalEquity = 0;

  const assets = [];
  const liabilities = [];
  const equity = [];

  for (const acc of accounts) {
    const b = balanceMap[acc.id] || { debit: 0, credit: 0 };
    if (acc.type === 'asset') {
      const net = b.debit - b.credit;
      totalAssets += net;
      assets.push({ ...acc, amount: Math.round(net * 100) / 100 });
    } else if (acc.type === 'liability') {
      const net = b.credit - b.debit;
      totalLiabilities += net;
      liabilities.push({ ...acc, amount: Math.round(net * 100) / 100 });
    } else if (acc.type === 'equity') {
      const net = b.credit - b.debit;
      totalEquity += net;
      equity.push({ ...acc, amount: Math.round(net * 100) / 100 });
    }
  }

  equity.push({
    id: -1,
    code: '3102-NET',
    name: 'صافي أرباح الفترة الحالية',
    type: 'equity',
    nature: 'credit',
    amount: currentNetIncome
  });
  totalEquity += currentNetIncome;

  return {
    assets,
    liabilities,
    equity,
    total_assets: Math.round(totalAssets * 100) / 100,
    total_liabilities: Math.round(totalLiabilities * 100) / 100,
    total_equity: Math.round(totalEquity * 100) / 100,
    is_balanced: Math.abs(totalAssets - (totalLiabilities + totalEquity)) < 0.01
  };
}

async function getDashboardSummary() {
  await initSchema();
  const branchId = await resolveBranchId();
  const inc = await getIncomeStatement();
  const bal = await getBalanceSheet();

  const cashAcc = await get("SELECT id FROM accounts WHERE code = '1101' AND branch_id = ?", [branchId]);
  let cashBalance = 0;
  if (cashAcc) {
    const b = await get(`
      SELECT SUM(l.debit) - SUM(l.credit) as net
      FROM journal_entry_lines l
      JOIN journal_entries j ON j.id = l.entry_id
      WHERE l.account_id = ? AND j.branch_id = ?
    `, [cashAcc.id, branchId]);
    cashBalance = Number(b?.net || 0);
  }

  const bankAcc = await get("SELECT id FROM accounts WHERE code = '1102' AND branch_id = ?", [branchId]);
  let bankBalance = 0;
  if (bankAcc) {
    const b = await get(`
      SELECT SUM(l.debit) - SUM(l.credit) as net
      FROM journal_entry_lines l
      JOIN journal_entries j ON j.id = l.entry_id
      WHERE l.account_id = ? AND j.branch_id = ?
    `, [bankAcc.id, branchId]);
    bankBalance = Number(b?.net || 0);
  }

  const custAcc = await get("SELECT id FROM accounts WHERE code = '1103' AND branch_id = ?", [branchId]);
  let receivablesBalance = 0;
  if (custAcc) {
    const b = await get(`
      SELECT SUM(l.debit) - SUM(l.credit) as net
      FROM journal_entry_lines l
      JOIN journal_entries j ON j.id = l.entry_id
      WHERE l.account_id = ? AND j.branch_id = ?
    `, [custAcc.id, branchId]);
    receivablesBalance = Number(b?.net || 0);
  }

  const suppAcc = await get("SELECT id FROM accounts WHERE code = '2101' AND branch_id = ?", [branchId]);
  let payablesBalance = 0;
  if (suppAcc) {
    const b = await get(`
      SELECT SUM(l.credit) - SUM(l.debit) as net
      FROM journal_entry_lines l
      JOIN journal_entries j ON j.id = l.entry_id
      WHERE l.account_id = ? AND j.branch_id = ?
    `, [suppAcc.id, branchId]);
    payablesBalance = Number(b?.net || 0);
  }

  return {
    total_revenues: inc.total_revenues,
    total_expenses: inc.total_expenses,
    net_income: inc.net_income,
    cash_in_hand: Math.round(cashBalance * 100) / 100,
    cash_in_bank: Math.round(bankBalance * 100) / 100,
    receivables: Math.round(receivablesBalance * 100) / 100,
    payables: Math.round(payablesBalance * 100) / 100,
    total_assets: bal.total_assets
  };
}

// ----------------------------------------------------
// 7. Daily Journal Sheets (دفتر اليومية المطور)
// ----------------------------------------------------
async function getPriorExtraRevenues(sheetDate) {
  await initSchema();
  const branchId = await resolveBranchId();
  const row = await get(`
    SELECT COALESCE(SUM(COALESCE(i.amount1, 0) - COALESCE(i.amount2, 0)), 0) as total
    FROM daily_sheet_items i
    JOIN daily_sheets s ON s.id = i.sheet_id
    WHERE s.branch_id = ?
      AND i.category IN ('extra_revenue', 'extra_revenues')
      AND s.sheet_date < ?
  `, [branchId, sheetDate]);

  return Math.round(Number(row?.total || 0) * 100) / 100;
}

async function getPriorUndepositedCash(sheetDate) {
  await initSchema();
  const branchId = await resolveBranchId();
  const row = await get(`
    SELECT 
      COALESCE(SUM(
        (COALESCE(s.sales_cash, 0) + COALESCE(s.sales_delivery, 0))
        - (
            COALESCE(item_agg.total_expenses, 0)
            + COALESCE(item_agg.extra_rev, 0)
          )
        - (
            CASE
              WHEN COALESCE(item_agg.bank_deposits_count, 0) > 0 THEN COALESCE(item_agg.bank_deposits_total, 0)
              ELSE (COALESCE(s.deposit_personal, 0) + COALESCE(s.deposit_business, 0) + COALESCE(s.deposit_owner_hand, 0))
            END
          )
      ), 0) as total_undeposited
    FROM daily_sheets s
    LEFT JOIN (
      SELECT 
        sheet_id,
        COALESCE(SUM(CASE
          WHEN category IN ('internal_expense', 'internal_expenses', 'employee_advance', 'employee_advances', 'supplier_payment', 'supplier_payments', 'cash_purchase', 'cash_purchases') THEN
            CASE WHEN COALESCE(TRIM(col4), '') = '' OR COALESCE(col4, '') LIKE '%صندوق%' OR COALESCE(col4, '') LIKE '%نقد%' THEN amount1 ELSE 0 END
          ELSE 0
        END), 0) as total_expenses,
        COALESCE(SUM(CASE WHEN category IN ('extra_revenue', 'extra_revenues') THEN amount1 ELSE 0 END), 0) as extra_rev,
        COALESCE(SUM(CASE WHEN category IN ('bank_deposit', 'bank_deposits') THEN amount1 ELSE 0 END), 0) as bank_deposits_total,
        COUNT(CASE WHEN category IN ('bank_deposit', 'bank_deposits') THEN 1 END) as bank_deposits_count
      FROM daily_sheet_items
      GROUP BY sheet_id
    ) item_agg ON item_agg.sheet_id = s.id
    WHERE s.branch_id = ? AND s.sheet_date < ?
  `, [branchId, sheetDate]);

  return Math.round(Number(row?.total_undeposited || 0) * 100) / 100;
}

async function getCumulativeStats(sheetDate) {
  await initSchema();
  const branchId = await resolveBranchId();
  const row = await get(`
    SELECT
      COALESCE(SUM(CASE WHEN sheet_date <= ? THEN (sales_cash + sales_delivery + sales_visa + sales_ittihad + sales_ittihad_qr + sales_cliq + COALESCE(sales_other, 0)) ELSE 0 END), 0) as cum_sales,
      COALESCE(SUM(CASE WHEN sheet_date <= ? THEN sales_items_count ELSE 0 END), 0) as cum_items,
      COALESCE(SUM(sales_cash + sales_delivery + sales_visa + sales_ittihad + sales_ittihad_qr + sales_cliq + COALESCE(sales_other, 0)), 0) as year_sales,
      COALESCE(SUM(sales_items_count), 0) as year_items
    FROM daily_sheets
    WHERE branch_id = ?
  `, [sheetDate, sheetDate, branchId]);

  return {
    cum_sales: Math.round(Number(row?.cum_sales || 0) * 100) / 100,
    cum_items: Number(row?.cum_items || 0),
    year_sales: Math.round(Number(row?.year_sales || 0) * 100) / 100,
    year_items: Number(row?.year_items || 0)
  };
}

async function getDailySheet(sheetDate) {
  await initSchema();
  const branchId = await resolveBranchId();
  const [sheet, priorUndeposited, priorExtraRev, cumStats, cashSummary, extraRevSummary, cashCustody] = await Promise.all([
    get('SELECT * FROM daily_sheets WHERE branch_id = ? AND sheet_date = ?', [branchId, sheetDate]),
    getPriorUndepositedCash(sheetDate),
    getPriorExtraRevenues(sheetDate),
    getCumulativeStats(sheetDate),
    getCashOpeningSummary(),
    getExtraRevenueOpeningSummary(),
    getCashCustodyOpeningBalance(branchId)
  ]);

  if (!sheet) {
    const dateObj = new Date(sheetDate + 'T00:00:00');
    const dayNames = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
    const dayName = isNaN(dateObj.getDay()) ? '' : dayNames[dateObj.getDay()];

    return {
      branch_id: branchId,
      sheet_date: sheetDate,
      day_name: dayName,
      prior_undeposited_cash: priorUndeposited,
      cash_opening_balance: Number(cashSummary?.net_balance || 0),
      cash_custody_opening: Number(cashCustody?.amount || 0),
      extra_revenue_opening_balance: Number(extraRevSummary?.net_balance || 0),
      prior_extra_revenues: priorExtraRev,
      cum_stats: cumStats,
      sales_cash: 0,
      sales_delivery: 0,
      sales_visa: 0,
      sales_ittihad: 0,
      sales_ittihad_qr: 0,
      sales_cliq: 0,
      sales_other: 0,
      sales_items_count: 0,
      deposit_personal: 0,
      deposit_business: 0,
      deposit_owner_hand: 0,
      deposit_personal_date: '',
      deposit_business_date: '',
      deposit_owner_hand_date: '',
      notes: '',
      items: {
        internal_expenses: [],
        employee_advances: [],
        supplier_payments: [],
        cash_purchases: [],
        daily_obligations: [],
        merchant_dispatches: [],
        employee_sales: [],
        extra_revenues: [],
        revenue_expenses: [],
        daily_notes: [],
        bank_deposits: []
      }
    };
  }

  const [items, bankAccounts] = await Promise.all([
    all('SELECT * FROM daily_sheet_items WHERE sheet_id = ? ORDER BY id ASC', [sheet.id]),
    all('SELECT id, name, linked_deposit_field FROM bank_accounts WHERE branch_id = ? ORDER BY id ASC', [branchId])
  ]);

  const categorizedItems = {
    internal_expenses: [],
    employee_advances: [],
    supplier_payments: [],
    cash_purchases: [],
    daily_obligations: [],
    merchant_dispatches: [],
    employee_sales: [],
    extra_revenues: [],
    revenue_expenses: [],
    daily_notes: [],
    bank_deposits: []
  };

  for (const item of items) {
    let cat = item.category;
    if (cat === 'internal_expense') cat = 'internal_expenses';
    if (cat === 'employee_advance') cat = 'employee_advances';
    if (cat === 'supplier_payment') cat = 'supplier_payments';
    if (cat === 'cash_purchase') cat = 'cash_purchases';
    if (cat === 'daily_obligation') cat = 'daily_obligations';
    if (cat === 'merchant_dispatch') cat = 'merchant_dispatches';
    if (cat === 'employee_sale') cat = 'employee_sales';
    if (cat === 'extra_revenue') cat = 'extra_revenues';
    if (cat === 'revenue_expense') cat = 'revenue_expenses';
    if (cat === 'daily_note') cat = 'daily_notes';
    if (cat === 'bank_deposit') cat = 'bank_deposits';

    if (categorizedItems[cat]) {
      categorizedItems[cat].push(item);
    }
  }

  // Backward compatibility: if this sheet only has legacy deposit columns and no bank_deposits rows yet, populate them dynamically
  if (categorizedItems.bank_deposits.length === 0) {
    const findBankByLink = (linkKey) => bankAccounts.find(b => String(b.linked_deposit_field || '').trim() === linkKey);
    if (Number(sheet.deposit_personal || 0) > 0) {
      const b = findBankByLink('deposit_personal');
      categorizedItems.bank_deposits.push({
        col1: b ? b.name : 'الحساب الشخصي',
        col2: sheet.deposit_personal_date || sheet.sheet_date || '',
        col3: b ? `bank:${b.id}` : 'deposit_personal',
        col4: 'deposit_personal',
        col5: '',
        amount1: Number(sheet.deposit_personal || 0),
        amount2: 0
      });
    }
    if (Number(sheet.deposit_business || 0) > 0) {
      const b = findBankByLink('deposit_business');
      categorizedItems.bank_deposits.push({
        col1: b ? b.name : 'حساب المؤسسة',
        col2: sheet.deposit_business_date || sheet.sheet_date || '',
        col3: b ? `bank:${b.id}` : 'deposit_business',
        col4: 'deposit_business',
        col5: '',
        amount1: Number(sheet.deposit_business || 0),
        amount2: 0
      });
    }
    if (Number(sheet.deposit_owner_hand || 0) > 0) {
      categorizedItems.bank_deposits.push({
        col1: 'تسليم المالك باليد',
        col2: sheet.deposit_owner_hand_date || sheet.sheet_date || '',
        col3: 'owner_hand',
        col4: 'deposit_owner_hand',
        col5: '',
        amount1: Number(sheet.deposit_owner_hand || 0),
        amount2: 0
      });
    }
  }

  return {
    ...sheet,
    prior_undeposited_cash: priorUndeposited,
    cash_opening_balance: Number(cashSummary?.net_balance || 0),
    cash_custody_opening: Number(cashCustody?.amount || 0),
    extra_revenue_opening_balance: Number(extraRevSummary?.net_balance || 0),
    prior_extra_revenues: priorExtraRev,
    cum_stats: cumStats,
    items: categorizedItems
  };
}

async function saveDailySheet(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const txResult = await withTransaction(async (tx) => {
    let sheet = await tx.get('SELECT id FROM daily_sheets WHERE branch_id = ? AND sheet_date = ?', [branchId, data.sheet_date]);
    let sheetId;

    if (sheet) {
      sheetId = sheet.id;
      await tx.run(`
        UPDATE daily_sheets SET
          day_name = ?,
          sales_cash = ?,
          sales_delivery = ?,
          sales_visa = ?,
          sales_ittihad = ?,
          sales_ittihad_qr = ?,
          sales_cliq = ?,
          sales_other = ?,
          sales_items_count = ?,
          deposit_personal = ?,
          deposit_business = ?,
          deposit_owner_hand = ?,
          deposit_personal_date = ?,
          deposit_business_date = ?,
          deposit_owner_hand_date = ?,
          notes = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND branch_id = ?
      `, [
        data.day_name || '',
        Number(data.sales_cash || 0),
        Number(data.sales_delivery || 0),
        Number(data.sales_visa || 0),
        Number(data.sales_ittihad || 0),
        Number(data.sales_ittihad_qr || 0),
        Number(data.sales_cliq || 0),
        Number(data.sales_other || 0),
        Number(data.sales_items_count || 0),
        Number(data.deposit_personal || 0),
        Number(data.deposit_business || 0),
        Number(data.deposit_owner_hand || 0),
        data.deposit_personal_date || '',
        data.deposit_business_date || '',
        data.deposit_owner_hand_date || '',
        data.notes || '',
        sheetId,
        branchId
      ]);

      await tx.run("DELETE FROM daily_sheet_items WHERE sheet_id = ? AND category NOT IN ('fixed_expense', 'fixed_expenses')", [sheetId]);
    } else {
      const res = await tx.run(`
        INSERT INTO daily_sheets (
          branch_id, sheet_date, day_name, sales_cash, sales_delivery, sales_visa,
          sales_ittihad, sales_ittihad_qr, sales_cliq, sales_other, sales_items_count,
          deposit_personal, deposit_business, deposit_owner_hand,
          deposit_personal_date, deposit_business_date, deposit_owner_hand_date,
          notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        branchId,
        data.sheet_date,
        data.day_name || '',
        Number(data.sales_cash || 0),
        Number(data.sales_delivery || 0),
        Number(data.sales_visa || 0),
        Number(data.sales_ittihad || 0),
        Number(data.sales_ittihad_qr || 0),
        Number(data.sales_cliq || 0),
        Number(data.sales_other || 0),
        Number(data.sales_items_count || 0),
        Number(data.deposit_personal || 0),
        Number(data.deposit_business || 0),
        Number(data.deposit_owner_hand || 0),
        data.deposit_personal_date || '',
        data.deposit_business_date || '',
        data.deposit_owner_hand_date || '',
        data.notes || ''
      ]);
      sheetId = res.lastInsertRowid;
    }

    const categories = [
      'internal_expenses',
      'employee_advances',
      'supplier_payments',
      'cash_purchases',
      'daily_obligations',
      'merchant_dispatches',
      'employee_sales',
      'extra_revenues',
      'revenue_expenses',
      'daily_notes',
      'bank_deposits'
    ];

    const categorySingularMap = {
      internal_expenses: 'internal_expense',
      employee_advances: 'employee_advance',
      supplier_payments: 'supplier_payment',
      cash_purchases: 'cash_purchase',
      daily_obligations: 'daily_obligation',
      merchant_dispatches: 'merchant_dispatch',
      employee_sales: 'employee_sale',
      extra_revenues: 'extra_revenue',
      revenue_expenses: 'revenue_expense',
      daily_notes: 'daily_note',
      bank_deposits: 'bank_deposit'
    };

    // Track previously linked check/promissory payments for this daily sheet so edits/deletes stay 100% synced
    const prevCheckPayRows = await tx.all(
      'SELECT check_id, COALESCE(SUM(amount), 0) as total_amt FROM check_payments WHERE daily_sheet_id = ? GROUP BY check_id',
      [sheetId]
    );
    const oldDailyByCheck = new Map();
    const affectedCheckIds = new Set();
    for (const row of prevCheckPayRows) {
      const cid = Number(row.check_id);
      if (cid > 0) {
        oldDailyByCheck.set(cid, roundSupplierMoney(row.total_amt));
        affectedCheckIds.add(cid);
      }
    }
    if (prevCheckPayRows.length > 0) {
      await tx.run('DELETE FROM check_payments WHERE daily_sheet_id = ?', [sheetId]);
    }

    const newDailyByCheck = new Map();

    // Clear previously auto-posted bank deposit transactions for this daily sheet so edits/deletes stay 100% synced
    await tx.run(
      "DELETE FROM bank_transactions WHERE daily_sheet_id = ? AND (source_type = 'daily_deposit' OR daily_item_id IS NOT NULL)",
      [sheetId]
    );
    const branchBankAccounts = await tx.all(
      'SELECT id, name, linked_deposit_field FROM bank_accounts WHERE branch_id = ? ORDER BY id ASC',
      [branchId]
    );
    const postedBankDeposits = [];

    if (data.items) {
      for (const cat of categories) {
        const rows = data.items[cat] || [];
        const singular = categorySingularMap[cat] || cat;
        for (const r of rows) {
          let col1 = r.col1 || '';
          let col2 = r.col2 || '';
          let col3 = r.col3 || '';
          const col4 = r.col4 || '';
          const col5 = r.col5 || '';
          const amount1 = Number(r.amount1 || 0);
          const amount2 = Number(r.amount2 || 0);

          let matchedBankAccount = null;
          if (cat === 'bank_deposits' && amount1 > 0) {
            if (!String(col2 || '').trim()) {
              col2 = String(data.sheet_date || '').trim();
            }
            matchedBankAccount = resolveBankDepositAccount(col3, col1, branchBankAccounts);
            if (matchedBankAccount) {
              col1 = matchedBankAccount.name;
              col3 = `bank:${matchedBankAccount.id}`;
            }
          }

          if (col1 || col2 || col3 || col4 || col5 || amount1 || amount2) {
            const insItemRes = await tx.run(
              'INSERT INTO daily_sheet_items (sheet_id, category, col1, col2, col3, col4, col5, amount1, amount2) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [sheetId, singular, col1, col2, col3, col4, col5, amount1, amount2]
            );
            const insertedItemId = insItemRes?.lastInsertRowid ? Number(insItemRes.lastInsertRowid) : null;

            // تثبيت حركة الإيداع البنكي تلقائياً في جدول حركات الحساب البنكي المودع فيه بنفس اليوم
            if (cat === 'bank_deposits' && amount1 > 0 && matchedBankAccount) {
              const depositAmt = Math.round(amount1 * 100) / 100;
              const depositTxDate = String(col2 || '').trim() || String(data.sheet_date || '').trim();
              const depositDayName = getArabicDayName(depositTxDate) || data.day_name || '';
              const creditDesc = depositTxDate === String(data.sheet_date || '').trim()
                ? `إيداع بنكي (${matchedBankAccount.name}) من دفتر اليومية — يومية ${data.sheet_date}${depositDayName ? ' (' + depositDayName + ')' : ''}`
                : `إيداع بنكي (${matchedBankAccount.name}) من دفتر اليومية — يومية ${data.sheet_date} (تاريخ الإيداع ${depositTxDate})`;

              const bankTxRes = await tx.run(
                `INSERT INTO bank_transactions (
                  account_id, tx_date, day_name, credit, credit_description,
                  debit, debit_description, linked_expense_type, linked_expense_category,
                  daily_sheet_id, daily_item_id, source_type
                ) VALUES (?, ?, ?, ?, ?, 0, '', '', '', ?, ?, 'daily_deposit')`,
                [
                  matchedBankAccount.id,
                  depositTxDate,
                  depositDayName,
                  depositAmt,
                  creditDesc,
                  sheetId,
                  insertedItemId
                ]
              );
              postedBankDeposits.push({
                transaction_id: bankTxRes?.lastInsertRowid ? Number(bankTxRes.lastInsertRowid) : null,
                account_id: Number(matchedBankAccount.id),
                account_name: matchedBankAccount.name,
                tx_date: depositTxDate,
                day_name: depositDayName,
                amount: depositAmt
              });
            }

            // Sync supplier_payment linked to a specific Check (شيك) or Promissory Note (كمبيالة)
            if (
              cat === 'supplier_payments' &&
              (col2 === 'check' || col2 === 'promissory') &&
              amount1 > 0
            ) {
              const targetCheckId = parseInt(String(col3 || ''), 10);
              if (Number.isInteger(targetCheckId) && targetCheckId > 0) {
                const targetCheck = await tx.get('SELECT id FROM checks WHERE id = ? AND branch_id = ?', [targetCheckId, branchId]);
                if (targetCheck) {
                  const payAmt = roundSupplierMoney(amount1);
                  const noteLabel = `دفعة من دفتر اليومية (${data.sheet_date}${data.day_name ? ' - ' + data.day_name : ''})${col1 ? ' — ' + String(col1).trim() : ''}`;
                  await tx.run(
                    'INSERT INTO check_payments (check_id, payment_date, amount, notes, daily_sheet_id) VALUES (?, ?, ?, ?, ?)',
                    [targetCheckId, data.sheet_date, payAmt, noteLabel, sheetId]
                  );
                  newDailyByCheck.set(
                    targetCheckId,
                    roundSupplierMoney((newDailyByCheck.get(targetCheckId) || 0) + payAmt)
                  );
                  affectedCheckIds.add(targetCheckId);
                }
              }
            }
          }
        }
      }
    }

    // Update paid_amount & status on all checks affected by this daily sheet
    for (const cid of affectedCheckIds) {
      const chk = await tx.get('SELECT id, amount, paid_amount, status FROM checks WHERE id = ?', [cid]);
      if (!chk) continue;
      const oldAmt = oldDailyByCheck.get(cid) || 0;
      const newAmt = newDailyByCheck.get(cid) || 0;
      const delta = roundSupplierMoney(newAmt - oldAmt);
      if (delta === 0) continue;

      const totalCheckAmt = roundSupplierMoney(chk.amount);
      const nextPaid = Math.max(0, roundSupplierMoney(Number(chk.paid_amount || 0) + delta));
      let nextStatus = normalizeCheckStatus(chk.status);
      if (totalCheckAmt > 0 && nextPaid >= totalCheckAmt && nextStatus === 'pending') {
        nextStatus = 'collected';
      } else if (delta < 0 && nextPaid < totalCheckAmt && nextStatus === 'collected') {
        nextStatus = 'pending';
      }
      await tx.run(
        'UPDATE checks SET paid_amount = ?, status = ? WHERE id = ?',
        [nextPaid, nextStatus, cid]
      );
    }

    return { sheetId, postedBankDeposits };
  });

  const savedSheet = await getDailySheet(data.sheet_date);
  return {
    ...savedSheet,
    posted_bank_deposits: txResult.postedBankDeposits || []
  };
}

async function getDailySheetsHistory(limit = 500) {
  await initSchema();
  const branchId = await resolveBranchId();
  const sheets = await all(`
    SELECT s.*,
      COALESCE(bd.bank_deposits_total, 0) as bank_deposits_total,
      COALESCE(bd.bank_deposits_count, 0) as bank_deposits_count
    FROM daily_sheets s
    LEFT JOIN (
      SELECT sheet_id, SUM(amount1) as bank_deposits_total, COUNT(*) as bank_deposits_count
      FROM daily_sheet_items
      WHERE category IN ('bank_deposit', 'bank_deposits')
      GROUP BY sheet_id
    ) bd ON bd.sheet_id = s.id
    WHERE s.branch_id = ?
    ORDER BY s.sheet_date DESC
    LIMIT ?
  `, [branchId, limit]);
  return sheets.map(s => {
    const totalSales = Number(s.sales_cash || 0) + Number(s.sales_delivery || 0) +
      Number(s.sales_visa || 0) + Number(s.sales_ittihad || 0) +
      Number(s.sales_ittihad_qr || 0) + Number(s.sales_cliq || 0) + Number(s.sales_other || 0);
    const totalDeposits = Number(s.bank_deposits_count || 0) > 0
      ? Number(s.bank_deposits_total || 0)
      : Number(s.deposit_personal || 0) + Number(s.deposit_business || 0) + Number(s.deposit_owner_hand || 0);
    return {
      id: s.id,
      branch_id: s.branch_id,
      sheet_date: s.sheet_date,
      day_name: s.day_name,
      total_sales: Math.round(totalSales * 100) / 100,
      sales_items_count: Number(s.sales_items_count || 0),
      total_deposits: Math.round(totalDeposits * 100) / 100,
      total_expenses: 0,
      notes: s.notes || '',
      created_at: s.created_at
    };
  });
}

async function clearAllDailySheets() {
  await initSchema();
  const branchId = await resolveBranchId();
  return await withTransaction(async (tx) => {
    const linkedPayRows = await tx.all(
      'SELECT check_id, COALESCE(SUM(amount), 0) as total_amt FROM check_payments WHERE daily_sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?) GROUP BY check_id',
      [branchId]
    );
    if (linkedPayRows.length > 0) {
      await tx.run('DELETE FROM check_payments WHERE daily_sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?)', [branchId]);
      for (const row of linkedPayRows) {
        const cid = Number(row.check_id);
        const chk = await tx.get('SELECT id, amount, paid_amount, status FROM checks WHERE id = ? AND branch_id = ?', [cid, branchId]);
        if (!chk) continue;
        const nextPaid = Math.max(0, roundSupplierMoney(Number(chk.paid_amount || 0) - Number(row.total_amt || 0)));
        const nextStatus = (nextPaid < roundSupplierMoney(chk.amount) && normalizeCheckStatus(chk.status) === 'collected')
          ? 'pending'
          : normalizeCheckStatus(chk.status);
        await tx.run('UPDATE checks SET paid_amount = ?, status = ? WHERE id = ?', [nextPaid, nextStatus, cid]);
      }
    }
    await tx.run(
      "DELETE FROM bank_transactions WHERE daily_sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?) AND (source_type = 'daily_deposit' OR daily_item_id IS NOT NULL)",
      [branchId]
    );
    await tx.run('DELETE FROM daily_sheet_items WHERE sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?)', [branchId]);
    await tx.run('DELETE FROM daily_sheets WHERE branch_id = ?', [branchId]);
    return { success: true, branch_id: branchId, message: 'تم تصفير جميع دفاتر اليومية للفرع النشط بنجاح' };
  });
}

// ----------------------------------------------------
// 8. Modules (المبيعات، المصاريف، الموردون، الموظفون...)
// ----------------------------------------------------
async function getSalesSummary(options = {}) {
  await initSchema();
  const scope = getContextScope(options?.scope);
  const isAll = scope === 'all';
  const branchId = isAll ? null : await resolveBranchId(options?.branchId);

  const totals = isAll
    ? await get(`
        SELECT
          COALESCE(SUM(sales_cash), 0) as cash,
          COALESCE(SUM(sales_delivery), 0) as delivery,
          COALESCE(SUM(sales_visa), 0) as visa,
          COALESCE(SUM(sales_ittihad), 0) as ittihad,
          COALESCE(SUM(sales_ittihad_qr), 0) as ittihad_qr,
          COALESCE(SUM(sales_cliq), 0) as cliq,
          COALESCE(SUM(sales_other), 0) as other,
          COALESCE(SUM(sales_items_count), 0) as items_count
        FROM daily_sheets
      `)
    : await get(`
        SELECT
          COALESCE(SUM(sales_cash), 0) as cash,
          COALESCE(SUM(sales_delivery), 0) as delivery,
          COALESCE(SUM(sales_visa), 0) as visa,
          COALESCE(SUM(sales_ittihad), 0) as ittihad,
          COALESCE(SUM(sales_ittihad_qr), 0) as ittihad_qr,
          COALESCE(SUM(sales_cliq), 0) as cliq,
          COALESCE(SUM(sales_other), 0) as other,
          COALESCE(SUM(sales_items_count), 0) as items_count
        FROM daily_sheets
        WHERE branch_id = ?
      `, [branchId]);

  const grandTotal = Number(totals?.cash || 0) + Number(totals?.delivery || 0) + Number(totals?.visa || 0) +
    Number(totals?.ittihad || 0) + Number(totals?.ittihad_qr || 0) + Number(totals?.cliq || 0) + Number(totals?.other || 0);

  const historyWhereBranch = isAll ? '' : 's.branch_id = ? AND';
  const historyParams = isAll ? [] : [branchId];

  const history = await all(`
    SELECT
      s.id,
      s.branch_id,
      COALESCE(b.name, '') as branch_name,
      COALESCE(b.code, '') as branch_code,
      s.sheet_date,
      s.day_name,
      COALESCE(s.sales_cash, 0) as sales_cash,
      COALESCE(s.sales_delivery, 0) as sales_delivery,
      COALESCE(s.sales_visa, 0) as sales_visa,
      COALESCE(s.sales_ittihad, 0) as sales_ittihad,
      COALESCE(s.sales_ittihad_qr, 0) as sales_ittihad_qr,
      COALESCE(s.sales_cliq, 0) as sales_cliq,
      COALESCE(s.sales_other, 0) as sales_other,
      (COALESCE(s.sales_cash, 0) + COALESCE(s.sales_delivery, 0) + COALESCE(s.sales_visa, 0) + COALESCE(s.sales_ittihad, 0) + COALESCE(s.sales_ittihad_qr, 0) + COALESCE(s.sales_cliq, 0) + COALESCE(s.sales_other, 0)) as day_total,
      s.sales_items_count,
      COALESCE(NULLIF(s.notes, ''), (
        SELECT STRING_AGG(col1, ' | ')
        FROM daily_sheet_items
        WHERE sheet_id = s.id AND category = 'daily_note'
      ), '') as notes
    FROM daily_sheets s
    LEFT JOIN branches b ON b.id = s.branch_id
    WHERE ${historyWhereBranch} (
      COALESCE(s.sales_cash, 0) > 0
      OR COALESCE(s.sales_delivery, 0) > 0
      OR COALESCE(s.sales_visa, 0) > 0
      OR COALESCE(s.sales_ittihad, 0) > 0
      OR COALESCE(s.sales_ittihad_qr, 0) > 0
      OR COALESCE(s.sales_cliq, 0) > 0
      OR COALESCE(s.sales_other, 0) > 0
      OR COALESCE(s.sales_items_count, 0) > 0
    )
    ORDER BY s.sheet_date ASC, s.branch_id ASC
  `, historyParams);

  let branchesComparison = [];
  if (isAll) {
    const compRows = await all(`
      SELECT
        b.id as branch_id,
        b.code as branch_code,
        b.name as branch_name,
        b.is_active,
        b.is_default,
        COUNT(CASE WHEN (
          COALESCE(s.sales_cash, 0) > 0 OR COALESCE(s.sales_delivery, 0) > 0 OR COALESCE(s.sales_visa, 0) > 0
          OR COALESCE(s.sales_ittihad, 0) > 0 OR COALESCE(s.sales_ittihad_qr, 0) > 0 OR COALESCE(s.sales_cliq, 0) > 0
          OR COALESCE(s.sales_other, 0) > 0 OR COALESCE(s.sales_items_count, 0) > 0
        ) THEN 1 END) as days_count,
        COALESCE(SUM(s.sales_cash), 0) as cash,
        COALESCE(SUM(s.sales_delivery), 0) as delivery,
        COALESCE(SUM(s.sales_visa), 0) as visa,
        COALESCE(SUM(s.sales_ittihad), 0) as ittihad,
        COALESCE(SUM(s.sales_ittihad_qr), 0) as ittihad_qr,
        COALESCE(SUM(s.sales_cliq), 0) as cliq,
        COALESCE(SUM(s.sales_other), 0) as other,
        COALESCE(SUM(s.sales_items_count), 0) as items_count
      FROM branches b
      LEFT JOIN daily_sheets s ON s.branch_id = b.id
      GROUP BY b.id, b.code, b.name, b.is_active, b.is_default
      ORDER BY b.is_default DESC, b.id ASC
    `);
    branchesComparison = (compRows || []).map(r => {
      const cash = Math.round(Number(r.cash || 0) * 100) / 100;
      const delivery = Math.round(Number(r.delivery || 0) * 100) / 100;
      const visa = Math.round(Number(r.visa || 0) * 100) / 100;
      const ittihad = Math.round(Number(r.ittihad || 0) * 100) / 100;
      const ittihad_qr = Math.round(Number(r.ittihad_qr || 0) * 100) / 100;
      const cliq = Math.round(Number(r.cliq || 0) * 100) / 100;
      const other = Math.round(Number(r.other || 0) * 100) / 100;
      const total = Math.round((cash + delivery + visa + ittihad + ittihad_qr + cliq + other) * 100) / 100;
      return {
        branch_id: Number(r.branch_id),
        branch_code: r.branch_code || '',
        branch_name: r.branch_name || '',
        is_active: r.is_active !== false,
        is_default: Boolean(r.is_default),
        days_count: Number(r.days_count || 0),
        cash,
        delivery,
        visa,
        ittihad,
        ittihad_qr,
        cliq,
        other,
        items_count: Number(r.items_count || 0),
        grand_total: total
      };
    });
  }

  return {
    scope: isAll ? 'all' : 'branch',
    branch_id: branchId,
    totals: {
      cash: Number(totals?.cash || 0),
      delivery: Number(totals?.delivery || 0),
      visa: Number(totals?.visa || 0),
      ittihad: Number(totals?.ittihad || 0),
      ittihad_qr: Number(totals?.ittihad_qr || 0),
      cliq: Number(totals?.cliq || 0),
      other: Number(totals?.other || 0),
      items_count: Number(totals?.items_count || 0),
      grand_total: grandTotal
    },
    history,
    branches_comparison: branchesComparison
  };
}

async function getExpensesSummary(options = {}) {
  await initSchema();
  const scope = getContextScope(options?.scope);
  const isAll = scope === 'all';
  const branchId = isAll ? null : await resolveBranchId(options?.branchId);

  const rows = await all(`
    SELECT 
      i.id,
      s.branch_id,
      COALESCE(b.name, '') as branch_name,
      COALESCE(b.code, '') as branch_code,
      s.sheet_date,
      s.day_name,
      i.category,
      i.col1 as description,
      i.col2 as main_category,
      i.col3 as sub_category,
      i.col4 as payment_channel,
      i.amount1 as amount,
      i.col2 as note
    FROM daily_sheet_items i
    JOIN daily_sheets s ON s.id = i.sheet_id
    LEFT JOIN branches b ON b.id = s.branch_id
    WHERE ${isAll ? '' : 's.branch_id = ? AND'} i.category IN ('internal_expense', 'internal_expenses', 'employee_advance', 'employee_advances', 'operational_expense', 'fixed_expense', 'fixed_expenses')
      AND COALESCE(i.amount1, 0) > 0
    ORDER BY
      s.sheet_date ASC,
      CASE
        WHEN i.category IN ('internal_expense', 'internal_expenses', 'operational_expense', 'fixed_expense', 'fixed_expenses') THEN 1
        WHEN i.category IN ('employee_advance', 'employee_advances') THEN 2
        ELSE 3
      END ASC,
      i.id ASC
  `, isAll ? [] : [branchId]);

  let totalOperational = 0;
  let totalFixed = 0;
  const operationalItems = [];
  const fixedItems = [];

  for (const r of rows) {
    const amt = Number(r.amount || 0);
    const isEmployeeAdvance = r.category === 'employee_advance' || r.category === 'employee_advances';
    const isFixed = r.category === 'fixed_expense' || r.category === 'fixed_expenses' || r.main_category === 'المصاريف الثابتة';
    r.source_table = isEmployeeAdvance ? 'سحوبات موظفين' : 'مصاريف داخلية';
    r.main_category = isFixed ? 'المصاريف الثابتة' : (r.main_category || 'المصاريف التشغيلية');
    r.sub_category = r.sub_category || '';
    r.payment_channel = r.payment_channel || '';
    r.description = r.description || '';

    if (isFixed) {
      totalFixed += amt;
      r.expense_type = 'fixed';
      fixedItems.push(r);
    } else {
      totalOperational += amt;
      r.expense_type = 'operational';
      operationalItems.push(r);
    }
  }

  // الترحيل التلقائي من صفحة البنوك (حركات المدين المطابقة لبنود المصاريف التشغيلية أو الثابتة)
  try {
    const defsCache = new Map();
    const getDefsForBranch = async (bId) => {
      const k = Number(bId || 0);
      if (!defsCache.has(k)) {
        defsCache.set(k, await getExpenseDefinitions(k || null));
      }
      return defsCache.get(k);
    };

    const bankDebits = await all(`
      SELECT
        bt.id,
        bt.account_id,
        ba.branch_id,
        COALESCE(b.name, '') as branch_name,
        COALESCE(b.code, '') as branch_code,
        ba.name as account_name,
        bt.tx_date,
        bt.day_name,
        bt.debit,
        bt.debit_description,
        bt.linked_expense_type,
        bt.linked_expense_category
      FROM bank_transactions bt
      JOIN bank_accounts ba ON ba.id = bt.account_id
      LEFT JOIN branches b ON b.id = ba.branch_id
      WHERE ${isAll ? '' : 'ba.branch_id = ? AND'} COALESCE(bt.debit, 0) > 0
      ORDER BY bt.tx_date ASC, bt.id ASC
    `, isAll ? [] : [branchId]);

    for (const bt of bankDebits) {
      const amt = Number(bt.debit || 0);
      if (!(amt > 0)) continue;
      const expenseDefs = await getDefsForBranch(bt.branch_id);
      const match = matchBankDebitToExpense(
        bt.debit_description || '',
        expenseDefs,
        bt.linked_expense_type || '',
        bt.linked_expense_category || ''
      );
      if (!match.matched) continue;

      const isFixed = match.expense_type === 'fixed';
      const expRow = {
        id: 'bank_' + bt.id,
        branch_id: bt.branch_id,
        branch_name: bt.branch_name || '',
        branch_code: bt.branch_code || '',
        bank_tx_id: bt.id,
        bank_account_id: bt.account_id,
        source_origin: 'bank',
        sheet_date: bt.tx_date,
        day_name: bt.day_name || getArabicDayName(bt.tx_date),
        category: isFixed ? 'fixed_expense' : 'internal_expense',
        source_table: `البنوك (${bt.account_name || 'حساب بنكي'})`,
        main_category: isFixed ? 'المصاريف الثابتة' : 'المصاريف التشغيلية',
        sub_category: match.category_name || '',
        payment_channel: bt.account_name || 'بنك',
        description: bt.debit_description || match.category_name || 'مصروف بنكي',
        amount: Math.round(amt * 100) / 100,
        note: `مرحل تلقائياً من صفحة البنوك (${bt.account_name || ''})`,
        expense_type: isFixed ? 'fixed' : 'operational'
      };

      rows.push(expRow);
      if (isFixed) {
        totalFixed += amt;
        fixedItems.push(expRow);
      } else {
        totalOperational += amt;
        operationalItems.push(expRow);
      }
    }

    rows.sort((a, b) => String(a.sheet_date || '').localeCompare(String(b.sheet_date || '')));
    operationalItems.sort((a, b) => String(a.sheet_date || '').localeCompare(String(b.sheet_date || '')));
    fixedItems.sort((a, b) => String(a.sheet_date || '').localeCompare(String(b.sheet_date || '')));
  } catch (bankExpErr) {
    console.warn('Warning merging bank debit expenses:', bankExpErr.message);
  }

  let branchesComparison = [];
  if (isAll) {
    const allBranches = await getBranches(true);
    const map = new Map();
    for (const b of allBranches) {
      map.set(Number(b.id), {
        branch_id: Number(b.id),
        branch_code: b.code,
        branch_name: b.name,
        is_active: b.is_active,
        is_default: b.is_default,
        operational_expenses: 0,
        fixed_expenses: 0,
        grand_total: 0,
        count: 0
      });
    }
    for (const item of rows) {
      const bid = Number(item.branch_id || 0);
      if (!map.has(bid)) continue;
      const entry = map.get(bid);
      const amt = Number(item.amount || 0);
      if (item.expense_type === 'fixed') entry.fixed_expenses += amt;
      else entry.operational_expenses += amt;
      entry.grand_total += amt;
      entry.count += 1;
    }
    branchesComparison = Array.from(map.values()).map(e => ({
      ...e,
      operational_expenses: Math.round(e.operational_expenses * 100) / 100,
      fixed_expenses: Math.round(e.fixed_expenses * 100) / 100,
      grand_total: Math.round(e.grand_total * 100) / 100
    }));
  }

  const opRounded = Math.round(totalOperational * 100) / 100;
  const fixRounded = Math.round(totalFixed * 100) / 100;
  const grandRounded = Math.round((totalOperational + totalFixed) * 100) / 100;

  return {
    scope: isAll ? 'all' : 'branch',
    branch_id: branchId,
    grand_total: grandRounded,
    categories: {
      operational_expenses: opRounded,
      fixed_expenses: fixRounded,
      internal_expenses: opRounded
    },
    totals: {
      operational_expenses: opRounded,
      fixed_expenses: fixRounded,
      internal_expenses: opRounded,
      grand_total: grandRounded
    },
    operational_items: operationalItems,
    fixed_items: fixedItems,
    items: rows,
    branches_comparison: branchesComparison
  };
}

async function createExpenseRecord(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const sheetDate = data.sheet_date || new Date().toISOString().split('T')[0];
  const expType = data.expense_type === 'fixed' ? 'fixed_expense' : 'internal_expense';
  const description = (data.description || '').trim();
  const amount = Number(data.amount || 0);
  const note = (data.note || '').trim();

  if (!description || amount <= 0) {
    throw new Error('يرجى إدخال بيان المصروف والقيمة بشكل صحيح');
  }

  return await withTransaction(async (tx) => {
    let sheet = await tx.get('SELECT id FROM daily_sheets WHERE branch_id = ? AND sheet_date = ?', [branchId, sheetDate]);
    let sheetId;
    if (sheet) {
      sheetId = sheet.id;
    } else {
      const dateObj = new Date(sheetDate + 'T12:00:00');
      const dayNames = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
      const dayName = isNaN(dateObj.getDay()) ? '' : dayNames[dateObj.getDay()];
      const ins = await tx.run(
        'INSERT INTO daily_sheets (branch_id, sheet_date, day_name) VALUES (?, ?, ?)',
        [branchId, sheetDate, dayName]
      );
      sheetId = ins.lastInsertRowid;
    }

    const res = await tx.run(
      'INSERT INTO daily_sheet_items (sheet_id, category, col1, col2, amount1) VALUES (?, ?, ?, ?, ?)',
      [sheetId, expType, description, note, amount]
    );
    return { id: res.lastInsertRowid, branch_id: branchId, sheet_date: sheetDate, category: expType, description, amount, note };
  });
}

async function deleteExpenseRecord(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run(
    'DELETE FROM daily_sheet_items WHERE id = ? AND sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?)',
    [Number(id), branchId]
  );
  return { deleted: true, id: Number(id) };
}

function roundSupplierMoney(val) {
  const num = Math.round((Number(val) || 0) * 100) / 100;
  return Math.abs(num) < 0.005 ? 0 : num;
}

function normalizeSupplierKey(name) {
  return String(name || '').trim().toLowerCase();
}

async function getSuppliersList() {
  await initSchema();
  const branchId = await resolveBranchId();
  const [contacts, allInvoices, allPayments] = await Promise.all([
    all("SELECT * FROM contacts WHERE branch_id = ? AND type = 'supplier' ORDER BY name ASC", [branchId]),
    all("SELECT * FROM supplier_invoices WHERE branch_id = ? ORDER BY invoice_date ASC, id ASC", [branchId]),
    all(`
      SELECT
        i.id as payment_id,
        i.col1 as supplier_name,
        i.col4 as payment_channel,
        i.amount1 as amount,
        s.sheet_date,
        s.day_name
      FROM daily_sheet_items i
      JOIN daily_sheets s ON s.id = i.sheet_id
      WHERE s.branch_id = ?
        AND i.category IN ('supplier_payment', 'supplier_payments')
        AND COALESCE(i.col2, '') IN ('', 'invoices')
        AND COALESCE(i.amount1, 0) > 0
      ORDER BY s.sheet_date ASC, i.id ASC
    `, [branchId])
  ]);

  const byKey = new Map();
  const byId = new Map();

  const ensureEntry = (id, rawName, openingBalance = 0) => {
    const cleanName = String(rawName || '').trim();
    const key = normalizeSupplierKey(cleanName);
    if (!key) return null;
    if (!byKey.has(key)) {
      const entry = {
        id: id ? Number(id) : null,
        name: cleanName,
        opening_balance: roundSupplierMoney(openingBalance),
        total_invoices: 0,
        invoice_count: 0,
        total_discounts: 0,
        total_returns: 0,
        total_paid_invoices: 0,
        total_paid_daily: 0,
        total_paid: 0,
        payments_count: 0,
        net_balance: 0,
        payment_date: '-',
        day_name: '',
        movements: []
      };
      byKey.set(key, entry);
      if (entry.id) byId.set(entry.id, entry);
      return entry;
    }
    const existing = byKey.get(key);
    if (!existing.id && id) {
      existing.id = Number(id);
      byId.set(existing.id, existing);
    }
    return existing;
  };

  for (const c of contacts) {
    ensureEntry(c.id, c.name, Number(c.opening_balance || 0));
  }

  for (const inv of allInvoices) {
    const invSuppId = inv.supplier_id ? Number(inv.supplier_id) : null;
    let entry = (invSuppId && byId.has(invSuppId)) ? byId.get(invSuppId) : null;
    if (!entry) {
      entry = ensureEntry(invSuppId, inv.supplier_name, 0);
    }
    if (!entry) continue;

    const invAmt = roundSupplierMoney(inv.invoice_amount);
    const discAmt = roundSupplierMoney(inv.discount_amount);
    const retAmt = roundSupplierMoney(inv.return_amount);
    const paidAmt = roundSupplierMoney(inv.paid_amount);
    const invNum = String(inv.invoice_number || '').trim();
    const invDate = String(inv.invoice_date || '').trim();
    const hasInvoice = invAmt > 0 || invNum !== '';

    entry.total_invoices = roundSupplierMoney(entry.total_invoices + invAmt);
    entry.total_discounts = roundSupplierMoney(entry.total_discounts + discAmt);
    entry.total_returns = roundSupplierMoney(entry.total_returns + retAmt);
    entry.total_paid_invoices = roundSupplierMoney(entry.total_paid_invoices + paidAmt);
    if (hasInvoice) entry.invoice_count += 1;
    if (paidAmt > 0) {
      entry.payments_count += 1;
      if (invDate && (entry.payment_date === '-' || invDate >= entry.payment_date)) {
        entry.payment_date = invDate;
        entry.day_name = '';
      }
    }

    entry.movements.push({
      id: `inv_${inv.id}`,
      type: 'invoice',
      date: invDate,
      day_name: '',
      invoice_amount: invAmt,
      discount_amount: discAmt,
      return_amount: retAmt,
      paid_amount: paidAmt,
      has_invoice: hasInvoice
    });
  }

  for (const p of allPayments) {
    const entry = ensureEntry(null, p.supplier_name, 0);
    if (!entry) continue;

    const paidAmt = roundSupplierMoney(p.amount);
    const payDate = String(p.sheet_date || '').trim();
    const dayName = String(p.day_name || '').trim();

    entry.total_paid_daily = roundSupplierMoney(entry.total_paid_daily + paidAmt);
    entry.payments_count += 1;
    if (payDate && (entry.payment_date === '-' || payDate >= entry.payment_date)) {
      entry.payment_date = payDate;
      entry.day_name = dayName;
    }

    entry.movements.push({
      id: `pay_${p.payment_id}`,
      type: 'payment',
      date: payDate,
      day_name: dayName,
      invoice_amount: 0,
      discount_amount: 0,
      return_amount: 0,
      paid_amount: paidAmt,
      has_invoice: false
    });
  }

  const suppliersList = Array.from(byKey.values()).map(entry => {
    entry.movements.sort((a, b) => {
      const cmp = (a.date || '').localeCompare(b.date || '');
      if (cmp !== 0) return cmp;
      if (a.type !== b.type) return a.type === 'invoice' ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });
    entry.total_paid = roundSupplierMoney(entry.total_paid_invoices + entry.total_paid_daily);
    entry.net_balance = roundSupplierMoney(
      entry.opening_balance + entry.total_invoices - entry.total_discounts - entry.total_returns - entry.total_paid
    );
    return entry;
  });

  suppliersList.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return suppliersList;
}

async function createSupplier(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const name = String(data?.name || '').trim();
  if (!name) throw new Error('اسم المورد مطلوب');
  const opening_balance = roundSupplierMoney(data?.opening_balance || 0);
  const existing = await get("SELECT * FROM contacts WHERE branch_id = ? AND type = 'supplier' AND LOWER(TRIM(name)) = LOWER(?)", [branchId, name]);
  if (existing) {
    if (data?.opening_balance !== undefined) {
      await run('UPDATE contacts SET opening_balance = ? WHERE id = ? AND branch_id = ? AND type = ?', [opening_balance, existing.id, branchId, 'supplier']);
    }
    return { ...existing, opening_balance };
  }
  return await createContact({ ...data, name, type: 'supplier', opening_balance });
}

async function updateSupplier(id, data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new Error('معرف المورد غير صالح');
  }
  const existing = await get("SELECT * FROM contacts WHERE id = ? AND branch_id = ? AND type = 'supplier'", [numericId, branchId]);
  if (!existing) {
    throw new Error('المورد غير موجود في هذا الفرع');
  }

  if (data.opening_balance !== undefined) {
    await run(
      'UPDATE contacts SET opening_balance = ? WHERE id = ? AND branch_id = ? AND type = ?',
      [roundSupplierMoney(data.opening_balance), numericId, branchId, 'supplier']
    );
  }
  if (data.name) {
    const newName = String(data.name).trim();
    if (!newName) throw new Error('اسم المورد مطلوب');
    const oldName = String(existing.name || '').trim();
    await run('UPDATE contacts SET name = ? WHERE id = ? AND branch_id = ? AND type = ?', [newName, numericId, branchId, 'supplier']);
    if (oldName && oldName !== newName) {
      await run(
        'UPDATE supplier_invoices SET supplier_name = ? WHERE branch_id = ? AND (supplier_id = ? OR TRIM(LOWER(supplier_name)) = TRIM(LOWER(?)))',
        [newName, branchId, numericId, oldName]
      );
      await run(
        "UPDATE daily_sheet_items SET col1 = ? WHERE sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?) AND category IN ('supplier_payment', 'supplier_payments') AND TRIM(LOWER(col1)) = TRIM(LOWER(?))",
        [newName, branchId, oldName]
      );
    }
  }
  return { success: true };
}


// ----------------------------------------------------
// Supplier Ledger / Statement & Invoices
// ----------------------------------------------------
async function getSupplierStatement(id, name) {
  await initSchema();
  const branchId = await resolveBranchId();
  const parsedId = parseInt(id, 10);
  const validId = Number.isInteger(parsedId) && parsedId > 0 ? parsedId : null;
  const cleanName = String(name || '').trim();

  let contact = null;
  if (validId) {
    contact = await get("SELECT * FROM contacts WHERE id = ? AND branch_id = ? AND type = 'supplier'", [validId, branchId]);
  }
  if (!contact && cleanName) {
    contact = await get("SELECT * FROM contacts WHERE branch_id = ? AND TRIM(LOWER(name)) = TRIM(LOWER(?)) AND type = 'supplier'", [branchId, cleanName]);
  }
  if (!contact && cleanName) {
    contact = await createSupplier({ name: cleanName });
  }

  const supplierId = contact?.id ? Number(contact.id) : validId;
  const supplierName = String(contact?.name || cleanName || '').trim();
  const openingBalance = roundSupplierMoney(contact?.opening_balance || 0);

  // Invoices & manual entries (match by valid supplier_id OR case/space-insensitive supplier_name within active branch)
  let invoices = [];
  if (supplierId && supplierName) {
    invoices = await all(
      "SELECT * FROM supplier_invoices WHERE branch_id = ? AND (supplier_id = ? OR TRIM(LOWER(supplier_name)) = TRIM(LOWER(?))) ORDER BY invoice_date ASC, id ASC",
      [branchId, supplierId, supplierName]
    );
  } else if (supplierId) {
    invoices = await all(
      "SELECT * FROM supplier_invoices WHERE branch_id = ? AND supplier_id = ? ORDER BY invoice_date ASC, id ASC",
      [branchId, supplierId]
    );
  } else if (supplierName) {
    invoices = await all(
      "SELECT * FROM supplier_invoices WHERE branch_id = ? AND TRIM(LOWER(supplier_name)) = TRIM(LOWER(?)) ORDER BY invoice_date ASC, id ASC",
      [branchId, supplierName]
    );
  }

  // Daily sheet payments
  const payments = supplierName ? await all(`
    SELECT
      i.id as payment_id,
      i.col1 as supplier_name,
      i.col4 as payment_channel,
      i.amount1 as amount,
      s.sheet_date as date,
      s.day_name
    FROM daily_sheet_items i
    JOIN daily_sheets s ON s.id = i.sheet_id
    WHERE s.branch_id = ?
      AND i.category IN ('supplier_payment', 'supplier_payments')
      AND TRIM(LOWER(i.col1)) = TRIM(LOWER(?))
      AND COALESCE(i.col2, '') IN ('', 'invoices')
      AND COALESCE(i.amount1, 0) > 0
    ORDER BY s.sheet_date ASC, i.id ASC
  `, [branchId, supplierName]) : [];

  const transactions = [];

  // 1. Initial Opening balance entry (supports positive or negative carried balance)
  if (openingBalance !== 0) {
    transactions.push({
      id: 'op_' + (supplierId || 0),
      raw_id: 0,
      date: '-',
      type: 'opening',
      invoice_number: '-',
      opening_balance: openingBalance,
      invoice_amount: 0,
      discount_amount: 0,
      return_amount: 0,
      paid_amount: 0,
      notes: 'رصيد مدور من سنوات سابقة (ذمة سابقة)',
      can_delete: false
    });
  }

  // Fetch itemized rows for all invoices of this supplier in one batch
  const invoiceIds = invoices.map(inv => Number(inv.id)).filter(n => Number.isInteger(n) && n > 0);
  const itemsByInvoiceId = new Map();
  if (invoiceIds.length > 0) {
    const placeholders = invoiceIds.map(() => '?').join(',');
    const itemRows = await all(
      `SELECT * FROM supplier_invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY sort_order ASC, id ASC`,
      invoiceIds
    );
    for (const it of itemRows) {
      const invId = Number(it.invoice_id);
      if (!itemsByInvoiceId.has(invId)) itemsByInvoiceId.set(invId, []);
      itemsByInvoiceId.get(invId).push({
        id: Number(it.id),
        invoice_id: invId,
        item_category: String(it.item_category || '').trim(),
        fabric_description: String(it.fabric_description || '').trim(),
        model_description: String(it.model_description || '').trim(),
        model_number: String(it.model_number || '').trim(),
        season: String(it.season || '').trim(),
        quantity: Number(it.quantity || 0),
        unit_price: roundSupplierMoney(it.unit_price),
        line_total: roundSupplierMoney(it.line_total)
      });
    }
  }

  // 2. Invoices entries
  for (const inv of invoices) {
    const invItems = itemsByInvoiceId.get(Number(inv.id)) || [];
    const totalPieces = invItems.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
    transactions.push({
      id: inv.id,
      raw_id: Number(inv.id) || 0,
      date: inv.invoice_date || '-',
      type: 'invoice',
      invoice_number: String(inv.invoice_number || '').trim() || '-',
      opening_balance: 0,
      invoice_amount: roundSupplierMoney(inv.invoice_amount),
      discount_amount: roundSupplierMoney(inv.discount_amount),
      return_amount: roundSupplierMoney(inv.return_amount),
      paid_amount: roundSupplierMoney(inv.paid_amount),
      notes: String(inv.notes || '').trim(),
      items: invItems,
      items_count: invItems.length,
      total_pieces: Math.round(totalPieces * 100) / 100,
      can_delete: true
    });
  }

  // 3. Daily journal payment entries
  for (const p of payments) {
    transactions.push({
      id: 'pay_' + p.payment_id,
      raw_id: Number(p.payment_id) || 0,
      date: p.date || '-',
      sheet_date: p.date || '',
      type: 'payment',
      invoice_number: '-',
      opening_balance: 0,
      invoice_amount: 0,
      discount_amount: 0,
      return_amount: 0,
      paid_amount: roundSupplierMoney(p.amount),
      notes: `دفعة مسددة من دفتر اليومية (${p.payment_channel || 'صندوق'}${p.day_name ? ` - ${p.day_name}` : ''})`,
      can_delete: false
    });
  }

  // Sort transactions chronologically with deterministic tie-breaking (opening -> date -> invoice before payment -> id)
  transactions.sort((a, b) => {
    if (a.type === 'opening') return -1;
    if (b.type === 'opening') return 1;
    const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
    if (dateCmp !== 0) return dateCmp;
    if (a.type !== b.type) return a.type === 'invoice' ? -1 : 1;
    return (a.raw_id || 0) - (b.raw_id || 0);
  });

  // Calculate running balance and totals with exact 2-decimal rounding
  let running = 0;
  let totalInvoices = 0;
  let totalDiscounts = 0;
  let totalReturns = 0;
  let totalPaid = 0;
  let invoiceCount = 0;

  for (const tx of transactions) {
    if (tx.type === 'opening') {
      running = roundSupplierMoney(running + tx.opening_balance);
    } else {
      if (tx.type === 'invoice' && (tx.invoice_amount > 0 || (tx.invoice_number && tx.invoice_number !== '-'))) {
        invoiceCount++;
      }
      totalInvoices = roundSupplierMoney(totalInvoices + tx.invoice_amount);
      totalDiscounts = roundSupplierMoney(totalDiscounts + tx.discount_amount);
      totalReturns = roundSupplierMoney(totalReturns + tx.return_amount);
      totalPaid = roundSupplierMoney(totalPaid + tx.paid_amount);
      running = roundSupplierMoney(
        running + tx.invoice_amount - tx.discount_amount - tx.return_amount - tx.paid_amount
      );
    }
    tx.running_balance = running;
  }

  const netBalance = roundSupplierMoney(openingBalance + totalInvoices - totalDiscounts - totalReturns - totalPaid);

  // Fetch matching Checks & Promissory Notes (الشيكات والكمبيالات) for this supplier
  const allChecksRows = supplierName ? await all("SELECT * FROM checks WHERE branch_id = ? ORDER BY due_date ASC, id ASC", [branchId]) : [];
  const supplierInstruments = [];
  let instrTotalAmount = 0;
  let instrTotalPaid = 0;
  let instrTotalRemaining = 0;

  for (const raw of allChecksRows) {
    if (!namesMatchArabic(raw.party_name, supplierName)) continue;
    const formatted = formatCheckRow(raw);
    const isPromissory = String(formatted.bank_name || '').includes('كمبيال');
    instrTotalAmount = roundSupplierMoney(instrTotalAmount + formatted.amount);
    instrTotalPaid = roundSupplierMoney(instrTotalPaid + formatted.paid_amount);
    instrTotalRemaining = roundSupplierMoney(instrTotalRemaining + formatted.remaining_amount);
    supplierInstruments.push({
      id: Number(formatted.id),
      check_number: formatted.check_number,
      bank_name: formatted.bank_name,
      party_name: formatted.party_name,
      section: formatted.section,
      due_date: formatted.due_date,
      day_name: formatted.day_name,
      amount: formatted.amount,
      paid_amount: formatted.paid_amount,
      remaining_amount: formatted.remaining_amount,
      status: formatted.status,
      notes: formatted.notes,
      instrument_type: isPromissory ? 'promissory' : 'check'
    });
  }

  const statementPayload = {
    supplier: {
      id: supplierId,
      name: supplierName,
      opening_balance: openingBalance
    },
    kpis: {
      opening_balance: openingBalance,
      total_invoices: totalInvoices,
      invoice_count: invoiceCount,
      total_discounts: totalDiscounts,
      total_returns: totalReturns,
      total_paid: totalPaid,
      net_balance: netBalance,
      instruments_total: instrTotalAmount,
      instruments_paid: instrTotalPaid,
      instruments_remaining: instrTotalRemaining,
      instruments_count: supplierInstruments.length
    },
    transactions,
    instruments: supplierInstruments
  };

  return {
    ...statementPayload,
    statement: statementPayload
  };
}

function normalizeSupplierInvoiceItems(rawItems) {
  if (!Array.isArray(rawItems)) {
    return { items: [], itemsTotal: 0, totalPieces: 0 };
  }
  const items = [];
  let itemsTotal = 0;
  let totalPieces = 0;

  for (let idx = 0; idx < rawItems.length; idx++) {
    const raw = rawItems[idx] || {};
    const item_category = String(raw.item_category || '').trim();
    const fabric_description = String(raw.fabric_description || '').trim();
    const model_description = String(raw.model_description || '').trim();
    const model_number = String(raw.model_number || '').trim();
    const season = String(raw.season || '').trim();
    const qtyRaw = raw.quantity === '' || raw.quantity === null || raw.quantity === undefined ? 0 : Number(raw.quantity);
    const priceRaw = raw.unit_price === '' || raw.unit_price === null || raw.unit_price === undefined ? 0 : Number(raw.unit_price);

    if (Number.isNaN(qtyRaw) || qtyRaw < 0 || Number.isNaN(priceRaw) || priceRaw < 0) {
      throw new Error('يجب أن يكون العدد والسعر الإفرادي في بنود الفاتورة أرقاماً غير سالبة');
    }

    const hasAnyText = Boolean(item_category || fabric_description || model_description || model_number || season);
    if (!hasAnyText && qtyRaw === 0 && priceRaw === 0) {
      continue;
    }

    const quantity = Math.round(qtyRaw * 100) / 100;
    const unit_price = roundSupplierMoney(priceRaw);
    const line_total = roundSupplierMoney(quantity * unit_price);

    itemsTotal = roundSupplierMoney(itemsTotal + line_total);
    totalPieces = Math.round((totalPieces + quantity) * 100) / 100;

    items.push({
      item_category,
      fabric_description,
      model_description,
      model_number,
      season,
      quantity,
      unit_price,
      line_total,
      sort_order: items.length
    });
  }

  return { items, itemsTotal, totalPieces };
}

async function getSupplierInvoiceById(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  const numericId = parseInt(id, 10);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new Error('معرف الفاتورة غير صالح');
  }
  const inv = await get(
    'SELECT * FROM supplier_invoices WHERE id = ? AND branch_id = ?',
    [numericId, branchId]
  );
  if (!inv) {
    throw new Error('الفاتورة غير موجودة');
  }
  const itemRows = await all(
    'SELECT * FROM supplier_invoice_items WHERE invoice_id = ? ORDER BY sort_order ASC, id ASC',
    [numericId]
  );
  const items = itemRows.map(it => ({
    id: Number(it.id),
    invoice_id: numericId,
    item_category: String(it.item_category || '').trim(),
    fabric_description: String(it.fabric_description || '').trim(),
    model_description: String(it.model_description || '').trim(),
    model_number: String(it.model_number || '').trim(),
    season: String(it.season || '').trim(),
    quantity: Number(it.quantity || 0),
    unit_price: roundSupplierMoney(it.unit_price),
    line_total: roundSupplierMoney(it.line_total)
  }));
  const total_pieces = Math.round(items.reduce((s, it) => s + (Number(it.quantity) || 0), 0) * 100) / 100;
  return {
    id: Number(inv.id),
    branch_id: Number(inv.branch_id),
    supplier_id: inv.supplier_id ? Number(inv.supplier_id) : null,
    supplier_name: String(inv.supplier_name || '').trim(),
    invoice_date: String(inv.invoice_date || '').trim(),
    invoice_number: String(inv.invoice_number || '').trim(),
    invoice_amount: roundSupplierMoney(inv.invoice_amount),
    discount_amount: roundSupplierMoney(inv.discount_amount),
    return_amount: roundSupplierMoney(inv.return_amount),
    paid_amount: roundSupplierMoney(inv.paid_amount),
    notes: String(inv.notes || '').trim(),
    items,
    items_count: items.length,
    total_pieces
  };
}

async function createSupplierInvoice(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const parsedId = data?.supplier_id !== undefined && data?.supplier_id !== '' ? parseInt(data.supplier_id, 10) : NaN;
  let supplierId = Number.isInteger(parsedId) && parsedId > 0 ? parsedId : null;
  let supplierName = String(data?.supplier_name || '').trim();

  // Resolve supplier contact so supplier_id & supplier_name are always synced
  let contact = null;
  if (supplierId) {
    contact = await get("SELECT * FROM contacts WHERE id = ? AND branch_id = ? AND type = 'supplier'", [supplierId, branchId]);
  }
  if (!contact && supplierName) {
    contact = await get("SELECT * FROM contacts WHERE branch_id = ? AND TRIM(LOWER(name)) = TRIM(LOWER(?)) AND type = 'supplier'", [branchId, supplierName]);
  }
  if (!contact && supplierName) {
    contact = await createSupplier({ name: supplierName });
  }
  if (!contact) {
    throw new Error('يرجى تحديد المورد قبل إضافة الفاتورة');
  }
  supplierId = Number(contact.id);
  supplierName = String(contact.name || supplierName).trim();

  const invoiceDate = String(data?.invoice_date || '').trim() || new Date().toISOString().split('T')[0];
  const invoiceNumber = String(data?.invoice_number || '').trim();
  const { items, itemsTotal, totalPieces } = normalizeSupplierInvoiceItems(data?.items);
  const rawInvoice = items.length > 0 ? itemsTotal : Number(data?.invoice_amount || 0);
  const rawDiscount = Number(data?.discount_amount || 0);
  const rawReturn = Number(data?.return_amount || 0);
  const rawPaid = Number(data?.paid_amount || 0);

  if ([rawInvoice, rawDiscount, rawReturn, rawPaid].some(v => Number.isNaN(v) || v < 0)) {
    throw new Error('يجب أن تكون القيم المالية أرقاماً غير سالبة');
  }

  const invoiceAmount = roundSupplierMoney(rawInvoice);
  const discountAmount = roundSupplierMoney(rawDiscount);
  const returnAmount = roundSupplierMoney(rawReturn);
  const paidAmount = roundSupplierMoney(rawPaid);
  const notes = String(data?.notes || '').trim();

  if (invoiceAmount === 0 && discountAmount === 0 && returnAmount === 0 && paidAmount === 0) {
    throw new Error('يرجى إدخال بنود الفاتورة (العدد والسعر الإفرادي) أو قيمة مالية واحدة على الأقل (قيمة الفاتورة، الخصم، المرتجعات، أو المبلغ المسدد)');
  }

  const createdId = await withTransaction(async (tx) => {
    const res = await tx.run(
      `INSERT INTO supplier_invoices (branch_id, supplier_id, supplier_name, invoice_date, invoice_number, invoice_amount, discount_amount, return_amount, paid_amount, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [branchId, supplierId, supplierName, invoiceDate, invoiceNumber, invoiceAmount, discountAmount, returnAmount, paidAmount, notes]
    );
    const invId = Number(res.lastInsertRowid);
    for (const it of items) {
      await tx.run(
        `INSERT INTO supplier_invoice_items (invoice_id, item_category, fabric_description, model_description, model_number, season, quantity, unit_price, line_total, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [invId, it.item_category, it.fabric_description, it.model_description, it.model_number, it.season, it.quantity, it.unit_price, it.line_total, it.sort_order]
      );
    }
    return invId;
  });

  return {
    id: createdId,
    branch_id: branchId,
    supplier_id: supplierId,
    supplier_name: supplierName,
    invoice_date: invoiceDate,
    invoice_number: invoiceNumber,
    invoice_amount: invoiceAmount,
    discount_amount: discountAmount,
    return_amount: returnAmount,
    paid_amount: paidAmount,
    notes,
    items,
    items_count: items.length,
    total_pieces: totalPieces
  };
}

async function updateSupplierInvoice(id, data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const numericId = parseInt(id, 10);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new Error('معرف الفاتورة غير صالح');
  }
  const existing = await get(
    'SELECT * FROM supplier_invoices WHERE id = ? AND branch_id = ?',
    [numericId, branchId]
  );
  if (!existing) {
    throw new Error('الفاتورة غير موجودة في هذا الفرع');
  }

  const invoiceDate = String(data?.invoice_date || existing.invoice_date || '').trim() || new Date().toISOString().split('T')[0];
  const invoiceNumber = data?.invoice_number !== undefined ? String(data.invoice_number || '').trim() : String(existing.invoice_number || '').trim();
  const hasItemsField = Array.isArray(data?.items);
  const { items, itemsTotal, totalPieces } = hasItemsField
    ? normalizeSupplierInvoiceItems(data.items)
    : { items: [], itemsTotal: 0, totalPieces: 0 };

  const rawInvoice = (hasItemsField && items.length > 0) ? itemsTotal : Number(data?.invoice_amount ?? existing.invoice_amount ?? 0);
  const rawDiscount = Number(data?.discount_amount ?? existing.discount_amount ?? 0);
  const rawReturn = Number(data?.return_amount ?? existing.return_amount ?? 0);
  const rawPaid = Number(data?.paid_amount ?? existing.paid_amount ?? 0);

  if ([rawInvoice, rawDiscount, rawReturn, rawPaid].some(v => Number.isNaN(v) || v < 0)) {
    throw new Error('يجب أن تكون القيم المالية أرقاماً غير سالبة');
  }

  const invoiceAmount = roundSupplierMoney(rawInvoice);
  const discountAmount = roundSupplierMoney(rawDiscount);
  const returnAmount = roundSupplierMoney(rawReturn);
  const paidAmount = roundSupplierMoney(rawPaid);
  const notes = data?.notes !== undefined ? String(data.notes || '').trim() : String(existing.notes || '').trim();

  if (invoiceAmount === 0 && discountAmount === 0 && returnAmount === 0 && paidAmount === 0) {
    throw new Error('يرجى إدخال بنود الفاتورة (العدد والسعر الإفرادي) أو قيمة مالية واحدة على الأقل');
  }

  await withTransaction(async (tx) => {
    await tx.run(
      `UPDATE supplier_invoices
       SET invoice_date = ?, invoice_number = ?, invoice_amount = ?, discount_amount = ?, return_amount = ?, paid_amount = ?, notes = ?
       WHERE id = ? AND branch_id = ?`,
      [invoiceDate, invoiceNumber, invoiceAmount, discountAmount, returnAmount, paidAmount, notes, numericId, branchId]
    );
    if (hasItemsField) {
      await tx.run('DELETE FROM supplier_invoice_items WHERE invoice_id = ?', [numericId]);
      for (const it of items) {
        await tx.run(
          `INSERT INTO supplier_invoice_items (invoice_id, item_category, fabric_description, model_description, model_number, season, quantity, unit_price, line_total, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [numericId, it.item_category, it.fabric_description, it.model_description, it.model_number, it.season, it.quantity, it.unit_price, it.line_total, it.sort_order]
        );
      }
    }
  });

  return {
    id: numericId,
    branch_id: branchId,
    supplier_id: existing.supplier_id ? Number(existing.supplier_id) : null,
    supplier_name: String(existing.supplier_name || '').trim(),
    invoice_date: invoiceDate,
    invoice_number: invoiceNumber,
    invoice_amount: invoiceAmount,
    discount_amount: discountAmount,
    return_amount: returnAmount,
    paid_amount: paidAmount,
    notes,
    items,
    items_count: items.length,
    total_pieces: totalPieces
  };
}

function normalizeGoodsCostText(val) {
  return String(val || '').replace(/\s+/g, ' ').trim();
}

function compareArabicAlpha(a, b) {
  const sa = normalizeGoodsCostText(a);
  const sb = normalizeGoodsCostText(b);
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  return sa.localeCompare(sb, 'ar', { sensitivity: 'base', numeric: true });
}

async function getSupplierGoodsCostReport() {
  await initSchema();
  const branchId = await resolveBranchId();

  const itemRows = await all(
    `SELECT
       sii.id,
       sii.invoice_id,
       si.supplier_id,
       si.supplier_name,
       si.invoice_date,
       si.invoice_number,
       sii.item_category,
       sii.fabric_description,
       sii.model_description,
       sii.model_number,
       sii.season,
       sii.quantity,
       sii.unit_price,
       sii.line_total
     FROM supplier_invoice_items sii
     INNER JOIN supplier_invoices si ON si.id = sii.invoice_id
     WHERE si.branch_id = ?
     ORDER BY si.invoice_date DESC, si.id DESC, sii.sort_order ASC, sii.id ASC`,
    [branchId]
  );

  const rawItems = [];
  const groupsMap = new Map();
  const allInvoiceIds = new Set();
  const allSuppliers = new Set();
  let totalQuantityAll = 0;
  let totalCostAll = 0;

  for (const r of itemRows) {
    const itemCategory = normalizeGoodsCostText(r.item_category);
    const fabricDesc = normalizeGoodsCostText(r.fabric_description);
    const modelDesc = normalizeGoodsCostText(r.model_description);
    const modelNum = normalizeGoodsCostText(r.model_number);
    const season = normalizeGoodsCostText(r.season);
    const supplierName = normalizeGoodsCostText(r.supplier_name);
    const invoiceDate = String(r.invoice_date || '').trim();
    const invoiceNumber = String(r.invoice_number || '').trim();
    const invoiceId = Number(r.invoice_id);
    const qty = Math.round((Number(r.quantity) || 0) * 100) / 100;
    const unitPrice = roundSupplierMoney(r.unit_price);
    const rawLineTotal = roundSupplierMoney(r.line_total);
    const lineTotal = rawLineTotal > 0 ? rawLineTotal : roundSupplierMoney(qty * unitPrice);

    const normalizedItem = {
      id: Number(r.id),
      invoice_id: invoiceId,
      supplier_id: r.supplier_id ? Number(r.supplier_id) : null,
      supplier_name: supplierName,
      invoice_date: invoiceDate,
      invoice_number: invoiceNumber,
      item_category: itemCategory,
      fabric_description: fabricDesc,
      model_description: modelDesc,
      model_number: modelNum,
      season,
      quantity: qty,
      unit_price: unitPrice,
      line_total: lineTotal
    };
    rawItems.push(normalizedItem);

    if (invoiceId > 0) allInvoiceIds.add(invoiceId);
    if (supplierName) allSuppliers.add(supplierName);
    totalQuantityAll += qty;
    totalCostAll += lineTotal;

    // Group strictly by (item_category + fabric_description + model_description), excluding model_number & season
    const key = `${itemCategory.toLowerCase()}|||${fabricDesc.toLowerCase()}|||${modelDesc.toLowerCase()}`;
    let group = groupsMap.get(key);
    if (!group) {
      group = {
        key,
        item_category: itemCategory,
        fabric_description: fabricDesc,
        model_description: modelDesc,
        total_quantity: 0,
        total_cost: 0,
        avg_unit_cost: 0,
        min_unit_price: null,
        max_unit_price: null,
        invoice_ids: new Set(),
        supplier_names: new Set(),
        last_purchase_date: '',
        lines_count: 0,
        entries: []
      };
      groupsMap.set(key, group);
    }

    group.total_quantity += qty;
    group.total_cost += lineTotal;
    group.lines_count += 1;
    if (invoiceId > 0) group.invoice_ids.add(invoiceId);
    if (supplierName) group.supplier_names.add(supplierName);
    if (invoiceDate && (!group.last_purchase_date || invoiceDate > group.last_purchase_date)) {
      group.last_purchase_date = invoiceDate;
    }
    if (unitPrice > 0) {
      if (group.min_unit_price === null || unitPrice < group.min_unit_price) group.min_unit_price = unitPrice;
      if (group.max_unit_price === null || unitPrice > group.max_unit_price) group.max_unit_price = unitPrice;
    }
    group.entries.push(normalizedItem);
  }

  const rows = Array.from(groupsMap.values()).map((g) => {
    const totalQty = Math.round(g.total_quantity * 100) / 100;
    const totalCost = roundSupplierMoney(g.total_cost);
    const avgUnitCost = totalQty > 0 ? Math.round((totalCost / totalQty) * 1000) / 1000 : 0;
    const suppliers = Array.from(g.supplier_names).sort(compareArabicAlpha);
    return {
      key: g.key,
      item_category: g.item_category,
      fabric_description: g.fabric_description,
      model_description: g.model_description,
      total_quantity: totalQty,
      total_cost: totalCost,
      avg_unit_cost: avgUnitCost,
      min_unit_price: g.min_unit_price ?? 0,
      max_unit_price: g.max_unit_price ?? 0,
      invoices_count: g.invoice_ids.size,
      lines_count: g.lines_count,
      suppliers,
      last_purchase_date: g.last_purchase_date,
      entries: g.entries
    };
  });

  // Sort alphabetically in Arabic: الصنف -> وصف الخامة -> وصف الموديل
  rows.sort((a, b) => {
    const c1 = compareArabicAlpha(a.item_category, b.item_category);
    if (c1 !== 0) return c1;
    const c2 = compareArabicAlpha(a.fabric_description, b.fabric_description);
    if (c2 !== 0) return c2;
    return compareArabicAlpha(a.model_description, b.model_description);
  });

  const roundedQtyAll = Math.round(totalQuantityAll * 100) / 100;
  const roundedCostAll = roundSupplierMoney(totalCostAll);
  const overallAvg = roundedQtyAll > 0 ? Math.round((roundedCostAll / roundedQtyAll) * 1000) / 1000 : 0;

  return {
    rows,
    raw_items: rawItems,
    suppliers: Array.from(allSuppliers).sort(compareArabicAlpha),
    summary: {
      total_groups: rows.length,
      total_invoices: allInvoiceIds.size,
      total_lines: rawItems.length,
      total_quantity: roundedQtyAll,
      total_cost: roundedCostAll,
      overall_avg_unit_cost: overallAvg
    }
  };
}

function sanitizeCatalogList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const clean = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  out.sort((a, b) => a.localeCompare(b, 'ar', { sensitivity: 'base', numeric: true }));
  return out;
}

async function getSupplierInvoiceCatalog() {
  await ensureSettingsTable();
  const row = await get('SELECT setting_value FROM app_settings WHERE setting_key = ?', ['supplier_invoice_catalog']);
  if (!row || !row.setting_value) {
    return { categories: [], fabrics: [], seasons: [] };
  }
  try {
    const parsed = JSON.parse(row.setting_value);
    return {
      categories: sanitizeCatalogList(parsed?.categories),
      fabrics: sanitizeCatalogList(parsed?.fabrics),
      seasons: sanitizeCatalogList(parsed?.seasons)
    };
  } catch {
    return { categories: [], fabrics: [], seasons: [] };
  }
}

async function saveSupplierInvoiceCatalog(data = {}) {
  await ensureSettingsTable();
  const payload = {
    categories: sanitizeCatalogList(data?.categories),
    fabrics: sanitizeCatalogList(data?.fabrics),
    seasons: sanitizeCatalogList(data?.seasons)
  };
  const jsonStr = JSON.stringify(payload);
  await pool.query(`
    INSERT INTO app_settings (setting_key, setting_value, updated_at)
    VALUES ('supplier_invoice_catalog', $1, CURRENT_TIMESTAMP)
    ON CONFLICT (setting_key) DO UPDATE SET
      setting_value = EXCLUDED.setting_value,
      updated_at = CURRENT_TIMESTAMP
  `, [jsonStr]);
  return { success: true, ...payload };
}

async function deleteSupplierInvoice(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  const numericId = parseInt(id, 10);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new Error('معرف الفاتورة غير صالح');
  }
  await run("DELETE FROM supplier_invoices WHERE id = ? AND branch_id = ?", [numericId, branchId]);
  return { success: true };
}

function normalizeArabicMatchKey(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function namesMatchArabic(nameA, nameB) {
  const a = normalizeArabicMatchKey(nameA);
  const b = normalizeArabicMatchKey(nameB);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const tokensA = a.split(' ').filter(Boolean);
  const tokensB = b.split(' ').filter(Boolean);
  if (tokensA.length >= 2 && tokensB.length >= 2) {
    const aInB = tokensA.every(t => tokensB.includes(t));
    const bInA = tokensB.every(t => tokensA.includes(t));
    if (aInB || bInA) return true;
  }
  return false;
}

async function getSupplierPaymentTargets(supplierName) {
  await initSchema();
  const branchId = await resolveBranchId();
  const cleanName = String(supplierName || '').trim();
  if (!cleanName) {
    throw new Error('يرجى تحديد اسم المورد');
  }
  const targetNorm = normalizeArabicMatchKey(cleanName);

  // 1. Invoices account summary (read-only lookup without creating unwanted contacts)
  const contacts = await all("SELECT * FROM contacts WHERE branch_id = ? AND type = 'supplier'", [branchId]);
  const contact = contacts.find(c => normalizeArabicMatchKey(c.name) === targetNorm) || null;
  const supplierId = contact?.id ? Number(contact.id) : null;
  const canonicalName = String(contact?.name || cleanName).trim();
  const openingBalance = roundSupplierMoney(contact?.opening_balance || 0);

  const [allInvoices, allDailyPayments, allChecks] = await Promise.all([
    all("SELECT * FROM supplier_invoices WHERE branch_id = ? ORDER BY invoice_date ASC, id ASC", [branchId]),
    all(`
      SELECT i.col1 as supplier_name, i.col2 as target_type, i.amount1 as amount
      FROM daily_sheet_items i
      JOIN daily_sheets s ON s.id = i.sheet_id
      WHERE s.branch_id = ?
        AND i.category IN ('supplier_payment', 'supplier_payments')
        AND COALESCE(i.col2, '') IN ('', 'invoices')
        AND COALESCE(i.amount1, 0) > 0
    `, [branchId]),
    all("SELECT * FROM checks WHERE branch_id = ? ORDER BY due_date ASC, id ASC", [branchId])
  ]);

  let totalInvoices = 0;
  let totalDiscounts = 0;
  let totalReturns = 0;
  let totalPaidInvoices = 0;
  let invoiceCount = 0;

  for (const inv of allInvoices) {
    const matchById = supplierId && Number(inv.supplier_id) === supplierId;
    const matchByName = normalizeArabicMatchKey(inv.supplier_name) === targetNorm;
    if (!matchById && !matchByName) continue;
    const invAmt = roundSupplierMoney(inv.invoice_amount);
    const invNum = String(inv.invoice_number || '').trim();
    if (invAmt > 0 || invNum !== '') invoiceCount++;
    totalInvoices = roundSupplierMoney(totalInvoices + invAmt);
    totalDiscounts = roundSupplierMoney(totalDiscounts + roundSupplierMoney(inv.discount_amount));
    totalReturns = roundSupplierMoney(totalReturns + roundSupplierMoney(inv.return_amount));
    totalPaidInvoices = roundSupplierMoney(totalPaidInvoices + roundSupplierMoney(inv.paid_amount));
  }

  let totalPaidDaily = 0;
  for (const p of allDailyPayments) {
    if (normalizeArabicMatchKey(p.supplier_name) === targetNorm) {
      totalPaidDaily = roundSupplierMoney(totalPaidDaily + roundSupplierMoney(p.amount));
    }
  }

  const totalPaid = roundSupplierMoney(totalPaidInvoices + totalPaidDaily);
  const netBalance = roundSupplierMoney(openingBalance + totalInvoices - totalDiscounts - totalReturns - totalPaid);

  // 2. Split matching checks vs promissory notes (كمبيالات), plus optional other supplier checks/promissory notes
  const checksList = [];
  const promissoryNotes = [];
  const otherSupplierInstruments = [];

  for (const raw of allChecks) {
    const formatted = formatCheckRow(raw);
    const isPromissory = String(formatted.bank_name || '').includes('كمبيال');
    const item = {
      id: Number(formatted.id),
      check_number: formatted.check_number,
      bank_name: formatted.bank_name,
      party_name: formatted.party_name,
      section: formatted.section,
      due_date: formatted.due_date,
      day_name: formatted.day_name,
      amount: formatted.amount,
      paid_amount: formatted.paid_amount,
      remaining_amount: formatted.remaining_amount,
      status: formatted.status,
      notes: formatted.notes,
      instrument_type: isPromissory ? 'promissory' : 'check'
    };

    const isExactMatch = namesMatchArabic(formatted.party_name, cleanName) || namesMatchArabic(formatted.party_name, canonicalName);

    if (isExactMatch) {
      if (isPromissory) promissoryNotes.push(item);
      else checksList.push(item);
    } else if (formatted.section === 'suppliers' && formatted.status !== 'collected') {
      otherSupplierInstruments.push(item);
    }
  }

  const sortInstruments = (a, b) => {
    const aDone = a.status === 'collected' ? 1 : 0;
    const bDone = b.status === 'collected' ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    return String(a.due_date || '').localeCompare(String(b.due_date || ''));
  };
  checksList.sort(sortInstruments);
  promissoryNotes.sort(sortInstruments);
  otherSupplierInstruments.sort(sortInstruments);

  return {
    supplier_name: canonicalName,
    invoices_account: {
      id: supplierId,
      name: canonicalName,
      opening_balance: openingBalance,
      total_invoices: totalInvoices,
      total_discounts: totalDiscounts,
      total_returns: totalReturns,
      total_paid: totalPaid,
      net_balance: netBalance,
      invoice_count: invoiceCount
    },
    checks: checksList,
    promissory_notes: promissoryNotes,
    other_instruments: otherSupplierInstruments
  };
}

async function deleteSupplier(id, supplierName = '') {
  await initSchema();
  const branchId = await resolveBranchId();
  const parsedId = parseInt(id, 10);
  const validId = Number.isInteger(parsedId) && parsedId > 0 ? parsedId : null;
  const cleanName = String(supplierName || '').trim();

  if (validId) {
    const contact = await get("SELECT * FROM contacts WHERE id = ? AND branch_id = ? AND type = 'supplier'", [validId, branchId]);
    if (contact) {
      const trimmed = String(contact.name || '').trim();
      if (trimmed) {
        await run(
          "DELETE FROM supplier_invoices WHERE branch_id = ? AND (supplier_id = ? OR TRIM(LOWER(supplier_name)) = TRIM(LOWER(?)))",
          [branchId, validId, trimmed]
        );
        await run(
          "DELETE FROM daily_sheet_items WHERE sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?) AND category IN ('supplier_payment', 'supplier_payments') AND TRIM(LOWER(col1)) = TRIM(LOWER(?))",
          [branchId, trimmed]
        );
      } else {
        await run("DELETE FROM supplier_invoices WHERE branch_id = ? AND supplier_id = ?", [branchId, validId]);
      }
      await run("DELETE FROM contacts WHERE id = ? AND branch_id = ? AND type = 'supplier'", [validId, branchId]);
      return { success: true };
    }
  }

  if (cleanName) {
    await run("DELETE FROM supplier_invoices WHERE branch_id = ? AND TRIM(LOWER(supplier_name)) = TRIM(LOWER(?))", [branchId, cleanName]);
    await run(
      "DELETE FROM daily_sheet_items WHERE sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?) AND category IN ('supplier_payment', 'supplier_payments') AND TRIM(LOWER(col1)) = TRIM(LOWER(?))",
      [branchId, cleanName]
    );
    await run("DELETE FROM contacts WHERE branch_id = ? AND type = 'supplier' AND TRIM(LOWER(name)) = TRIM(LOWER(?))", [branchId, cleanName]);
    return { success: true };
  }

  return { success: false };
}

async function getEmployeesList() {
  await initSchema();
  const branchId = await resolveBranchId();
  const emps = await all('SELECT * FROM employees WHERE branch_id = ? ORDER BY id ASC', [branchId]);
  const fileCountsRows = await all(`
    SELECT ef.employee_id, COUNT(*) as cnt
    FROM employee_files ef
    JOIN employees e ON e.id = ef.employee_id
    WHERE e.branch_id = ?
    GROUP BY ef.employee_id
  `, [branchId]);
  const fileCountsMap = new Map();
  (fileCountsRows || []).forEach(r => {
    fileCountsMap.set(Number(r.employee_id), Number(r.cnt || 0));
  });
  const result = [];

  for (const e of emps) {
    const adv = await get(`
      SELECT SUM(i.amount1) as total_adv
      FROM daily_sheet_items i
      JOIN daily_sheets s ON s.id = i.sheet_id
      WHERE s.branch_id = ? AND i.category IN ('employee_advance', 'employee_advances') AND (i.col1 = ? OR i.col1 LIKE ?)
    `, [branchId, e.name, `%${e.name}%`]);

    const sales = await get(`
      SELECT SUM(i.amount1) as total_sales
      FROM daily_sheet_items i
      JOIN daily_sheets s ON s.id = i.sheet_id
      WHERE s.branch_id = ? AND i.category IN ('employee_sale', 'employee_sales') AND (i.col1 = ? OR (i.col2 != '' AND i.col2 = ?))
    `, [branchId, e.name, e.employee_id || '']);

    const totalAdv = Number(adv?.total_adv || 0);
    const totalSales = Number(sales?.total_sales || 0);
    result.push({
      ...e,
      files_count: fileCountsMap.get(Number(e.id)) || 0,
      total_sales: Math.round(totalSales * 100) / 100,
      total_advances: Math.round(totalAdv * 100) / 100,
      net_remaining_salary: Math.round((Number(e.salary || 0) - totalAdv) * 100) / 100
    });
  }
  result.sort((a, b) => {
    const aId = String(a?.employee_id || '').trim();
    const bId = String(b?.employee_id || '').trim();
    if (!aId && !bId) return 0;
    if (!aId) return 1;
    if (!bId) return -1;
    return aId.localeCompare(bId, undefined, { numeric: true, sensitivity: 'base' });
  });
  return result;
}

async function getAllEmployeeTransactions() {
  await initSchema();
  const branchId = await resolveBranchId();
  const emps = await all('SELECT id, employee_id, name FROM employees WHERE branch_id = ? ORDER BY id ASC', [branchId]);
  const empList = Array.isArray(emps) ? emps : [];

  const matchEmployee = (rawName, rawCode, isAdvance) => {
    const n = String(rawName || '').trim();
    const c = String(rawCode || '').trim();
    if (n) {
      const exact = empList.find(e => String(e.name || '').trim() === n);
      if (exact) return exact;
    }
    if (c) {
      const byCode = empList.find(e => String(e.employee_id || '').trim() === c);
      if (byCode) return byCode;
    }
    if (isAdvance && n) {
      const partial = empList.find(e => e.name && n.includes(String(e.name).trim()));
      if (partial) return partial;
    }
    return null;
  };

  const rows = await all(`
    SELECT i.id, s.sheet_date as date, i.category, i.col1, i.col2, i.col3, i.col4, i.amount1 as amount
    FROM daily_sheet_items i
    JOIN daily_sheets s ON s.id = i.sheet_id
    WHERE s.branch_id = ?
      AND i.category IN ('employee_advance', 'employee_advances', 'employee_sale', 'employee_sales')
      AND COALESCE(i.amount1, 0) > 0
    ORDER BY s.sheet_date DESC, i.id DESC
  `, [branchId]);

  return (rows || []).map(r => {
    const isAdvance = r.category === 'employee_advance' || r.category === 'employee_advances';
    const rawName = String(r.col1 || '').trim();
    const rawCode = isAdvance ? '' : String(r.col2 || '').trim();
    const matched = matchEmployee(rawName, rawCode, isAdvance);
    const notesParts = isAdvance
      ? [r.col2, r.col3, r.col4].map(v => String(v || '').trim()).filter(Boolean)
      : [r.col3].map(v => String(v || '').trim()).filter(Boolean);

    return {
      id: r.id,
      date: r.date || '',
      type: isAdvance ? 'advance' : 'sale',
      type_label: isAdvance ? 'سلفة / مسحوبات' : 'مبيعات يومية',
      employee_db_id: matched ? Number(matched.id) : null,
      employee_code: matched ? (matched.employee_id || '') : rawCode,
      employee_name: matched ? matched.name : (rawName || 'غير محدد'),
      raw_name: rawName,
      amount: Math.round(Number(r.amount || 0) * 100) / 100,
      notes: notesParts.length > 0 ? notesParts.join(' — ') : (isAdvance ? 'سلفة موظف' : 'مبيعات موظف')
    };
  });
}

async function getEmployeeFiles(empId) {
  await initSchema();
  const rows = await all(
    `SELECT id, employee_id, file_name, mime_type, file_size, created_at
     FROM employee_files
     WHERE employee_id = ?
     ORDER BY id DESC`,
    [Number(empId)]
  );
  return rows || [];
}

async function getEmployeeFileById(fileId) {
  await initSchema();
  return await get('SELECT * FROM employee_files WHERE id = ?', [Number(fileId)]);
}

async function addEmployeeFiles(empId, files) {
  await initSchema();
  const emp = await get('SELECT id FROM employees WHERE id = ?', [Number(empId)]);
  if (!emp) throw new Error('الموظف غير موجود');
  const list = Array.isArray(files) ? files : [];
  const inserted = [];
  for (const f of list) {
    const fileName = String(f?.file_name || '').trim();
    const fileData = String(f?.file_data || '');
    if (!fileName || !fileData) continue;
    const mimeType = String(f?.mime_type || 'application/octet-stream');
    const fileSize = Number(f?.file_size || 0);
    const res = await run(
      `INSERT INTO employee_files (employee_id, file_name, mime_type, file_size, file_data)
       VALUES (?, ?, ?, ?, ?)`,
      [Number(empId), fileName, mimeType, fileSize, fileData]
    );
    inserted.push({
      id: res.lastInsertRowid,
      employee_id: Number(empId),
      file_name: fileName,
      mime_type: mimeType,
      file_size: fileSize
    });
  }
  return inserted;
}

function addMonthsToIsoDate(isoDate, months) {
  const s = String(isoDate || '').trim();
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const y = parseInt(match[1], 10);
  const m = parseInt(match[2], 10) - 1;
  const d = parseInt(match[3], 10);
  const targetMonthIndex = m + months;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDayOfTargetMonth);
  const pad = n => String(n).padStart(2, '0');
  return `${targetYear}-${pad(targetMonth + 1)}-${pad(clampedDay)}`;
}

function getAnnualLeaveEntitlementDays(officialHireDate, refIsoDate) {
  const off = String(officialHireDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(off)) return 14;
  const fiveYearsDate = addMonthsToIsoDate(off, 60);
  const ref = String(refIsoDate || new Date().toISOString().split('T')[0]).trim();
  if (!fiveYearsDate) return 14;
  // إذا كانت فترة عمل الموظف من تاريخ التعيين الرسمي 5 سنوات فأكثر => 21 يوماً، وأقل من ذلك (5 سنوات فأقل) => 14 يوماً
  return ref >= fiveYearsDate ? 21 : 14;
}

async function getEmployeeLeaves(empId) {
  await initSchema();
  const idNum = Number(empId);
  const emp = await get('SELECT * FROM employees WHERE id = ?', [idNum]);
  if (!emp) throw new Error('الموظف غير موجود');

  let leaves = await all(
    `SELECT id, employee_id, leave_year, leave_days, from_date, to_date, cashed_days, cash_value, notes, created_at
     FROM employee_leaves
     WHERE employee_id = ?
     ORDER BY COALESCE(NULLIF(from_date, ''), CAST(leave_year AS TEXT)) ASC, id ASC`,
    [idNum]
  );
  leaves = Array.isArray(leaves) ? leaves : [];

  const now = new Date();
  const currentYear = now.getFullYear();
  let hireDate = String(emp.hire_date || emp.current_year_start_date || '').trim();
  let officialHireDate = String(emp.official_hire_date || '').trim();
  if (hireDate && !officialHireDate) {
    officialHireDate = addMonthsToIsoDate(hireDate, 3);
  }

  return {
    meta: {
      employee_id: idNum,
      hire_date: hireDate,
      official_hire_date: officialHireDate,
      current_year: currentYear
    },
    leaves
  };
}

async function createEmployeeLeave(empId, data = {}) {
  await initSchema();
  const idNum = Number(empId);
  const emp = await get('SELECT id FROM employees WHERE id = ?', [idNum]);
  if (!emp) throw new Error('الموظف غير موجود');

  const fromDate = String(data.from_date || '').trim();
  const toDate = String(data.to_date || '').trim();
  const leaveDays = Math.max(0, Number(data.leave_days || 0));
  const cashedDays = Math.max(0, Number(data.cashed_days || 0));
  const cashValue = Math.max(0, Math.round(Number(data.cash_value || 0) * 100) / 100);
  const leaveYear = /^\d{4}/.test(fromDate)
    ? parseInt(fromDate.slice(0, 4), 10)
    : (parseInt(data.leave_year, 10) || new Date().getFullYear());
  const notes = String(data.notes || '').trim();

  const res = await run(
    `INSERT INTO employee_leaves (employee_id, leave_year, leave_days, from_date, to_date, cashed_days, cash_value, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [idNum, leaveYear, leaveDays, fromDate, toDate, cashedDays, cashValue, notes]
  );

  return {
    id: res.lastInsertRowid,
    employee_id: idNum,
    leave_year: leaveYear,
    leave_days: leaveDays,
    from_date: fromDate,
    to_date: toDate,
    cashed_days: cashedDays,
    cash_value: cashValue,
    notes
  };
}

async function updateEmployeeLeave(leaveId, data = {}) {
  await initSchema();
  const idNum = Number(leaveId);
  const existing = await get('SELECT * FROM employee_leaves WHERE id = ?', [idNum]);
  if (!existing) throw new Error('سجل الإجازة غير موجود');

  const fromDate = data.from_date !== undefined ? String(data.from_date).trim() : (existing.from_date || '');
  const toDate = data.to_date !== undefined ? String(data.to_date).trim() : (existing.to_date || '');
  const leaveDays = data.leave_days !== undefined && data.leave_days !== '' ? Math.max(0, Number(data.leave_days)) : Number(existing.leave_days || 0);
  const cashedDays = data.cashed_days !== undefined && data.cashed_days !== '' ? Math.max(0, Number(data.cashed_days)) : Number(existing.cashed_days || 0);
  const cashValue = data.cash_value !== undefined && data.cash_value !== '' ? Math.max(0, Math.round(Number(data.cash_value) * 100) / 100) : Number(existing.cash_value || 0);
  const leaveYear = /^\d{4}/.test(fromDate)
    ? parseInt(fromDate.slice(0, 4), 10)
    : (data.leave_year ? parseInt(data.leave_year, 10) : (parseInt(existing.leave_year, 10) || new Date().getFullYear()));
  const notes = data.notes !== undefined ? String(data.notes).trim() : (existing.notes || '');

  await run(
    `UPDATE employee_leaves SET
      leave_year = ?,
      leave_days = ?,
      from_date = ?,
      to_date = ?,
      cashed_days = ?,
      cash_value = ?,
      notes = ?
     WHERE id = ?`,
    [leaveYear, leaveDays, fromDate, toDate, cashedDays, cashValue, notes, idNum]
  );

  return {
    id: idNum,
    employee_id: existing.employee_id,
    leave_year: leaveYear,
    leave_days: leaveDays,
    from_date: fromDate,
    to_date: toDate,
    cashed_days: cashedDays,
    cash_value: cashValue,
    notes
  };
}

async function deleteEmployeeLeave(leaveId) {
  await initSchema();
  await run('DELETE FROM employee_leaves WHERE id = ?', [Number(leaveId)]);
  return { success: true };
}

async function getEmployeeAttendance(empId) {
  await initSchema();
  const idNum = Number(empId);
  const rows = await all(
    `SELECT id, employee_id, work_date, COALESCE(scheduled_arrival_time, '') as scheduled_arrival_time,
            check_in, break_out, break_in,
            COALESCE(lunch_out, '') as lunch_out,
            COALESCE(lunch_in, '') as lunch_in,
            check_out,
            official_holiday, leave_status, holiday_hours, work_hours,
            first_leave_hours, second_leave_hours,
            COALESCE(lunch_break_hours, 0) as lunch_break_hours,
            final_work_hours, notes, created_at
     FROM employee_attendance
     WHERE employee_id = ?
     ORDER BY COALESCE(NULLIF(work_date, ''), '9999-99-99') ASC, id ASC`,
    [idNum]
  );
  return rows || [];
}

async function createEmployeeAttendance(empId, data = {}) {
  await initSchema();
  const idNum = Number(empId);
  const emp = await get(
    `SELECT id, COALESCE(NULLIF(scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
            COALESCE(scheduled_arrival_time_2, '') AS scheduled_arrival_time_2
     FROM employees WHERE id = ?`,
    [idNum]
  );
  if (!emp) throw new Error('الموظف غير موجود');

  const workDate = String(data.work_date || '').trim();
  if (workDate) {
    // Upsert/merge if a row for this (employee_id, work_date) already exists (prevents duplicates & QR data loss)
    const existingRows = await all(
      `SELECT id FROM employee_attendance
       WHERE employee_id = ? AND work_date = ?
       ORDER BY
         (CASE WHEN COALESCE(TRIM(check_in), '') <> '' THEN 4 ELSE 0 END
          + CASE WHEN COALESCE(TRIM(check_out), '') <> '' THEN 4 ELSE 0 END
          + CASE WHEN COALESCE(TRIM(lunch_out), '') <> '' THEN 2 ELSE 0 END
          + CASE WHEN COALESCE(TRIM(lunch_in), '') <> '' THEN 2 ELSE 0 END
          + CASE WHEN COALESCE(TRIM(official_holiday), '') <> '' THEN 2 ELSE 0 END
          + CASE WHEN COALESCE(TRIM(leave_status), '') <> '' THEN 2 ELSE 0 END
          + CASE WHEN COALESCE(TRIM(scheduled_arrival_time), '') <> '' THEN 1 ELSE 0 END) DESC,
         id ASC`,
      [idNum, workDate]
    );
    if (existingRows && existingRows.length > 0) {
      const primaryId = Number(existingRows[0].id);
      const updated = await updateEmployeeAttendance(primaryId, data);
      if (existingRows.length > 1) {
        for (const extra of existingRows.slice(1)) {
          await run('DELETE FROM employee_attendance WHERE id = ?', [Number(extra.id)]);
        }
      }
      return updated;
    }
  }

  let scheduledArrivalTime = String(data.scheduled_arrival_time || '').trim();
  const checkIn = String(data.check_in || '').trim();
  if (checkIn && (!scheduledArrivalTime || (emp.scheduled_arrival_time_2 && isSuggestedOrDefaultArrival(scheduledArrivalTime, emp.scheduled_arrival_time, emp.scheduled_arrival_time_2)))) {
    if (!scheduledArrivalTime || data.scheduled_arrival_time === undefined) {
      const closest = resolveClosestScheduledArrival(checkIn, emp.scheduled_arrival_time, emp.scheduled_arrival_time_2);
      if (emp.scheduled_arrival_time_2 || scheduledArrivalTime) {
        scheduledArrivalTime = closest;
      }
    }
  }
  const breakOut = String(data.break_out || '').trim();
  const breakIn = String(data.break_in || '').trim();
  const lunchOut = String(data.lunch_out || '').trim();
  const lunchIn = String(data.lunch_in || '').trim();
  const checkOut = String(data.check_out || '').trim();
  const officialHoliday = String(data.official_holiday || '').trim();
  const leaveStatus = String(data.leave_status || '').trim();
  const holidayHours = Math.max(0, Math.round((Number(data.holiday_hours) || 0) * 10000) / 10000);
  const workHours = Math.max(0, Math.round((Number(data.work_hours) || 0) * 10000) / 10000);
  const firstLeaveHours = Math.max(0, Math.round((Number(data.first_leave_hours) || 0) * 10000) / 10000);
  const secondLeaveHours = Math.max(0, Math.round((Number(data.second_leave_hours) || 0) * 10000) / 10000);
  const lunchBreakHours = Math.max(0, Math.round((Number(data.lunch_break_hours) || 0) * 10000) / 10000);
  const finalWorkHours = Math.max(0, Math.round((Number(data.final_work_hours) || 0) * 10000) / 10000);
  const notes = String(data.notes || '').trim();

  const res = await run(
    `INSERT INTO employee_attendance (
      employee_id, work_date, scheduled_arrival_time, check_in, break_out, break_in,
      lunch_out, lunch_in, check_out,
      official_holiday, leave_status, holiday_hours, work_hours,
      first_leave_hours, second_leave_hours, lunch_break_hours, final_work_hours, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      idNum, workDate, scheduledArrivalTime, checkIn, breakOut, breakIn,
      lunchOut, lunchIn, checkOut,
      officialHoliday, leaveStatus, holidayHours, workHours,
      firstLeaveHours, secondLeaveHours, lunchBreakHours, finalWorkHours, notes
    ]
  );

  return {
    id: res.lastInsertRowid,
    employee_id: idNum,
    work_date: workDate,
    scheduled_arrival_time: scheduledArrivalTime,
    check_in: checkIn,
    break_out: breakOut,
    break_in: breakIn,
    lunch_out: lunchOut,
    lunch_in: lunchIn,
    check_out: checkOut,
    official_holiday: officialHoliday,
    leave_status: leaveStatus,
    holiday_hours: holidayHours,
    work_hours: workHours,
    first_leave_hours: firstLeaveHours,
    second_leave_hours: secondLeaveHours,
    lunch_break_hours: lunchBreakHours,
    final_work_hours: finalWorkHours,
    notes
  };
}

async function createEmployeeAttendanceBulk(empId, rows = []) {
  await initSchema();
  const idNum = Number(empId);
  const emp = await get('SELECT id FROM employees WHERE id = ?', [idNum]);
  if (!emp) throw new Error('الموظف غير موجود');

  const existing = await all('SELECT work_date FROM employee_attendance WHERE employee_id = ?', [idNum]);
  const existingDates = new Set((existing || []).map(r => String(r.work_date || '').trim()).filter(Boolean));
  const inserted = [];

  for (const row of (Array.isArray(rows) ? rows : [])) {
    const wd = String(row?.work_date || '').trim();
    if (wd && existingDates.has(wd)) continue;
    const created = await createEmployeeAttendance(idNum, row);
    if (wd) existingDates.add(wd);
    inserted.push(created);
  }
  return inserted;
}

async function updateEmployeeAttendance(attId, data = {}) {
  await initSchema();
  const idNum = Number(attId);
  const existing = await get('SELECT * FROM employee_attendance WHERE id = ?', [idNum]);
  if (!existing) throw new Error('سجل الدوام غير موجود');

  const workDate = data.work_date !== undefined ? String(data.work_date).trim() : (existing.work_date || '');
  let scheduledArrivalTime = data.scheduled_arrival_time !== undefined ? String(data.scheduled_arrival_time).trim() : (existing.scheduled_arrival_time || '');
  const checkIn = data.check_in !== undefined ? String(data.check_in).trim() : (existing.check_in || '');
  if (data.check_in !== undefined && checkIn && data.scheduled_arrival_time === undefined) {
    const empSched = await get(
      `SELECT COALESCE(NULLIF(scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
              COALESCE(scheduled_arrival_time_2, '') AS scheduled_arrival_time_2
       FROM employees WHERE id = ?`,
      [existing.employee_id]
    );
    if (
      empSched?.scheduled_arrival_time_2 &&
      isSuggestedOrDefaultArrival(scheduledArrivalTime, empSched.scheduled_arrival_time, empSched.scheduled_arrival_time_2)
    ) {
      scheduledArrivalTime = resolveClosestScheduledArrival(
        checkIn,
        empSched.scheduled_arrival_time,
        empSched.scheduled_arrival_time_2
      );
    }
  }
  const breakOut = data.break_out !== undefined ? String(data.break_out).trim() : (existing.break_out || '');
  const breakIn = data.break_in !== undefined ? String(data.break_in).trim() : (existing.break_in || '');
  const lunchOut = data.lunch_out !== undefined ? String(data.lunch_out).trim() : (existing.lunch_out || '');
  const lunchIn = data.lunch_in !== undefined ? String(data.lunch_in).trim() : (existing.lunch_in || '');
  const checkOut = data.check_out !== undefined ? String(data.check_out).trim() : (existing.check_out || '');
  const officialHoliday = data.official_holiday !== undefined ? String(data.official_holiday).trim() : (existing.official_holiday || '');
  const leaveStatus = data.leave_status !== undefined ? String(data.leave_status).trim() : (existing.leave_status || '');
  const holidayHours = data.holiday_hours !== undefined && data.holiday_hours !== '' ? Math.max(0, Math.round(Number(data.holiday_hours) * 10000) / 10000) : Number(existing.holiday_hours || 0);
  const workHours = data.work_hours !== undefined && data.work_hours !== '' ? Math.max(0, Math.round(Number(data.work_hours) * 10000) / 10000) : Number(existing.work_hours || 0);
  const firstLeaveHours = data.first_leave_hours !== undefined && data.first_leave_hours !== '' ? Math.max(0, Math.round(Number(data.first_leave_hours) * 10000) / 10000) : Number(existing.first_leave_hours || 0);
  const secondLeaveHours = data.second_leave_hours !== undefined && data.second_leave_hours !== '' ? Math.max(0, Math.round(Number(data.second_leave_hours) * 10000) / 10000) : Number(existing.second_leave_hours || 0);
  const lunchBreakHours = data.lunch_break_hours !== undefined && data.lunch_break_hours !== '' ? Math.max(0, Math.round(Number(data.lunch_break_hours) * 10000) / 10000) : Number(existing.lunch_break_hours || 0);
  const finalWorkHours = data.final_work_hours !== undefined && data.final_work_hours !== '' ? Math.max(0, Math.round(Number(data.final_work_hours) * 10000) / 10000) : Number(existing.final_work_hours || 0);
  const notes = data.notes !== undefined ? String(data.notes).trim() : (existing.notes || '');

  await run(
    `UPDATE employee_attendance SET
      work_date = ?,
      scheduled_arrival_time = ?,
      check_in = ?,
      break_out = ?,
      break_in = ?,
      lunch_out = ?,
      lunch_in = ?,
      check_out = ?,
      official_holiday = ?,
      leave_status = ?,
      holiday_hours = ?,
      work_hours = ?,
      first_leave_hours = ?,
      second_leave_hours = ?,
      lunch_break_hours = ?,
      final_work_hours = ?,
      notes = ?
     WHERE id = ?`,
    [
      workDate, scheduledArrivalTime, checkIn, breakOut, breakIn,
      lunchOut, lunchIn, checkOut,
      officialHoliday, leaveStatus, holidayHours, workHours,
      firstLeaveHours, secondLeaveHours, lunchBreakHours, finalWorkHours, notes, idNum
    ]
  );

  return {
    id: idNum,
    employee_id: existing.employee_id,
    work_date: workDate,
    scheduled_arrival_time: scheduledArrivalTime,
    check_in: checkIn,
    break_out: breakOut,
    break_in: breakIn,
    lunch_out: lunchOut,
    lunch_in: lunchIn,
    check_out: checkOut,
    official_holiday: officialHoliday,
    leave_status: leaveStatus,
    holiday_hours: holidayHours,
    work_hours: workHours,
    first_leave_hours: firstLeaveHours,
    second_leave_hours: secondLeaveHours,
    lunch_break_hours: lunchBreakHours,
    final_work_hours: finalWorkHours,
    notes
  };
}

async function deleteEmployeeAttendance(attId) {
  await initSchema();
  await run('DELETE FROM employee_attendance WHERE id = ?', [Number(attId)]);
  return { success: true };
}

async function getEmployeeMonthlyEntitlements(empId, year = null) {
  await initSchema();
  const idNum = Number(empId);
  const yearNum = year !== null && year !== undefined && year !== '' ? Number(year) : null;
  const rows = yearNum
    ? await all(
        `SELECT id, employee_id, ent_year, ent_month,
                month_hours_wage, month_minutes_wage,
                overtime_hours_amount, overtime_minutes_amount,
                holiday_hours_amount, holiday_minutes_amount,
                ministerial_overtime_diff, remaining_annual_leave_value,
                extra_allowance, social_security_entitlement, sales_commission,
                deduction_social_security, deduction_advances, deduction_incomplete_hours,
                notes, updated_at
         FROM employee_monthly_entitlements
         WHERE employee_id = ? AND ent_year = ?
         ORDER BY ent_month ASC`,
        [idNum, yearNum]
      )
    : await all(
        `SELECT id, employee_id, ent_year, ent_month,
                month_hours_wage, month_minutes_wage,
                overtime_hours_amount, overtime_minutes_amount,
                holiday_hours_amount, holiday_minutes_amount,
                ministerial_overtime_diff, remaining_annual_leave_value,
                extra_allowance, social_security_entitlement, sales_commission,
                deduction_social_security, deduction_advances, deduction_incomplete_hours,
                notes, updated_at
         FROM employee_monthly_entitlements
         WHERE employee_id = ?
         ORDER BY ent_year ASC, ent_month ASC`,
        [idNum]
      );
  return rows || [];
}

async function upsertEmployeeMonthlyEntitlement(empId, data = {}) {
  await initSchema();
  const idNum = Number(empId);
  const emp = await get('SELECT id FROM employees WHERE id = ?', [idNum]);
  if (!emp) throw new Error('الموظف غير موجود');

  const entYear = Math.max(2000, Math.min(2100, parseInt(String(data.ent_year || new Date().getFullYear()), 10) || new Date().getFullYear()));
  const entMonth = parseInt(String(data.ent_month || 0), 10);
  if (!entMonth || entMonth < 1 || entMonth > 12) {
    throw new Error('رقم الشهر غير صالح (يجب أن يكون بين 1 و 12)');
  }

  const cleanNum = (v) => {
    const n = parseFloat(String(v ?? '0'));
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.round(n * 1000) / 1000;
  };

  const computed = data.payrollInput && typeof data.payrollInput === 'object'
    ? calculateMonthlyPayroll(data.payrollInput)
    : null;

  const payload = {
    month_hours_wage: cleanNum(computed ? computed.month_hours_wage : data.month_hours_wage),
    month_minutes_wage: cleanNum(computed ? computed.month_minutes_wage : data.month_minutes_wage),
    overtime_hours_amount: cleanNum(computed ? computed.overtime_hours_amount : data.overtime_hours_amount),
    overtime_minutes_amount: cleanNum(computed ? computed.overtime_minutes_amount : data.overtime_minutes_amount),
    holiday_hours_amount: cleanNum(computed ? computed.holiday_hours_amount : data.holiday_hours_amount),
    holiday_minutes_amount: cleanNum(computed ? computed.holiday_minutes_amount : data.holiday_minutes_amount),
    ministerial_overtime_diff: cleanNum(computed ? computed.ministerial_overtime_diff : data.ministerial_overtime_diff),
    remaining_annual_leave_value: cleanNum(computed ? computed.remaining_annual_leave_value : data.remaining_annual_leave_value),
    extra_allowance: cleanNum(computed ? computed.extra_allowance : data.extra_allowance),
    social_security_entitlement: cleanNum(data.social_security_entitlement),
    sales_commission: cleanNum(computed ? computed.sales_commission : data.sales_commission),
    deduction_social_security: cleanNum(computed ? computed.deduction_social_security : data.deduction_social_security),
    deduction_advances: cleanNum(computed ? computed.deduction_advances : data.deduction_advances),
    deduction_incomplete_hours: cleanNum(computed ? computed.deduction_incomplete_hours : data.deduction_incomplete_hours),
    notes: String(data.notes || '').trim()
  };

  const existing = await get(
    'SELECT id FROM employee_monthly_entitlements WHERE employee_id = ? AND ent_year = ? AND ent_month = ?',
    [idNum, entYear, entMonth]
  );

  let recordId = existing?.id || null;
  if (existing) {
    await run(
      `UPDATE employee_monthly_entitlements SET
        month_hours_wage = ?,
        month_minutes_wage = ?,
        overtime_hours_amount = ?,
        overtime_minutes_amount = ?,
        holiday_hours_amount = ?,
        holiday_minutes_amount = ?,
        ministerial_overtime_diff = ?,
        remaining_annual_leave_value = ?,
        extra_allowance = ?,
        social_security_entitlement = ?,
        sales_commission = ?,
        deduction_social_security = ?,
        deduction_advances = ?,
        deduction_incomplete_hours = ?,
        notes = ?,
        updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        payload.month_hours_wage,
        payload.month_minutes_wage,
        payload.overtime_hours_amount,
        payload.overtime_minutes_amount,
        payload.holiday_hours_amount,
        payload.holiday_minutes_amount,
        payload.ministerial_overtime_diff,
        payload.remaining_annual_leave_value,
        payload.extra_allowance,
        payload.social_security_entitlement,
        payload.sales_commission,
        payload.deduction_social_security,
        payload.deduction_advances,
        payload.deduction_incomplete_hours,
        payload.notes,
        existing.id
      ]
    );
  } else {
    const res = await run(
      `INSERT INTO employee_monthly_entitlements (
        employee_id, ent_year, ent_month,
        month_hours_wage, month_minutes_wage,
        overtime_hours_amount, overtime_minutes_amount,
        holiday_hours_amount, holiday_minutes_amount,
        ministerial_overtime_diff, remaining_annual_leave_value,
        extra_allowance, social_security_entitlement, sales_commission,
        deduction_social_security, deduction_advances, deduction_incomplete_hours,
        notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        idNum, entYear, entMonth,
        payload.month_hours_wage,
        payload.month_minutes_wage,
        payload.overtime_hours_amount,
        payload.overtime_minutes_amount,
        payload.holiday_hours_amount,
        payload.holiday_minutes_amount,
        payload.ministerial_overtime_diff,
        payload.remaining_annual_leave_value,
        payload.extra_allowance,
        payload.social_security_entitlement,
        payload.sales_commission,
        payload.deduction_social_security,
        payload.deduction_advances,
        payload.deduction_incomplete_hours,
        payload.notes
      ]
    );
    recordId = res.lastInsertRowid;
  }

  return {
    id: recordId,
    employee_id: idNum,
    ent_year: entYear,
    ent_month: entMonth,
    ...payload
  };
}

const ALLOWED_SOCIAL_SECURITY_STATUSES = ['مستجد', 'مسجّل', 'مسجّل مدفوع'];

function normalizeSocialSecurityStatus(val) {
  const s = String(val || '').trim();
  return ALLOWED_SOCIAL_SECURITY_STATUSES.includes(s) ? s : 'مستجد';
}

async function syncLatestEmployeeSocialSecurityStatus(empId) {
  const idNum = Number(empId);
  const rows = await all(
    `SELECT id, effective_date, status
     FROM employee_social_security_history
     WHERE employee_id = ?
     ORDER BY COALESCE(NULLIF(effective_date, ''), '9999-99-99') ASC, id ASC`,
    [idNum]
  );
  if (!rows || rows.length === 0) return null;
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  let chosen = null;
  for (const r of rows) {
    if (r.effective_date && String(r.effective_date) <= todayIso) {
      chosen = r;
    }
  }
  if (!chosen) chosen = rows[rows.length - 1];
  const latestStatus = normalizeSocialSecurityStatus(chosen.status);
  await run('UPDATE employees SET social_security_status = ? WHERE id = ?', [latestStatus, idNum]);
  return latestStatus;
}

async function getEmployeeSocialSecurityHistory(empId) {
  await initSchema();
  const idNum = Number(empId);
  const rows = await all(
    `SELECT id, employee_id, effective_date, status, notes, created_at
     FROM employee_social_security_history
     WHERE employee_id = ?
     ORDER BY COALESCE(NULLIF(effective_date, ''), '9999-99-99') ASC, id ASC`,
    [idNum]
  );
  return rows || [];
}

async function createEmployeeSocialSecurityHistory(empId, data = {}) {
  await initSchema();
  const idNum = Number(empId);
  const emp = await get('SELECT id FROM employees WHERE id = ?', [idNum]);
  if (!emp) throw new Error('الموظف غير موجود');

  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const effectiveDate = String(data.effective_date || todayIso).trim();
  const status = normalizeSocialSecurityStatus(data.status);
  const notes = String(data.notes || '').trim();

  const res = await run(
    `INSERT INTO employee_social_security_history (employee_id, effective_date, status, notes)
     VALUES (?, ?, ?, ?)`,
    [idNum, effectiveDate, status, notes]
  );
  const syncedStatus = await syncLatestEmployeeSocialSecurityStatus(idNum);
  return {
    id: res.lastInsertRowid,
    employee_id: idNum,
    effective_date: effectiveDate,
    status,
    notes,
    synced_current_status: syncedStatus
  };
}

async function updateEmployeeSocialSecurityHistory(histId, data = {}) {
  await initSchema();
  const idNum = Number(histId);
  const existing = await get('SELECT * FROM employee_social_security_history WHERE id = ?', [idNum]);
  if (!existing) throw new Error('سجل حالة الضمان غير موجود');

  const effectiveDate = data.effective_date !== undefined ? String(data.effective_date).trim() : (existing.effective_date || '');
  const status = data.status !== undefined ? normalizeSocialSecurityStatus(data.status) : normalizeSocialSecurityStatus(existing.status);
  const notes = data.notes !== undefined ? String(data.notes).trim() : (existing.notes || '');

  await run(
    `UPDATE employee_social_security_history
     SET effective_date = ?, status = ?, notes = ?
     WHERE id = ?`,
    [effectiveDate, status, notes, idNum]
  );
  const syncedStatus = await syncLatestEmployeeSocialSecurityStatus(existing.employee_id);
  return {
    id: idNum,
    employee_id: existing.employee_id,
    effective_date: effectiveDate,
    status,
    notes,
    synced_current_status: syncedStatus
  };
}

async function deleteEmployeeSocialSecurityHistory(histId) {
  await initSchema();
  const idNum = Number(histId);
  const existing = await get('SELECT employee_id FROM employee_social_security_history WHERE id = ?', [idNum]);
  await run('DELETE FROM employee_social_security_history WHERE id = ?', [idNum]);
  const syncedStatus = existing ? await syncLatestEmployeeSocialSecurityStatus(existing.employee_id) : null;
  return { success: true, synced_current_status: syncedStatus };
}

async function deleteEmployeeFile(fileId) {
  await initSchema();
  await run('DELETE FROM employee_files WHERE id = ?', [Number(fileId)]);
  return { success: true };
}

async function getNextEmployeeNumberInfo(explicitBranchId = null) {
  await initSchema();
  const branchId = await resolveBranchId(explicitBranchId);
  const rows = await all('SELECT employee_id FROM employees WHERE branch_id = ?', [branchId]);
  return computeNextEmployeeNumberDetails((rows || []).map((r) => r?.employee_id));
}

async function getNextEmployeeNumber(explicitBranchId = null) {
  const info = await getNextEmployeeNumberInfo(explicitBranchId);
  return info.next_employee_id;
}

function normalizeEmployeeCodeForCompare(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toLowerCase();
}

async function findEmployeeWithCodeInBranch(branchId, code, excludeId = null) {
  const targetNorm = normalizeEmployeeCodeForCompare(code);
  if (!targetNorm) return null;
  const rows = await all('SELECT id, name, employee_id FROM employees WHERE branch_id = ?', [branchId]);
  for (const r of (rows || [])) {
    if (excludeId !== null && Number(r.id) === Number(excludeId)) continue;
    if (normalizeEmployeeCodeForCompare(r.employee_id) === targetNorm) {
      return r;
    }
  }
  return null;
}

async function createEmployee(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const idMode = String(data.employee_id_mode || '').trim().toLowerCase();
  const requestedId = data.employee_id !== undefined && data.employee_id !== null
    ? String(data.employee_id).trim()
    : '';
  const isAutoMode = idMode === 'auto' || (idMode !== 'manual' && !requestedId);

  let nextId = '';
  if (idMode === 'manual') {
    if (!requestedId) {
      throw new Error('يرجى إدخال الرقم الوظيفي يدوياً أو اختيار الإضافة التسلسلية');
    }
    const existingWithCode = await findEmployeeWithCodeInBranch(branchId, requestedId);
    if (existingWithCode) {
      throw new Error(`الرقم الوظيفي "${requestedId}" مستخدم مسبقاً للموظف (${existingWithCode.name || ''})، يرجى إدخال رقم آخر`);
    }
    nextId = requestedId;
  } else if (isAutoMode) {
    nextId = await getNextEmployeeNumber(branchId);
  } else {
    nextId = await resolveUniqueCodeInBranch('employees', 'employee_id', requestedId, branchId, 'EMP');
  }
  const hireDate = data.current_year_start_date || data.hire_date || new Date().toISOString().split('T')[0];
  const currentYearDate = data.current_year_start_date || hireDate;
  const officialHireDate = data.official_hire_date || '';
  const dailyHours = data.daily_working_hours !== undefined && data.daily_working_hours !== '' ? Number(data.daily_working_hours) : 8;
  const monthlyHours = Math.round(dailyHours * 30 * 100) / 100;
  const homeAddress = data.home_address !== undefined ? String(data.home_address).trim() : '';
  const emergencyPhone = data.emergency_phone !== undefined ? String(data.emergency_phone).trim() : '';
  const employmentStatus = String(data.employment_status || '').trim() === 'منقطع عن العمل' ? 'منقطع عن العمل' : 'على رأس عمله';
  const terminationDate = employmentStatus === 'منقطع عن العمل' && data.termination_date !== undefined ? String(data.termination_date).trim() : '';
  const allowedSSStatuses = ['مستجد', 'مسجّل', 'مسجّل مدفوع'];
  const rawSSStatus = String(data.social_security_status || '').trim();
  const socialSecurityStatus = allowedSSStatuses.includes(rawSSStatus) ? rawSSStatus : 'مستجد';
  const overtimePurpose = data.overtime_purpose_hours !== undefined ? String(data.overtime_purpose_hours) : '';
  const socialSecurity = data.social_security_salary !== undefined && data.social_security_salary !== '' ? Number(data.social_security_salary) : 0;
  const extraAllowance = data.extra_allowance !== undefined && data.extra_allowance !== '' ? Number(data.extra_allowance) : 0;

  let res = null;
  const maxAttempts = isAutoMode ? 5 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = await run(
        `INSERT INTO employees (
          branch_id, employee_id, name, job_title, phone, salary, extra_allowance,
          hire_date, current_year_start_date, official_hire_date,
          daily_working_hours, monthly_working_hours, home_address, emergency_phone, employment_status,
          termination_date, social_security_status,
          overtime_purpose_hours, social_security_salary, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          branchId,
          nextId,
          String(data.name || '').trim(),
          data.job_title || 'موظف مبيعات',
          String(data.phone || '').trim(),
          Number(data.salary || 0),
          extraAllowance,
          hireDate,
          currentYearDate,
          officialHireDate,
          dailyHours,
          monthlyHours,
          homeAddress,
          emergencyPhone,
          employmentStatus,
          terminationDate,
          socialSecurityStatus,
          overtimePurpose,
          socialSecurity,
          data.notes || ''
        ]
      );
      break;
    } catch (insertErr: any) {
      const isUniqueViolation =
        insertErr?.code === '23505' ||
        String(insertErr?.message || '').toLowerCase().includes('uq_employees_branch_empid');
      if (isAutoMode && isUniqueViolation && attempt < maxAttempts) {
        nextId = await getNextEmployeeNumber(branchId);
        continue;
      }
      if (isUniqueViolation) {
        throw new Error(`الرقم الوظيفي "${nextId}" مستخدم مسبقاً في هذا الفرع، يرجى المحاولة مجدداً`);
      }
      throw insertErr;
    }
  }
  return {
    id: res.lastInsertRowid,
    branch_id: branchId,
    employee_id: nextId,
    ...data,
    name: String(data.name || '').trim(),
    phone: String(data.phone || '').trim(),
    extra_allowance: extraAllowance,
    hire_date: hireDate,
    current_year_start_date: currentYearDate,
    official_hire_date: officialHireDate,
    daily_working_hours: dailyHours,
    monthly_working_hours: monthlyHours,
    home_address: homeAddress,
    emergency_phone: emergencyPhone,
    employment_status: employmentStatus,
    termination_date: terminationDate,
    social_security_status: socialSecurityStatus,
    overtime_purpose_hours: overtimePurpose,
    social_security_salary: socialSecurity
  };
}

async function updateEmployee(id, data) {
  await initSchema();
  const existing = await get('SELECT * FROM employees WHERE id = ?', [Number(id)]);
  if (!existing) throw new Error('الموظف غير موجود');

  const newName = String(data.name !== undefined ? data.name : existing.name).trim();
  const newEmpId = String(data.employee_id !== undefined ? data.employee_id : existing.employee_id).trim() || existing.employee_id;
  const empBranchIdForCheck = Number(existing.branch_id || (await resolveBranchId()));
  if (normalizeEmployeeCodeForCompare(newEmpId) !== normalizeEmployeeCodeForCompare(existing.employee_id)) {
    const dupWithCode = await findEmployeeWithCodeInBranch(empBranchIdForCheck, newEmpId, Number(id));
    if (dupWithCode) {
      throw new Error(`الرقم الوظيفي "${newEmpId}" مستخدم مسبقاً للموظف (${dupWithCode.name || ''})، يرجى إدخال رقم آخر`);
    }
  }
  const newPhone = data.phone !== undefined ? String(data.phone).trim() : (existing.phone || '');
  const newSalary = data.salary !== undefined && data.salary !== '' ? Number(data.salary) : (data.salary === '' ? 0 : Number(existing.salary || 0));
  const newExtraAllowance = data.extra_allowance !== undefined && data.extra_allowance !== ''
    ? Number(data.extra_allowance)
    : (data.extra_allowance === '' ? 0 : Number(existing.extra_allowance || 0));
  const newCurrentYearDate = data.current_year_start_date !== undefined && data.current_year_start_date !== ''
    ? String(data.current_year_start_date)
    : (data.hire_date !== undefined ? String(data.hire_date).trim() : (existing.current_year_start_date || existing.hire_date || ''));
  const newOfficialHireDate = data.official_hire_date !== undefined
    ? String(data.official_hire_date).trim()
    : (data.hire_date !== undefined ? addMonthsToIsoDate(newCurrentYearDate, 3) : (existing.official_hire_date || ''));
  const newLeaveCarryoverDays = data.leave_carryover_days !== undefined && data.leave_carryover_days !== ''
    ? Math.max(0, Number(data.leave_carryover_days))
    : (data.leave_carryover_days === '' ? 0 : Number(existing.leave_carryover_days || 0));
  const newLeaveCarryoverYear = data.leave_carryover_year !== undefined && data.leave_carryover_year !== ''
    ? parseInt(data.leave_carryover_year, 10)
    : (parseInt(existing.leave_carryover_year, 10) || new Date().getFullYear());
  const newDailyHours = data.daily_working_hours !== undefined && data.daily_working_hours !== ''
    ? Number(data.daily_working_hours)
    : (data.daily_working_hours === '' ? 0 : Number(existing.daily_working_hours ?? 8));
  const newMonthlyHours = Math.round(newDailyHours * 30 * 100) / 100;
  const newHomeAddress = data.home_address !== undefined ? String(data.home_address).trim() : (existing.home_address || '');
  const newEmergencyPhone = data.emergency_phone !== undefined ? String(data.emergency_phone).trim() : (existing.emergency_phone || '');
  const newEmploymentStatus = data.employment_status !== undefined
    ? (String(data.employment_status).trim() === 'منقطع عن العمل' ? 'منقطع عن العمل' : 'على رأس عمله')
    : (existing.employment_status || 'على رأس عمله');
  const newTerminationDate = newEmploymentStatus === 'منقطع عن العمل'
    ? (data.termination_date !== undefined ? String(data.termination_date).trim() : (existing.termination_date || ''))
    : '';
  const allowedSSStatuses = ['مستجد', 'مسجّل', 'مسجّل مدفوع'];
  const newSocialSecurityStatus = data.social_security_status !== undefined
    ? (allowedSSStatuses.includes(String(data.social_security_status).trim()) ? String(data.social_security_status).trim() : 'مستجد')
    : (allowedSSStatuses.includes(String(existing.social_security_status || '').trim()) ? String(existing.social_security_status).trim() : 'مستجد');
  const newOvertimePurpose = data.overtime_purpose_hours !== undefined ? String(data.overtime_purpose_hours) : (existing.overtime_purpose_hours || '');
  const newSocialSecuritySalary = data.social_security_salary !== undefined && data.social_security_salary !== ''
    ? Number(data.social_security_salary)
    : (data.social_security_salary === '' ? 0 : Number(existing.social_security_salary || 0));
  const newScheduledArrivalTime = data.scheduled_arrival_time !== undefined && String(data.scheduled_arrival_time).trim()
    ? String(data.scheduled_arrival_time).trim()
    : (existing.scheduled_arrival_time || '09:00');
  const newScheduledArrivalTime2 = data.scheduled_arrival_time_2 !== undefined
    ? String(data.scheduled_arrival_time_2 || '').trim()
    : (existing.scheduled_arrival_time_2 || '');
  const parseLunchAllowed = (val) => !(val === false || val === 0 || val === '0' || val === 'false');
  const newLunchBreakAllowed = data.lunch_break_allowed !== undefined
    ? parseLunchAllowed(data.lunch_break_allowed)
    : parseLunchAllowed(existing.lunch_break_allowed);
  const newLunchFreeMinutes = data.lunch_free_minutes !== undefined
    ? (data.lunch_free_minutes === '' || data.lunch_free_minutes === null
        ? null
        : Math.min(180, Math.max(0, Math.round(Number(data.lunch_free_minutes)))))
    : (existing.lunch_free_minutes ?? null);

  await run(
    `UPDATE employees SET
      employee_id = ?,
      name = ?,
      phone = ?,
      salary = ?,
      extra_allowance = ?,
      hire_date = ?,
      current_year_start_date = ?,
      official_hire_date = ?,
      daily_working_hours = ?,
      monthly_working_hours = ?,
      home_address = ?,
      emergency_phone = ?,
      employment_status = ?,
      termination_date = ?,
      social_security_status = ?,
      leave_carryover_days = ?,
      leave_carryover_year = ?,
      overtime_purpose_hours = ?,
      social_security_salary = ?,
      scheduled_arrival_time = ?,
      scheduled_arrival_time_2 = ?,
      lunch_free_minutes = ?,
      lunch_break_allowed = ?
    WHERE id = ?`,
    [
      newEmpId,
      newName,
      newPhone,
      newSalary,
      newExtraAllowance,
      newCurrentYearDate,
      newCurrentYearDate,
      newOfficialHireDate,
      newDailyHours,
      newMonthlyHours,
      newHomeAddress,
      newEmergencyPhone,
      newEmploymentStatus,
      newTerminationDate,
      newSocialSecurityStatus,
      newLeaveCarryoverDays,
      newLeaveCarryoverYear,
      newOvertimePurpose,
      newSocialSecuritySalary,
      newScheduledArrivalTime,
      newScheduledArrivalTime2,
      newLunchFreeMinutes,
      newLunchBreakAllowed,
      Number(id)
    ]
  );

  if (existing.name && newName && existing.name !== newName) {
    const empBranchId = Number(existing.branch_id || (await resolveBranchId()));
    await run(
      "UPDATE daily_sheet_items SET col1 = ? WHERE sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?) AND col1 = ? AND category IN ('employee_advance', 'employee_advances', 'employee_sale', 'employee_sales')",
      [newName, empBranchId, existing.name]
    );
  }
  if (existing.employee_id && newEmpId && String(existing.employee_id).trim() !== newEmpId) {
    const empBranchId = Number(existing.branch_id || (await resolveBranchId()));
    await run(
      "UPDATE daily_sheet_items SET col2 = ? WHERE sheet_id IN (SELECT id FROM daily_sheets WHERE branch_id = ?) AND TRIM(col2) = ? AND category IN ('employee_sale', 'employee_sales')",
      [newEmpId, empBranchId, String(existing.employee_id).trim()]
    );
  }

  if (
    normalizeArrivalHHMM(newScheduledArrivalTime) !== normalizeArrivalHHMM(existing.scheduled_arrival_time) ||
    normalizeArrivalHHMM(newScheduledArrivalTime2) !== normalizeArrivalHHMM(existing.scheduled_arrival_time_2)
  ) {
    const attRows = await all(
      `SELECT id, scheduled_arrival_time, check_in
       FROM employee_attendance
       WHERE employee_id = ? AND COALESCE(TRIM(check_in), '') <> ''`,
      [Number(id)]
    );
    for (const r of (attRows || [])) {
      const curSched = normalizeArrivalHHMM(r.scheduled_arrival_time);
      const closest = resolveClosestScheduledArrival(r.check_in, newScheduledArrivalTime, newScheduledArrivalTime2);
      const shouldUpdate =
        closest !== curSched &&
        ((curSched === '' && Boolean(normalizeArrivalHHMM(newScheduledArrivalTime2))) ||
          (curSched !== '' &&
            isSuggestedOrDefaultArrival(curSched, newScheduledArrivalTime, newScheduledArrivalTime2, [
              existing.scheduled_arrival_time,
              existing.scheduled_arrival_time_2
            ])));
      if (shouldUpdate) {
        await run('UPDATE employee_attendance SET scheduled_arrival_time = ? WHERE id = ?', [closest, Number(r.id)]);
      }
    }
  }

  return {
    id: Number(id),
    employee_id: newEmpId,
    name: newName,
    phone: newPhone,
    salary: newSalary,
    extra_allowance: newExtraAllowance,
    hire_date: newCurrentYearDate,
    current_year_start_date: newCurrentYearDate,
    official_hire_date: newOfficialHireDate,
    daily_working_hours: newDailyHours,
    monthly_working_hours: newMonthlyHours,
    home_address: newHomeAddress,
    emergency_phone: newEmergencyPhone,
    employment_status: newEmploymentStatus,
    termination_date: newTerminationDate,
    scheduled_arrival_time: newScheduledArrivalTime,
    scheduled_arrival_time_2: newScheduledArrivalTime2,
    lunch_free_minutes: newLunchFreeMinutes,
    lunch_break_allowed: newLunchBreakAllowed,
    social_security_status: newSocialSecurityStatus,
    leave_carryover_days: newLeaveCarryoverDays,
    leave_carryover_year: newLeaveCarryoverYear,
    overtime_purpose_hours: newOvertimePurpose,
    social_security_salary: newSocialSecuritySalary
  };
}

async function getEmployeeStatement(empId, empName) {
  await initSchema();
  const branchId = await resolveBranchId();
  let emp = null;
  if (empId) {
    emp = await get('SELECT * FROM employees WHERE id = ? AND branch_id = ?', [Number(empId), branchId]);
  }
  if (!emp && empName) {
    emp = await get('SELECT * FROM employees WHERE name = ? AND branch_id = ?', [empName, branchId]);
  }
  if (!emp) {
    return { employee: null, statement: { kpis: {}, transactions: [] } };
  }

  const advRows = await all(`
    SELECT i.id, s.sheet_date as date, i.col1, i.col2, i.amount1 as amount
    FROM daily_sheet_items i
    JOIN daily_sheets s ON s.id = i.sheet_id
    WHERE s.branch_id = ? AND i.category IN ('employee_advance', 'employee_advances') AND (i.col1 = ? OR i.col1 LIKE ?)
    ORDER BY s.sheet_date ASC, i.id ASC
  `, [branchId, emp.name, `%${emp.name}%`]);

  const salesRows = await all(`
    SELECT i.id, s.sheet_date as date, i.col1, i.col2, i.col3, i.amount1 as amount
    FROM daily_sheet_items i
    JOIN daily_sheets s ON s.id = i.sheet_id
    WHERE s.branch_id = ? AND i.category IN ('employee_sale', 'employee_sales') AND (i.col1 = ? OR (i.col2 != '' AND i.col2 = ?))
    ORDER BY s.sheet_date ASC, i.id ASC
  `, [branchId, emp.name, emp.employee_id || '']);

  let totalSales = 0;
  let totalAdvances = 0;
  const transactions = [];

  (advRows || []).forEach(r => {
    const amt = Number(r.amount || 0);
    totalAdvances += amt;
    transactions.push({
      id: r.id,
      date: r.date || '-',
      type: 'advance',
      type_label: 'سلفة / مسحوبات',
      amount: amt,
      notes: r.col2 || 'سلفة موظف'
    });
  });

  (salesRows || []).forEach(r => {
    const amt = Number(r.amount || 0);
    totalSales += amt;
    transactions.push({
      id: r.id,
      date: r.date || '-',
      type: 'sale',
      type_label: 'مبيعات يومية',
      amount: amt,
      notes: r.col3 || r.col2 || 'مبيعات موظف'
    });
  });

  transactions.sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const basicSalary = Number(emp.salary || 0);
  const netRemaining = Math.round((basicSalary - totalAdvances) * 100) / 100;

  return {
    employee: {
      ...emp,
      total_sales: Math.round(totalSales * 100) / 100,
      total_advances: Math.round(totalAdvances * 100) / 100,
      net_remaining_salary: netRemaining
    },
    statement: {
      kpis: {
        basic_salary: basicSalary,
        social_security_salary: Number(emp.social_security_salary || 0),
        daily_working_hours: Number(emp.daily_working_hours || 8),
        overtime_purpose_hours: emp.overtime_purpose_hours || '',
        total_sales: Math.round(totalSales * 100) / 100,
        total_advances: Math.round(totalAdvances * 100) / 100,
        net_remaining_salary: netRemaining
      },
      transactions
    }
  };
}

async function deleteEmployee(id) {
  await initSchema();
  await run('DELETE FROM employee_social_security_history WHERE employee_id = ?', [Number(id)]);
  await run('DELETE FROM employee_monthly_entitlements WHERE employee_id = ?', [Number(id)]);
  await run('DELETE FROM employee_attendance WHERE employee_id = ?', [Number(id)]);
  await run('DELETE FROM employee_leaves WHERE employee_id = ?', [Number(id)]);
  await run('DELETE FROM employee_files WHERE employee_id = ?', [Number(id)]);
  await run('DELETE FROM employees WHERE id = ?', [Number(id)]);
  return { success: true };
}

async function getReceivablesSummary() {
  await initSchema();
  const branchId = await resolveBranchId();
  const contacts = await all("SELECT * FROM contacts WHERE branch_id = ? AND type = 'customer' ORDER BY name ASC", [branchId]);
  return contacts.map(c => ({
    id: c.id,
    name: c.name,
    phone: c.phone || '',
    balance: 0,
    status: 'منتظم'
  }));
}

const CHECK_ARABIC_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function getCheckArabicDayName(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) {
    const dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
    if (!isNaN(dt.getTime())) return CHECK_ARABIC_DAYS[dt.getDay()];
  }
  return '';
}

function normalizeCheckSection(section) {
  const val = String(section || '').trim();
  if (val === 'obligations' || val === 'شيكات الالتزامات') return 'obligations';
  if (val === 'other' || val === 'شيكات أخرى') return 'other';
  return 'suppliers';
}

function normalizeCheckStatus(status) {
  const val = String(status || '').trim();
  if (val === 'collected' || val === 'cashed' || val === 'صرف') return 'collected';
  if (val === 'bounced' || val === 'returned' || val === 'مرتجع') return 'bounced';
  return 'pending';
}

function formatCheckRow(row, paymentsMap = {}) {
  const amount = Math.round((Number(row.amount || 0)) * 100) / 100;
  const paidAmount = Math.round((Number(row.paid_amount || 0)) * 100) / 100;
  const remainingAmount = Math.round((amount - paidAmount) * 100) / 100;
  const dueDate = String(row.due_date || '');
  const normalizedStatus = normalizeCheckStatus(row.status);
  const effectiveStatus = (amount > 0 && remainingAmount <= 0 && normalizedStatus === 'pending')
    ? 'collected'
    : normalizedStatus;
  return {
    ...row,
    section: normalizeCheckSection(row.section),
    status: effectiveStatus,
    due_date: dueDate,
    day_name: getCheckArabicDayName(dueDate) || row.day_name || '',
    amount,
    paid_amount: paidAmount,
    remaining_amount: remainingAmount,
    notes: row.notes || '',
    payments: paymentsMap[row.id] || []
  };
}

async function getChecksList() {
  await initSchema();
  const branchId = await resolveBranchId();
  const [rows, payments] = await Promise.all([
    all('SELECT * FROM checks WHERE branch_id = ? ORDER BY due_date ASC, id ASC', [branchId]),
    all('SELECT cp.* FROM check_payments cp JOIN checks c ON c.id = cp.check_id WHERE c.branch_id = ? ORDER BY cp.payment_date ASC, cp.id ASC', [branchId])
  ]);

  const paymentsMap = {};
  for (const p of payments) {
    const cid = p.check_id;
    if (!paymentsMap[cid]) paymentsMap[cid] = [];
    paymentsMap[cid].push({
      ...p,
      amount: Math.round((Number(p.amount || 0)) * 100) / 100
    });
  }

  return rows.map(r => formatCheckRow(r, paymentsMap));
}

async function createCheck(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const chkNum = String(data.check_number || '').trim() || await generateNextNumber('CHK', 'checks', 'check_number', branchId);
  const section = normalizeCheckSection(data.section);
  const status = normalizeCheckStatus(data.status);
  const partyName = String(data.party_name || '').trim();
  const bankName = String(data.bank_name || '').trim();
  const dueDate = String(data.due_date || '').trim();
  const dayName = getCheckArabicDayName(dueDate) || String(data.day_name || '').trim();
  const amount = Math.round((Number(data.amount || 0)) * 100) / 100;
  const paidAmount = Math.round((Number(data.paid_amount || 0)) * 100) / 100;
  const finalStatus = (amount > 0 && paidAmount >= amount && status === 'pending') ? 'collected' : status;
  const notes = String(data.notes || '').trim();

  if (!partyName) throw new Error('يرجى إدخال اسم المستفيد');
  if (!dueDate) throw new Error('يرجى تحديد تاريخ الشيك');

  try {
    const res = await run(
      'INSERT INTO checks (branch_id, check_number, section, type, party_name, bank_name, due_date, day_name, amount, paid_amount, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        branchId,
        chkNum,
        section,
        data.type || 'outgoing',
        partyName,
        bankName,
        dueDate,
        dayName,
        amount,
        paidAmount,
        finalStatus,
        notes
      ]
    );

    const newId = res.lastInsertRowid;
    if (newId && paidAmount > 0) {
      const todayStr = new Date().toISOString().split('T')[0];
      await run(
        'INSERT INTO check_payments (check_id, payment_date, amount, notes) VALUES (?, ?, ?, ?)',
        [newId, todayStr, paidAmount, 'دفعة مسجلة عند إدخال الشيك']
      );
    }

    const saved = await get('SELECT * FROM checks WHERE id = ?', [newId]);
    const savedPayments = await all('SELECT * FROM check_payments WHERE check_id = ? ORDER BY payment_date ASC, id ASC', [newId]);
    return formatCheckRow(saved, { [newId]: savedPayments });
  } catch (err) {
    if (err && (err.code === '23505' || String(err.message || '').includes('duplicate key'))) {
      throw new Error(`رقم الشيك (${chkNum}) مسجل مسبقاً، يرجى إدخال رقم آخر`);
    }
    throw err;
  }
}

async function updateCheck(id, data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const existing = await get('SELECT * FROM checks WHERE id = ? AND branch_id = ?', [Number(id), branchId]);
  if (!existing) throw new Error('الشيك غير موجود في هذا الفرع');

  const chkNum = String(data.check_number !== undefined ? data.check_number : existing.check_number).trim();
  const section = normalizeCheckSection(data.section !== undefined ? data.section : existing.section);
  const status = normalizeCheckStatus(data.status !== undefined ? data.status : existing.status);
  const partyName = String(data.party_name !== undefined ? data.party_name : existing.party_name).trim();
  const bankName = String(data.bank_name !== undefined ? data.bank_name : existing.bank_name).trim();
  const dueDate = String(data.due_date !== undefined ? data.due_date : existing.due_date).trim();
  const dayName = getCheckArabicDayName(dueDate) || String(data.day_name || existing.day_name || '').trim();
  const oldAmount = Math.round((Number(existing.amount || 0)) * 100) / 100;
  const oldPaid = Math.round((Number(existing.paid_amount || 0)) * 100) / 100;
  const amount = Math.round((Number(data.amount !== undefined ? data.amount : existing.amount)) * 100) / 100;
  const paidAmount = Math.round((Number(data.paid_amount !== undefined ? data.paid_amount : existing.paid_amount)) * 100) / 100;
  let finalStatus = status;
  if (amount > 0 && paidAmount >= amount && finalStatus === 'pending') {
    finalStatus = 'collected';
  } else if (
    amount > 0 &&
    paidAmount < amount &&
    finalStatus === 'collected' &&
    (paidAmount < oldPaid || amount > oldAmount)
  ) {
    finalStatus = 'pending';
  }
  const notes = String(data.notes !== undefined ? data.notes : (existing.notes || '')).trim();

  if (!chkNum) throw new Error('يرجى إدخال رقم الشيك');
  if (!partyName) throw new Error('يرجى إدخال اسم المستفيد');
  if (!dueDate) throw new Error('يرجى تحديد تاريخ الشيك');

  try {
    await run(
      'UPDATE checks SET check_number = ?, section = ?, party_name = ?, bank_name = ?, due_date = ?, day_name = ?, amount = ?, paid_amount = ?, status = ?, notes = ? WHERE id = ?',
      [chkNum, section, partyName, bankName, dueDate, dayName, amount, paidAmount, finalStatus, notes, Number(id)]
    );

    // If paid_amount was manually lowered via Edit Check, keep manual check_payments rows in sync (never touching daily-linked rows)
    if (paidAmount < oldPaid) {
      const existingPayments = await all(
        'SELECT id, amount, daily_sheet_id FROM check_payments WHERE check_id = ? ORDER BY id DESC',
        [Number(id)]
      );
      let recordedSum = existingPayments.reduce((acc, p) => Math.round((acc + Number(p.amount || 0)) * 100) / 100, 0);
      let excess = Math.round((recordedSum - paidAmount) * 100) / 100;
      for (const p of existingPayments) {
        if (excess <= 0) break;
        if (p.daily_sheet_id !== null && p.daily_sheet_id !== undefined) continue;
        const pAmt = Math.round(Number(p.amount || 0) * 100) / 100;
        if (pAmt <= excess + 0.005) {
          await run('DELETE FROM check_payments WHERE id = ?', [p.id]);
          excess = Math.round((excess - pAmt) * 100) / 100;
        } else {
          const reducedAmt = Math.round((pAmt - excess) * 100) / 100;
          await run('UPDATE check_payments SET amount = ? WHERE id = ?', [reducedAmt, p.id]);
          excess = 0;
        }
      }
    }

    const updated = await get('SELECT * FROM checks WHERE id = ?', [Number(id)]);
    const payments = await all('SELECT * FROM check_payments WHERE check_id = ? ORDER BY payment_date ASC, id ASC', [Number(id)]);
    return formatCheckRow(updated, { [Number(id)]: payments });
  } catch (err) {
    if (err && (err.code === '23505' || String(err.message || '').includes('duplicate key'))) {
      throw new Error(`رقم الشيك (${chkNum}) مسجل مسبقاً لشيك آخر`);
    }
    throw err;
  }
}

async function addCheckPayment(checkId, data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const cid = Number(checkId);
  const check = await get('SELECT * FROM checks WHERE id = ? AND branch_id = ?', [cid, branchId]);
  if (!check) throw new Error('الشيك غير موجود في هذا الفرع');

  const payAmount = Math.round((Number(data.amount || 0)) * 100) / 100;
  if (!(payAmount > 0)) throw new Error('يرجى إدخال قيمة دفعة أكبر من صفر');

  const paymentDate = String(data.payment_date || '').trim() || new Date().toISOString().split('T')[0];
  const notes = String(data.notes || '').trim();

  const newPaid = Math.round((Number(check.paid_amount || 0) + payAmount) * 100) / 100;
  const checkAmt = Math.round((Number(check.amount || 0)) * 100) / 100;
  const remaining = Math.round((checkAmt - newPaid) * 100) / 100;
  const currentStatus = normalizeCheckStatus(check.status);
  const nextStatus = (checkAmt > 0 && remaining <= 0 && (currentStatus === 'pending' || data.mark_cashed_if_paid))
    ? 'collected'
    : currentStatus;

  await run(
    'INSERT INTO check_payments (check_id, payment_date, amount, notes) VALUES (?, ?, ?, ?)',
    [cid, paymentDate, payAmount, notes]
  );
  await run(
    'UPDATE checks SET paid_amount = ?, status = ? WHERE id = ?',
    [newPaid, nextStatus, cid]
  );

  const updated = await get('SELECT * FROM checks WHERE id = ?', [cid]);
  const payments = await all('SELECT * FROM check_payments WHERE check_id = ? ORDER BY payment_date ASC, id ASC', [cid]);
  return formatCheckRow(updated, { [cid]: payments });
}

async function deleteCheckPayment(paymentId) {
  await initSchema();
  const branchId = await resolveBranchId();
  const pid = Number(paymentId);
  const payment = await get('SELECT cp.* FROM check_payments cp JOIN checks c ON c.id = cp.check_id WHERE cp.id = ? AND c.branch_id = ?', [pid, branchId]);
  if (!payment) throw new Error('الدفعة غير موجودة في هذا الفرع');

  const cid = Number(payment.check_id);
  const check = await get('SELECT * FROM checks WHERE id = ?', [cid]);
  await run('DELETE FROM check_payments WHERE id = ?', [pid]);

  if (check) {
    const checkAmt = Math.round((Number(check.amount || 0)) * 100) / 100;
    const nextPaid = Math.max(0, Math.round((Number(check.paid_amount || 0) - Number(payment.amount || 0)) * 100) / 100);
    const currentStatus = normalizeCheckStatus(check.status);
    const nextStatus = (checkAmt > 0 && nextPaid < checkAmt && currentStatus === 'collected') ? 'pending' : currentStatus;
    await run('UPDATE checks SET paid_amount = ?, status = ? WHERE id = ?', [nextPaid, nextStatus, cid]);
  }

  const updated = await get('SELECT * FROM checks WHERE id = ?', [cid]);
  const payments = await all('SELECT * FROM check_payments WHERE check_id = ? ORDER BY payment_date ASC, id ASC', [cid]);
  return updated ? formatCheckRow(updated, { [cid]: payments }) : { success: true };
}

async function updateCheckStatus(id, status) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('UPDATE checks SET status = ? WHERE id = ? AND branch_id = ?', [normalizeCheckStatus(status), Number(id), branchId]);
  return { success: true };
}

async function deleteCheck(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('DELETE FROM checks WHERE id = ? AND branch_id = ?', [Number(id), branchId]);
  return { success: true };
}

async function getPartnersList() {
  await initSchema();
  const branchId = await resolveBranchId();
  return await all('SELECT * FROM partners WHERE branch_id = ? ORDER BY id ASC', [branchId]);
}

async function createPartner(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const res = await run(
    'INSERT INTO partners (branch_id, name, share_percentage, capital, drawings, phone, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      branchId,
      data.name,
      Number(data.share_percentage || 0),
      Number(data.capital || 0),
      Number(data.drawings || 0),
      data.phone || '',
      data.notes || ''
    ]
  );
  return { id: res.lastInsertRowid, branch_id: branchId, ...data };
}

async function deletePartner(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('DELETE FROM partners WHERE id = ? AND branch_id = ?', [id, branchId]);
  return { success: true };
}

async function getInvestmentsList() {
  await initSchema();
  const branchId = await resolveBranchId();
  return await all('SELECT * FROM investments WHERE branch_id = ? ORDER BY id ASC', [branchId]);
}

async function createInvestment(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const res = await run(
    'INSERT INTO investments (branch_id, title, category, initial_amount, current_value, returns, start_date, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      branchId,
      data.title,
      data.category || 'تطوير وتوسع',
      Number(data.initial_amount || 0),
      Number(data.current_value || data.initial_amount || 0),
      Number(data.returns || 0),
      data.start_date || new Date().toISOString().split('T')[0],
      data.status || 'active',
      data.notes || ''
    ]
  );
  return { id: res.lastInsertRowid, branch_id: branchId, ...data };
}

async function deleteInvestment(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('DELETE FROM investments WHERE id = ? AND branch_id = ?', [id, branchId]);
  return { success: true };
}

async function getImportsList() {
  await initSchema();
  const branchId = await resolveBranchId();
  return await all('SELECT * FROM imports WHERE branch_id = ? ORDER BY id ASC', [branchId]);
}

async function createImport(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const shpNum = data.shipment_number
    ? await resolveUniqueCodeInBranch('imports', 'shipment_number', data.shipment_number, branchId, 'SHP')
    : await generateNextNumber('SHP', 'imports', 'shipment_number', branchId);
  const goodsCost = Number(data.goods_cost || 0);
  const shipCost = Number(data.shipping_customs_cost || 0);
  const totalCost = Number(data.total_cost || (goodsCost + shipCost));

  const res = await run(
    'INSERT INTO imports (branch_id, shipment_number, supplier_name, item_description, quantity, goods_cost, shipping_customs_cost, total_cost, arrival_date, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      branchId,
      shpNum,
      data.supplier_name,
      data.item_description || '',
      Number(data.quantity || 1),
      goodsCost,
      shipCost,
      totalCost,
      data.arrival_date || '',
      data.status || 'in_transit',
      data.notes || ''
    ]
  );
  return { id: res.lastInsertRowid, branch_id: branchId, shipment_number: shpNum, ...data };
}

async function deleteImport(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('DELETE FROM imports WHERE id = ? AND branch_id = ?', [id, branchId]);
  return { success: true };
}

async function getProfitLossStatement(options = {}) {
  await initSchema();
  const scope = getContextScope(options?.scope);

  if (scope === 'all') {
    const branches = await getBranches(true);
    const branchesComparison = [];
    let totalRevenues = 0;
    let totalSalesChannels = 0;
    let totalExtraRevenues = 0;
    let totalCostOfGoods = 0;
    let totalGrossProfit = 0;
    let totalInternalExp = 0;
    let totalFixedExp = 0;
    let totalEmployeeExp = 0;
    let totalOtherExp = 0;
    let totalOperatingExp = 0;
    let totalNetProfit = 0;
    let totalItemsCount = 0;

    for (const b of branches) {
      const pl = await runWithBranchContext(b.id, 'branch', () => getProfitLossStatement({ scope: 'branch', branchId: b.id }));
      totalRevenues += Number(pl.total_revenues || 0);
      totalSalesChannels += Number(pl.breakdown?.sales_channels || 0);
      totalExtraRevenues += Number(pl.breakdown?.extra_revenues || 0);
      totalCostOfGoods += Number(pl.cost_of_goods || 0);
      totalGrossProfit += Number(pl.gross_profit || 0);
      totalInternalExp += Number(pl.breakdown?.internal_expenses || 0);
      totalFixedExp += Number(pl.breakdown?.fixed_expenses || 0);
      totalEmployeeExp += Number(pl.breakdown?.employee_expenses || 0);
      totalOtherExp += Number(pl.breakdown?.other_expenses || 0);
      totalOperatingExp += Number(pl.operating_expenses || 0);
      totalNetProfit += Number(pl.net_profit || 0);
      totalItemsCount += Number(pl.items_count || 0);

      branchesComparison.push({
        branch_id: b.id,
        branch_code: b.code,
        branch_name: b.name,
        is_active: b.is_active,
        is_default: b.is_default,
        total_revenues: pl.total_revenues,
        items_count: pl.items_count || 0,
        cost_of_goods: pl.cost_of_goods,
        gross_profit: pl.gross_profit,
        internal_expenses: pl.breakdown?.internal_expenses || 0,
        fixed_expenses: pl.breakdown?.fixed_expenses || 0,
        employee_expenses: pl.breakdown?.employee_expenses || 0,
        operating_expenses: pl.operating_expenses,
        net_profit: pl.net_profit,
        net_profit_margin: pl.net_profit_margin
      });
    }

    const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
    const revR = r2(totalRevenues);
    const netR = r2(totalNetProfit);
    const netMargin = revR > 0 ? Math.round((netR / revR) * 100 * 10) / 10 : 0;

    return {
      scope: 'all',
      branch_id: null,
      items_count: totalItemsCount,
      total_revenues: revR,
      cost_of_goods: r2(totalCostOfGoods),
      gross_profit: r2(totalGrossProfit),
      gross_margin_percent: 40,
      operating_expenses: r2(totalOperatingExp),
      net_profit: netR,
      profit_margin: 40,
      net_profit_margin: netMargin,
      profit_margin_percent: netMargin,
      breakdown: {
        sales_channels: r2(totalSalesChannels),
        extra_revenues: r2(totalExtraRevenues),
        cash_purchases: r2(totalCostOfGoods),
        actual_cash_purchases: 0,
        internal_expenses: r2(totalInternalExp),
        fixed_expenses: r2(totalFixedExp),
        employee_expenses: r2(totalEmployeeExp),
        other_expenses: r2(totalOtherExp)
      },
      branches_comparison: branchesComparison
    };
  }

  const branchId = await resolveBranchId(options?.branchId);
  const sales = await getSalesSummary({ scope: 'branch', branchId });
  const totalRevenues = Number(sales.totals.grand_total || 0);
  const itemsCount = Number(sales.totals.items_count || 0);

  const salesCash = Number(sales.totals.cash || 0);
  const salesDelivery = Number(sales.totals.delivery || 0);
  const salesVisa = Number(sales.totals.visa || 0);
  const salesIttihad = Number(sales.totals.ittihad || 0);
  const salesIttihadQr = Number(sales.totals.ittihad_qr || 0);
  const salesCliq = Number(sales.totals.cliq || 0);
  const salesOther = Number(sales.totals.other || 0);
  const salesChannels = salesCash + salesDelivery + salesVisa + salesIttihad + salesIttihadQr + salesCliq + salesOther;
  const extraRevenues = 0;

  // احتساب مجمل الربح على نسبة 40% وتكلفة البضاعة المباعة على نسبة 60%
  const grossProfitMarginRate = 0.40;
  const grossProfit = Math.round(totalRevenues * grossProfitMarginRate * 100) / 100;
  const costOfGoods = Math.round(totalRevenues * (1 - grossProfitMarginRate) * 100) / 100;

  const exp = await getExpensesSummary({ scope: 'branch', branchId });
  const internalExp = Number(exp.totals.internal_expenses || 0);
  const fixedExp = Number(exp.totals.fixed_expenses || 0);
  const purchasesExp = Number(exp.totals.cash_purchases || 0);

  const emps = await getEmployeesList();
  let employeeExp = 0;
  for (const e of emps) {
    employeeExp += Number(e.total_advances || e.salary || 0);
  }

  const otherExp = 0;
  const operatingExpenses = Math.round((internalExp + employeeExp + otherExp) * 100) / 100;

  // صافي الربح = مجمل الربح (40%) - المصاريف التشغيلية
  const netProfit = Math.round((grossProfit - operatingExpenses) * 100) / 100;
  const netProfitMarginPercent = totalRevenues > 0
    ? Math.round((netProfit / totalRevenues) * 100 * 10) / 10
    : 0;

  return {
    scope: 'branch',
    branch_id: branchId,
    items_count: itemsCount,
    total_revenues: Math.round(totalRevenues * 100) / 100,
    cost_of_goods: costOfGoods,
    gross_profit: grossProfit,
    gross_margin_percent: 40,
    operating_expenses: operatingExpenses,
    net_profit: netProfit,
    profit_margin: 40,
    net_profit_margin: netProfitMarginPercent,
    profit_margin_percent: netProfitMarginPercent,
    breakdown: {
      sales_channels: Math.round(salesChannels * 100) / 100,
      extra_revenues: Math.round(extraRevenues * 100) / 100,
      cash_purchases: costOfGoods,
      actual_cash_purchases: Math.round(purchasesExp * 100) / 100,
      internal_expenses: Math.round(internalExp * 100) / 100,
      fixed_expenses: Math.round(fixedExp * 100) / 100,
      employee_expenses: Math.round(employeeExp * 100) / 100,
      other_expenses: Math.round(otherExp * 100) / 100
    },
    branches_comparison: []
  };
}

// ============================================================================
// High-Performance Compressed Media Assets Engine (Clothes Store ERP)
// ============================================================================
let mediaTableReady = false;
async function ensureMediaTable() {
  if (mediaTableReady) return;
  await exec(`
    CREATE TABLE IF NOT EXISTS media_assets (
      id SERIAL PRIMARY KEY,
      entity_type TEXT NOT NULL DEFAULT 'product',
      entity_id TEXT DEFAULT '',
      title TEXT DEFAULT '',
      mime_type TEXT DEFAULT 'image/webp',
      original_size INTEGER DEFAULT 0,
      compressed_size INTEGER DEFAULT 0,
      compression_ratio REAL DEFAULT 0,
      width INTEGER DEFAULT 0,
      height INTEGER DEFAULT 0,
      thumb_data TEXT DEFAULT '',
      image_data TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_media_entity ON media_assets (entity_type, entity_id);
  `);
  mediaTableReady = true;
}

async function saveMediaAsset(data) {
  await initSchema();
  await ensureMediaTable();
  const branchId = await resolveBranchId();
  const imageData = String(data.image_data || '');
  if (!imageData.startsWith('data:image/')) {
    throw new Error('صيغة الصورة غير صالحة؛ يجب أن تكون مضغوطة بصيغة WebP/JPEG');
  }

  // Approximate byte size from base64 payload
  const base64Part = imageData.split(',')[1] || '';
  const actualBytes = Math.round((base64Part.length * 3) / 4);
  if (actualBytes > 450 * 1024) {
    throw new Error('حجم الصورة يتجاوز الحد المسموح بعد الضغط (450KB). يرجى استخدام محرك الضغط المدمج.');
  }

  const origSize = Number(data.original_size || actualBytes);
  const compSize = Number(data.compressed_size || actualBytes);
  const ratio = origSize > 0 ? Math.round((1 - compSize / origSize) * 1000) / 10 : 0;

  const info = await run(`
    INSERT INTO media_assets (
      branch_id, entity_type, entity_id, title, mime_type,
      original_size, compressed_size, compression_ratio,
      width, height, thumb_data, image_data
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    branchId,
    String(data.entity_type || 'product'),
    String(data.entity_id || ''),
    String(data.title || ''),
    String(data.mime_type || 'image/webp'),
    origSize,
    compSize,
    ratio,
    Number(data.width || 0),
    Number(data.height || 0),
    String(data.thumb_data || ''),
    imageData
  ]);

  return {
    id: info.lastInsertRowid,
    branch_id: branchId,
    entity_type: data.entity_type || 'product',
    entity_id: data.entity_id || '',
    title: data.title || '',
    mime_type: data.mime_type || 'image/webp',
    original_size: origSize,
    compressed_size: compSize,
    compression_ratio: ratio,
    width: Number(data.width || 0),
    height: Number(data.height || 0),
    thumb_data: data.thumb_data || ''
  };
}

// Fast list query: omits full `image_data` column to keep bandwidth & RAM minimal
async function getMediaAssetsList({ entity_type, entity_id, limit = 100 } = {}) {
  await initSchema();
  await ensureMediaTable();
  const branchId = await resolveBranchId();
  const clauses = ['branch_id = ?'];
  const params = [branchId];
  if (entity_type) {
    clauses.push('entity_type = ?');
    params.push(String(entity_type));
  }
  if (entity_id !== undefined && entity_id !== null && entity_id !== '') {
    clauses.push('entity_id = ?');
    params.push(String(entity_id));
  }
  const whereSql = `WHERE ${clauses.join(' AND ')}`;
  params.push(Math.min(Number(limit) || 100, 500));

  return await all(`
    SELECT
      id, branch_id, entity_type, entity_id, title, mime_type,
      original_size, compressed_size, compression_ratio,
      width, height, thumb_data, created_at
    FROM media_assets
    ${whereSql}
    ORDER BY id DESC
    LIMIT ?
  `, params);
}

async function getMediaAssetById(id) {
  await ensureMediaTable();
  return await get('SELECT * FROM media_assets WHERE id = ?', [Number(id)]);
}

async function deleteMediaAsset(id) {
  await ensureMediaTable();
  const branchId = await resolveBranchId();
  await run('DELETE FROM media_assets WHERE id = ? AND branch_id = ?', [Number(id), branchId]);
  return { deleted: true, id: Number(id) };
}

async function getMediaStorageStats() {
  await initSchema();
  await ensureMediaTable();
  const branchId = await resolveBranchId();
  const row = await get(`
    SELECT
      COUNT(*) as total_images,
      COALESCE(SUM(original_size), 0) as total_original_bytes,
      COALESCE(SUM(compressed_size), 0) as total_compressed_bytes,
      COALESCE(AVG(compression_ratio), 0) as avg_saving_percent
    FROM media_assets
    WHERE branch_id = ?
  `, [branchId]);
  return {
    total_images: Number(row?.total_images || 0),
    total_original_bytes: Number(row?.total_original_bytes || 0),
    total_compressed_bytes: Number(row?.total_compressed_bytes || 0),
    avg_saving_percent: Math.round(Number(row?.avg_saving_percent || 0) * 10) / 10
  };
}

// ----------------------------------------------------
// App Settings (إعدادات المصاريف التشغيلية والثابتة - معزولة لكل فرع)
// ----------------------------------------------------
let settingsTableReady = false;
async function ensureSettingsTable() {
  if (settingsTableReady) return;
  await initSchema();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  settingsTableReady = true;
}

async function getExpenseDefinitions(explicitBranchId = null) {
  await ensureSettingsTable();
  const branchId = await resolveBranchId(explicitBranchId);
  const defBranchId = await getDefaultBranchId();
  let row = await get('SELECT setting_value FROM app_settings WHERE setting_key = ?', [`expense_definitions:branch:${branchId}`]);
  if ((!row || !row.setting_value) && branchId === defBranchId) {
    row = await get('SELECT setting_value FROM app_settings WHERE setting_key = ?', ['expense_definitions']);
  }
  if (!row || !row.setting_value) {
    return { operational: [], fixed: [], paymentChannels: [], employees: [], suppliers: [] };
  }
  try {
    const parsed = JSON.parse(row.setting_value);
    return {
      operational: Array.isArray(parsed.operational) ? parsed.operational : [],
      fixed: Array.isArray(parsed.fixed) ? parsed.fixed : [],
      paymentChannels: Array.isArray(parsed.paymentChannels) ? parsed.paymentChannels : [],
      employees: Array.isArray(parsed.employees) ? parsed.employees : [],
      suppliers: Array.isArray(parsed.suppliers) ? parsed.suppliers : []
    };
  } catch (e) {
    return { operational: [], fixed: [], paymentChannels: [], employees: [], suppliers: [] };
  }
}

async function saveExpenseDefinitions(data = {}, explicitBranchId = null) {
  await ensureSettingsTable();
  const branchId = await resolveBranchId(explicitBranchId);
  const defBranchId = await getDefaultBranchId();
  const payload = {
    operational: Array.isArray(data.operational) ? data.operational : [],
    fixed: Array.isArray(data.fixed) ? data.fixed : [],
    paymentChannels: Array.isArray(data.paymentChannels) ? data.paymentChannels : [],
    employees: Array.isArray(data.employees) ? data.employees : [],
    suppliers: Array.isArray(data.suppliers) ? data.suppliers : []
  };
  const jsonStr = JSON.stringify(payload);
  await pool.query(`
    INSERT INTO app_settings (setting_key, setting_value, updated_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP)
    ON CONFLICT (setting_key) DO UPDATE SET
      setting_value = EXCLUDED.setting_value,
      updated_at = CURRENT_TIMESTAMP
  `, [`expense_definitions:branch:${branchId}`, jsonStr]);

  if (branchId === defBranchId) {
    await pool.query(`
      INSERT INTO app_settings (setting_key, setting_value, updated_at)
      VALUES ('expense_definitions', $1, CURRENT_TIMESTAMP)
      ON CONFLICT (setting_key) DO UPDATE SET
        setting_value = EXCLUDED.setting_value,
        updated_at = CURRENT_TIMESTAMP
    `, [jsonStr]);
  }
  return { success: true, branch_id: branchId, ...payload };
}

async function getCustomSalesFieldNames(explicitBranchId = null) {
  await ensureSettingsTable();
  const branchId = await resolveBranchId(explicitBranchId);
  const row = await get('SELECT setting_value FROM app_settings WHERE setting_key = ?', [`custom_sales_field_names:branch:${branchId}`]);
  if (!row || !row.setting_value) return {};
  try {
    const parsed = JSON.parse(row.setting_value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveCustomSalesFieldNames(data = {}, explicitBranchId = null) {
  await ensureSettingsTable();
  const branchId = await resolveBranchId(explicitBranchId);
  const clean = data && typeof data === 'object' ? data : {};
  await pool.query(`
    INSERT INTO app_settings (setting_key, setting_value, updated_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP)
    ON CONFLICT (setting_key) DO UPDATE SET
      setting_value = EXCLUDED.setting_value,
      updated_at = CURRENT_TIMESTAMP
  `, [`custom_sales_field_names:branch:${branchId}`, JSON.stringify(clean)]);
  return { success: true, branch_id: branchId, names: clean };
}

async function getCompanySettings() {
  await ensureSettingsTable();
  const [compRes, attRes] = await Promise.all([
    pool.query('SELECT setting_value, updated_at FROM app_settings WHERE setting_key = $1', ['company_system_settings']),
    pool.query('SELECT setting_value FROM app_settings WHERE setting_key = $1', ['attendance_qr_settings'])
  ]);
  const compRow = compRes.rows[0] || null;
  const attRow = attRes.rows[0] || null;

  let parsed: any = {};
  if (compRow?.setting_value) {
    try {
      parsed = JSON.parse(compRow.setting_value) || {};
    } catch {
      parsed = {};
    }
  } else if (attRow?.setting_value) {
    try {
      const attParsed = JSON.parse(attRow.setting_value);
      if (attParsed?.shop_name) parsed.company_name = attParsed.shop_name;
    } catch {}
  }

  return normalizeCompanySettings({
    ...parsed,
    updated_at: compRow?.updated_at ? String(compRow.updated_at) : undefined
  });
}

async function saveCompanySettings(data: any = {}) {
  await ensureSettingsTable();
  const current = await getCompanySettings();
  const next = normalizeCompanySettings({
    company_name: data?.company_name !== undefined ? data.company_name : current.company_name,
    currency: data?.currency !== undefined ? data.currency : current.currency,
    currency_code: data?.currency_code !== undefined ? data.currency_code : undefined
  });

  await pool.query(`
    INSERT INTO app_settings (setting_key, setting_value, updated_at)
    VALUES ('company_system_settings', $1, CURRENT_TIMESTAMP)
    ON CONFLICT (setting_key) DO UPDATE SET
      setting_value = EXCLUDED.setting_value,
      updated_at = CURRENT_TIMESTAMP
  `, [JSON.stringify({
    company_name: next.company_name,
    currency: next.currency,
    currency_code: next.currency_code,
    currency_symbol: next.currency_symbol,
    currency_name_ar: next.currency_name_ar,
    currency_with_bi_ar: next.currency_with_bi_ar
  })]);

  // Keep Attendance QR shop_name synchronized automatically with company_name
  try {
    const attRes = await pool.query('SELECT setting_value FROM app_settings WHERE setting_key = $1', ['attendance_qr_settings']);
    const attRow = attRes.rows[0] || null;
    let attObj: any = {
      terminal_pin: '1234',
      qr_refresh_seconds: 8,
      qr_token_ttl_seconds: 22,
      lunch_free_minutes: 30,
      early_checkin_grace_minutes: 0,
      auto_sync_to_erp_attendance: true,
      shop_name: next.company_name
    };
    if (attRow?.setting_value) {
      try {
        attObj = { ...attObj, ...JSON.parse(attRow.setting_value), shop_name: next.company_name };
      } catch {}
    }
    await pool.query(`
      INSERT INTO app_settings (setting_key, setting_value, updated_at)
      VALUES ('attendance_qr_settings', $1, CURRENT_TIMESTAMP)
      ON CONFLICT (setting_key) DO UPDATE SET
        setting_value = EXCLUDED.setting_value,
        updated_at = CURRENT_TIMESTAMP
    `, [JSON.stringify(attObj)]);
  } catch (syncErr) {
    console.warn('Attendance shop_name sync warning:', syncErr?.message || syncErr);
  }

  return { success: true, settings: next };
}

// Auto Initialize Schema immediately
initSchema().catch(err => {
  console.error('Initial Supabase schema setup warning:', err.message);
});


// ----------------------------------------------------
// Cash Custody Opening Balance (رصيد افتتاحي عهدة الكاش)
// ----------------------------------------------------
async function getCashCustodyOpeningBalance(explicitBranchId = null) {
  await ensureSettingsTable();
  const branchId = await resolveBranchId(explicitBranchId);
  const row = await get(
    'SELECT setting_value, updated_at FROM app_settings WHERE setting_key = ?',
    [`cash_custody_opening:branch:${branchId}`]
  );
  let amount = 0;
  if (row && row.setting_value !== undefined && row.setting_value !== null) {
    try {
      const parsed = JSON.parse(row.setting_value);
      const rawAmt = typeof parsed === 'object' && parsed !== null ? parsed.amount : parsed;
      const n = Number(rawAmt);
      if (Number.isFinite(n) && n >= 0) {
        amount = Math.round(n * 100) / 100;
      }
    } catch {
      const n = Number(row.setting_value);
      if (Number.isFinite(n) && n >= 0) {
        amount = Math.round(n * 100) / 100;
      }
    }
  }
  return {
    branch_id: branchId,
    amount,
    updated_at: row?.updated_at ? String(row.updated_at) : null
  };
}

async function saveCashCustodyOpeningBalance(amountVal: any = 0, explicitBranchId = null) {
  await ensureSettingsTable();
  const branchId = await resolveBranchId(explicitBranchId);
  const parsed = Number(amountVal);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error('يرجى إدخال قيمة صحيحة غير سالبة لرصيد افتتاحي عهدة الكاش');
  }
  const amount = Math.round(parsed * 100) / 100;
  await pool.query(`
    INSERT INTO app_settings (setting_key, setting_value, updated_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP)
    ON CONFLICT (setting_key) DO UPDATE SET
      setting_value = EXCLUDED.setting_value,
      updated_at = CURRENT_TIMESTAMP
  `, [`cash_custody_opening:branch:${branchId}`, JSON.stringify({ amount })]);
  return { success: true, branch_id: branchId, amount };
}

// ----------------------------------------------------
// Cash Opening Movements (رصيد وحركات الصندوق الافتتاحي)
// ----------------------------------------------------
async function getCashOpeningSummary() {
  await initSchema();
  const branchId = await resolveBranchId();
  const row = await get(`
    SELECT
      COALESCE(SUM(credit), 0) as total_credit,
      COALESCE(SUM(debit), 0) as total_debit,
      COALESCE(SUM(credit - debit), 0) as net_balance,
      COUNT(*) as count
    FROM cash_opening_movements
    WHERE branch_id = ?
  `, [branchId]);
  return {
    total_credit: Math.round(Number(row?.total_credit || 0) * 100) / 100,
    total_debit: Math.round(Number(row?.total_debit || 0) * 100) / 100,
    net_balance: Math.round(Number(row?.net_balance || 0) * 100) / 100,
    count: parseInt(row?.count || 0, 10)
  };
}

async function getCashOpeningMovements() {
  await initSchema();
  const branchId = await resolveBranchId();
  const rows = await all('SELECT * FROM cash_opening_movements WHERE branch_id = ? ORDER BY movement_date ASC, id ASC', [branchId]);
  let running = 0;
  return rows.map(r => {
    const c = Number(r.credit || 0);
    const d = Number(r.debit || 0);
    running = Math.round((running + c - d) * 100) / 100;
    return {
      id: r.id,
      branch_id: r.branch_id,
      movement_date: r.movement_date,
      description: r.description || '',
      credit: c,
      debit: d,
      balance_after: running,
      created_at: r.created_at
    };
  });
}

async function addCashOpeningMovement(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const dateStr = data.date || data.movement_date || new Date().toISOString().split('T')[0];
  let credit = Number(data.credit || 0);
  let debit = Number(data.debit || 0);
  const initialBal = Number(data.initial_balance || 0);
  let desc = String(data.description || '').trim();

  if (initialBal > 0 && credit === 0 && debit === 0) {
    credit = initialBal;
    if (!desc) desc = 'رصيد الصندوق الافتتاحي';
  } else if (!desc) {
    desc = credit > 0 ? 'إضافة إلى الصندوق (دائن)' : 'صرف من الصندوق (مدين)';
  }

  const prevSummary = await getCashOpeningSummary();
  const newBalance = Math.round((prevSummary.net_balance + credit - debit) * 100) / 100;

  const res = await run(
    'INSERT INTO cash_opening_movements (branch_id, movement_date, description, credit, debit, balance_after) VALUES (?, ?, ?, ?, ?, ?)',
    [branchId, dateStr, desc, credit, debit, newBalance]
  );

  const summary = await getCashOpeningSummary();
  return {
    success: true,
    movement: {
      id: res.lastInsertRowid,
      branch_id: branchId,
      movement_date: dateStr,
      description: desc,
      credit,
      debit,
      balance_after: newBalance
    },
    summary
  };
}

async function deleteCashOpeningMovement(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('DELETE FROM cash_opening_movements WHERE id = ? AND branch_id = ?', [id, branchId]);
  const movements = await getCashOpeningMovements();
  for (const m of movements) {
    await run('UPDATE cash_opening_movements SET balance_after = ? WHERE id = ? AND branch_id = ?', [m.balance_after, m.id, branchId]);
  }
  const summary = await getCashOpeningSummary();
  return { success: true, summary };
}

// ----------------------------------------------------
// Extra Revenue Opening Movements (رصيد وحركات إيرادات أخرى)
// ----------------------------------------------------
async function getExtraRevenueOpeningSummary() {
  await initSchema();
  const branchId = await resolveBranchId();
  const row = await get(`
    SELECT
      COALESCE(SUM(credit), 0) as total_credit,
      COALESCE(SUM(debit), 0) as total_debit,
      COALESCE(SUM(credit - debit), 0) as net_balance,
      COUNT(*) as count
    FROM extra_revenue_opening_movements
    WHERE branch_id = ?
  `, [branchId]);
  return {
    total_credit: Math.round(Number(row?.total_credit || 0) * 100) / 100,
    total_debit: Math.round(Number(row?.total_debit || 0) * 100) / 100,
    net_balance: Math.round(Number(row?.net_balance || 0) * 100) / 100,
    count: parseInt(row?.count || 0, 10)
  };
}

async function getExtraRevenueOpeningMovements(includeDaily = true) {
  await initSchema();
  const branchId = await resolveBranchId();
  const directMovements = await all('SELECT * FROM extra_revenue_opening_movements WHERE branch_id = ? ORDER BY movement_date ASC, id ASC', [branchId]);

  const allMovements = directMovements.map(r => ({
    id: r.id,
    source: 'settings',
    movement_date: r.movement_date,
    day_name: getArabicDayName(r.movement_date),
    description: r.description || '',
    credit: Number(r.credit || 0),
    debit: Number(r.debit || 0),
    balance_after: 0,
    created_at: r.created_at
  }));

  if (includeDaily) {
    try {
      const dailyItems = await all(`
        SELECT
          i.id as item_id,
          s.sheet_date,
          s.day_name,
          COALESCE(i.col1, '') as desc,
          COALESCE(i.amount1, 0) as credit_amount,
          COALESCE(i.amount2, 0) as debit_amount,
          i.created_at
        FROM daily_sheet_items i
        JOIN daily_sheets s ON s.id = i.sheet_id
        WHERE s.branch_id = ?
          AND i.category IN ('extra_revenue', 'extra_revenues')
          AND (COALESCE(i.amount1, 0) > 0 OR COALESCE(i.amount2, 0) > 0)
        ORDER BY s.sheet_date ASC, i.id ASC
      `, [branchId]);

      dailyItems.forEach(item => {
        const creditAmt = Number(item.credit_amount || 0);
        const debitAmt = Number(item.debit_amount || 0);
        const defaultLabel = debitAmt > 0 && creditAmt === 0 ? 'خصم / مدين إيرادات أخرى' : 'إيرادات أخرى';
        allMovements.push({
          id: 'daily_' + item.item_id,
          source: 'daily_sheet',
          movement_date: item.sheet_date,
          day_name: item.day_name || getArabicDayName(item.sheet_date),
          description: (item.desc ? item.desc : defaultLabel) + ' (يومية ' + item.sheet_date + ')',
          credit: creditAmt,
          debit: debitAmt,
          balance_after: 0,
          created_at: item.created_at
        });
      });
    } catch (e) {
      console.warn('Warning loading daily extra revenue items:', e.message);
    }
  }

  allMovements.sort((a, b) => {
    const cmp = String(a.movement_date || '').localeCompare(String(b.movement_date || ''));
    if (cmp !== 0) return cmp;
    if (a.source !== b.source) return a.source === 'settings' ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });

  let running = 0;
  return allMovements.map(m => {
    running = Math.round((running + m.credit - m.debit) * 100) / 100;
    return {
      ...m,
      balance_after: running
    };
  });
}

async function addExtraRevenueOpeningMovement(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const dateStr = data.date || data.movement_date || new Date().toISOString().split('T')[0];
  let credit = Number(data.credit || 0);
  let debit = Number(data.debit || 0);
  const initialBal = Number(data.initial_balance || 0);
  let desc = String(data.description || '').trim();

  if (initialBal > 0 && credit === 0 && debit === 0) {
    credit = initialBal;
    if (!desc) desc = 'رصيد إيرادات أخرى الافتتاحي';
  } else if (!desc) {
    desc = credit > 0 ? 'إضافة رصيد إيرادات أخرى (دائن)' : 'صرف/خصم من رصيد إيرادات أخرى (مدين)';
  }

  const prevSummary = await getExtraRevenueOpeningSummary();
  const newBalance = Math.round((prevSummary.net_balance + credit - debit) * 100) / 100;

  const res = await run(
    'INSERT INTO extra_revenue_opening_movements (branch_id, movement_date, description, credit, debit, balance_after) VALUES (?, ?, ?, ?, ?, ?)',
    [branchId, dateStr, desc, credit, debit, newBalance]
  );

  const summary = await getExtraRevenueOpeningSummary();
  return {
    success: true,
    movement: {
      id: res.lastInsertRowid,
      branch_id: branchId,
      movement_date: dateStr,
      description: desc,
      credit,
      debit,
      balance_after: newBalance
    },
    summary
  };
}

async function deleteExtraRevenueOpeningMovement(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('DELETE FROM extra_revenue_opening_movements WHERE id = ? AND branch_id = ?', [id, branchId]);
  const summary = await getExtraRevenueOpeningSummary();
  return { success: true, summary };
}

// ----------------------------------------------------
// Banks Module (إدارة البنوك والحسابات البنكية وحركات دائن/مدين)
// ----------------------------------------------------
const BANK_LINKED_FIELDS = {
  deposit_personal: { col: 'deposit_personal', dateCol: 'deposit_personal_date', label: 'إيداع الحساب الشخصي' },
  deposit_business: { col: 'deposit_business', dateCol: 'deposit_business_date', label: 'إيداع حساب المؤسسة' },
  deposit_owner_hand: { col: 'deposit_owner_hand', dateCol: 'deposit_owner_hand_date', label: 'تسليم المالك باليد' },
  sales_visa: { col: 'sales_visa', dateCol: '', label: 'مبيعات فيزا / NETWORK' },
  sales_ittihad: { col: 'sales_ittihad', dateCol: '', label: 'مبيعات فيزا / الاتحاد' },
  sales_ittihad_qr: { col: 'sales_ittihad_qr', dateCol: '', label: 'مبيعات الاتحاد / QR' },
  sales_cliq: { col: 'sales_cliq', dateCol: '', label: 'مبيعات كليك' }
};

function getArabicDayName(dateStr) {
  if (!dateStr) return '';
  const dayNames = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const parts = String(dateStr).split('-');
  if (parts.length === 3) {
    const dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
    if (!isNaN(dt.getTime())) return dayNames[dt.getDay()];
  }
  const dt = new Date(dateStr);
  return !isNaN(dt.getTime()) ? dayNames[dt.getDay()] : '';
}

function normalizeArabicText(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function matchBankDebitToExpense(debitDesc, expenseDefs, explicitType = '', explicitCategory = '') {
  const cleanExplicitType = String(explicitType || '').trim();
  const cleanExplicitCat = String(explicitCategory || '').trim();
  if ((cleanExplicitType === 'fixed' || cleanExplicitType === 'operational') && cleanExplicitCat) {
    return {
      matched: true,
      expense_type: cleanExplicitType,
      category_name: cleanExplicitCat,
      match_mode: 'manual'
    };
  }

  const normDesc = normalizeArabicText(debitDesc);
  if (!normDesc || normDesc.length < 2) {
    return { matched: false, expense_type: '', category_name: '', match_mode: 'none' };
  }

  const candidates = [];
  const collect = (arr, type) => {
    (Array.isArray(arr) ? arr : []).forEach(item => {
      if (typeof item === 'object' && item !== null) {
        const mainCat = String(item.mainCategory || '').trim();
        if (mainCat && mainCat.length >= 2) {
          candidates.push({ type, label: mainCat, norm: normalizeArabicText(mainCat) });
        }
        const descSingle = String(item.description || '').trim();
        if (descSingle && descSingle.length >= 2) {
          candidates.push({ type, label: mainCat || descSingle, norm: normalizeArabicText(descSingle) });
        }
        if (Array.isArray(item.descriptions)) {
          item.descriptions.forEach(d => {
            const dClean = String(d || '').trim();
            if (dClean && dClean.length >= 2) {
              candidates.push({ type, label: mainCat || dClean, norm: normalizeArabicText(dClean) });
            }
          });
        }
      } else {
        const s = String(item || '').trim();
        if (s && s.length >= 2) {
          candidates.push({ type, label: s, norm: normalizeArabicText(s) });
        }
      }
    });
  };

  collect(expenseDefs?.fixed, 'fixed');
  collect(expenseDefs?.operational, 'operational');

  // Sort by longest candidate first for highest specificity
  candidates.sort((a, b) => b.norm.length - a.norm.length);

  for (const cand of candidates) {
    if (!cand.norm) continue;
    if (normDesc === cand.norm || normDesc.includes(cand.norm) || (cand.norm.includes(normDesc) && normDesc.length >= 4)) {
      return {
        matched: true,
        expense_type: cand.type,
        category_name: cand.label,
        match_mode: 'auto'
      };
    }
  }

  return { matched: false, expense_type: '', category_name: '', match_mode: 'none' };
}

async function ensureDefaultBankAccounts(explicitBranchId = null) {
  try {
    const branchId = await resolveBranchId(explicitBranchId);
    const row = await get('SELECT COUNT(*) as count FROM bank_accounts WHERE branch_id = ?', [branchId]);
    if (row && parseInt(row.count, 10) > 0) return;
    await run(
      'INSERT INTO bank_accounts (branch_id, name, bank_name, account_number, opening_balance, linked_deposit_field, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [branchId, 'الحساب الشخصي', 'الحساب الشخصي', '', 0, 'deposit_personal', 'مرتبط تلقائياً بإيداعات الحساب الشخصي في دفتر اليومية']
    );
    await run(
      'INSERT INTO bank_accounts (branch_id, name, bank_name, account_number, opening_balance, linked_deposit_field, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [branchId, 'حساب المؤسسة', 'حساب المؤسسة', '', 0, 'deposit_business', 'مرتبط تلقائياً بإيداعات حساب المؤسسة في دفتر اليومية']
    );
  } catch (err) {
    console.warn('Bank accounts default seed note:', err.message);
  }
}

function resolveBankDepositAccount(col3, col1, branchAccounts) {
  const list = Array.isArray(branchAccounts) ? branchAccounts : [];
  if (list.length === 0) return null;

  const key = String(col3 || '').trim();
  const label = String(col1 || '').trim();

  if (key.startsWith('bank:')) {
    const idNum = parseInt(key.slice(5), 10);
    if (Number.isInteger(idNum) && idNum > 0) {
      const byId = list.find(b => Number(b.id) === idNum);
      if (byId) return byId;
    }
  }

  if (key === 'owner_hand' || key === 'deposit_owner_hand') {
    const byOwner = list.find(b => String(b.linked_deposit_field || '').trim() === 'deposit_owner_hand');
    if (byOwner) return byOwner;
    return null;
  }

  if (key === 'deposit_personal' || key === 'deposit_business') {
    const byLink = list.find(b => String(b.linked_deposit_field || '').trim() === key);
    if (byLink) return byLink;
  }

  if (label) {
    const exact = list.find(b => String(b.name || '').trim() === label);
    if (exact) return exact;
    const normLabel = normalizeArabicText(label);
    if (normLabel) {
      const byNorm = list.find(b => normalizeArabicText(b.name || '') === normLabel);
      if (byNorm) return byNorm;
    }
  }

  return null;
}

async function syncExistingDailyBankDeposits() {
  try {
    const pendingRows = await all(`
      SELECT
        i.id as item_id,
        i.sheet_id,
        i.col1,
        i.col2,
        i.col3,
        i.amount1 as amount,
        s.branch_id,
        s.sheet_date,
        s.day_name
      FROM daily_sheet_items i
      INNER JOIN daily_sheets s ON s.id = i.sheet_id
      LEFT JOIN bank_transactions bt ON bt.daily_item_id = i.id
      WHERE i.category IN ('bank_deposit', 'bank_deposits')
        AND COALESCE(i.amount1, 0) > 0
        AND bt.id IS NULL
      ORDER BY s.sheet_date ASC, i.id ASC
    `);
    if (!pendingRows || pendingRows.length === 0) return;

    const accountsByBranch = new Map();
    for (const row of pendingRows) {
      const bId = Number(row.branch_id || 0);
      if (!accountsByBranch.has(bId)) {
        const list = await all('SELECT id, name, linked_deposit_field FROM bank_accounts WHERE branch_id = ? ORDER BY id ASC', [bId]);
        accountsByBranch.set(bId, list);
      }
      const targetBank = resolveBankDepositAccount(row.col3, row.col1, accountsByBranch.get(bId));
      if (!targetBank) continue;

      const amt = Math.round(Number(row.amount || 0) * 100) / 100;
      const effDate = String(row.col2 || '').trim() || String(row.sheet_date || '').trim();
      const dayName = getArabicDayName(effDate) || row.day_name || '';
      const creditDesc = effDate === String(row.sheet_date || '').trim()
        ? `إيداع بنكي (${targetBank.name}) من دفتر اليومية — يومية ${row.sheet_date}${dayName ? ' (' + dayName + ')' : ''}`
        : `إيداع بنكي (${targetBank.name}) من دفتر اليومية — يومية ${row.sheet_date} (تاريخ الإيداع ${effDate})`;

      await run(
        `INSERT INTO bank_transactions (
          account_id, tx_date, day_name, credit, credit_description,
          debit, debit_description, linked_expense_type, linked_expense_category,
          daily_sheet_id, daily_item_id, source_type
        ) VALUES (?, ?, ?, ?, ?, 0, '', '', '', ?, ?, 'daily_deposit')`,
        [targetBank.id, effDate, dayName, amt, creditDesc, row.sheet_id, row.item_id]
      );
    }
  } catch (err) {
    console.warn('Sync existing daily bank deposits note:', err.message);
  }
}

async function getBankAccountMovements(accountId) {
  await initSchema();
  const branchId = await resolveBranchId();
  const account = await get('SELECT * FROM bank_accounts WHERE id = ? AND branch_id = ?', [Number(accountId), branchId]);
  if (!account) return null;

  const accBranchId = Number(account.branch_id || branchId);
  const [storedTxs, expenseDefs, depositSlipAssets] = await Promise.all([
    all(`
      SELECT bt.*, ds.sheet_date as linked_sheet_date, dsi.col4 as daily_slip_key
      FROM bank_transactions bt
      LEFT JOIN daily_sheets ds ON ds.id = bt.daily_sheet_id
      LEFT JOIN daily_sheet_items dsi ON dsi.id = bt.daily_item_id
      WHERE bt.account_id = ?
      ORDER BY bt.tx_date ASC, bt.id ASC
    `, [account.id]),
    getExpenseDefinitions(accBranchId),
    all(`
      SELECT id, entity_id, title
      FROM media_assets
      WHERE branch_id = ? AND entity_type = 'deposit_slip'
      ORDER BY id DESC
    `, [accBranchId])
  ]);

  const slipMapByEntityId = new Map();
  for (const s of (depositSlipAssets || [])) {
    const eid = String(s.entity_id || '').trim();
    if (eid && !slipMapByEntityId.has(eid)) {
      slipMapByEntityId.set(eid, s);
    }
  }

  const sanitizeSlipKey = (val) => String(val || '').replace(/[^a-zA-Z0-9_:-]/g, '_');
  const resolveDepositSlip = (candidates, defaultEntityId) => {
    for (const cand of candidates) {
      const clean = String(cand || '').trim();
      if (!clean) continue;
      const found = slipMapByEntityId.get(clean);
      if (found) {
        return {
          slip_entity_id: clean,
          has_deposit_slip: true,
          deposit_slip_id: Number(found.id),
          deposit_slip_title: found.title || ''
        };
      }
    }
    return {
      slip_entity_id: defaultEntityId,
      has_deposit_slip: false,
      deposit_slip_id: null,
      deposit_slip_title: ''
    };
  };

  const movements = [];
  const openingBal = Number(account.opening_balance || 0);

  if (openingBal !== 0) {
    movements.push({
      id: 'opening_' + account.id,
      source: 'opening',
      tx_date: '-',
      day_name: 'رصيد افتتاحي',
      credit: openingBal > 0 ? Math.round(openingBal * 100) / 100 : 0,
      credit_description: openingBal > 0 ? 'رصيد افتتاحي للحساب البنكي' : '',
      debit: openingBal < 0 ? Math.round(Math.abs(openingBal) * 100) / 100 : 0,
      debit_description: openingBal < 0 ? 'رصيد افتتاحي مدين للحساب البنكي' : '',
      running_balance: 0,
      matched_expense: false,
      matched_expense_type: '',
      matched_expense_category: '',
      sheet_date: '',
      can_delete: false
    });
  }

  // 1. الحركات المثبّتة في جدول حركات البنك (إيداعات اليومية المثبّتة + الحركات اليدوية)
  const postedDailyItemIds = new Set();
  const dynamicSheetDates = new Set();

  for (const tx of storedTxs) {
    const c = Math.round(Number(tx.credit || 0) * 100) / 100;
    const d = Math.round(Number(tx.debit || 0) * 100) / 100;
    const isPostedDaily = String(tx.source_type || '').trim() === 'daily_deposit' || Boolean(tx.daily_sheet_id);

    if (isPostedDaily) {
      if (tx.daily_item_id) postedDailyItemIds.add(Number(tx.daily_item_id));
      const sheetDate = String(tx.linked_sheet_date || tx.tx_date || '').trim();
      if (sheetDate) dynamicSheetDates.add(sheetDate);
      const customSlipKey = String(tx.daily_slip_key || '').trim();
      const defaultSlipId = `${sheetDate || tx.tx_date}_bank:${account.id}`;
      const slipInfo = c > 0 ? resolveDepositSlip([
        customSlipKey ? `${sheetDate}_${sanitizeSlipKey(customSlipKey)}` : '',
        `${sheetDate}_bank:${account.id}`,
        tx.tx_date && tx.tx_date !== sheetDate ? `${tx.tx_date}_bank:${account.id}` : '',
        account.linked_deposit_field ? `${sheetDate}_${sanitizeSlipKey(account.linked_deposit_field)}` : ''
      ], defaultSlipId) : { slip_entity_id: '', has_deposit_slip: false, deposit_slip_id: null, deposit_slip_title: '' };
      movements.push({
        id: tx.id,
        source: 'daily_deposit',
        tx_date: tx.tx_date,
        day_name: tx.day_name || getArabicDayName(tx.tx_date),
        credit: c,
        credit_description: tx.credit_description || `إيداع بنكي (${account.name}) من دفتر اليومية (يومية ${sheetDate})`,
        debit: d,
        debit_description: tx.debit_description || '',
        running_balance: 0,
        matched_expense: false,
        matched_expense_type: '',
        matched_expense_category: '',
        sheet_date: sheetDate,
        can_delete: false,
        ...slipInfo
      });
    } else {
      const expMatch = d > 0
        ? matchBankDebitToExpense(tx.debit_description || '', expenseDefs, tx.linked_expense_type || '', tx.linked_expense_category || '')
        : { matched: false, expense_type: '', category_name: '', match_mode: 'none' };
      const manualSlipId = `${tx.tx_date}_bank_tx_${tx.id}`;
      const slipInfo = c > 0 ? resolveDepositSlip([
        manualSlipId,
        `bank_tx_${tx.id}`
      ], manualSlipId) : { slip_entity_id: '', has_deposit_slip: false, deposit_slip_id: null, deposit_slip_title: '' };

      movements.push({
        id: tx.id,
        source: 'manual',
        tx_date: tx.tx_date,
        day_name: tx.day_name || getArabicDayName(tx.tx_date),
        credit: c,
        credit_description: tx.credit_description || '',
        debit: d,
        debit_description: tx.debit_description || '',
        running_balance: 0,
        matched_expense: expMatch.matched,
        matched_expense_type: expMatch.expense_type,
        matched_expense_category: expMatch.category_name,
        matched_expense_mode: expMatch.match_mode,
        sheet_date: '',
        can_delete: true,
        ...slipInfo
      });
    }
  }

  // 2. شبكة أمان لأي إيداعات يومية قديمة غير مُرحّلة بعد لجدول bank_transactions (بدون تكرار مطلقاً)
  const isOwnerHandAccount = String(account.linked_deposit_field || '').trim() === 'deposit_owner_hand';
  const dynamicDepositRows = await all(`
    SELECT
      i.id,
      i.col1,
      i.col2,
      i.col3,
      i.col4,
      i.amount1 as amount,
      s.sheet_date,
      s.day_name
    FROM daily_sheet_items i
    INNER JOIN daily_sheets s ON s.id = i.sheet_id
    WHERE s.branch_id = ?
      AND i.category IN ('bank_deposit', 'bank_deposits')
      AND COALESCE(i.amount1, 0) > 0
      AND (
        TRIM(COALESCE(i.col3, '')) = ?
        OR (TRIM(COALESCE(i.col3, '')) = '' AND TRIM(COALESCE(i.col1, '')) = ?)
        OR (? = 1 AND TRIM(COALESCE(i.col3, '')) = 'owner_hand')
      )
    ORDER BY COALESCE(NULLIF(TRIM(i.col2), ''), s.sheet_date) ASC, i.id ASC
  `, [accBranchId, `bank:${account.id}`, String(account.name || '').trim(), isOwnerHandAccount ? 1 : 0]);

  for (const d of dynamicDepositRows) {
    if (postedDailyItemIds.has(Number(d.id))) continue;
    const amt = Math.round(Number(d.amount || 0) * 100) / 100;
    const effDate = (d.col2 && String(d.col2).trim()) ? String(d.col2).trim() : d.sheet_date;
    dynamicSheetDates.add(d.sheet_date);
    const customKey = String(d.col4 || '').trim();
    const slipInfo = resolveDepositSlip([
      customKey ? `${d.sheet_date}_${sanitizeSlipKey(customKey)}` : '',
      `${d.sheet_date}_bank:${account.id}`,
      effDate && effDate !== d.sheet_date ? `${effDate}_bank:${account.id}` : '',
      account.linked_deposit_field ? `${d.sheet_date}_${sanitizeSlipKey(account.linked_deposit_field)}` : ''
    ], `${d.sheet_date}_bank:${account.id}`);
    movements.push({
      id: 'daily_dyn_' + d.id,
      source: 'daily_deposit',
      tx_date: effDate,
      day_name: getArabicDayName(effDate) || d.day_name || '',
      credit: amt,
      credit_description: `إيداع بنكي (${d.col1 || account.name}) من دفتر اليومية (يومية ${d.sheet_date})`,
      debit: 0,
      debit_description: '',
      running_balance: 0,
      matched_expense: false,
      matched_expense_type: '',
      matched_expense_category: '',
      sheet_date: d.sheet_date,
      can_delete: false,
      ...slipInfo
    });
  }

  // 3. الربط التلقائي مع الحقول المرتبطة (المبيعات بالفيزا/كليك أو الإيداعات القديمة قبل الترحيل)
  const linkedKey = String(account.linked_deposit_field || '').trim();
  const linkMeta = BANK_LINKED_FIELDS[linkedKey];
  if (linkMeta) {
    const isLegacyDepositField = linkedKey === 'deposit_personal' || linkedKey === 'deposit_business' || linkedKey === 'deposit_owner_hand';
    const dateExpr = linkMeta.dateCol
      ? `COALESCE(NULLIF(TRIM(${linkMeta.dateCol}), ''), sheet_date)`
      : 'sheet_date';
    const depositRows = await all(`
      SELECT
        s.id,
        s.sheet_date,
        s.day_name,
        ${dateExpr} as effective_date,
        COALESCE(s.${linkMeta.col}, 0) as amount,
        (SELECT COUNT(*) FROM daily_sheet_items dsi WHERE dsi.sheet_id = s.id AND dsi.category IN ('bank_deposit', 'bank_deposits')) as has_dynamic_deposits
      FROM daily_sheets s
      WHERE s.branch_id = ? AND COALESCE(s.${linkMeta.col}, 0) > 0
      ORDER BY ${dateExpr} ASC, s.id ASC
    `, [accBranchId]);

    for (const d of depositRows) {
      if (isLegacyDepositField && (Number(d.has_dynamic_deposits || 0) > 0 || dynamicSheetDates.has(d.sheet_date))) {
        continue;
      }
      const amt = Math.round(Number(d.amount || 0) * 100) / 100;
      const effDate = d.effective_date || d.sheet_date;
      const slipInfo = resolveDepositSlip([
        `${d.sheet_date}_${sanitizeSlipKey(linkedKey)}`,
        `${d.sheet_date}_bank:${account.id}`
      ], `${d.sheet_date}_${sanitizeSlipKey(linkedKey)}`);
      movements.push({
        id: 'daily_' + d.id + '_' + linkedKey,
        source: 'daily_deposit',
        tx_date: effDate,
        day_name: getArabicDayName(effDate) || d.day_name || '',
        credit: amt,
        credit_description: `${linkMeta.label} من دفتر اليومية (يومية ${d.sheet_date})`,
        debit: 0,
        debit_description: '',
        running_balance: 0,
        matched_expense: false,
        matched_expense_type: '',
        matched_expense_category: '',
        sheet_date: d.sheet_date,
        can_delete: false,
        ...slipInfo
      });
    }
  }

  // الترتيب الزمني التصاعدي (الرصيد الافتتاحي أولاً ثم حسب التاريخ)
  movements.sort((a, b) => {
    if (a.source === 'opening') return -1;
    if (b.source === 'opening') return 1;
    const cmp = String(a.tx_date || '').localeCompare(String(b.tx_date || ''));
    if (cmp !== 0) return cmp;
    if (a.source !== b.source) return a.source === 'daily_deposit' ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });

  // حساب الرصيد التراكمي والمجاميع
  let running = 0;
  let totalCredit = 0;
  let totalDebit = 0;
  let totalDailyDeposits = 0;
  let totalTransferredExpenses = 0;

  for (const m of movements) {
    totalCredit += m.credit;
    totalDebit += m.debit;
    if (m.source === 'daily_deposit') totalDailyDeposits += m.credit;
    if (m.matched_expense) totalTransferredExpenses += m.debit;
    running = Math.round((running + m.credit - m.debit) * 100) / 100;
    m.running_balance = running;
  }

  return {
    account: {
      ...account,
      opening_balance: Math.round(openingBal * 100) / 100,
      linked_deposit_label: linkMeta ? linkMeta.label : ''
    },
    summary: {
      opening_balance: Math.round(openingBal * 100) / 100,
      total_credit: Math.round(totalCredit * 100) / 100,
      total_debit: Math.round(totalDebit * 100) / 100,
      current_balance: running,
      daily_deposits_total: Math.round(totalDailyDeposits * 100) / 100,
      transferred_expenses_total: Math.round(totalTransferredExpenses * 100) / 100,
      movements_count: movements.length
    },
    movements
  };
}

async function getBankAccounts() {
  await initSchema();
  const branchId = await resolveBranchId();
  await ensureDefaultBankAccounts(branchId);
  const accounts = await all('SELECT * FROM bank_accounts WHERE branch_id = ? ORDER BY id ASC', [branchId]);
  const results = [];
  for (const acc of accounts) {
    const details = await getBankAccountMovements(acc.id);
    if (details) {
      results.push({
        ...details.account,
        ...details.summary
      });
    }
  }
  return results;
}

async function createBankAccount(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const name = String(data?.name || '').trim();
  if (!name) throw new Error('اسم الحساب البنكي مطلوب');
  const bankName = String(data?.bank_name || '').trim();
  const accountNumber = String(data?.account_number || '').trim();
  const openingBalance = Number(data?.opening_balance || 0);
  const linkedField = BANK_LINKED_FIELDS[String(data?.linked_deposit_field || '').trim()]
    ? String(data.linked_deposit_field).trim()
    : '';
  const notes = String(data?.notes || '').trim();

  const res = await run(
    'INSERT INTO bank_accounts (branch_id, name, bank_name, account_number, opening_balance, linked_deposit_field, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [branchId, name, bankName, accountNumber, openingBalance, linkedField, notes]
  );
  return await getBankAccountMovements(res.lastInsertRowid);
}

async function updateBankAccount(id, data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const existing = await get('SELECT * FROM bank_accounts WHERE id = ? AND branch_id = ?', [Number(id), branchId]);
  if (!existing) throw new Error('الحساب البنكي غير موجود في هذا الفرع');

  const name = data?.name !== undefined ? String(data.name).trim() : existing.name;
  if (!name) throw new Error('اسم الحساب البنكي مطلوب');
  const bankName = data?.bank_name !== undefined ? String(data.bank_name).trim() : (existing.bank_name || '');
  const accountNumber = data?.account_number !== undefined ? String(data.account_number).trim() : (existing.account_number || '');
  const openingBalance = data?.opening_balance !== undefined && data?.opening_balance !== ''
    ? Number(data.opening_balance)
    : Number(existing.opening_balance || 0);
  const rawLinked = data?.linked_deposit_field !== undefined ? String(data.linked_deposit_field).trim() : (existing.linked_deposit_field || '');
  const linkedField = BANK_LINKED_FIELDS[rawLinked] ? rawLinked : '';
  const notes = data?.notes !== undefined ? String(data.notes).trim() : (existing.notes || '');

  await run(
    'UPDATE bank_accounts SET name = ?, bank_name = ?, account_number = ?, opening_balance = ?, linked_deposit_field = ?, notes = ? WHERE id = ? AND branch_id = ?',
    [name, bankName, accountNumber, openingBalance, linkedField, notes, Number(id), branchId]
  );
  return await getBankAccountMovements(Number(id));
}

async function deleteBankAccount(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('DELETE FROM bank_accounts WHERE id = ? AND branch_id = ?', [Number(id), branchId]);
  return { success: true, id: Number(id) };
}

async function addBankTransaction(accountId, data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const acc = await get('SELECT * FROM bank_accounts WHERE id = ? AND branch_id = ?', [Number(accountId), branchId]);
  if (!acc) throw new Error('الحساب البنكي غير موجود في هذا الفرع');

  const txDate = String(data?.tx_date || '').trim() || new Date().toISOString().split('T')[0];
  const dayName = String(data?.day_name || '').trim() || getArabicDayName(txDate);
  const credit = Math.max(0, Number(data?.credit || 0));
  const debit = Math.max(0, Number(data?.debit || 0));
  const creditDesc = String(data?.credit_description || '').trim();
  const debitDesc = String(data?.debit_description || '').trim();

  if (credit <= 0 && debit <= 0) {
    throw new Error('يرجى إدخال قيمة في خانة دائن أو خانة مدين');
  }

  let linkedExpType = String(data?.linked_expense_type || '').trim();
  let linkedExpCat = String(data?.linked_expense_category || '').trim();

  if (debit > 0 && (!linkedExpType || !linkedExpCat)) {
    const expenseDefs = await getExpenseDefinitions(Number(acc.branch_id || branchId));
    const autoMatch = matchBankDebitToExpense(debitDesc, expenseDefs);
    if (autoMatch.matched) {
      linkedExpType = autoMatch.expense_type;
      linkedExpCat = autoMatch.category_name;
    }
  }

  const res = await run(
    `INSERT INTO bank_transactions (
      account_id, tx_date, day_name, credit, credit_description,
      debit, debit_description, linked_expense_type, linked_expense_category,
      source_type
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual')`,
    [acc.id, txDate, dayName, credit, creditDesc, debit, debitDesc, linkedExpType, linkedExpCat]
  );

  const details = await getBankAccountMovements(acc.id);
  return {
    success: true,
    id: res.lastInsertRowid,
    transferred_to_expense: Boolean(debit > 0 && linkedExpType && linkedExpCat),
    linked_expense_type: linkedExpType,
    linked_expense_category: linkedExpCat,
    ...details
  };
}

async function deleteBankTransaction(txId) {
  await initSchema();
  const branchId = await resolveBranchId();
  const tx = await get(
    'SELECT bt.account_id, bt.source_type, bt.daily_sheet_id FROM bank_transactions bt JOIN bank_accounts ba ON ba.id = bt.account_id WHERE bt.id = ? AND ba.branch_id = ?',
    [Number(txId), branchId]
  );
  if (tx && (String(tx.source_type || '').trim() === 'daily_deposit' || tx.daily_sheet_id)) {
    throw new Error('هذه الحركة مثبتة تلقائياً من دفتر اليومية — لتعديلها أو حذفها يرجى تعديلها من دفتر اليومية');
  }
  if (tx) {
    await run('DELETE FROM bank_transactions WHERE id = ?', [Number(txId)]);
  }
  return { success: true, id: Number(txId), account_id: tx?.account_id || null };
}

// ----------------------------------------------------
// Sold Items Ledger (جدول عدد القطع المباعة - فرع المصاريف الثابتة)
// ----------------------------------------------------
async function getSoldItemsLedger() {
  await initSchema();
  const branchId = await resolveBranchId();
  const [manualRows, dailyRows] = await Promise.all([
    all('SELECT * FROM sold_items_movements WHERE branch_id = ? ORDER BY movement_date ASC, id ASC', [branchId]),
    all(`
      SELECT id, sheet_date, day_name, COALESCE(sales_items_count, 0) as items_count
      FROM daily_sheets
      WHERE branch_id = ? AND COALESCE(sales_items_count, 0) > 0
      ORDER BY sheet_date ASC, id ASC
    `, [branchId])
  ]);

  const rows = [];

  for (const r of manualRows) {
    const op = Math.round(Number(r.opening_balance || 0) * 100) / 100;
    const cr = Math.round(Number(r.credit || 0) * 100) / 100;
    const dbAmt = Math.round(Number(r.debit || 0) * 100) / 100;
    rows.push({
      id: r.id,
      source: op !== 0 && cr === 0 && dbAmt === 0 ? 'opening' : 'manual',
      movement_date: r.movement_date || '',
      day_name: r.day_name || getArabicDayName(r.movement_date),
      opening_balance: op,
      items_count: 0,
      credit: cr,
      credit_description: r.credit_description || '',
      debit: dbAmt,
      debit_description: r.debit_description || '',
      available_balance: 0,
      sheet_date: '',
      can_delete: true
    });
  }

  for (const s of dailyRows) {
    const count = Number(s.items_count || 0);
    if (!(count > 0)) continue;
    const autoCredit = Math.round(count * 0.1 * 100) / 100;
    rows.push({
      id: 'daily_' + s.id,
      source: 'daily_sheet',
      movement_date: s.sheet_date,
      day_name: s.day_name || getArabicDayName(s.sheet_date),
      opening_balance: 0,
      items_count: count,
      credit: autoCredit,
      credit_description: 'عدد قطع مباعة',
      debit: 0,
      debit_description: '',
      available_balance: 0,
      sheet_date: s.sheet_date,
      can_delete: false
    });
  }

  // الترتيب: الرصيد الافتتاحي أولاً، ثم تصاعدياً حسب التاريخ (حركة اليومية قبل الحركات اليدوية في نفس اليوم)
  rows.sort((a, b) => {
    const aIsOpening = a.source === 'opening' ? 0 : 1;
    const bIsOpening = b.source === 'opening' ? 0 : 1;
    if (aIsOpening !== bIsOpening) return aIsOpening - bIsOpening;
    const dCmp = String(a.movement_date || '').localeCompare(String(b.movement_date || ''));
    if (dCmp !== 0) return dCmp;
    if (a.source !== b.source) return a.source === 'daily_sheet' ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });

  let running = 0;
  let totalOpening = 0;
  let totalItems = 0;
  let totalCredit = 0;
  let totalDebit = 0;

  for (const row of rows) {
    totalOpening += row.opening_balance;
    totalItems += row.items_count;
    totalCredit += row.credit;
    totalDebit += row.debit;
    running = Math.round((running + row.opening_balance + row.credit - row.debit) * 100) / 100;
    row.available_balance = running;
  }

  return {
    summary: {
      total_opening: Math.round(totalOpening * 100) / 100,
      total_items: totalItems,
      total_credit: Math.round(totalCredit * 100) / 100,
      total_debit: Math.round(totalDebit * 100) / 100,
      total_available: running,
      count: rows.length
    },
    rows
  };
}

async function addSoldItemsMovement(data) {
  await initSchema();
  const branchId = await resolveBranchId();
  const dateStr = String(data?.movement_date || '').trim() || new Date().toISOString().split('T')[0];
  const dayName = String(data?.day_name || '').trim() || getArabicDayName(dateStr);
  const openingBal = Number(data?.opening_balance || 0);
  const credit = Math.max(0, Number(data?.credit || 0));
  const debit = Math.max(0, Number(data?.debit || 0));
  let creditDesc = String(data?.credit_description || '').trim();
  let debitDesc = String(data?.debit_description || '').trim();

  if (openingBal === 0 && credit <= 0 && debit <= 0) {
    throw new Error('يرجى إدخال قيمة في خانة الرصيد الافتتاحي أو الدائن أو المدين');
  }

  if (openingBal !== 0 && !creditDesc && credit === 0 && debit === 0) {
    creditDesc = 'رصيد افتتاحي';
  }
  if (debit > 0 && !debitDesc) {
    debitDesc = 'سحب / صرف من رصيد القطع المباعة';
  }

  const res = await run(
    `INSERT INTO sold_items_movements (
      branch_id, movement_date, day_name, opening_balance, credit, credit_description, debit, debit_description
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [branchId, dateStr, dayName, openingBal, credit, creditDesc, debit, debitDesc]
  );

  const ledger = await getSoldItemsLedger();
  return { success: true, id: res.lastInsertRowid, branch_id: branchId, ...ledger };
}

async function deleteSoldItemsMovement(id) {
  await initSchema();
  const branchId = await resolveBranchId();
  await run('DELETE FROM sold_items_movements WHERE id = ? AND branch_id = ?', [Number(id), branchId]);
  const ledger = await getSoldItemsLedger();
  return { success: true, id: Number(id), ...ledger };
}

const db = {
  pool,
  runWithBranchContext,
  getDefaultBranchId,
  resolveBranchId,
  resolveUniqueCodeInBranch,
  getBranches,
  getBranchById,
  createBranch,
  updateBranch,
  toggleBranchStatus,
  deleteBranch,
  getCustomSalesFieldNames,
  saveCustomSalesFieldNames,
  getAccounts,
  createAccount,
  createJournalEntry,
  getJournalEntries,
  createInvoice,
  getInvoices,
  createVoucher,
  getVouchers,
  getContacts,
  createContact,
  getTrialBalance,
  getGeneralLedger,
  getIncomeStatement,
  getBalanceSheet,
  getDashboardSummary,
  getDailySheet,
  saveDailySheet,
  getDailySheetsHistory,
  getCumulativeStats,
  getPriorUndepositedCash,
  clearAllDailySheets,
  getSalesSummary,
  getExpensesSummary,
  createExpenseRecord,
  deleteExpenseRecord,
  getSuppliersList,
  getSupplierPaymentTargets,
  createSupplier,
  updateSupplier,
  getSupplierStatement,
  getSupplierInvoiceById,
  createSupplierInvoice,
  updateSupplierInvoice,
  deleteSupplierInvoice,
  getSupplierInvoiceCatalog,
  saveSupplierInvoiceCatalog,
  getSupplierGoodsCostReport,
  deleteSupplier,
  getEmployeesList,
  getAllEmployeeTransactions,
  getEmployeeFiles,
  getEmployeeFileById,
  addEmployeeFiles,
  deleteEmployeeFile,
  getEmployeeLeaves,
  createEmployeeLeave,
  updateEmployeeLeave,
  deleteEmployeeLeave,
  getEmployeeAttendance,
  createEmployeeAttendance,
  createEmployeeAttendanceBulk,
  updateEmployeeAttendance,
  deleteEmployeeAttendance,
  getEmployeeMonthlyEntitlements,
  upsertEmployeeMonthlyEntitlement,
  calculateMonthlyPayroll,
  calculatePayrollRates,
  getEmployeeSocialSecurityHistory,
  createEmployeeSocialSecurityHistory,
  updateEmployeeSocialSecurityHistory,
  deleteEmployeeSocialSecurityHistory,
  getNextEmployeeNumber,
  getNextEmployeeNumberInfo,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  getEmployeeStatement,
  getReceivablesSummary,
  getChecksList,
  createCheck,
  updateCheck,
  addCheckPayment,
  deleteCheckPayment,
  updateCheckStatus,
  deleteCheck,
  getPartnersList,
  createPartner,
  deletePartner,
  getInvestmentsList,
  createInvestment,
  deleteInvestment,
  getImportsList,
  createImport,
  deleteImport,
  getProfitLossStatement,
  seedHistoricalSales,
  saveMediaAsset,
  getMediaAssetsList,
  getMediaAssetById,
  deleteMediaAsset,
  getMediaStorageStats,
  getExpenseDefinitions,
  saveExpenseDefinitions,
  getCompanySettings,
  saveCompanySettings,
  getCashOpeningSummary,
  getCashOpeningMovements,
  addCashOpeningMovement,
  deleteCashOpeningMovement,
  getCashCustodyOpeningBalance,
  saveCashCustodyOpeningBalance,
  getExtraRevenueOpeningSummary,
  getExtraRevenueOpeningMovements,
  addExtraRevenueOpeningMovement,
  deleteExtraRevenueOpeningMovement,
  getPriorExtraRevenues,
  getBankAccounts,
  createBankAccount,
  updateBankAccount,
  deleteBankAccount,
  getBankAccountMovements,
  addBankTransaction,
  deleteBankTransaction,
  getSoldItemsLedger,
  addSoldItemsMovement,
  deleteSoldItemsMovement
};

export { pool, initSchema, withTransaction, runWithBranchContext, resolveBranchId, getDefaultBranchId };
export default db;
