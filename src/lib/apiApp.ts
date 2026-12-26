// @ts-nocheck
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import db from './db';
import * as attendanceDb from './attendanceDb';
import * as authDb from './authDb';
import { registerPosRoutes } from './posRoutes';
import { ErpPageKey } from './authPermissions';
import { getAmmanDateString } from './ammanTime';
import { generateEmployeeDeviceId, verifyEmployeeSessionToken } from './attendanceCrypto';

export const app = new Hono();

function parseCookieValue(cookieHeader: string, key: string): string {
  if (!cookieHeader) return '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === key) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return '';
}

function extractErpSessionToken(c: any): string {
  const cookieToken = parseCookieValue(String(c.req.header('cookie') || ''), authDb.AUTH_COOKIE_NAME);
  if (cookieToken && cookieToken.startsWith('USR1_')) return cookieToken;
  const authHeader = String(c.req.header('authorization') || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const t = authHeader.slice(7).trim();
    if (t.startsWith('USR1_')) return t;
  }
  return '';
}

function buildAuthCookieHeader(c: any, token: string, rememberMe: boolean = true): string {
  const proto = String(c.req.header('x-forwarded-proto') || '').toLowerCase();
  const isSecure = proto === 'https' || String(c.req.url || '').startsWith('https://');
  const maxAge = rememberMe ? 30 * 24 * 60 * 60 : 24 * 60 * 60;
  return `${authDb.AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isSecure ? '; Secure' : ''}`;
}

function buildClearAuthCookieHeader(c: any): string {
  const proto = String(c.req.header('x-forwarded-proto') || '').toLowerCase();
  const isSecure = proto === 'https' || String(c.req.url || '').startsWith('https://');
  return `${authDb.AUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isSecure ? '; Secure' : ''}`;
}

function isPublicOrIndependentApiRoute(path: string, method: string, c: any): boolean {
  if (method === 'OPTIONS') return true;
  if (
    path === '/api/auth/public-info' ||
    path === '/api/auth/login' ||
    path === '/api/auth/change-password-on-login' ||
    path === '/api/auth/logout' ||
    path === '/api/auth/me'
  ) {
    return true;
  }
  // Shop QR Terminal endpoints (protected by terminal PIN / device token)
  if (path === '/api/terminal/authorize' || path === '/api/terminal/token') {
    return true;
  }
  // Employee QR Phone App endpoints (protected by personal device-bound token & PIN)
  // NOTE: /api/attendance/employees is NOT public (prevents leaking employee directory!)
  if (
    path.startsWith('/api/attendance/') &&
    !path.startsWith('/api/attendance/admin/') &&
    path !== '/api/attendance/employees'
  ) {
    return true;
  }
  // Public display company branding for /terminal, /employee/attendance & Login Screen
  if (path === '/api/settings/company' && method === 'GET') {
    return true;
  }
  // Active branch picker for /terminal setup screen
  if (
    path === '/api/branches' &&
    method === 'GET' &&
    (c.req.query('activeOnly') === '1' || c.req.query('activeOnly') === 'true')
  ) {
    return true;
  }
  return false;
}

function getAllowedPagesForApiRoute(path: string, method: string): ErpPageKey[] | null {
  const isGet = method === 'GET';
  // Auth self routes
  if (path === '/api/auth/change-password' || path === '/api/auth/me' || path === '/api/auth/logout') {
    return null;
  }
  // Shared read-only lookups needed across pages
  if (isGet) {
    if (
      path === '/api/branches' ||
      path === '/api/settings/company' ||
      path === '/api/settings/sales-field-names' ||
      path === '/api/settings/expense-definitions' ||
      path.startsWith('/api/media')
    ) {
      return null;
    }
    if (path === '/api/modules/banks') return ['banks', 'daily', 'checks', 'suppliers', 'expenses'];
    if (path === '/api/modules/employees' || path === '/api/modules/employees/next-number') return ['employees', 'daily', 'settings'];
    if (path === '/api/modules/suppliers') return ['suppliers', 'daily', 'checks'];
    if (
      path === '/api/settings/cash-movements' ||
      path === '/api/settings/cash-custody' ||
      path === '/api/settings/extra-revenue-movements'
    ) {
      return ['settings', 'daily'];
    }
  }
  if (path.startsWith('/api/media')) return null;

  if (path.startsWith('/api/pos')) return ['pos'];
  if (path.startsWith('/api/daily-sheet') || path.startsWith('/api/daily-sheets')) return ['daily'];
  if (path.startsWith('/api/modules/sales-summary')) return ['sales', 'daily'];
  if (path.startsWith('/api/modules/expenses') || path.startsWith('/api/modules/sold-items-ledger')) return ['expenses', 'daily'];
  if (path.startsWith('/api/modules/suppliers')) return ['suppliers'];
  if (path.startsWith('/api/modules/employees') || path.startsWith('/api/modules/employee-')) return ['employees'];
  if (path.startsWith('/api/modules/receivables')) return ['receivables'];
  if (path.startsWith('/api/modules/checks')) return ['checks'];
  if (path.startsWith('/api/modules/banks')) return ['banks'];
  if (path.startsWith('/api/modules/partners')) return ['partners'];
  if (path.startsWith('/api/modules/investments')) return ['investments'];
  if (path.startsWith('/api/modules/imports')) return ['imports'];
  if (path.startsWith('/api/modules/profit-loss') || path === '/api/reports/branches-consolidated') return ['profit-loss'];
  if (
    path.startsWith('/api/accounts') ||
    path.startsWith('/api/journal') ||
    path.startsWith('/api/invoices') ||
    path.startsWith('/api/vouchers') ||
    path.startsWith('/api/contacts') ||
    path.startsWith('/api/dashboard') ||
    path.startsWith('/api/reports/')
  ) {
    return ['accounts', 'profit-loss'];
  }
  if (path.startsWith('/api/attendance/admin/employees/') || path.startsWith('/api/attendance/admin/early-requests/')) {
    return ['settings', 'employees'];
  }
  if (
    path.startsWith('/api/settings/') ||
    path.startsWith('/api/branches') ||
    path.startsWith('/api/attendance/admin/') ||
    path.startsWith('/api/terminal/devices') ||
    path === '/api/seed-historical'
  ) {
    return ['settings'];
  }
  return null;
}

app.use('/api/*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'X-Device-Token', 'X-Employee-Token', 'X-Employee-Device-Id', 'X-Branch-Id']
}));

// Auth + Role/Permissions + Multi-Branch Request Context Middleware
app.use('/api/*', async (c, next) => {
  const path = new URL(c.req.url).pathname;
  const method = c.req.method.toUpperCase();

  // Resolve ERP user session if present
  const sessionToken = extractErpSessionToken(c);
  const currentUser = sessionToken ? await authDb.resolveUserFromSessionToken(sessionToken) : null;
  c.set('erpUser', currentUser);

  if (!isPublicOrIndependentApiRoute(path, method, c)) {
    if (!currentUser) {
      return c.json(
        {
          success: false,
          auth_required: true,
          error: 'يرجى تسجيل الدخول للوصول إلى النظام'
        },
        401
      );
    }

    const isOwner = currentUser.role === 'owner';
    const perms = currentUser.permissions;

    // 1. User Management Routes
    if (path.startsWith('/api/auth/users')) {
      if (!isOwner && !perms.actions.can_manage_users) {
        return c.json(
          { success: false, forbidden: true, error: '⛔ ليس لديك صلاحية إدارة المستخدمين وتفويض الصلاحيات' },
          403
        );
      }
    }

    // 2. Backup / Export Route
    if (path === '/api/backup') {
      if (!isOwner && !perms.actions.can_view_reports_summary) {
        return c.json(
          { success: false, forbidden: true, error: '⛔ ليس لديك صلاحية تحميل النسخ الاحتياطية والتقارير' },
          403
        );
      }
    }

    // 2.5 Historical Re-Seed (Owner-only destructive operation)
    if (path === '/api/seed-historical' && !isOwner) {
      return c.json(
        { success: false, forbidden: true, error: '⛔ استرجاع بيانات الإكسل التاريخية مسموح للمالك فقط' },
        403
      );
    }

    // 2.6 Branches Create/Edit/Delete (requires all_branches access)
    if (
      path.startsWith('/api/branches') &&
      method !== 'GET' &&
      !isOwner &&
      !perms.all_branches
    ) {
      return c.json(
        { success: false, forbidden: true, error: '⛔ إدارة الفروع مسموحة فقط لمن لديه صلاحية جميع الفروع' },
        403
      );
    }

    // 3. Page Permission Check
    if (!isOwner && !path.startsWith('/api/auth/')) {
      const requiredAnyPage = getAllowedPagesForApiRoute(path, method);
      if (requiredAnyPage && requiredAnyPage.length > 0) {
        const hasAccess = requiredAnyPage.some((p) => perms.pages.includes(p));
        if (!hasAccess) {
          return c.json(
            { success: false, forbidden: true, error: '⛔ ليس لديك صلاحية للوصول إلى هذا القسم أو هذه الصفحة' },
            403
          );
        }
      }

      // 4. Action Restrictions (Delete vs Create/Edit)
      if (method === 'DELETE' || path === '/api/daily-sheets/clear-all') {
        if (!perms.actions.can_delete) {
          return c.json(
            { success: false, forbidden: true, error: '⛔ ليس لديك صلاحية حذف السجلات في النظام' },
            403
          );
        }
      } else if (
        (method === 'POST' || method === 'PUT' || method === 'PATCH') &&
        !path.startsWith('/api/auth/')
      ) {
        if (!perms.actions.can_create_edit) {
          return c.json(
            { success: false, forbidden: true, error: '⛔ حسابك في وضع العرض فقط — ليس لديك صلاحية الإضافة أو التعديل' },
            403
          );
        }
      }
    }
  }

  // Multi-Branch Request Context (with User Branch Scope Enforcement!)
  const rawHeader = String(c.req.header('x-branch-id') || '').trim();
  const rawQuery = String(c.req.query('branchId') || c.req.query('branch_id') || '').trim();
  const rawScope = String(c.req.query('scope') || '').trim().toLowerCase();
  const rawBranch = rawQuery || rawHeader;

  let scope: 'branch' | 'all' = rawScope === 'all' || rawBranch.toLowerCase() === 'all' ? 'all' : 'branch';
  let branchId: number | null = null;
  if (rawBranch && rawBranch.toLowerCase() !== 'all') {
    const parsed = parseInt(rawBranch, 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      branchId = parsed;
    }
  }

  if (currentUser && currentUser.role !== 'owner' && !path.startsWith('/api/auth/')) {
    const perms = currentUser.permissions;
    const restrictedBranches = !perms.all_branches && perms.allowed_branch_ids.length > 0;

    if (scope === 'all' && (restrictedBranches || !perms.actions.can_switch_branches)) {
      return c.json(
        { success: false, forbidden: true, error: '⛔ ليس لديك صلاحية عرض الملخص المجمّع لجميع الفروع' },
        403
      );
    }

    if (restrictedBranches) {
      if (path === '/api/branches' && method === 'GET') {
        // Coerce stale branch header safely on branch list fetch instead of 403
        if (!branchId || !perms.allowed_branch_ids.includes(branchId)) {
          branchId = perms.allowed_branch_ids[0];
        }
      } else {
        if (branchId && !perms.allowed_branch_ids.includes(branchId)) {
          return c.json(
            { success: false, forbidden: true, error: '⛔ ليس لديك صلاحية الوصول إلى هذا الفرع' },
            403
          );
        }
        if (!branchId) {
          branchId = perms.allowed_branch_ids[0];
        }
      }
    }
  }

  await db.runWithBranchContext(branchId, scope, async () => {
    await next();
  });
});

app.onError((err, c) => {
  console.error('[Next.js Hono ERP API Error]:', err);
  return c.json({ error: err.message || 'حدث خطأ في الخادم' }, 500);
});

// =========================================================================
// 0. AUTHENTICATION & PERMISSIONS DELEGATION (نظام الدخول وتفويض الصلاحيات)
// =========================================================================
app.get('/api/auth/public-info', async (c) => {
  try {
    const info = await authDb.getAuthPublicInfo();
    c.header('Cache-Control', 'no-store');
    return c.json({ success: true, ...info });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تحميل معلومات النظام' }, 500);
  }
});

app.get('/api/auth/me', async (c) => {
  try {
    const user = c.get('erpUser');
    c.header('Cache-Control', 'no-store');
    if (!user) {
      return c.json({ authenticated: false, user: null });
    }
    return c.json({ authenticated: true, user });
  } catch (err: any) {
    return c.json({ authenticated: false, user: null, error: err?.message }, 500);
  }
});

app.post('/api/auth/login', async (c) => {
  try {
    const body = await c.req.json();
    const rememberMe = body?.rememberMe !== false;
    const res = await authDb.loginErpUser({
      username: String(body?.username || ''),
      password: String(body?.password || ''),
      rememberMe
    });
    if (!res.success || !res.token || !res.user) {
      return c.json({ success: false, error: res.error || 'فشل تسجيل الدخول' }, res.status as any);
    }
    c.header('Set-Cookie', buildAuthCookieHeader(c, res.token, rememberMe));
    return c.json({ success: true, user: res.user });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تسجيل الدخول' }, 500);
  }
});

app.post('/api/auth/change-password-on-login', async (c) => {
  try {
    const body = await c.req.json();
    const rememberMe = body?.rememberMe !== false;
    const autoLogin = body?.autoLogin !== false;
    const res = await authDb.changePasswordOnLogin({
      username: String(body?.username || ''),
      currentPassword: String(body?.currentPassword || ''),
      newPassword: String(body?.newPassword || ''),
      rememberMe,
      autoLogin
    });
    if (!res.success || !res.user) {
      return c.json({ success: false, error: res.error || 'تعذر تغيير كلمة المرور' }, res.status as any);
    }
    if (res.loggedIn && res.token) {
      c.header('Set-Cookie', buildAuthCookieHeader(c, res.token, rememberMe));
    }
    return c.json({
      success: true,
      loggedIn: Boolean(res.loggedIn),
      user: res.loggedIn ? res.user : undefined,
      message: res.loggedIn
        ? 'تم تغيير كلمة المرور وتسجيل الدخول بنجاح'
        : 'تم تغيير كلمة المرور بنجاح — يمكنك الآن تسجيل الدخول بكلمة المرور الجديدة'
    });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تغيير كلمة المرور' }, 500);
  }
});

app.post('/api/auth/logout', async (c) => {
  c.header('Set-Cookie', buildClearAuthCookieHeader(c));
  return c.json({ success: true });
});

app.post('/api/auth/change-password', async (c) => {
  try {
    const user = c.get('erpUser');
    if (!user) return c.json({ success: false, auth_required: true, error: 'يرجى تسجيل الدخول أولاً' }, 401);
    const body = await c.req.json();
    const res = await authDb.changeOwnPassword({
      userId: user.id,
      currentPassword: String(body?.currentPassword || ''),
      newPassword: String(body?.newPassword || '')
    });
    c.header('Set-Cookie', buildAuthCookieHeader(c, res.token, true));
    return c.json({ success: true, user: res.user, message: 'تم تغيير كلمة المرور بنجاح' });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تغيير كلمة المرور' }, 400);
  }
});

app.get('/api/auth/users', async (c) => {
  try {
    const [users, branches, empRes] = await Promise.all([
      authDb.listErpUsers(),
      db.getBranches(true),
      db.pool.query(
        `SELECT e.id, e.employee_id, e.name, e.job_title, e.branch_id, COALESCE(b.name, '') AS branch_name
         FROM employees e
         LEFT JOIN branches b ON b.id = e.branch_id
         WHERE COALESCE(TRIM(e.employment_status), 'على رأس عمله') <> 'منقطع عن العمل'
         ORDER BY e.branch_id ASC, e.id ASC`
      )
    ]);
    c.header('Cache-Control', 'no-store');
    return c.json({
      success: true,
      users,
      branches,
      employees: empRes.rows || []
    });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب قائمة المستخدمين' }, 500);
  }
});

app.post('/api/auth/users', async (c) => {
  try {
    const actor = c.get('erpUser');
    const body = await c.req.json();
    const user = await authDb.createErpUser(body || {}, actor?.role || 'custom');
    return c.json({ success: true, user }, 201);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر إنشاء المستخدم' }, 400);
  }
});

app.put('/api/auth/users/:id', async (c) => {
  try {
    const actor = c.get('erpUser');
    const id = parseInt(c.req.param('id'), 10);
    const body = await c.req.json();
    const user = await authDb.updateErpUser(id, body || {}, actor.id, actor?.role || 'custom');
    // If the logged-in admin changed their own password, immediately issue a fresh session cookie
    if (Number(actor?.id) === Number(id) && user.is_active && body?.password && String(body.password).length > 0) {
      const freshToken = await authDb.issueFreshSessionTokenForUser(user.id, true);
      if (freshToken) {
        c.header('Set-Cookie', buildAuthCookieHeader(c, freshToken, true));
      }
    }
    return c.json({ success: true, user });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تحديث بيانات المستخدم' }, 400);
  }
});

app.delete('/api/auth/users/:id', async (c) => {
  try {
    const actor = c.get('erpUser');
    const id = parseInt(c.req.param('id'), 10);
    await authDb.deleteErpUser(id, actor.id, actor?.role || 'custom');
    return c.json({ success: true });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حذف المستخدم' }, 400);
  }
});

// 0.0 Branches Management (إدارة الفروع والتقارير المجمّعة)
app.get('/api/branches', async (c) => {
  try {
    const activeOnly = c.req.query('activeOnly') === '1' || c.req.query('activeOnly') === 'true';
    const currentUser = c.get('erpUser');
    let branches = await db.getBranches(!activeOnly);

    if (!currentUser) {
      // Minimal safe info for /terminal branch selector
      branches = branches
        .filter((b: any) => b.is_active)
        .map((b: any) => ({
          id: b.id,
          code: b.code,
          name: b.name,
          is_default: b.is_default,
          is_active: b.is_active
        }));
    } else if (
      currentUser.role !== 'owner' &&
      !currentUser.permissions.all_branches &&
      currentUser.permissions.allowed_branch_ids.length > 0
    ) {
      const allowedSet = new Set(currentUser.permissions.allowed_branch_ids);
      branches = branches.filter((b: any) => allowedSet.has(Number(b.id)));
    }

    const activeBranchId = await db.resolveBranchId();
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    return c.json({ success: true, branches, active_branch_id: activeBranchId });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب قائمة الفروع' }, 500);
  }
});

app.post('/api/branches', async (c) => {
  try {
    const body = await c.req.json();
    const branch = await db.createBranch(body || {});
    if (branch?.id) {
      try {
        await attendanceDb.provisionBranchAttendanceConfig(Number(branch.id), String(branch.name || ''));
      } catch (e) {
        console.warn('Branch attendance auto-provision note:', (e as any)?.message || e);
      }
    }
    return c.json({ success: true, branch }, 201);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر إنشاء الفرع' }, 400);
  }
});

app.put('/api/branches/:id', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const body = await c.req.json();
    const branch = await db.updateBranch(id, body || {});
    return c.json({ success: true, branch });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تحديث بيانات الفرع' }, 400);
  }
});

app.patch('/api/branches/:id/status', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const body = await c.req.json();
    const branch = await db.toggleBranchStatus(id, Boolean(body?.is_active));
    return c.json({ success: true, branch });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تغيير حالة الفرع' }, 400);
  }
});

app.delete('/api/branches/:id', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const force = c.req.query('force') === '1' || c.req.query('force') === 'true';
    const res = await db.deleteBranch(id, { force });
    return c.json(res);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حذف الفرع' }, 400);
  }
});

app.get('/api/reports/branches-consolidated', async (c) => {
  try {
    const [branches, profitLoss, sales, expenses] = await Promise.all([
      db.getBranches(true),
      db.getProfitLossStatement({ scope: 'all' }),
      db.getSalesSummary({ scope: 'all' }),
      db.getExpensesSummary({ scope: 'all' })
    ]);
    return c.json({
      success: true,
      scope: 'all',
      branches,
      profit_loss: profitLoss,
      sales,
      expenses
    });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تحميل التقرير المجمع للفروع' }, 500);
  }
});

// 0. Daily Journal (دفتر اليومية المطور)
app.get('/api/daily-sheet', async (c) => {
  const dateStr = c.req.query('date') || new Date().toISOString().split('T')[0];
  return c.json(await db.getDailySheet(dateStr));
});

app.post('/api/daily-sheet', async (c) => {
  const body = await c.req.json();
  const currentUser = c.get('erpUser');
  if (currentUser && currentUser.role !== 'owner' && !currentUser.permissions.actions.can_edit_past_days) {
    const todayAmman = getAmmanDateString();
    const sheetDate = String(body?.sheet_date || '').trim();
    if (sheetDate && /^\d{4}-\d{2}-\d{2}$/.test(sheetDate) && sheetDate < todayAmman) {
      return c.json(
        {
          success: false,
          forbidden: true,
          error: '⛔ ليس لديك صلاحية تعديل دفاتر الأيام السابقة — صلاحيتك مقتصرة على اليوم الحالي فقط'
        },
        403
      );
    }
  }
  const rawItemsCount = body?.sales_items_count;
  const itemsCountStr = rawItemsCount === undefined || rawItemsCount === null ? '' : String(rawItemsCount).trim();
  const parsedItemsCount = itemsCountStr === '' ? NaN : Number(itemsCountStr);
  if (itemsCountStr === '' || Number.isNaN(parsedItemsCount) || !Number.isInteger(parsedItemsCount) || parsedItemsCount < 0) {
    return c.json(
      {
        success: false,
        error: '⚠️ حقل «عدد القطع المباعة» إجباري — يرجى إدخال عدد صحيح قبل حفظ اليومية'
      },
      400
    );
  }
  const totalSalesAmount =
    (Number(body?.sales_cash || 0) || 0) +
    (Number(body?.sales_delivery || 0) || 0) +
    (Number(body?.sales_visa || 0) || 0) +
    (Number(body?.sales_ittihad || 0) || 0) +
    (Number(body?.sales_ittihad_qr || 0) || 0) +
    (Number(body?.sales_cliq || 0) || 0) +
    (Number(body?.sales_other || 0) || 0);
  if (totalSalesAmount > 0 && parsedItemsCount <= 0) {
    return c.json(
      {
        success: false,
        error: '⚠️ لا يمكن حفظ اليومية بعدد قطع (0) مع وجود مبيعات مسجلة — يرجى إدخال عدد القطع المباعة الفعلي'
      },
      400
    );
  }
  return c.json(await db.saveDailySheet(body));
});

app.get('/api/daily-sheets-history', async (c) => {
  const limit = parseInt(c.req.query('limit') || '30', 10);
  return c.json(await db.getDailySheetsHistory(limit));
});

app.post('/api/daily-sheets/clear-all', async (c) => {
  const body = await c.req.json();
  if (body.confirm !== 'CONFIRM_DELETE_ALL') {
    return c.json({ success: false, error: 'يتطلب تأكيد أمني لحذف كافة السجلات' }, 400);
  }
  return c.json(await db.clearAllDailySheets());
});

app.post('/api/seed-historical', async (c) => {
  if (typeof db.seedHistoricalSales === 'function') {
    return c.json(await db.seedHistoricalSales(true));
  }
  return c.json({ success: true, message: 'البيانات محملة' });
});

// Cash Opening Movements (رصيد وحركات الصندوق الافتتاحي)
app.get('/api/settings/cash-movements', async (c) => {
  const [movements, summary, cashCustody] = await Promise.all([
    db.getCashOpeningMovements(),
    db.getCashOpeningSummary(),
    db.getCashCustodyOpeningBalance()
  ]);
  return c.json({
    success: true,
    movements,
    summary,
    cash_custody_opening: Number(cashCustody?.amount || 0)
  });
});

app.get('/api/settings/cash-custody', async (c) => {
  const cashCustody = await db.getCashCustodyOpeningBalance();
  return c.json({
    success: true,
    amount: Number(cashCustody?.amount || 0),
    branch_id: cashCustody?.branch_id,
    updated_at: cashCustody?.updated_at || null
  });
});

app.post('/api/settings/cash-custody', async (c) => {
  try {
    const body = await c.req.json();
    const res = await db.saveCashCustodyOpeningBalance(body?.amount ?? 0);
    return c.json(res);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'فشل حفظ رصيد افتتاحي عهدة الكاش' }, 400);
  }
});

app.post('/api/settings/cash-movements', async (c) => {
  try {
    const body = await c.req.json();
    const res = await db.addCashOpeningMovement(body);
    return c.json(res);
  } catch (err) {
    return c.json({ success: false, error: err.message }, 400);
  }
});

app.delete('/api/settings/cash-movements/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const res = await db.deleteCashOpeningMovement(id);
  return c.json(res);
});

// Extra Revenue Opening Movements (رصيد وحركات إيرادات أخرى)
app.get('/api/settings/extra-revenue-movements', async (c) => {
  const [movements, summary] = await Promise.all([
    db.getExtraRevenueOpeningMovements(true),
    db.getExtraRevenueOpeningSummary()
  ]);
  return c.json({ success: true, movements, summary });
});

app.post('/api/settings/extra-revenue-movements', async (c) => {
  try {
    const body = await c.req.json();
    const res = await db.addExtraRevenueOpeningMovement(body);
    return c.json(res);
  } catch (err) {
    return c.json({ success: false, error: err.message }, 400);
  }
});

app.delete('/api/settings/extra-revenue-movements/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const res = await db.deleteExtraRevenueOpeningMovement(id);
  return c.json(res);
});


app.get('/api/backup', async (c) => {
  const scopeParam = String(c.req.query('scope') || 'branch').trim().toLowerCase();
  const isAllScope = scopeParam === 'all';
  const todayStr = new Date().toISOString().split('T')[0];

  if (isAllScope) {
    const branches = await db.getBranches(true);
    const [companySettings, supplierInvoiceCatalog] = await Promise.all([
      db.getCompanySettings(),
      db.getSupplierInvoiceCatalog()
    ]);
    const branchesData = [];
    for (const br of branches) {
      const data = await db.runWithBranchContext(br.id, 'branch', async () => {
        const [sales, expenses, suppliers, employees, checks, banks, partners, investments, imports, accounts, soldItems, cashMovements, cashCustody, extraRevMovements, expenseDefinitions] = await Promise.all([
          db.getSalesSummary({ scope: 'branch', branchId: br.id }),
          db.getExpensesSummary({ scope: 'branch', branchId: br.id }),
          db.getSuppliersList(),
          db.getEmployeesList(),
          db.getChecksList(),
          db.getBankAccounts(),
          db.getPartnersList(),
          db.getInvestmentsList(),
          db.getImportsList(),
          db.getAccounts(),
          db.getSoldItemsLedger(),
          db.getCashOpeningMovements(),
          db.getCashCustodyOpeningBalance(br.id),
          db.getExtraRevenueOpeningMovements(true),
          db.getExpenseDefinitions(br.id)
        ]);
        return {
          branch: br,
          sales,
          expenses,
          suppliers,
          employees,
          checks,
          banks,
          partners,
          investments,
          imports,
          accounts,
          sold_items: soldItems,
          cash_opening_movements: cashMovements,
          cash_custody_opening: Number(cashCustody?.amount || 0),
          extra_revenue_opening_movements: extraRevMovements,
          expense_definitions: expenseDefinitions
        };
      });
      branchesData.push(data);
    }

    const payload = JSON.stringify({
      exported_at: new Date().toISOString(),
      system: 'Nadeem Clothes Store ERP (Next.js + Supabase PostgreSQL)',
      backup_scope: 'all_branches',
      restore_scope_description: 'نسخة احتياطية شاملة لجميع الفروع في المؤسسة (كل فرع مفصول بسجلاته وحساباته).',
      company_settings: companySettings,
      supplier_invoice_catalog: supplierInvoiceCatalog,
      branches_count: branches.length,
      branches: branchesData
    }, null, 2);

    const fileName = `nadeem-erp-backup-all-branches-${todayStr}.json`;
    return new Response(payload, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileName}"`
      }
    });
  }

  const branchId = await db.resolveBranchId();
  const activeBranch = await db.getBranchById(branchId);
  const [companySettings, supplierInvoiceCatalog, sales, expenses, suppliers, employees, checks, banks, partners, investments, imports, accounts, soldItems, cashMovements, cashCustody, extraRevMovements, expenseDefinitions] = await Promise.all([
    db.getCompanySettings(),
    db.getSupplierInvoiceCatalog(),
    db.getSalesSummary({ scope: 'branch', branchId }),
    db.getExpensesSummary({ scope: 'branch', branchId }),
    db.getSuppliersList(),
    db.getEmployeesList(),
    db.getChecksList(),
    db.getBankAccounts(),
    db.getPartnersList(),
    db.getInvestmentsList(),
    db.getImportsList(),
    db.getAccounts(),
    db.getSoldItemsLedger(),
    db.getCashOpeningMovements(),
    db.getCashCustodyOpeningBalance(branchId),
    db.getExtraRevenueOpeningMovements(true),
    db.getExpenseDefinitions(branchId)
  ]);
  const payload = JSON.stringify({
    exported_at: new Date().toISOString(),
    system: 'Nadeem Clothes Store ERP (Next.js + Supabase PostgreSQL)',
    backup_scope: 'single_branch',
    restore_scope_description: `نسخة احتياطية خاصة بالفرع (${activeBranch?.name || ''} - ${activeBranch?.code || branchId}) فقط ولا تؤثر على باقي الفروع عند الاستعادة.`,
    branch: activeBranch,
    company_settings: companySettings,
    supplier_invoice_catalog: supplierInvoiceCatalog,
    sales,
    expenses,
    suppliers,
    employees,
    checks,
    banks,
    partners,
    investments,
    imports,
    accounts,
    sold_items: soldItems,
    cash_opening_movements: cashMovements,
    cash_custody_opening: Number(cashCustody?.amount || 0),
    extra_revenue_opening_movements: extraRevMovements,
    expense_definitions: expenseDefinitions
  }, null, 2);

  const safeCode = String(activeBranch?.code || `BR-${branchId}`).replace(/[^A-Za-z0-9_-]/g, '');
  const fileName = `nadeem-erp-backup-${safeCode}-${todayStr}.json`;
  return new Response(payload, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fileName}"`
    }
  });
});

// 1. Compressed Media Assets Engine (WebP Lossless/Near-Lossless)
app.get('/api/media/stats', async (c) => c.json(await db.getMediaStorageStats()));
app.get('/api/media', async (c) => {
  const entity_type = c.req.query('entity_type') || '';
  const entity_id = c.req.query('entity_id') || '';
  const limit = parseInt(c.req.query('limit') || '100', 10);
  return c.json(await db.getMediaAssetsList({ entity_type, entity_id, limit }));
});
app.post('/api/media', async (c) => c.json(await db.saveMediaAsset(await c.req.json()), 201));
app.get('/api/media/:id/raw', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const asset = await db.getMediaAssetById(id);
  if (!asset || !asset.image_data) return c.json({ error: 'الصورة غير موجودة' }, 404);
  const match = asset.image_data.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return c.json({ error: 'بيانات الصورة غير صالحة' }, 400);
  const binary = Buffer.from(match[2], 'base64');
  return new Response(binary, {
    status: 200,
    headers: {
      'Content-Type': match[1],
      'Content-Length': String(binary.length),
      'Cache-Control': 'public, max-age=31536000, immutable'
    }
  });
});
app.get('/api/media/:id', async (c) => {
  const asset = await db.getMediaAssetById(parseInt(c.req.param('id'), 10));
  if (!asset) return c.json({ error: 'الصورة غير موجودة' }, 404);
  return c.json(asset);
});
app.delete('/api/media/:id', async (c) => c.json(await db.deleteMediaAsset(parseInt(c.req.param('id'), 10))));

// 2. ERP Operational Modules
app.get('/api/modules/sales-summary', async (c) => c.json(await db.getSalesSummary()));
app.get('/api/modules/expenses-summary', async (c) => c.json(await db.getExpensesSummary()));
app.post('/api/modules/expenses', async (c) => c.json(await db.createExpenseRecord(await c.req.json()), 201));
app.delete('/api/modules/expenses/:id', async (c) => c.json(await db.deleteExpenseRecord(parseInt(c.req.param('id'), 10))));
app.get('/api/modules/suppliers', async (c) => c.json(await db.getSuppliersList()));
app.get('/api/modules/suppliers/catalog', async (c) => {
  try {
    c.header('Cache-Control', 'no-store');
    return c.json(await db.getSupplierInvoiceCatalog());
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر جلب قوائم الفواتير' }, 500);
  }
});
app.post('/api/modules/suppliers/catalog', async (c) => {
  try {
    return c.json(await db.saveSupplierInvoiceCatalog(await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر حفظ قوائم الفواتير' }, 400);
  }
});
app.put('/api/modules/suppliers/catalog', async (c) => {
  try {
    return c.json(await db.saveSupplierInvoiceCatalog(await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر حفظ قوائم الفواتير' }, 400);
  }
});
app.get('/api/modules/suppliers/payment-targets', async (c) => {
  try {
    const name = c.req.query('name') || '';
    return c.json(await db.getSupplierPaymentTargets(name));
  } catch (err) {
    return c.json({ error: err.message || 'تعذر جلب حسابات المورد' }, 400);
  }
});
app.post('/api/modules/suppliers', async (c) => {
  try {
    return c.json(await db.createSupplier(await c.req.json()), 201);
  } catch (err) {
    return c.json({ error: err.message || 'تعذر إضافة المورد' }, 400);
  }
});
app.put('/api/modules/suppliers/:id', async (c) => {
  try {
    return c.json(await db.updateSupplier(parseInt(c.req.param('id'), 10), await c.req.json()));
  } catch (err) {
    return c.json({ error: err.message || 'تعذر تحديث بيانات المورد' }, 400);
  }
});
app.get('/api/modules/suppliers/goods-cost', async (c) => {
  try {
    return c.json(await db.getSupplierGoodsCostReport());
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر تحميل تقرير حساب تكلفة البضائع' }, 500);
  }
});
app.get('/api/modules/suppliers/:id/statement', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const name = c.req.query('name') || '';
  return c.json(await db.getSupplierStatement(id, name));
});
app.get('/api/modules/suppliers/invoices/:id', async (c) => {
  try {
    return c.json(await db.getSupplierInvoiceById(parseInt(c.req.param('id'), 10)));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر جلب تفاصيل الفاتورة' }, 404);
  }
});
app.post('/api/modules/suppliers/invoices', async (c) => {
  try {
    return c.json(await db.createSupplierInvoice(await c.req.json()), 201);
  } catch (err) {
    return c.json({ error: err.message || 'تعذر حفظ الفاتورة' }, 400);
  }
});
app.put('/api/modules/suppliers/invoices/:id', async (c) => {
  try {
    return c.json(await db.updateSupplierInvoice(parseInt(c.req.param('id'), 10), await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر تعديل الفاتورة' }, 400);
  }
});
app.delete('/api/modules/suppliers/invoices/:id', async (c) => {
  try {
    return c.json(await db.deleteSupplierInvoice(parseInt(c.req.param('id'), 10)));
  } catch (err) {
    return c.json({ error: err.message || 'تعذر حذف الفاتورة' }, 400);
  }
});
app.delete('/api/modules/suppliers/:id', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const name = c.req.query('name') || '';
    return c.json(await db.deleteSupplier(id, name));
  } catch (err) {
    return c.json({ error: err.message || 'تعذر حذف المورد' }, 400);
  }
});
app.get('/api/modules/employees', async (c) => c.json(await db.getEmployeesList()));
app.get('/api/modules/employees/next-number', async (c) => c.json(await db.getNextEmployeeNumberInfo()));
app.get('/api/modules/employees/transactions', async (c) => c.json(await db.getAllEmployeeTransactions()));
app.get('/api/modules/employees/:id/statement', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const name = c.req.query('name') || '';
  return c.json(await db.getEmployeeStatement(id, name));
});
app.get('/api/modules/employees/:id/files', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  return c.json(await db.getEmployeeFiles(id));
});
app.post('/api/modules/employees/:id/files', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const body = await c.req.json();
    const files = Array.isArray(body?.files) ? body.files : (body?.file_name ? [body] : []);
    return c.json(await db.addEmployeeFiles(id, files), 201);
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر رفع الملفات' }, 400);
  }
});
app.get('/api/modules/employee-files/:fileId/raw', async (c) => {
  const fileId = parseInt(c.req.param('fileId'), 10);
  const file = await db.getEmployeeFileById(fileId);
  if (!file || !file.file_data) return c.json({ error: 'الملف غير موجود' }, 404);
  const match = String(file.file_data).match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return c.json({ error: 'بيانات الملف غير صالحة' }, 400);
  const binary = Buffer.from(match[2], 'base64');
  const isDownload = c.req.query('download') === '1';
  const safeName = encodeURIComponent(file.file_name || 'file');
  return new Response(binary, {
    status: 200,
    headers: {
      'Content-Type': file.mime_type || match[1] || 'application/octet-stream',
      'Content-Disposition': `${isDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${safeName}`,
      'Cache-Control': 'private, max-age=3600'
    }
  });
});
app.delete('/api/modules/employee-files/:fileId', async (c) => {
  const fileId = parseInt(c.req.param('fileId'), 10);
  return c.json(await db.deleteEmployeeFile(fileId));
});
app.get('/api/modules/employees/:id/leaves', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    return c.json(await db.getEmployeeLeaves(id));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر جلب سجل الإجازات' }, 400);
  }
});
app.post('/api/modules/employees/:id/leaves', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    return c.json(await db.createEmployeeLeave(id, await c.req.json()), 201);
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر إضافة سجل الإجازة' }, 400);
  }
});
app.put('/api/modules/employee-leaves/:leaveId', async (c) => {
  try {
    const leaveId = parseInt(c.req.param('leaveId'), 10);
    return c.json(await db.updateEmployeeLeave(leaveId, await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر تعديل سجل الإجازة' }, 400);
  }
});
app.delete('/api/modules/employee-leaves/:leaveId', async (c) => {
  const leaveId = parseInt(c.req.param('leaveId'), 10);
  return c.json(await db.deleteEmployeeLeave(leaveId));
});
app.get('/api/modules/employees/:id/attendance', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    return c.json(await db.getEmployeeAttendance(id));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر جلب سجل الدوام' }, 400);
  }
});
app.post('/api/modules/employees/:id/attendance', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const body = await c.req.json();
    if (Array.isArray(body?.rows)) {
      return c.json(await db.createEmployeeAttendanceBulk(id, body.rows), 201);
    }
    return c.json(await db.createEmployeeAttendance(id, body), 201);
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر إضافة سجل الدوام' }, 400);
  }
});
app.put('/api/modules/employee-attendance/:attId', async (c) => {
  try {
    const attId = parseInt(c.req.param('attId'), 10);
    return c.json(await db.updateEmployeeAttendance(attId, await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر تعديل سجل الدوام' }, 400);
  }
});
app.delete('/api/modules/employee-attendance/:attId', async (c) => {
  const attId = parseInt(c.req.param('attId'), 10);
  return c.json(await db.deleteEmployeeAttendance(attId));
});
app.get('/api/modules/employees/:id/monthly-entitlements', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const year = c.req.query('year');
    return c.json(await db.getEmployeeMonthlyEntitlements(id, year || null));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر جلب المستحقات والأجور الشهرية' }, 400);
  }
});
app.put('/api/modules/employees/:id/monthly-entitlements', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    return c.json(await db.upsertEmployeeMonthlyEntitlement(id, await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر حفظ المستحقات والأجور الشهرية' }, 400);
  }
});
app.get('/api/modules/employees/:id/social-security-history', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    return c.json(await db.getEmployeeSocialSecurityHistory(id));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر جلب سجل تغييرات حالة الضمان' }, 400);
  }
});
app.post('/api/modules/employees/:id/social-security-history', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    return c.json(await db.createEmployeeSocialSecurityHistory(id, await c.req.json()), 201);
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر إضافة تغيير حالة الضمان' }, 400);
  }
});
app.put('/api/modules/employee-social-security-history/:histId', async (c) => {
  try {
    const histId = parseInt(c.req.param('histId'), 10);
    return c.json(await db.updateEmployeeSocialSecurityHistory(histId, await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر تعديل سجل حالة الضمان' }, 400);
  }
});
app.delete('/api/modules/employee-social-security-history/:histId', async (c) => {
  try {
    const histId = parseInt(c.req.param('histId'), 10);
    return c.json(await db.deleteEmployeeSocialSecurityHistory(histId));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر حذف سجل حالة الضمان' }, 400);
  }
});
app.post('/api/modules/employees', async (c) => {
  try {
    return c.json(await db.createEmployee(await c.req.json()), 201);
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر إضافة الموظف' }, 400);
  }
});
app.put('/api/modules/employees/:id', async (c) => {
  try {
    return c.json(await db.updateEmployee(parseInt(c.req.param('id'), 10), await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر تعديل بيانات الموظف' }, 400);
  }
});
app.patch('/api/modules/employees/:id', async (c) => {
  try {
    return c.json(await db.updateEmployee(parseInt(c.req.param('id'), 10), await c.req.json()));
  } catch (err: any) {
    return c.json({ error: err?.message || 'تعذر تعديل بيانات الموظف' }, 400);
  }
});
app.delete('/api/modules/employees/:id', async (c) => c.json(await db.deleteEmployee(parseInt(c.req.param('id'), 10))));
app.get('/api/modules/receivables', async (c) => c.json(await db.getReceivablesSummary()));
app.get('/api/modules/checks', async (c) => c.json(await db.getChecksList()));
app.post('/api/modules/checks', async (c) => {
  try {
    return c.json(await db.createCheck(await c.req.json()), 201);
  } catch (err) {
    return c.json({ error: err.message || 'تعذر حفظ الشيك' }, 400);
  }
});
app.put('/api/modules/checks/:id', async (c) => {
  try {
    return c.json(await db.updateCheck(parseInt(c.req.param('id'), 10), await c.req.json()));
  } catch (err) {
    return c.json({ error: err.message || 'تعذر تعديل الشيك' }, 400);
  }
});
app.patch('/api/modules/checks/:id/status', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const body = await c.req.json();
  return c.json(await db.updateCheckStatus(id, body.status));
});
app.post('/api/modules/checks/:id/payments', async (c) => {
  try {
    return c.json(await db.addCheckPayment(parseInt(c.req.param('id'), 10), await c.req.json()), 201);
  } catch (err) {
    return c.json({ error: err.message || 'تعذر إضافة الدفعة للشيك' }, 400);
  }
});
app.delete('/api/modules/checks/payments/:paymentId', async (c) => {
  try {
    return c.json(await db.deleteCheckPayment(parseInt(c.req.param('paymentId'), 10)));
  } catch (err) {
    return c.json({ error: err.message || 'تعذر حذف الدفعة' }, 400);
  }
});
app.delete('/api/modules/checks/:id', async (c) => c.json(await db.deleteCheck(parseInt(c.req.param('id'), 10))));
app.get('/api/modules/partners', async (c) => c.json(await db.getPartnersList()));
app.post('/api/modules/partners', async (c) => c.json(await db.createPartner(await c.req.json()), 201));
app.delete('/api/modules/partners/:id', async (c) => c.json(await db.deletePartner(parseInt(c.req.param('id'), 10))));
app.get('/api/modules/investments', async (c) => c.json(await db.getInvestmentsList()));
app.post('/api/modules/investments', async (c) => c.json(await db.createInvestment(await c.req.json()), 201));
app.delete('/api/modules/investments/:id', async (c) => c.json(await db.deleteInvestment(parseInt(c.req.param('id'), 10))));
app.get('/api/modules/imports', async (c) => c.json(await db.getImportsList()));
app.post('/api/modules/imports', async (c) => c.json(await db.createImport(await c.req.json()), 201));
app.delete('/api/modules/imports/:id', async (c) => c.json(await db.deleteImport(parseInt(c.req.param('id'), 10))));
app.get('/api/modules/profit-loss', async (c) => c.json(await db.getProfitLossStatement()));

// 2.5 Banks Module (البنوك والحسابات البنكية وحركات دائن/مدين)
app.get('/api/modules/banks', async (c) => c.json(await db.getBankAccounts()));
app.post('/api/modules/banks', async (c) => {
  try {
    return c.json(await db.createBankAccount(await c.req.json()), 201);
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});
app.put('/api/modules/banks/:id', async (c) => {
  try {
    return c.json(await db.updateBankAccount(parseInt(c.req.param('id'), 10), await c.req.json()));
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});
app.delete('/api/modules/banks/:id', async (c) => c.json(await db.deleteBankAccount(parseInt(c.req.param('id'), 10))));
app.get('/api/modules/banks/:id/movements', async (c) => {
  const details = await db.getBankAccountMovements(parseInt(c.req.param('id'), 10));
  if (!details) return c.json({ error: 'الحساب البنكي غير موجود' }, 404);
  return c.json(details);
});
app.post('/api/modules/banks/:id/transactions', async (c) => {
  try {
    return c.json(await db.addBankTransaction(parseInt(c.req.param('id'), 10), await c.req.json()), 201);
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});
app.delete('/api/modules/banks/transactions/:txId', async (c) => {
  try {
    return c.json(await db.deleteBankTransaction(parseInt(c.req.param('txId'), 10)));
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

// 2.6 Sold Items Ledger (جدول عدد القطع المباعة - فرع المصاريف الثابتة)
app.get('/api/modules/sold-items-ledger', async (c) => c.json(await db.getSoldItemsLedger()));
app.post('/api/modules/sold-items-ledger', async (c) => {
  try {
    return c.json(await db.addSoldItemsMovement(await c.req.json()), 201);
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});
app.delete('/api/modules/sold-items-ledger/:id', async (c) => c.json(await db.deleteSoldItemsMovement(parseInt(c.req.param('id'), 10))));

// 3. Accounting Core
app.get('/api/dashboard', async (c) => c.json(await db.getDashboardSummary()));
app.get('/api/accounts', async (c) => c.json(await db.getAccounts()));
app.post('/api/accounts', async (c) => c.json(await db.createAccount(await c.req.json()), 201));
app.get('/api/journal', async (c) => c.json(await db.getJournalEntries(parseInt(c.req.query('limit') || '100', 10))));
app.post('/api/journal', async (c) => c.json(await db.createJournalEntry(await c.req.json()), 201));
app.get('/api/invoices', async (c) => c.json(await db.getInvoices(c.req.query('type') || 'sales')));
app.post('/api/invoices', async (c) => c.json(await db.createInvoice(await c.req.json()), 201));
app.get('/api/vouchers', async (c) => c.json(await db.getVouchers(c.req.query('type') || 'receipt')));
app.post('/api/vouchers', async (c) => c.json(await db.createVoucher(await c.req.json()), 201));
app.get('/api/contacts', async (c) => c.json(await db.getContacts(c.req.query('type') || null)));
app.post('/api/contacts', async (c) => c.json(await db.createContact(await c.req.json()), 201));
app.get('/api/reports/trial-balance', async (c) => c.json(await db.getTrialBalance()));
app.get('/api/reports/general-ledger', async (c) => {
  const accountId = parseInt(c.req.query('accountId') || '0', 10);
  if (!accountId) return c.json({ error: 'رقم الحساب مطلوب (accountId)' }, 400);
  return c.json(await db.getGeneralLedger(accountId, c.req.query('startDate') || null, c.req.query('endDate') || null));
});
app.get('/api/reports/income-statement', async (c) => c.json(await db.getIncomeStatement()));
app.get('/api/reports/balance-sheet', async (c) => c.json(await db.getBalanceSheet()));

// 4. App Settings (إعدادات المصاريف التشغيلية والثابتة + مسميات خانات المبيعات + بيانات المنشأة والنظام)
app.get('/api/settings/expense-definitions', async (c) => c.json(await db.getExpenseDefinitions()));
app.post('/api/settings/expense-definitions', async (c) => c.json(await db.saveExpenseDefinitions(await c.req.json())));

app.get('/api/settings/sales-field-names', async (c) => {
  try {
    const names = await db.getCustomSalesFieldNames();
    return c.json({ success: true, names });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب مسميات خانات المبيعات' }, 500);
  }
});

app.put('/api/settings/sales-field-names', async (c) => {
  try {
    const body = await c.req.json();
    const res = await db.saveCustomSalesFieldNames(body?.names || body || {});
    return c.json(res);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حفظ مسميات خانات المبيعات' }, 400);
  }
});

app.get('/api/settings/company', async (c) => {
  try {
    const [settings, branchId] = await Promise.all([
      db.getCompanySettings(),
      db.resolveBranchId()
    ]);
    const activeBranch = await db.getBranchById(branchId);
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    return c.json({ success: true, settings, active_branch: activeBranch });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب بيانات المنشأة والنظام' }, 500);
  }
});

app.put('/api/settings/company', async (c) => {
  try {
    const body = await c.req.json();
    const res = await db.saveCompanySettings(body || {});
    return c.json(res);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حفظ بيانات المنشأة والنظام' }, 400);
  }
});

// 5. Dynamic QR Terminal & Attendance System (نظام الحضور والانصراف عبر QR)
function extractClientIp(c: any): string {
  const fwd = c.req.header('x-forwarded-for') || c.req.header('cf-connecting-ip') || c.req.header('x-real-ip') || '';
  return String(fwd).split(',')[0].trim() || '127.0.0.1';
}

function extractCookieValue(c: any, cookieName: string): string {
  const raw = c.req.header('cookie') || '';
  if (!raw) return '';
  const escaped = cookieName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = raw.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return String(m[1] || '').trim();
  }
}

function appendEmployeeCookies(c: any, deviceId: string, token?: string, clearToken = false) {
  const maxAge = 60 * 60 * 24 * 400; // 400 days (browser max; HttpOnly survives iOS Safari 7-day ITP cap)
  const proto = String(c.req.header('x-forwarded-proto') || '').toLowerCase();
  const isHttps = proto === 'https' || String(c.req.url || '').startsWith('https://');
  const secureFlag = isHttps ? '; Secure' : '';
  if (deviceId) {
    // Primary server-managed HttpOnly cookie (never overwritten by client JS -> immune to iOS Safari ITP 7-day cap)
    c.header(
      'Set-Cookie',
      `nadeem_emp_did_srv=${encodeURIComponent(deviceId)}; Path=/; HttpOnly; Max-Age=${maxAge}; SameSite=Lax${secureFlag}`,
      { append: true }
    );
    // Secondary readable cookie for client-side convenience
    c.header(
      'Set-Cookie',
      `nadeem_emp_device_id=${encodeURIComponent(deviceId)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secureFlag}`,
      { append: true }
    );
  }
  if (token) {
    c.header(
      'Set-Cookie',
      `nadeem_emp_tok_srv=${encodeURIComponent(token)}; Path=/; HttpOnly; Max-Age=${maxAge}; SameSite=Lax${secureFlag}`,
      { append: true }
    );
    c.header(
      'Set-Cookie',
      `nadeem_emp_token=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secureFlag}`,
      { append: true }
    );
  } else if (clearToken) {
    c.header(
      'Set-Cookie',
      `nadeem_emp_tok_srv=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax${secureFlag}`,
      { append: true }
    );
    c.header(
      'Set-Cookie',
      `nadeem_emp_token=; Path=/; Max-Age=0; SameSite=Lax${secureFlag}`,
      { append: true }
    );
  }
}

async function ensureUserAllowedForEntityBranch(
  c: any,
  entity: 'employee' | 'terminal_device' | 'early_request' | 'attendance_log',
  entityId: number
): Promise<boolean> {
  const currentUser = c.get('erpUser');
  if (!currentUser || currentUser.role === 'owner') return true;
  const perms = currentUser.permissions;
  if (perms.all_branches || !Array.isArray(perms.allowed_branch_ids) || perms.allowed_branch_ids.length === 0) {
    return true;
  }
  const entBranchId = await attendanceDb.getEntityBranchId(entity, entityId);
  if (!entBranchId) return true;
  return perms.allowed_branch_ids.includes(Number(entBranchId));
}

function extractBearerToken(c: any, customHeader?: string): string {
  if (customHeader) {
    const val = c.req.header(customHeader);
    if (val) return val.trim();
  }
  const auth = c.req.header('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

function extractCandidateEmployeeDeviceIds(c: any, bodyDeviceId?: any): string[] {
  const raw = [
    extractCookieValue(c, 'nadeem_emp_did_srv'), // Server HttpOnly cookie FIRST (most reliable on iOS Safari)
    extractCookieValue(c, 'nadeem_emp_device_id'),
    String(c.req.header('x-employee-device-id') || '').trim(),
    String(bodyDeviceId || '').trim(),
    String(c.req.query('deviceId') || '').trim()
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of raw) {
    const clean = String(val || '').trim();
    if (clean && /^[A-Za-z0-9_-]{8,128}$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function extractEmployeeSessionToken(c: any): string {
  return (
    extractBearerToken(c, 'x-employee-token') ||
    extractCookieValue(c, 'nadeem_emp_tok_srv') ||
    extractCookieValue(c, 'nadeem_emp_token')
  );
}

async function authenticateEmployeeRequest(c: any, body?: any) {
  // Always load persistent DB HMAC secret before verifying any employee token (critical on cold starts!)
  await attendanceDb.ensureAttendanceSchema();

  const empToken = extractEmployeeSessionToken(c);
  const candidateDeviceIds = extractCandidateEmployeeDeviceIds(c, body?.deviceId);
  const requestedEmployeeId = Number(body?.employeeId || c.req.query('employeeId') || 0) || null;
  const qrToken = String(body?.qrToken || body?.token || '').trim();
  const qrBranchId = qrToken ? await attendanceDb.resolveTerminalBranchFromQr(qrToken) : null;

  // If scanning a QR code from a specific branch on a multi-branch phone, enforce strict per-branch routing!
  if (qrBranchId && candidateDeviceIds.length > 0) {
    const branchMatch = await attendanceDb.resolveEmployeeByBoundDevice(candidateDeviceIds, {
      strictBranchId: qrBranchId
    });
    if (
      branchMatch.success &&
      branchMatch.bound &&
      branchMatch.employee?.id &&
      Number(branchMatch.employee.branch_id || 0) === Number(qrBranchId)
    ) {
      if (branchMatch.requires_pin) {
        // Verify existing token belongs specifically to THIS branch's employee before allowing
        const verified = empToken ? verifyEmployeeSessionToken(empToken) : { valid: false as const };
        if (verified.valid && Number(verified.employeeId) === Number(branchMatch.employee.id)) {
          const access = await attendanceDb.verifyEmployeeDeviceAccess({
            employeeId: verified.employeeId!,
            tokenVersion: verified.version,
            tokenDeviceId: verified.deviceId,
            candidateDeviceIds
          });
          if (access.valid) {
            return { valid: true as const, employeeId: verified.employeeId!, deviceId: access.boundDeviceId };
          }
        }
        return {
          valid: false as const,
          status: 401,
          requires_pin: true,
          error: 'يرجى إدخال رمز الدخول (PIN) الخاص بك للمتابعة'
        };
      }
      return {
        valid: true as const,
        employeeId: branchMatch.employee.id,
        deviceId: branchMatch.device_id || candidateDeviceIds[0]
      };
    }
    if ((branchMatch as any).branch_not_activated) {
      return {
        valid: false as const,
        status: 403,
        branch_not_activated: true,
        target_branch_id: (branchMatch as any).target_branch_id,
        target_branch_name: (branchMatch as any).target_branch_name,
        error: (branchMatch as any).error
      };
    }
  }

  if (empToken) {
    const verified = verifyEmployeeSessionToken(empToken);
    if (verified.valid && verified.employeeId) {
      const access = await attendanceDb.verifyEmployeeDeviceAccess({
        employeeId: verified.employeeId,
        tokenVersion: verified.version,
        tokenDeviceId: verified.deviceId,
        candidateDeviceIds
      });
      if (access.valid) {
        return { valid: true as const, employeeId: verified.employeeId, deviceId: access.boundDeviceId };
      }
      // If the token failed only because employee was switched or cleared, still allow fallback by bound device below
      if (!candidateDeviceIds.length) {
        return access;
      }
    } else if (!candidateDeviceIds.length) {
      return {
        valid: false as const,
        status: 401,
        device_revoked: true,
        error: verified.error || 'جلسة الموظف غير صالحة — يرجى إعادة فتح رابط التفعيل من الإدارة'
      };
    }
  }

  // Fallback: resolve strictly by bound deviceId in DB ONLY if employee does NOT require a PIN!
  if (candidateDeviceIds.length > 0) {
    const resolved = await attendanceDb.resolveEmployeeByBoundDevice(candidateDeviceIds, {
      preferredBranchId: qrBranchId,
      preferredEmployeeId: requestedEmployeeId
    });
    if (resolved.success && resolved.bound && resolved.employee?.id) {
      if (resolved.requires_pin) {
        return {
          valid: false as const,
          status: 401,
          requires_pin: true,
          error: 'يرجى إدخال رمز الدخول (PIN) الخاص بك للمتابعة'
        };
      }
      return {
        valid: true as const,
        employeeId: resolved.employee.id,
        deviceId: resolved.device_id || candidateDeviceIds[0]
      };
    }
    if ((resolved as any).device_revoked) {
      return {
        valid: false as const,
        status: 403,
        device_revoked: true,
        error: (resolved as any).error || '⛔ هذا الجهاز غير معتمد — يرجى مراجعة الإدارة'
      };
    }
  }

  return {
    valid: false as const,
    status: 403,
    device_revoked: true,
    error: '⛔ هذا الجهاز غير مفعّل بعد — يرجى فتح رابط هاتف الموظف (QR) الخاص بك المرسل من الإدارة'
  };
}

// 5.1 Terminal Authorization & Dynamic QR Token
app.post('/api/terminal/authorize', async (c) => {
  try {
    const body = await c.req.json();
    const res = await attendanceDb.authorizeTerminalDevice({
      pin: String(body?.pin || ''),
      deviceId: body?.deviceId ? String(body.deviceId) : undefined,
      deviceName: body?.deviceName ? String(body.deviceName) : undefined,
      branchId: body?.branchId ? Number(body.branchId) : undefined,
      userAgent: c.req.header('user-agent') || '',
      ipAddress: extractClientIp(c)
    });
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تفويض الجهاز' }, 500);
  }
});

app.get('/api/terminal/token', async (c) => {
  try {
    const deviceSessionToken = extractBearerToken(c, 'x-device-token') || String(c.req.query('token') || '');
    const res = await attendanceDb.issueTerminalQrToken({
      deviceSessionToken,
      ipAddress: extractClientIp(c)
    });
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر توليد رمز QR' }, 500);
  }
});

app.get('/api/terminal/devices', async (c) => {
  try {
    const devices = await attendanceDb.getTerminalDevices();
    return c.json({ success: true, devices });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب الأجهزة المفوضة' }, 500);
  }
});

app.patch('/api/terminal/devices/:id', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'terminal_device', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية إدارة أجهزة هذا الفرع' }, 403);
    }
    const body = await c.req.json();
    const device = await attendanceDb.updateTerminalDeviceStatus(id, body || {});
    return c.json({ success: true, device });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تحديث حالة الجهاز' }, 400);
  }
});

app.delete('/api/terminal/devices/:id', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'terminal_device', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية حذف أجهزة هذا الفرع' }, 403);
    }
    const res = await attendanceDb.deleteTerminalDevice(id);
    return c.json(res);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حذف الجهاز' }, 400);
  }
});

// 5.2 Employee Attendance Endpoints (Single-Device Bound & Locked Identity)
app.get('/api/attendance/employees', async (c) => {
  try {
    const employees = await attendanceDb.getAttendanceEmployeesPublic();
    return c.json({ success: true, employees });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب قائمة الموظفين' }, 500);
  }
});

app.get('/api/attendance/device-identity', async (c) => {
  try {
    await attendanceDb.ensureAttendanceSchema();
    const candidateDeviceIds = extractCandidateEmployeeDeviceIds(c);
    if (candidateDeviceIds.length === 0) {
      c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
      return c.json({ success: true, bound: false });
    }
    const qrParam = String(c.req.query('qr') || c.req.query('t') || '').trim();
    const qrBranchId = qrParam ? await attendanceDb.resolveTerminalBranchFromQr(qrParam) : null;
    const queryBranchId = Number(c.req.query('branchId') || c.req.query('branch') || c.req.query('b') || 0) || null;
    const queryEmployeeId = Number(c.req.query('employeeId') || 0) || null;
    const strictBranchId = qrBranchId || queryBranchId || null;

    const res = await attendanceDb.resolveEmployeeByBoundDevice(candidateDeviceIds, {
      strictBranchId,
      preferredBranchId: strictBranchId,
      preferredEmployeeId: queryEmployeeId
    });
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!res.success || !res.bound) {
      if ((res as any).device_id) {
        appendEmployeeCookies(c, String((res as any).device_id));
      }
      return c.json({
        success: true,
        bound: false,
        branch_not_activated: Boolean((res as any).branch_not_activated),
        target_branch_id: (res as any).target_branch_id || undefined,
        target_branch_name: (res as any).target_branch_name || undefined,
        device_id: (res as any).device_id || undefined,
        bound_profiles: (res as any).bound_profiles || undefined,
        device_revoked: Boolean((res as any).device_revoked),
        error: (res as any).error || undefined
      });
    }

    const canonicalDeviceId = String(res.device_id || candidateDeviceIds[0]);

    // When employee requires PIN, verify any existing session token server-side so stale tokens never flash-then-kick
    let sessionValid = !res.requires_pin;
    if (res.requires_pin && res.employee?.id) {
      const existingToken = extractEmployeeSessionToken(c);
      if (existingToken) {
        const verified = verifyEmployeeSessionToken(existingToken);
        if (verified.valid && Number(verified.employeeId) === Number(res.employee.id)) {
          const access = await attendanceDb.verifyEmployeeDeviceAccess({
            employeeId: verified.employeeId!,
            tokenVersion: verified.version,
            tokenDeviceId: verified.deviceId,
            candidateDeviceIds: [canonicalDeviceId, ...candidateDeviceIds]
          });
          sessionValid = access.valid;
        }
      }
    }

    appendEmployeeCookies(c, canonicalDeviceId, res.token || undefined, res.requires_pin && !sessionValid);
    return c.json({ ...res, device_id: canonicalDeviceId, session_valid: sessionValid });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر التحقق من هوية الجهاز' }, 500);
  }
});

app.post('/api/attendance/employee-login', async (c) => {
  try {
    await attendanceDb.ensureAttendanceSchema();
    const body = await c.req.json();
    const candidateDeviceIds = extractCandidateEmployeeDeviceIds(c, body?.deviceId);
    const employeeId = Number(body?.employeeId || 0);
    if (!employeeId) return c.json({ success: false, error: 'تعذر تحديد هوية الموظف المرتبط بالجهاز' }, 400);
    const res = await attendanceDb.loginAttendanceEmployee(employeeId, body?.pin, candidateDeviceIds);
    const finalDid = (res as any).device_id || candidateDeviceIds[0] || '';
    if (res.success && res.token && finalDid) {
      appendEmployeeCookies(c, finalDid, res.token);
    }
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تسجيل دخول الموظف' }, 500);
  }
});

async function handlePersonalLinkActivation(c: any, linkToken: string, bodyDeviceId?: string) {
  await attendanceDb.ensureAttendanceSchema();
  if (!linkToken) return c.json({ success: false, error: 'رابط الموظف غير صالح' }, 400);
  const verified = verifyEmployeeSessionToken(linkToken);
  if (!verified.valid || !verified.employeeId) {
    return c.json({ success: false, error: 'رابط الموظف غير صالح أو منتهي' }, 401);
  }

  const candidateDeviceIds = extractCandidateEmployeeDeviceIds(c, bodyDeviceId);
  const primaryDeviceId = candidateDeviceIds[0] || generateEmployeeDeviceId();
  const res = await attendanceDb.activateEmployeePersonalLink({
    employeeId: verified.employeeId,
    tokenVersion: verified.version || 1,
    tokenBranchId: verified.branchId,
    deviceId: primaryDeviceId,
    candidateDeviceIds: candidateDeviceIds.length > 0 ? candidateDeviceIds : [primaryDeviceId],
    userAgent: c.req.header('user-agent') || '',
    ipAddress: extractClientIp(c)
  });
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (res.success) {
    // Always bind server HttpOnly device cookie; only set session token cookie when no PIN is required
    appendEmployeeCookies(c, res.device_id || primaryDeviceId, res.token || undefined, Boolean(res.has_pin));
  }
  return c.json(res, res.status as any);
}

app.get('/api/attendance/me-from-link', async (c) => {
  return c.json(
    { success: false, error: 'يرجى تفعيل الرابط عبر صفحة دوام الموظفين (POST /api/attendance/activate-link)' },
    405
  );
});

app.post('/api/attendance/activate-link', async (c) => {
  try {
    const body = await c.req.json();
    const linkToken = String(body?.link || body?.token || '').trim();
    return await handlePersonalLinkActivation(c, linkToken, body?.deviceId);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تفعيل رابط الموظف' }, 500);
  }
});

app.get('/api/attendance/admin/employees/:id/personal-link', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'employee', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية الوصول إلى موظفي هذا الفرع' }, 403);
    }
    const info = await attendanceDb.getEmployeePersonalLinkInfo(id);
    if (!info) return c.json({ success: false, error: 'الموظف غير موجود' }, 404);
    return c.json({ success: true, ...info });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر توليد رابط الموظف' }, 500);
  }
});

app.post('/api/attendance/admin/employees/:id/reset-device', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'employee', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية إدارة أجهزة موظفي هذا الفرع' }, 403);
    }
    const res = await attendanceDb.resetEmployeeBoundDevice(id);
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر إلغاء ربط جهاز الموظف' }, 500);
  }
});

app.get('/api/attendance/status', async (c) => {
  try {
    const auth = await authenticateEmployeeRequest(c);
    if (!auth.valid) return c.json({ success: false, ...auth }, auth.status as any);
    const month = c.req.query('month') || undefined;
    const status = await attendanceDb.getEmployeeAttendanceStatus(auth.employeeId, month);
    if (auth.deviceId) {
      appendEmployeeCookies(c, auth.deviceId);
    }
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    return c.json(status);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب حالة الدوام' }, 400);
  }
});

app.post('/api/attendance/check-in', async (c) => {
  try {
    const body = await c.req.json();
    const auth = await authenticateEmployeeRequest(c, body);
    if (!auth.valid) return c.json({ success: false, ...auth }, auth.status as any);
    if (auth.deviceId) {
      appendEmployeeCookies(c, auth.deviceId);
    }
    const res = await attendanceDb.performAttendanceCheckIn({
      employeeId: auth.employeeId,
      qrToken: String(body?.qrToken || body?.token || '')
    });
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تسجيل الدخول' }, 500);
  }
});

app.post('/api/attendance/action', async (c) => {
  try {
    const body = await c.req.json();
    const auth = await authenticateEmployeeRequest(c, body);
    if (!auth.valid) return c.json({ success: false, ...auth }, auth.status as any);
    if (auth.deviceId) {
      appendEmployeeCookies(c, auth.deviceId);
    }
    const res = await attendanceDb.performAttendanceAction({
      employeeId: auth.employeeId,
      action: body?.action,
      breakType: body?.breakType || body?.break_type,
      qrToken: String(body?.qrToken || body?.token || ''),
      notes: body?.notes
    });
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تنفيذ حركة الدوام' }, 500);
  }
});

app.post('/api/attendance/note', async (c) => {
  try {
    const body = await c.req.json();
    const auth = await authenticateEmployeeRequest(c, body);
    if (!auth.valid) return c.json({ success: false, ...auth }, auth.status as any);
    const res = await attendanceDb.saveEmployeeAttendanceNote({
      employeeId: auth.employeeId,
      note: String(body?.note ?? body?.notes ?? ''),
      logId: body?.logId ? Number(body.logId) : undefined,
      workDate: body?.workDate ? String(body.workDate) : undefined
    });
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حفظ ملاحظة الدوام' }, 500);
  }
});

// 5.3 Owner Admin Attendance Settings & Approvals
app.get('/api/attendance/admin/overview', async (c) => {
  try {
    const data = await attendanceDb.getAttendanceAdminOverview();
    c.header('Cache-Control', 'no-store');
    return c.json(data);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تحميل إعدادات الحضور' }, 500);
  }
});

app.put('/api/attendance/admin/settings', async (c) => {
  try {
    const body = await c.req.json();
    const settings = await attendanceDb.saveAttendanceSettings(body || {});
    return c.json({ success: true, settings });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حفظ إعدادات الحضور' }, 400);
  }
});

app.put('/api/attendance/admin/employees/:id/schedule', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'employee', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية تعديل جدول موظفي هذا الفرع' }, 403);
    }
    const body = await c.req.json();
    const employee = await attendanceDb.updateEmployeeAttendanceSchedule(id, body || {});
    return c.json({ success: true, employee });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حفظ جدول الموظف' }, 400);
  }
});

app.post('/api/attendance/admin/employees/:id/sync-erp', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'employee', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية مزامنة موظفي هذا الفرع' }, 403);
    }
    const result = await attendanceDb.syncEmployeeQrLogsToErp(id);
    return c.json(result);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر مزامنة حركات QR مع جدول الدوام' }, 500);
  }
});

app.get('/api/attendance/admin/employees/:id/early-requests', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'employee', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية عرض طلبات موظفي هذا الفرع' }, 403);
    }
    const requests = await attendanceDb.getEmployeePendingEarlyRequests(id);
    return c.json({ success: true, requests });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب طلبات الدخول المبكر' }, 500);
  }
});

app.post('/api/attendance/admin/early-requests/:id/decision', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'early_request', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية معالجة طلبات هذا الفرع' }, 403);
    }
    const body = await c.req.json();
    const decision = body?.decision === 'reject' ? 'reject' : 'approve';
    const res = await attendanceDb.decideEarlyCheckInRequest(id, decision);
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر معالجة طلب الدخول المبكر' }, 500);
  }
});

app.post('/api/attendance/admin/logs/:id/force-checkout', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    if (!(await ensureUserAllowedForEntityBranch(c, 'attendance_log', id))) {
      return c.json({ success: false, forbidden: true, error: '⛔ ليس لديك صلاحية إنهاء دوام موظفي هذا الفرع' }, 403);
    }
    const res = await attendanceDb.adminForceCheckoutLog(id);
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر إنهاء الشفت إدارياً' }, 500);
  }
});

registerPosRoutes(app);

app.all('/api/*', (c) => c.json({ error: 'نقطة الاتصال غير موجودة' }, 404));
