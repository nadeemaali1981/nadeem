import crypto from 'node:crypto';
import { pool, initSchema } from './db';
import {
  ErpPermissions,
  ErpRoleKey,
  normalizePermissions,
  ROLE_TEMPLATES
} from './authPermissions';

export const AUTH_COOKIE_NAME = 'nadeem_erp_session';

export interface SafeErpUser {
  id: number;
  username: string;
  full_name: string;
  role: ErpRoleKey;
  employee_id: number | null;
  employee_name?: string;
  employee_code?: string;
  is_active: boolean;
  permissions: ErpPermissions;
  notes: string;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  is_default_password?: boolean;
}

const VALID_ROLES = new Set<ErpRoleKey>(['owner', 'accountant', 'cashier', 'hr_manager', 'viewer', 'custom']);

let authSchemaPromise: Promise<void> | null = null;
const userSessionCache = new Map<number, { user: SafeErpUser; sessionVersion: number; expiresAt: number }>();

function getAuthHmacSecret(): string {
  if (process.env.ERP_AUTH_SECRET && process.env.ERP_AUTH_SECRET.trim().length >= 16) {
    return process.env.ERP_AUTH_SECRET.trim();
  }
  if (process.env.ATTENDANCE_HMAC_SECRET && process.env.ATTENDANCE_HMAC_SECRET.trim().length >= 16) {
    return process.env.ATTENDANCE_HMAC_SECRET.trim();
  }
  const seed = process.env.DATABASE_URL || process.env.SUPABASE_URL || 'nadeem-erp-auth-secret-v1';
  return crypto.createHash('sha256').update(`nadeem-erp-user-auth-v1::${seed}`).digest('hex');
}

function toBase64Url(input: string | Buffer): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): string {
  let str = input.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4 !== 0) str += '=';
  return Buffer.from(str, 'base64').toString('utf8');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPassword(plainPassword: string): string {
  const clean = String(plainPassword || '');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(clean, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(plainPassword: string, storedHash: string): boolean {
  const raw = String(storedHash || '');
  const parts = raw.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derivedHex = crypto.scryptSync(String(plainPassword || ''), salt, 64).toString('hex');
    return safeEqual(derivedHex, expectedHex);
  } catch {
    return false;
  }
}

export function signUserSessionToken(userId: number, sessionVersion: number, rememberMe: boolean = true): string {
  const ttlMs = (rememberMe ? 30 : 1) * 24 * 60 * 60 * 1000;
  const payload = {
    uid: Number(userId),
    v: Math.max(1, Number(sessionVersion || 1)),
    iat: Date.now(),
    exp: Date.now() + ttlMs
  };
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const sig = toBase64Url(
    crypto.createHmac('sha256', getAuthHmacSecret()).update(`USR1:${payloadB64}`).digest()
  );
  return `USR1_${payloadB64}.${sig}`;
}

export function verifyUserSessionToken(rawToken: string): {
  valid: boolean;
  userId?: number;
  sessionVersion?: number;
  expired?: boolean;
} {
  const token = String(rawToken || '').trim();
  if (!token.startsWith('USR1_')) return { valid: false };
  const body = token.slice('USR1_'.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx === body.length - 1) return { valid: false };
  const payloadB64 = body.slice(0, dotIdx);
  const sig = body.slice(dotIdx + 1);
  const expectedSig = toBase64Url(
    crypto.createHmac('sha256', getAuthHmacSecret()).update(`USR1:${payloadB64}`).digest()
  );
  if (!safeEqual(sig, expectedSig)) return { valid: false };
  try {
    const parsed = JSON.parse(fromBase64Url(payloadB64));
    const userId = Number(parsed?.uid);
    const sessionVersion = Math.max(1, Number(parsed?.v || 1));
    const exp = Number(parsed?.exp || 0);
    if (!Number.isInteger(userId) || userId <= 0) return { valid: false };
    if (exp > 0 && Date.now() > exp) return { valid: false, expired: true };
    return { valid: true, userId, sessionVersion };
  } catch {
    return { valid: false };
  }
}

export function invalidateUserCache(userId?: number): void {
  if (userId) {
    userSessionCache.delete(Number(userId));
  } else {
    userSessionCache.clear();
  }
}

function normalizeUsername(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function mapUserRow(row: any): SafeErpUser {
  const role: ErpRoleKey = VALID_ROLES.has(row.role) ? row.role : 'custom';
  return {
    id: Number(row.id),
    username: String(row.username || ''),
    full_name: String(row.full_name || ''),
    role,
    employee_id: row.employee_id ? Number(row.employee_id) : null,
    employee_name: row.employee_name ? String(row.employee_name) : undefined,
    employee_code: row.employee_code ? String(row.employee_code) : undefined,
    is_active: row.is_active !== false,
    permissions: normalizePermissions(row.permissions_json, role),
    notes: String(row.notes || ''),
    last_login_at: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
    is_default_password: Boolean(row.is_default_password)
  };
}

export async function ensureAuthSchema(): Promise<void> {
  if (authSchemaPromise) return authSchemaPromise;
  authSchemaPromise = (async () => {
    await initSchema();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS erp_users (
        id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        full_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'custom',
        employee_id INTEGER NULL REFERENCES employees(id) ON DELETE SET NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        is_default_password BOOLEAN NOT NULL DEFAULT FALSE,
        permissions_json TEXT NOT NULL DEFAULT '{}',
        session_version INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        last_login_at TIMESTAMPTZ NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE erp_users ADD COLUMN IF NOT EXISTS is_default_password BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE erp_users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE erp_users ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
      ALTER TABLE erp_users ADD COLUMN IF NOT EXISTS employee_id INTEGER NULL;
      CREATE INDEX IF NOT EXISTS idx_erp_users_username ON erp_users(LOWER(username));
    `);

    // Seed default owner account ONLY if no users exist yet
    const countRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM erp_users`);
    if (Number(countRes.rows[0]?.cnt || 0) === 0) {
      const ownerTemplate = ROLE_TEMPLATES.find((r) => r.key === 'owner')!;
      await pool.query(
        `INSERT INTO erp_users (
          username, full_name, password_hash, role, is_active, is_default_password, permissions_json, notes
        ) VALUES ($1, $2, $3, 'owner', TRUE, TRUE, $4, $5)
        ON CONFLICT (username) DO NOTHING`,
        [
          'admin',
          'المدير العام (المالك)',
          hashPassword('1234'),
          JSON.stringify(ownerTemplate.permissions),
          'الحساب الرئيسي للمالك — يُنصح بتغيير كلمة المرور الافتراضية'
        ]
      );
    }
  })().catch((err) => {
    authSchemaPromise = null;
    throw err;
  });
  return authSchemaPromise;
}

export async function getAuthPublicInfo(): Promise<{
  company_name: string;
  has_default_admin_password: boolean;
}> {
  await ensureAuthSchema();
  let companyName = 'نديم للحسابات';
  try {
    const compRes = await pool.query(
      `SELECT setting_value FROM app_settings WHERE setting_key = 'company_system_settings' LIMIT 1`
    );
    if (compRes.rows[0]?.setting_value) {
      const parsed = JSON.parse(compRes.rows[0].setting_value);
      if (parsed?.company_name) companyName = String(parsed.company_name);
    }
  } catch {}

  const defRes = await pool.query(
    `SELECT id FROM erp_users WHERE LOWER(username) = 'admin' AND is_default_password = TRUE AND is_active = TRUE LIMIT 1`
  );

  return {
    company_name: companyName,
    has_default_admin_password: Boolean(defRes.rows[0])
  };
}

export async function loginErpUser(params: {
  username: string;
  password: string;
  rememberMe?: boolean;
}): Promise<{
  success: boolean;
  status: number;
  error?: string;
  token?: string;
  user?: SafeErpUser;
}> {
  await ensureAuthSchema();
  const uname = normalizeUsername(params.username);
  const pwd = String(params.password || '');

  if (!uname || !pwd) {
    return { success: false, status: 400, error: 'يرجى إدخال اسم المستخدم وكلمة المرور' };
  }

  const res = await pool.query(
    `SELECT u.*, e.name AS employee_name, e.employee_id AS employee_code
     FROM erp_users u
     LEFT JOIN employees e ON e.id = u.employee_id
     WHERE LOWER(u.username) = $1
     LIMIT 1`,
    [uname]
  );
  const row = res.rows[0];
  if (!row || !verifyPassword(pwd, row.password_hash)) {
    return { success: false, status: 401, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' };
  }

  if (row.is_active === false) {
    return { success: false, status: 403, error: 'هذا الحساب موقوف حالياً — يرجى مراجعة المدير العام' };
  }

  await pool.query(`UPDATE erp_users SET last_login_at = NOW() WHERE id = $1`, [row.id]);
  row.last_login_at = new Date().toISOString();

  const user = mapUserRow(row);
  const sessionVersion = Math.max(1, Number(row.session_version || 1));
  const token = signUserSessionToken(user.id, sessionVersion, params.rememberMe !== false);

  userSessionCache.set(user.id, {
    user,
    sessionVersion,
    expiresAt: Date.now() + 2500
  });

  return {
    success: true,
    status: 200,
    token,
    user
  };
}

export async function resolveUserFromSessionToken(rawToken: string): Promise<SafeErpUser | null> {
  const verified = verifyUserSessionToken(rawToken);
  if (!verified.valid || !verified.userId) return null;

  const cached = userSessionCache.get(verified.userId);
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.sessionVersion !== verified.sessionVersion || !cached.user.is_active) {
      return null;
    }
    return cached.user;
  }

  await ensureAuthSchema();
  const res = await pool.query(
    `SELECT u.*, e.name AS employee_name, e.employee_id AS employee_code
     FROM erp_users u
     LEFT JOIN employees e ON e.id = u.employee_id
     WHERE u.id = $1
     LIMIT 1`,
    [verified.userId]
  );
  const row = res.rows[0];
  if (!row || row.is_active === false) return null;

  const dbVersion = Math.max(1, Number(row.session_version || 1));
  if (dbVersion !== verified.sessionVersion) return null;

  const user = mapUserRow(row);
  userSessionCache.set(user.id, {
    user,
    sessionVersion: dbVersion,
    expiresAt: Date.now() + 2500
  });
  return user;
}

export async function listErpUsers(): Promise<SafeErpUser[]> {
  await ensureAuthSchema();
  const res = await pool.query(
    `SELECT u.*, e.name AS employee_name, e.employee_id AS employee_code
     FROM erp_users u
     LEFT JOIN employees e ON e.id = u.employee_id
     ORDER BY CASE WHEN u.role = 'owner' THEN 0 ELSE 1 END, u.id ASC`
  );
  return res.rows.map(mapUserRow);
}

export async function createErpUser(
  data: {
    username: string;
    full_name: string;
    password: string;
    role?: ErpRoleKey;
    employee_id?: number | null;
    is_active?: boolean;
    permissions?: any;
    notes?: string;
  },
  actorRole: ErpRoleKey = 'owner'
): Promise<SafeErpUser> {
  await ensureAuthSchema();
  const username = normalizeUsername(data.username);
  const fullName = String(data.full_name || '').trim();
  const password = String(data.password || '');

  if (username.length < 2) {
    throw new Error('اسم المستخدم يجب أن يتكون من حرفين على الأقل');
  }
  if (!fullName) {
    throw new Error('يرجى إدخال الاسم الكامل للمستخدم');
  }
  if (password.trim().length < 4) {
    throw new Error('كلمة المرور يجب أن تكون 4 أحرف أو أرقام على الأقل (بدون مسافات فارغة)');
  }

  const dupRes = await pool.query(`SELECT id FROM erp_users WHERE LOWER(username) = $1 LIMIT 1`, [username]);
  if (dupRes.rows[0]) {
    throw new Error(`اسم المستخدم "${username}" مستخدم بالفعل — يرجى اختيار اسم آخر`);
  }

  const role: ErpRoleKey = VALID_ROLES.has(data.role as ErpRoleKey) ? (data.role as ErpRoleKey) : 'custom';
  if (role === 'owner' && actorRole !== 'owner') {
    throw new Error('⛔ لا يمكن إنشاء حساب بصلاحية المالك إلا من خلال حساب المالك نفسه');
  }
  const permissions = normalizePermissions(data.permissions, role);
  if (role !== 'owner' && permissions.pages.length === 0) {
    throw new Error('يرجى اختيار صفحة واحدة على الأقل للسماح بها لهذا المستخدم');
  }
  if (role !== 'owner' && !permissions.all_branches && permissions.allowed_branch_ids.length === 0) {
    throw new Error('يرجى اختيار فرع واحد على الأقل أو تفعيل خيار "جميع الفروع"');
  }
  const employeeId = data.employee_id && Number(data.employee_id) > 0 ? Number(data.employee_id) : null;
  const isActive = data.is_active !== false;
  const notes = String(data.notes || '').trim();

  const insertRes = await pool.query(
    `INSERT INTO erp_users (
      username, full_name, password_hash, role, employee_id, is_active, is_default_password, permissions_json, notes
    ) VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7, $8)
    RETURNING id`,
    [username, fullName, hashPassword(password), role, employeeId, isActive, JSON.stringify(permissions), notes]
  );

  const createdId = insertRes.rows[0].id;
  const rowRes = await pool.query(
    `SELECT u.*, e.name AS employee_name, e.employee_id AS employee_code
     FROM erp_users u
     LEFT JOIN employees e ON e.id = u.employee_id
     WHERE u.id = $1`,
    [createdId]
  );
  return mapUserRow(rowRes.rows[0]);
}

export async function updateErpUser(
  userId: number,
  data: {
    username?: string;
    full_name?: string;
    password?: string;
    role?: ErpRoleKey;
    employee_id?: number | null;
    is_active?: boolean;
    permissions?: any;
    notes?: string;
  },
  actorUserId: number,
  actorRole: ErpRoleKey = 'owner'
): Promise<SafeErpUser> {
  await ensureAuthSchema();
  const existingRes = await pool.query(`SELECT * FROM erp_users WHERE id = $1`, [userId]);
  const existing = existingRes.rows[0];
  if (!existing) throw new Error('المستخدم غير موجود');

  if (existing.role === 'owner' && actorRole !== 'owner') {
    throw new Error('⛔ لا يمكن تعديل حساب المالك إلا من خلال حساب المالك نفسه');
  }

  const nextUsername = data.username !== undefined ? normalizeUsername(data.username) : existing.username;
  if (nextUsername.length < 2) {
    throw new Error('اسم المستخدم يجب أن يتكون من حرفين على الأقل');
  }
  if (nextUsername !== existing.username) {
    const dupRes = await pool.query(
      `SELECT id FROM erp_users WHERE LOWER(username) = $1 AND id <> $2 LIMIT 1`,
      [nextUsername, userId]
    );
    if (dupRes.rows[0]) {
      throw new Error(`اسم المستخدم "${nextUsername}" مستخدم بالفعل`);
    }
  }

  const nextFullName = data.full_name !== undefined ? String(data.full_name).trim() : existing.full_name;
  if (!nextFullName) throw new Error('يرجى إدخال الاسم الكامل للمستخدم');

  const nextRole: ErpRoleKey =
    data.role !== undefined && VALID_ROLES.has(data.role) ? data.role : (existing.role as ErpRoleKey);
  if (nextRole === 'owner' && actorRole !== 'owner') {
    throw new Error('⛔ لا يمكن ترقية أي حساب إلى دور المالك إلا من خلال حساب المالك نفسه');
  }
  const nextIsActive = data.is_active !== undefined ? Boolean(data.is_active) : existing.is_active !== false;

  // Safeguard: never deactivate or demote the last active owner
  if (existing.role === 'owner' && (nextRole !== 'owner' || !nextIsActive)) {
    const ownersRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM erp_users WHERE role = 'owner' AND is_active = TRUE AND id <> $1`,
      [userId]
    );
    if (Number(ownersRes.rows[0]?.cnt || 0) === 0) {
      throw new Error('لا يمكن تعطيل أو تغيير دور حساب المالك الوحيد النشط في النظام');
    }
  }

  // Safeguard: actor cannot revoke their own user management permission
  const nextPermissions =
    data.permissions !== undefined
      ? normalizePermissions(data.permissions, nextRole)
      : normalizePermissions(existing.permissions_json, nextRole);

  if (nextRole !== 'owner' && nextPermissions.pages.length === 0) {
    throw new Error('يرجى اختيار صفحة واحدة على الأقل للسماح بها لهذا المستخدم');
  }
  if (nextRole !== 'owner' && !nextPermissions.all_branches && nextPermissions.allowed_branch_ids.length === 0) {
    throw new Error('يرجى اختيار فرع واحد على الأقل أو تفعيل خيار "جميع الفروع"');
  }

  if (Number(actorUserId) === Number(userId) && nextRole !== 'owner' && !nextPermissions.actions.can_manage_users) {
    throw new Error('لا يمكنك إزالة صلاحية إدارة المستخدمين عن حسابك الحالي');
  }

  const nextEmployeeId =
    data.employee_id !== undefined
      ? data.employee_id && Number(data.employee_id) > 0
        ? Number(data.employee_id)
        : null
      : existing.employee_id;
  const nextNotes = data.notes !== undefined ? String(data.notes).trim() : String(existing.notes || '');

  let nextPasswordHash = existing.password_hash;
  let nextIsDefaultPassword = Boolean(existing.is_default_password);
  let nextSessionVersion = Math.max(1, Number(existing.session_version || 1));

  if (data.password !== undefined && String(data.password).length > 0) {
    if (String(data.password).trim().length < 4) {
      throw new Error('كلمة المرور يجب أن تكون 4 أحرف أو أرقام على الأقل (بدون مسافات فارغة)');
    }
    nextPasswordHash = hashPassword(String(data.password));
    nextIsDefaultPassword = false;
    nextSessionVersion += 1;
  } else if (!nextIsActive) {
    nextSessionVersion += 1;
  }

  await pool.query(
    `UPDATE erp_users
     SET username = $1,
         full_name = $2,
         password_hash = $3,
         role = $4,
         employee_id = $5,
         is_active = $6,
         is_default_password = $7,
         permissions_json = $8,
         session_version = $9,
         notes = $10,
         updated_at = NOW()
     WHERE id = $11`,
    [
      nextUsername,
      nextFullName,
      nextPasswordHash,
      nextRole,
      nextEmployeeId,
      nextIsActive,
      nextIsDefaultPassword,
      JSON.stringify(nextPermissions),
      nextSessionVersion,
      nextNotes,
      userId
    ]
  );

  invalidateUserCache(userId);

  const rowRes = await pool.query(
    `SELECT u.*, e.name AS employee_name, e.employee_id AS employee_code
     FROM erp_users u
     LEFT JOIN employees e ON e.id = u.employee_id
     WHERE u.id = $1`,
    [userId]
  );
  return mapUserRow(rowRes.rows[0]);
}

export async function changeOwnPassword(params: {
  userId: number;
  currentPassword: string;
  newPassword: string;
}): Promise<{ token: string; user: SafeErpUser }> {
  await ensureAuthSchema();
  const res = await pool.query(
    `SELECT u.*, e.name AS employee_name, e.employee_id AS employee_code
     FROM erp_users u
     LEFT JOIN employees e ON e.id = u.employee_id
     WHERE u.id = $1`,
    [params.userId]
  );
  const row = res.rows[0];
  if (!row) throw new Error('المستخدم غير موجود');

  if (!verifyPassword(String(params.currentPassword || ''), row.password_hash)) {
    throw new Error('كلمة المرور الحالية غير صحيحة');
  }
  const cleanNew = String(params.newPassword || '');
  if (cleanNew.trim().length < 4) {
    throw new Error('كلمة المرور الجديدة يجب أن تكون 4 أحرف أو أرقام على الأقل (بدون مسافات فارغة)');
  }
  if (cleanNew === String(params.currentPassword || '')) {
    throw new Error('يرجى اختيار كلمة مرور جديدة مختلفة عن كلمة المرور الحالية');
  }

  const nextVersion = Math.max(1, Number(row.session_version || 1)) + 1;
  await pool.query(
    `UPDATE erp_users
     SET password_hash = $1,
         is_default_password = FALSE,
         session_version = $2,
         updated_at = NOW()
     WHERE id = $3`,
    [hashPassword(cleanNew), nextVersion, params.userId]
  );

  invalidateUserCache(params.userId);
  row.is_default_password = false;
  row.session_version = nextVersion;
  const user = mapUserRow(row);
  const token = signUserSessionToken(user.id, nextVersion, true);
  return { token, user };
}

export async function changePasswordOnLogin(params: {
  username: string;
  currentPassword: string;
  newPassword: string;
  rememberMe?: boolean;
  autoLogin?: boolean;
}): Promise<{
  success: boolean;
  status: number;
  error?: string;
  token?: string;
  user?: SafeErpUser;
  loggedIn?: boolean;
}> {
  await ensureAuthSchema();
  const uname = normalizeUsername(params.username);
  const currentPwd = String(params.currentPassword || '');
  const cleanNew = String(params.newPassword || '');

  if (!uname || !currentPwd) {
    return { success: false, status: 400, error: 'يرجى إدخال اسم المستخدم وكلمة المرور الحالية' };
  }
  if (cleanNew.trim().length < 4) {
    return { success: false, status: 400, error: 'كلمة المرور الجديدة يجب أن تكون 4 أحرف أو أرقام على الأقل (بدون مسافات فارغة)' };
  }
  if (cleanNew === currentPwd) {
    return { success: false, status: 400, error: 'يرجى اختيار كلمة مرور جديدة مختلفة عن كلمة المرور الحالية' };
  }

  const res = await pool.query(
    `SELECT u.*, e.name AS employee_name, e.employee_id AS employee_code
     FROM erp_users u
     LEFT JOIN employees e ON e.id = u.employee_id
     WHERE LOWER(u.username) = $1
     LIMIT 1`,
    [uname]
  );
  const row = res.rows[0];
  if (!row || !verifyPassword(currentPwd, row.password_hash)) {
    return { success: false, status: 401, error: 'اسم المستخدم أو كلمة المرور الحالية غير صحيحة' };
  }

  if (row.is_active === false) {
    return { success: false, status: 403, error: 'هذا الحساب موقوف حالياً — يرجى مراجعة المدير العام' };
  }

  const nextVersion = Math.max(1, Number(row.session_version || 1)) + 1;
  const shouldAutoLogin = params.autoLogin !== false;

  if (shouldAutoLogin) {
    await pool.query(
      `UPDATE erp_users
       SET password_hash = $1,
           is_default_password = FALSE,
           session_version = $2,
           last_login_at = NOW(),
           updated_at = NOW()
       WHERE id = $3`,
      [hashPassword(cleanNew), nextVersion, row.id]
    );
    row.last_login_at = new Date().toISOString();
  } else {
    await pool.query(
      `UPDATE erp_users
       SET password_hash = $1,
           is_default_password = FALSE,
           session_version = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [hashPassword(cleanNew), nextVersion, row.id]
    );
  }

  invalidateUserCache(row.id);
  row.is_default_password = false;
  row.session_version = nextVersion;
  const user = mapUserRow(row);

  if (shouldAutoLogin) {
    const token = signUserSessionToken(user.id, nextVersion, params.rememberMe !== false);
    userSessionCache.set(user.id, {
      user,
      sessionVersion: nextVersion,
      expiresAt: Date.now() + 2500
    });
    return {
      success: true,
      status: 200,
      token,
      user,
      loggedIn: true
    };
  }

  return {
    success: true,
    status: 200,
    user,
    loggedIn: false
  };
}

export async function issueFreshSessionTokenForUser(userId: number, rememberMe: boolean = true): Promise<string | null> {
  await ensureAuthSchema();
  const res = await pool.query(`SELECT id, session_version, is_active FROM erp_users WHERE id = $1 LIMIT 1`, [userId]);
  const row = res.rows[0];
  if (!row || row.is_active === false) return null;
  return signUserSessionToken(Number(row.id), Math.max(1, Number(row.session_version || 1)), rememberMe);
}

export async function deleteErpUser(
  userId: number,
  actorUserId: number,
  actorRole: ErpRoleKey = 'owner'
): Promise<{ success: boolean }> {
  await ensureAuthSchema();
  if (Number(userId) === Number(actorUserId)) {
    throw new Error('لا يمكنك حذف حسابك الذي تستخدمه حالياً');
  }

  const res = await pool.query(`SELECT id, role FROM erp_users WHERE id = $1`, [userId]);
  const existing = res.rows[0];
  if (!existing) throw new Error('المستخدم غير موجود');

  if (existing.role === 'owner' && actorRole !== 'owner') {
    throw new Error('⛔ لا يمكن حذف حساب المالك إلا من خلال حساب المالك نفسه');
  }

  if (existing.role === 'owner') {
    const ownersRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM erp_users WHERE role = 'owner' AND is_active = TRUE AND id <> $1`,
      [userId]
    );
    if (Number(ownersRes.rows[0]?.cnt || 0) === 0) {
      throw new Error('لا يمكن حذف حساب المالك الوحيد في النظام');
    }
  }

  await pool.query(`DELETE FROM erp_users WHERE id = $1`, [userId]);
  invalidateUserCache(userId);
  return { success: true };
}
