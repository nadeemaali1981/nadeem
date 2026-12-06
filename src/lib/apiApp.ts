// @ts-nocheck
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import db from './db';
import * as attendanceDb from './attendanceDb';
import { verifyEmployeeSessionToken } from './attendanceCrypto';

export const app = new Hono();

app.use('/api/*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'X-Device-Token', 'X-Employee-Token']
}));

app.onError((err, c) => {
  console.error('[Next.js Hono ERP API Error]:', err);
  return c.json({ error: err.message || 'حدث خطأ في الخادم' }, 500);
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

// Perfume Opening Movements (رصيد وحركات العطور)
app.get('/api/settings/perfume-movements', async (c) => {
  const [movements, summary] = await Promise.all([
    db.getPerfumeOpeningMovements(true),
    db.getPerfumeOpeningSummary()
  ]);
  return c.json({ success: true, movements, summary });
});

app.post('/api/settings/perfume-movements', async (c) => {
  try {
    const body = await c.req.json();
    const res = await db.addPerfumeOpeningMovement(body);
    return c.json(res);
  } catch (err) {
    return c.json({ success: false, error: err.message }, 400);
  }
});

app.delete('/api/settings/perfume-movements/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const res = await db.deletePerfumeOpeningMovement(id);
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
  const [sales, expenses, suppliers, employees, checks, partners, investments, imports, accounts] = await Promise.all([
    db.getSalesSummary(),
    db.getExpensesSummary(),
    db.getSuppliersList(),
    db.getEmployeesList(),
    db.getChecksList(),
    db.getPartnersList(),
    db.getInvestmentsList(),
    db.getImportsList(),
    db.getAccounts()
  ]);
  const payload = JSON.stringify({
    exported_at: new Date().toISOString(),
    system: 'Nadeem Clothes Store ERP (Next.js + Supabase PostgreSQL)',
    sales, expenses, suppliers, employees, checks, partners, investments, imports, accounts
  }, null, 2);

  const fileName = `nadeem-erp-backup-${new Date().toISOString().split('T')[0]}.json`;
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
app.delete('/api/modules/banks/transactions/:txId', async (c) => c.json(await db.deleteBankTransaction(parseInt(c.req.param('txId'), 10))));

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

// 4. App Settings (إعدادات المصاريف التشغيلية والثابتة)
app.get('/api/settings/expense-definitions', async (c) => c.json(await db.getExpenseDefinitions()));
app.post('/api/settings/expense-definitions', async (c) => c.json(await db.saveExpenseDefinitions(await c.req.json())));

// 5. Dynamic QR Terminal & Attendance System (نظام الحضور والانصراف عبر QR)
function extractClientIp(c: any): string {
  const fwd = c.req.header('x-forwarded-for') || c.req.header('cf-connecting-ip') || c.req.header('x-real-ip') || '';
  return String(fwd).split(',')[0].trim() || '127.0.0.1';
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

function resolveEmployeeIdFromRequest(c: any, bodyEmployeeId?: any): number {
  const empToken = extractBearerToken(c, 'x-employee-token');
  if (empToken) {
    const verified = verifyEmployeeSessionToken(empToken);
    if (verified.valid && verified.employeeId) return verified.employeeId;
  }
  const fromBody = Number(bodyEmployeeId || 0);
  if (fromBody > 0) return fromBody;
  const fromQuery = Number(c.req.query('employeeId') || 0);
  return fromQuery > 0 ? fromQuery : 0;
}

// 5.1 Terminal Authorization & Dynamic QR Token
app.post('/api/terminal/authorize', async (c) => {
  try {
    const body = await c.req.json();
    const res = await attendanceDb.authorizeTerminalDevice({
      pin: String(body?.pin || ''),
      deviceId: body?.deviceId ? String(body.deviceId) : undefined,
      deviceName: body?.deviceName ? String(body.deviceName) : undefined,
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

// 5.2 Employee Attendance Endpoints
app.get('/api/attendance/employees', async (c) => {
  try {
    const employees = await attendanceDb.getAttendanceEmployeesPublic();
    return c.json({ success: true, employees });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب قائمة الموظفين' }, 500);
  }
});

app.post('/api/attendance/employee-login', async (c) => {
  try {
    const body = await c.req.json();
    const employeeId = Number(body?.employeeId || 0);
    if (!employeeId) return c.json({ success: false, error: 'يرجى اختيار الموظف' }, 400);
    const res = await attendanceDb.loginAttendanceEmployee(employeeId, body?.pin);
    return c.json(res, res.status as any);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر تسجيل دخول الموظف' }, 500);
  }
});

app.get('/api/attendance/me-from-link', async (c) => {
  try {
    const linkToken = String(c.req.query('link') || '').trim();
    if (!linkToken) return c.json({ success: false, error: 'رابط الموظف غير صالح' }, 400);
    const verified = verifyEmployeeSessionToken(linkToken);
    if (!verified.valid || !verified.employeeId) {
      return c.json({ success: false, error: 'رابط الموظف غير صالح أو منتهي' }, 401);
    }
    const employee = await attendanceDb.resolveEmployeeFromPersonalLink(verified.employeeId);
    if (!employee) return c.json({ success: false, error: 'الموظف غير موجود' }, 404);
    return c.json({ success: true, token: linkToken, employee });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر فتح رابط الموظف' }, 500);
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

app.get('/api/attendance/status', async (c) => {
  try {
    const employeeId = resolveEmployeeIdFromRequest(c);
    if (!employeeId) return c.json({ success: false, error: 'يرجى تحديد الموظف أولاً' }, 400);
    const month = c.req.query('month') || undefined;
    const status = await attendanceDb.getEmployeeAttendanceStatus(employeeId, month);
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    return c.json(status);
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || 'تعذر جلب حالة الدوام' }, 400);
  }
});

app.post('/api/attendance/check-in', async (c) => {
  try {
    const body = await c.req.json();
    const employeeId = resolveEmployeeIdFromRequest(c, body?.employeeId);
    if (!employeeId) return c.json({ success: false, error: 'هوية الموظف مطلوبة' }, 400);
    const res = await attendanceDb.performAttendanceCheckIn({
      employeeId,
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
    const employeeId = resolveEmployeeIdFromRequest(c, body?.employeeId);
    if (!employeeId) return c.json({ success: false, error: 'هوية الموظف مطلوبة' }, 400);
    const res = await attendanceDb.performAttendanceAction({
      employeeId,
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
