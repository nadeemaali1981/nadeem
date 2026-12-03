// @ts-nocheck
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import db from './db';
import { parseAttendanceWorkbook } from './attendanceParser';

export const app = new Hono();

app.use('/api/*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization']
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
app.post('/api/modules/employees/:id/attendance/import', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const body = await c.req.json();
    const fileName = String(body?.file_name || 'attendance.xlsx');
    const fileData = String(body?.file_data || '');
    const defaultYear = parseInt(body?.default_year, 10) || new Date().getFullYear();
    const employeeName = String(body?.employee_name || '');
    const employeeCode = String(body?.employee_code || '');

    if (!fileData) {
      return c.json({ error: 'لم يتم استلام بيانات الملف المرفق.' }, 400);
    }

    const base64Match = fileData.match(/^data:[^;]*;base64,(.+)$/);
    const base64Str = base64Match ? base64Match[1] : fileData;
    const buffer = Buffer.from(base64Str, 'base64');

    const parsed = parseAttendanceWorkbook(buffer, fileName, {
      employeeName,
      employeeCode,
      defaultYear
    });

    if (!parsed.rows || parsed.rows.length === 0) {
      const headersNote = parsed.previewHeaders && parsed.previewHeaders.length > 0
        ? ` (الأعمدة المقروءة: ${parsed.previewHeaders.join(' | ')})`
        : '';
      return c.json({
        error: `تعذر استخراج أيام دوام من الملف "${fileName}". تأكد من وجود عمود التاريخ وبيانات الدوام.${headersNote}`
      }, 400);
    }

    const { saved, skipped_after_termination } = await db.upsertEmployeeAttendanceBulk(id, parsed.rows);
    const allRows = await db.getEmployeeAttendance(id);
    const years = Array.from(new Set(saved.map((r: any) => String(r.work_date || '').slice(0, 4)).filter(Boolean))).sort();

    return c.json({
      success: true,
      imported_count: saved.length,
      skipped_after_termination,
      sheet_name: parsed.sheetName,
      detected_columns: parsed.detectedColumns,
      years,
      rows: allRows
    }, 201);
  } catch (err: any) {
    console.error('Attendance import error:', err);
    return c.json({ error: err?.message || 'حدث خطأ أثناء تحليل واستيراد ملف الجدول' }, 400);
  }
});
app.post('/api/modules/employees/:id/attendance/import-from-file/:fileId', async (c) => {
  try {
    const id = parseInt(c.req.param('id'), 10);
    const fileId = parseInt(c.req.param('fileId'), 10);
    const body = await c.req.json().catch(() => ({}));
    const defaultYear = parseInt(body?.default_year, 10) || new Date().getFullYear();
    const employeeName = String(body?.employee_name || '');
    const employeeCode = String(body?.employee_code || '');

    const file = await db.getEmployeeFileById(fileId);
    if (!file || !file.file_data) {
      return c.json({ error: 'الملف المرفق غير موجود.' }, 404);
    }
    const base64Match = String(file.file_data).match(/^data:[^;]*;base64,(.+)$/);
    const base64Str = base64Match ? base64Match[1] : String(file.file_data);
    const buffer = Buffer.from(base64Str, 'base64');

    const parsed = parseAttendanceWorkbook(buffer, file.file_name || 'attendance.xlsx', {
      employeeName,
      employeeCode,
      defaultYear
    });

    if (!parsed.rows || parsed.rows.length === 0) {
      const headersNote = parsed.previewHeaders && parsed.previewHeaders.length > 0
        ? ` (الأعمدة المقروءة: ${parsed.previewHeaders.join(' | ')})`
        : '';
      return c.json({
        error: `تعذر استخراج أيام دوام من الملف "${file.file_name}".${headersNote}`
      }, 400);
    }

    const { saved, skipped_after_termination } = await db.upsertEmployeeAttendanceBulk(id, parsed.rows);
    const allRows = await db.getEmployeeAttendance(id);
    const years = Array.from(new Set(saved.map((r: any) => String(r.work_date || '').slice(0, 4)).filter(Boolean))).sort();

    return c.json({
      success: true,
      imported_count: saved.length,
      skipped_after_termination,
      sheet_name: parsed.sheetName,
      detected_columns: parsed.detectedColumns,
      years,
      rows: allRows
    }, 201);
  } catch (err: any) {
    console.error('Attendance import-from-file error:', err);
    return c.json({ error: err?.message || 'حدث خطأ أثناء تحليل الملف المرفق' }, 400);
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

app.all('/api/*', (c) => c.json({ error: 'نقطة الاتصال غير موجودة' }, 404));
