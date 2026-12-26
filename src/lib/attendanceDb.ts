import crypto from 'node:crypto';
import { pool, initSchema, resolveBranchId, getDefaultBranchId } from './db';
import {
  getAmmanDateString,
  getAmmanMonthString,
  getAmmanShortTime,
  getAmmanMinutesFromMidnight,
  parseTimeToMinutes,
  normalizeArrivalHHMM,
  resolveClosestScheduledArrival,
  isSuggestedOrDefaultArrival
} from './ammanTime';
import {
  extractQrBranchHint,
  generateDeviceId,
  parseUserAgentDetails,
  safeVerifyPin,
  setPersistentAttendanceHmacSecret,
  signDeviceSessionToken,
  signEmployeeSessionToken,
  signQrToken,
  verifyDeviceSessionToken,
  verifyQrToken
} from './attendanceCrypto';

export interface AttendanceSettings {
  terminal_pin: string;
  qr_refresh_seconds: number;
  qr_token_ttl_seconds: number;
  lunch_free_minutes: number;
  early_checkin_grace_minutes: number;
  require_qr_for_lunch_depart: boolean;
  auto_sync_to_erp_attendance: boolean;
  shop_name: string;
  public_base_url: string;
}

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettings = {
  terminal_pin: '1234',
  qr_refresh_seconds: 8,
  qr_token_ttl_seconds: 22,
  lunch_free_minutes: 30,
  early_checkin_grace_minutes: 0,
  require_qr_for_lunch_depart: true,
  auto_sync_to_erp_attendance: true,
  shop_name: 'نديم للحسابات',
  public_base_url: ''
};

function normalizePublicBaseUrl(raw: any): string {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

function isEmployeeTerminated(status: any): boolean {
  return String(status || '').trim() === 'منقطع عن العمل';
}

let attendanceSchemaPromise: Promise<void> | null = null;
const branchQrSaltCache = new Map<number, string>();

export async function getOrCreateBranchQrSalt(branchId: number): Promise<string> {
  const bid = Number(branchId || 0);
  if (bid <= 0) return '';
  const cached = branchQrSaltCache.get(bid);
  if (cached) return cached;
  const key = `attendance_branch_qr_salt:branch:${bid}`;
  const generated = crypto.randomBytes(16).toString('hex');
  await pool.query(
    `INSERT INTO app_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key) DO NOTHING`,
    [key, generated]
  );
  const res = await pool.query(`SELECT setting_value FROM app_settings WHERE setting_key = $1`, [key]);
  const salt = String(res.rows[0]?.setting_value || generated).trim();
  if (salt) branchQrSaltCache.set(bid, salt);
  return salt;
}

export async function provisionBranchAttendanceConfig(branchId: number, branchName?: string): Promise<void> {
  await ensureAttendanceSchema();
  const bid = Number(branchId || 0);
  if (bid <= 0) return;

  // 1. Guarantee this branch has its own unique cryptographic QR salt
  await getOrCreateBranchQrSalt(bid);

  // 2. Ensure this branch has its own independent attendance_qr_settings:branch:<id> row
  const brKey = `attendance_qr_settings:branch:${bid}`;
  const existing = await pool.query(`SELECT setting_value FROM app_settings WHERE setting_key = $1`, [brKey]);
  if (!existing.rows[0]) {
    const defBranchId = await getDefaultBranchId();
    const defSettings = bid !== defBranchId ? await getAttendanceSettings(defBranchId) : DEFAULT_ATTENDANCE_SETTINGS;
    let resolvedName = String(branchName || '').trim();
    if (!resolvedName) {
      const brRes = await pool.query(`SELECT name FROM branches WHERE id = $1`, [bid]);
      resolvedName = String(brRes.rows[0]?.name || DEFAULT_ATTENDANCE_SETTINGS.shop_name).trim();
    }
    const seeded: AttendanceSettings = {
      terminal_pin: defSettings.terminal_pin || '1234',
      qr_refresh_seconds: 8,
      qr_token_ttl_seconds: 22,
      lunch_free_minutes: Number(defSettings.lunch_free_minutes ?? 30),
      early_checkin_grace_minutes: Number(defSettings.early_checkin_grace_minutes ?? 0),
      require_qr_for_lunch_depart: defSettings.require_qr_for_lunch_depart !== false,
      auto_sync_to_erp_attendance: defSettings.auto_sync_to_erp_attendance !== false,
      shop_name: resolvedName || DEFAULT_ATTENDANCE_SETTINGS.shop_name,
      public_base_url: normalizePublicBaseUrl(defSettings.public_base_url)
    };
    await pool.query(
      `INSERT INTO app_settings (setting_key, setting_value, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)
       ON CONFLICT (setting_key) DO NOTHING`,
      [brKey, JSON.stringify(seeded)]
    );
  }
}

function normalizeLunchBreakAllowed(val: any): boolean {
  if (val === false || val === 0 || val === '0' || val === 'false') return false;
  return true;
}

function resolveEmployeeLunchPolicy(
  emp: { lunch_break_allowed?: any; lunch_free_minutes?: any },
  globalLunchFreeMinutes: number
): { lunch_break_allowed: boolean; lunch_free_minutes: number } {
  const allowed = normalizeLunchBreakAllowed(emp?.lunch_break_allowed);
  if (!allowed) {
    return { lunch_break_allowed: false, lunch_free_minutes: 0 };
  }
  const mins =
    emp?.lunch_free_minutes !== null && emp?.lunch_free_minutes !== undefined
      ? Math.min(180, Math.max(0, Number(emp.lunch_free_minutes)))
      : globalLunchFreeMinutes;
  return { lunch_break_allowed: true, lunch_free_minutes: mins };
}

export async function ensureAttendanceSchema(): Promise<void> {
  if (attendanceSchemaPromise) return attendanceSchemaPromise;
  attendanceSchemaPromise = (async () => {
    await initSchema();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        setting_key TEXT PRIMARY KEY,
        setting_value TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      ALTER TABLE employees ADD COLUMN IF NOT EXISTS scheduled_arrival_time TEXT DEFAULT '09:00';
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS scheduled_arrival_time_2 TEXT DEFAULT '';
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS weekly_off_day TEXT DEFAULT 'الجمعة';
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS attendance_pin TEXT DEFAULT '';
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS lunch_free_minutes INTEGER DEFAULT NULL;
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS lunch_break_allowed BOOLEAN DEFAULT TRUE;
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS qr_link_version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS bound_device_id TEXT DEFAULT '';
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS bound_device_name TEXT DEFAULT '';
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS bound_device_at TIMESTAMPTZ NULL;
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS bound_device_ip TEXT DEFAULT '';
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS scheduled_arrival_time TEXT DEFAULT '';
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS lunch_out TEXT DEFAULT '';
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS lunch_in TEXT DEFAULT '';
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS lunch_break_hours NUMERIC DEFAULT 0;
      ALTER TABLE employee_attendance ADD COLUMN IF NOT EXISTS employee_notes TEXT DEFAULT '';

      UPDATE employees SET scheduled_arrival_time = '09:00'
      WHERE scheduled_arrival_time IS NULL OR scheduled_arrival_time = '';
      UPDATE employees SET weekly_off_day = 'الجمعة'
      WHERE weekly_off_day IS NULL OR weekly_off_day = '';

      CREATE TABLE IF NOT EXISTS terminal_devices (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES branches(id),
        device_id TEXT UNIQUE NOT NULL,
        device_name TEXT NOT NULL DEFAULT '',
        browser_info TEXT NOT NULL DEFAULT '',
        os_info TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        ip_address TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        authorized_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ NULL
      );
      CREATE INDEX IF NOT EXISTS idx_terminal_devices_status ON terminal_devices(status);
      ALTER TABLE terminal_devices ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES branches(id);
      CREATE INDEX IF NOT EXISTS idx_terminal_devices_branch_id ON terminal_devices(branch_id);

      CREATE TABLE IF NOT EXISTS attendance_logs (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        work_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        check_in_at TIMESTAMPTZ NOT NULL,
        check_out_at TIMESTAMPTZ NULL,
        total_shift_seconds INTEGER NOT NULL DEFAULT 0,
        deductible_break_seconds INTEGER NOT NULL DEFAULT 0,
        free_lunch_seconds INTEGER NOT NULL DEFAULT 0,
        net_work_seconds INTEGER NOT NULL DEFAULT 0,
        is_early_checkin BOOLEAN NOT NULL DEFAULT FALSE,
        early_approval_id INTEGER NULL,
        check_in_device_id TEXT DEFAULT '',
        check_out_device_id TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        employee_notes TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(employee_id, work_date)
      );
      ALTER TABLE attendance_logs ADD COLUMN IF NOT EXISTS employee_notes TEXT DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_attendance_logs_emp_date ON attendance_logs(employee_id, work_date DESC);
      CREATE INDEX IF NOT EXISTS idx_attendance_logs_status ON attendance_logs(employee_id, status);

      CREATE TABLE IF NOT EXISTS attendance_breaks (
        id SERIAL PRIMARY KEY,
        attendance_log_id INTEGER NOT NULL REFERENCES attendance_logs(id) ON DELETE CASCADE,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        break_type TEXT NOT NULL DEFAULT 'regular',
        departed_at TIMESTAMPTZ NOT NULL,
        returned_at TIMESTAMPTZ NULL,
        total_seconds INTEGER NOT NULL DEFAULT 0,
        free_seconds INTEGER NOT NULL DEFAULT 0,
        deductible_seconds INTEGER NOT NULL DEFAULT 0,
        depart_device_id TEXT DEFAULT '',
        return_device_id TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE attendance_breaks ADD COLUMN IF NOT EXISTS depart_device_id TEXT DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_attendance_breaks_log ON attendance_breaks(attendance_log_id);

      CREATE TABLE IF NOT EXISTS early_checkin_requests (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        work_date TEXT NOT NULL,
        requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        scheduled_arrival_time TEXT NOT NULL DEFAULT '09:00',
        early_minutes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        reviewed_at TIMESTAMPTZ NULL,
        qr_device_id TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        UNIQUE(employee_id, work_date)
      );
      CREATE INDEX IF NOT EXISTS idx_early_checkin_status ON early_checkin_requests(status, work_date);
    `);
    const defBranchId = await getDefaultBranchId();
    await pool.query(`UPDATE terminal_devices SET branch_id = $1 WHERE branch_id IS NULL`, [defBranchId]);

    // Ensure a single canonical DB-persisted HMAC secret shared across Render, Vercel, and local hosts
    const generatedMasterSecret = crypto.randomBytes(32).toString('hex');
    await pool.query(
      `INSERT INTO app_settings (setting_key, setting_value, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)
       ON CONFLICT (setting_key) DO NOTHING`,
      ['attendance_hmac_master_secret_v1', generatedMasterSecret]
    );
    const masterSecretRes = await pool.query(
      `SELECT setting_value FROM app_settings WHERE setting_key = $1`,
      ['attendance_hmac_master_secret_v1']
    );
    if (masterSecretRes.rows[0]?.setting_value) {
      setPersistentAttendanceHmacSecret(String(masterSecretRes.rows[0].setting_value));
    }

    // Ensure every active branch has its own unique cryptographic QR salt (current & future branches)
    const allBranchesForSalts = await pool.query(`SELECT id FROM branches ORDER BY id ASC`);
    for (const br of allBranchesForSalts.rows || []) {
      await getOrCreateBranchQrSalt(Number(br.id));
    }

    // One-time repair: fix invalid qr_refresh_seconds (> ttl - 4, e.g. 30s vs 22s) and seed missing branch QR settings
    const qrRepairRes = await pool.query(
      `SELECT setting_value FROM app_settings WHERE setting_key = $1`,
      ['migration_qr_settings_refresh_fix_v1']
    );
    if (!qrRepairRes.rows[0]) {
      const existingSettingsRes = await pool.query(
        `SELECT setting_key, setting_value FROM app_settings
         WHERE setting_key = 'attendance_qr_settings' OR setting_key LIKE 'attendance_qr_settings:branch:%'`
      );
      let defaultBranchParsed: Record<string, any> | null = null;
      for (const row of existingSettingsRes.rows || []) {
        try {
          const parsed = JSON.parse(String(row.setting_value || '{}'));
          const ttl = Math.min(25, Math.max(20, Number(parsed.qr_token_ttl_seconds) || 22));
          let refresh = Number(parsed.qr_refresh_seconds) || 8;
          let changed = false;
          if (refresh > ttl - 4 || refresh < 4) {
            refresh = 8;
            parsed.qr_refresh_seconds = refresh;
            parsed.qr_token_ttl_seconds = ttl;
            changed = true;
          }
          if (changed) {
            await pool.query(
              `UPDATE app_settings SET setting_value = $2, updated_at = CURRENT_TIMESTAMP WHERE setting_key = $1`,
              [row.setting_key, JSON.stringify(parsed)]
            );
          }
          if (
            row.setting_key === `attendance_qr_settings:branch:${defBranchId}` ||
            (!defaultBranchParsed && row.setting_key === 'attendance_qr_settings')
          ) {
            defaultBranchParsed = parsed;
          }
        } catch {}
      }

      // Ensure every active branch has its own attendance_qr_settings:branch:<id> row inheriting default PIN & policies
      const activeBranchesRes = await pool.query(`SELECT id, name FROM branches WHERE is_active = TRUE ORDER BY id ASC`);
      for (const br of activeBranchesRes.rows || []) {
        const brKey = `attendance_qr_settings:branch:${br.id}`;
        const hasRow = (existingSettingsRes.rows || []).some((r: any) => r.setting_key === brKey);
        if (!hasRow) {
          const base = defaultBranchParsed || DEFAULT_ATTENDANCE_SETTINGS;
          const ttl = Math.min(25, Math.max(20, Number(base.qr_token_ttl_seconds) || 22));
          const refresh = Math.min(ttl - 4, Math.max(4, Number(base.qr_refresh_seconds) || 8));
          const seeded = {
            terminal_pin: String(base.terminal_pin || DEFAULT_ATTENDANCE_SETTINGS.terminal_pin).trim() || '1234',
            qr_refresh_seconds: refresh,
            qr_token_ttl_seconds: ttl,
            lunch_free_minutes: Math.min(180, Math.max(0, Number(base.lunch_free_minutes ?? 30))),
            early_checkin_grace_minutes: Math.min(60, Math.max(0, Number(base.early_checkin_grace_minutes ?? 0))),
            require_qr_for_lunch_depart: base.require_qr_for_lunch_depart !== false,
            auto_sync_to_erp_attendance: base.auto_sync_to_erp_attendance !== false,
            shop_name: String(br.name || DEFAULT_ATTENDANCE_SETTINGS.shop_name).trim(),
            public_base_url: normalizePublicBaseUrl(base.public_base_url)
          };
          await pool.query(
            `INSERT INTO app_settings (setting_key, setting_value, updated_at)
             VALUES ($1, $2, CURRENT_TIMESTAMP)
             ON CONFLICT (setting_key) DO NOTHING`,
            [brKey, JSON.stringify(seeded)]
          );
        }
      }

      await pool.query(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)
         ON CONFLICT (setting_key) DO UPDATE SET
           setting_value = EXCLUDED.setting_value,
           updated_at = CURRENT_TIMESTAMP`,
        ['migration_qr_settings_refresh_fix_v1', JSON.stringify({ ranAt: new Date().toISOString() })]
      );
    }

    // One-time historical reconciliation: align all previous attendance & early-request records
    // to each employee's closest suggested arrival time
    const migRes = await pool.query(
      `SELECT setting_value FROM app_settings WHERE setting_key = $1`,
      ['migration_closest_arrival_reconciled_v1']
    );
    if (!migRes.rows[0]) {
      const summary = await runReconcileEmployeeScheduledArrivals(null, []);
      await pool.query(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)
         ON CONFLICT (setting_key) DO UPDATE SET
           setting_value = EXCLUDED.setting_value,
           updated_at = CURRENT_TIMESTAMP`,
        ['migration_closest_arrival_reconciled_v1', JSON.stringify({ ...summary, ranAt: new Date().toISOString() })]
      );
    }

    // One-time historical backfill: pin all QR lunch breaks onto employee_attendance schedule rows
    const lunchMigRes = await pool.query(
      `SELECT setting_value FROM app_settings WHERE setting_key = $1`,
      ['migration_lunch_breaks_synced_v1']
    );
    if (!lunchMigRes.rows[0]) {
      const logsWithLunchRes = await pool.query(
        `SELECT DISTINCT l.id
         FROM attendance_logs l
         JOIN attendance_breaks b ON b.attendance_log_id = l.id AND b.break_type = 'lunch'
         ORDER BY l.id ASC`
      );
      let syncedLunchLogs = 0;
      for (const row of logsWithLunchRes.rows) {
        await syncLogToErpAttendance(Number(row.id), undefined, { skipSettingsCheck: true });
        syncedLunchLogs++;
      }
      await pool.query(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at)
         VALUES ($1, $2, CURRENT_TIMESTAMP)
         ON CONFLICT (setting_key) DO UPDATE SET
           setting_value = EXCLUDED.setting_value,
           updated_at = CURRENT_TIMESTAMP`,
        ['migration_lunch_breaks_synced_v1', JSON.stringify({ syncedLunchLogs, ranAt: new Date().toISOString() })]
      );
    }
  })().catch((err) => {
    attendanceSchemaPromise = null;
    throw err;
  });
  return attendanceSchemaPromise;
}

// ------------------------------------------------------------------
// Branch-Scoped Attendance & Terminal Settings (Owner Controlled)
// ------------------------------------------------------------------
export async function getAttendanceSettings(explicitBranchId?: number | null): Promise<AttendanceSettings> {
  await ensureAttendanceSchema();
  const branchId = await resolveBranchId(explicitBranchId ?? null);
  const defBranchId = await getDefaultBranchId();
  const [branchAttRes, defBranchAttRes, legacyAttRes, branchRes, compRes] = await Promise.all([
    pool.query(`SELECT setting_value FROM app_settings WHERE setting_key = $1`, [`attendance_qr_settings:branch:${branchId}`]),
    pool.query(`SELECT setting_value FROM app_settings WHERE setting_key = $1`, [`attendance_qr_settings:branch:${defBranchId}`]),
    pool.query(`SELECT setting_value FROM app_settings WHERE setting_key = $1`, ['attendance_qr_settings']),
    pool.query(`SELECT name FROM branches WHERE id = $1`, [branchId]),
    pool.query(`SELECT setting_value FROM app_settings WHERE setting_key = $1`, ['company_system_settings'])
  ]);

  let companyNameFromSystem = String(branchRes.rows[0]?.name || '').trim();
  if (!companyNameFromSystem && compRes.rows[0]?.setting_value) {
    try {
      const compParsed = JSON.parse(compRes.rows[0].setting_value);
      companyNameFromSystem = String(compParsed?.company_name || '').trim();
    } catch {}
  }

  // Extract shared fallback public_base_url from default/legacy settings so both branches never diverge on domain
  let inheritedPublicBaseUrl = '';
  for (const rawFallback of [defBranchAttRes.rows[0]?.setting_value, legacyAttRes.rows[0]?.setting_value]) {
    if (!rawFallback) continue;
    try {
      const p = JSON.parse(rawFallback);
      const u = normalizePublicBaseUrl(p?.public_base_url);
      if (u) {
        inheritedPublicBaseUrl = u;
        break;
      }
    } catch {}
  }

  const rawSettingVal =
    branchAttRes.rows[0]?.setting_value ||
    defBranchAttRes.rows[0]?.setting_value ||
    legacyAttRes.rows[0]?.setting_value ||
    null;

  if (!rawSettingVal) {
    return {
      ...DEFAULT_ATTENDANCE_SETTINGS,
      shop_name: companyNameFromSystem || DEFAULT_ATTENDANCE_SETTINGS.shop_name,
      public_base_url: inheritedPublicBaseUrl
    };
  }
  try {
    const parsed = JSON.parse(rawSettingVal);
    const ttl = Math.min(25, Math.max(20, Number(parsed.qr_token_ttl_seconds) || 22));
    const refresh = Math.min(ttl - 4, Math.max(4, Number(parsed.qr_refresh_seconds) || 8));
    return {
      terminal_pin: String(parsed.terminal_pin || DEFAULT_ATTENDANCE_SETTINGS.terminal_pin).trim() || '1234',
      qr_refresh_seconds: refresh,
      qr_token_ttl_seconds: ttl,
      lunch_free_minutes: Math.min(180, Math.max(0, Number(parsed.lunch_free_minutes ?? 30))),
      early_checkin_grace_minutes: Math.min(60, Math.max(0, Number(parsed.early_checkin_grace_minutes ?? 0))),
      require_qr_for_lunch_depart: parsed.require_qr_for_lunch_depart !== false,
      auto_sync_to_erp_attendance: parsed.auto_sync_to_erp_attendance !== false,
      shop_name:
        companyNameFromSystem ||
        String(parsed.shop_name || DEFAULT_ATTENDANCE_SETTINGS.shop_name).trim() ||
        'نديم للحسابات',
      public_base_url: normalizePublicBaseUrl(parsed.public_base_url) || inheritedPublicBaseUrl
    };
  } catch {
    return {
      ...DEFAULT_ATTENDANCE_SETTINGS,
      shop_name: companyNameFromSystem || DEFAULT_ATTENDANCE_SETTINGS.shop_name,
      public_base_url: inheritedPublicBaseUrl
    };
  }
}

export async function saveAttendanceSettings(input: Partial<AttendanceSettings>, explicitBranchId?: number | null): Promise<AttendanceSettings> {
  await ensureAttendanceSchema();
  const branchId = await resolveBranchId(explicitBranchId ?? null);
  const defBranchId = await getDefaultBranchId();
  const current = await getAttendanceSettings(branchId);
  const nextTtl =
    input.qr_token_ttl_seconds !== undefined
      ? Math.min(25, Math.max(20, Math.round(Number(input.qr_token_ttl_seconds) || 22)))
      : current.qr_token_ttl_seconds;
  const nextRefresh =
    input.qr_refresh_seconds !== undefined
      ? Math.min(nextTtl - 4, Math.max(4, Math.round(Number(input.qr_refresh_seconds) || 8)))
      : Math.min(nextTtl - 4, current.qr_refresh_seconds);
  const next: AttendanceSettings = {
    terminal_pin:
      input.terminal_pin !== undefined && String(input.terminal_pin).trim().length >= 4
        ? String(input.terminal_pin).trim()
        : current.terminal_pin,
    qr_refresh_seconds: nextRefresh,
    qr_token_ttl_seconds: nextTtl,
    lunch_free_minutes:
      input.lunch_free_minutes !== undefined
        ? Math.min(180, Math.max(0, Math.round(Number(input.lunch_free_minutes))))
        : current.lunch_free_minutes,
    early_checkin_grace_minutes:
      input.early_checkin_grace_minutes !== undefined
        ? Math.min(60, Math.max(0, Math.round(Number(input.early_checkin_grace_minutes))))
        : current.early_checkin_grace_minutes,
    require_qr_for_lunch_depart:
      input.require_qr_for_lunch_depart !== undefined
        ? Boolean(input.require_qr_for_lunch_depart)
        : current.require_qr_for_lunch_depart,
    auto_sync_to_erp_attendance:
      input.auto_sync_to_erp_attendance !== undefined
        ? Boolean(input.auto_sync_to_erp_attendance)
        : current.auto_sync_to_erp_attendance,
    shop_name: current.shop_name,
    public_base_url:
      input.public_base_url !== undefined
        ? normalizePublicBaseUrl(input.public_base_url)
        : current.public_base_url
  };

  await pool.query(
    `INSERT INTO app_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key) DO UPDATE SET
       setting_value = EXCLUDED.setting_value,
       updated_at = CURRENT_TIMESTAMP`,
    [`attendance_qr_settings:branch:${branchId}`, JSON.stringify(next)]
  );

  if (branchId === defBranchId) {
    await pool.query(
      `INSERT INTO app_settings (setting_key, setting_value, updated_at)
       VALUES ($1, $2, CURRENT_TIMESTAMP)
       ON CONFLICT (setting_key) DO UPDATE SET
         setting_value = EXCLUDED.setting_value,
         updated_at = CURRENT_TIMESTAMP`,
      ['attendance_qr_settings', JSON.stringify(next)]
    );
  }

  return next;
}

// ------------------------------------------------------------------
// Terminal Device Authorization & Dynamic QR Token
// ------------------------------------------------------------------
export async function authorizeTerminalDevice(params: {
  pin: string;
  deviceId?: string;
  deviceName?: string;
  branchId?: number;
  userAgent: string;
  ipAddress: string;
}) {
  await ensureAttendanceSchema();
  const branchId = await resolveBranchId(params.branchId ?? null);
  const settings = await getAttendanceSettings(branchId);

  if (!safeVerifyPin(params.pin, settings.terminal_pin)) {
    return { success: false, status: 401, error: 'رمز الأمان (PIN) غير صحيح لهذا الفرع' };
  }

  const parsedUa = parseUserAgentDetails(params.userAgent);
  let deviceId = '';
  const requestedDeviceId = String(params.deviceId || '').trim();
  if (requestedDeviceId && /^TRM-[A-Z0-9-]+$/i.test(requestedDeviceId)) {
    // NEVER hijack a terminal device belonging to a DIFFERENT branch!
    const existingDevRes = await pool.query(
      `SELECT branch_id FROM terminal_devices WHERE device_id = $1 LIMIT 1`,
      [requestedDeviceId]
    );
    const existingBranchId = Number(existingDevRes.rows[0]?.branch_id || 0);
    if (!existingDevRes.rows[0] || existingBranchId === branchId) {
      deviceId = requestedDeviceId;
    }
  }
  if (!deviceId) {
    deviceId = generateDeviceId(branchId);
  }
  const deviceName = String(params.deviceName || '').trim() || parsedUa.summary;

  const [res, brInfoRes] = await Promise.all([
    pool.query(
      `INSERT INTO terminal_devices (
        branch_id, device_id, device_name, browser_info, os_info, user_agent, ip_address,
        status, authorized_at, last_activity_at, revoked_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', NOW(), NOW(), NULL)
      ON CONFLICT (device_id) DO UPDATE SET
        branch_id = EXCLUDED.branch_id,
        device_name = EXCLUDED.device_name,
        browser_info = EXCLUDED.browser_info,
        os_info = EXCLUDED.os_info,
        user_agent = EXCLUDED.user_agent,
        ip_address = EXCLUDED.ip_address,
        status = 'active',
        authorized_at = NOW(),
        last_activity_at = NOW(),
        revoked_at = NULL
      RETURNING *`,
      [branchId, deviceId, deviceName, parsedUa.browser, parsedUa.os, params.userAgent.slice(0, 400), params.ipAddress]
    ),
    pool.query(`SELECT id, code, name FROM branches WHERE id = $1 LIMIT 1`, [branchId])
  ]);

  const device = res.rows[0];
  const brInfo = brInfoRes.rows[0] || { id: branchId, code: '', name: settings.shop_name };
  const deviceSessionToken = signDeviceSessionToken(device.device_id, branchId);

  return {
    success: true,
    status: 200,
    deviceSessionToken,
    device,
    branch_id: branchId,
    branch_code: String(brInfo.code || ''),
    branch_name: String(brInfo.name || settings.shop_name),
    settings: {
      qr_refresh_seconds: settings.qr_refresh_seconds,
      qr_token_ttl_seconds: settings.qr_token_ttl_seconds,
      shop_name: String(brInfo.name || settings.shop_name)
    }
  };
}

export async function issueTerminalQrToken(params: {
  deviceSessionToken: string;
  ipAddress: string;
}) {
  await ensureAttendanceSchema();
  const verified = verifyDeviceSessionToken(params.deviceSessionToken);
  if (!verified.valid || !verified.deviceId) {
    return {
      success: false,
      status: 401,
      revoked: true,
      error: verified.error || 'جلسة الجهاز غير صالحة — يرجى إعادة تفويض الجهاز'
    };
  }

  const devRes = await pool.query(
    `SELECT td.*, COALESCE(b.name, '') AS branch_name, COALESCE(b.code, '') AS branch_code
     FROM terminal_devices td
     LEFT JOIN branches b ON b.id = td.branch_id
     WHERE td.device_id = $1`,
    [verified.deviceId]
  );
  const device = devRes.rows[0];
  if (!device || device.status !== 'active') {
    return {
      success: false,
      status: 401,
      revoked: true,
      error: 'تم إلغاء تفويض هذا الجهاز من قبل الإدارة'
    };
  }

  const devBranchId = await resolveBranchId(device.branch_id ?? null);
  if (verified.branchId && Number(verified.branchId) !== devBranchId) {
    return {
      success: false,
      status: 401,
      revoked: true,
      error: 'جلسة الشاشة لا تطابق هذا الفرع — يرجى إعادة تفويض الشاشة'
    };
  }

  await pool.query(
    `UPDATE terminal_devices SET last_activity_at = NOW(), ip_address = COALESCE(NULLIF($2, ''), ip_address) WHERE id = $1`,
    [device.id, params.ipAddress]
  );

  const [settings, branchSalt] = await Promise.all([
    getAttendanceSettings(devBranchId),
    getOrCreateBranchQrSalt(devBranchId)
  ]);
  const signed = signQrToken(device.device_id, Date.now(), devBranchId, branchSalt);
  const branchName = String(device.branch_name || settings.shop_name || '').trim();

  return {
    success: true,
    status: 200,
    token: signed.token,
    ts: signed.ts,
    refreshSeconds: settings.qr_refresh_seconds,
    expiresInSeconds: settings.qr_token_ttl_seconds,
    serverTime: Date.now(),
    branchId: devBranchId,
    branchName,
    branchCode: String(device.branch_code || ''),
    device: {
      id: device.id,
      branch_id: devBranchId,
      device_id: device.device_id,
      device_name: device.device_name,
      status: device.status
    },
    shopName: branchName || settings.shop_name,
    publicBaseUrl: settings.public_base_url || ''
  };
}

export async function getTerminalDevices(explicitBranchId?: number | null) {
  await ensureAttendanceSchema();
  const branchId = await resolveBranchId(explicitBranchId ?? null);
  const res = await pool.query(
    `SELECT id, branch_id, device_id, device_name, browser_info, os_info, user_agent, ip_address,
            status, authorized_at, last_activity_at, revoked_at
     FROM terminal_devices
     WHERE branch_id = $1
     ORDER BY authorized_at DESC`,
    [branchId]
  );
  return res.rows;
}

export async function updateTerminalDeviceStatus(id: number, data: { status?: string; device_name?: string }) {
  await ensureAttendanceSchema();
  const existingRes = await pool.query(`SELECT * FROM terminal_devices WHERE id = $1`, [id]);
  const existing = existingRes.rows[0];
  if (!existing) throw new Error('الجهاز غير موجود');

  const nextStatus = data.status === 'revoked' ? 'revoked' : data.status === 'active' ? 'active' : existing.status;
  const nextName = data.device_name !== undefined && String(data.device_name).trim()
    ? String(data.device_name).trim()
    : existing.device_name;

  const res = await pool.query(
    `UPDATE terminal_devices
     SET status = $1,
         device_name = $2,
         revoked_at = CASE WHEN $1 = 'revoked' THEN NOW() ELSE NULL END
     WHERE id = $3
     RETURNING *`,
    [nextStatus, nextName, id]
  );
  return res.rows[0];
}

export async function deleteTerminalDevice(id: number) {
  await ensureAttendanceSchema();
  const res = await pool.query(`DELETE FROM terminal_devices WHERE id = $1 RETURNING device_id`, [id]);
  return { success: true, deleted_device_id: res.rows[0]?.device_id || null };
}

export async function resolveTerminalBranchFromQr(qrToken: string): Promise<number | null> {
  await ensureAttendanceSchema();
  const raw = String(qrToken || '').trim();
  if (!raw) return null;

  // 1. Check embedded cryptographic branchId (bid) or URL ?b= hint first
  const hintedBranch = extractQrBranchHint(raw);
  if (hintedBranch && hintedBranch > 0) {
    return hintedBranch;
  }

  // 2. Fallback: inspect terminal_devices by payload did
  let deviceId = '';
  const match = raw.match(/SHOP2_([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/);
  if (match?.[1]) {
    try {
      let b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4 !== 0) b64 += '=';
      const parsed = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
      if (parsed?.bid && Number(parsed.bid) > 0) return Number(parsed.bid);
      if (parsed?.did) deviceId = String(parsed.did).trim();
    } catch {}
  }
  if (!deviceId) return null;
  const devRes = await pool.query(
    `SELECT branch_id FROM terminal_devices WHERE device_id = $1 LIMIT 1`,
    [deviceId]
  );
  const bId = Number(devRes.rows[0]?.branch_id || 0);
  return bId > 0 ? bId : null;
}

// ------------------------------------------------------------------
// QR Verification against Per-Branch Cryptographic Signature + Active Device
// ------------------------------------------------------------------
async function verifyAndValidateQr(qrToken: string, expectedBranchId?: number | null) {
  const expBranchId = expectedBranchId ? Number(expectedBranchId) : null;
  const [probeSettings, expectedBranchSalt] = await Promise.all([
    getAttendanceSettings(expBranchId),
    expBranchId ? getOrCreateBranchQrSalt(expBranchId) : Promise.resolve('')
  ]);
  const check = verifyQrToken(qrToken, probeSettings.qr_token_ttl_seconds, expBranchId, expectedBranchSalt);
  if (!check.valid) {
    if (check.branchMismatch && check.qrBranchId && expBranchId) {
      const namesRes = await pool.query(
        `SELECT id, name FROM branches WHERE id = ANY($1::int[])`,
        [[check.qrBranchId, expBranchId]]
      );
      const nameMap = new Map(namesRes.rows.map((r: any) => [Number(r.id), String(r.name)]));
      const qrBrName = nameMap.get(check.qrBranchId) || `فرع #${check.qrBranchId}`;
      const empBrName = nameMap.get(expBranchId) || `فرع #${expBranchId}`;
      return {
        valid: false as const,
        error: `⛔ رمز QR هذا خاص بشاشة فرع (${qrBrName}) ولا يعمل لموظفي فرع (${empBrName})! يرجى مسح رمز QR الخاص بشاشة فرعك.`,
        expired: false
      };
    }
    return { valid: false as const, error: check.error || 'رمز QR غير صالح', expired: Boolean(check.expired) };
  }

  let terminalBranchId: number | null = expBranchId ?? (check.qrBranchId || null);
  if (check.deviceId) {
    const devRes = await pool.query(
      `SELECT td.status, td.branch_id, COALESCE(b.name, '') AS branch_name
       FROM terminal_devices td
       LEFT JOIN branches b ON b.id = td.branch_id
       WHERE td.device_id = $1`,
      [check.deviceId]
    );
    const dev = devRes.rows[0];
    if (!dev || dev.status !== 'active') {
      return { valid: false as const, error: 'شاشة المحل التي أصدرت هذا الرمز ملغاة أو غير مفوضة', expired: false };
    }
    if (dev.branch_id) {
      terminalBranchId = Number(dev.branch_id);
      if (expBranchId && Number(dev.branch_id) !== expBranchId) {
        const empBrRes = await pool.query(`SELECT name FROM branches WHERE id = $1 LIMIT 1`, [expBranchId]);
        const qrBrName = String(dev.branch_name || `فرع #${dev.branch_id}`);
        const empBrName = String(empBrRes.rows[0]?.name || `فرع #${expBranchId}`);
        return {
          valid: false as const,
          error: `⛔ رمز QR هذا خاص بشاشة فرع (${qrBrName}) ولا يعمل لموظفي فرع (${empBrName})! يرجى مسح رمز QR الخاص بشاشة فرعك.`,
          expired: false
        };
      }
    }
  }

  const settings = await getAttendanceSettings(terminalBranchId);
  return { valid: true as const, deviceId: check.deviceId || '', branchId: terminalBranchId, ts: check.ts!, nonce: check.nonce!, settings };
}

// ------------------------------------------------------------------
// Helper: Sync shift to ERP's existing employee_attendance table
// Mirrors every movement (check_in, break_out, break_in, check_out,
// work_hours, first_leave_hours, second_leave_hours, final_work_hours)
// with exact minute-based decimal hours matching modulesController.ts!
// ------------------------------------------------------------------
function secToExactMinuteHours(seconds: number): number {
  const mins = Math.max(0, Math.round((Number(seconds) || 0) / 60));
  return Math.round((mins / 60) * 10000) / 10000;
}

async function getEffectiveScheduledArrival(
  employeeId: number,
  workDate: string,
  defaultArrival?: string | null,
  defaultArrival2?: string | null,
  referenceCheckIn?: string | number | null
): Promise<string> {
  const dayRes = await pool.query(
    `SELECT scheduled_arrival_time, check_in FROM employee_attendance
     WHERE employee_id = $1 AND work_date = $2
     ORDER BY
       (CASE WHEN COALESCE(TRIM(check_in), '') <> '' THEN 4 ELSE 0 END
        + CASE WHEN COALESCE(TRIM(scheduled_arrival_time), '') <> '' THEN 1 ELSE 0 END) DESC,
       id ASC
     LIMIT 1`,
    [employeeId, workDate]
  );
  const row = dayRes.rows[0];
  const dayVal = normalizeArrivalHHMM(row?.scheduled_arrival_time);
  const rowCheckIn = normalizeArrivalHHMM(row?.check_in);

  // Respect an explicit custom per-day override that differs from both suggested arrival times
  if (dayVal && !isSuggestedOrDefaultArrival(dayVal, defaultArrival, defaultArrival2)) {
    return dayVal;
  }

  const refTime =
    referenceCheckIn !== undefined && referenceCheckIn !== null && referenceCheckIn !== ''
      ? referenceCheckIn
      : rowCheckIn;

  if (refTime !== undefined && refTime !== null && refTime !== '') {
    return resolveClosestScheduledArrival(refTime, defaultArrival, defaultArrival2);
  }

  if (dayVal) return dayVal;
  return normalizeArrivalHHMM(defaultArrival) || '09:00';
}

async function runReconcileEmployeeScheduledArrivals(
  employeeId?: number | null,
  previousArrivals: Array<string | null | undefined> = []
): Promise<{ updatedAttendanceRows: number; updatedEarlyRequests: number }> {
  const hasEmpFilter = employeeId !== undefined && employeeId !== null && Number.isFinite(Number(employeeId));
  const attRes = hasEmpFilter
    ? await pool.query(
        `SELECT ea.id, ea.employee_id, ea.scheduled_arrival_time AS row_sched, ea.check_in,
                COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS emp_s1,
                COALESCE(e.scheduled_arrival_time_2, '') AS emp_s2
         FROM employee_attendance ea
         JOIN employees e ON e.id = ea.employee_id
         WHERE ea.employee_id = $1 AND COALESCE(TRIM(ea.check_in), '') <> ''`,
        [Number(employeeId)]
      )
    : await pool.query(
        `SELECT ea.id, ea.employee_id, ea.scheduled_arrival_time AS row_sched, ea.check_in,
                COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS emp_s1,
                COALESCE(e.scheduled_arrival_time_2, '') AS emp_s2
         FROM employee_attendance ea
         JOIN employees e ON e.id = ea.employee_id
         WHERE COALESCE(TRIM(ea.check_in), '') <> ''`
      );

  let updatedAttendanceRows = 0;
  for (const r of attRes.rows || []) {
    const empS1 = normalizeArrivalHHMM(r.emp_s1) || '09:00';
    const empS2 = normalizeArrivalHHMM(r.emp_s2);
    const curSched = normalizeArrivalHHMM(r.row_sched);
    const closest = resolveClosestScheduledArrival(r.check_in, empS1, empS2);
    const shouldUpdate =
      closest !== curSched &&
      ((curSched === '' && Boolean(empS2)) ||
        (curSched !== '' && isSuggestedOrDefaultArrival(curSched, empS1, empS2, previousArrivals)));

    if (shouldUpdate) {
      await pool.query(
        `UPDATE employee_attendance SET scheduled_arrival_time = $1 WHERE id = $2`,
        [closest, r.id]
      );
      updatedAttendanceRows++;
    }
  }

  const earlyRes = hasEmpFilter
    ? await pool.query(
        `SELECT r.id, r.requested_at, r.scheduled_arrival_time AS req_sched, r.early_minutes,
                COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS emp_s1,
                COALESCE(e.scheduled_arrival_time_2, '') AS emp_s2
         FROM early_checkin_requests r
         JOIN employees e ON e.id = r.employee_id
         WHERE r.employee_id = $1`,
        [Number(employeeId)]
      )
    : await pool.query(
        `SELECT r.id, r.requested_at, r.scheduled_arrival_time AS req_sched, r.early_minutes,
                COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS emp_s1,
                COALESCE(e.scheduled_arrival_time_2, '') AS emp_s2
         FROM early_checkin_requests r
         JOIN employees e ON e.id = r.employee_id`
      );

  let updatedEarlyRequests = 0;
  for (const req of earlyRes.rows || []) {
    if (!req.requested_at) continue;
    const empS1 = normalizeArrivalHHMM(req.emp_s1) || '09:00';
    const empS2 = normalizeArrivalHHMM(req.emp_s2);
    const curSched = normalizeArrivalHHMM(req.req_sched);
    if (curSched && !isSuggestedOrDefaultArrival(curSched, empS1, empS2, previousArrivals)) {
      continue;
    }
    const reqDate = new Date(req.requested_at);
    if (Number.isNaN(reqDate.getTime())) continue;
    const reqShort = getAmmanShortTime(reqDate);
    const reqMins = getAmmanMinutesFromMidnight(reqDate);
    const closest = resolveClosestScheduledArrival(reqShort, empS1, empS2);
    const closestMins = parseTimeToMinutes(closest);
    const newEarlyMins = closestMins !== null ? Math.max(0, closestMins - reqMins) : Number(req.early_minutes || 0);
    if (closest !== curSched || newEarlyMins !== Number(req.early_minutes || 0)) {
      await pool.query(
        `UPDATE early_checkin_requests SET scheduled_arrival_time = $1, early_minutes = $2 WHERE id = $3`,
        [closest, newEarlyMins, req.id]
      );
      updatedEarlyRequests++;
    }
  }

  return { updatedAttendanceRows, updatedEarlyRequests };
}

export async function reconcileEmployeeScheduledArrivals(
  employeeId?: number | null,
  previousArrivals: Array<string | null | undefined> = []
): Promise<{ updatedAttendanceRows: number; updatedEarlyRequests: number }> {
  await ensureAttendanceSchema();
  return runReconcileEmployeeScheduledArrivals(employeeId, previousArrivals);
}

function mergeEmployeeNoteIntoErpNote(existingNote: string, qrNote: string, empNote: string): string {
  const cleanEmp = String(empNote || '').trim();
  const existing = String(existingNote || '').trim();
  const shouldOverwrite =
    !existing ||
    existing.startsWith('QR') ||
    existing.includes('عبر نظام QR') ||
    existing.startsWith('ملاحظة الموظف:');

  if (shouldOverwrite) {
    return qrNote;
  }

  const adminBase = existing.replace(/\s*\|\s*ملاحظة الموظف:[\s\S]*$/, '').trim();
  if (!cleanEmp) return adminBase;
  return adminBase ? `${adminBase} | ملاحظة الموظف: ${cleanEmp}` : `ملاحظة الموظف: ${cleanEmp}`;
}

async function syncLogToErpAttendance(
  logId: number,
  queryClient?: { query: (sql: string, params?: any[]) => Promise<any> },
  options?: { skipSettingsCheck?: boolean }
) {
  const dbClient = queryClient || pool;

  const logRes = await dbClient.query(`SELECT * FROM attendance_logs WHERE id = $1`, [logId]);
  const log = logRes.rows[0];
  if (!log) return;

  const empRowRes = await dbClient.query(
    `SELECT branch_id,
            COALESCE(NULLIF(scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
            COALESCE(scheduled_arrival_time_2, '') AS scheduled_arrival_time_2
     FROM employees WHERE id = $1`,
    [log.employee_id]
  );
  const empBranchId = empRowRes.rows[0]?.branch_id ? Number(empRowRes.rows[0].branch_id) : null;
  if (!options?.skipSettingsCheck) {
    const settings = await getAttendanceSettings(empBranchId);
    if (!settings.auto_sync_to_erp_attendance) return;
  }
  const empDefaultArrival = normalizeArrivalHHMM(empRowRes.rows[0]?.scheduled_arrival_time) || '09:00';
  const empDefaultArrival2 = normalizeArrivalHHMM(empRowRes.rows[0]?.scheduled_arrival_time_2);

  const breaksRes = await dbClient.query(
    `SELECT * FROM attendance_breaks WHERE attendance_log_id = $1 ORDER BY departed_at ASC`,
    [logId]
  );
  const allBreaks = breaksRes.rows || [];
  const regularBreaks = allBreaks.filter((b: any) => b.break_type !== 'lunch');
  const lunchBreaks = allBreaks.filter((b: any) => b.break_type === 'lunch');

  const firstRegular = regularBreaks[0] || null;
  const extraRegulars = regularBreaks.slice(1);
  const firstLunch = lunchBreaks[0] || null;
  const lastLunch = lunchBreaks.length > 0 ? lunchBreaks[lunchBreaks.length - 1] : null;

  const checkInStr = log.check_in_at ? getAmmanShortTime(new Date(log.check_in_at)) : '';
  const closestSuggestedArrival = resolveClosestScheduledArrival(checkInStr, empDefaultArrival, empDefaultArrival2);
  const breakOutStr = firstRegular?.departed_at ? getAmmanShortTime(new Date(firstRegular.departed_at)) : '';
  const breakInStr = firstRegular?.returned_at ? getAmmanShortTime(new Date(firstRegular.returned_at)) : '';
  const lunchOutStr = firstLunch?.departed_at ? getAmmanShortTime(new Date(firstLunch.departed_at)) : '';
  const lunchInStr = lastLunch?.returned_at ? getAmmanShortTime(new Date(lastLunch.returned_at)) : '';
  const checkOutStr = log.check_out_at ? getAmmanShortTime(new Date(log.check_out_at)) : '';

  const isCompleted = log.status === 'completed';

  // Exact minutes for regular breaks vs deductible lunch break
  const firstLeaveMins = firstRegular?.returned_at
    ? Math.max(0, Math.round((Number(firstRegular.deductible_seconds) || 0) / 60))
    : 0;
  const secondLeaveMins = extraRegulars.reduce(
    (sum: number, b: any) => sum + (b.returned_at ? Math.max(0, Math.round((Number(b.deductible_seconds) || 0) / 60)) : 0),
    0
  );
  const lunchDeductibleMins = lunchBreaks.reduce(
    (sum: number, b: any) => sum + (b.returned_at ? Math.max(0, Math.round((Number(b.deductible_seconds) || 0) / 60)) : 0),
    0
  );

  const workMins = isCompleted ? Math.max(0, Math.round((Number(log.total_shift_seconds) || 0) / 60)) : 0;
  const finalMins = isCompleted
    ? Math.max(0, workMins - firstLeaveMins - secondLeaveMins - lunchDeductibleMins)
    : 0;

  const workHours = isCompleted ? Math.round((workMins / 60) * 10000) / 10000 : 0;
  const firstLeaveHours = Math.round((firstLeaveMins / 60) * 10000) / 10000;
  const secondLeaveHours = Math.round((secondLeaveMins / 60) * 10000) / 10000;
  const lunchBreakHours = Math.round((lunchDeductibleMins / 60) * 10000) / 10000;
  const finalWorkHours = isCompleted ? Math.round((finalMins / 60) * 10000) / 10000 : 0;

  // Build informative Arabic note for the ERP schedule table
  const noteParts: string[] = ['QR'];
  if (log.status === 'active') noteParts.push('على رأس عمله');
  else if (log.status === 'on_break') {
    const openB = allBreaks.find((b: any) => !b.returned_at);
    noteParts.push(openB?.break_type === 'lunch' ? 'في مغادرة غداء' : 'في مغادرة استراحة');
  } else if (isCompleted) {
    noteParts.push('مكتمل');
  }
  const freeLunchMins = Math.round((Number(log.free_lunch_seconds) || 0) / 60);
  if (freeLunchMins > 0) {
    noteParts.push(`غداء مجاني ${freeLunchMins} د`);
  }
  if (allBreaks.length > 1) {
    noteParts.push(`${allBreaks.length} مغادرات`);
  }
  const empNote = String(log.employee_notes || '').trim();
  if (empNote) {
    noteParts.push(`ملاحظة الموظف: ${empNote}`);
  }
  const qrNote = noteParts.join(' • ');

  // Fetch ALL existing rows for (employee_id, work_date) so duplicates can never hide QR data
  const existingRes = await dbClient.query(
    `SELECT id, notes, scheduled_arrival_time, check_in, official_holiday, leave_status, holiday_hours,
            COALESCE(lunch_out, '') AS lunch_out,
            COALESCE(lunch_in, '') AS lunch_in,
            COALESCE(lunch_break_hours, 0) AS lunch_break_hours
     FROM employee_attendance
     WHERE employee_id = $1 AND work_date = $2
     ORDER BY
       (CASE WHEN COALESCE(TRIM(check_in), '') <> '' THEN 4 ELSE 0 END
        + CASE WHEN COALESCE(TRIM(check_out), '') <> '' THEN 4 ELSE 0 END
        + CASE WHEN COALESCE(TRIM(lunch_out), '') <> '' THEN 2 ELSE 0 END
        + CASE WHEN COALESCE(TRIM(lunch_in), '') <> '' THEN 2 ELSE 0 END
        + CASE WHEN COALESCE(TRIM(official_holiday), '') <> '' THEN 2 ELSE 0 END
        + CASE WHEN COALESCE(TRIM(leave_status), '') <> '' THEN 2 ELSE 0 END
        + CASE WHEN COALESCE(TRIM(scheduled_arrival_time), '') <> '' THEN 1 ELSE 0 END) DESC,
       id ASC`,
    [log.employee_id, log.work_date]
  );

  const primaryRow = existingRes.rows[0] || null;
  if (primaryRow?.id) {
    // Merge any non-empty custom scheduled_arrival_time or notes from duplicate rows before cleaning them up
    const duplicateIds = existingRes.rows.slice(1).map((r: any) => Number(r.id)).filter((n: number) => n > 0);
    const existingHasCheckIn = existingRes.rows.some((r: any) => Boolean(String(r.check_in || '').trim()));
    const existingSched =
      existingRes.rows
        .map((r: any) => normalizeArrivalHHMM(r.scheduled_arrival_time))
        .find((v: string) => Boolean(v)) || '';
    const mergedSched = !existingSched
      ? closestSuggestedArrival
      : !existingHasCheckIn && isSuggestedOrDefaultArrival(existingSched, empDefaultArrival, empDefaultArrival2)
        ? closestSuggestedArrival
        : existingSched;
    const finalNote = mergeEmployeeNoteIntoErpNote(String(primaryRow.notes || ''), qrNote, empNote);

    // Preserve any manually-recorded ERP lunch break if there are no QR lunch breaks on this shift
    const existingManualLunchOut =
      existingRes.rows.map((r: any) => String(r.lunch_out || '').trim()).find((v: string) => Boolean(v)) || '';
    const existingManualLunchIn =
      existingRes.rows.map((r: any) => String(r.lunch_in || '').trim()).find((v: string) => Boolean(v)) || '';
    const existingManualLunchHours = Math.max(0, Number(primaryRow.lunch_break_hours || 0));

    const effectiveLunchOut = lunchBreaks.length > 0 ? lunchOutStr : existingManualLunchOut;
    const effectiveLunchIn = lunchBreaks.length > 0 ? lunchInStr : existingManualLunchIn;
    const effectiveLunchBreakHours = lunchBreaks.length > 0 ? lunchBreakHours : existingManualLunchHours;
    const effectiveLunchDeductMins =
      lunchBreaks.length > 0 ? lunchDeductibleMins : Math.max(0, Math.round(existingManualLunchHours * 60));
    const effectiveFinalMins = isCompleted
      ? Math.max(0, workMins - firstLeaveMins - secondLeaveMins - effectiveLunchDeductMins)
      : 0;
    const effectiveFinalWorkHours = isCompleted ? Math.round((effectiveFinalMins / 60) * 10000) / 10000 : 0;

    await dbClient.query(
      `UPDATE employee_attendance SET
        scheduled_arrival_time = $1,
        check_in = $2,
        break_out = $3,
        break_in = $4,
        lunch_out = $5,
        lunch_in = $6,
        check_out = $7,
        work_hours = $8,
        first_leave_hours = $9,
        second_leave_hours = $10,
        lunch_break_hours = $11,
        final_work_hours = $12,
        notes = $13,
        employee_notes = $14
       WHERE id = $15`,
      [
        mergedSched,
        checkInStr,
        breakOutStr,
        breakInStr,
        effectiveLunchOut,
        effectiveLunchIn,
        checkOutStr,
        workHours,
        firstLeaveHours,
        secondLeaveHours,
        effectiveLunchBreakHours,
        effectiveFinalWorkHours,
        finalNote,
        empNote,
        primaryRow.id
      ]
    );

    if (duplicateIds.length > 0) {
      await dbClient.query(
        `DELETE FROM employee_attendance WHERE id = ANY($1::int[])`,
        [duplicateIds]
      );
    }
  } else {
    await dbClient.query(
      `INSERT INTO employee_attendance (
        employee_id, work_date, scheduled_arrival_time, check_in, break_out, break_in,
        lunch_out, lunch_in, check_out,
        work_hours, first_leave_hours, second_leave_hours, lunch_break_hours, final_work_hours, notes, employee_notes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        log.employee_id,
        log.work_date,
        closestSuggestedArrival,
        checkInStr,
        breakOutStr,
        breakInStr,
        lunchOutStr,
        lunchInStr,
        checkOutStr,
        workHours,
        firstLeaveHours,
        secondLeaveHours,
        lunchBreakHours,
        finalWorkHours,
        qrNote,
        empNote
      ]
    );
  }
}

export async function syncEmployeeQrLogsToErp(employeeId: number) {
  await ensureAttendanceSchema();
  const logsRes = await pool.query(
    `SELECT id FROM attendance_logs WHERE employee_id = $1 ORDER BY work_date ASC, id ASC`,
    [employeeId]
  );
  let syncedCount = 0;
  for (const row of logsRes.rows) {
    await syncLogToErpAttendance(Number(row.id), undefined, { skipSettingsCheck: true });
    syncedCount++;
  }
  return { success: true, syncedCount };
}

export async function getEmployeePersonalLinkInfo(employeeId: number) {
  await ensureAttendanceSchema();
  const res = await pool.query(
    `SELECT e.id, e.branch_id, COALESCE(b.name, '') AS branch_name, e.employee_id, e.name, e.job_title, e.phone,
            COALESCE(e.employment_status, 'على رأس عمله') AS employment_status,
            COALESCE(e.qr_link_version, 1) AS qr_link_version,
            COALESCE(e.bound_device_id, '') AS bound_device_id,
            COALESCE(e.bound_device_name, '') AS bound_device_name,
            e.bound_device_at
     FROM employees e
     LEFT JOIN branches b ON b.id = e.branch_id
     WHERE e.id = $1`,
    [employeeId]
  );
  const emp = res.rows[0];
  if (!emp) return null;
  const empBranchId = await resolveBranchId(emp.branch_id ?? null);
  const settings = await getAttendanceSettings(empBranchId);
  const linkVersion = Math.max(1, Number(emp.qr_link_version || 1));
  const token = signEmployeeSessionToken(emp.id, linkVersion, '', empBranchId);
  return {
    id: emp.id,
    branch_id: empBranchId,
    branch_name: String(emp.branch_name || settings.shop_name || ''),
    employee_id: emp.employee_id,
    name: emp.name,
    job_title: emp.job_title,
    phone: emp.phone || '',
    employment_status: emp.employment_status || 'على رأس عمله',
    qr_link_version: linkVersion,
    bound_device_id: emp.bound_device_id || '',
    bound_device_name: emp.bound_device_name || '',
    bound_device_at: emp.bound_device_at || null,
    is_device_bound: Boolean(String(emp.bound_device_id || '').trim()),
    public_base_url: settings.public_base_url || '',
    token,
    path: `/employee/attendance?branch=${empBranchId}&link=${encodeURIComponent(token)}`
  };
}

function normalizeCandidateDeviceIds(
  primary?: string | string[],
  extra?: string[]
): string[] {
  const rawList: string[] = [];
  if (Array.isArray(primary)) rawList.push(...primary);
  else if (typeof primary === 'string') rawList.push(primary);
  if (Array.isArray(extra)) rawList.push(...extra);
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of rawList) {
    const clean = String(item || '').trim();
    if (clean && /^[A-Za-z0-9_-]{8,128}$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      valid.push(clean);
    }
  }
  return valid;
}

async function listBoundProfilesForDeviceIds(deviceIds: string[], dbClient: any = pool) {
  if (!deviceIds.length) return [];
  const res = await dbClient.query(
    `SELECT e.id, e.branch_id, COALESCE(b.name, '') AS branch_name, COALESCE(b.is_default, FALSE) AS branch_is_default,
            e.employee_id, e.name, e.job_title, e.daily_working_hours,
            COALESCE(e.employment_status, 'على رأس عمله') AS employment_status,
            COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
            COALESCE(e.scheduled_arrival_time_2, '') AS scheduled_arrival_time_2,
            COALESCE(NULLIF(e.weekly_off_day, ''), 'الجمعة') AS weekly_off_day,
            COALESCE(e.attendance_pin, '') AS attendance_pin,
            e.lunch_free_minutes,
            COALESCE(e.lunch_break_allowed, TRUE) AS lunch_break_allowed,
            COALESCE(e.qr_link_version, 1) AS qr_link_version,
            COALESCE(e.bound_device_id, '') AS bound_device_id,
            COALESCE(e.bound_device_name, '') AS bound_device_name,
            e.bound_device_at
     FROM employees e
     LEFT JOIN branches b ON b.id = e.branch_id
     WHERE e.bound_device_id = ANY($1::text[])
     ORDER BY COALESCE(b.is_default, FALSE) DESC, e.id ASC`,
    [deviceIds]
  );
  return res.rows || [];
}

export async function activateEmployeePersonalLink(params: {
  employeeId: number;
  tokenVersion: number;
  tokenBranchId?: number;
  deviceId: string;
  candidateDeviceIds?: string[];
  userAgent: string;
  ipAddress: string;
}) {
  await ensureAttendanceSchema();
  const candidates = normalizeCandidateDeviceIds(params.candidateDeviceIds, [params.deviceId]);
  if (candidates.length === 0) {
    return {
      success: false,
      status: 400,
      error: 'تعذر التحقق من معرّف الجهاز — يرجى فتح الرابط من متصفح هاتفك الأساسي (Safari أو Chrome)'
    };
  }

  const parsedUa = parseUserAgentDetails(params.userAgent);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const empRes = await client.query(
      `SELECT e.id, e.branch_id, COALESCE(b.name, '') AS branch_name,
              e.employee_id, e.name, e.job_title, e.daily_working_hours,
              COALESCE(e.employment_status, 'على رأس عمله') AS employment_status,
              COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
              COALESCE(e.scheduled_arrival_time_2, '') AS scheduled_arrival_time_2,
              COALESCE(NULLIF(e.weekly_off_day, ''), 'الجمعة') AS weekly_off_day,
              COALESCE(e.attendance_pin, '') AS attendance_pin,
              e.lunch_free_minutes,
              COALESCE(e.lunch_break_allowed, TRUE) AS lunch_break_allowed,
              COALESCE(e.qr_link_version, 1) AS qr_link_version,
              COALESCE(e.bound_device_id, '') AS bound_device_id,
              COALESCE(e.bound_device_name, '') AS bound_device_name,
              e.bound_device_at
       FROM employees e
       LEFT JOIN branches b ON b.id = e.branch_id
       WHERE e.id = $1
       FOR UPDATE OF e`,
      [params.employeeId]
    );
    const emp = empRes.rows[0];
    if (!emp) {
      await client.query('ROLLBACK');
      return { success: false, status: 404, error: 'الموظف غير موجود في النظام' };
    }
    if (isEmployeeTerminated(emp.employment_status)) {
      await client.query('ROLLBACK');
      return {
        success: false,
        status: 403,
        device_revoked: true,
        error: '⛔ حساب هذا الموظف موقوف (منقطع عن العمل) — لا يمكن تفعيل الرابط على هذا الجهاز'
      };
    }

    const currentVersion = Math.max(1, Number(emp.qr_link_version || 1));
    const reqVersion = Math.max(1, Number(params.tokenVersion || 1));
    if (reqVersion !== currentVersion) {
      await client.query('ROLLBACK');
      return {
        success: false,
        status: 401,
        link_revoked: true,
        error: 'رابط التفعيل هذا قديم أو تم إلغاؤه من الإدارة — يرجى طلب الرابط الجديد من المدير'
      };
    }

    const empBranchId = await resolveBranchId(emp.branch_id ?? null);
    if (params.tokenBranchId && Number(params.tokenBranchId) !== empBranchId) {
      await client.query('ROLLBACK');
      return {
        success: false,
        status: 401,
        link_revoked: true,
        error: '⛔ رابط التفعيل هذا خاص بفرع آخر ولا يطابق فرع الموظف الحالي — يرجى طلب الرابط الصحيح من الإدارة'
      };
    }
    const existingBoundId = String(emp.bound_device_id || '').trim();
    let finalDeviceId = candidates[0];
    let newlyBound = false;
    let boundDeviceName = String(emp.bound_device_name || '').trim() || parsedUa.summary;
    let boundDeviceAt = emp.bound_device_at || new Date().toISOString();

    if (!existingBoundId) {
      // If this phone is ALREADY bound on another branch (e.g. NADEEM + LESS), reuse its existing canonical device_id!
      const existingOnOtherBranchRes = await client.query(
        `SELECT bound_device_id FROM employees
         WHERE bound_device_id = ANY($1::text[]) AND COALESCE(branch_id, $2) <> $2
           AND COALESCE(TRIM(employment_status), 'على رأس عمله') <> 'منقطع عن العمل'
         LIMIT 1`,
        [candidates, empBranchId]
      );
      if (existingOnOtherBranchRes.rows[0]?.bound_device_id) {
        finalDeviceId = String(existingOnOtherBranchRes.rows[0].bound_device_id).trim();
      }

      // Strictly prevent binding the same phone to two DIFFERENT active employees within the SAME branch!
      // (Allows the same employee working in both branches to activate their link in each branch cleanly.)
      const otherEmpSameBranchRes = await client.query(
        `SELECT id, name FROM employees
         WHERE bound_device_id = ANY($1::text[])
           AND COALESCE(branch_id, $2) = $2
           AND id <> $3
           AND COALESCE(TRIM(employment_status), 'على رأس عمله') <> 'منقطع عن العمل'
         LIMIT 1`,
        [Array.from(new Set([finalDeviceId, ...candidates])), empBranchId, emp.id]
      );
      if (otherEmpSameBranchRes.rows[0]) {
        await client.query('ROLLBACK');
        return {
          success: false,
          status: 403,
          device_locked: true,
          error: `⛔ هذا الجهاز معتمد ومرتبط مسبقاً بحساب موظف آخر في نفس الفرع (${otherEmpSameBranchRes.rows[0].name}) — لا يُسمح بتفعيل أكثر من رابط موظف على نفس الجهاز في نفس الفرع. يرجى مراجعة الإدارة.`
        };
      }

      const updateRes = await client.query(
        `UPDATE employees
         SET bound_device_id = $1,
             bound_device_name = $2,
             bound_device_at = NOW(),
             bound_device_ip = $3
         WHERE id = $4
         RETURNING bound_device_at, bound_device_name`,
        [finalDeviceId, parsedUa.summary, String(params.ipAddress || '').slice(0, 120), emp.id]
      );
      newlyBound = true;
      boundDeviceName = updateRes.rows[0]?.bound_device_name || parsedUa.summary;
      boundDeviceAt = updateRes.rows[0]?.bound_device_at || new Date().toISOString();
    } else if (candidates.includes(existingBoundId)) {
      // Same authorized device opening its own link again (or recovered via HttpOnly server cookie after Safari storage clear!)
      finalDeviceId = existingBoundId;
      await client.query(
        `UPDATE employees SET bound_device_ip = COALESCE(NULLIF($1, ''), bound_device_ip) WHERE id = $2`,
        [String(params.ipAddress || '').slice(0, 120), emp.id]
      );
    } else {
      await client.query('ROLLBACK');
      return {
        success: false,
        status: 403,
        device_locked: true,
        error: '⛔ تم تفعيل رابط هاتف الموظف هذا مسبقاً على جهاز آخر معتمد! لا يُسمح بالتفعيل إلا على جهاز واحد فقط (أول جهاز تم تفعيل الرابط من خلاله). في حال تغيير هاتفك، يرجى مراجعة الإدارة لإلغاء ربط الجهاز القديم.'
      };
    }

    const allBoundRows = await listBoundProfilesForDeviceIds([finalDeviceId], client);
    await client.query('COMMIT');

    const settings = await getAttendanceSettings(empBranchId);
    const hasPin = Boolean(String(emp.attendance_pin || '').trim());
    // SECURITY: Do NOT issue an active session token before PIN verification when employee has a PIN!
    const boundToken = hasPin ? '' : signEmployeeSessionToken(emp.id, currentVersion, finalDeviceId, empBranchId);
    const lunchPolicy = resolveEmployeeLunchPolicy(emp, settings.lunch_free_minutes);
    const boundProfiles = allBoundRows
      .filter((r: any) => !isEmployeeTerminated(r.employment_status))
      .map((r: any) => ({
        id: r.id,
        branch_id: r.branch_id ? Number(r.branch_id) : null,
        branch_name: String(r.branch_name || ''),
        employee_id: r.employee_id,
        name: r.name,
        job_title: r.job_title,
        has_pin: Boolean(String(r.attendance_pin || '').trim())
      }));

    return {
      success: true,
      status: 200,
      newly_bound: newlyBound,
      device_id: finalDeviceId,
      has_pin: hasPin,
      token: boundToken,
      bound_profiles: boundProfiles,
      employee: {
        id: emp.id,
        branch_id: empBranchId,
        branch_name: String(emp.branch_name || settings.shop_name || ''),
        employee_id: emp.employee_id,
        name: emp.name,
        job_title: emp.job_title,
        daily_working_hours: Number(emp.daily_working_hours || 8),
        scheduled_arrival_time: emp.scheduled_arrival_time,
        scheduled_arrival_time_2: String(emp.scheduled_arrival_time_2 || '').trim(),
        weekly_off_day: emp.weekly_off_day,
        lunch_break_allowed: lunchPolicy.lunch_break_allowed,
        lunch_free_minutes: lunchPolicy.lunch_free_minutes,
        has_pin: hasPin,
        bound_device_name: boundDeviceName,
        bound_device_at: boundDeviceAt
      }
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function resolveEmployeeByBoundDevice(
  deviceIdOrIds: string | string[],
  options?: { preferredBranchId?: number | null; preferredEmployeeId?: number | null; strictBranchId?: number | null }
) {
  await ensureAttendanceSchema();
  const candidates = normalizeCandidateDeviceIds(deviceIdOrIds);
  if (candidates.length === 0) {
    return { success: false, bound: false };
  }

  const allRows = await listBoundProfilesForDeviceIds(candidates);
  if (allRows.length === 0) {
    return { success: false, bound: false };
  }

  const activeRows = allRows.filter((r: any) => !isEmployeeTerminated(r.employment_status));
  if (activeRows.length === 0) {
    return {
      success: false,
      bound: false,
      device_revoked: true,
      error: '⛔ حساب هذا الموظف موقوف (منقطع عن العمل) — يرجى مراجعة الإدارة'
    };
  }

  const boundProfiles = activeRows.map((r: any) => ({
    id: r.id,
    branch_id: r.branch_id ? Number(r.branch_id) : null,
    branch_name: String(r.branch_name || ''),
    employee_id: r.employee_id,
    name: r.name,
    job_title: r.job_title,
    has_pin: Boolean(String(r.attendance_pin || '').trim())
  }));

  const strictBranchId = Number(options?.strictBranchId || 0);
  const prefEmpId = Number(options?.preferredEmployeeId || 0);
  const prefBranchId = Number(options?.preferredBranchId || 0);

  let emp: any = null;
  if (strictBranchId > 0) {
    emp = activeRows.find((r: any) => Number(r.branch_id || 0) === strictBranchId) || null;
    if (!emp) {
      const targetBrRes = await pool.query(`SELECT name FROM branches WHERE id = $1 LIMIT 1`, [strictBranchId]);
      const targetBranchName = String(targetBrRes.rows[0]?.name || `فرع #${strictBranchId}`);
      const boundBranchNames = Array.from(
        new Set(boundProfiles.map((p: any) => p.branch_name || `فرع #${p.branch_id}`))
      ).join('، ');
      return {
        success: true,
        bound: false,
        branch_not_activated: true,
        target_branch_id: strictBranchId,
        target_branch_name: targetBranchName,
        device_id: String(activeRows[0].bound_device_id || candidates[0]).trim(),
        bound_profiles: boundProfiles,
        error: `🔒 جهازك مفعّل لفرع (${boundBranchNames}) فقط، وغير مفعّل لفرع (${targetBranchName}) بعد — كل فرع له رابط تفعيل مستقل. يرجى فتح رابط تفعيل فرع (${targetBranchName}) المرسل من الإدارة لمرة واحدة.`
      };
    }
  } else {
    emp =
      (prefEmpId > 0 ? activeRows.find((r: any) => Number(r.id) === prefEmpId) : null) ||
      (prefBranchId > 0 ? activeRows.find((r: any) => Number(r.branch_id || 0) === prefBranchId) : null) ||
      null;
  }

  // If bound to multiple branches and no explicit preference was provided, prefer the profile with an open shift!
  if (!emp && activeRows.length > 1) {
    const activeIds = activeRows.map((r: any) => Number(r.id));
    const openShiftRes = await pool.query(
      `SELECT employee_id FROM attendance_logs
       WHERE employee_id = ANY($1::int[]) AND status IN ('active', 'on_break')
       ORDER BY check_in_at DESC LIMIT 1`,
      [activeIds]
    );
    const openEmpId = Number(openShiftRes.rows[0]?.employee_id || 0);
    if (openEmpId > 0) {
      emp = activeRows.find((r: any) => Number(r.id) === openEmpId) || null;
    }
  }
  if (!emp) {
    emp = activeRows[0];
  }

  const canonicalDeviceId = String(emp.bound_device_id || candidates[0]).trim();
  const empBranchId = await resolveBranchId(emp.branch_id ?? null);
  const settings = await getAttendanceSettings(empBranchId);
  const hasPin = Boolean(String(emp.attendance_pin || '').trim());
  const currentVersion = Math.max(1, Number(emp.qr_link_version || 1));
  const token = hasPin ? '' : signEmployeeSessionToken(emp.id, currentVersion, canonicalDeviceId, empBranchId);
  const lunchPolicy = resolveEmployeeLunchPolicy(emp, settings.lunch_free_minutes);

  return {
    success: true,
    bound: true,
    device_id: canonicalDeviceId,
    requires_pin: hasPin,
    token,
    bound_profiles: boundProfiles,
    employee: {
      id: emp.id,
      branch_id: empBranchId,
      branch_name: String(emp.branch_name || settings.shop_name || ''),
      employee_id: emp.employee_id,
      name: emp.name,
      job_title: emp.job_title,
      daily_working_hours: Number(emp.daily_working_hours || 8),
      scheduled_arrival_time: emp.scheduled_arrival_time,
      scheduled_arrival_time_2: String(emp.scheduled_arrival_time_2 || '').trim(),
      weekly_off_day: emp.weekly_off_day,
      lunch_break_allowed: lunchPolicy.lunch_break_allowed,
      lunch_free_minutes: lunchPolicy.lunch_free_minutes,
      has_pin: hasPin,
      bound_device_name: emp.bound_device_name || '',
      bound_device_at: emp.bound_device_at || null
    }
  };
}

export async function verifyEmployeeDeviceAccess(params: {
  employeeId: number;
  tokenVersion?: number;
  tokenDeviceId?: string;
  requestDeviceId?: string;
  candidateDeviceIds?: string[];
}) {
  await ensureAttendanceSchema();
  const res = await pool.query(
    `SELECT id,
            COALESCE(employment_status, 'على رأس عمله') AS employment_status,
            COALESCE(qr_link_version, 1) AS qr_link_version,
            COALESCE(bound_device_id, '') AS bound_device_id
     FROM employees WHERE id = $1`,
    [params.employeeId]
  );
  const emp = res.rows[0];
  if (!emp) {
    return { valid: false as const, status: 404, device_revoked: true, error: 'الموظف غير موجود' };
  }
  if (isEmployeeTerminated(emp.employment_status)) {
    return {
      valid: false as const,
      status: 403,
      device_revoked: true,
      error: '⛔ حساب هذا الموظف موقوف (منقطع عن العمل) — يرجى مراجعة الإدارة'
    };
  }

  const boundId = String(emp.bound_device_id || '').trim();
  const currentVersion = Math.max(1, Number(emp.qr_link_version || 1));
  if (!boundId) {
    return {
      valid: false as const,
      status: 403,
      device_revoked: true,
      error: 'هذا الجهاز غير مفعّل بعد — يرجى فتح رابط هاتف الموظف (QR) الخاص بك من الإدارة لاعتماد جهازك'
    };
  }

  if (params.tokenVersion && Number(params.tokenVersion) !== currentVersion) {
    return {
      valid: false as const,
      status: 403,
      device_revoked: true,
      error: 'تم إلغاء اعتماد هذا الجهاز من قبل الإدارة — يرجى طلب رابط التفعيل الجديد'
    };
  }

  const tokenDid = String(params.tokenDeviceId || '').trim();
  const candidates = normalizeCandidateDeviceIds(params.candidateDeviceIds, [
    String(params.requestDeviceId || ''),
    tokenDid
  ]);

  if ((tokenDid && tokenDid !== boundId) || !candidates.includes(boundId)) {
    return {
      valid: false as const,
      status: 403,
      device_locked: true,
      device_revoked: true,
      error: '⛔ هذا الجهاز غير معتمد لهذا الموظف! لا يمكن تسجيل الدوام إلا من الجهاز الأول المعتمد.'
    };
  }

  return { valid: true as const, employeeId: emp.id, boundDeviceId: boundId };
}

export async function resetEmployeeBoundDevice(employeeId: number) {
  await ensureAttendanceSchema();
  const res = await pool.query(
    `UPDATE employees
     SET bound_device_id = '',
         bound_device_name = '',
         bound_device_at = NULL,
         bound_device_ip = '',
         qr_link_version = COALESCE(qr_link_version, 1) + 1
     WHERE id = $1
     RETURNING id, branch_id, employee_id, name, job_title, phone, qr_link_version`,
    [employeeId]
  );
  const emp = res.rows[0];
  if (!emp) {
    return { success: false, status: 404, error: 'الموظف غير موجود' };
  }
  const empBranchId = await resolveBranchId(emp.branch_id ?? null);
  const newVersion = Math.max(1, Number(emp.qr_link_version || 1));
  const token = signEmployeeSessionToken(emp.id, newVersion, '', empBranchId);
  return {
    success: true,
    status: 200,
    message: `تم إلغاء ربط الجهاز القديم للموظف "${emp.name}" في هذا الفرع فقط وتوليد رابط تفعيل جديد لجهاز واحد معتمد`,
    employee: {
      id: emp.id,
      branch_id: empBranchId,
      employee_id: emp.employee_id,
      name: emp.name,
      qr_link_version: newVersion,
      personal_token: token,
      path: `/employee/attendance?branch=${empBranchId}&link=${encodeURIComponent(token)}`
    }
  };
}

export async function resolveEmployeeFromPersonalLink(employeeId: number) {
  await ensureAttendanceSchema();
  const res = await pool.query(
    `SELECT id, branch_id, employee_id, name, job_title, daily_working_hours,
            COALESCE(NULLIF(scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
            COALESCE(scheduled_arrival_time_2, '') AS scheduled_arrival_time_2,
            COALESCE(NULLIF(weekly_off_day, ''), 'الجمعة') AS weekly_off_day,
            lunch_free_minutes,
            COALESCE(lunch_break_allowed, TRUE) AS lunch_break_allowed
     FROM employees WHERE id = $1`,
    [employeeId]
  );
  const emp = res.rows[0];
  if (!emp) return null;
  const settings = await getAttendanceSettings(emp.branch_id ?? null);
  const lunchPolicy = resolveEmployeeLunchPolicy(emp, settings.lunch_free_minutes);
  return {
    id: emp.id,
    employee_id: emp.employee_id,
    name: emp.name,
    job_title: emp.job_title,
    daily_working_hours: Number(emp.daily_working_hours || 8),
    scheduled_arrival_time: emp.scheduled_arrival_time,
    scheduled_arrival_time_2: String(emp.scheduled_arrival_time_2 || '').trim(),
    weekly_off_day: emp.weekly_off_day,
    lunch_break_allowed: lunchPolicy.lunch_break_allowed,
    lunch_free_minutes: lunchPolicy.lunch_free_minutes
  };
}

// ------------------------------------------------------------------
// Employee Helpers
// ------------------------------------------------------------------
export async function getAttendanceEmployeesPublic(explicitBranchId?: number | null) {
  await ensureAttendanceSchema();
  const branchId = await resolveBranchId(explicitBranchId ?? null);
  const settings = await getAttendanceSettings(branchId);
  const res = await pool.query(
    `SELECT id, branch_id, employee_id, name, job_title, daily_working_hours,
            COALESCE(NULLIF(scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
            COALESCE(scheduled_arrival_time_2, '') AS scheduled_arrival_time_2,
            COALESCE(NULLIF(weekly_off_day, ''), 'الجمعة') AS weekly_off_day,
            COALESCE(employment_status, 'على رأس عمله') AS employment_status,
            lunch_free_minutes,
            COALESCE(lunch_break_allowed, TRUE) AS lunch_break_allowed,
            CASE WHEN COALESCE(TRIM(attendance_pin), '') != '' THEN TRUE ELSE FALSE END AS has_pin
     FROM employees
     WHERE branch_id = $1 AND COALESCE(TRIM(employment_status), 'على رأس عمله') <> 'منقطع عن العمل'
     ORDER BY id ASC`,
    [branchId]
  );
  const mapped = res.rows.map((e) => {
    const lunchPolicy = resolveEmployeeLunchPolicy(e, settings.lunch_free_minutes);
    return {
      ...e,
      daily_working_hours: Number(e.daily_working_hours || 8),
      lunch_break_allowed: lunchPolicy.lunch_break_allowed,
      effective_lunch_free_minutes: lunchPolicy.lunch_free_minutes
    };
  });
  mapped.sort((a, b) => {
    const aId = String(a?.employee_id || '').trim();
    const bId = String(b?.employee_id || '').trim();
    if (!aId && !bId) return 0;
    if (!aId) return 1;
    if (!bId) return -1;
    return aId.localeCompare(bId, undefined, { numeric: true, sensitivity: 'base' });
  });
  return mapped;
}

export async function loginAttendanceEmployee(
  employeeId: number,
  pin?: string,
  deviceIdOrIds?: string | string[]
) {
  await ensureAttendanceSchema();
  const candidates = normalizeCandidateDeviceIds(deviceIdOrIds);
  const res = await pool.query(
    `SELECT e.id, e.branch_id, COALESCE(b.name, '') AS branch_name,
            e.employee_id, e.name, e.job_title, e.daily_working_hours,
            COALESCE(e.employment_status, 'على رأس عمله') AS employment_status,
            COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
            COALESCE(e.scheduled_arrival_time_2, '') AS scheduled_arrival_time_2,
            COALESCE(NULLIF(e.weekly_off_day, ''), 'الجمعة') AS weekly_off_day,
            e.attendance_pin, e.lunch_free_minutes,
            COALESCE(e.lunch_break_allowed, TRUE) AS lunch_break_allowed,
            COALESCE(e.qr_link_version, 1) AS qr_link_version,
            COALESCE(e.bound_device_id, '') AS bound_device_id,
            COALESCE(e.bound_device_name, '') AS bound_device_name,
            e.bound_device_at
     FROM employees e
     LEFT JOIN branches b ON b.id = e.branch_id
     WHERE e.id = $1`,
    [employeeId]
  );
  const emp = res.rows[0];
  if (!emp) {
    return { success: false, status: 404, error: 'الموظف غير موجود' };
  }
  if (isEmployeeTerminated(emp.employment_status)) {
    return {
      success: false,
      status: 403,
      device_locked: true,
      error: '⛔ حساب هذا الموظف موقوف (منقطع عن العمل) — يرجى مراجعة الإدارة'
    };
  }

  const boundId = String(emp.bound_device_id || '').trim();
  if (!boundId || !candidates.includes(boundId)) {
    return {
      success: false,
      status: 403,
      device_locked: true,
      error: '⛔ هذا الجهاز غير معتمد لهذا الموظف! يرجى فتح رابط هاتف الموظف (QR) الخاص بك من الإدارة.'
    };
  }

  const requiredPin = String(emp.attendance_pin || '').trim();
  if (requiredPin && !safeVerifyPin(String(pin || ''), requiredPin)) {
    return { success: false, status: 401, error: 'رمز الدخول (PIN) الخاص بالموظف غير صحيح' };
  }

  const empBranchId = await resolveBranchId(emp.branch_id ?? null);
  const settings = await getAttendanceSettings(empBranchId);
  const currentVersion = Math.max(1, Number(emp.qr_link_version || 1));
  const token = signEmployeeSessionToken(emp.id, currentVersion, boundId, empBranchId);
  const lunchPolicy = resolveEmployeeLunchPolicy(emp, settings.lunch_free_minutes);
  const allBoundRows = await listBoundProfilesForDeviceIds([boundId]);
  const boundProfiles = allBoundRows
    .filter((r: any) => !isEmployeeTerminated(r.employment_status))
    .map((r: any) => ({
      id: r.id,
      branch_id: r.branch_id ? Number(r.branch_id) : null,
      branch_name: String(r.branch_name || ''),
      employee_id: r.employee_id,
      name: r.name,
      job_title: r.job_title,
      has_pin: Boolean(String(r.attendance_pin || '').trim())
    }));
  return {
    success: true,
    status: 200,
    device_id: boundId,
    token,
    bound_profiles: boundProfiles,
    employee: {
      id: emp.id,
      branch_id: empBranchId,
      branch_name: String(emp.branch_name || settings.shop_name || ''),
      employee_id: emp.employee_id,
      name: emp.name,
      job_title: emp.job_title,
      daily_working_hours: Number(emp.daily_working_hours || 8),
      scheduled_arrival_time: emp.scheduled_arrival_time,
      scheduled_arrival_time_2: String(emp.scheduled_arrival_time_2 || '').trim(),
      weekly_off_day: emp.weekly_off_day,
      lunch_break_allowed: lunchPolicy.lunch_break_allowed,
      lunch_free_minutes: lunchPolicy.lunch_free_minutes,
      has_pin: Boolean(requiredPin),
      bound_device_name: emp.bound_device_name || '',
      bound_device_at: emp.bound_device_at || null
    }
  };
}

export async function updateEmployeeAttendanceSchedule(
  employeeId: number,
  data: {
    scheduled_arrival_time?: string;
    scheduled_arrival_time_2?: string;
    daily_working_hours?: number;
    weekly_off_day?: string;
    attendance_pin?: string;
    lunch_free_minutes?: number | null | '';
    lunch_break_allowed?: boolean;
  }
) {
  await ensureAttendanceSchema();
  const existingRes = await pool.query(`SELECT * FROM employees WHERE id = $1`, [employeeId]);
  const emp = existingRes.rows[0];
  if (!emp) throw new Error('الموظف غير موجود');

  const arrivalTime =
    data.scheduled_arrival_time && /^\d{1,2}:\d{2}/.test(data.scheduled_arrival_time.trim())
      ? data.scheduled_arrival_time.trim().slice(0, 5)
      : emp.scheduled_arrival_time || '09:00';
  const arrivalTime2 =
    data.scheduled_arrival_time_2 !== undefined
      ? (/^\d{1,2}:\d{2}/.test(String(data.scheduled_arrival_time_2 || '').trim())
          ? String(data.scheduled_arrival_time_2).trim().slice(0, 5)
          : '')
      : String(emp.scheduled_arrival_time_2 || '').trim();
  const dailyHours =
    data.daily_working_hours !== undefined && Number(data.daily_working_hours) > 0
      ? Math.min(24, Math.max(1, Number(data.daily_working_hours)))
      : Number(emp.daily_working_hours || 8);
  const weeklyOff =
    data.weekly_off_day !== undefined ? String(data.weekly_off_day).trim() : emp.weekly_off_day || 'الجمعة';
  const pin =
    data.attendance_pin !== undefined ? String(data.attendance_pin).trim() : emp.attendance_pin || '';
  const lunchFree =
    data.lunch_free_minutes === '' || data.lunch_free_minutes === null
      ? null
      : data.lunch_free_minutes !== undefined && !Number.isNaN(Number(data.lunch_free_minutes))
        ? Math.min(180, Math.max(0, Math.round(Number(data.lunch_free_minutes))))
        : emp.lunch_free_minutes;
  const lunchAllowed =
    data.lunch_break_allowed !== undefined
      ? normalizeLunchBreakAllowed(data.lunch_break_allowed)
      : normalizeLunchBreakAllowed(emp.lunch_break_allowed);

  const monthlyHours = Math.round(dailyHours * 30 * 100) / 100;

  const res = await pool.query(
    `UPDATE employees
     SET scheduled_arrival_time = $1,
         scheduled_arrival_time_2 = $2,
         daily_working_hours = $3::numeric,
         monthly_working_hours = $4::numeric,
         weekly_off_day = $5,
         attendance_pin = $6,
         lunch_free_minutes = $7,
         lunch_break_allowed = $8
     WHERE id = $9
     RETURNING id, employee_id, name, job_title, daily_working_hours,
               scheduled_arrival_time, COALESCE(scheduled_arrival_time_2, '') AS scheduled_arrival_time_2,
               weekly_off_day, attendance_pin, lunch_free_minutes,
               COALESCE(lunch_break_allowed, TRUE) AS lunch_break_allowed`,
    [arrivalTime, arrivalTime2, dailyHours, monthlyHours, weeklyOff, pin, lunchFree, lunchAllowed, employeeId]
  );

  // Reconcile previous attendance rows for this employee so each check-in uses the closest suggested arrival time
  await reconcileEmployeeScheduledArrivals(employeeId, [emp.scheduled_arrival_time, emp.scheduled_arrival_time_2]);

  return res.rows[0];
}

// ------------------------------------------------------------------
// Enrich Attendance Log with Breaks & Remaining Free Lunch
// ------------------------------------------------------------------
async function enrichLog(log: any, lunchAllowanceMinutes: number) {
  if (!log) return null;
  const breaksRes = await pool.query(
    `SELECT * FROM attendance_breaks WHERE attendance_log_id = $1 ORDER BY departed_at ASC`,
    [log.id]
  );
  const breaks = breaksRes.rows || [];
  const openBreak = breaks.find((b) => !b.returned_at) || null;
  const closedDeductibleSec = breaks
    .filter((b) => Boolean(b.returned_at))
    .reduce((sum, b) => sum + Number(b.deductible_seconds || 0), 0);
  const usedFreeLunchSec = breaks
    .filter((b) => Boolean(b.returned_at) && b.break_type === 'lunch')
    .reduce((sum, b) => sum + Number(b.free_seconds || 0), 0);
  const lunchAllowanceSec = Math.max(0, Math.round(lunchAllowanceMinutes * 60));
  const remainingFreeLunchSec = Math.max(0, lunchAllowanceSec - usedFreeLunchSec);

  return {
    ...log,
    employee_notes: String(log.employee_notes || ''),
    total_shift_seconds: Number(log.total_shift_seconds || 0),
    deductible_break_seconds: Number(log.deductible_break_seconds || closedDeductibleSec || 0),
    free_lunch_seconds: Number(log.free_lunch_seconds || usedFreeLunchSec || 0),
    net_work_seconds: Number(log.net_work_seconds || 0),
    closed_deductible_seconds: closedDeductibleSec,
    lunch_allowance_seconds: lunchAllowanceSec,
    remaining_free_lunch_seconds: remainingFreeLunchSec,
    breaks,
    open_break: openBreak
  };
}

// ------------------------------------------------------------------
// Get Complete Employee Attendance Status (Safe for Polling!)
// ------------------------------------------------------------------
export async function getEmployeeAttendanceStatus(employeeId: number, monthParam?: string) {
  await ensureAttendanceSchema();
  const empRes = await pool.query(
    `SELECT e.id, e.branch_id, COALESCE(b.name, '') AS branch_name,
            e.employee_id, e.name, e.job_title, e.daily_working_hours,
            COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
            COALESCE(e.scheduled_arrival_time_2, '') AS scheduled_arrival_time_2,
            COALESCE(NULLIF(e.weekly_off_day, ''), 'الجمعة') AS weekly_off_day,
            e.lunch_free_minutes,
            COALESCE(e.lunch_break_allowed, TRUE) AS lunch_break_allowed
     FROM employees e
     LEFT JOIN branches b ON b.id = e.branch_id
     WHERE e.id = $1`,
    [employeeId]
  );
  const emp = empRes.rows[0];
  if (!emp) throw new Error('الموظف غير موجود');
  const empBranchId = await resolveBranchId(emp.branch_id ?? null);
  const settings = await getAttendanceSettings(empBranchId);

  const lunchPolicy = resolveEmployeeLunchPolicy(emp, settings.lunch_free_minutes);
  const lunchMinutes = lunchPolicy.lunch_free_minutes;

  const todayAmman = getAmmanDateString();
  const targetMonth =
    monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : getAmmanMonthString();

  // 1. Check for ANY open shift (supports overnight shifts crossing midnight!)
  const openRes = await pool.query(
    `SELECT * FROM attendance_logs
     WHERE employee_id = $1 AND status IN ('active', 'on_break')
     ORDER BY check_in_at DESC
     LIMIT 1`,
    [employeeId]
  );
  const openLogRow = openRes.rows[0] || null;

  // 2. Check for today's completed shift (never reactivated!)
  const todayCompletedRes = await pool.query(
    `SELECT * FROM attendance_logs
     WHERE employee_id = $1 AND work_date = $2 AND status = 'completed'
     LIMIT 1`,
    [employeeId, todayAmman]
  );
  const todayCompletedRow = todayCompletedRes.rows[0] || null;

  let state: 'not_checked_in' | 'active' | 'on_break' | 'completed' = 'not_checked_in';
  let active_checkin_log: any = null;
  let completed_log: any = null;
  let early_checkin_status: 'none' | 'pending' | 'approved' | 'rejected' = 'none';
  let early_checkin_request: any = null;

  if (openLogRow) {
    active_checkin_log = await enrichLog(openLogRow, lunchMinutes);
    state = openLogRow.status === 'on_break' ? 'on_break' : 'active';
    early_checkin_status = 'none';
  } else if (todayCompletedRow) {
    // Completed shift: ALWAYS keep state = completed and early_checkin_status = 'none'
    completed_log = await enrichLog(todayCompletedRow, lunchMinutes);
    state = 'completed';
    active_checkin_log = null;
    early_checkin_status = 'none';
  } else {
    // Check early check-in request for today only when no shift exists today
    const earlyRes = await pool.query(
      `SELECT * FROM early_checkin_requests
       WHERE employee_id = $1 AND work_date = $2
       LIMIT 1`,
      [employeeId, todayAmman]
    );
    const req = earlyRes.rows[0] || null;
    if (req && (req.status === 'pending' || req.status === 'rejected')) {
      early_checkin_status = req.status;
      early_checkin_request = req;
    } else {
      early_checkin_status = 'none';
    }
  }

  const todayRefCheckIn =
    openLogRow?.work_date === todayAmman && openLogRow?.check_in_at
      ? getAmmanShortTime(new Date(openLogRow.check_in_at))
      : todayCompletedRow?.check_in_at
        ? getAmmanShortTime(new Date(todayCompletedRow.check_in_at))
        : getAmmanShortTime();
  const todayEffectiveArrival = await getEffectiveScheduledArrival(
    employeeId,
    todayAmman,
    emp.scheduled_arrival_time,
    emp.scheduled_arrival_time_2,
    todayRefCheckIn
  );

  // 3. Monthly attendance movements (joined with per-day scheduled_arrival_time & ERP lunch fallback)
  const monthLogsRes = await pool.query(
    `SELECT l.*,
            NULLIF((SELECT ea.scheduled_arrival_time FROM employee_attendance ea
                    WHERE ea.employee_id = l.employee_id AND ea.work_date = l.work_date
                    ORDER BY ea.id ASC LIMIT 1), '') AS ea_scheduled_arrival_time,
            NULLIF((SELECT ea.lunch_out FROM employee_attendance ea
                    WHERE ea.employee_id = l.employee_id AND ea.work_date = l.work_date
                    ORDER BY CASE WHEN COALESCE(TRIM(ea.lunch_out), '') <> '' THEN 0 ELSE 1 END, ea.id ASC LIMIT 1), '') AS ea_lunch_out,
            NULLIF((SELECT ea.lunch_in FROM employee_attendance ea
                    WHERE ea.employee_id = l.employee_id AND ea.work_date = l.work_date
                    ORDER BY CASE WHEN COALESCE(TRIM(ea.lunch_in), '') <> '' THEN 0 ELSE 1 END, ea.id ASC LIMIT 1), '') AS ea_lunch_in,
            COALESCE((SELECT ea.lunch_break_hours FROM employee_attendance ea
                      WHERE ea.employee_id = l.employee_id AND ea.work_date = l.work_date
                      ORDER BY CASE WHEN COALESCE(TRIM(ea.lunch_out), '') <> '' THEN 0 ELSE 1 END, ea.id ASC LIMIT 1), 0) AS ea_lunch_break_hours,
            COALESCE(
              (SELECT json_agg(
                json_build_object(
                  'id', b.id,
                  'break_type', b.break_type,
                  'departed_at', b.departed_at,
                  'returned_at', b.returned_at,
                  'total_seconds', b.total_seconds,
                  'free_seconds', b.free_seconds,
                  'deductible_seconds', b.deductible_seconds
                ) ORDER BY b.departed_at ASC
              ) FROM attendance_breaks b WHERE b.attendance_log_id = l.id),
              '[]'::json
            ) AS breaks
     FROM attendance_logs l
     WHERE l.employee_id = $1 AND l.work_date LIKE $2
     ORDER BY l.work_date DESC, l.check_in_at DESC`,
    [employeeId, `${targetMonth}-%`]
  );

  const monthly_logs = monthLogsRes.rows.map((r) => {
    const inShort = r.check_in_at ? getAmmanShortTime(new Date(r.check_in_at)) : '';
    const eaSched = normalizeArrivalHHMM(r.ea_scheduled_arrival_time);
    const effectiveSched =
      eaSched && !isSuggestedOrDefaultArrival(eaSched, emp.scheduled_arrival_time, emp.scheduled_arrival_time_2)
        ? eaSched
        : eaSched || resolveClosestScheduledArrival(inShort, emp.scheduled_arrival_time, emp.scheduled_arrival_time_2);
    const breaksArr = Array.isArray(r.breaks) ? r.breaks : [];
    const lunchBreaks = breaksArr.filter((b: any) => b?.break_type === 'lunch');
    const firstLunch = lunchBreaks[0] || null;
    const lastLunch = lunchBreaks.length > 0 ? lunchBreaks[lunchBreaks.length - 1] : null;
    const lunchOutStr = firstLunch?.departed_at
      ? getAmmanShortTime(new Date(firstLunch.departed_at))
      : String(r.ea_lunch_out || '').trim();
    const lunchInStr = lastLunch?.returned_at
      ? getAmmanShortTime(new Date(lastLunch.returned_at))
      : String(r.ea_lunch_in || '').trim();
    return {
      ...r,
      breaks: breaksArr,
      lunch_out: lunchOutStr,
      lunch_in: lunchInStr,
      lunch_break_hours: Number(r.ea_lunch_break_hours || 0),
      scheduled_arrival_time: effectiveSched,
      employee_notes: String(r.employee_notes || ''),
      total_shift_seconds: Number(r.total_shift_seconds || 0),
      deductible_break_seconds: Number(r.deductible_break_seconds || 0),
      free_lunch_seconds: Number(r.free_lunch_seconds || 0),
      net_work_seconds: Number(r.net_work_seconds || 0)
    };
  });

  let todayEmployeeNote = String(
    active_checkin_log?.employee_notes || completed_log?.employee_notes || ''
  ).trim();
  if (!todayEmployeeNote && !active_checkin_log && !completed_log) {
    const preNoteRes = await pool.query(
      `SELECT employee_notes FROM employee_attendance
       WHERE employee_id = $1 AND work_date = $2 AND COALESCE(TRIM(employee_notes), '') <> ''
       ORDER BY id ASC LIMIT 1`,
      [employeeId, todayAmman]
    );
    todayEmployeeNote = String(preNoteRes.rows[0]?.employee_notes || early_checkin_request?.notes || '').trim();
  }

  const monthly_summary = {
    month: targetMonth,
    total_days: monthly_logs.length,
    completed_days: monthly_logs.filter((l) => l.status === 'completed').length,
    total_net_seconds: monthly_logs.reduce((s, l) => s + Number(l.net_work_seconds || 0), 0),
    total_deductible_break_seconds: monthly_logs.reduce((s, l) => s + Number(l.deductible_break_seconds || 0), 0)
  };

  return {
    success: true,
    serverTime: Date.now(),
    ammanDate: todayAmman,
    shop_name: emp.branch_name || settings.shop_name,
    branch_id: empBranchId,
    branch_name: emp.branch_name || settings.shop_name,
    require_qr_for_lunch_depart: settings.require_qr_for_lunch_depart,
    today_employee_note: todayEmployeeNote,
    employee: {
      id: emp.id,
      branch_id: empBranchId,
      branch_name: emp.branch_name || settings.shop_name,
      employee_id: emp.employee_id,
      name: emp.name,
      job_title: emp.job_title,
      daily_working_hours: Number(emp.daily_working_hours || 8),
      scheduled_arrival_time: todayEffectiveArrival,
      scheduled_arrival_time_1: normalizeArrivalHHMM(emp.scheduled_arrival_time) || '09:00',
      scheduled_arrival_time_2: normalizeArrivalHHMM(emp.scheduled_arrival_time_2),
      weekly_off_day: emp.weekly_off_day,
      lunch_break_allowed: lunchPolicy.lunch_break_allowed,
      lunch_free_minutes: lunchMinutes
    },
    state,
    active_checkin_log,
    completed_log,
    early_checkin_status,
    early_checkin_request,
    monthly_logs,
    monthly_summary
  };
}

// ------------------------------------------------------------------
// Check-In Action (POST /api/attendance/check-in)
// ------------------------------------------------------------------
export async function performAttendanceCheckIn(params: {
  employeeId: number;
  qrToken: string;
}) {
  await ensureAttendanceSchema();
  const empRes = await pool.query(
    `SELECT id, branch_id, employee_id, name, daily_working_hours,
            COALESCE(NULLIF(scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
            COALESCE(scheduled_arrival_time_2, '') AS scheduled_arrival_time_2
     FROM employees WHERE id = $1`,
    [params.employeeId]
  );
  const emp = empRes.rows[0];
  if (!emp) {
    return { success: false, status: 404, error: 'الموظف غير موجود' };
  }

  const empBranchId = await resolveBranchId(emp.branch_id ?? null);
  const qr = await verifyAndValidateQr(params.qrToken, empBranchId);
  if (!qr.valid) {
    return { success: false, status: 400, error: qr.error, expired: qr.expired };
  }

  const todayAmman = getAmmanDateString();

  // Check if there is already an open shift (today or overnight)
  const openRes = await pool.query(
    `SELECT id, work_date, status FROM attendance_logs
     WHERE employee_id = $1 AND status IN ('active', 'on_break')
     LIMIT 1`,
    [params.employeeId]
  );
  if (openRes.rows[0]) {
    return { success: false, status: 409, error: 'لديك دوام نشط حالياً بالفعل — لا يمكن تسجيل دخول مكرر' };
  }

  // Check if today's shift is already completed (never overwrite completed!)
  const completedRes = await pool.query(
    `SELECT id FROM attendance_logs
     WHERE employee_id = $1 AND work_date = $2 AND status = 'completed'
     LIMIT 1`,
    [params.employeeId, todayAmman]
  );
  if (completedRes.rows[0]) {
    return { success: false, status: 409, error: 'تم تسجيل وإنهاء دوامك لهذا اليوم بالفعل' };
  }

  // Check arrival against the closest suggested arrival time (or custom per-day override)
  const nowMinutes = getAmmanMinutesFromMidnight();
  const nowShort = getAmmanShortTime();
  const effectiveScheduledArrival = await getEffectiveScheduledArrival(
    params.employeeId,
    todayAmman,
    emp.scheduled_arrival_time,
    emp.scheduled_arrival_time_2,
    nowShort
  );
  const scheduledMinutes = parseTimeToMinutes(effectiveScheduledArrival);
  const grace = Number(qr.settings.early_checkin_grace_minutes || 0);

  let isEarly = false;
  let earlyMinutes = 0;
  let lateMinutes = 0;
  if (scheduledMinutes !== null) {
    if (nowMinutes < scheduledMinutes - grace) {
      isEarly = true;
      earlyMinutes = scheduledMinutes - nowMinutes;
    } else if (nowMinutes > scheduledMinutes) {
      lateMinutes = nowMinutes - scheduledMinutes;
    }
  }

  if (isEarly) {
    const reqRes = await pool.query(
      `SELECT * FROM early_checkin_requests
       WHERE employee_id = $1 AND work_date = $2
       LIMIT 1`,
      [params.employeeId, todayAmman]
    );
    const existingReq = reqRes.rows[0];

    if (!existingReq || existingReq.status !== 'approved') {
      const upsertedReq = await pool.query(
        `INSERT INTO early_checkin_requests (
          employee_id, work_date, requested_at, scheduled_arrival_time,
          early_minutes, status, reviewed_at, qr_device_id
        ) VALUES ($1, $2, NOW(), $3, $4, 'pending', NULL, $5)
        ON CONFLICT (employee_id, work_date) DO UPDATE SET
          requested_at = CASE
            WHEN early_checkin_requests.status = 'pending' THEN early_checkin_requests.requested_at
            ELSE NOW()
          END,
          scheduled_arrival_time = EXCLUDED.scheduled_arrival_time,
          early_minutes = EXCLUDED.early_minutes,
          status = 'pending',
          reviewed_at = NULL,
          qr_device_id = EXCLUDED.qr_device_id
        RETURNING *`,
        [params.employeeId, todayAmman, effectiveScheduledArrival, earlyMinutes, qr.deviceId]
      );

      const fullStatus = await getEmployeeAttendanceStatus(params.employeeId);
      return {
        success: false,
        status: 200,
        early_checkin_required: true,
        early_checkin_status: 'pending',
        early_checkin_request: upsertedReq.rows[0],
        message: `حضرت مبكراً قبل موعد وصولك المعتمد (${effectiveScheduledArrival}) بـ ${earlyMinutes} دقيقة. تم إرسال أمر/طلب موافقة على دخولك للمدير تلقائياً، وفور الموافقة يبدأ دوامك.`,
        attendance: fullStatus
      };
    }
  }

  // Safe Upsert preventing duplicate records for the same employee + work_date
  const client = await pool.connect();
  let createdLogId: number;
  try {
    await client.query('BEGIN');

    const earlyReqRes = await client.query(
      `SELECT id FROM early_checkin_requests
       WHERE employee_id = $1 AND work_date = $2 AND status = 'approved'
       LIMIT 1`,
      [params.employeeId, todayAmman]
    );
    const earlyApprovalId = earlyReqRes.rows[0]?.id || null;

    const preNoteRes = await client.query(
      `SELECT employee_notes FROM employee_attendance
       WHERE employee_id = $1 AND work_date = $2 AND COALESCE(TRIM(employee_notes), '') <> ''
       ORDER BY id ASC LIMIT 1`,
      [params.employeeId, todayAmman]
    );
    const preExistingEmpNote = String(preNoteRes.rows[0]?.employee_notes || '').trim();

    const upsertRes = await client.query(
      `INSERT INTO attendance_logs (
        employee_id, work_date, status, check_in_at,
        total_shift_seconds, deductible_break_seconds, free_lunch_seconds, net_work_seconds,
        is_early_checkin, early_approval_id, check_in_device_id, employee_notes, updated_at
      ) VALUES ($1, $2, 'active', NOW(), 0, 0, 0, 0, $3, $4, $5, $6, NOW())
      ON CONFLICT (employee_id, work_date) DO UPDATE SET
        status = CASE WHEN attendance_logs.status = 'completed' THEN 'completed' ELSE 'active' END,
        check_in_at = CASE WHEN attendance_logs.status = 'completed' THEN attendance_logs.check_in_at ELSE NOW() END,
        check_in_device_id = EXCLUDED.check_in_device_id,
        employee_notes = COALESCE(NULLIF(attendance_logs.employee_notes, ''), EXCLUDED.employee_notes),
        updated_at = NOW()
      RETURNING *`,
      [params.employeeId, todayAmman, Boolean(earlyApprovalId), earlyApprovalId, qr.deviceId, preExistingEmpNote]
    );

    const logRow = upsertRes.rows[0];
    if (logRow.status === 'completed') {
      await client.query('ROLLBACK');
      return { success: false, status: 409, error: 'تم إنهاء دوامك لهذا اليوم بالفعل' };
    }

    createdLogId = logRow.id;

    if (earlyApprovalId) {
      await client.query(
        `UPDATE early_checkin_requests SET status = 'consumed' WHERE id = $1`,
        [earlyApprovalId]
      );
    }

    // Atomically mirror QR check-in into employee_attendance inside the same transaction
    await syncLogToErpAttendance(createdLogId, client);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const fullStatus = await getEmployeeAttendanceStatus(params.employeeId);
  return {
    success: true,
    status: 200,
    late_minutes: lateMinutes,
    scheduled_arrival_time: effectiveScheduledArrival,
    message:
      lateMinutes > 0
        ? `تم تسجيل الدخول (تأخير ${lateMinutes} دقيقة عن موعد الوصول ${effectiveScheduledArrival})`
        : 'تم تسجيل الدخول بنجاح — نتمنى لك يوماً موفقاً!',
    attendance: fullStatus
  };
}

// ------------------------------------------------------------------
// Attendance Actions: depart | return | check_out (POST /api/attendance/action)
// ------------------------------------------------------------------
export async function performAttendanceAction(params: {
  employeeId: number;
  action: 'depart' | 'return' | 'check_out';
  breakType?: 'regular' | 'lunch';
  qrToken?: string;
  notes?: string;
}) {
  await ensureAttendanceSchema();

  const { employeeId, action } = params;
  if (!['depart', 'return', 'check_out'].includes(action)) {
    return { success: false, status: 400, error: 'الإجراء المطلوب غير صالح' };
  }

  const empRes = await pool.query(
    `SELECT id, branch_id, name, lunch_free_minutes, COALESCE(lunch_break_allowed, TRUE) AS lunch_break_allowed FROM employees WHERE id = $1`,
    [employeeId]
  );
  const emp = empRes.rows[0];
  if (!emp) return { success: false, status: 404, error: 'الموظف غير موجود' };

  const empBranchId = await resolveBranchId(emp.branch_id ?? null);
  const settings = await getAttendanceSettings(empBranchId);
  const normalizedBreakType = params.breakType === 'lunch' ? 'lunch' : 'regular';
  const lunchPolicy = resolveEmployeeLunchPolicy(emp, settings.lunch_free_minutes);

  if (action === 'depart' && normalizedBreakType === 'lunch' && !lunchPolicy.lunch_break_allowed) {
    return {
      success: false,
      status: 400,
      error: 'غير مصرّح لك باستراحة غداء حسب إعدادات دوامك — يمكنك تسجيل مغادرة استراحة عادية فقط'
    };
  }

  const requiresQr =
    action === 'return' ||
    action === 'check_out' ||
    (action === 'depart' && normalizedBreakType === 'lunch' && settings.require_qr_for_lunch_depart);

  let verifiedDeviceId = '';
  if (requiresQr) {
    if (!String(params.qrToken || '').trim()) {
      return {
        success: false,
        status: 400,
        error:
          action === 'depart' && normalizedBreakType === 'lunch'
            ? 'يتطلب الخروج لاستراحة الغداء مسح رمز QR من شاشة المحل أولاً'
            : 'يرجى مسح رمز QR المتجدد من شاشة المحل أولاً'
      };
    }
    const qr = await verifyAndValidateQr(params.qrToken || '', empBranchId);
    if (!qr.valid) {
      return { success: false, status: 400, error: qr.error, expired: qr.expired };
    }
    verifiedDeviceId = qr.deviceId;
  }

  const lunchFreeMinutes = lunchPolicy.lunch_free_minutes;
  const lunchAllowanceSec = Math.max(0, Math.round(lunchFreeMinutes * 60));

  const client = await pool.connect();
  let updatedLogId: number | null = null;
  let message = '';

  try {
    await client.query('BEGIN');

    // Lock open shift row (supports overnight shifts across midnight!)
    const logRes = await client.query(
      `SELECT * FROM attendance_logs
       WHERE employee_id = $1 AND status IN ('active', 'on_break')
       ORDER BY check_in_at DESC
       LIMIT 1
       FOR UPDATE`,
      [employeeId]
    );
    const activeLog = logRes.rows[0];
    if (!activeLog) {
      await client.query('ROLLBACK');
      return { success: false, status: 409, error: 'لا يوجد دوام نشط حالياً لتنفيذ هذا الإجراء' };
    }
    updatedLogId = activeLog.id;

    const breaksRes = await client.query(
      `SELECT * FROM attendance_breaks WHERE attendance_log_id = $1 ORDER BY departed_at ASC`,
      [activeLog.id]
    );
    const allBreaks = breaksRes.rows || [];
    const openBreak = allBreaks.find((b) => !b.returned_at) || null;

    if (action === 'depart') {
      if (activeLog.status === 'on_break' || openBreak) {
        await client.query('ROLLBACK');
        return { success: false, status: 409, error: 'أنت في مغادرة مؤقتة بالفعل' };
      }

      const breakType = normalizedBreakType;
      await client.query(
        `INSERT INTO attendance_breaks (
          attendance_log_id, employee_id, break_type, departed_at, depart_device_id, notes
        ) VALUES ($1, $2, $3, NOW(), $4, $5)`,
        [activeLog.id, employeeId, breakType, verifiedDeviceId, String(params.notes || '').trim()]
      );

      await client.query(
        `UPDATE attendance_logs SET status = 'on_break', updated_at = NOW() WHERE id = $1`,
        [activeLog.id]
      );

      message =
        breakType === 'lunch'
          ? settings.require_qr_for_lunch_depart
            ? `تم تسجيل مغادرة استراحة الغداء عبر QR (مدة مجانية حتى ${lunchFreeMinutes} دقيقة)`
            : `تم تسجيل مغادرة غداء (مدة مجانية حتى ${lunchFreeMinutes} دقيقة)`
          : 'تم تسجيل مغادرة استراحة عادية وتم إيقاف عداد الدوام';
    } else if (action === 'return') {
      if (!openBreak) {
        await client.query('ROLLBACK');
        return { success: false, status: 409, error: 'لا توجد مغادرة مفتوحة للعودة منها' };
      }

      const nowMs = Date.now();
      const departedMs = new Date(openBreak.departed_at).getTime();
      const totalSec = Math.max(0, Math.floor((nowMs - departedMs) / 1000));

      const usedFreeLunchSec = allBreaks
        .filter((b) => Boolean(b.returned_at) && b.break_type === 'lunch')
        .reduce((sum, b) => sum + Number(b.free_seconds || 0), 0);

      let freeSec = 0;
      if (openBreak.break_type === 'lunch') {
        const remainingFree = Math.max(0, lunchAllowanceSec - usedFreeLunchSec);
        freeSec = Math.min(totalSec, remainingFree);
      }
      const deductibleSec = Math.max(0, totalSec - freeSec);

      await client.query(
        `UPDATE attendance_breaks
         SET returned_at = NOW(),
             total_seconds = $1,
             free_seconds = $2,
             deductible_seconds = $3,
             return_device_id = $4
         WHERE id = $5`,
        [totalSec, freeSec, deductibleSec, verifiedDeviceId, openBreak.id]
      );

      const totalsRes = await client.query(
        `SELECT COALESCE(SUM(deductible_seconds), 0) AS total_deductible,
                COALESCE(SUM(free_seconds), 0) AS total_free
         FROM attendance_breaks
         WHERE attendance_log_id = $1`,
        [activeLog.id]
      );
      const totalDeductible = Number(totalsRes.rows[0]?.total_deductible || 0);
      const totalFree = Number(totalsRes.rows[0]?.total_free || 0);

      await client.query(
        `UPDATE attendance_logs
         SET status = 'active',
             deductible_break_seconds = $1,
             free_lunch_seconds = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [totalDeductible, totalFree, activeLog.id]
      );

      message =
        deductibleSec > 0
          ? `تم تسجيل العودة من المغادرة بنجاح (الوقت المخصوم: ${Math.ceil(deductibleSec / 60)} دقيقة)`
          : 'تم تسجيل العودة من استراحة الغداء ضمن المدة المجانية (دون أي خصم)';
    } else if (action === 'check_out') {
      const nowDate = new Date();
      const nowMs = nowDate.getTime();

      // Auto-close any open break at check-out time
      if (openBreak) {
        const departedMs = new Date(openBreak.departed_at).getTime();
        const totalSec = Math.max(0, Math.floor((nowMs - departedMs) / 1000));
        const usedFreeLunchSec = allBreaks
          .filter((b) => Boolean(b.returned_at) && b.break_type === 'lunch')
          .reduce((sum, b) => sum + Number(b.free_seconds || 0), 0);

        let freeSec = 0;
        if (openBreak.break_type === 'lunch') {
          const remainingFree = Math.max(0, lunchAllowanceSec - usedFreeLunchSec);
          freeSec = Math.min(totalSec, remainingFree);
        }
        const deductibleSec = Math.max(0, totalSec - freeSec);

        await client.query(
          `UPDATE attendance_breaks
           SET returned_at = $1,
               total_seconds = $2,
               free_seconds = $3,
               deductible_seconds = $4,
               return_device_id = $5
           WHERE id = $6`,
          [nowDate.toISOString(), totalSec, freeSec, deductibleSec, verifiedDeviceId, openBreak.id]
        );
      }

      const totalsRes = await client.query(
        `SELECT COALESCE(SUM(deductible_seconds), 0) AS total_deductible,
                COALESCE(SUM(free_seconds), 0) AS total_free
         FROM attendance_breaks
         WHERE attendance_log_id = $1`,
        [activeLog.id]
      );
      const totalDeductible = Number(totalsRes.rows[0]?.total_deductible || 0);
      const totalFree = Number(totalsRes.rows[0]?.total_free || 0);

      const checkInMs = new Date(activeLog.check_in_at).getTime();
      const totalShiftSeconds = Math.max(0, Math.floor((nowMs - checkInMs) / 1000));
      const netWorkSeconds = Math.max(0, totalShiftSeconds - totalDeductible);

      await client.query(
        `UPDATE attendance_logs
         SET status = 'completed',
             check_out_at = $1,
             total_shift_seconds = $2,
             deductible_break_seconds = $3,
             free_lunch_seconds = $4,
             net_work_seconds = $5,
             check_out_device_id = $6,
             updated_at = NOW()
         WHERE id = $7`,
        [
          nowDate.toISOString(),
          totalShiftSeconds,
          totalDeductible,
          totalFree,
          netWorkSeconds,
          verifiedDeviceId,
          activeLog.id
        ]
      );

      // Reset early check-in state cleanly so polling can never reactivate a completed shift
      await client.query(
        `UPDATE early_checkin_requests
         SET status = 'consumed'
         WHERE employee_id = $1 AND work_date IN ($2, $3)`,
        [employeeId, activeLog.work_date, getAmmanDateString(nowDate)]
      );

      message = 'تم تسجيل الخروج وإنهاء الدوام بنجاح — يعطيك العافية!';
    }

    if (updatedLogId) {
      // Atomically mirror QR movement (depart/return/check_out) into employee_attendance
      await syncLogToErpAttendance(updatedLogId, client);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Build updated status; if overnight check_out just finished, explicitly include completed_log
  const fullStatus = await getEmployeeAttendanceStatus(employeeId);
  if (action === 'check_out' && updatedLogId) {
    const justCompletedRes = await pool.query(`SELECT * FROM attendance_logs WHERE id = $1`, [updatedLogId]);
    const justCompleted = justCompletedRes.rows[0] ? await enrichLog(justCompletedRes.rows[0], lunchFreeMinutes) : null;
    fullStatus.state = 'completed';
    fullStatus.active_checkin_log = null;
    fullStatus.early_checkin_status = 'none';
    fullStatus.early_checkin_request = null;
    if (justCompleted) {
      fullStatus.completed_log = justCompleted;
    }
  }

  return {
    success: true,
    status: 200,
    message,
    attendance: fullStatus
  };
}

// ------------------------------------------------------------------
// Employee Shift Note (POST /api/attendance/note)
// ------------------------------------------------------------------
export async function saveEmployeeAttendanceNote(params: {
  employeeId: number;
  note: string;
  logId?: number;
  workDate?: string;
}) {
  await ensureAttendanceSchema();
  const cleanNote = String(params.note || '').trim().slice(0, 500);
  const todayAmman = getAmmanDateString();
  const requestedDate =
    params.workDate && /^\d{4}-\d{2}-\d{2}$/.test(params.workDate.trim())
      ? params.workDate.trim()
      : '';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let targetLog: any = null;
    if (params.logId && Number.isFinite(params.logId)) {
      const r = await client.query(
        `SELECT * FROM attendance_logs WHERE id = $1 AND employee_id = $2 FOR UPDATE`,
        [params.logId, params.employeeId]
      );
      targetLog = r.rows[0] || null;
    } else if (requestedDate) {
      const r = await client.query(
        `SELECT * FROM attendance_logs WHERE employee_id = $1 AND work_date = $2 LIMIT 1 FOR UPDATE`,
        [params.employeeId, requestedDate]
      );
      targetLog = r.rows[0] || null;
    } else {
      const openR = await client.query(
        `SELECT * FROM attendance_logs
         WHERE employee_id = $1 AND status IN ('active', 'on_break')
         ORDER BY check_in_at DESC LIMIT 1 FOR UPDATE`,
        [params.employeeId]
      );
      targetLog = openR.rows[0] || null;
      if (!targetLog) {
        const todayR = await client.query(
          `SELECT * FROM attendance_logs
           WHERE employee_id = $1 AND work_date = $2
           LIMIT 1 FOR UPDATE`,
          [params.employeeId, todayAmman]
        );
        targetLog = todayR.rows[0] || null;
      }
    }

    if (targetLog) {
      await client.query(
        `UPDATE attendance_logs
         SET employee_notes = $1,
             updated_at = NOW()
         WHERE id = $2`,
        [cleanNote, targetLog.id]
      );
      await syncLogToErpAttendance(targetLog.id, client);
    } else {
      const targetWorkDate = requestedDate || todayAmman;
      const empRowRes = await client.query(
        `SELECT COALESCE(NULLIF(scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time
         FROM employees WHERE id = $1`,
        [params.employeeId]
      );
      const empDefaultArrival = String(empRowRes.rows[0]?.scheduled_arrival_time || '09:00').trim();

      const existingRes = await client.query(
        `SELECT id, notes FROM employee_attendance
         WHERE employee_id = $1 AND work_date = $2
         ORDER BY id ASC LIMIT 1`,
        [params.employeeId, targetWorkDate]
      );
      const primaryRow = existingRes.rows[0] || null;
      const fallbackNoteText = cleanNote ? `ملاحظة الموظف: ${cleanNote}` : '';

      if (primaryRow?.id) {
        const mergedNote = mergeEmployeeNoteIntoErpNote(
          String(primaryRow.notes || ''),
          fallbackNoteText,
          cleanNote
        );
        await client.query(
          `UPDATE employee_attendance
           SET notes = $1,
               employee_notes = $2
           WHERE id = $3`,
          [mergedNote, cleanNote, primaryRow.id]
        );
      } else if (cleanNote) {
        await client.query(
          `INSERT INTO employee_attendance (
            employee_id, work_date, scheduled_arrival_time, notes, employee_notes
          ) VALUES ($1, $2, $3, $4, $5)`,
          [params.employeeId, targetWorkDate, empDefaultArrival, fallbackNoteText, cleanNote]
        );
      }

      await client.query(
        `UPDATE early_checkin_requests
         SET notes = $1
         WHERE employee_id = $2 AND work_date = $3 AND status = 'pending'`,
        [cleanNote, params.employeeId, targetWorkDate]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const fullStatus = await getEmployeeAttendanceStatus(params.employeeId);
  return {
    success: true,
    status: 200,
    note: cleanNote,
    message: cleanNote
      ? 'تم حفظ ملاحظتك حول الدوام وإظهارها للإدارة بنجاح'
      : 'تم مسح الملاحظة بنجاح',
    attendance: fullStatus
  };
}

// ------------------------------------------------------------------
// Owner Admin Panel: Overview, Early Check-In Decisions, Force Checkout
// ------------------------------------------------------------------
export async function getAttendanceAdminOverview(explicitBranchId?: number | null) {
  await ensureAttendanceSchema();
  const branchId = await resolveBranchId(explicitBranchId ?? null);
  const todayAmman = getAmmanDateString();

  const [settings, devices, earlyRes, empRes, todayLogsRes] = await Promise.all([
    getAttendanceSettings(branchId),
    getTerminalDevices(branchId),
    pool.query(
      `SELECT r.*, e.name AS employee_name, e.employee_id AS employee_code, e.job_title
       FROM early_checkin_requests r
       JOIN employees e ON e.id = r.employee_id
       WHERE e.branch_id = $2 AND (r.status = 'pending' OR r.work_date = $1)
       ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.requested_at DESC
       LIMIT 50`,
      [todayAmman, branchId]
    ),
    pool.query(
      `SELECT id, branch_id, employee_id, name, job_title, phone, daily_working_hours,
              COALESCE(NULLIF(scheduled_arrival_time, ''), '09:00') AS scheduled_arrival_time,
              COALESCE(scheduled_arrival_time_2, '') AS scheduled_arrival_time_2,
              COALESCE(NULLIF(weekly_off_day, ''), 'الجمعة') AS weekly_off_day,
              COALESCE(attendance_pin, '') AS attendance_pin,
              lunch_free_minutes,
              COALESCE(lunch_break_allowed, TRUE) AS lunch_break_allowed,
              COALESCE(employment_status, 'على رأس عمله') AS employment_status,
              COALESCE(qr_link_version, 1) AS qr_link_version,
              COALESCE(bound_device_id, '') AS bound_device_id,
              COALESCE(bound_device_name, '') AS bound_device_name,
              bound_device_at
       FROM employees
       WHERE branch_id = $1 AND COALESCE(TRIM(employment_status), 'على رأس عمله') <> 'منقطع عن العمل'
       ORDER BY id ASC`,
      [branchId]
    ),
    pool.query(
      `SELECT l.*, e.name AS employee_name, e.employee_id AS employee_code, e.job_title,
              COALESCE(NULLIF(e.scheduled_arrival_time, ''), '09:00') AS emp_scheduled_arrival_time,
              COALESCE(e.scheduled_arrival_time_2, '') AS emp_scheduled_arrival_time_2,
              NULLIF((SELECT ea.scheduled_arrival_time FROM employee_attendance ea
                      WHERE ea.employee_id = l.employee_id AND ea.work_date = l.work_date
                      ORDER BY ea.id ASC LIMIT 1), '') AS ea_scheduled_arrival_time,
              NULLIF((SELECT ea.lunch_out FROM employee_attendance ea
                      WHERE ea.employee_id = l.employee_id AND ea.work_date = l.work_date
                      ORDER BY CASE WHEN COALESCE(TRIM(ea.lunch_out), '') <> '' THEN 0 ELSE 1 END, ea.id ASC LIMIT 1), '') AS ea_lunch_out,
              NULLIF((SELECT ea.lunch_in FROM employee_attendance ea
                      WHERE ea.employee_id = l.employee_id AND ea.work_date = l.work_date
                      ORDER BY CASE WHEN COALESCE(TRIM(ea.lunch_in), '') <> '' THEN 0 ELSE 1 END, ea.id ASC LIMIT 1), '') AS ea_lunch_in,
              COALESCE((SELECT ea.lunch_break_hours FROM employee_attendance ea
                        WHERE ea.employee_id = l.employee_id AND ea.work_date = l.work_date
                        ORDER BY CASE WHEN COALESCE(TRIM(ea.lunch_out), '') <> '' THEN 0 ELSE 1 END, ea.id ASC LIMIT 1), 0) AS ea_lunch_break_hours,
              (SELECT b.break_type FROM attendance_breaks b
               WHERE b.attendance_log_id = l.id AND b.returned_at IS NULL
               LIMIT 1) AS active_break_type,
              COALESCE(
                (SELECT json_agg(
                  json_build_object(
                    'id', b.id,
                    'break_type', b.break_type,
                    'departed_at', b.departed_at,
                    'returned_at', b.returned_at,
                    'total_seconds', b.total_seconds,
                    'free_seconds', b.free_seconds,
                    'deductible_seconds', b.deductible_seconds
                  ) ORDER BY b.departed_at ASC
                ) FROM attendance_breaks b WHERE b.attendance_log_id = l.id),
                '[]'::json
              ) AS breaks
       FROM attendance_logs l
       JOIN employees e ON e.id = l.employee_id
       WHERE e.branch_id = $2 AND (l.work_date = $1 OR l.status IN ('active', 'on_break'))
       ORDER BY CASE WHEN l.status IN ('active', 'on_break') THEN 0 ELSE 1 END, l.check_in_at DESC`,
      [todayAmman, branchId]
    )
  ]);

  return {
    success: true,
    ammanDate: todayAmman,
    serverTime: Date.now(),
    settings,
    devices,
    early_requests: earlyRes.rows,
    employees: empRes.rows
      .map((e) => ({
        ...e,
        phone: e.phone || '',
        daily_working_hours: Number(e.daily_working_hours || 8),
        lunch_break_allowed: normalizeLunchBreakAllowed(e.lunch_break_allowed),
        qr_link_version: Math.max(1, Number(e.qr_link_version || 1)),
        bound_device_id: e.bound_device_id || '',
        bound_device_name: e.bound_device_name || '',
        bound_device_at: e.bound_device_at || null,
        is_device_bound: Boolean(String(e.bound_device_id || '').trim()),
        personal_token: signEmployeeSessionToken(e.id, Math.max(1, Number(e.qr_link_version || 1)), '', branchId)
      }))
      .sort((a, b) => {
        const aId = String(a?.employee_id || '').trim();
        const bId = String(b?.employee_id || '').trim();
        if (!aId && !bId) return 0;
        if (!aId) return 1;
        if (!bId) return -1;
        return aId.localeCompare(bId, undefined, { numeric: true, sensitivity: 'base' });
      }),
    today_logs: todayLogsRes.rows.map((l) => {
      const inShort = l.check_in_at ? getAmmanShortTime(new Date(l.check_in_at)) : '';
      const eaSched = normalizeArrivalHHMM(l.ea_scheduled_arrival_time);
      const effectiveSched =
        eaSched ||
        resolveClosestScheduledArrival(inShort, l.emp_scheduled_arrival_time, l.emp_scheduled_arrival_time_2);
      const inMins = parseTimeToMinutes(inShort);
      const schedMins = parseTimeToMinutes(effectiveSched);
      const arrivalDiffMinutes = inMins !== null && schedMins !== null ? inMins - schedMins : null;
      const breaksArr = Array.isArray(l.breaks) ? l.breaks : [];
      const lunchBreaks = breaksArr.filter((b: any) => b?.break_type === 'lunch');
      const firstLunch = lunchBreaks[0] || null;
      const lastLunch = lunchBreaks.length > 0 ? lunchBreaks[lunchBreaks.length - 1] : null;
      const lunchOutStr = firstLunch?.departed_at
        ? getAmmanShortTime(new Date(firstLunch.departed_at))
        : String(l.ea_lunch_out || '').trim();
      const lunchInStr = lastLunch?.returned_at
        ? getAmmanShortTime(new Date(lastLunch.returned_at))
        : String(l.ea_lunch_in || '').trim();
      return {
        ...l,
        breaks: breaksArr,
        lunch_out: lunchOutStr,
        lunch_in: lunchInStr,
        lunch_break_hours: Number(l.ea_lunch_break_hours || 0),
        free_lunch_seconds: Number(l.free_lunch_seconds || 0),
        scheduled_arrival_time: effectiveSched,
        arrival_diff_minutes: arrivalDiffMinutes,
        employee_notes: String(l.employee_notes || ''),
        total_shift_seconds: Number(l.total_shift_seconds || 0),
        deductible_break_seconds: Number(l.deductible_break_seconds || 0),
        net_work_seconds: Number(l.net_work_seconds || 0)
      };
    })
  };
}

export async function getEmployeePendingEarlyRequests(employeeId: number) {
  await ensureAttendanceSchema();
  const res = await pool.query(
    `SELECT r.*, e.name AS employee_name, e.employee_id AS employee_code
     FROM early_checkin_requests r
     JOIN employees e ON e.id = r.employee_id
     WHERE r.employee_id = $1 AND r.status = 'pending'
     ORDER BY r.requested_at DESC`,
    [employeeId]
  );
  return res.rows;
}

export async function decideEarlyCheckInRequest(requestId: number, decision: 'approve' | 'reject') {
  await ensureAttendanceSchema();
  const client = await pool.connect();
  let startedLogId: number | null = null;

  try {
    await client.query('BEGIN');

    const reqRes = await client.query(
      `SELECT * FROM early_checkin_requests WHERE id = $1 FOR UPDATE`,
      [requestId]
    );
    const req = reqRes.rows[0];
    if (!req) {
      await client.query('ROLLBACK');
      return { success: false, status: 404, error: 'طلب الدخول المبكر غير موجود' };
    }

    if (decision === 'reject') {
      await client.query(
        `UPDATE early_checkin_requests SET status = 'rejected', reviewed_at = NOW() WHERE id = $1`,
        [requestId]
      );
      await client.query('COMMIT');
      return { success: true, status: 200, message: 'تم رفض طلب الدخول المبكر' };
    }

    // Approve & immediately start the employee's shift automatically!
    const existingLogRes = await client.query(
      `SELECT id, status FROM attendance_logs WHERE employee_id = $1 AND work_date = $2`,
      [req.employee_id, req.work_date]
    );
    const existingLog = existingLogRes.rows[0];
    if (existingLog?.status === 'completed') {
      await client.query(
        `UPDATE early_checkin_requests SET status = 'consumed', reviewed_at = NOW() WHERE id = $1`,
        [requestId]
      );
      await client.query('COMMIT');
      return { success: false, status: 409, error: 'دوام الموظف لهذا اليوم مكتمل بالفعل ولا يمكن إعادة تفعيله' };
    }

    const preNoteRes = await client.query(
      `SELECT employee_notes FROM employee_attendance
       WHERE employee_id = $1 AND work_date = $2 AND COALESCE(TRIM(employee_notes), '') <> ''
       ORDER BY id ASC LIMIT 1`,
      [req.employee_id, req.work_date]
    );
    const preExistingEmpNote = String(preNoteRes.rows[0]?.employee_notes || req.notes || '').trim();

    const upsertRes = await client.query(
      `INSERT INTO attendance_logs (
        employee_id, work_date, status, check_in_at,
        total_shift_seconds, deductible_break_seconds, free_lunch_seconds, net_work_seconds,
        is_early_checkin, early_approval_id, check_in_device_id, employee_notes, updated_at
      ) VALUES ($1, $2, 'active', NOW(), 0, 0, 0, 0, TRUE, $3, $4, $5, NOW())
      ON CONFLICT (employee_id, work_date) DO UPDATE SET
        status = CASE WHEN attendance_logs.status = 'completed' THEN 'completed' ELSE 'active' END,
        is_early_checkin = TRUE,
        early_approval_id = EXCLUDED.early_approval_id,
        employee_notes = COALESCE(NULLIF(attendance_logs.employee_notes, ''), EXCLUDED.employee_notes),
        updated_at = NOW()
      RETURNING id`,
      [req.employee_id, req.work_date, requestId, req.qr_device_id || '', preExistingEmpNote]
    );
    startedLogId = upsertRes.rows[0]?.id || null;

    await client.query(
      `UPDATE early_checkin_requests SET status = 'approved', reviewed_at = NOW() WHERE id = $1`,
      [requestId]
    );

    if (startedLogId) {
      await syncLogToErpAttendance(startedLogId, client);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return {
    success: true,
    status: 200,
    message: 'تمت الموافقة على الدخول المبكر وبدأ دوام الموظف تلقائياً'
  };
}

export async function adminForceCheckoutLog(logId: number) {
  await ensureAttendanceSchema();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const logRes = await client.query(
      `SELECT l.*, e.branch_id, e.lunch_free_minutes, COALESCE(e.lunch_break_allowed, TRUE) AS lunch_break_allowed FROM attendance_logs l
       JOIN employees e ON e.id = l.employee_id
       WHERE l.id = $1 FOR UPDATE`,
      [logId]
    );
    const log = logRes.rows[0];
    if (!log) {
      await client.query('ROLLBACK');
      return { success: false, status: 404, error: 'السجل غير موجود' };
    }
    if (log.status === 'completed') {
      await client.query('ROLLBACK');
      return { success: false, status: 409, error: 'هذا الدوام مكتمل بالفعل' };
    }

    const settings = await getAttendanceSettings(log.branch_id ?? null);
    const lunchMinutes = resolveEmployeeLunchPolicy(log, settings.lunch_free_minutes).lunch_free_minutes;
    const lunchAllowanceSec = Math.max(0, Math.round(lunchMinutes * 60));

    const nowDate = new Date();
    const nowMs = nowDate.getTime();

    const breaksRes = await client.query(
      `SELECT * FROM attendance_breaks WHERE attendance_log_id = $1 ORDER BY departed_at ASC`,
      [logId]
    );
    const allBreaks = breaksRes.rows || [];
    const openBreak = allBreaks.find((b) => !b.returned_at) || null;
    if (openBreak) {
      const totalSec = Math.max(0, Math.floor((nowMs - new Date(openBreak.departed_at).getTime()) / 1000));
      const usedFree = allBreaks
        .filter((b) => Boolean(b.returned_at) && b.break_type === 'lunch')
        .reduce((s, b) => s + Number(b.free_seconds || 0), 0);
      const freeSec = openBreak.break_type === 'lunch' ? Math.min(totalSec, Math.max(0, lunchAllowanceSec - usedFree)) : 0;
      const deductibleSec = Math.max(0, totalSec - freeSec);
      await client.query(
        `UPDATE attendance_breaks SET returned_at = $1, total_seconds = $2, free_seconds = $3, deductible_seconds = $4 WHERE id = $5`,
        [nowDate.toISOString(), totalSec, freeSec, deductibleSec, openBreak.id]
      );
    }

    const totalsRes = await client.query(
      `SELECT COALESCE(SUM(deductible_seconds), 0) AS total_deductible,
              COALESCE(SUM(free_seconds), 0) AS total_free
       FROM attendance_breaks WHERE attendance_log_id = $1`,
      [logId]
    );
    const totalDeductible = Number(totalsRes.rows[0]?.total_deductible || 0);
    const totalFree = Number(totalsRes.rows[0]?.total_free || 0);
    const totalShiftSeconds = Math.max(0, Math.floor((nowMs - new Date(log.check_in_at).getTime()) / 1000));
    const netWorkSeconds = Math.max(0, totalShiftSeconds - totalDeductible);

    await client.query(
      `UPDATE attendance_logs
       SET status = 'completed',
           check_out_at = $1,
           total_shift_seconds = $2,
           deductible_break_seconds = $3,
           free_lunch_seconds = $4,
           net_work_seconds = $5,
           notes = TRIM(BOTH ' ' FROM CONCAT(COALESCE(notes, ''), ' [إنهاء إداري]')),
           updated_at = NOW()
       WHERE id = $6`,
      [nowDate.toISOString(), totalShiftSeconds, totalDeductible, totalFree, netWorkSeconds, logId]
    );

    await client.query(
      `UPDATE early_checkin_requests SET status = 'consumed' WHERE employee_id = $1 AND work_date IN ($2, $3)`,
      [log.employee_id, log.work_date, getAmmanDateString(nowDate)]
    );

    await syncLogToErpAttendance(logId, client);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return { success: true, status: 200, message: 'تم إنهاء الشفت إدارياً بنجاح' };
}

// Branch-scope lookup helpers for multi-branch authorization enforcement
export async function getEntityBranchId(
  entity: 'employee' | 'terminal_device' | 'early_request' | 'attendance_log',
  id: number
): Promise<number | null> {
  await ensureAttendanceSchema();
  if (!Number.isInteger(id) || id <= 0) return null;
  let res;
  if (entity === 'employee') {
    res = await pool.query(`SELECT branch_id FROM employees WHERE id = $1 LIMIT 1`, [id]);
  } else if (entity === 'terminal_device') {
    res = await pool.query(`SELECT branch_id FROM terminal_devices WHERE id = $1 LIMIT 1`, [id]);
  } else if (entity === 'early_request') {
    res = await pool.query(
      `SELECT e.branch_id FROM early_checkin_requests r JOIN employees e ON e.id = r.employee_id WHERE r.id = $1 LIMIT 1`,
      [id]
    );
  } else {
    res = await pool.query(
      `SELECT e.branch_id FROM attendance_logs l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1 LIMIT 1`,
      [id]
    );
  }
  const bId = res.rows[0]?.branch_id;
  return bId ? Number(bId) : null;
}
