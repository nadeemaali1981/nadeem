// @ts-nocheck
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import db from './db';
import * as attendanceDb from './attendanceDb';
import { generateEmployeeDeviceId, verifyEmployeeSessionToken } from './attendanceCrypto';

export const app = new Hono();

app.use('/api/*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'X-Device-Token', 'X-Employee-Token', 'X-Employee-Device-Id', 'X-Branch-Id']
}));

// Multi-Branch Request Context Middleware (reads X-Branch-Id header or ?branchId= and ?scope=all)
app.use('/api/*', async (c, next) => {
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

  await db.runWithBranchContext(branchId, scope, async () => {
    await next();
  });
});

app.onError((err, c) => {
  console.error('[Next.js Hono ERP API Error]:', err);
  return c.json({ error: err.message || 'حدث خطأ في الخادم' }, 500);
});

// 0.0 Branches Management (إدارة الفروع والتقارير المجمّعة)
app.get('/api/branches', async (c) => {
  try {
    const activeOnly = c.req.query('activeOnly') === '1' || c.req.query('activeOnly') === 'true';
    const branches = await db.getBranches(!activeOnly);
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

app.all('/api/seed-historical', async (c) => {
  if (typeof db.seedHistoricalSales === 'function') {
    return c.json(await db.seedHistoricalSales(true));
  }
  return c.json({ success: true, message: 'البيانات محملة' });
});

// Cash Opening Movements (رصيد وحركات الصندوق الافتتاحي)
app.get('/api/settings/cash-movements', async (c) => {
  const [movements, summary] = await Promise.all([
    db.getCashOpeningMovements(),
    db.getCashOpeningSummary()
  ]);
  return c.json({ success: true, movements, summary });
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
    const companySettings = await db.getCompanySettings();
    const branchesData = [];
    for (const br of branches) {
      const data = await db.runWithBranchContext(br.id, 'branch', async () => {
        const [sales, expenses, suppliers, employees, checks, banks, partners, investments, imports, accounts, soldItems, cashMovements, extraRevMovements, expenseDefinitions] = await Promise.all([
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
  const [companySettings, sales, expenses, suppliers, employees, checks, banks, partners, investments, imports, accounts, soldItems, cashMovements, extraRevMovements, expenseDefinitions] = await Promise.all([
    db.getCompanySettings(),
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
app.get('/api/modules/suppliers/:id/statement', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const name = c.req.query('name') || '';
  return c.json(await db.getSupplierStatement(id, name));
});
app.post('/api/modules/suppliers/invoices', async (c) => {
  try {
    return c.json(await db.createSupplierInvoice(await c.req.json()), 201);
  } catch (err) {
    return c.json({ error: err.message || 'تعذر حفظ الفاتورة' }, 400);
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
app.get('/api/modules/employees/next-number', async (c) => c.json({ next_employee_id: await db.getNextEmployeeNumber() }));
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
app.post('/api/modules/employees', async (c) => c.json(await db.createEmployee(await c.req.json()), 201));
app.put('/api/modules/employees/:id', async (c) => c.json(await db.updateEmployee(parseInt(c.req.param('id'), 10), await c.req.json())));
app.patch('/api/modules/employees/:id', async (c) => c.json(await db.updateEmployee(parseInt(c.req.param('id'), 10), await c.req.json())));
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

function appendEmployeeCookies(c: any, deviceId: string, token?: string) {
  const maxAge = 60 * 60 * 24 * 365;
  const proto = String(c.req.header('x-forwarded-proto') || '').toLowerCase();
  const isHttps = proto === 'https' || String(c.req.url || '').startsWith('https://');
  const secureFlag = isHttps ? '; Secure' : '';
  if (deviceId) {
    c.header(
      'Set-Cookie',
      `nadeem_emp_device_id=${encodeURIComponent(deviceId)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secureFlag}`,
      { append: true }
    );
  }
  if (token) {
    c.header(
      'Set-Cookie',
      `nadeem_emp_token=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secureFlag}`,
      { append: true }
    );
  }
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

function extractEmployeeDeviceId(c: any, bodyDeviceId?: any): string {
  const fromHeader = String(c.req.header('x-employee-device-id') || '').trim();
  if (fromHeader) return fromHeader;
  const fromBody = String(bodyDeviceId || '').trim();
  if (fromBody) return fromBody;
  const fromQuery = String(c.req.query('deviceId') || '').trim();
  if (fromQuery) return fromQuery;
  return extractCookieValue(c, 'nadeem_emp_device_id');
}

async function authenticateEmployeeRequest(c: any, body?: any) {
  const empToken = extractBearerToken(c, 'x-employee-token') || extractCookieValue(c, 'nadeem_emp_token');
  const requestDeviceId = extractEmployeeDeviceId(c, body?.deviceId);

  if (empToken) {
    const verified = verifyEmployeeSessionToken(empToken);
    if (!verified.valid || !verified.employeeId) {
      return {
        valid: false as const,
        status: 401,
        device_revoked: true,
        error: verified.error || 'جلسة الموظف غير صالحة — يرجى إعادة فتح رابط التفعيل من الإدارة'
      };
    }
    const access = await attendanceDb.verifyEmployeeDeviceAccess({
      employeeId: verified.employeeId,
      tokenVersion: verified.version,
      tokenDeviceId: verified.deviceId,
      requestDeviceId
    });
    if (!access.valid) return access;
    return { valid: true as const, employeeId: verified.employeeId, deviceId: access.boundDeviceId };
  }

  // Fallback: resolve strictly by bound deviceId in DB (never trust raw employeeId without device proof)
  if (requestDeviceId) {
    const resolved = await attendanceDb.resolveEmployeeByBoundDevice(requestDeviceId);
    if (resolved.success && resolved.bound && resolved.employee?.id) {
      return { valid: true as const, employeeId: resolved.employee.id, deviceId: requestDeviceId };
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
    const deviceId = extractEmployeeDeviceId(c);
    if (!deviceId) {
      c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
      return c.json({ success: true, bound: false });
    }
    const res = await attendanceDb.resolveEmployeeByBoundDevice(deviceId);
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!res.success || !res.bound) {
      return c.json({ success: true, bound: false });
    }
    appendEmployeeCookies(c, deviceId, res.token || undefined);
    return c.json(res);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر التحقق من هوية الجهاز' }, 500);
  }
});

app.post('/api/attendance/employee-login', async (c) => {
  try {
    const body = await c.req.json();
    const deviceId = extractEmployeeDeviceId(c, body?.deviceId);
    const employeeId = Number(body?.employeeId || 0);
    if (!employeeId) return c.json({ success: false, error: 'تعذر تحديد هوية الموظف المرتبط بالجهاز' }, 400);
    const res = await attendanceDb.loginAttendanceEmployee(employeeId, body?.pin, deviceId);
    if (res.success && res.token && deviceId) {
      appendEmployeeCookies(c, deviceId, res.token);
    }
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تسجيل دخول الموظف' }, 500);
  }
});

async function handlePersonalLinkActivation(c: any, linkToken: string, bodyDeviceId?: string) {
  if (!linkToken) return c.json({ success: false, error: 'رابط الموظف غير صالح' }, 400);
  const verified = verifyEmployeeSessionToken(linkToken);
  if (!verified.valid || !verified.employeeId) {
    return c.json({ success: false, error: 'رابط الموظف غير صالح أو منتهي' }, 401);
  }

  const deviceId = extractEmployeeDeviceId(c, bodyDeviceId) || generateEmployeeDeviceId();
  const res = await attendanceDb.activateEmployeePersonalLink({
    employeeId: verified.employeeId,
    tokenVersion: verified.version || 1,
    deviceId,
    userAgent: c.req.header('user-agent') || '',
    ipAddress: extractClientIp(c)
  });
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (res.success && res.token) {
    appendEmployeeCookies(c, res.device_id || deviceId, res.token);
  }
  return c.json(res, res.status as any);
}

app.get('/api/attendance/me-from-link', async (c) => {
  try {
    const linkToken = String(c.req.query('link') || '').trim();
    return await handlePersonalLinkActivation(c, linkToken);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تفعيل رابط الموظف' }, 500);
  }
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
    const body = await c.req.json();
    const employee = await attendanceDb.updateEmployeeAttendanceSchedule(id, body || {});
    return c.json({ success: true, employee });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر حفظ جدول الموظف' }, 400);
  }
});

app.get('/api/attendance/admin/employees/:id/early-requests', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const requests = await attendanceDb.getEmployeePendingEarlyRequests(id);
    return c.json({ success: true, requests });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب طلبات الدخول المبكر' }, 500);
  }
});

app.post('/api/attendance/admin/early-requests/:id/decision', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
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
    const res = await attendanceDb.adminForceCheckoutLog(id);
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر إنهاء الشفت إدارياً' }, 500);
  }
});

app.all('/api/*', (c) => c.json({ error: 'نقطة الاتصال غير موجودة' }, 404));
