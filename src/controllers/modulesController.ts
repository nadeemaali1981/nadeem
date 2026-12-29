// @ts-nocheck
import { calculateMonthlyPayroll, calculatePayrollRates, computeNextEmployeeNumber, computeNextEmployeeNumberDetails } from '../lib/payroll';
import { COMPANY_SETTINGS_LOCAL_KEY, normalizeCompanySettings } from '../lib/companySettings';
import {
  broadcastCompanySettingsUpdated,
  COMPANY_SETTINGS_BROADCAST_CHANNEL,
  COMPANY_SETTINGS_STORAGE_EVENT_KEY
} from '../lib/terminalSync';
import {
  getAmmanYearNumber,
  normalizeArrivalHHMM,
  resolveClosestScheduledArrival,
  isSuggestedOrDefaultArrival
} from '../lib/ammanTime';
import {
  applyActiveBranchBranding,
  branchStorageKey,
  getActiveBranch
} from '../lib/branchClient';

export function mountModulesController() {
  if (typeof window === 'undefined') return;
  if ((window as any).__mountModulesController_loaded) return;
  (window as any).__mountModulesController_loaded = true;
  (window as any).calculateMonthlyPayroll = calculateMonthlyPayroll;
  (window as any).calculatePayrollRates = calculatePayrollRates;
  (window as any).computeNextEmployeeNumber = computeNextEmployeeNumber;

// modules.js - Logic for ERP modules: Sales, Expenses, Suppliers, Employees, Checks, Partners, Investments, Imports, Receivables, Profit & Loss

// Global state for modules
const modulesState = {
  activeTab: 'daily'
};

// Cache for Sales Data & Multi-Branch Report Scopes
let salesDataCache = [];
let salesReportScope: 'branch' | 'all' = 'branch';
let expensesReportScope: 'branch' | 'all' = 'branch';
let profitLossReportScope: 'branch' | 'all' = 'branch';

function updateScopeToggleButtons(branchBtnId: string, allBtnId: string, scope: 'branch' | 'all') {
  const bBtn = document.getElementById(branchBtnId);
  const aBtn = document.getElementById(allBtnId);
  if (bBtn) {
    bBtn.className = scope === 'branch' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
  }
  if (aBtn) {
    aBtn.className = scope === 'all' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
  }
}

function formatCurrency(val) {
  const num = parseFloat(val) || 0;
  return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Company & System Global Settings State (بيانات المنشأة والنظام + العام التلقائي)
let currentCompanySettings = (() => {
  try {
    const raw = localStorage.getItem(COMPANY_SETTINGS_LOCAL_KEY);
    return normalizeCompanySettings(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeCompanySettings(null);
  }
})();

function getCompanyCurrencySymbol() {
  return currentCompanySettings?.currency_symbol || 'د.أ';
}

function getCompanyCurrencyName() {
  return currentCompanySettings?.currency_name_ar || 'دينار أردني';
}

function getCompanyDisplayName() {
  return currentCompanySettings?.company_name || 'نديم للحسابات';
}

function syncYearSelectOptions(selectId: string, currentYear: number, forceSelectCurrent = false) {
  const sel = document.getElementById(selectId) as HTMLSelectElement | null;
  if (!sel) return;
  const currentYearStr = String(currentYear);
  const existingVals = new Set(Array.from(sel.options).map((o) => String(o.value)));
  const yearsToEnsure = [currentYear - 1, currentYear, currentYear + 1, currentYear + 2];
  let changed = false;
  for (const y of yearsToEnsure) {
    const yStr = String(y);
    if (!existingVals.has(yStr)) {
      const opt = document.createElement('option');
      opt.value = yStr;
      opt.textContent = yStr;
      sel.appendChild(opt);
      existingVals.add(yStr);
      changed = true;
    }
  }
  if (changed) {
    const sorted = Array.from(sel.options).sort((a, b) => Number(a.value) - Number(b.value));
    const prevVal = sel.value;
    sel.innerHTML = '';
    sorted.forEach((o) => sel.appendChild(o));
    sel.value = prevVal;
  }
  if (forceSelectCurrent || !sel.dataset.userSelectedYear) {
    sel.value = currentYearStr;
  }
  if (!sel.dataset.yearBound) {
    sel.dataset.yearBound = '1';
    sel.addEventListener('change', () => {
      sel.dataset.userSelectedYear = '1';
    });
  }
}

function applyCompanySystemSettings(input?: any, forceOverwriteInputs = false) {
  currentCompanySettings = normalizeCompanySettings(input || currentCompanySettings);
  const s = currentCompanySettings;
  const currentYear = getAmmanYearNumber();
  s.financial_year = currentYear;

  try {
    localStorage.setItem(COMPANY_SETTINGS_LOCAL_KEY, JSON.stringify(s));
  } catch {}

  // 1. Document title & Active Branch Branding (active branch name takes precedence in header/print)
  const activeBranch = getActiveBranch();
  const displayTitle = activeBranch?.name ? activeBranch.name : s.company_name;
  try {
    document.title = `${displayTitle} - نظام ERP لإدارة الحسابات ودفتر اليومية`;
  } catch {}

  // 2. Main Header, Print Header & Any Linked Company Name Elements
  const headerNameEl = document.getElementById('headerCompanyName');
  if (headerNameEl) headerNameEl.textContent = displayTitle;

  const printTitleEl = document.getElementById('printCompanyTitle');
  if (printTitleEl) printTitleEl.textContent = displayTitle;

  if (activeBranch) {
    applyActiveBranchBranding(activeBranch);
  }

  document.querySelectorAll('.erp-company-name').forEach((el) => {
    el.textContent = displayTitle;
  });

  // 3. Settings Form Inputs
  const compInput = document.getElementById('settingCompanyName') as HTMLInputElement | null;
  if (compInput && (forceOverwriteInputs || document.activeElement !== compInput)) {
    compInput.value = s.company_name;
  }

  const curSelect = document.getElementById('settingCurrency') as HTMLSelectElement | HTMLInputElement | null;
  if (curSelect && (forceOverwriteInputs || document.activeElement !== curSelect)) {
    if (curSelect.tagName === 'SELECT') {
      const sel = curSelect as HTMLSelectElement;
      const hasOpt = Array.from(sel.options).some((o) => o.value === s.currency);
      if (!hasOpt) {
        const opt = document.createElement('option');
        opt.value = s.currency;
        opt.textContent = s.currency;
        sel.appendChild(opt);
      }
      sel.value = s.currency;
    } else {
      curSelect.value = s.currency;
    }
  }

  const yearInput = document.getElementById('settingFinancialYear') as HTMLInputElement | null;
  if (yearInput) {
    yearInput.value = String(currentYear);
  }

  // 4. Currency symbols & headers across all pages
  document.querySelectorAll('.erp-currency-symbol').forEach((el) => {
    el.textContent = s.currency_symbol;
  });
  document.querySelectorAll('.erp-currency-name').forEach((el) => {
    el.textContent = s.currency_name_ar;
  });
  document.querySelectorAll('.erp-currency-with-bi').forEach((el) => {
    el.textContent = s.currency_with_bi_ar;
  });

  // 5. Auto-sync current year across year dropdowns & search placeholders
  syncYearSelectOptions('empMonthlyEntYearFilter', currentYear, false);
  syncYearSelectOptions('empAttendanceYearFilter', currentYear, false);

  const histSearch = document.getElementById('historySearchInput') as HTMLInputElement | null;
  if (histSearch && histSearch.placeholder.includes('202')) {
    histSearch.placeholder = `🔍 بحث في السجل (اكتب التاريخ مثل ${currentYear}-11 أو اسم اليوم مثل الأحد)...`;
  }
}

async function loadCompanySystemSettings(forceOverwriteInputs = false) {
  applyCompanySystemSettings(currentCompanySettings, forceOverwriteInputs);
  try {
    const res = await fetch('/api/settings/company', { cache: 'no-store' });
    const data = await res.json();
    if (res.ok && data?.success && data?.settings) {
      applyCompanySystemSettings(data.settings, forceOverwriteInputs);
    }
  } catch {}
}

async function saveCompanySystemSettings() {
  const compInput = document.getElementById('settingCompanyName') as HTMLInputElement | null;
  const curInput = document.getElementById('settingCurrency') as HTMLSelectElement | HTMLInputElement | null;
  const saveBtn = document.getElementById('btnSaveCompanySettings') as HTMLButtonElement | null;
  const statusEl = document.getElementById('companySettingsStatusMsg') as HTMLElement | null;

  const showStatus = (ok: boolean, msg: string) => {
    if (!statusEl) return;
    statusEl.style.display = 'block';
    statusEl.style.background = ok ? '#ecfdf5' : '#fef2f2';
    statusEl.style.border = ok ? '1px solid #6ee7b7' : '1px solid #fca5a5';
    statusEl.style.color = ok ? '#065f46' : '#991b1b';
    statusEl.textContent = (ok ? '✅ ' : '❌ ') + msg;
  };

  const companyName = String(compInput?.value || '').trim();
  const currency = String(curInput?.value || 'دينار أردني (JOD)').trim();

  if (!companyName) {
    showStatus(false, 'يرجى إدخال اسم المنشأة / المحل');
    notifyToastSafe('يرجى إدخال اسم المنشأة / المحل');
    compInput?.focus();
    return;
  }

  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'جاري الحفظ والتطبيق...';
  }
  if (statusEl) statusEl.style.display = 'none';

  try {
    const res = await fetch('/api/settings/company', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ company_name: companyName, currency })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success || !data?.settings) {
      throw new Error(data?.error || 'تعذر حفظ بيانات المنشأة والنظام');
    }

    applyCompanySystemSettings(data.settings, true);
    broadcastCompanySettingsUpdated(data.settings);

    // Refresh any cached tables that embed currency symbol dynamically
    if (typeof (window as any).loadCashMovements === 'function' && cashMovementsCache.length > 0) {
      (window as any).loadCashMovements();
    }
    if (typeof (window as any).loadExtraRevMovements === 'function' && extraRevMovementsCache.length > 0) {
      (window as any).loadExtraRevMovements();
    }

    const successMsg = `تم حفظ "${data.settings.company_name}" وتطبيقه على جميع الصفحات والخانات المرتبطة به بنجاح`;
    showStatus(true, successMsg);
    notifyToastSafe(successMsg);
  } catch (err: any) {
    const errMsg = err?.message || 'حدث خطأ أثناء حفظ بيانات المنشأة';
    showStatus(false, errMsg);
    notifyToastSafe(errMsg);
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = '💾 حفظ وتطبيق التغييرات على جميع الصفحات';
    }
  }
}

(window as any).getCompanySettings = () => ({ ...currentCompanySettings, financial_year: getAmmanYearNumber() });
(window as any).getCompanyCurrencySymbol = getCompanyCurrencySymbol;
(window as any).getCompanyCurrencyName = getCompanyCurrencyName;
(window as any).getCompanyDisplayName = getCompanyDisplayName;
(window as any).applyCompanySystemSettings = applyCompanySystemSettings;
(window as any).loadCompanySystemSettings = loadCompanySystemSettings;
(window as any).saveCompanySystemSettings = saveCompanySystemSettings;

// Keep financial year auto-updated & listen for cross-tab company settings updates
try {
  window.setInterval(() => {
    const yNow = getAmmanYearNumber();
    if (currentCompanySettings.financial_year !== yNow) {
      applyCompanySystemSettings({ ...currentCompanySettings, financial_year: yNow }, false);
    }
  }, 60 * 1000);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const yNow = getAmmanYearNumber();
      if (currentCompanySettings.financial_year !== yNow) {
        applyCompanySystemSettings({ ...currentCompanySettings, financial_year: yNow }, false);
      }
    }
  });

  if ('BroadcastChannel' in window) {
    const compChannel = new BroadcastChannel(COMPANY_SETTINGS_BROADCAST_CHANNEL);
    compChannel.onmessage = (ev) => {
      if (ev?.data?.settings) {
        applyCompanySystemSettings(ev.data.settings, false);
      }
    };
  }
  window.addEventListener('storage', (ev) => {
    if (ev.key === COMPANY_SETTINGS_STORAGE_EVENT_KEY && ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue);
        if (parsed?.settings) applyCompanySystemSettings(parsed.settings, false);
      } catch {}
    }
  });
} catch {}

// 1. Sales Module (جدول وفلاتر وتحليلات المبيعات + ملخص مجمّع لكل الفروع)
(window as any).setSalesReportScope = function(scope: 'branch' | 'all') {
  salesReportScope = scope === 'all' ? 'all' : 'branch';
  updateScopeToggleButtons('btnSalesScopeBranch', 'btnSalesScopeAll', salesReportScope);
  loadSalesTab();
};

function renderSalesBranchesComparison(rows: any[]) {
  const card = document.getElementById('salesBranchesComparisonCard');
  const tbody = document.getElementById('salesBranchesComparisonBody');
  const tfoot = document.getElementById('salesBranchesComparisonFoot');
  const pill = document.getElementById('salesBranchesComparisonPill');
  if (!card || !tbody || !tfoot) return;

  if (salesReportScope !== 'all' || !Array.isArray(rows) || rows.length === 0) {
    card.style.display = 'none';
    return;
  }

  card.style.display = 'block';
  if (pill) pill.textContent = `${rows.length} فروع`;

  let totDays = 0, totCash = 0, totDel = 0, totVisa = 0, totItt = 0, totQr = 0, totCliq = 0, totItems = 0, totGrand = 0;

  tbody.innerHTML = rows.map((b: any) => {
    const delCombined = Math.round(((Number(b.delivery) || 0) + (Number(b.other) || 0)) * 100) / 100;
    totDays += Number(b.days_count || 0);
    totCash += Number(b.cash || 0);
    totDel += delCombined;
    totVisa += Number(b.visa || 0);
    totItt += Number(b.ittihad || 0);
    totQr += Number(b.ittihad_qr || 0);
    totCliq += Number(b.cliq || 0);
    totItems += Number(b.items_count || 0);
    totGrand += Number(b.grand_total || 0);
    const statusBadge = b.is_active === false ? ' <span style="font-size:0.7rem;color:#991b1b;">(معطّل)</span>' : '';
    return `
      <tr>
        <td style="text-align:right; font-weight:800; color:#1e3a8a;">${escapeHtml(b.branch_name)} <span style="font-size:0.74rem; color:#64748b;">(${escapeHtml(b.branch_code)})</span>${statusBadge}</td>
        <td style="text-align:center; font-weight:700;">${Number(b.days_count || 0)}</td>
        <td style="text-align:center;">${formatCurrency(b.cash)}</td>
        <td style="text-align:center;">${formatCurrency(delCombined)}</td>
        <td style="text-align:center;">${formatCurrency(b.visa)}</td>
        <td style="text-align:center;">${formatCurrency(b.ittihad)}</td>
        <td style="text-align:center;">${formatCurrency(b.ittihad_qr)}</td>
        <td style="text-align:center;">${formatCurrency(b.cliq)}</td>
        <td style="text-align:center; font-weight:700; color:#b45309;">${Number(b.items_count || 0).toLocaleString()}</td>
        <td style="text-align:center; font-weight:900; color:#1e3a5f; background:#eef3f9;">${formatCurrency(b.grand_total)}</td>
      </tr>
    `;
  }).join('');

  tfoot.innerHTML = `
    <tr>
      <td style="text-align:right;">الإجمالي العام لكل الفروع</td>
      <td style="text-align:center;">${totDays}</td>
      <td style="text-align:center;">${formatCurrency(totCash)}</td>
      <td style="text-align:center;">${formatCurrency(totDel)}</td>
      <td style="text-align:center;">${formatCurrency(totVisa)}</td>
      <td style="text-align:center;">${formatCurrency(totItt)}</td>
      <td style="text-align:center;">${formatCurrency(totQr)}</td>
      <td style="text-align:center;">${formatCurrency(totCliq)}</td>
      <td style="text-align:center; color:#b45309;">${totItems.toLocaleString()}</td>
      <td style="text-align:center; color:#047857; font-size:0.92rem;">${formatCurrency(totGrand)}</td>
    </tr>
  `;
}

async function loadSalesTab() {
  updateScopeToggleButtons('btnSalesScopeBranch', 'btnSalesScopeAll', salesReportScope);
  const tbody = document.getElementById('salesHistoryBody');
  if (tbody && salesDataCache.length === 0) {
    tbody.innerHTML = '<tr><td colspan="11" style="text-align:center; padding:1.5rem; color:#64748b;">جاري تحميل سجل المبيعات...</td></tr>';
  }
  try {
    const url = salesReportScope === 'all' ? '/api/modules/sales-summary?scope=all' : '/api/modules/sales-summary';
    const res = await fetch(url);
    const data = await res.json();
    salesDataCache = Array.isArray(data.history) ? data.history : [];
    renderSalesBranchesComparison(data.branches_comparison || []);
    window.applyCustomFieldNames();
    applySalesFilters();
  } catch (err) {
    console.error('Error loading sales:', err);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="11" style="text-align:center; padding:1.5rem; color:#dc2626;">تعذر تحميل بيانات المبيعات، يرجى المحاولة مجدداً.</td></tr>';
    }
  }
}

// فلترة بيانات المبيعات وتحديث الجدول والـ KPIs
window.applySalesFilters = function() {
  if (!salesDataCache) return;

  const fromDate = document.getElementById('salesFilterFrom')?.value || '';
  const toDate = document.getElementById('salesFilterTo')?.value || '';
  const dayFilter = document.getElementById('salesFilterDay')?.value || 'all';
  const channelFilter = document.getElementById('salesFilterChannel')?.value || 'all';
  const notesQuery = (document.getElementById('salesFilterNotes')?.value || '').trim().toLowerCase();

  const filtered = salesDataCache.filter(r => {
    // إظهار الأيام التي حدثت عليها عمليات بيع فقط
    const hasSalesOps =
      (parseFloat(r.sales_cash) || 0) > 0 ||
      (parseFloat(r.sales_delivery) || 0) > 0 ||
      (parseFloat(r.sales_visa) || 0) > 0 ||
      (parseFloat(r.sales_ittihad) || 0) > 0 ||
      (parseFloat(r.sales_ittihad_qr) || 0) > 0 ||
      (parseFloat(r.sales_cliq) || 0) > 0 ||
      (parseFloat(r.sales_other) || 0) > 0 ||
      (parseFloat(r.day_total) || 0) > 0 ||
      (parseInt(r.sales_items_count, 10) || 0) > 0;
    if (!hasSalesOps) return false;

    const rDate = r.sheet_date || '';
    if (fromDate && rDate < fromDate) return false;
    if (toDate && rDate > toDate) return false;

    if (dayFilter !== 'all') {
      const rowDay = (r.day_name || '').trim();
      if (rowDay !== dayFilter) return false;
    }

    if (notesQuery) {
      const noteText = ((r.notes || '') + ' ' + (r.day_name || '') + ' ' + (r.sheet_date || '')).toLowerCase();
      if (!noteText.includes(notesQuery)) return false;
    }

    if (channelFilter !== 'all') {
      if (channelFilter === 'delivery') {
        const combinedDel = (parseFloat(r.sales_delivery) || 0) + (parseFloat(r.sales_other) || 0);
        if (!(combinedDel > 0)) return false;
      } else {
        const fieldMap = {
          cash: 'sales_cash',
          visa: 'sales_visa',
          ittihad: 'sales_ittihad',
          ittihad_qr: 'sales_ittihad_qr',
          cliq: 'sales_cliq',
          other: 'sales_other'
        };
        const field = fieldMap[channelFilter];
        if (field && !(parseFloat(r[field]) > 0)) return false;
      }
    }

    return true;
  });

  // حساب المجاميع
  let sumCash = 0;
  let sumDelivery = 0;
  let sumVisa = 0;
  let sumIttihad = 0;
  let sumIttihadQr = 0;
  let sumCliq = 0;
  let sumOther = 0;
  let sumGrandTotal = 0;
  let sumItemsCount = 0;
  let salesDaysCount = 0;

  // ترتيب التواريخ من الأقدم إلى الأحدث (من بداية السنة أو أقدم يومية إلى أحدثها)
  filtered.sort((a, b) => (a.sheet_date || '').localeCompare(b.sheet_date || ''));

  filtered.forEach(r => {
    const cCash = parseFloat(r.sales_cash) || 0;
    const cDelivery = parseFloat(r.sales_delivery) || 0;
    const cVisa = parseFloat(r.sales_visa) || 0;
    const cIttihad = parseFloat(r.sales_ittihad) || 0;
    const cIttihadQr = parseFloat(r.sales_ittihad_qr) || 0;
    const cCliq = parseFloat(r.sales_cliq) || 0;
    const cOther = parseFloat(r.sales_other) || 0;
    const cItems = parseInt(r.sales_items_count, 10) || 0;
    const cTotal = parseFloat(r.day_total) || (cCash + cDelivery + cVisa + cIttihad + cIttihadQr + cCliq + cOther);

    sumCash += cCash;
    sumDelivery += cDelivery;
    sumVisa += cVisa;
    sumIttihad += cIttihad;
    sumIttihadQr += cIttihadQr;
    sumCliq += cCliq;
    sumOther += cOther;
    sumItemsCount += cItems;
    sumGrandTotal += cTotal;

    // احتساب أيام البيع (التي فيها مبيعات أكبر من 0)
    if (cTotal > 0) {
      salesDaysCount++;
    }
  });

  // دمج مجموع (توصيل + توصيل محوّل كليك) في عمود التوصيل
  const sumDeliveryCombined = Math.round((sumDelivery + sumOther) * 100) / 100;

  // حساب متوسط البيع اليومي = إجمالي المبيعات ÷ عدد أيام البيع
  const avgDailySales = salesDaysCount > 0 ? sumGrandTotal / salesDaysCount : 0;

  // تحديث كروت الـ KPI بناءً على الفلتر
  const setKpi = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setKpi('salesKpiGrandTotal', formatCurrency(sumGrandTotal));
  setKpi('salesKpiItemsCount', sumItemsCount.toLocaleString());
  setKpi('salesKpiAverage', formatCurrency(avgDailySales));
  setKpi('salesKpiDaysCount', salesDaysCount);
  setKpi('salesKpiCash', formatCurrency(sumCash));
  setKpi('salesKpiDelivery', formatCurrency(sumDeliveryCombined));
  setKpi(
    'salesKpiDeliverySub',
    sumOther > 0
      ? `توصيل: ${formatCurrency(sumDelivery)} | محوّل كليك: ${formatCurrency(sumOther)}`
      : ''
  );
  setKpi('salesKpiVisa', formatCurrency(sumVisa));
  setKpi('salesKpiIttihad', formatCurrency(sumIttihad));
  setKpi('salesKpiIttihadQr', formatCurrency(sumIttihadQr));
  setKpi('salesKpiCliq', formatCurrency(sumCliq));

  // رسم جدول المبيعات مع دمج (توصيل + توصيل محوّل كليك) لكل يوم تحت عمود توصيل:
  // اليوم | التاريخ | صندوق | توصيل | فيزا / NETWORK | فيزا / الاتحاد | الاتحاد / QR | كليك | الإجمالي | عدد القطع | ملاحظات
  const tbody = document.getElementById('salesHistoryBody');
  const tfoot = document.getElementById('salesHistoryFoot');
  if (!tbody) return;

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="11" style="text-align: center; padding: 2rem; color: #64748b;">
          لا توجد سجلات مبيعات تطابق الفلاتر المحددة
        </td>
      </tr>
    `;
    if (tfoot) tfoot.innerHTML = '';
    return;
  }

  let rowsHtml = '';
  filtered.forEach(r => {
    const cCash = parseFloat(r.sales_cash) || 0;
    const cDelivery = parseFloat(r.sales_delivery) || 0;
    const cVisa = parseFloat(r.sales_visa) || 0;
    const cIttihad = parseFloat(r.sales_ittihad) || 0;
    const cIttihadQr = parseFloat(r.sales_ittihad_qr) || 0;
    const cCliq = parseFloat(r.sales_cliq) || 0;
    const cOther = parseFloat(r.sales_other) || 0;
    const cDeliveryCombined = Math.round((cDelivery + cOther) * 100) / 100;
    const cItems = parseInt(r.sales_items_count, 10) || 0;
    const cTotal = parseFloat(r.day_total) || (cCash + cDeliveryCombined + cVisa + cIttihad + cIttihadQr + cCliq);
    const deliveryTitle = cOther > 0
      ? `title="توصيل: ${formatCurrency(cDelivery)} + توصيل محوّل كليك: ${formatCurrency(cOther)}"`
      : '';

    const branchPillHtml = salesReportScope === 'all' && r.branch_name
      ? `<div style="font-size:0.7rem; color:#1d4ed8; font-weight:800; margin-top:2px;">🏢 ${escapeHtml(r.branch_name)}</div>`
      : '';
    rowsHtml += `
      <tr>
        <td style="font-weight: 700; color: #1e293b;">${r.day_name || '-'}${branchPillHtml}</td>
        <td style="white-space: nowrap;">
          ${salesReportScope === 'all'
            ? `<span style="color:#1e3a8a; font-weight:700;">${r.sheet_date}</span>`
            : `<a href="javascript:void(0)" onclick="selectHistoryDay('${r.sheet_date}'); switchTab('daily');" style="color: #2563eb; text-decoration: none; font-weight: 700;" title="فتح دفتر اليومية لهذا اليوم">${r.sheet_date}</a>`
          }
        </td>
        <td style="text-align: center; ${cCash > 0 ? 'font-weight:600;' : 'color:#94a3b8;'}">${formatCurrency(cCash)}</td>
        <td style="text-align: center; ${cDeliveryCombined > 0 ? 'font-weight:600;' : 'color:#94a3b8;'}" ${deliveryTitle}>${formatCurrency(cDeliveryCombined)}</td>
        <td style="text-align: center; ${cVisa > 0 ? 'font-weight:600;' : 'color:#94a3b8;'}">${formatCurrency(cVisa)}</td>
        <td style="text-align: center; ${cIttihad > 0 ? 'font-weight:600;' : 'color:#94a3b8;'}">${formatCurrency(cIttihad)}</td>
        <td style="text-align: center; ${cIttihadQr > 0 ? 'font-weight:600;' : 'color:#94a3b8;'}">${formatCurrency(cIttihadQr)}</td>
        <td style="text-align: center; ${cCliq > 0 ? 'font-weight:600;' : 'color:#94a3b8;'}">${formatCurrency(cCliq)}</td>
        <td style="text-align: center; font-weight: 700; color: #1e3a5f; background: #eef3f9;">${formatCurrency(cTotal)}</td>
        <td style="text-align: center; font-weight: 700; color: #b45309;">${cItems.toLocaleString()}</td>
        <td style="text-align: center; color: #475569; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${r.notes || ''}">
          ${r.notes || '-'}
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = rowsHtml;

  // سطر الإجمالي بالأسفل
  if (tfoot) {
    const footDeliveryTitle = sumOther > 0
      ? `title="توصيل: ${formatCurrency(sumDelivery)} + توصيل محوّل كليك: ${formatCurrency(sumOther)}"`
      : '';
    tfoot.innerHTML = `
      <tr>
        <td colspan="2" style="font-weight: 700; text-align: center;">
          الإجمالي (${filtered.length} يوم)
        </td>
        <td style="text-align: center; font-weight: 700;">${formatCurrency(sumCash)}</td>
        <td style="text-align: center; font-weight: 700;" ${footDeliveryTitle}>${formatCurrency(sumDeliveryCombined)}</td>
        <td style="text-align: center; font-weight: 700;">${formatCurrency(sumVisa)}</td>
        <td style="text-align: center; font-weight: 700;">${formatCurrency(sumIttihad)}</td>
        <td style="text-align: center; font-weight: 700;">${formatCurrency(sumIttihadQr)}</td>
        <td style="text-align: center; font-weight: 700;">${formatCurrency(sumCliq)}</td>
        <td style="text-align: center; font-weight: 700; color: #152b47;">
          ${formatCurrency(sumGrandTotal)}
        </td>
        <td style="text-align: center; font-weight: 700; color: #b45309;">
          ${sumItemsCount.toLocaleString()}
        </td>
        <td></td>
      </tr>
    `;
  }
};

// أزرار التاريخ السريعة
window.setSalesDateQuick = function(type) {
  const fromEl = document.getElementById('salesFilterFrom');
  const toEl = document.getElementById('salesFilterTo');
  if (!fromEl || !toEl) return;

  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const formatD = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  if (type === 'today') {
    const todayStr = formatD(now);
    fromEl.value = todayStr;
    toEl.value = todayStr;
  } else if (type === 'week') {
    const weekAgo = new Date();
    weekAgo.setDate(now.getDate() - 6);
    fromEl.value = formatD(weekAgo);
    toEl.value = formatD(now);
  } else if (type === 'month') {
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    fromEl.value = formatD(firstDay);
    toEl.value = formatD(lastDay);
  } else if (type === 'all') {
    fromEl.value = '';
    toEl.value = '';
  }
  applySalesFilters();
};

// إعادة ضبط جميع الفلاتر
window.resetSalesFilters = function() {
  const fromEl = document.getElementById('salesFilterFrom');
  const toEl = document.getElementById('salesFilterTo');
  const dayEl = document.getElementById('salesFilterDay');
  const channelEl = document.getElementById('salesFilterChannel');
  const notesEl = document.getElementById('salesFilterNotes');

  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  if (dayEl) dayEl.value = 'all';
  if (channelEl) channelEl.value = 'all';
  if (notesEl) notesEl.value = '';

  applySalesFilters();
};

// 2. Expenses Module (سجل المصاريف: ترحيل تلقائي من دفتر اليومية لجدولي مصاريف داخلية وسحوبات موظفين فقط)
let expensesDataCache: any[] = [];

function escapeHtml(str: any) {
  return String(str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

(window as any).setExpensesReportScope = function(scope: 'branch' | 'all') {
  expensesReportScope = scope === 'all' ? 'all' : 'branch';
  updateScopeToggleButtons('btnExpScopeBranch', 'btnExpScopeAll', expensesReportScope);
  loadExpensesTab();
};

function renderExpensesBranchesComparison(rows: any[]) {
  const card = document.getElementById('expBranchesComparisonCard');
  const tbody = document.getElementById('expBranchesComparisonBody');
  const tfoot = document.getElementById('expBranchesComparisonFoot');
  const pill = document.getElementById('expBranchesComparisonPill');
  if (!card || !tbody || !tfoot) return;

  if (expensesReportScope !== 'all' || !Array.isArray(rows) || rows.length === 0) {
    card.style.display = 'none';
    return;
  }

  card.style.display = 'block';
  if (pill) pill.textContent = `${rows.length} فروع`;

  let totOp = 0, totFix = 0, totCount = 0, totGrand = 0;
  tbody.innerHTML = rows.map((b: any) => {
    totOp += Number(b.operational_expenses || 0);
    totFix += Number(b.fixed_expenses || 0);
    totCount += Number(b.count || 0);
    totGrand += Number(b.grand_total || 0);
    return `
      <tr>
        <td style="text-align:right; font-weight:800; color:#1e3a8a;">${escapeHtml(b.branch_name)} <span style="font-size:0.74rem; color:#64748b;">(${escapeHtml(b.branch_code)})</span></td>
        <td style="text-align:center;">
          <span style="padding:2px 8px; border-radius:999px; font-size:0.74rem; font-weight:700; background:${b.is_active !== false ? '#dcfce7' : '#fee2e2'}; color:${b.is_active !== false ? '#166534' : '#991b1b'};">
            ${b.is_active !== false ? 'نشط' : 'معطّل'}
          </span>
        </td>
        <td style="text-align:center; font-weight:700; color:#b45309;">${formatCurrency(b.operational_expenses)}</td>
        <td style="text-align:center; font-weight:700; color:#1e3a5f;">${formatCurrency(b.fixed_expenses)}</td>
        <td style="text-align:center; font-weight:700;">${Number(b.count || 0)}</td>
        <td style="text-align:center; font-weight:900; color:#b91c1c; background:#fef2f2;">${formatCurrency(b.grand_total)}</td>
      </tr>
    `;
  }).join('');

  tfoot.innerHTML = `
    <tr>
      <td colspan="2" style="text-align:right;">الإجمالي العام لمصاريف جميع الفروع</td>
      <td style="text-align:center; color:#b45309;">${formatCurrency(totOp)}</td>
      <td style="text-align:center; color:#1e3a5f;">${formatCurrency(totFix)}</td>
      <td style="text-align:center;">${totCount}</td>
      <td style="text-align:center; color:#b91c1c; font-size:0.92rem;">${formatCurrency(totGrand)}</td>
    </tr>
  `;
}

async function loadExpensesTab() {
  updateScopeToggleButtons('btnExpScopeBranch', 'btnExpScopeAll', expensesReportScope);
  try {
    const url = expensesReportScope === 'all' ? '/api/modules/expenses-summary?scope=all' : '/api/modules/expenses-summary';
    const res = await fetch(url);
    const data = await res.json();
    renderExpensesBranchesComparison(data.branches_comparison || []);

    let allItems: any[] = Array.isArray(data.items) ? [...data.items] : [];

    // دمج أي مصاريف مدخلة حالياً في دفتر اليومية (فقط في وضع الفرع النشط)
    if (expensesReportScope === 'branch' && typeof (window as any).getDailyJournalLiveExpenses === 'function') {
      const live = (window as any).getDailyJournalLiveExpenses();
      if (live && live.sheet_date && Array.isArray(live.items)) {
        // استبدال سجلات اليوم المفتوح حالياً بالنسخة الحية من شاشة دفتر اليومية
        allItems = allItems.filter((it: any) => it.source_origin === 'bank' || it.sheet_date !== live.sheet_date);
        allItems = [...live.items, ...allItems];
      }
    }

    // ترتيب بحسب التاريخ من الأقدم إلى الأحدث (الأقدم بالأعلى والأحدث بالأسفل) ثم ترتيب جداول دفتر اليومية (1- مصاريف داخلية ثم 2- سحوبات موظفين)
    allItems.sort((a: any, b: any) => {
      const dCmp = String(a.sheet_date || '').localeCompare(String(b.sheet_date || ''));
      if (dCmp !== 0) return dCmp;
      const aOrder = (a.category === 'employee_advance' || a.category === 'employee_advances' || a.source_table === 'سحوبات موظفين') ? 2 : 1;
      const bOrder = (b.category === 'employee_advance' || b.category === 'employee_advances' || b.source_table === 'سحوبات موظفين') ? 2 : 1;
      if (aOrder !== bOrder) return aOrder - bOrder;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });

    expensesDataCache = allItems;
    populateExpenseFilterDropdowns(allItems);
    applyExpensesFilters();
  } catch (err) {
    console.error('Error loading expenses:', err);
  }
}

// تعبئة القوائم المنسدلة للفلاتر بناءً على البيانات المتوفرة
function populateExpenseFilterDropdowns(items: any[]) {
  const catSelect = document.getElementById('expFilterCategory') as HTMLSelectElement | null;
  if (catSelect) {
    const currentCat = catSelect.value || 'all';
    const categories = new Set<string>();
    items.forEach(it => {
      const mainCat = String(it.main_category || '').trim();
      const subCat = String(it.sub_category || '').trim();
      if (mainCat && mainCat !== '-' && mainCat !== 'المصاريف التشغيلية' && mainCat !== 'المصاريف الثابتة') {
        categories.add(mainCat);
      }
      if (subCat && subCat !== '-') {
        categories.add(subCat);
      }
    });

    let catHtml = '<option value="all">كل التصنيفات</option>';
    Array.from(categories).sort().forEach(cat => {
      const isSel = cat === currentCat ? 'selected' : '';
      catHtml += `<option value="${escapeHtml(cat)}" ${isSel}>${escapeHtml(cat)}</option>`;
    });
    catSelect.innerHTML = catHtml;
  }
}

// تطبيق فلاتر المصاريف وتحديث الجداول والـ KPIs
function applyExpensesFilters() {
  if (!expensesDataCache) return;

  const fromDate = (document.getElementById('expFilterFrom') as HTMLInputElement)?.value || '';
  const toDate = (document.getElementById('expFilterTo') as HTMLInputElement)?.value || '';
  const expType = (document.getElementById('expFilterType') as HTMLSelectElement)?.value || 'all';
  const source = (document.getElementById('expFilterSource') as HTMLSelectElement)?.value || 'all';
  const catFilter = (document.getElementById('expFilterCategory') as HTMLSelectElement)?.value || 'all';
  const searchQuery = ((document.getElementById('expFilterSearch') as HTMLInputElement)?.value || '').trim().toLowerCase();

  const isAnyFilterActive = !!(fromDate || toDate || expType !== 'all' || source !== 'all' || catFilter !== 'all' || searchQuery);

  const filtered = expensesDataCache.filter(it => {
    const rDate = String(it.sheet_date || '').trim();
    if (fromDate && rDate < fromDate) return false;
    if (toDate && rDate > toDate) return false;

    const isBank = it.source_origin === 'bank';
    const isEmp = !isBank && (it.category === 'employee_advance' || it.category === 'employee_advances' || it.source_table === 'سحوبات موظفين');
    const isFixed = it.expense_type === 'fixed' || it.category === 'fixed_expense' || it.category === 'fixed_expenses' || it.main_category === 'المصاريف الثابتة';

    if (expType === 'operational' && isFixed) return false;
    if (expType === 'fixed' && !isFixed) return false;

    if (source === 'internal' && (isEmp || isBank)) return false;
    if (source === 'advances' && !isEmp) return false;
    if (source === 'banks' && !isBank) return false;

    if (catFilter !== 'all') {
      const mainCat = String(it.main_category || '').trim();
      const subCat = String(it.sub_category || '').trim();
      if (mainCat !== catFilter && subCat !== catFilter) return false;
    }

    if (searchQuery) {
      const fullText = [
        it.description || '',
        it.main_category || '',
        it.sub_category || '',
        it.payment_channel || '',
        it.sheet_date || '',
        it.day_name || '',
        it.source_table || ''
      ].join(' ').toLowerCase();
      if (!fullText.includes(searchQuery)) return false;
    }

    return true;
  });

  const opItems: any[] = [];
  const fixItems: any[] = [];
  let opTotal = 0;
  let fixTotal = 0;

  filtered.forEach((it: any) => {
    const amt = Number(it.amount || 0);
    if (!(amt > 0)) return;
    const isFixed = it.expense_type === 'fixed' || it.category === 'fixed_expense' || it.category === 'fixed_expenses' || it.main_category === 'المصاريف الثابتة';
    if (isFixed) {
      fixTotal += amt;
      fixItems.push(it);
    } else {
      opTotal += amt;
      opItems.push(it);
    }
  });

  const grandTotal = opTotal + fixTotal;

  const setElText = (id: string, val: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setElText('expKpiGrandTotal', formatCurrency(grandTotal));
  setElText('expKpiInternal', formatCurrency(opTotal));
  setElText('expKpiFixed', formatCurrency(fixTotal));
  setElText('expKpiCount', String(filtered.length));
  setElText('expOpSubTotal', formatCurrency(opTotal));
  setElText('expFixedSubTotal', formatCurrency(fixTotal));

  // إخفاء أو إظهار البطاقات بحسب فلتر نوع المصروف
  const opCard = document.getElementById('cardExpensesOperational');
  const fixCard = document.getElementById('cardExpensesFixed');
  if (opCard) opCard.style.display = expType === 'fixed' ? 'none' : '';
  if (fixCard) fixCard.style.display = expType === 'operational' ? 'none' : '';

  const renderExpenseSection = (tbodyId: string, list: any[], emptyMsg: string) => {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    if (!list || list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:1.5rem; color:#64748b;">${emptyMsg}</td></tr>`;
      return;
    }
    tbody.innerHTML = list.map((it: any) => {
      const isBank = it.source_origin === 'bank';
    const isEmp = !isBank && (it.category === 'employee_advance' || it.category === 'employee_advances' || it.source_table === 'سحوبات موظفين');
      const sourceBadge = isBank
        ? `<span style="background:#e0e7ff; color:#3730a3; padding:2px 8px; border-radius:6px; font-size:0.76rem; font-weight:700;">🏦 ${escapeHtml(it.source_table || 'البنوك')}</span>`
        : isEmp
        ? `<span style="background:#fef3c7; color:#b45309; padding:2px 8px; border-radius:6px; font-size:0.76rem; font-weight:700;">سحوبات موظفين</span>`
        : `<span style="background:#fee2e2; color:#b91c1c; padding:2px 8px; border-radius:6px; font-size:0.76rem; font-weight:700;">مصاريف داخلية</span>`;
      const mainCat = it.main_category || (it.expense_type === 'fixed' ? 'المصاريف الثابتة' : 'المصاريف التشغيلية');
      const subCat = it.sub_category || '-';
            const desc = it.description || '-';
      const delBtn = (expensesReportScope === 'branch' && !isBank && it.id)
        ? `<button type="button" class="btn btn-danger btn-sm" style="padding:2px 7px; font-size:0.74rem;" onclick="deleteExpenseItem(${it.id})" title="حذف المصروف">✕</button>`
        : '';
      const expBranchBadge = expensesReportScope === 'all' && it.branch_name
        ? `<div style="font-size:0.7rem; color:#1d4ed8; font-weight:800; margin-top:2px;">🏢 ${escapeHtml(it.branch_name)}</div>`
        : '';
      return `
        <tr>
          <td style="font-weight:600; white-space:nowrap; text-align:center;">${it.sheet_date} <span style="color:#64748b; font-size:0.78rem;">(${it.day_name || ''})</span>${expBranchBadge}</td>
          <td style="text-align:center; white-space:nowrap;">${sourceBadge}</td>
          <td style="text-align:center; font-weight:600;">${mainCat}</td>
          <td style="text-align:center; font-weight:600;">${subCat}</td>
          <td style="text-align:center; font-weight:700;">${desc}</td>
          <td style="text-align:center; font-weight:800; color:#b91c1c;">${formatCurrency(it.amount)}</td>
          <td style="text-align:center; white-space:nowrap;">
            ${expensesReportScope === 'all'
              ? `<span style="font-size:0.74rem; color:#64748b; font-weight:700;">عرض مجمّع</span>`
              : isBank
              ? `<button type="button" class="btn btn-secondary btn-sm" style="padding:2px 7px; font-size:0.74rem; color:#1e40af; border-color:#bfdbfe; background:#eff6ff;" onclick="openBankAccountById(${Number(it.bank_account_id || 0)})" title="فتح الحساب البنكي">🏦 البنوك</button>`
              : `<button type="button" class="btn btn-secondary btn-sm" style="padding:2px 7px; font-size:0.74rem;" onclick="selectHistoryDay('${it.sheet_date}'); switchTab('daily');" title="فتح دفتر اليومية">اليومية</button>`
            }
            ${delBtn}
          </td>
        </tr>
      `;
    }).join('');
  };

  const opEmptyMsg = isAnyFilterActive ? 'لا توجد مصاريف تشغيلية مطابقة للفلتر المحدد' : 'لا توجد مصاريف تشغيلية مرحلة من دفتر اليومية';
  const fixEmptyMsg = isAnyFilterActive ? 'لا توجد مصاريف ثابتة مطابقة للفلتر المحدد' : 'لا توجد مصاريف ثابتة مرحلة من دفتر اليومية';

  renderExpenseSection('expensesOperationalBody', opItems, opEmptyMsg);
  renderExpenseSection('expensesFixedBody', fixItems, fixEmptyMsg);
}

// أزرار الفلترة السريعة للتواريخ
function setExpensesDateQuick(type: string) {
  const fromEl = document.getElementById('expFilterFrom') as HTMLInputElement | null;
  const toEl = document.getElementById('expFilterTo') as HTMLInputElement | null;
  if (!fromEl || !toEl) return;

  const now = new Date();
  const format = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  if (type === 'today') {
    fromEl.value = format(now);
    toEl.value = format(now);
  } else if (type === 'week') {
    const day = now.getDay();
    const diff = now.getDate() - day + (day === 6 ? 0 : -1);
    const startOfWeek = new Date(now);
    startOfWeek.setDate(diff);
    fromEl.value = format(startOfWeek);
    toEl.value = format(new Date());
  } else if (type === 'month') {
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    fromEl.value = format(firstDay);
    toEl.value = format(lastDay);
  } else if (type === 'all') {
    fromEl.value = '';
    toEl.value = '';
  }

  applyExpensesFilters();
}

// إعادة ضبط جميع الفلاتر
function resetExpensesFilters() {
  const fromEl = document.getElementById('expFilterFrom') as HTMLInputElement | null;
  const toEl = document.getElementById('expFilterTo') as HTMLInputElement | null;
  const typeEl = document.getElementById('expFilterType') as HTMLSelectElement | null;
  const srcEl = document.getElementById('expFilterSource') as HTMLSelectElement | null;
  const catEl = document.getElementById('expFilterCategory') as HTMLSelectElement | null;
  const searchEl = document.getElementById('expFilterSearch') as HTMLInputElement | null;

  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  if (typeEl) typeEl.value = 'all';
  if (srcEl) srcEl.value = 'all';
  if (catEl) catEl.value = 'all';
  if (searchEl) searchEl.value = '';

  applyExpensesFilters();
}

(window as any).applyExpensesFilters = applyExpensesFilters;
(window as any).setExpensesDateQuick = setExpensesDateQuick;
(window as any).resetExpensesFilters = resetExpensesFilters;


window.submitQuickExpense = async function(e: Event) {
  e.preventDefault();
  const expense_type = (document.getElementById('quickExpType') as HTMLSelectElement)?.value || 'operational';
  const sheet_date = (document.getElementById('quickExpDate') as HTMLInputElement)?.value || new Date().toISOString().split('T')[0];
  const descEl = document.getElementById('quickExpDesc') as HTMLInputElement;
  const amtEl = document.getElementById('quickExpAmount') as HTMLInputElement;
  const description = (descEl?.value || '').trim();
  const amount = parseFloat(amtEl?.value || '0');

  if (!description || !(amount > 0)) {
    alert('يرجى إدخال بيان المصروف والقيمة بشكل صحيح');
    return;
  }

  try {
    const res = await fetch('/api/modules/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expense_type, sheet_date, description, amount })
    });
    if (!res.ok) throw new Error('فشل حفظ المصروف');
    if (descEl) descEl.value = '';
    if (amtEl) amtEl.value = '';
    await loadExpensesTab();
  } catch (err: any) {
    alert(err.message || 'حدث خطأ أثناء إضافة المصروف');
  }
};

window.deleteExpenseItem = async function(id: number) {
  if (!confirm('هل أنت متأكد من حذف هذا المصروف؟')) return;
  try {
    await fetch(`/api/modules/expenses/${id}`, { method: 'DELETE' });
    await loadExpensesTab();
  } catch (err) {
    console.error(err);
  }
};

// 3. Suppliers Module
let rawSuppliersData: any[] = [];
let suppliersFilterPeriod: string = 'all';

function roundSupplier2(val: any): number {
  const num = Math.round((Number(val) || 0) * 100) / 100;
  return Math.abs(num) < 0.005 ? 0 : num;
}

function formatLocalDateSafe(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function notifyToastSafe(msg: string) {
  if (typeof (window as any).showToast === 'function') {
    (window as any).showToast(msg);
  }
}

function openModalSafe(modalId: string) {
  if (typeof (window as any).openModal === 'function') {
    (window as any).openModal(modalId);
  } else {
    const m = document.getElementById(modalId);
    if (m) m.classList.add('open');
  }
}

function closeModalSafe(modalId: string) {
  if (typeof (window as any).closeModal === 'function') {
    (window as any).closeModal(modalId);
  } else {
    const m = document.getElementById(modalId);
    if (m) m.classList.remove('open');
  }
}

async function loadSuppliersTab() {
  try {
    const res = await fetch('/api/modules/suppliers');
    const suppliers = await res.json();
    rawSuppliersData = Array.isArray(suppliers) ? suppliers : [];

    syncSuppliersPageToDailyDropdown(rawSuppliersData);
    populateSuppliersFilterDropdowns(rawSuppliersData);
    renderSuppliersNavTabs(rawSuppliersData);
    applySuppliersFilters();

    const detailEl = document.getElementById('supplierDetailView');
    if (detailEl && detailEl.style.display !== 'none' && (activeSupplierStatementId || activeSupplierStatementName)) {
      await loadSupplierStatement(activeSupplierStatementId, activeSupplierStatementName);
    }
  } catch (err) {
    console.error('Error loading suppliers:', err);
  }
}

function populateSuppliersFilterDropdowns(list: any[]) {
  const suppSelect = document.getElementById('suppFilterSupplier') as HTMLSelectElement | null;
  if (!suppSelect) return;

  const currentVal = suppSelect.value || 'all';
  const uniqueNames = Array.from(
    new Set(
      (Array.isArray(list) ? list : [])
        .map((s: any) => String(s?.name || '').trim())
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b, 'ar'));

  let html = '<option value="all">كل الموردين والشركات</option>';
  uniqueNames.forEach(name => {
    const selected = name === currentVal ? ' selected' : '';
    html += `<option value="${escapeHtml(name)}"${selected}>${escapeHtml(name)}</option>`;
  });
  suppSelect.innerHTML = html;
  if (currentVal !== 'all' && uniqueNames.includes(currentVal)) {
    suppSelect.value = currentVal;
  }
}

function setSuppliersQuickDate(period: string, btnEl?: HTMLElement) {
  suppliersFilterPeriod = period;
  if (btnEl) {
    document.querySelectorAll('.btn-quick-date[data-suppperiod]').forEach(b => b.classList.remove('active'));
    btnEl.classList.add('active');
  }

  const fromInput = document.getElementById('suppFilterFrom') as HTMLInputElement;
  const toInput = document.getElementById('suppFilterTo') as HTMLInputElement;
  if (!fromInput || !toInput) return;

  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();

  if (period === 'all') {
    fromInput.value = '';
    toInput.value = '';
  } else if (period === 'this_month') {
    fromInput.value = `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const lastDay = new Date(y, m + 1, 0).getDate();
    toInput.value = `${y}-${String(m + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  } else if (period === 'last_month') {
    const prevM = m === 0 ? 11 : m - 1;
    const prevY = m === 0 ? y - 1 : y;
    fromInput.value = `${prevY}-${String(prevM + 1).padStart(2, '0')}-01`;
    const lastDay = new Date(prevY, prevM + 1, 0).getDate();
    toInput.value = `${prevY}-${String(prevM + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  } else if (period === 'last_30') {
    const past = new Date();
    past.setDate(past.getDate() - 30);
    fromInput.value = formatLocalDateSafe(past);
    toInput.value = formatLocalDateSafe(now);
  } else if (period === 'this_year') {
    fromInput.value = `${y}-01-01`;
    toInput.value = `${y}-12-31`;
  }

  applySuppliersFilters();
}
(window as any).setSuppliersQuickDate = setSuppliersQuickDate;

function resetSuppliersFilters() {
  suppliersFilterPeriod = 'all';
  const fromInput = document.getElementById('suppFilterFrom') as HTMLInputElement;
  const toInput = document.getElementById('suppFilterTo') as HTMLInputElement;
  const suppSelect = document.getElementById('suppFilterSupplier') as HTMLSelectElement;
  const searchInput = document.getElementById('suppFilterSearch') as HTMLInputElement;

  if (fromInput) fromInput.value = '';
  if (toInput) toInput.value = '';
  if (suppSelect) suppSelect.value = 'all';
  if (searchInput) searchInput.value = '';

  document.querySelectorAll('.btn-quick-date[data-suppperiod]').forEach(b => {
    if (b.getAttribute('data-suppperiod') === 'all') b.classList.add('active');
    else b.classList.remove('active');
  });

  applySuppliersFilters();
}
(window as any).resetSuppliersFilters = resetSuppliersFilters;

function applySuppliersFilters() {
  const fromVal = (document.getElementById('suppFilterFrom') as HTMLInputElement)?.value || '';
  const toVal = (document.getElementById('suppFilterTo') as HTMLInputElement)?.value || '';
  const suppVal = (document.getElementById('suppFilterSupplier') as HTMLSelectElement)?.value || 'all';
  const searchVal = ((document.getElementById('suppFilterSearch') as HTMLInputElement)?.value || '').trim().toLowerCase();
  const hasDateFilter = Boolean(fromVal || toVal);

  const filtered: any[] = [];

  (Array.isArray(rawSuppliersData) ? rawSuppliersData : []).forEach((s: any) => {
    const cleanName = String(s?.name || '').trim();
    if (!cleanName) return;

    // Search query
    if (searchVal && !cleanName.toLowerCase().includes(searchVal)) return;

    // Supplier dropdown
    if (suppVal !== 'all' && cleanName !== suppVal) return;

    const opening = roundSupplier2(s.opening_balance);
    const movements = Array.isArray(s.movements) ? s.movements : [];

    if (!hasDateFilter) {
      const totalInvoices = roundSupplier2(s.total_invoices);
      const totalDiscounts = roundSupplier2(s.total_discounts);
      const totalReturns = roundSupplier2(s.total_returns);
      const totalPaid = roundSupplier2(s.total_paid);
      const netBalance = roundSupplier2(opening + totalInvoices - totalDiscounts - totalReturns - totalPaid);

      filtered.push({
        ...s,
        name: cleanName,
        opening_balance: opening,
        total_invoices: totalInvoices,
        total_discounts: totalDiscounts,
        total_returns: totalReturns,
        total_paid: totalPaid,
        payments_count: Number(s.payments_count || 0),
        net_balance: netBalance,
        payment_date: s.payment_date || '-',
        day_name: s.day_name || ''
      });
      return;
    }

    // With date range filter: calculate exact prior delta + in-range period totals
    let priorDelta = 0;
    let periodInvoices = 0;
    let periodDiscounts = 0;
    let periodReturns = 0;
    let periodPaid = 0;
    let periodPaymentsCount = 0;
    let lastPayDate = '-';
    let lastPayDay = '';
    let matchedCount = 0;

    movements.forEach((m: any) => {
      const mDate = String(m?.date || '').trim();
      const invAmt = roundSupplier2(m?.invoice_amount);
      const discAmt = roundSupplier2(m?.discount_amount);
      const retAmt = roundSupplier2(m?.return_amount);
      const paidAmt = roundSupplier2(m?.paid_amount);

      if (fromVal && mDate && mDate < fromVal) {
        priorDelta = roundSupplier2(priorDelta + invAmt - discAmt - retAmt - paidAmt);
        return;
      }
      if (toVal && mDate && mDate > toVal) {
        return;
      }
      if (!mDate) return;

      matchedCount++;
      periodInvoices = roundSupplier2(periodInvoices + invAmt);
      periodDiscounts = roundSupplier2(periodDiscounts + discAmt);
      periodReturns = roundSupplier2(periodReturns + retAmt);
      periodPaid = roundSupplier2(periodPaid + paidAmt);
      if (paidAmt > 0) {
        periodPaymentsCount++;
        if (lastPayDate === '-' || mDate >= lastPayDate) {
          lastPayDate = mDate;
          lastPayDay = String(m?.day_name || '').trim();
        }
      }
    });

    if (matchedCount === 0) return;

    const closingBalance = roundSupplier2(
      opening + priorDelta + periodInvoices - periodDiscounts - periodReturns - periodPaid
    );

    filtered.push({
      ...s,
      name: cleanName,
      opening_balance: opening,
      total_invoices: periodInvoices,
      total_discounts: periodDiscounts,
      total_returns: periodReturns,
      total_paid: periodPaid,
      payments_count: periodPaymentsCount,
      net_balance: closingBalance,
      payment_date: lastPayDate,
      day_name: lastPayDay
    });
  });

  renderSuppliersFilteredView(filtered);
}
(window as any).applySuppliersFilters = applySuppliersFilters;

window.updateSupplierOpeningBalance = async function(id, val, supplierName = '') {
  const num = roundSupplier2(parseFloat(val));
  try {
    let res;
    if (id && Number(id) > 0) {
      res = await fetch(`/api/modules/suppliers/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opening_balance: num })
      });
    } else if (supplierName) {
      res = await fetch('/api/modules/suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: supplierName, opening_balance: num })
      });
    } else {
      return;
    }

    if (res.ok) {
      notifyToastSafe('تم حفظ الرصيد المدور للمورد بنجاح');
      await loadSuppliersTab();
    } else {
      const errData = await res.json().catch(() => ({}));
      alert(errData.error || 'فشل حفظ الرصيد المدور');
    }
  } catch (e) {
    console.error('Error updating supplier opening balance:', e);
    alert('تعذر حفظ الرصيد المدور');
  }
};

window.deleteSupplierRecord = async function(id, supplierName = '') {
  const label = supplierName ? `المورد "${supplierName}"` : 'هذا المورد';
  if (!confirm(`هل أنت متأكد من حذف ${label} مع كافة فواتيره ودفعاته المسجلة؟`)) return;
  try {
    const query = supplierName ? `?name=${encodeURIComponent(supplierName)}` : '';
    const res = await fetch(`/api/modules/suppliers/${id || 0}${query}`, { method: 'DELETE' });
    if (res.ok) {
      notifyToastSafe('تم حذف المورد بنجاح');
      if (
        (id && Number(activeSupplierStatementId) === Number(id)) ||
        (supplierName && activeSupplierStatementName.trim().toLowerCase() === String(supplierName).trim().toLowerCase())
      ) {
        showSuppliersOverview();
      }
      await loadSuppliersTab();
    } else {
      const errData = await res.json().catch(() => ({}));
      alert(errData.error || 'تعذر حذف المورد');
    }
  } catch (err) {
    console.error('Error deleting supplier:', err);
    alert('حدث خطأ أثناء حذف المورد');
  }
};

function renderSuppliersFilteredView(filtered: any[]) {
  let totalOpening = 0;
  let totalInvoices = 0;
  let totalDiscounts = 0;
  let totalReturns = 0;
  let totalPaid = 0;
  let paymentsCount = 0;
  let totalNetBalance = 0;

  filtered.forEach(s => {
    totalOpening = roundSupplier2(totalOpening + (Number(s.opening_balance) || 0));
    totalInvoices = roundSupplier2(totalInvoices + (Number(s.total_invoices) || 0));
    totalDiscounts = roundSupplier2(totalDiscounts + (Number(s.total_discounts) || 0));
    totalReturns = roundSupplier2(totalReturns + (Number(s.total_returns) || 0));
    totalPaid = roundSupplier2(totalPaid + (Number(s.total_paid) || 0));
    paymentsCount += Number(s.payments_count || 0);
    totalNetBalance = roundSupplier2(totalNetBalance + (Number(s.net_balance) || 0));
  });

  const kpiTotalEl = document.getElementById('suppKpiTotal');
  const kpiOpeningEl = document.getElementById('suppKpiTotalOpening');
  const kpiInvoicesEl = document.getElementById('suppKpiTotalInvoices');
  const kpiCountEl = document.getElementById('suppKpiCount');
  const kpiPaidEl = document.getElementById('suppKpiTotalPaid');
  const kpiNetEl = document.getElementById('suppKpiNetBalance');

  if (kpiTotalEl) kpiTotalEl.textContent = String(filtered.length);
  if (kpiOpeningEl) kpiOpeningEl.textContent = formatCurrency(totalOpening);
  if (kpiInvoicesEl) kpiInvoicesEl.textContent = formatCurrency(totalInvoices);
  if (kpiCountEl) kpiCountEl.textContent = String(paymentsCount);
  if (kpiPaidEl) kpiPaidEl.textContent = formatCurrency(totalPaid);
  if (kpiNetEl) {
    kpiNetEl.textContent = formatCurrency(totalNetBalance);
    kpiNetEl.style.color = totalNetBalance > 0 ? '#b91c1c' : (totalNetBalance < 0 ? '#059669' : '#475569');
  }

  const tbody = document.getElementById('suppliersTableBody');
  const tfoot = document.getElementById('suppliersTableFoot');
  if (!tbody) return;

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:2rem; color:#64748b; font-weight:700;">لا توجد سجلات موردين مطابقة للفلاتر الحالية. (<span style="color:#2563eb; cursor:pointer;" onclick="resetSuppliersFilters()">إلغاء الفلاتر</span>)</td></tr>';
    if (tfoot) tfoot.innerHTML = '';
    return;
  }

  tbody.innerHTML = '';
  filtered.forEach(s => {
    const tr = document.createElement('tr');
    const safeNameAttr = escapeHtml(s.name).replace(/'/g, '&#39;');
    const dateDisplay = s.payment_date && s.payment_date !== '-'
      ? `${s.payment_date}${s.day_name ? ` <span style="color:#64748b; font-size:0.78rem;">(${escapeHtml(s.day_name)})</span>` : ''}`
      : '<span style="color:#94a3b8;">-</span>';

    const discRetTotal = roundSupplier2((Number(s.total_discounts) || 0) + (Number(s.total_returns) || 0));
    const discRetTitle = discRetTotal > 0
      ? `title="خصم: ${formatCurrency(s.total_discounts)} | مرتجعات: ${formatCurrency(s.total_returns)}"`
      : '';
    const netBal = roundSupplier2(s.net_balance);
    const netColor = netBal > 0 ? '#b91c1c' : (netBal < 0 ? '#059669' : '#475569');

    const openingInputHtml = `
      <input type="number" step="any" class="table-input" style="width: 120px; text-align: center; font-weight: 800; color: #b45309; background: #fffbeb; border: 1px solid #fde68a; border-radius: 6px; padding: 3px 6px;"
             value="${Number(s.opening_balance || 0)}"
             placeholder="0.00"
             title="انقر لتعديل الرصيد المدور من سنوات سابقة"
             onchange="updateSupplierOpeningBalance(${s.id || 0}, this.value, '${safeNameAttr}')" />
    `;

    tr.innerHTML = `
      <td style="text-align:center; font-weight:800; color:#1e3a8a; font-size:0.92rem;">
        <a href="javascript:void(0)" onclick="openSupplierStatementPage(${s.id || 0}, '${safeNameAttr}')" style="color:#1d4ed8; text-decoration:underline; cursor:pointer;" title="فتح كشف حساب المورد">
          ${escapeHtml(s.name)}
        </a>
      </td>
      <td style="text-align:center;">${openingInputHtml}</td>
      <td style="text-align:center; font-weight:700; color:${Number(s.total_invoices) > 0 ? '#1d4ed8' : '#94a3b8'};">${formatCurrency(s.total_invoices)}</td>
      <td style="text-align:center; font-weight:700; color:${discRetTotal > 0 ? '#059669' : '#94a3b8'};" ${discRetTitle}>${formatCurrency(discRetTotal)}</td>
      <td style="text-align:center; font-weight:600; white-space:nowrap;">${dateDisplay}</td>
      <td style="text-align:center; font-weight:800; color:${Number(s.total_paid) > 0 ? '#0891b2' : '#94a3b8'}; font-size:0.92rem;">${formatCurrency(s.total_paid)}</td>
      <td style="text-align:center; font-weight:900; color:${netColor}; direction:ltr; font-size:0.95rem;">${formatCurrency(netBal)}</td>
      <td style="text-align:center; white-space:nowrap;">
        <div style="display:inline-flex; align-items:center; justify-content:center; gap:6px;">
          <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 7px; font-size:0.74rem; color:#1d4ed8; border-color:#bfdbfe; background:#eff6ff;" title="فتح كشف الحساب" onclick="openSupplierStatementPage(${s.id || 0}, '${safeNameAttr}')">كشف</button>
          <button type="button" class="btn-del-row" title="حذف المورد" onclick="deleteSupplierRecord(${s.id || 0}, '${safeNameAttr}')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (tfoot) {
    const totalDiscRet = roundSupplier2(totalDiscounts + totalReturns);
    const footNetColor = totalNetBalance > 0 ? '#b91c1c' : (totalNetBalance < 0 ? '#059669' : '#1e293b');
    tfoot.innerHTML = `
      <tr style="background:#f1f5f9; font-weight:900; border-top:2px solid #cbd5e1;">
        <td style="text-align:center; color:#0f172a;">الإجمالي (${filtered.length} مورد)</td>
        <td style="text-align:center; color:#b45309; direction:ltr;">${formatCurrency(totalOpening)}</td>
        <td style="text-align:center; color:#1d4ed8; direction:ltr;">${formatCurrency(totalInvoices)}</td>
        <td style="text-align:center; color:#059669; direction:ltr;" title="خصم: ${formatCurrency(totalDiscounts)} | مرتجعات: ${formatCurrency(totalReturns)}">${formatCurrency(totalDiscRet)}</td>
        <td style="text-align:center; color:#64748b;">${paymentsCount} دفعة</td>
        <td style="text-align:center; color:#0891b2; direction:ltr;">${formatCurrency(totalPaid)}</td>
        <td style="text-align:center; color:${footNetColor}; direction:ltr; font-size:0.98rem;">${formatCurrency(totalNetBalance)}</td>
        <td></td>
      </tr>
    `;
  }
}

function syncSuppliersPageToDailyDropdown(suppliersList: any[]) {
  try {
    const names = Array.from(
      new Set(
        (Array.isArray(suppliersList) ? suppliersList : [])
          .map((s: any) => String(s?.name || '').trim())
          .filter(Boolean)
      )
    ).sort((a, b) => a.localeCompare(b, 'ar'));
    (window as any).erpSuppliersPageNames = names;
    localStorage.setItem(branchStorageKey('erp_suppliers_page_names_v1'), JSON.stringify(names));
    if (typeof (window as any).renderSupplierPaymentsTable === 'function') {
      (window as any).renderSupplierPaymentsTable();
    }
  } catch (e) {
    console.error('Failed to sync suppliers to daily dropdown:', e);
  }
}
(window as any).syncSuppliersPageToDailyDropdown = syncSuppliersPageToDailyDropdown;

// جلب أسماء الموردين من صفحة الموردون عند بدء التشغيل لربطها بدفتر اليومية وترحيل أي موردين قدامى
fetch('/api/modules/suppliers')
  .then(res => res.json())
  .then(async (sups) => {
    if (Array.isArray(sups)) {
      syncSuppliersPageToDailyDropdown(sups);

      try {
        const rawLegacy = localStorage.getItem(branchStorageKey('erp_expense_settings_v1'));
        if (rawLegacy) {
          const parsed = JSON.parse(rawLegacy);
          if (Array.isArray(parsed?.suppliers) && parsed.suppliers.length > 0) {
            const currentNames = new Set(sups.map((s: any) => String(s?.name || '').trim().toLowerCase()));
            let newlyAdded = false;
            for (const leg of parsed.suppliers) {
              const name = String(leg || '').trim();
              if (name && !currentNames.has(name.toLowerCase())) {
                currentNames.add(name.toLowerCase());
                try {
                  await fetch('/api/modules/suppliers', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name })
                  });
                  newlyAdded = true;
                } catch (e) {}
              }
            }
            if (newlyAdded && typeof loadSuppliersTab === 'function') {
              loadSuppliersTab();
            }
          }
        }
      } catch (e) {}
    }
  })
  .catch(() => {});


// =========================================================================
// تفاصيل كشف حساب المورد التفصيلي (Supplier Statement & Invoices)
// =========================================================================
let activeSupplierStatementId: any = null;
let activeSupplierStatementName: string = '';

function renderSuppliersNavTabs(suppliers: any[]) {
  const tabsContainer = document.getElementById('suppliersNavTabs');
  const countEl = document.getElementById('suppliersNavCount');
  if (!tabsContainer) return;
  tabsContainer.innerHTML = '';

  // Deduplicate defensively by normalized supplier name
  const uniqueMap = new Map<string, any>();
  (Array.isArray(suppliers) ? suppliers : []).forEach((s: any) => {
    const cleanName = String(s?.name || '').trim();
    if (!cleanName) return;
    const key = cleanName.toLowerCase();
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, { id: s.id || 0, name: cleanName });
    } else if (!uniqueMap.get(key).id && s.id) {
      uniqueMap.get(key).id = s.id;
    }
  });
  const list = Array.from(uniqueMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  if (countEl) countEl.textContent = `(${list.length} مورد مسجل)`;

  if (list.length === 0) {
    tabsContainer.innerHTML = '<span style="font-size:0.8rem; color:#94a3b8;">لا يوجد موردون مضافون حالياً.</span>';
    return;
  }

  // زر "جدول جميع الموردين"
  const isOverviewActive = !activeSupplierStatementName;
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = isOverviewActive ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
  allBtn.innerHTML = '📋 جدول جميع الموردين';
  allBtn.onclick = () => showSuppliersOverview();
  tabsContainer.appendChild(allBtn);

  const activeKey = activeSupplierStatementName.trim().toLowerCase();
  list.forEach(s => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isCurrent = activeKey !== '' && activeKey === s.name.toLowerCase();
    btn.className = isCurrent ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
    btn.innerHTML = `🚚 ${escapeHtml(s.name)}`;
    btn.onclick = () => openSupplierStatementPage(s.id, s.name);
    tabsContainer.appendChild(btn);
  });
}
(window as any).renderSuppliersNavTabs = renderSuppliersNavTabs;

function showSuppliersOverview() {
  activeSupplierStatementId = null;
  activeSupplierStatementName = '';
  const overviewEl = document.getElementById('suppliersOverviewView');
  const detailEl = document.getElementById('supplierDetailView');
  if (overviewEl) overviewEl.style.display = 'block';
  if (detailEl) detailEl.style.display = 'none';

  if (Array.isArray(rawSuppliersData)) {
    renderSuppliersNavTabs(rawSuppliersData);
  }
}
(window as any).showSuppliersOverview = showSuppliersOverview;

async function openSupplierStatementPage(supplierId: any, supplierName: string) {
  activeSupplierStatementId = supplierId && Number(supplierId) > 0 ? Number(supplierId) : null;
  activeSupplierStatementName = String(supplierName || '').trim();

  const overviewEl = document.getElementById('suppliersOverviewView');
  const detailEl = document.getElementById('supplierDetailView');
  if (overviewEl) overviewEl.style.display = 'none';
  if (detailEl) detailEl.style.display = 'block';

  const titleEl = document.getElementById('suppDetailTitle');
  if (titleEl) titleEl.textContent = activeSupplierStatementName || '-';

  if (Array.isArray(rawSuppliersData)) {
    renderSuppliersNavTabs(rawSuppliersData);
  }

  await loadSupplierStatement(activeSupplierStatementId, activeSupplierStatementName);
}
(window as any).openSupplierStatementPage = openSupplierStatementPage;

async function loadSupplierStatement(supplierId: any, supplierName: string) {
  const tbody = document.getElementById('suppDetailTableBody');
  const tfoot = document.getElementById('suppDetailTableFoot');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding:1.5rem; color:#64748b;">جاري تحميل كشف الحساب والحركات...</td></tr>';
  if (tfoot) tfoot.innerHTML = '';

  try {
    const res = await fetch(`/api/modules/suppliers/${Number(supplierId) || 0}/statement?name=${encodeURIComponent(supplierName || '')}`);
    if (!res.ok) throw new Error('فشل جلب كشف الحساب');
    const data = await res.json();
    const statement = data?.statement || data;

    if (!statement || !statement.kpis || !Array.isArray(statement.transactions)) {
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding:1.5rem; color:#dc2626;">تعذر جلب بيانات كشف الحساب</td></tr>';
      return;
    }

    // Sync active supplier ID & canonical name from server response
    if (statement.supplier?.id) {
      activeSupplierStatementId = Number(statement.supplier.id);
    }
    if (statement.supplier?.name) {
      activeSupplierStatementName = String(statement.supplier.name).trim();
      const titleEl = document.getElementById('suppDetailTitle');
      if (titleEl) titleEl.textContent = activeSupplierStatementName;
    }

    const { kpis, transactions } = statement;
    const instruments = Array.isArray(statement.instruments) ? statement.instruments : [];

    // تحديث جدول الشيكات والكمبيالات الخاصة بالمورد
    const checksBody = document.getElementById('suppDetailChecksBody');
    const checksFoot = document.getElementById('suppDetailChecksFoot');
    const checksSummary = document.getElementById('suppDetailChecksSummary');
    if (checksSummary) {
      checksSummary.textContent = `${instruments.length} شيك / كمبيالة • المتبقي: ${formatCurrency(kpis.instruments_remaining || 0)}`;
    }
    if (checksBody) {
      if (instruments.length === 0) {
        checksBody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:1.25rem; color:#94a3b8;">لا توجد شيكات أو كمبيالات مسجلة لهذا المورد حالياً.</td></tr>';
        if (checksFoot) checksFoot.innerHTML = '';
      } else {
        checksBody.innerHTML = instruments.map((inst: any) => {
          const isProm = inst.instrument_type === 'promissory' || String(inst.bank_name || '').includes('كمبيال');
          const typeBadge = isProm
            ? '<span style="background:#fef3c7; color:#92400e; border:1px solid #fcd34d; padding:2px 8px; border-radius:999px; font-size:0.74rem; font-weight:800;">📜 كمبيالة</span>'
            : '<span style="background:#ede9fe; color:#5b21b6; border:1px solid #c4b5fd; padding:2px 8px; border-radius:999px; font-size:0.74rem; font-weight:800;">🏦 شيك</span>';
          const statusBadge = inst.status === 'collected'
            ? '<span style="background:#ecfdf5; color:#047857; border:1px solid #6ee7b7; padding:2px 8px; border-radius:999px; font-size:0.74rem; font-weight:800;">صرف</span>'
            : inst.status === 'bounced'
              ? '<span style="background:#fef2f2; color:#b91c1c; border:1px solid #fca5a5; padding:2px 8px; border-radius:999px; font-size:0.74rem; font-weight:800;">مرتجع</span>'
              : '<span style="background:#fffbeb; color:#b45309; border:1px solid #fcd34d; padding:2px 8px; border-radius:999px; font-size:0.74rem; font-weight:800;">قيد التحصيل</span>';
          const remVal = roundSupplier2(inst.remaining_amount);
          const remColor = remVal > 0 ? '#b91c1c' : '#059669';
          return `
            <tr>
              <td style="text-align:center; font-weight:800; color:#1e3a8a;">${escapeHtml(inst.check_number || '-')}</td>
              <td style="text-align:center;">${typeBadge}</td>
              <td style="text-align:center; font-weight:700; color:#334155;">${escapeHtml(inst.bank_name || '-')}</td>
              <td style="text-align:center; font-weight:600; white-space:nowrap;">${escapeHtml(inst.due_date || '-')}${inst.day_name ? ` <span style="color:#64748b; font-size:0.76rem;">(${escapeHtml(inst.day_name)})</span>` : ''}</td>
              <td style="text-align:center; font-weight:800; color:#1e293b; direction:ltr;">${formatCurrency(inst.amount)}</td>
              <td style="text-align:center; font-weight:800; color:#0891b2; direction:ltr;">${formatCurrency(inst.paid_amount)}</td>
              <td style="text-align:center; font-weight:900; color:${remColor}; direction:ltr;">${formatCurrency(remVal)}</td>
              <td style="text-align:center;">${statusBadge}</td>
              <td style="text-align:right; color:#475569; font-weight:600;">${escapeHtml(inst.notes || '-')}</td>
            </tr>
          `;
        }).join('');

        if (checksFoot) {
          const sumAmt = roundSupplier2(kpis.instruments_total);
          const sumPaid = roundSupplier2(kpis.instruments_paid);
          const sumRem = roundSupplier2(kpis.instruments_remaining);
          checksFoot.innerHTML = `
            <tr style="background:#fefce8; font-weight:900; border-top:2px solid #fde68a;">
              <td colspan="4" style="text-align:center; color:#78350f;">إجمالي الشيكات والكمبيالات (${instruments.length})</td>
              <td style="text-align:center; color:#1e293b; direction:ltr;">${formatCurrency(sumAmt)}</td>
              <td style="text-align:center; color:#0891b2; direction:ltr;">${formatCurrency(sumPaid)}</td>
              <td style="text-align:center; color:${sumRem > 0 ? '#b91c1c' : '#059669'}; direction:ltr;">${formatCurrency(sumRem)}</td>
              <td colspan="2"></td>
            </tr>
          `;
        }
      }
    }

    // تحديث كروت الـ KPI
    const openingEl = document.getElementById('suppDetailKpiOpening');
    const invEl = document.getElementById('suppDetailKpiInvoices');
    const invCountEl = document.getElementById('suppDetailKpiInvoiceCount');
    const discEl = document.getElementById('suppDetailKpiDiscounts');
    const retEl = document.getElementById('suppDetailKpiReturns');
    const paidEl = document.getElementById('suppDetailKpiPaid');
    const balEl = document.getElementById('suppDetailKpiBalance');
    const rowsCountEl = document.getElementById('suppDetailRowsCount');

    const openingVal = roundSupplier2(kpis.opening_balance);
    const invoicesVal = roundSupplier2(kpis.total_invoices);
    const discountsVal = roundSupplier2(kpis.total_discounts);
    const returnsVal = roundSupplier2(kpis.total_returns);
    const paidVal = roundSupplier2(kpis.total_paid);
    const netVal = roundSupplier2(kpis.net_balance);

    if (openingEl) openingEl.textContent = formatCurrency(openingVal);
    if (invEl) invEl.textContent = formatCurrency(invoicesVal);
    if (invCountEl) invCountEl.textContent = `${Number(kpis.invoice_count || 0)} فواتير مسجلة`;
    if (discEl) discEl.textContent = formatCurrency(discountsVal);
    if (retEl) retEl.textContent = formatCurrency(returnsVal);
    if (paidEl) paidEl.textContent = formatCurrency(paidVal);
    if (balEl) {
      balEl.textContent = formatCurrency(netVal);
      balEl.style.color = netVal > 0 ? '#b91c1c' : (netVal < 0 ? '#059669' : '#475569');
    }
    if (rowsCountEl) rowsCountEl.textContent = `${transactions.length} حركة مسجلة`;

    currentSupplierStatementTxMap.clear();
    tbody.innerHTML = '';
    if (transactions.length === 0) {
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding:1.5rem; color:#94a3b8;">لا توجد أي حركات أو فواتير مسجلة لهذا المورد حتى الآن.</td></tr>';
      return;
    }

    transactions.forEach((tx: any) => {
      if (tx.type === 'invoice' && Number(tx.id) > 0) {
        currentSupplierStatementTxMap.set(Number(tx.id), tx);
      }
      const tr = document.createElement('tr');
      if (tx.type === 'opening') {
        tr.style.background = '#fefce8';
      }

      const txOpening = roundSupplier2(tx.opening_balance);
      const txInvoice = roundSupplier2(tx.invoice_amount);
      const txDiscount = roundSupplier2(tx.discount_amount);
      const txReturn = roundSupplier2(tx.return_amount);
      const txPaid = roundSupplier2(tx.paid_amount);
      const txRunning = roundSupplier2(tx.running_balance);
      const itemsCount = Number(tx.items_count || (Array.isArray(tx.items) ? tx.items.length : 0));
      const totalPieces = Number(tx.total_pieces || 0);

      const openingDisplay = txOpening !== 0
        ? `<span style="font-weight:800; color:#b45309; direction:ltr; display:inline-block;">${formatCurrency(txOpening)}</span>`
        : '<span style="color:#94a3b8;">-</span>';

      const invoiceDisplay = txInvoice > 0
        ? `<span style="font-weight:800; color:#1d4ed8;">${formatCurrency(txInvoice)}</span>`
        : '<span style="color:#94a3b8;">-</span>';

      const invItemsMetaHtml = itemsCount > 0
        ? `<div style="margin-top:3px;"><span style="font-size:0.7rem; font-weight:700; color:#0f766e; background:#f0fdfa; border:1px solid #99f6e4; border-radius:999px; padding:1px 6px; display:inline-block;">${itemsCount} بنود • ${totalPieces} قطعة</span></div>`
        : '';

      const invNumDisplay = tx.invoice_number && tx.invoice_number !== '-'
        ? `${tx.type === 'invoice'
            ? `<button type="button" onclick="openViewSupplierInvoiceModal(${tx.id})" title="اضغط لعرض تفاصيل وبنود الفاتورة" style="border:none; background:#e0f2fe; color:#0369a1; font-weight:800; padding:3px 9px; border-radius:999px; cursor:pointer; font-size:0.78rem;">${escapeHtml(tx.invoice_number)}</button>`
            : `<span class="badge" style="background:#e0f2fe; color:#0369a1; font-weight:700;">${escapeHtml(tx.invoice_number)}</span>`
          }${invItemsMetaHtml}`
        : (itemsCount > 0
            ? `<button type="button" onclick="openViewSupplierInvoiceModal(${tx.id})" title="عرض بنود الفاتورة" style="border:1px solid #99f6e4; background:#f0fdfa; color:#0f766e; font-weight:700; padding:2px 8px; border-radius:999px; cursor:pointer; font-size:0.74rem;">${itemsCount} بنود • ${totalPieces} قطعة</button>`
            : '<span style="color:#94a3b8;">-</span>');

      const discountDisplay = txDiscount > 0
        ? `<span style="font-weight:800; color:#059669;">${formatCurrency(txDiscount)}</span>`
        : '<span style="color:#94a3b8;">-</span>';

      const returnDisplay = txReturn > 0
        ? `<span style="font-weight:800; color:#dc2626;">${formatCurrency(txReturn)}</span>`
        : '<span style="color:#94a3b8;">-</span>';

      const paidDisplay = txPaid > 0
        ? `<span style="font-weight:800; color:#0891b2;">${formatCurrency(txPaid)}</span>`
        : '<span style="color:#94a3b8;">-</span>';

      const runColor = txRunning > 0 ? '#b91c1c' : (txRunning < 0 ? '#059669' : '#475569');

      let actionHtml = '';
      if (tx.can_delete) {
        actionHtml = `<div style="display:inline-flex; align-items:center; justify-content:center; gap:4px;">
          <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:0.75rem; height:26px;" title="عرض تفاصيل وبنود الفاتورة" onclick="openViewSupplierInvoiceModal(${tx.id})">👁️</button>
          <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:0.75rem; height:26px;" title="تعديل الفاتورة وبنودها" onclick="openModalEditSupplierInvoice(${tx.id})">✏️</button>
          <button type="button" class="btn-del-row" title="حذف الفاتورة" onclick="deleteModuleItem('/api/modules/suppliers/invoices/${tx.id}', () => reloadCurrentSupplierStatement())">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        </div>`;
      } else if (tx.type === 'payment' && tx.sheet_date) {
        actionHtml = `<button type="button" class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:0.72rem;" title="فتح دفتر اليومية لهذا التاريخ" onclick="selectHistoryDay('${escapeHtml(tx.sheet_date)}'); switchTab('daily');">اليومية</button>`;
      }

      tr.innerHTML = `
        <td style="text-align:center; font-weight:600; white-space:nowrap;">${escapeHtml(tx.date || '-')}</td>
        <td style="text-align:center;">${openingDisplay}</td>
        <td style="text-align:center;">${invoiceDisplay}</td>
        <td style="text-align:center;">${invNumDisplay}</td>
        <td style="text-align:center;">${discountDisplay}</td>
        <td style="text-align:center;">${returnDisplay}</td>
        <td style="text-align:center;">${paidDisplay}</td>
        <td style="text-align:right; font-weight:600; color:#334155;">${escapeHtml(tx.notes || '-')}</td>
        <td style="text-align:center; font-weight:900; color:${runColor}; direction:ltr;">${formatCurrency(txRunning)}</td>
        <td style="text-align:center;">${actionHtml}</td>
      `;
      tbody.appendChild(tr);
    });

    if (tfoot) {
      const footColor = netVal > 0 ? '#b91c1c' : (netVal < 0 ? '#059669' : '#1e293b');
      tfoot.innerHTML = `
        <tr style="background:#f1f5f9; font-weight:900; border-top:2px solid #cbd5e1;">
          <td style="text-align:center; color:#0f172a;">الإجمالي</td>
          <td style="text-align:center; color:#b45309; direction:ltr;">${formatCurrency(openingVal)}</td>
          <td style="text-align:center; color:#1d4ed8; direction:ltr;">${formatCurrency(invoicesVal)}</td>
          <td style="text-align:center; color:#64748b;">${Number(kpis.invoice_count || 0)} فاتورة</td>
          <td style="text-align:center; color:#059669; direction:ltr;">${formatCurrency(discountsVal)}</td>
          <td style="text-align:center; color:#dc2626; direction:ltr;">${formatCurrency(returnsVal)}</td>
          <td style="text-align:center; color:#0891b2; direction:ltr;">${formatCurrency(paidVal)}</td>
          <td style="text-align:right; color:#334155;">صافي الرصيد المستحق = رصيد مدور + فواتير − خصم − مرتجعات − المسدد</td>
          <td style="text-align:center; color:${footColor}; direction:ltr; font-size:0.98rem;">${formatCurrency(netVal)}</td>
          <td></td>
        </tr>
      `;
    }
  } catch (err) {
    console.error('Error loading supplier statement:', err);
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding:1.5rem; color:#dc2626;">تعذر تحميل كشف الحساب، يرجى المحاولة مجدداً.</td></tr>';
  }
}
(window as any).loadSupplierStatement = loadSupplierStatement;

async function reloadCurrentSupplierStatement() {
  if (activeSupplierStatementId || activeSupplierStatementName) {
    await loadSupplierStatement(activeSupplierStatementId, activeSupplierStatementName);
  }
  try {
    const res = await fetch('/api/modules/suppliers');
    const suppliers = await res.json();
    rawSuppliersData = Array.isArray(suppliers) ? suppliers : [];
    syncSuppliersPageToDailyDropdown(rawSuppliersData);
    populateSuppliersFilterDropdowns(rawSuppliersData);
    renderSuppliersNavTabs(rawSuppliersData);
    applySuppliersFilters();
  } catch (e) {
    console.error('Error refreshing suppliers summary:', e);
  }
}
(window as any).reloadCurrentSupplierStatement = reloadCurrentSupplierStatement;

// =========================================================================
// Supplier Invoice Catalog (الأصناف / وصف الخامة والقماش / الموسم) & Multi-Item Invoice Engine
// =========================================================================
let supplierInvoiceCatalog: { categories: string[]; fabrics: string[]; seasons: string[] } = {
  categories: [],
  fabrics: [],
  seasons: []
};
let supplierInvoiceCatalogLoaded = false;
let editingSupplierInvoiceId: number | null = null;
const currentSupplierStatementTxMap = new Map<number, any>();

function sortArabicCatalogList(list: any): string[] {
  if (!Array.isArray(list)) return [];
  return [...list]
    .map(v => String(v || '').trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, 'ar', { sensitivity: 'base', numeric: true }));
}

async function loadSupplierInvoiceCatalog(force = false) {
  if (supplierInvoiceCatalogLoaded && !force) return supplierInvoiceCatalog;
  try {
    const res = await fetch('/api/modules/suppliers/catalog', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      supplierInvoiceCatalog = {
        categories: sortArabicCatalogList(data?.categories),
        fabrics: sortArabicCatalogList(data?.fabrics),
        seasons: sortArabicCatalogList(data?.seasons)
      };
      supplierInvoiceCatalogLoaded = true;
      refreshOpenInvoiceDropdowns();
      renderSupplierInvoiceCatalogModal();
    }
  } catch (err) {
    console.error('Error loading supplier invoice catalog:', err);
  }
  return supplierInvoiceCatalog;
}
(window as any).loadSupplierInvoiceCatalog = loadSupplierInvoiceCatalog;

function buildCatalogSelectOptionsHtml(list: string[], placeholder: string, selectedValue: string) {
  const cleanSelected = String(selectedValue || '').trim();
  const sortedList = sortArabicCatalogList(list);
  const options: string[] = [`<option value="">${escapeHtml(placeholder)}</option>`];
  let matched = false;
  for (const clean of sortedList) {
    const isSel = cleanSelected !== '' && clean === cleanSelected;
    if (isSel) matched = true;
    options.push(`<option value="${escapeHtml(clean)}"${isSel ? ' selected' : ''}>${escapeHtml(clean)}</option>`);
  }
  if (cleanSelected && !matched) {
    options.push(`<option value="${escapeHtml(cleanSelected)}" selected>${escapeHtml(cleanSelected)}</option>`);
  }
  return options.join('');
}

function refreshOpenInvoiceDropdowns() {
  const tbody = document.getElementById('suppInvItemsBody');
  if (!tbody) return;
  const rows = tbody.querySelectorAll('tr[data-inv-item-row="1"]');
  rows.forEach((tr) => {
    const catSel = tr.querySelector('.supp-inv-item-category') as HTMLSelectElement | null;
    const fabSel = tr.querySelector('.supp-inv-item-fabric') as HTMLSelectElement | null;
    const seaSel = tr.querySelector('.supp-inv-item-season') as HTMLSelectElement | null;
    if (catSel) {
      const val = catSel.value;
      catSel.innerHTML = buildCatalogSelectOptionsHtml(supplierInvoiceCatalog.categories, '-- اختر الصنف --', val);
      catSel.value = val;
    }
    if (fabSel) {
      const val = fabSel.value;
      fabSel.innerHTML = buildCatalogSelectOptionsHtml(supplierInvoiceCatalog.fabrics, '-- اختر الخامة / القماش --', val);
      fabSel.value = val;
    }
    if (seaSel) {
      const val = seaSel.value;
      seaSel.innerHTML = buildCatalogSelectOptionsHtml(supplierInvoiceCatalog.seasons, '-- اختر الموسم --', val);
      seaSel.value = val;
    }
  });
}

function renderSupplierInvoiceCatalogModal() {
  const sections: Array<{
    key: 'categories' | 'fabrics' | 'seasons';
    listId: string;
    countId: string;
    emptyText: string;
  }> = [
    { key: 'categories', listId: 'catalogCategoriesList', countId: 'catalogCategoriesCount', emptyText: 'لا توجد أصناف مضافة بعد' },
    { key: 'fabrics', listId: 'catalogFabricsList', countId: 'catalogFabricsCount', emptyText: 'لا توجد خامات / أقمشة مضافة بعد' },
    { key: 'seasons', listId: 'catalogSeasonsList', countId: 'catalogSeasonsCount', emptyText: 'لا توجد مواسم مضافة بعد' }
  ];

  sections.forEach((sec) => {
    const list = supplierInvoiceCatalog[sec.key] || [];
    const countEl = document.getElementById(sec.countId);
    const listEl = document.getElementById(sec.listId);
    if (countEl) countEl.textContent = String(list.length);
    if (!listEl) return;

    if (list.length === 0) {
      listEl.innerHTML = `<div style="text-align:center; padding:1rem 0.5rem; color:#94a3b8; font-size:0.8rem; font-weight:600;">${sec.emptyText}</div>`;
      return;
    }

    listEl.innerHTML = list.map((val, idx) => `
      <div class="supp-catalog-item">
        <span>${escapeHtml(val)}</span>
        <button type="button" title="حذف من القائمة" onclick="removeSupplierCatalogEntry('${sec.key}', ${idx})">✕</button>
      </div>
    `).join('');
  });
}

async function openModalSupplierInvoiceCatalog() {
  renderSupplierInvoiceCatalogModal();
  openModalSafe('modalSupplierInvoiceCatalog');
  await loadSupplierInvoiceCatalog(true);
  setTimeout(() => {
    const inp = document.getElementById('inputCatalogCategory') as HTMLInputElement | null;
    if (inp) inp.focus();
  }, 50);
}
(window as any).openModalSupplierInvoiceCatalog = openModalSupplierInvoiceCatalog;

async function persistSupplierInvoiceCatalog(nextCatalog: { categories: string[]; fabrics: string[]; seasons: string[] }) {
  const res = await fetch('/api/modules/suppliers/catalog', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(nextCatalog)
  });
  const result = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(result?.error || 'تعذر حفظ القائمة');
  }
  supplierInvoiceCatalog = {
    categories: sortArabicCatalogList(result?.categories ?? nextCatalog.categories),
    fabrics: sortArabicCatalogList(result?.fabrics ?? nextCatalog.fabrics),
    seasons: sortArabicCatalogList(result?.seasons ?? nextCatalog.seasons)
  };
  supplierInvoiceCatalogLoaded = true;
  renderSupplierInvoiceCatalogModal();
  refreshOpenInvoiceDropdowns();
}

(window as any).addSupplierCatalogEntry = async function(kind: 'categories' | 'fabrics' | 'seasons') {
  const inputMap: Record<string, string> = {
    categories: 'inputCatalogCategory',
    fabrics: 'inputCatalogFabric',
    seasons: 'inputCatalogSeason'
  };
  const labelMap: Record<string, string> = {
    categories: 'الصنف',
    fabrics: 'وصف الخامة / القماش',
    seasons: 'الموسم'
  };
  const inputEl = document.getElementById(inputMap[kind]) as HTMLInputElement | null;
  const rawVal = String(inputEl?.value || '').trim().replace(/\s+/g, ' ');
  if (!rawVal) {
    notifyToastSafe(`يرجى كتابة ${labelMap[kind]} أولاً`);
    inputEl?.focus();
    return;
  }

  const currentList = supplierInvoiceCatalog[kind] || [];
  if (currentList.some(v => v.toLowerCase() === rawVal.toLowerCase())) {
    notifyToastSafe(`"${rawVal}" موجود مسبقاً في قائمة ${labelMap[kind]}`);
    inputEl?.select();
    return;
  }

  const nextCatalog = {
    categories: [...supplierInvoiceCatalog.categories],
    fabrics: [...supplierInvoiceCatalog.fabrics],
    seasons: [...supplierInvoiceCatalog.seasons]
  };
  nextCatalog[kind].push(rawVal);

  try {
    await persistSupplierInvoiceCatalog(nextCatalog);
    if (inputEl) {
      inputEl.value = '';
      inputEl.focus();
    }
    notifyToastSafe(`تمت إضافة "${rawVal}" إلى قائمة ${labelMap[kind]}`);
  } catch (err: any) {
    alert(err?.message || 'حدث خطأ أثناء الحفظ');
  }
};

(window as any).removeSupplierCatalogEntry = async function(kind: 'categories' | 'fabrics' | 'seasons', index: number) {
  const nextCatalog = {
    categories: [...supplierInvoiceCatalog.categories],
    fabrics: [...supplierInvoiceCatalog.fabrics],
    seasons: [...supplierInvoiceCatalog.seasons]
  };
  if (index < 0 || index >= nextCatalog[kind].length) return;
  const removed = nextCatalog[kind][index];
  nextCatalog[kind].splice(index, 1);

  try {
    await persistSupplierInvoiceCatalog(nextCatalog);
    notifyToastSafe(`تم حذف "${removed}" من القائمة`);
  } catch (err: any) {
    alert(err?.message || 'حدث خطأ أثناء الحذف');
  }
};

function renumberSupplierInvoiceRows() {
  const tbody = document.getElementById('suppInvItemsBody');
  if (!tbody) return;
  const rows = tbody.querySelectorAll('tr[data-inv-item-row="1"]');
  rows.forEach((tr, idx) => {
    const numCell = tr.querySelector('.supp-inv-row-num');
    if (numCell) numCell.textContent = String(idx + 1);
  });
}

function collectSupplierInvoiceItemsFromForm() {
  const tbody = document.getElementById('suppInvItemsBody');
  const nonEmptyItems: any[] = [];
  let totalPieces = 0;
  let grandTotal = 0;

  if (!tbody) return { nonEmptyItems, totalPieces, grandTotal };

  const rows = tbody.querySelectorAll('tr[data-inv-item-row="1"]');
  rows.forEach((tr) => {
    const item_category = String((tr.querySelector('.supp-inv-item-category') as HTMLSelectElement | null)?.value || '').trim();
    const fabric_description = String((tr.querySelector('.supp-inv-item-fabric') as HTMLSelectElement | null)?.value || '').trim();
    const model_description = String((tr.querySelector('.supp-inv-item-model-desc') as HTMLInputElement | null)?.value || '').trim();
    const model_number = String((tr.querySelector('.supp-inv-item-model-num') as HTMLInputElement | null)?.value || '').trim();
    const season = String((tr.querySelector('.supp-inv-item-season') as HTMLSelectElement | null)?.value || '').trim();
    const qtyVal = Number((tr.querySelector('.supp-inv-item-qty') as HTMLInputElement | null)?.value || 0) || 0;
    const priceVal = Number((tr.querySelector('.supp-inv-item-price') as HTMLInputElement | null)?.value || 0) || 0;
    const lineTotal = roundSupplier2(Math.max(0, qtyVal) * Math.max(0, priceVal));

    const totalCell = tr.querySelector('.supp-inv-item-total');
    if (totalCell) totalCell.textContent = formatCurrency(lineTotal);

    const hasAnyData = Boolean(item_category || fabric_description || model_description || model_number || season || qtyVal > 0 || priceVal > 0);
    if (hasAnyData) {
      nonEmptyItems.push({
        item_category,
        fabric_description,
        model_description,
        model_number,
        season,
        quantity: Math.round(Math.max(0, qtyVal) * 100) / 100,
        unit_price: roundSupplier2(Math.max(0, priceVal)),
        line_total: lineTotal
      });
      totalPieces = Math.round((totalPieces + Math.max(0, qtyVal)) * 100) / 100;
      grandTotal = roundSupplier2(grandTotal + lineTotal);
    }
  });

  return { nonEmptyItems, totalPieces, grandTotal };
}

function recalcSupplierInvoiceItems(preserveManualAmountIfEmpty = false) {
  const { nonEmptyItems, totalPieces, grandTotal } = collectSupplierInvoiceItemsFromForm();

  const piecesEl = document.getElementById('suppInvTotalPieces');
  const grandEl = document.getElementById('suppInvItemsGrandTotal');
  const pillEl = document.getElementById('suppInvItemsSummaryPill');
  const invAmtInput = document.getElementById('suppInvAmount') as HTMLInputElement | null;
  const hintEl = document.getElementById('suppInvAmountModeHint');

  if (piecesEl) piecesEl.textContent = String(totalPieces);
  if (grandEl) grandEl.textContent = formatCurrency(grandTotal);
  if (pillEl) pillEl.textContent = `${nonEmptyItems.length} بنود • ${totalPieces} قطعة`;

  if (invAmtInput) {
    if (nonEmptyItems.length > 0) {
      invAmtInput.value = grandTotal.toFixed(2);
      invAmtInput.readOnly = true;
      invAmtInput.dataset.autoFromItems = '1';
      invAmtInput.style.background = '#eff6ff';
      if (hintEl) hintEl.textContent = '(محسوبة تلقائياً من مجموع البنود)';
    } else {
      const wasAuto = invAmtInput.dataset.autoFromItems === '1';
      invAmtInput.readOnly = false;
      invAmtInput.dataset.autoFromItems = '0';
      invAmtInput.style.background = '#ffffff';
      if (wasAuto && !preserveManualAmountIfEmpty) {
        invAmtInput.value = '0';
      }
      if (hintEl) hintEl.textContent = '(أو أدخل يدوياً إذا كانت حركة بدون بنود)';
    }
  }

  updateSupplierInvoiceNetPreview();
}
(window as any).recalcSupplierInvoiceItems = recalcSupplierInvoiceItems;

function addSupplierInvoiceItemRow(initial?: any, shouldFocus = false) {
  const tbody = document.getElementById('suppInvItemsBody');
  if (!tbody) return;

  const catVal = String(initial?.item_category || '').trim();
  const fabVal = String(initial?.fabric_description || '').trim();
  const modDescVal = String(initial?.model_description || '').trim();
  const modNumVal = String(initial?.model_number || '').trim();
  const seaVal = String(initial?.season || '').trim();
  const qtyVal = initial && initial.quantity !== undefined && initial.quantity !== null && Number(initial.quantity) !== 0
    ? String(initial.quantity)
    : '';
  const priceVal = initial && initial.unit_price !== undefined && initial.unit_price !== null && Number(initial.unit_price) !== 0
    ? String(initial.unit_price)
    : '';
  const lineTotal = roundSupplier2((Number(qtyVal) || 0) * (Number(priceVal) || 0));

  const tr = document.createElement('tr');
  tr.dataset.invItemRow = '1';
  tr.innerHTML = `
    <td class="supp-inv-row-num" style="text-align:center; font-weight:800; color:#64748b;">1</td>
    <td>
      <select class="form-input supp-inv-item-category" onchange="recalcSupplierInvoiceItems()">
        ${buildCatalogSelectOptionsHtml(supplierInvoiceCatalog.categories, '-- اختر الصنف --', catVal)}
      </select>
    </td>
    <td>
      <select class="form-input supp-inv-item-fabric" onchange="recalcSupplierInvoiceItems()">
        ${buildCatalogSelectOptionsHtml(supplierInvoiceCatalog.fabrics, '-- اختر الخامة / القماش --', fabVal)}
      </select>
    </td>
    <td>
      <input type="text" class="form-input supp-inv-item-model-desc" placeholder="وصف الموديل..." value="${escapeHtml(modDescVal)}" oninput="recalcSupplierInvoiceItems()">
    </td>
    <td>
      <input type="text" class="form-input supp-inv-item-model-num" placeholder="رقم الموديل" value="${escapeHtml(modNumVal)}" oninput="recalcSupplierInvoiceItems()">
    </td>
    <td>
      <select class="form-input supp-inv-item-season" onchange="recalcSupplierInvoiceItems()">
        ${buildCatalogSelectOptionsHtml(supplierInvoiceCatalog.seasons, '-- اختر الموسم --', seaVal)}
      </select>
    </td>
    <td>
      <input type="number" min="0" step="any" class="form-input supp-inv-item-qty" placeholder="0" value="${escapeHtml(qtyVal)}" style="text-align:center; direction:ltr; font-weight:700;" oninput="recalcSupplierInvoiceItems()">
    </td>
    <td>
      <input type="number" min="0" step="any" class="form-input supp-inv-item-price" placeholder="0.00" value="${escapeHtml(priceVal)}" style="text-align:center; direction:ltr; font-weight:700;" oninput="recalcSupplierInvoiceItems()">
    </td>
    <td class="supp-inv-item-total" style="text-align:center; font-weight:800; color:#1e3a8a; direction:ltr; background:#f8fafc;">${formatCurrency(lineTotal)}</td>
    <td style="text-align:center;">
      <button type="button" class="btn-del-row" title="حذف البند" onclick="removeSupplierInvoiceItemRow(this)">✕</button>
    </td>
  `;
  tbody.appendChild(tr);
  renumberSupplierInvoiceRows();
  recalcSupplierInvoiceItems(true);

  if (shouldFocus) {
    const firstSelect = tr.querySelector('.supp-inv-item-category') as HTMLElement | null;
    if (firstSelect) firstSelect.focus();
  }
}
(window as any).addSupplierInvoiceItemRow = () => addSupplierInvoiceItemRow(undefined, true);

function removeSupplierInvoiceItemRow(btn: HTMLElement) {
  const tr = btn?.closest('tr');
  if (tr) tr.remove();
  renumberSupplierInvoiceRows();
  recalcSupplierInvoiceItems();
}
(window as any).removeSupplierInvoiceItemRow = removeSupplierInvoiceItemRow;

function updateSupplierInvoiceNetPreview() {
  const inv = Number((document.getElementById('suppInvAmount') as HTMLInputElement)?.value || 0) || 0;
  const disc = Number((document.getElementById('suppInvDiscount') as HTMLInputElement)?.value || 0) || 0;
  const ret = Number((document.getElementById('suppInvReturn') as HTMLInputElement)?.value || 0) || 0;
  const paid = Number((document.getElementById('suppInvPaid') as HTMLInputElement)?.value || 0) || 0;
  const net = roundSupplier2(inv - disc - ret - paid);
  const previewEl = document.getElementById('suppInvNetPreview');
  if (previewEl) {
    previewEl.textContent = (net > 0 ? '+' : '') + formatCurrency(net);
    previewEl.style.color = net > 0 ? '#b91c1c' : (net < 0 ? '#059669' : '#475569');
  }
}
(window as any).updateSupplierInvoiceNetPreview = updateSupplierInvoiceNetPreview;

async function openModalAddSupplierInvoice(editInvoice?: any) {
  if (!activeSupplierStatementName && !activeSupplierStatementId && !editInvoice) {
    alert('يرجى اختيار مورد أولاً لفتح كشف حسابه وإضافة الفاتورة.');
    return;
  }

  await loadSupplierInvoiceCatalog();

  const form = document.getElementById('formAddSupplierInvoice') as HTMLFormElement | null;
  if (form) form.reset();

  const formIdInput = document.getElementById('suppInvFormId') as HTMLInputElement | null;
  const idInput = document.getElementById('suppInvFormSupplierId') as HTMLInputElement | null;
  const nameInput = document.getElementById('suppInvFormSupplierName') as HTMLInputElement | null;
  const dateInput = document.getElementById('suppInvDate') as HTMLInputElement | null;
  const numInput = document.getElementById('suppInvNumber') as HTMLInputElement | null;
  const notesInput = document.getElementById('suppInvNotes') as HTMLInputElement | null;
  const invAmtInput = document.getElementById('suppInvAmount') as HTMLInputElement | null;
  const discInput = document.getElementById('suppInvDiscount') as HTMLInputElement | null;
  const retInput = document.getElementById('suppInvReturn') as HTMLInputElement | null;
  const paidInput = document.getElementById('suppInvPaid') as HTMLInputElement | null;
  const titleEl = document.getElementById('modalAddSupplierInvoiceTitle');
  const submitBtn = document.getElementById('btnSubmitSupplierInvoice') as HTMLButtonElement | null;
  const itemsBody = document.getElementById('suppInvItemsBody');

  if (itemsBody) itemsBody.innerHTML = '';

  const isEdit = Boolean(editInvoice && Number(editInvoice.id) > 0);
  editingSupplierInvoiceId = isEdit ? Number(editInvoice.id) : null;

  const targetSupplierId = isEdit ? (editInvoice.supplier_id || activeSupplierStatementId) : activeSupplierStatementId;
  const targetSupplierName = isEdit ? (editInvoice.supplier_name || activeSupplierStatementName) : activeSupplierStatementName;

  if (formIdInput) formIdInput.value = isEdit ? String(editInvoice.id) : '';
  if (idInput) idInput.value = targetSupplierId ? String(targetSupplierId) : '';
  if (nameInput) nameInput.value = targetSupplierName || '';
  if (dateInput) dateInput.value = isEdit ? (editInvoice.invoice_date || editInvoice.date || formatLocalDateSafe(new Date())) : formatLocalDateSafe(new Date());
  if (numInput) numInput.value = isEdit ? (editInvoice.invoice_number === '-' ? '' : (editInvoice.invoice_number || '')) : '';
  if (notesInput) notesInput.value = isEdit ? (editInvoice.notes || '') : '';
  if (invAmtInput) {
    invAmtInput.readOnly = false;
    invAmtInput.dataset.autoFromItems = '0';
    invAmtInput.value = isEdit ? String(roundSupplier2(editInvoice.invoice_amount)) : '0';
  }
  if (discInput) discInput.value = isEdit ? String(roundSupplier2(editInvoice.discount_amount)) : '0';
  if (retInput) retInput.value = isEdit ? String(roundSupplier2(editInvoice.return_amount)) : '0';
  if (paidInput) paidInput.value = isEdit ? String(roundSupplier2(editInvoice.paid_amount)) : '0';

  if (titleEl) {
    titleEl.textContent = isEdit
      ? `✏️ تعديل فاتورة / حركة المورد (${targetSupplierName})`
      : `+ إضافة فاتورة / حركة للمورد (${targetSupplierName})`;
  }
  if (submitBtn) {
    submitBtn.textContent = isEdit ? '💾 حفظ التعديلات على الفاتورة' : '💾 حفظ الفاتورة وترحيلها لحساب التاجر';
  }

  if (isEdit && Array.isArray(editInvoice.items) && editInvoice.items.length > 0) {
    editInvoice.items.forEach((it: any) => addSupplierInvoiceItemRow(it, false));
  } else {
    addSupplierInvoiceItemRow(undefined, false);
  }

  recalcSupplierInvoiceItems(true);
  openModalSafe('modalAddSupplierInvoice');

  setTimeout(() => {
    if (numInput) numInput.focus();
  }, 50);
}
(window as any).openModalAddSupplierInvoice = () => openModalAddSupplierInvoice(undefined);

async function openModalEditSupplierInvoice(invoiceId: number) {
  try {
    let inv = currentSupplierStatementTxMap.get(Number(invoiceId));
    const res = await fetch(`/api/modules/suppliers/invoices/${Number(invoiceId)}`, { cache: 'no-store' });
    if (res.ok) {
      inv = await res.json();
    }
    if (!inv) {
      alert('تعذر العثور على بيانات الفاتورة.');
      return;
    }
    closeModalSafe('modalViewSupplierInvoiceItems');
    await openModalAddSupplierInvoice(inv);
  } catch (err) {
    console.error('Error opening edit invoice modal:', err);
    alert('تعذر تحميل بيانات الفاتورة للتعديل');
  }
}
(window as any).openModalEditSupplierInvoice = openModalEditSupplierInvoice;

async function openViewSupplierInvoiceModal(invoiceId: number) {
  const bodyEl = document.getElementById('viewSuppInvBody');
  const titleEl = document.getElementById('viewSuppInvTitle');
  const editBtn = document.getElementById('btnEditFromViewSuppInv') as HTMLButtonElement | null;
  if (!bodyEl) return;

  bodyEl.innerHTML = '<div style="text-align:center; padding:2rem; color:#64748b;">جاري تحميل تفاصيل وبنود الفاتورة...</div>';
  openModalSafe('modalViewSupplierInvoiceItems');

  try {
    let inv = currentSupplierStatementTxMap.get(Number(invoiceId));
    const res = await fetch(`/api/modules/suppliers/invoices/${Number(invoiceId)}`, { cache: 'no-store' });
    if (res.ok) {
      inv = await res.json();
    }
    if (!inv) {
      bodyEl.innerHTML = '<div style="text-align:center; padding:2rem; color:#dc2626;">تعذر العثور على الفاتورة.</div>';
      return;
    }

    const invNum = inv.invoice_number && inv.invoice_number !== '-' ? inv.invoice_number : 'بدون رقم';
    const invDate = inv.invoice_date || inv.date || '-';
    const items = Array.isArray(inv.items) ? inv.items : [];
    const totalPieces = Math.round(items.reduce((s: number, it: any) => s + (Number(it.quantity) || 0), 0) * 100) / 100;
    const itemsSum = roundSupplier2(items.reduce((s: number, it: any) => s + roundSupplier2(it.line_total), 0));

    if (titleEl) {
      titleEl.textContent = `📋 فاتورة رقم (${invNum}) — ${inv.supplier_name || activeSupplierStatementName || ''}`;
    }
    if (editBtn) {
      editBtn.onclick = () => openModalEditSupplierInvoice(Number(inv.id));
    }

    const itemsRowsHtml = items.length > 0
      ? items.map((it: any, i: number) => `
          <tr>
            <td style="text-align:center; font-weight:700; color:#64748b;">${i + 1}</td>
            <td style="text-align:center; font-weight:700; color:#1e3a8a;">${escapeHtml(it.item_category || '-')}</td>
            <td style="text-align:center; color:#334155;">${escapeHtml(it.fabric_description || '-')}</td>
            <td style="text-align:right; color:#1e293b; font-weight:600;">${escapeHtml(it.model_description || '-')}</td>
            <td style="text-align:center; font-weight:700; color:#0f766e;">${escapeHtml(it.model_number || '-')}</td>
            <td style="text-align:center; color:#92400e; font-weight:600;">${escapeHtml(it.season || '-')}</td>
            <td style="text-align:center; font-weight:800; color:#b45309; direction:ltr;">${Number(it.quantity || 0)}</td>
            <td style="text-align:center; font-weight:700; color:#334155; direction:ltr;">${formatCurrency(it.unit_price)}</td>
            <td style="text-align:center; font-weight:900; color:#1e3a8a; background:#eff6ff; direction:ltr;">${formatCurrency(it.line_total)}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="9" style="text-align:center; padding:1.5rem; color:#94a3b8;">لا توجد بنود تفصيلية مسجلة لهذه الحركة (حركة مالية مباشرة).</td></tr>';

    bodyEl.innerHTML = `
      <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap:0.65rem; margin-bottom:0.9rem;">
        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.55rem 0.75rem;">
          <div style="font-size:0.75rem; color:#64748b; font-weight:700;">رقم الفاتورة</div>
          <div style="font-size:0.98rem; font-weight:900; color:#0369a1;">${escapeHtml(invNum)}</div>
        </div>
        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.55rem 0.75rem;">
          <div style="font-size:0.75rem; color:#64748b; font-weight:700;">التاريخ</div>
          <div style="font-size:0.95rem; font-weight:800; color:#1e293b;">${escapeHtml(invDate)}</div>
        </div>
        <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:0.55rem 0.75rem;">
          <div style="font-size:0.75rem; color:#1d4ed8; font-weight:700;">القيمة الإجمالية للفاتورة</div>
          <div style="font-size:1.05rem; font-weight:900; color:#1e3a8a; direction:ltr; text-align:right;">${formatCurrency(inv.invoice_amount)}</div>
        </div>
        <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:0.55rem 0.75rem;">
          <div style="font-size:0.75rem; color:#15803d; font-weight:700;">الخصم / المرتجع / المسدد</div>
          <div style="font-size:0.84rem; font-weight:800; color:#166534;">خصم: ${formatCurrency(inv.discount_amount)} • مرتجع: ${formatCurrency(inv.return_amount)} • مسدد: ${formatCurrency(inv.paid_amount)}</div>
        </div>
      </div>
      ${inv.notes ? `<div style="margin-bottom:0.85rem; padding:0.5rem 0.75rem; background:#fffbeb; border:1px solid #fde68a; border-radius:8px; font-size:0.84rem; font-weight:700; color:#78350f;">📝 ملاحظات: ${escapeHtml(inv.notes)}</div>` : ''}
      <div class="table-responsive" style="border:1px solid #cbd5e1; border-radius:8px; overflow:auto;">
        <table class="custom-table" style="margin:0; min-width:840px;">
          <thead>
            <tr>
              <th style="width:40px; text-align:center;">#</th>
              <th style="text-align:center;">1- الصنف</th>
              <th style="text-align:center;">2- وصف الخامة / القماش</th>
              <th style="text-align:center;">3- وصف الموديل</th>
              <th style="text-align:center;">4- رقم الموديل</th>
              <th style="text-align:center;">5- الموسم</th>
              <th style="text-align:center;">6- العدد / قطعة</th>
              <th style="text-align:center;">7- السعر الإفرادي</th>
              <th style="text-align:center;">8- الإجمالي</th>
            </tr>
          </thead>
          <tbody>${itemsRowsHtml}</tbody>
          ${items.length > 0 ? `
            <tfoot>
              <tr style="background:#f1f5f9; font-weight:900; border-top:2px solid #cbd5e1;">
                <td colspan="6" style="text-align:right; color:#1e293b;">الإجمالي (${items.length} بنود)</td>
                <td style="text-align:center; color:#b45309; direction:ltr;">${totalPieces}</td>
                <td style="text-align:center; color:#64748b;">—</td>
                <td style="text-align:center; color:#1e3a8a; background:#dbeafe; font-size:0.96rem; direction:ltr;">${formatCurrency(itemsSum)}</td>
              </tr>
            </tfoot>
          ` : ''}
        </table>
      </div>
    `;
  } catch (err) {
    console.error('Error viewing supplier invoice:', err);
    bodyEl.innerHTML = '<div style="text-align:center; padding:2rem; color:#dc2626;">تعذر تحميل تفاصيل الفاتورة.</div>';
  }
}
(window as any).openViewSupplierInvoiceModal = openViewSupplierInvoiceModal;

(window as any).submitAddSupplierInvoice = async function(e: any) {
  e.preventDefault();
  const form = document.getElementById('formAddSupplierInvoice') as HTMLFormElement | null;
  if (!form) return;

  const submitBtn = document.getElementById('btnSubmitSupplierInvoice') as HTMLButtonElement | null;
  const formData = new FormData(form);
  const data: any = Object.fromEntries(formData.entries());

  if (!data.supplier_id && activeSupplierStatementId) {
    data.supplier_id = String(activeSupplierStatementId);
  }
  if (!data.supplier_name && activeSupplierStatementName) {
    data.supplier_name = activeSupplierStatementName;
  }

  const { nonEmptyItems, grandTotal } = collectSupplierInvoiceItemsFromForm();
  data.items = nonEmptyItems;
  if (nonEmptyItems.length > 0) {
    data.invoice_amount = grandTotal;
  }

  const invAmt = Number(data.invoice_amount || 0);
  const discAmt = Number(data.discount_amount || 0);
  const retAmt = Number(data.return_amount || 0);
  const paidAmt = Number(data.paid_amount || 0);

  if ([invAmt, discAmt, retAmt, paidAmt].some(v => Number.isNaN(v) || v < 0)) {
    alert('يرجى إدخال قيم مالية صحيحة غير سالبة.');
    return;
  }
  if (invAmt === 0 && discAmt === 0 && retAmt === 0 && paidAmt === 0) {
    alert('يرجى إدخال بنود الفاتورة (العدد والسعر الإفرادي) أو قيمة واحدة على الأقل (قيمة الفاتورة، الخصم، المرتجعات، أو المبلغ المسدد).');
    return;
  }

  const isEdit = Boolean(editingSupplierInvoiceId && editingSupplierInvoiceId > 0);
  const endpoint = isEdit
    ? `/api/modules/suppliers/invoices/${editingSupplierInvoiceId}`
    : '/api/modules/suppliers/invoices';
  const method = isEdit ? 'PUT' : 'POST';

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'جاري الحفظ...';
  }

  try {
    const res = await fetch(endpoint, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const result = await res.json().catch(() => ({}));
    if (res.ok) {
      form.reset();
      editingSupplierInvoiceId = null;
      closeModalSafe('modalAddSupplierInvoice');
      notifyToastSafe(isEdit ? 'تم تحديث الفاتورة وبنودها بنجاح' : 'تمت إضافة الفاتورة وترحيل قيمتها الإجمالية إلى حساب التاجر بنجاح');
      await reloadCurrentSupplierStatement();
      const goodsCostEl = document.getElementById('tabGoodsCostView');
      if (goodsCostEl && goodsCostEl.style.display !== 'none' && typeof (window as any).loadGoodsCostReport === 'function') {
        (window as any).loadGoodsCostReport();
      }
    } else {
      alert(result.error || 'حدث خطأ أثناء حفظ الفاتورة');
    }
  } catch (err) {
    console.error('Error saving supplier invoice:', err);
    alert('حدث خطأ أثناء حفظ الفاتورة');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = isEdit ? '💾 حفظ التعديلات على الفاتورة' : '💾 حفظ الفاتورة وترحيلها لحساب التاجر';
    }
  }
};

// 4. Employees Module
let currentEmployeesList: any[] = [];
let currentEmployeeAllTransactions: any[] = [];
let currentEmployeeDetailTransactions: any[] = [];
let editingEmployeeId: number | null = null;
let activeEmployeeDetailId: any = null;
let pendingEmployeeFormFiles: Array<{ file_name: string; mime_type: string; file_size: number; file_data: string }> = [];
let existingEmployeeFormFiles: any[] = [];
let currentEmployeeLeavesList: any[] = [];
let currentEmployeeLeavesMeta: any = null;
let currentEmployeeAttendanceList: any[] = [];

function formatEmployeeFileSize(bytes: number): string {
  const b = Number(bytes || 0);
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / (1024 * 1024)).toFixed(2) + ' MB';
}

function getEmployeeFileIcon(mimeType: string, fileName: string): string {
  const m = String(mimeType || '').toLowerCase();
  const n = String(fileName || '').toLowerCase();
  if (m.startsWith('image/') || /\.(png|jpg|jpeg|webp|gif|bmp)$/i.test(n)) return '🖼️';
  if (m.includes('pdf') || n.endsWith('.pdf')) return '📕';
  if (m.includes('word') || /\.(doc|docx)$/i.test(n)) return '📝';
  if (m.includes('sheet') || m.includes('excel') || /\.(xls|xlsx|csv)$/i.test(n)) return '📊';
  return '📎';
}

function readEmployeeFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة الملف: ' + file.name));
    reader.readAsDataURL(file);
  });
}

function renderEmpFormFilesList() {
  const container = document.getElementById('empFormFilesList');
  if (!container) return;
  if (existingEmployeeFormFiles.length === 0 && pendingEmployeeFormFiles.length === 0) {
    container.innerHTML = '<div style="font-size:0.8rem; color:#94a3b8; padding:0.25rem 0;">لم يتم اختيار أي ملفات بعد.</div>';
    return;
  }

  let html = '';
  existingEmployeeFormFiles.forEach((f: any) => {
    const icon = getEmployeeFileIcon(f.mime_type, f.file_name);
    html += `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:0.5rem; background:#ffffff; border:1px solid #cbd5e1; border-radius:6px; padding:0.4rem 0.65rem;">
        <div style="display:flex; align-items:center; gap:0.45rem; min-width:0; flex:1;">
          <span>${icon}</span>
          <span style="font-weight:700; color:#1e293b; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(f.file_name)}">${escapeHtml(f.file_name)}</span>
          <span style="font-size:0.75rem; color:#64748b; white-space:nowrap;">(${formatEmployeeFileSize(f.file_size)})</span>
          <span style="font-size:0.72rem; background:#dcfce7; color:#166534; padding:1px 6px; border-radius:999px; font-weight:700;">محفوظ</span>
        </div>
        <div style="display:flex; align-items:center; gap:0.3rem; flex-shrink:0;">
          <a href="/api/modules/employee-files/${f.id}/raw" target="_blank" rel="noopener" class="btn btn-secondary btn-sm" style="padding:2px 8px; font-size:0.75rem; text-decoration:none;">عرض</a>
          <a href="/api/modules/employee-files/${f.id}/raw?download=1" class="btn btn-secondary btn-sm" style="padding:2px 8px; font-size:0.75rem; text-decoration:none;">تحميل</a>
          <button type="button" class="btn-del-row" title="حذف الملف" onclick="deleteSavedEmployeeFile(${f.id}, true)">✕</button>
        </div>
      </div>
    `;
  });

  pendingEmployeeFormFiles.forEach((f, idx) => {
    const icon = getEmployeeFileIcon(f.mime_type, f.file_name);
    html += `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:0.5rem; background:#eff6ff; border:1px solid #bfdbfe; border-radius:6px; padding:0.4rem 0.65rem;">
        <div style="display:flex; align-items:center; gap:0.45rem; min-width:0; flex:1;">
          <span>${icon}</span>
          <span style="font-weight:700; color:#1e3a5f; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(f.file_name)}">${escapeHtml(f.file_name)}</span>
          <span style="font-size:0.75rem; color:#475569; white-space:nowrap;">(${formatEmployeeFileSize(f.file_size)})</span>
          <span style="font-size:0.72rem; background:#dbeafe; color:#1d4ed8; padding:1px 6px; border-radius:999px; font-weight:700;">جديد</span>
        </div>
        <button type="button" class="btn-del-row" title="إزالة الملف قبل الحفظ" onclick="removePendingEmpFormFile(${idx})">✕</button>
      </div>
    `;
  });

  container.innerHTML = html;
}

async function handleEmpFormFilesSelected(event: any) {
  const input = event?.target as HTMLInputElement | null;
  const files = input?.files ? Array.from(input.files) : [];
  if (files.length === 0) return;

  const MAX_SIZE = 15 * 1024 * 1024;
  for (const file of files) {
    if (file.size > MAX_SIZE) {
      alert(`الملف "${file.name}" أكبر من الحد الأقصى المسموح (15 MB).`);
      continue;
    }
    try {
      const dataUrl = await readEmployeeFileAsDataURL(file);
      pendingEmployeeFormFiles.push({
        file_name: file.name,
        mime_type: file.type || 'application/octet-stream',
        file_size: file.size,
        file_data: dataUrl
      });
    } catch (err) {
      console.error(err);
      alert('تعذر قراءة الملف: ' + file.name);
    }
  }
  if (input) input.value = '';
  renderEmpFormFilesList();
}
(window as any).handleEmpFormFilesSelected = handleEmpFormFilesSelected;

function removePendingEmpFormFile(idx: number) {
  pendingEmployeeFormFiles.splice(idx, 1);
  renderEmpFormFilesList();
}
(window as any).removePendingEmpFormFile = removePendingEmpFormFile;

async function deleteSavedEmployeeFile(fileId: number, fromModal: boolean = false) {
  if (!confirm('هل أنت متأكد من حذف هذا الملف الخاص بالموظف؟')) return;
  try {
    const res = await fetch('/api/modules/employee-files/' + fileId, { method: 'DELETE' });
    if (!res.ok) throw new Error('تعذر حذف الملف');
    existingEmployeeFormFiles = existingEmployeeFormFiles.filter((f: any) => Number(f.id) !== Number(fileId));
    if (fromModal) renderEmpFormFilesList();
    if (activeEmployeeDetailId) {
      await loadEmployeeDetailFiles(activeEmployeeDetailId);
    }
    await loadEmployeesTab(true);
    notifyToastSafe('تم حذف الملف بنجاح');
  } catch (err) {
    console.error(err);
    alert('حدث خطأ أثناء حذف الملف');
  }
}
(window as any).deleteSavedEmployeeFile = deleteSavedEmployeeFile;

async function loadEmployeeDetailFiles(empId: any) {
  const container = document.getElementById('empDetailFilesContainer');
  const countEl = document.getElementById('empDetFilesCount');
  if (!container) return;
  container.innerHTML = '<div style="text-align:center; color:#64748b; padding:0.75rem;">جاري تحميل ملفات الموظف...</div>';

  try {
    const res = await fetch('/api/modules/employees/' + empId + '/files');
    const files = await res.json();
    const list = Array.isArray(files) ? files : [];
    if (countEl) countEl.textContent = list.length + ' ملف';

    if (list.length === 0) {
      container.innerHTML = '<div style="text-align:center; color:#94a3b8; padding:0.75rem;">لا توجد ملفات مرفقة لهذا الموظف حالياً. اضغط على (+ إضافة ملفات) لرفع ملف أو أكثر.</div>';
      return;
    }

    let html = '<div style="display:flex; flex-direction:column; gap:0.45rem;">';
    list.forEach((f: any) => {
      const icon = getEmployeeFileIcon(f.mime_type, f.file_name);
      const dateLabel = f.created_at ? String(f.created_at).slice(0, 10) : '';
      html += `
        <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:0.5rem; background:#f8fafc; border:1px solid #d5dde7; border-radius:8px; padding:0.5rem 0.8rem;">
          <div style="display:flex; align-items:center; gap:0.5rem; min-width:0; flex:1;">
            <span style="font-size:1.1rem;">${icon}</span>
            <div style="min-width:0;">
              <div style="font-weight:700; color:#152b47; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(f.file_name)}</div>
              <div style="font-size:0.78rem; color:#64748b;">الحجم: ${formatEmployeeFileSize(f.file_size)}${dateLabel ? ' | تاريخ الرفع: ' + escapeHtml(dateLabel) : ''}</div>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:0.35rem; flex-shrink:0;">
            <a href="/api/modules/employee-files/${f.id}/raw" target="_blank" rel="noopener" class="btn btn-secondary btn-sm" style="text-decoration:none;">👁️ عرض</a>
            <a href="/api/modules/employee-files/${f.id}/raw?download=1" class="btn btn-secondary btn-sm" style="text-decoration:none;">⬇️ تحميل</a>
            <button type="button" class="btn btn-danger btn-sm" onclick="deleteSavedEmployeeFile(${f.id}, false)">🗑️ حذف</button>
          </div>
        </div>
      `;
    });
    html += '</div>';
    container.innerHTML = html;
  } catch (err) {
    console.error('Error loading employee files:', err);
    container.innerHTML = '<div style="text-align:center; color:#dc2626; padding:0.75rem;">تعذر تحميل ملفات الموظف</div>';
  }
}
(window as any).loadEmployeeDetailFiles = loadEmployeeDetailFiles;

async function handleEmpDetailDirectFilesUpload(event: any) {
  const input = event?.target as HTMLInputElement | null;
  const files = input?.files ? Array.from(input.files) : [];
  if (!activeEmployeeDetailId || files.length === 0) return;

  const MAX_SIZE = 15 * 1024 * 1024;
  const payloadFiles: Array<{ file_name: string; mime_type: string; file_size: number; file_data: string }> = [];
  for (const file of files) {
    if (file.size > MAX_SIZE) {
      alert(`الملف "${file.name}" أكبر من الحد الأقصى المسموح (15 MB).`);
      continue;
    }
    try {
      const dataUrl = await readEmployeeFileAsDataURL(file);
      payloadFiles.push({
        file_name: file.name,
        mime_type: file.type || 'application/octet-stream',
        file_size: file.size,
        file_data: dataUrl
      });
    } catch (err) {
      console.error(err);
    }
  }
  if (input) input.value = '';
  if (payloadFiles.length === 0) return;

  try {
    const res = await fetch('/api/modules/employees/' + activeEmployeeDetailId + '/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: payloadFiles })
    });
    if (!res.ok) throw new Error('تعذر رفع الملفات');
    notifyToastSafe(`تم رفع ${payloadFiles.length} ملف بنجاح!`);
    // فتح تبويب معلومات الموظف تلقائياً بعد الرفع ليظهر الملف المضاف
    const infoCard = document.getElementById('empDetailCardInfo');
    const infoToggleBtn = document.getElementById('btnToggleEmpInfoCard');
    if (infoCard && infoCard.classList.contains('emp-card-collapsed')) {
      infoCard.classList.remove('emp-card-collapsed');
      if (infoToggleBtn) infoToggleBtn.textContent = '− إخفاء الجدول';
    }
    await loadEmployeeDetailFiles(activeEmployeeDetailId);
    await loadEmployeesTab(true);
  } catch (err) {
    console.error(err);
    alert('حدث خطأ أثناء رفع الملفات');
  }
}
(window as any).handleEmpDetailDirectFilesUpload = handleEmpDetailDirectFilesUpload;

function syncEmployeesPageToDailyDropdown(employeesList: any[]) {
  try {
    const sorted = (Array.isArray(employeesList) ? [...employeesList] : []).sort((a, b) => {
      const aId = String(a?.employee_id || '').trim();
      const bId = String(b?.employee_id || '').trim();
      if (!aId && !bId) return 0;
      if (!aId) return 1;
      if (!bId) return -1;
      return aId.localeCompare(bId, undefined, { numeric: true, sensitivity: 'base' });
    });
    const records = sorted
      .map(e => ({
        name: String(e?.name || '').trim(),
        employee_id: String(e?.employee_id || '').trim(),
        employment_status: String(e?.employment_status || '').trim() === 'منقطع عن العمل' ? 'منقطع عن العمل' : 'على رأس عمله'
      }))
      .filter(r => r.name || r.employee_id);
    const activeRecords = records.filter(r => r.employment_status !== 'منقطع عن العمل');
    const names = records.map(r => r.name).filter(Boolean);
    (window as any).erpEmployeesPageNames = names;
    (window as any).erpEmployeesPageRecords = records;
    (window as any).erpActiveEmployeeRecords = activeRecords;
    localStorage.setItem(branchStorageKey('erp_employees_page_names_v1'), JSON.stringify(names));
    localStorage.setItem(branchStorageKey('erp_employees_page_records_v1'), JSON.stringify(records));
    localStorage.setItem(branchStorageKey('erp_active_employee_records_v1'), JSON.stringify(activeRecords));
    if (typeof (window as any).renderEmployeeAdvancesTable === 'function') {
      (window as any).renderEmployeeAdvancesTable();
    }
    if (typeof (window as any).renderEmployeeSalesTable === 'function') {
      (window as any).renderEmployeeSalesTable();
    }
  } catch (e) {}
}
(window as any).syncEmployeesPageToDailyDropdown = syncEmployeesPageToDailyDropdown;

// جلب أسماء الموظفين من صفحة الموظفون عند بدء التشغيل لربطها بدفتر اليومية
fetch('/api/modules/employees', { cache: 'no-store' })
  .then(r => r.ok ? r.json() : null)
  .then(emps => {
    if (Array.isArray(emps)) {
      currentEmployeesList = emps;
      syncEmployeesPageToDailyDropdown(emps);
    }
  })
  .catch(() => {});

function renderEmployeesNavTabs(employees: any[]) {
  const tabsContainer = document.getElementById('employeesNavTabs');
  const countEl = document.getElementById('employeesNavCount');
  if (!tabsContainer) return;
  tabsContainer.innerHTML = '';

  const list = Array.isArray(employees) ? employees : [];
  if (countEl) countEl.textContent = '(' + list.length + ' موظف مسجل)';

  if (list.length === 0) {
    tabsContainer.innerHTML = '<span style="font-size:0.8rem; color:#94a3b8;">لا يوجد موظفون مضافون حالياً.</span>';
    return;
  }

  // زر "جدول جميع الموظفين"
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  const isAllActive = !activeEmployeeDetailId;
  allBtn.className = isAllActive ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
  allBtn.innerHTML = '📋 جدول جميع الموظفين';
  allBtn.onclick = () => showEmployeesOverview();
  tabsContainer.appendChild(allBtn);

  list.forEach(e => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isCurrent = Number(activeEmployeeDetailId) === Number(e.id);
    const isTerminated = String(e.employment_status || '').trim() === 'منقطع عن العمل';
    const statusClass = isTerminated ? 'emp-nav-tab-terminated' : 'emp-nav-tab-active';
    btn.className = `btn btn-sm ${statusClass}${isCurrent ? ' is-selected' : ''}`;
    btn.title = isTerminated ? 'منقطع عن العمل' : 'على رأس عمله';
    btn.innerHTML = '👤 ' + escapeHtml(e.name);
    btn.onclick = () => openEmployeeDetailPage(e.id);
    tabsContainer.appendChild(btn);
  });
}
(window as any).renderEmployeesNavTabs = renderEmployeesNavTabs;

function showEmployeesOverview() {
  activeEmployeeDetailId = null;
  const overviewEl = document.getElementById('employeesOverviewView');
  const detailEl = document.getElementById('employeeDetailView');
  if (overviewEl) overviewEl.style.display = 'block';
  if (detailEl) detailEl.style.display = 'none';

  if (Array.isArray(currentEmployeesList)) {
    renderEmployeesNavTabs(currentEmployeesList);
  }
}
(window as any).showEmployeesOverview = showEmployeesOverview;

function populateEmployeesFilterDropdown(employees: any[]) {
  const select = document.getElementById('empFilterEmployee') as HTMLSelectElement | null;
  if (!select) return;
  const prevVal = select.value || 'all';
  let html = '<option value="all">كل الموظفين</option>';
  (employees || []).forEach(e => {
    const label = (e.employee_id ? e.employee_id + ' - ' : '') + (e.name || '');
    html += `<option value="${escapeHtml(String(e.id))}">${escapeHtml(label)}</option>`;
  });
  select.innerHTML = html;
  if (prevVal !== 'all' && Array.from(select.options).some(o => o.value === prevVal)) {
    select.value = prevVal;
  } else {
    select.value = 'all';
  }
}

function applyEmployeesFilters() {
  const empSelect = document.getElementById('empFilterEmployee') as HTMLSelectElement | null;
  const typeSelect = document.getElementById('empFilterType') as HTMLSelectElement | null;
  const fromInput = document.getElementById('empFilterFrom') as HTMLInputElement | null;
  const toInput = document.getElementById('empFilterTo') as HTMLInputElement | null;
  const searchInput = document.getElementById('empFilterSearch') as HTMLInputElement | null;

  const selectedEmpVal = empSelect ? empSelect.value : 'all';
  const selectedType = typeSelect ? typeSelect.value : 'all';
  const fromDate = fromInput ? String(fromInput.value || '').trim() : '';
  const toDate = toInput ? String(toInput.value || '').trim() : '';
  const searchText = searchInput ? String(searchInput.value || '').trim().toLowerCase() : '';

  const selectedEmpObj = selectedEmpVal !== 'all'
    ? currentEmployeesList.find(e => String(e.id) === String(selectedEmpVal))
    : null;

  const hasDateFilter = Boolean(fromDate || toDate);

  // 1. Filter all employee transactions (sales + advances)
  const filteredTx = (currentEmployeeAllTransactions || []).filter(tx => {
    if (selectedEmpObj) {
      const matchById = tx.employee_db_id !== null && Number(tx.employee_db_id) === Number(selectedEmpObj.id);
      const matchByName = String(tx.employee_name || '').trim() === String(selectedEmpObj.name || '').trim();
      if (!matchById && !matchByName) return false;
    }
    if (selectedType !== 'all' && tx.type !== selectedType) return false;
    if (fromDate && String(tx.date || '') < fromDate) return false;
    if (toDate && String(tx.date || '') > toDate) return false;
    if (searchText) {
      const hay = [
        tx.employee_name,
        tx.employee_code,
        tx.notes,
        tx.date,
        tx.type_label
      ].map(v => String(v || '').toLowerCase()).join(' ');
      if (!hay.includes(searchText)) return false;
    }
    return true;
  });

  // Compute per-employee filtered sales/advances from transactions matching the date/search filter
  const empSalesMap = new Map<number, number>();
  const empAdvMap = new Map<number, number>();
  const matchedEmpIdsFromTx = new Set<number>();
  filteredTx.forEach(tx => {
    let empId: number | null = tx.employee_db_id !== null ? Number(tx.employee_db_id) : null;
    if (empId === null) {
      const found = currentEmployeesList.find(e => String(e.name || '').trim() === String(tx.employee_name || '').trim());
      if (found) empId = Number(found.id);
    }
    if (empId !== null) {
      matchedEmpIdsFromTx.add(empId);
      if (tx.type === 'sale') {
        empSalesMap.set(empId, (empSalesMap.get(empId) || 0) + Number(tx.amount || 0));
      } else if (tx.type === 'advance') {
        empAdvMap.set(empId, (empAdvMap.get(empId) || 0) + Number(tx.amount || 0));
      }
    }
  });

  // 2. Filter summary employee rows (إظهار الموظفين الذين على رأس عملهم فقط في جدول سجل الموظفين والأداء)
  const filteredEmps = (currentEmployeesList || []).filter(e => {
    const isTerminated = String(e.employment_status || '').trim() === 'منقطع عن العمل';
    if (isTerminated) return false;
    if (selectedEmpObj && Number(e.id) !== Number(selectedEmpObj.id)) return false;
    if (searchText) {
      const empHay = [
        e.employee_id,
        e.name,
        e.phone,
        e.home_address,
        e.emergency_phone,
        e.employment_status,
        e.job_title
      ].map(v => String(v || '').toLowerCase()).join(' ');
      if (!empHay.includes(searchText) && !matchedEmpIdsFromTx.has(Number(e.id))) return false;
    }
    return true;
  });

  // Period pill label
  const periodPill = document.getElementById('empOverviewPeriodPill');
  if (periodPill) {
    const parts: string[] = [];
    if (fromDate && toDate) parts.push(`من ${fromDate} إلى ${toDate}`);
    else if (fromDate) parts.push(`من ${fromDate}`);
    else if (toDate) parts.push(`حتى ${toDate}`);
    else parts.push('كامل الفترة');
    if (selectedType === 'sale') parts.push('المبيعات فقط');
    else if (selectedType === 'advance') parts.push('السلف فقط');
    periodPill.textContent = parts.join(' • ');
  }

  // Compute totals for KPI cards
  let totalFilteredSales = 0;
  let totalFilteredAdvances = 0;
  if (hasDateFilter || selectedType !== 'all' || searchText || selectedEmpObj) {
    filteredTx.forEach(tx => {
      if (tx.type === 'sale') totalFilteredSales += Number(tx.amount || 0);
      else if (tx.type === 'advance') totalFilteredAdvances += Number(tx.amount || 0);
    });
  } else {
    filteredEmps.forEach(e => {
      totalFilteredSales += Number(e.total_sales || 0);
      totalFilteredAdvances += Number(e.total_advances || 0);
    });
  }

  const totalEl = document.getElementById('empKpiTotal');
  const totalSalesEl = document.getElementById('empKpiTotalSales');
  const totalAdvEl = document.getElementById('empKpiTotalAdvances');
  const txCountEl = document.getElementById('empKpiFilteredTxCount');
  if (totalEl) totalEl.textContent = String(filteredEmps.length);
  if (totalSalesEl) totalSalesEl.textContent = formatCurrency(totalFilteredSales);
  if (totalAdvEl) totalAdvEl.textContent = formatCurrency(totalFilteredAdvances);
  if (txCountEl) txCountEl.textContent = String(filteredTx.length);

  // Render summary table
  const tbody = document.getElementById('employeesTableBody');
  const tfoot = document.getElementById('employeesTableFoot');
  const useTxTotals = hasDateFilter || selectedType !== 'all' || Boolean(searchText);
  if (tbody) {
    if (filteredEmps.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:1.5rem; color:#64748b;">لا توجد نتائج مطابقة للفلاتر المحددة.</td></tr>';
      if (tfoot) tfoot.innerHTML = '';
    } else {
      tbody.innerHTML = '';
      let footSales = 0;
      let footAdv = 0;

      filteredEmps.forEach(e => {
        const dispSales = useTxTotals ? (empSalesMap.get(Number(e.id)) || 0) : Number(e.total_sales || 0);
        const dispAdv = useTxTotals ? (empAdvMap.get(Number(e.id)) || 0) : Number(e.total_advances || 0);
        footSales += dispSales;
        footAdv += dispAdv;

        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td style="text-align:center; font-weight:700; color:#0f766e;">${escapeHtml(e.employee_id || '-')}</td>
          <td style="text-align:center; font-weight:700;">
            <a href="javascript:void(0)" onclick="openEmployeeDetailPage(${e.id})" style="color:#0f766e; text-decoration:underline; cursor:pointer;" title="عرض صفحة الموظف">
              ${escapeHtml(e.name)}
            </a>
          </td>
          <td style="text-align:center; font-weight:700; color:#059669;">${formatCurrency(dispSales)}</td>
          <td style="text-align:center; font-weight:700; color:#dc2626;">${formatCurrency(dispAdv)}</td>
          <td style="text-align:center; white-space:nowrap;">
            <div style="display:inline-flex; align-items:center; justify-content:center; gap:6px;">
              <button type="button" class="btn-del-row" style="color:#0f766e;" title="الصفحة الخاصة بالموظف" onclick="openEmployeeDetailPage(${e.id})">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              </button>
              <button type="button" class="btn-del-row" style="color:#0284c7;" title="تعديل بيانات الموظف" onclick="openEditEmployeeModal(${e.id}, 'performance_table')">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
              <button type="button" class="btn-del-row" title="حذف الموظف" onclick="deleteModuleItem('/api/modules/employees/${e.id}', loadEmployeesTab)">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
              </button>
            </div>
          </td>
        `;
        tbody.appendChild(tr);
      });

      if (tfoot) {
        tfoot.innerHTML = `
          <tr style="background:#f1f5f9; font-weight:800;">
            <td colspan="2" style="text-align:center;">الإجمالي (${filteredEmps.length} موظف)</td>
            <td style="text-align:center; color:#059669;">${formatCurrency(footSales)}</td>
            <td style="text-align:center; color:#dc2626;">${formatCurrency(footAdv)}</td>
            <td></td>
          </tr>
        `;
      }
    }
  }

  // 3. Render detailed filtered transactions table (sales + advances)
  const txBody = document.getElementById('employeesAllTransactionsBody');
  const txFoot = document.getElementById('employeesAllTransactionsFoot');
  const txPill = document.getElementById('empAllTxCountPill');
  if (txPill) txPill.textContent = filteredTx.length + ' حركة';

  if (txBody) {
    if (filteredTx.length === 0) {
      txBody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:1.25rem; color:#94a3b8;">لا توجد حركات مبيعات أو سلف مطابقة للفلاتر المحددة.</td></tr>';
      if (txFoot) txFoot.innerHTML = '';
    } else {
      txBody.innerHTML = '';
      let sumSalesTx = 0;
      let sumAdvTx = 0;
      filteredTx.forEach(tx => {
        const isAdvance = tx.type === 'advance';
        if (isAdvance) sumAdvTx += Number(tx.amount || 0);
        else sumSalesTx += Number(tx.amount || 0);
        const badgeClass = isAdvance ? 'badge-bounced' : 'badge-completed';
        const badgeText = isAdvance ? 'سلفة / مسحوبات' : 'مبيعات يومية';
        const amtColor = isAdvance ? '#dc2626' : '#059669';
        const nameCell = tx.employee_db_id
          ? `<a href="javascript:void(0)" onclick="openEmployeeDetailPage(${tx.employee_db_id})" style="color:#0f766e; font-weight:700; text-decoration:underline;">${escapeHtml(tx.employee_name)}</a>`
          : `<span style="font-weight:700; color:#334155;">${escapeHtml(tx.employee_name)}</span>`;

        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td style="text-align:center; font-weight:600; white-space:nowrap;">${escapeHtml(tx.date || '-')}</td>
          <td style="text-align:center; font-weight:700; color:#475569;">${escapeHtml(tx.employee_code || '-')}</td>
          <td style="text-align:center;">${nameCell}</td>
          <td style="text-align:center;"><span class="badge-status ${badgeClass}">${badgeText}</span></td>
          <td style="text-align:center; font-weight:800; color:${amtColor}; direction:ltr;">${formatCurrency(tx.amount)}</td>
          <td style="text-align:right; color:#334155;">${escapeHtml(tx.notes || '-')}</td>
        `;
        txBody.appendChild(tr);
      });

      if (txFoot) {
        txFoot.innerHTML = `
          <tr style="background:#f1f5f9; font-weight:800;">
            <td colspan="4" style="text-align:right; padding:8px 12px;">
              إجمالي المبيعات المفلترة: <span style="color:#059669;">${formatCurrency(sumSalesTx)}</span>
              &nbsp;|&nbsp;
              إجمالي السلف المفلترة: <span style="color:#dc2626;">${formatCurrency(sumAdvTx)}</span>
            </td>
            <td style="text-align:center; direction:ltr;">${formatCurrency(selectedType === 'sale' ? sumSalesTx : selectedType === 'advance' ? sumAdvTx : (sumSalesTx + sumAdvTx))}</td>
            <td style="text-align:right; color:#475569;">${filteredTx.length} حركة</td>
          </tr>
        `;
      }
    }
  }
}
(window as any).applyEmployeesFilters = applyEmployeesFilters;

function setEmployeesDateQuick(range: string) {
  const fromInput = document.getElementById('empFilterFrom') as HTMLInputElement | null;
  const toInput = document.getElementById('empFilterTo') as HTMLInputElement | null;
  if (!fromInput || !toInput) return;
  const now = new Date();
  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const todayStr = fmt(now);
  if (range === 'today') {
    fromInput.value = todayStr;
    toInput.value = todayStr;
  } else if (range === 'week') {
    const start = new Date(now);
    start.setDate(now.getDate() - 6);
    fromInput.value = fmt(start);
    toInput.value = todayStr;
  } else if (range === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    fromInput.value = fmt(start);
    toInput.value = todayStr;
  }
  applyEmployeesFilters();
}
(window as any).setEmployeesDateQuick = setEmployeesDateQuick;

function clearEmployeesFilters() {
  const empSelect = document.getElementById('empFilterEmployee') as HTMLSelectElement | null;
  const typeSelect = document.getElementById('empFilterType') as HTMLSelectElement | null;
  const fromInput = document.getElementById('empFilterFrom') as HTMLInputElement | null;
  const toInput = document.getElementById('empFilterTo') as HTMLInputElement | null;
  const searchInput = document.getElementById('empFilterSearch') as HTMLInputElement | null;
  if (empSelect) empSelect.value = 'all';
  if (typeSelect) typeSelect.value = 'all';
  if (fromInput) fromInput.value = '';
  if (toInput) toInput.value = '';
  if (searchInput) searchInput.value = '';
  applyEmployeesFilters();
}
(window as any).clearEmployeesFilters = clearEmployeesFilters;

async function loadEmployeesTab(skipReopenDetail: boolean = false) {
  try {
    const [resEmps, resTx] = await Promise.all([
      fetch('/api/modules/employees'),
      fetch('/api/modules/employees/transactions')
    ]);
    const rawEmployees = await resEmps.json();
    const rawTx = resTx.ok ? await resTx.json() : [];
    const employees = (Array.isArray(rawEmployees) ? [...rawEmployees] : []).sort((a, b) => {
      const aId = String(a?.employee_id || '').trim();
      const bId = String(b?.employee_id || '').trim();
      if (!aId && !bId) return 0;
      if (!aId) return 1;
      if (!bId) return -1;
      return aId.localeCompare(bId, undefined, { numeric: true, sensitivity: 'base' });
    });
    currentEmployeesList = employees;
    currentEmployeeAllTransactions = Array.isArray(rawTx) ? rawTx : [];
    syncEmployeesPageToDailyDropdown(employees);
    populateEmployeesFilterDropdown(employees);
    renderEmployeesNavTabs(employees);
    applyEmployeesFilters();

    if (activeEmployeeDetailId && !skipReopenDetail) {
      openEmployeeDetailPage(activeEmployeeDetailId, true);
    }
  } catch (err) {
    console.error('Error loading employees:', err);
  }
}
(window as any).loadEmployeesTab = loadEmployeesTab;

function toggleEmployeeDetailCard(cardId: string, btnEl?: HTMLElement | null) {
  const card = document.getElementById(cardId);
  if (!card) return;
  const isNowCollapsed = card.classList.toggle('emp-card-collapsed');
  const toggleBtn = btnEl || card.querySelector('.emp-toggle-table-btn');
  if (toggleBtn) {
    toggleBtn.textContent = isNowCollapsed ? '+ إظهار الجدول' : '− إخفاء الجدول';
  }
  if (!isNowCollapsed && cardId === 'empDetailCardAttendance' && activeEmployeeDetailId) {
    reloadActiveEmployeeAttendancePreservingFilters(true);
  }
}
(window as any).toggleEmployeeDetailCard = toggleEmployeeDetailCard;

function collapseAllEmployeeDetailCards() {
  const detailEl = document.getElementById('employeeDetailView');
  if (!detailEl) return;
  detailEl.querySelectorAll('.emp-detail-card').forEach((cardEl) => {
    cardEl.classList.add('emp-card-collapsed');
    const btn = cardEl.querySelector('.emp-toggle-table-btn');
    if (btn) btn.textContent = '+ إظهار الجدول';
  });
}
(window as any).collapseAllEmployeeDetailCards = collapseAllEmployeeDetailCards;

function styleEmployeeStatusSelect(selectEl: HTMLSelectElement | null) {
  if (!selectEl) return;
  if (selectEl.value === 'منقطع عن العمل') {
    selectEl.style.color = '#991b1b';
    selectEl.style.backgroundColor = '#fef2f2';
    selectEl.style.borderColor = '#fca5a5';
  } else {
    selectEl.style.color = '#065f46';
    selectEl.style.backgroundColor = '#ecfdf5';
    selectEl.style.borderColor = '#6ee7b7';
  }
}

function syncEmpFormMonthlyHours(val: any) {
  const daily = parseFloat(val);
  const monthlyInput = document.getElementById('empFormMonthlyHours') as HTMLInputElement | null;
  if (!monthlyInput) return;
  if (!isNaN(daily) && daily > 0) {
    const monthly = Math.round(daily * 30 * 100) / 100;
    monthlyInput.value = String(monthly);
  } else {
    monthlyInput.value = '';
  }
}
(window as any).syncEmpFormMonthlyHours = syncEmpFormMonthlyHours;

function toggleEmpFormTerminationDate(statusVal: string) {
  const group = document.getElementById('empFormTerminationDateGroup');
  const dateInput = document.getElementById('empFormTerminationDate') as HTMLInputElement | null;
  if (!group) return;
  const isTerminated = String(statusVal || '').trim() === 'منقطع عن العمل';
  group.style.display = isTerminated ? 'block' : 'none';
  if (!isTerminated && dateInput) {
    dateInput.value = '';
  }
}
(window as any).toggleEmpFormTerminationDate = toggleEmpFormTerminationDate;

function openEmployeeInfoFiles() {
  const infoCard = document.getElementById('empDetailCardInfo');
  const infoToggleBtn = document.getElementById('btnToggleEmpInfoCard');
  if (infoCard && infoCard.classList.contains('emp-card-collapsed')) {
    infoCard.classList.remove('emp-card-collapsed');
    if (infoToggleBtn) infoToggleBtn.textContent = '− إخفاء الجدول';
  }
  const filesSection = document.getElementById('empInfoFilesSection');
  if (filesSection) {
    filesSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}
(window as any).openEmployeeInfoFiles = openEmployeeInfoFiles;

function syncTerminationDateColumnUI(status: string, terminationDate: string) {
  const isTerminated = String(status || '').trim() === 'منقطع عن العمل';
  const thEl = document.getElementById('empDetThTerminationDate');
  const tdEl = document.getElementById('empDetTdTerminationDate');
  const inputEl = document.getElementById('empDetValTerminationDate') as HTMLInputElement | null;
  const badgeEl = document.getElementById('empDetTerminationSavedBadge');

  if (thEl) thEl.style.display = isTerminated ? '' : 'none';
  if (tdEl) tdEl.style.display = isTerminated ? '' : 'none';
  if (inputEl) inputEl.value = isTerminated ? (terminationDate || '') : '';
  if (badgeEl) {
    if (!isTerminated) {
      badgeEl.textContent = '';
    } else if (terminationDate) {
      badgeEl.textContent = `✓ مثبت: ${terminationDate}`;
      badgeEl.style.color = '#991b1b';
    } else {
      badgeEl.textContent = 'اختر تاريخ الانقطاع لتثبيته';
      badgeEl.style.color = '#b45309';
    }
  }
}

function formatWageDecimals(val: number, decimals: number = 2): string {
  const num = Number(val) || 0;
  return num.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function calculateEmployeeEntitlements(basicSalary: number, dailyHours: number, extraAllowance: number = 0) {
  return calculatePayrollRates(basicSalary, dailyHours, extraAllowance);
}

function styleSocialSecurityStatusSelect(selectEl: HTMLSelectElement | null) {
  if (!selectEl) return;
  if (selectEl.value === 'مسجّل مدفوع') {
    selectEl.style.color = '#065f46';
    selectEl.style.backgroundColor = '#ecfdf5';
    selectEl.style.borderColor = '#6ee7b7';
  } else if (selectEl.value === 'مسجّل') {
    selectEl.style.color = '#1e40af';
    selectEl.style.backgroundColor = '#eff6ff';
    selectEl.style.borderColor = '#93c5fd';
  } else {
    selectEl.style.color = '#92400e';
    selectEl.style.backgroundColor = '#fffbeb';
    selectEl.style.borderColor = '#fcd34d';
  }
}

function recalcEmployeeEntitlementsUI() {
  const emp = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  const dailyHours = emp && emp.daily_working_hours !== undefined && emp.daily_working_hours !== null && emp.daily_working_hours !== ''
    ? Number(emp.daily_working_hours)
    : 8;

  const salInput = document.getElementById('empEntSalary') as HTMLInputElement | null;
  const extraAllowanceInput = document.getElementById('empEntExtraAllowance') as HTMLInputElement | null;
  const socialInput = document.getElementById('empEntSocialSalary') as HTMLInputElement | null;
  const socialStatusEl = document.getElementById('empEntSocialStatus') as HTMLSelectElement | null;
  const basicSal = parseFloat(salInput?.value || '0') || 0;
  const extraAllowance = parseFloat(extraAllowanceInput?.value || '0') || 0;
  const socialSal = parseFloat(socialInput?.value || '0') || 0;

  styleSocialSecurityStatusSelect(socialStatusEl);
  const calc = calculateEmployeeEntitlements(basicSal, dailyHours, extraAllowance);

  const setTxt = (id: string, txt: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };

  setTxt('empEntDailyWage', formatWageDecimals(calc.dailyWage, 3));
  setTxt('empEntHourlyWage', formatWageDecimals(calc.hourlyWage, 3));
  setTxt('empEntMinuteWage', formatWageDecimals(calc.minuteWage, 3));
  setTxt('empEntOvertimeHourly', formatWageDecimals(calc.overtimeHourly, 3));
  setTxt('empEntOvertimeMinute', formatWageDecimals(calc.overtimeMinute, 3));
  setTxt('empEntMinisterialDiff', formatWageDecimals(calc.ministerialDiff, 3));
  setTxt('empEntHolidayHourly', formatWageDecimals(calc.holidayHourly, 3));
  setTxt('empEntHolidayMinute', formatWageDecimals(calc.holidayMinute, 3));
  setTxt('empEntTotalSalary', formatWageDecimals(calc.totalSalary, 2));
  setTxt('empEntTotalPill', formatWageDecimals(calc.totalSalary, 2));

  const noteEl = document.getElementById('empEntFormulaNote');
  if (noteEl) {
    noteEl.textContent = dailyHours > 8
      ? `أجر اليوم = الراتب ÷ 30 | أجر الساعة = أجر اليوم ÷ 8 | فروقات الوزاري فوق 8 ساعات (${calc.extraMultiplier} × أجر الساعة الإضافي) وتُرحّل كما هي عند اكتمال الساعات الشهرية المقررة`
      : dailyHours === 8
        ? `أجر اليوم = الراتب ÷ 30 | أجر الساعة = أجر اليوم ÷ 8 (فروقات الوزاري = 0.000)، والمساعدات الإضافية تُجمع مع إجمالي الراتب فقط`
        : `أجر اليوم = الراتب ÷ 30 | أجر الساعة = أجر اليوم ÷ ${dailyHours} (فروقات الوزاري = 0.000)، والمساعدات الإضافية تُجمع مع إجمالي الراتب فقط`;
  }

  // تحديث مؤشرات KPI في الأعلى بشكل متزامن
  const kpiSalary = document.getElementById('empDetKpiSalary');
  const kpiSocial = document.getElementById('empDetKpiSocialSecurity');
  const kpiNet = document.getElementById('empDetKpiNet');
  if (kpiSalary) kpiSalary.textContent = formatCurrency(basicSal);
  if (kpiSocial) kpiSocial.textContent = formatCurrency(socialSal);
  if (kpiNet && emp) {
    const totalAdv = Number(emp.total_advances || 0);
    const netRem = calc.totalSalary - totalAdv;
    kpiNet.textContent = formatCurrency(netRem);
    kpiNet.style.color = netRem < 0 ? '#dc2626' : '#059669';
  }

  // تحديث جدول المستحقات والأجور الشهري لحظياً عند تغيّر الراتب الأساسي أو المساعدات الإضافية
  if (typeof refreshMonthlyEntitlementSocialStatusUI === 'function') {
    refreshMonthlyEntitlementSocialStatusUI();
  }
}
(window as any).recalcEmployeeEntitlementsUI = recalcEmployeeEntitlementsUI;

async function saveEmployeeEntitlements(showExplicitToast: boolean = false) {
  if (!activeEmployeeDetailId) return;
  const salInput = document.getElementById('empEntSalary') as HTMLInputElement | null;
  const extraAllowanceInput = document.getElementById('empEntExtraAllowance') as HTMLInputElement | null;
  const socialInput = document.getElementById('empEntSocialSalary') as HTMLInputElement | null;
  const socialStatusEl = document.getElementById('empEntSocialStatus') as HTMLSelectElement | null;

  const salaryVal = Math.round((parseFloat(salInput?.value || '0') || 0) * 100) / 100;
  const extraAllowanceVal = Math.round((parseFloat(extraAllowanceInput?.value || '0') || 0) * 100) / 100;
  const socialVal = Math.round((parseFloat(socialInput?.value || '0') || 0) * 100) / 100;
  const socialStatusVal = socialStatusEl?.value || 'مستجد';

  if (salInput && salaryVal > 0) salInput.value = salaryVal.toFixed(2);
  if (extraAllowanceInput && extraAllowanceVal > 0) extraAllowanceInput.value = extraAllowanceVal.toFixed(2);
  if (socialInput && socialVal > 0) socialInput.value = socialVal.toFixed(2);

  recalcEmployeeEntitlementsUI();

  try {
    const res = await fetch('/api/modules/employees/' + activeEmployeeDetailId, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        salary: salaryVal,
        extra_allowance: extraAllowanceVal,
        social_security_salary: socialVal,
        social_security_status: socialStatusVal
      })
    });
    if (!res.ok) throw new Error('تعذر حفظ بيانات الراتب والأجور');
    const updated = await res.json();
    const target = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
    if (target) {
      target.salary = Number(updated?.salary ?? salaryVal);
      target.extra_allowance = Number(updated?.extra_allowance ?? extraAllowanceVal);
      target.social_security_salary = Number(updated?.social_security_salary ?? socialVal);
      target.social_security_status = updated?.social_security_status || socialStatusVal;
    }
    applyEmployeesFilters();
    refreshMonthlyEntitlementSocialStatusUI();
    notifyToastSafe(showExplicitToast ? 'تم حفظ بيانات الراتب والأجور بنجاح!' : 'تم تحديث بيانات الراتب والأجور وحفظها تلقائياً');
  } catch (err) {
    console.error('Error saving employee entitlements:', err);
    alert('حدث خطأ أثناء حفظ بيانات الراتب والأجور');
  }
}
(window as any).saveEmployeeEntitlements = saveEmployeeEntitlements;

async function updateActiveEmployeeStatus(newStatus: string) {
  if (!activeEmployeeDetailId) return;
  const normalized = String(newStatus || '').trim() === 'منقطع عن العمل' ? 'منقطع عن العمل' : 'على رأس عمله';
  const selectEl = document.getElementById('empDetValStatus') as HTMLSelectElement | null;
  styleEmployeeStatusSelect(selectEl);

  const target = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  const currentTermDate = normalized === 'منقطع عن العمل' ? (target?.termination_date || '') : '';
  syncTerminationDateColumnUI(normalized, currentTermDate);

  try {
    const payload: any = { employment_status: normalized };
    if (normalized !== 'منقطع عن العمل') {
      payload.termination_date = '';
    }
    const res = await fetch('/api/modules/employees/' + activeEmployeeDetailId, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('تعذر تحديث حالة الموظف');
    const updated = await res.json();
    if (target) {
      target.employment_status = updated?.employment_status || normalized;
      target.termination_date = updated?.termination_date ?? currentTermDate;
    }
    renderEmployeesNavTabs(currentEmployeesList);
    applyEmployeesFilters();
    syncEmployeesPageToDailyDropdown(currentEmployeesList);
    renderEmployeeAttendanceTable();
    recalcEmployeeLeavesSummaryUI();
    refreshMonthlyEntitlementSocialStatusUI();
    notifyToastSafe(`تم تحديث حالة الموظف إلى: ${normalized}`);
    if (normalized === 'منقطع عن العمل' && !currentTermDate) {
      const termInput = document.getElementById('empDetValTerminationDate') as HTMLInputElement | null;
      if (termInput) termInput.focus();
    }
  } catch (err) {
    console.error('Error updating employee status:', err);
    alert('حدث خطأ أثناء حفظ حالة الموظف');
  }
}
(window as any).updateActiveEmployeeStatus = updateActiveEmployeeStatus;

async function updateActiveEmployeeTerminationDate(dateVal: string) {
  if (!activeEmployeeDetailId) return;
  const cleanDate = String(dateVal || '').trim();
  if (cleanDate) {
    const ym = cleanDate.match(/^(\d{4})-\d{2}-\d{2}$/);
    const yNum = ym ? parseInt(ym[1], 10) : 0;
    if (!ym || yNum < 1950 || yNum > 2099) return;
  }
  syncTerminationDateColumnUI('منقطع عن العمل', cleanDate);

  try {
    const res = await fetch('/api/modules/employees/' + activeEmployeeDetailId, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employment_status: 'منقطع عن العمل',
        termination_date: cleanDate
      })
    });
    if (!res.ok) throw new Error('تعذر تثبيت تاريخ الانقطاع عن العمل');
    const updated = await res.json();
    const target = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
    if (target) {
      target.employment_status = 'منقطع عن العمل';
      target.termination_date = updated?.termination_date ?? cleanDate;
    }
    renderEmployeesNavTabs(currentEmployeesList);
    applyEmployeesFilters();
    syncEmployeesPageToDailyDropdown(currentEmployeesList);
    renderEmployeeAttendanceTable();
    recalcEmployeeLeavesSummaryUI();
    refreshMonthlyEntitlementSocialStatusUI();
    notifyToastSafe(cleanDate ? `تم تثبيت تاريخ الانقطاع عن العمل: ${cleanDate}` : 'تم مسح تاريخ الانقطاع عن العمل');
  } catch (err) {
    console.error('Error saving termination date:', err);
    alert('حدث خطأ أثناء حفظ تاريخ الانقطاع عن العمل');
  }
}
(window as any).updateActiveEmployeeTerminationDate = updateActiveEmployeeTerminationDate;

async function openEmployeeDetailPage(empId: any, preserveCollapseState: boolean = false) {
  const emp = currentEmployeesList.find(item => Number(item.id) === Number(empId));
  if (!emp) return;

  const isSameEmployee = Number(activeEmployeeDetailId) === Number(emp.id);
  activeEmployeeDetailId = Number(emp.id);

  const overviewEl = document.getElementById('employeesOverviewView');
  const detailEl = document.getElementById('employeeDetailView');
  if (overviewEl) overviewEl.style.display = 'none';
  if (detailEl) detailEl.style.display = 'block';

  // إخفاء كافة جداول التبويبات الملونة افتراضياً عند الدخول إلى صفحة الموظف (على نفس شكل دفتر اليومية)
  if (!preserveCollapseState || !isSameEmployee) {
    collapseAllEmployeeDetailCards();
  }

  renderEmployeesNavTabs(currentEmployeesList);

  // Set Header & Badges
  const titleName = document.getElementById('empDetailName');
  if (titleName) titleName.textContent = emp.name;

  const cardSub = document.getElementById('empDetailCardSub');
  if (cardSub) cardSub.textContent = 'الرقم الوظيفي: ' + (emp.employee_id || '-');

  // Set KPIs
  const kpiSalary = document.getElementById('empDetKpiSalary');
  const kpiSocial = document.getElementById('empDetKpiSocialSecurity');
  const kpiSales = document.getElementById('empDetKpiSales');
  const kpiAdvances = document.getElementById('empDetKpiAdvances');
  const kpiNet = document.getElementById('empDetKpiNet');

  const basicSal = Number(emp.salary || 0);
  const socialSal = Number(emp.social_security_salary || 0);
  const totalSales = Number(emp.total_sales || 0);
  const totalAdv = Number(emp.total_advances || 0);
  const netRem = basicSal - totalAdv;

  if (kpiSalary) kpiSalary.textContent = formatCurrency(basicSal);
  if (kpiSocial) kpiSocial.textContent = formatCurrency(socialSal);
  if (kpiSales) kpiSales.textContent = formatCurrency(totalSales);
  if (kpiAdvances) kpiAdvances.textContent = formatCurrency(totalAdv);
  if (kpiNet) {
    kpiNet.textContent = formatCurrency(netRem);
    kpiNet.style.color = netRem < 0 ? '#dc2626' : '#059669';
  }

  // تعبئة جدول "معلومات الموظف" بنفس ترتيب خانات "+ إضافة موظف جديد"
  const valName = document.getElementById('empDetValName');
  const valId = document.getElementById('empDetValId');
  const valDailyHours = document.getElementById('empDetValDailyHours');
  const valMonthlyHours = document.getElementById('empDetValMonthlyHours');
  const valPhone = document.getElementById('empDetValPhone');
  const valHomeAddress = document.getElementById('empDetValHomeAddress');
  const valEmergencyPhone = document.getElementById('empDetValEmergencyPhone');
  const valStatus = document.getElementById('empDetValStatus') as HTMLSelectElement | null;

  if (valName) valName.textContent = emp.name || '-';
  if (valId) valId.textContent = emp.employee_id || '-';

  const hasDailyHours = emp.daily_working_hours !== undefined && emp.daily_working_hours !== null && emp.daily_working_hours !== '';
  const dailyHoursNum = hasDailyHours ? Number(emp.daily_working_hours) : 8;
  if (valDailyHours) valDailyHours.textContent = dailyHoursNum > 0 ? `${dailyHoursNum} ساعات` : '-';

  // معادلة ساعات العمل الشهرية المقررة = ساعات العمل اليومية المقررة × 30
  const monthlyHoursNum = dailyHoursNum > 0 ? Math.round(dailyHoursNum * 30 * 100) / 100 : 0;
  if (valMonthlyHours) valMonthlyHours.textContent = monthlyHoursNum > 0 ? `${monthlyHoursNum} ساعة` : '-';

  if (valPhone) valPhone.textContent = emp.phone || '-';
  if (valHomeAddress) valHomeAddress.textContent = emp.home_address || '-';
  if (valEmergencyPhone) valEmergencyPhone.textContent = emp.emergency_phone || '-';

  const normalizedStatus = String(emp.employment_status || '').trim() === 'منقطع عن العمل' ? 'منقطع عن العمل' : 'على رأس عمله';
  if (valStatus) {
    valStatus.value = normalizedStatus;
    styleEmployeeStatusSelect(valStatus);
  }
  syncTerminationDateColumnUI(normalizedStatus, emp.termination_date || '');

  // تعبئة خانات الراتب والأجور (داخل جدول معلومات الموظف) وإعادة احتساب كافة المعادلات
  const entSalaryInput = document.getElementById('empEntSalary') as HTMLInputElement | null;
  const entExtraAllowanceInput = document.getElementById('empEntExtraAllowance') as HTMLInputElement | null;
  const entSocialInput = document.getElementById('empEntSocialSalary') as HTMLInputElement | null;
  const entSocialStatus = document.getElementById('empEntSocialStatus') as HTMLSelectElement | null;
  const extraAllowVal = Number(emp.extra_allowance || 0);
  if (entSalaryInput) entSalaryInput.value = basicSal > 0 ? basicSal.toFixed(2) : '';
  if (entExtraAllowanceInput) entExtraAllowanceInput.value = extraAllowVal > 0 ? extraAllowVal.toFixed(2) : '';
  if (entSocialInput) entSocialInput.value = socialSal > 0 ? socialSal.toFixed(2) : '';
  if (entSocialStatus) {
    const allowedSS = ['مستجد', 'مسجّل', 'مسجّل مدفوع'];
    const rawSS = String(emp.social_security_status || '').trim();
    entSocialStatus.value = allowedSS.includes(rawSS) ? rawSS : 'مستجد';
    styleSocialSecurityStatusSelect(entSocialStatus);
  }
  recalcEmployeeEntitlementsUI();

  // Reset detail filters when opening employee profile
  const dType = document.getElementById('empDetFilterType') as HTMLSelectElement | null;
  const dFrom = document.getElementById('empDetFilterFrom') as HTMLInputElement | null;
  const dTo = document.getElementById('empDetFilterTo') as HTMLInputElement | null;
  const dSearch = document.getElementById('empDetFilterSearch') as HTMLInputElement | null;
  if (dType) dType.value = 'all';
  if (dFrom) dFrom.value = '';
  if (dTo) dTo.value = '';
  if (dSearch) dSearch.value = '';

  // Load Files, Social Security History, Monthly Entitlements, Annual Leaves, Attendance & Transactions Statement for this employee in parallel
  await Promise.all([
    loadEmployeeDetailFiles(emp.id),
    loadEmployeeSocialSecurityHistory(emp.id),
    loadEmployeeMonthlyEntitlements(emp.id),
    loadEmployeeLeaves(emp.id),
    loadEmployeeAttendance(emp.id),
    loadEmployeeTransactions(emp.id, emp.name)
  ]);
  refreshMonthlyEntitlementSocialStatusUI();
}
(window as any).openEmployeeDetailPage = openEmployeeDetailPage;

// ============================================================================
// سجل تغييرات حالة الضمان الاجتماعي (من تاريخ ← الحالة الجديدة) وربطه بالأشهر الـ 12
// ============================================================================
let currentEmployeeSocialSecurityHistory: any[] = [];

function getSocialSecurityStatusCssClass(status: string): string {
  const s = String(status || '').trim();
  if (s === 'مسجّل مدفوع') return 'ss-paid';
  if (s === 'مسجّل') return 'ss-reg';
  return 'ss-new';
}

function getSocialSecuritySelectInlineStyle(status: string): string {
  const s = String(status || '').trim();
  if (s === 'مسجّل مدفوع') return 'color: #065f46; background-color: #ecfdf5; border-color: #6ee7b7;';
  if (s === 'مسجّل') return 'color: #1e40af; background-color: #eff6ff; border-color: #93c5fd;';
  return 'color: #92400e; background-color: #fffbeb; border-color: #fcd34d;';
}

function subtractOneDayIso(isoDate: string): string {
  const s = String(isoDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function getSortedSocialSecurityHistory(): any[] {
  return [...currentEmployeeSocialSecurityHistory].sort((a, b) => {
    const da = String(a?.effective_date || '9999-99-99').trim();
    const db = String(b?.effective_date || '9999-99-99').trim();
    if (da !== db) return da.localeCompare(db);
    return Number(a?.id || 0) - Number(b?.id || 0);
  });
}

function resolveEmployeeSocialSecurityStatusForMonth(year: number, month: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthEndIso = `${year}-${pad(month)}-${pad(lastDay)}`;

  const sorted = getSortedSocialSecurityHistory();
  let matched: any = null;
  for (const row of sorted) {
    const eff = String(row?.effective_date || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(eff) && eff <= monthEndIso) {
      matched = row;
    }
  }
  if (matched && matched.status) {
    return String(matched.status).trim();
  }
  const mainSelect = document.getElementById('empEntSocialStatus') as HTMLSelectElement | null;
  if (mainSelect && mainSelect.value) return mainSelect.value;
  const emp = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  return String(emp?.social_security_status || 'مستجد').trim() || 'مستجد';
}
(window as any).resolveEmployeeSocialSecurityStatusForMonth = resolveEmployeeSocialSecurityStatusForMonth;

function syncMainSocialSecurityDropdownFromHistory(syncedStatus?: string | null) {
  if (!syncedStatus) return;
  const selectEl = document.getElementById('empEntSocialStatus') as HTMLSelectElement | null;
  if (selectEl) {
    selectEl.value = syncedStatus;
    styleSocialSecurityStatusSelect(selectEl);
  }
  const target = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  if (target) {
    target.social_security_status = syncedStatus;
  }
}

function refreshMonthlyEntitlementSocialStatusUI() {
  renderEmployeeMonthlyEntMonthsBar();
  populateActiveEmployeeMonthlyEntitlementForm();
  renderEmployeeMonthlyEntAnnualTable();
}

function renderEmployeeSocialSecurityHistoryTable() {
  const tbody = document.getElementById('empSocialSecurityHistoryBody');
  const countBadge = document.getElementById('empSsHistoryCountBadge');
  const mainSelect = document.getElementById('empEntSocialStatus') as HTMLSelectElement | null;
  const sorted = getSortedSocialSecurityHistory();

  // قفل قائمة «حالة الضمان» الأساسية عند وجود سجل تغييرات حتى لا يتعارض التعديل اليدوي مع السجل الزمني
  if (mainSelect) {
    if (sorted.length > 0) {
      mainSelect.disabled = true;
      mainSelect.classList.add('erp-locked-field');
      mainSelect.title = 'مرتبط تلقائياً بسجل تغييرات حالة الضمان أدناه — لا يمكن التعديل اليدوي';
    } else {
      mainSelect.disabled = false;
      mainSelect.classList.remove('erp-locked-field');
      mainSelect.title = '';
    }
  }

  if (countBadge) {
    countBadge.textContent = sorted.length === 0
      ? 'لا توجد تغييرات'
      : sorted.length === 1
        ? 'تغيير واحد'
        : `${sorted.length} تغييرات`;
  }
  if (!tbody) return;

  if (sorted.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align: center; padding: 0.85rem; color: #94a3b8; font-weight: 600;">
          لا توجد تغييرات مسجلة حالياً — تُطبّق «حالة الضمان» الأساسية أعلاه على جميع الأشهر.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = sorted.map((row, idx) => {
    const nextRow = sorted[idx + 1];
    const eff = String(row.effective_date || '').trim();
    let periodHtml = '<span style="color:#94a3b8;">—</span>';
    if (eff) {
      if (nextRow && nextRow.effective_date) {
        const endIso = subtractOneDayIso(String(nextRow.effective_date));
        periodHtml = `<span style="font-size: 0.8rem; font-weight: 700; color: #475569; direction: ltr; display: inline-block;">${escapeHtml(eff)} → ${escapeHtml(endIso || nextRow.effective_date)}</span>`;
      } else {
        periodHtml = `<span style="font-size: 0.8rem; font-weight: 800; color: #065f46; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 2px 8px; border-radius: 999px;">من ${escapeHtml(eff)} ← مستمر (الحالية)</span>`;
      }
    }
    const st = String(row.status || 'مستجد').trim();
    const selStyle = getSocialSecuritySelectInlineStyle(st);

    return `
      <tr>
        <td style="text-align: center;">
          <input type="date" min="1950-01-01" max="2099-12-31" id="empSsHistDate_${row.id}" class="form-input" value="${escapeHtml(eff)}" onchange="updateEmployeeSocialSecurityHistoryRow(${row.id}, false)" onblur="updateEmployeeSocialSecurityHistoryRow(${row.id}, true)" style="height: 31px; font-weight: 700; text-align: center;">
        </td>
        <td style="text-align: center;">
          <select id="empSsHistStatus_${row.id}" class="form-input" onchange="updateEmployeeSocialSecurityHistoryRow(${row.id})" style="height: 31px; font-weight: 800; text-align: center; ${selStyle}">
            <option value="مستجد" ${st === 'مستجد' ? 'selected' : ''}>مستجد</option>
            <option value="مسجّل" ${st === 'مسجّل' ? 'selected' : ''}>مسجّل</option>
            <option value="مسجّل مدفوع" ${st === 'مسجّل مدفوع' ? 'selected' : ''}>مسجّل مدفوع</option>
          </select>
        </td>
        <td style="text-align: center;">${periodHtml}</td>
        <td>
          <input type="text" id="empSsHistNotes_${row.id}" class="form-input" value="${escapeHtml(row.notes || '')}" placeholder="ملاحظة اختيارية..." onchange="updateEmployeeSocialSecurityHistoryRow(${row.id})" style="height: 31px;">
        </td>
        <td style="text-align: center;">
          <button type="button" class="btn-del-row" title="حذف هذا التغيير" onclick="deleteEmployeeSocialSecurityHistoryRow(${row.id})">✕</button>
        </td>
      </tr>
    `;
  }).join('');
}

async function loadEmployeeSocialSecurityHistory(empId: any) {
  try {
    const res = await fetch('/api/modules/employees/' + empId + '/social-security-history');
    if (!res.ok) throw new Error('تعذر جلب سجل تغييرات حالة الضمان');
    const rows = await res.json();
    currentEmployeeSocialSecurityHistory = Array.isArray(rows) ? rows : [];
  } catch (err) {
    console.error('Error loading social security history:', err);
    currentEmployeeSocialSecurityHistory = [];
  }
  renderEmployeeSocialSecurityHistoryTable();
}
(window as any).loadEmployeeSocialSecurityHistory = loadEmployeeSocialSecurityHistory;

async function addEmployeeSocialSecurityHistoryRow() {
  if (!activeEmployeeDetailId) return;
  const sorted = getSortedSocialSecurityHistory();
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  let defaultDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
  let defaultStatus = (document.getElementById('empEntSocialStatus') as HTMLSelectElement | null)?.value || 'مستجد';

  if (sorted.length > 0) {
    const last = sorted[sorted.length - 1];
    const lastDate = String(last.effective_date || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(lastDate)) {
      const [ly, lm] = lastDate.split('-').map(Number);
      const nextMonth = lm === 12 ? 1 : lm + 1;
      const nextYear = lm === 12 ? ly + 1 : ly;
      defaultDate = `${nextYear}-${pad(nextMonth)}-01`;
    }
    if (last.status === 'مستجد') defaultStatus = 'مسجّل مدفوع';
    else if (last.status === 'مسجّل مدفوع') defaultStatus = 'مسجّل';
    else defaultStatus = 'مسجّل';
  }

  try {
    const res = await fetch('/api/modules/employees/' + activeEmployeeDetailId + '/social-security-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        effective_date: defaultDate,
        status: defaultStatus,
        notes: ''
      })
    });
    if (!res.ok) throw new Error('تعذر إضافة تغيير حالة الضمان');
    const created = await res.json();
    currentEmployeeSocialSecurityHistory.push(created);
    if (created?.synced_current_status) {
      syncMainSocialSecurityDropdownFromHistory(created.synced_current_status);
    }
    renderEmployeeSocialSecurityHistoryTable();
    refreshMonthlyEntitlementSocialStatusUI();
    notifyToastSafe('تمت إضافة سطر تغيير حالة الضمان بنجاح');
  } catch (err) {
    console.error('Error adding social security history row:', err);
    alert('حدث خطأ أثناء إضافة تغيير حالة الضمان');
  }
}
(window as any).addEmployeeSocialSecurityHistoryRow = addEmployeeSocialSecurityHistoryRow;

async function updateEmployeeSocialSecurityHistoryRow(histId: number, shouldResort: boolean = true) {
  const dateEl = document.getElementById(`empSsHistDate_${histId}`) as HTMLInputElement | null;
  const statusEl = document.getElementById(`empSsHistStatus_${histId}`) as HTMLSelectElement | null;
  const notesEl = document.getElementById(`empSsHistNotes_${histId}`) as HTMLInputElement | null;
  const effectiveDate = String(dateEl?.value || '').trim();
  const status = String(statusEl?.value || 'مستجد').trim();
  const notes = String(notesEl?.value || '').trim();

  // أثناء كتابة السنة في خانة التاريخ يطلق المتصفح onchange بعد أول رقم (مثل 0002) — نتجاهله حتى تكتمل السنة من 4 أرقام
  const yMatch = effectiveDate.match(/^(\d{4})-\d{2}-\d{2}$/);
  const yNum = yMatch ? parseInt(yMatch[1], 10) : 0;
  if (!yMatch || yNum < 1950 || yNum > 2099) {
    return;
  }

  try {
    const res = await fetch('/api/modules/employee-social-security-history/' + histId, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        effective_date: effectiveDate,
        status,
        notes
      })
    });
    if (!res.ok) throw new Error('تعذر تحديث سجل حالة الضمان');
    const updated = await res.json();
    const idx = currentEmployeeSocialSecurityHistory.findIndex(r => Number(r.id) === Number(histId));
    if (idx >= 0) {
      currentEmployeeSocialSecurityHistory[idx] = updated;
    }
    if (updated?.synced_current_status) {
      syncMainSocialSecurityDropdownFromHistory(updated.synced_current_status);
    }
    if (shouldResort) {
      renderEmployeeSocialSecurityHistoryTable();
    }
    refreshMonthlyEntitlementSocialStatusUI();
    notifyToastSafe('تم تحديث حالة الضمان وتطبيقها على الأشهر المعنية');
  } catch (err) {
    console.error('Error updating social security history row:', err);
    alert('حدث خطأ أثناء تحديث سجل حالة الضمان');
  }
}
(window as any).updateEmployeeSocialSecurityHistoryRow = updateEmployeeSocialSecurityHistoryRow;

async function deleteEmployeeSocialSecurityHistoryRow(histId: number) {
  if (!confirm('هل أنت متأكد من حذف هذا السطر من سجل تغييرات حالة الضمان؟')) return;
  try {
    const res = await fetch('/api/modules/employee-social-security-history/' + histId, {
      method: 'DELETE'
    });
    if (!res.ok) throw new Error('تعذر حذف السجل');
    const data = await res.json();
    currentEmployeeSocialSecurityHistory = currentEmployeeSocialSecurityHistory.filter(r => Number(r.id) !== Number(histId));
    if (data?.synced_current_status) {
      syncMainSocialSecurityDropdownFromHistory(data.synced_current_status);
    }
    renderEmployeeSocialSecurityHistoryTable();
    refreshMonthlyEntitlementSocialStatusUI();
    notifyToastSafe('تم حذف سطر تغيير حالة الضمان');
  } catch (err) {
    console.error('Error deleting social security history row:', err);
    alert('حدث خطأ أثناء حذف السجل');
  }
}
(window as any).deleteEmployeeSocialSecurityHistoryRow = deleteEmployeeSocialSecurityHistoryRow;

// ============================================================================
// جدول المستحقات والأجور الشهري (12 شهراً بالسنة كل شهر على حده)
// ============================================================================
const EMP_MONTHLY_ENT_MONTHS: Array<{ num: number; pad: string; name: string }> = [
  { num: 1, pad: '01', name: 'كانون الثاني' },
  { num: 2, pad: '02', name: 'شباط' },
  { num: 3, pad: '03', name: 'آذار' },
  { num: 4, pad: '04', name: 'نيسان' },
  { num: 5, pad: '05', name: 'أيار' },
  { num: 6, pad: '06', name: 'حزيران' },
  { num: 7, pad: '07', name: 'تموز' },
  { num: 8, pad: '08', name: 'آب' },
  { num: 9, pad: '09', name: 'أيلول' },
  { num: 10, pad: '10', name: 'تشرين الأول' },
  { num: 11, pad: '11', name: 'تشرين الثاني' },
  { num: 12, pad: '12', name: 'كانون الأول' }
];

const EMP_ME_EARNING_FIELDS: Array<{ key: string; inputId: string; label: string }> = [
  { key: 'month_hours_wage', inputId: 'empMeMonthHoursWage', label: 'مستحقات أجور الشهر عن الساعات' },
  { key: 'month_minutes_wage', inputId: 'empMeMonthMinutesWage', label: 'مستحقات أجور الشهر عن الدقائق' },
  { key: 'overtime_hours_amount', inputId: 'empMeOvertimeHoursAmount', label: 'قيمة مبلغ العمل الإضافي عن الساعات' },
  { key: 'overtime_minutes_amount', inputId: 'empMeOvertimeMinutesAmount', label: 'قيمة مبلغ العمل الإضافي عن الدقائق' },
  { key: 'holiday_hours_amount', inputId: 'empMeHolidayHoursAmount', label: 'قيمة مبلغ ساعات العطل الرسميّة' },
  { key: 'holiday_minutes_amount', inputId: 'empMeHolidayMinutesAmount', label: 'قيمة مبلغ دقائق العطل الرسميّة' },
  { key: 'ministerial_overtime_diff', inputId: 'empMeMinisterialOvertimeDiff', label: 'فروقات أجور الساعات الإضافي الوزاريّة' },
  { key: 'remaining_annual_leave_value', inputId: 'empMeRemainingAnnualLeaveValue', label: 'قيمة باقي رصيد أيام الإجازات السنوية' },
  { key: 'extra_allowance', inputId: 'empMeExtraAllowance', label: 'مساعدات إضافية' },
  { key: 'social_security_entitlement', inputId: 'empMeSocialSecurityEntitlement', label: 'مستحقات الضمان الاجتماعي' },
  { key: 'sales_commission', inputId: 'empMeSalesCommission', label: 'عمولة مبيعات' }
];

const EMP_ME_DEDUCTION_FIELDS: Array<{ key: string; inputId: string; label: string }> = [
  { key: 'deduction_social_security', inputId: 'empMeDeductionSocialSecurity', label: 'الضمان الاجتماعي' },
  { key: 'deduction_advances', inputId: 'empMeDeductionAdvances', label: 'المسحوبات ( السلف )' },
  { key: 'deduction_incomplete_hours', inputId: 'empMeDeductionIncompleteHours', label: 'ساعات عمل غير مكتملة' }
];

let currentEmployeeMonthlyEntitlements: any[] = [];
let activeEmployeeMonthlyEntYear: number = new Date().getFullYear();
let activeEmployeeMonthlyEntMonth: number = new Date().getMonth() + 1;
let activeEmployeeMonthlyEntViewMode: 'single' | 'annual' = 'single';

function computeMonthlyEntitlementTotals(rec: any) {
  let earnings = 0;
  let deductions = 0;
  let hasAnyValue = false;
  EMP_ME_EARNING_FIELDS.forEach(f => {
    const v = Math.max(0, Number(rec?.[f.key] || 0));
    if (v > 0) hasAnyValue = true;
    earnings += v;
  });
  EMP_ME_DEDUCTION_FIELDS.forEach(f => {
    const v = Math.max(0, Number(rec?.[f.key] || 0));
    if (v > 0) hasAnyValue = true;
    deductions += v;
  });
  earnings = Math.round(earnings * 1000) / 1000;
  deductions = Math.round(deductions * 1000) / 1000;
  const net = Math.round((earnings - deductions) * 1000) / 1000;
  return { earnings, deductions, net, hasAnyValue };
}

function getEmployeeMonthlyEntitlementRecord(year: number, month: number) {
  return currentEmployeeMonthlyEntitlements.find(
    r => Number(r.ent_year) === Number(year) && Number(r.ent_month) === Number(month)
  ) || null;
}

function calculateMonthlySalesCommission(monthlySales: number): { rate: number; ratePctLabel: string; commission: number } {
  const s = Math.max(0, Number(monthlySales) || 0);
  let rate = 0;
  if (s >= 6000) rate = 0.025;
  else if (s >= 4500) rate = 0.020;
  else if (s >= 3000) rate = 0.015;
  else if (s >= 2000) rate = 0.010;
  else rate = 0.000;
  const commission = Math.round(s * rate * 1000) / 1000;
  const ratePctLabel = `${(rate * 100).toFixed(1)}% (${rate.toFixed(3)})`;
  return { rate, ratePctLabel, commission };
}
(window as any).calculateMonthlySalesCommission = calculateMonthlySalesCommission;

function computeEmployeeMonthlyEntitlementForMonth(year: number, month: number) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const round2 = (v: number) => Math.round((Number(v) || 0) * 100) / 100;
  const round3 = (v: number) => Math.round((Number(v) || 0) * 1000) / 1000;
  const monthPrefix = `${year}-${pad(month)}-`;

  const emp = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  const salInput = document.getElementById('empEntSalary') as HTMLInputElement | null;
  const extraInput = document.getElementById('empEntExtraAllowance') as HTMLInputElement | null;
  const socialInput = document.getElementById('empEntSocialSalary') as HTMLInputElement | null;

  const basicSal = salInput && salInput.value !== ''
    ? Math.max(0, parseFloat(salInput.value) || 0)
    : Math.max(0, Number(emp?.salary || 0));
  const extraAllow = extraInput && extraInput.value !== ''
    ? Math.max(0, parseFloat(extraInput.value) || 0)
    : Math.max(0, Number(emp?.extra_allowance || 0));
  const socialSal = socialInput && socialInput.value !== ''
    ? Math.max(0, parseFloat(socialInput.value) || 0)
    : Math.max(0, Number(emp?.social_security_salary || 0));
  const dailyHours = emp && emp.daily_working_hours !== undefined && emp.daily_working_hours !== null && emp.daily_working_hours !== ''
    ? Math.max(0, Number(emp.daily_working_hours) || 8)
    : 8;
  const plannedMonthlyOverride = emp && emp.monthly_working_hours !== undefined && emp.monthly_working_hours !== null && Number(emp.monthly_working_hours) > 0
    ? Number(emp.monthly_working_hours)
    : null;
  const monthlyHoursTarget = plannedMonthlyOverride !== null ? plannedMonthlyOverride : round2(dailyHours * 30);
  const monthlyMinutesTarget = Math.round(monthlyHoursTarget * 60);

  const rates = calculateEmployeeEntitlements(basicSal, dailyHours, extraAllow);
  const ssStatus = resolveEmployeeSocialSecurityStatusForMonth(year, month);

  const { isTerminated, terminationDate } = getActiveEmployeeAttendanceCutoff();
  const isMonthAfterTermination = Boolean(
    isTerminated && terminationDate && `${year}-${pad(month)}-01` > terminationDate
  );

  // 1) تجميع ساعات ودقائق الدوام والعطل الرسمية والأيام فوق 9 ساعات من كشف الدوام مع تسوية نظام الـ 30 يوماً
  const attMonthSummary = computeMonthlyAttendance30DaySummary(year, month);
  const rawWorkMins = attMonthSummary.rawWorkMins;
  const adjustmentMins = attMonthSummary.adjustmentMins;
  const totalWorkMins = attMonthSummary.adjustedWorkMins;
  const totalHolidayMins = attMonthSummary.totalHolidayMins;

  let actualHours = 0;
  let plusHours = 0;
  let minusHours = 0;
  if (adjustmentMins % 60 === 0) {
    actualHours = Math.floor(rawWorkMins / 60);
    plusHours = adjustmentMins > 0 ? adjustmentMins / 60 : 0;
    minusHours = adjustmentMins < 0 ? Math.abs(adjustmentMins) / 60 : 0;
  } else {
    actualHours = Math.floor(totalWorkMins / 60);
  }

  const finalMinutes = totalWorkMins >= monthlyMinutesTarget ? 0 : (totalWorkMins % 60);
  const overtimeMins = monthlyMinutesTarget > 0 ? Math.max(0, totalWorkMins - monthlyMinutesTarget) : 0;
  const overtimeH = Math.floor(overtimeMins / 60);
  const overtimeM = overtimeMins % 60;

  const holidayH = Math.floor(totalHolidayMins / 60);
  const holidayM = totalHolidayMins % 60;
  const overtimeDaysOver9h = isMonthAfterTermination ? 0 : Number(attMonthSummary.overtimeDaysOver9h || 0);

  // 2) تجميع أيام الإجازات السنوية المستبدلة نقداً من جدول الإجازات السنوية حسب تاريخ الشهر
  let monthCashedLeaveDays = 0;
  (currentEmployeeLeavesList || []).forEach((row: any) => {
    const refDate = String(row.from_date || row.to_date || '').trim();
    if (refDate.startsWith(monthPrefix)) {
      const cDays = Math.max(0, Number(row.cashed_days || 0));
      if (cDays > 0) {
        monthCashedLeaveDays += cDays;
      } else {
        const cVal = Math.max(0, Number(row.cash_value || 0));
        if (cVal > 0 && rates.dailyWage > 0) {
          monthCashedLeaveDays += cVal / rates.dailyWage;
        }
      }
    }
  });
  monthCashedLeaveDays = Math.round(monthCashedLeaveDays * 10000) / 10000;

  // 3) تجميع عمولة المبيعات والمسحوبات (السلف) من حركات الموظف لهذا الشهر فقط
  let monthSales = 0;
  let monthAdvances = 0;
  (currentEmployeeDetailTransactions || []).forEach((tx: any) => {
    const txDate = String(tx.date || '').trim();
    if (!txDate.startsWith(monthPrefix)) return;
    const amt = Math.max(0, Number(tx.amount || 0));
    if (tx.type === 'advance') monthAdvances += amt;
    else if (tx.type === 'sale') monthSales += amt;
  });
  monthSales = round3(monthSales);
  monthAdvances = round3(monthAdvances);
  const salesCommInfo = calculateMonthlySalesCommission(monthSales);

  // 4) احتساب الراتب الشهري عبر الدالة المعتمدة calculateMonthlyPayroll
  const payrollInput = {
    salary: basicSal,
    dailyWorkingHours: dailyHours,
    monthlyWorkingHours: plannedMonthlyOverride,
    actualHours,
    plusHours,
    minusHours,
    finalMinutes,
    overtimeDaysOver9h,
    overtimeHours: overtimeH,
    overtimeMinutes: overtimeM,
    holidayHours: holidayH,
    holidayMinutes: holidayM,
    remainingLeaveDays: monthCashedLeaveDays,
    extraAllowance: isMonthAfterTermination ? 0 : extraAllow,
    salesCommission: salesCommInfo.commission,
    socialSecurityStatus: isMonthAfterTermination ? '' : ssStatus,
    socialSecuritySalary: socialSal,
    advancesTotal: monthAdvances
  };

  const payroll = calculateMonthlyPayroll(payrollInput);

  // بند مستحقات الضمان الاجتماعي لحالة "مسجّل مدفوع" (يساوي 0 في حالتي مستجد ومسجّل)
  const social_security_entitlement = (!isMonthAfterTermination && ssStatus === 'مسجّل مدفوع')
    ? round3(socialSal * 0.1425)
    : 0;

  const values: Record<string, number> = {
    month_hours_wage: payroll.month_hours_wage,
    month_minutes_wage: payroll.month_minutes_wage,
    overtime_hours_amount: payroll.overtime_hours_amount,
    overtime_minutes_amount: payroll.overtime_minutes_amount,
    holiday_hours_amount: payroll.holiday_hours_amount,
    holiday_minutes_amount: payroll.holiday_minutes_amount,
    ministerial_overtime_diff: payroll.ministerial_overtime_diff,
    remaining_annual_leave_value: payroll.remaining_annual_leave_value,
    extra_allowance: payroll.extra_allowance,
    social_security_entitlement,
    sales_commission: payroll.sales_commission,
    deduction_social_security: payroll.deduction_social_security,
    deduction_advances: payroll.deduction_advances,
    deduction_incomplete_hours: payroll.deduction_incomplete_hours
  };

  const earningsBeforeCommission = round2(
    payroll.total_entitlements_before_commission + social_security_entitlement
  );
  const earnings = round2(
    payroll.total_entitlements_with_commission + social_security_entitlement
  );
  const deductions = payroll.total_deductions;
  const remainingBeforeCommission = round2(
    payroll.remaining_salary_before_commission + social_security_entitlement
  );
  const net = round2(
    payroll.net_payable_with_commission + social_security_entitlement
  );

  const hasMonthlyActivity = Boolean(
    totalWorkMins > 0 || totalHolidayMins > 0 || monthCashedLeaveDays > 0 || monthSales > 0 || monthAdvances > 0
  );
  const hasAnyValue = Boolean(earnings > 0 || deductions > 0);

  const adjHintSuffix = attMonthSummary.adjustmentMins !== 0
    ? ` — بعد تسوية 30 يوماً (${formatSignedMinutesAsTime(attMonthSummary.adjustmentMins)} لشهر ${attMonthSummary.daysInMonth} يوماً)`
    : '';
  const billedHours = payroll.final_work_hours === 0
    ? 0
    : (dailyHours > 8 && payroll.final_work_hours > 240 ? 240 : payroll.final_work_hours);
  const billedMinutes = payroll.final_work_hours === 0 ? 0 : finalMinutes;

  const hints: Record<string, string> = {
    month_hours_wage: payroll.final_work_hours === 0
      ? `0 ساعة مسجّلة في هذا الشهر`
      : dailyHours > 8 && payroll.final_work_hours > 240
        ? `سقف 240 ساعة (من أصل ${payroll.final_work_hours} ساعة) × أجر الساعة (${formatWageDecimals(rates.hourlyWage, 3)})${adjHintSuffix}`
        : `${billedHours} ساعة × أجر الساعة (${formatWageDecimals(rates.hourlyWage, 3)})${adjHintSuffix}`,
    month_minutes_wage: `${billedMinutes} دقيقة × أجر الدقيقة (${formatWageDecimals(rates.minuteWage, 3)})`,
    overtime_hours_amount: overtimeH > 0
      ? `${overtimeH} ساعة إضافية فوق ${monthlyHoursTarget} ساعة × ${formatWageDecimals(rates.overtimeHourly, 3)}`
      : `0 ساعة إضافية (المقرر الشهري ${monthlyHoursTarget} ساعة)`,
    overtime_minutes_amount: overtimeM > 0
      ? `${overtimeM} دقيقة إضافية × ${formatWageDecimals(rates.overtimeMinute, 3)}`
      : `0 دقيقة إضافية`,
    holiday_hours_amount: `${holidayH} ساعة عطلة رسمية × ${formatWageDecimals(rates.holidayHourly, 3)}`,
    holiday_minutes_amount: `${holidayM} دقيقة عطلة رسمية × ${formatWageDecimals(rates.holidayMinute, 3)}`,
    ministerial_overtime_diff: isMonthAfterTermination
      ? `متوقف بعد تاريخ الانقطاع (${terminationDate})`
      : dailyHours > 8 && payroll.final_work_hours >= monthlyHoursTarget && monthlyHoursTarget > 0
        ? `مرحّل كما هو من معلومات الموظف (دوام ≥ ${monthlyHoursTarget} ساعة: ${rates.extraMultiplier} × ${formatWageDecimals(rates.overtimeHourly, 3)})`
        : dailyHours > 8 && payroll.final_work_hours > 0
          ? `${overtimeDaysOver9h} وحدة فوق 8 ساعات × أجر الساعة الإضافي (${formatWageDecimals(rates.overtimeHourly, 3)})`
          : dailyHours <= 8
            ? `الدوام اليومي ${dailyHours} ساعات (لا ينطبق فرق وزاري)`
            : `لا توجد ساعات دوام مسجّلة في هذا الشهر`,
    remaining_annual_leave_value: monthCashedLeaveDays > 0
      ? `${monthCashedLeaveDays} يوم إجازة مستبدل × أجر اليوم (${formatWageDecimals(rates.dailyWage, 3)})`
      : `0 يوم مستبدل في شهر ${pad(month)}/${year}`,
    extra_allowance: isMonthAfterTermination
      ? `متوقف بعد تاريخ الانقطاع (${terminationDate})`
      : payroll.final_work_hours === 0
        ? `0.000 لعدم وجود ساعات عمل مسجّلة في الشهر`
        : `مرحّل تلقائياً من جدول معلومات الموظف`,
    social_security_entitlement: isMonthAfterTermination
      ? `متوقف بعد تاريخ الانقطاع (${terminationDate})`
      : ssStatus === 'مسجّل مدفوع'
        ? `مسجّل مدفوع: راتب الضمان (${formatWageDecimals(socialSal, 3)}) × 14.25%`
        : `حالة الضمان (${ssStatus}) ← 0.000`,
    sales_commission: monthSales > 0
      ? (salesCommInfo.rate > 0
          ? `مبيعات شهر ${pad(month)}/${year} (${formatWageDecimals(monthSales, 3)} ${getCompanyCurrencySymbol()}) × ${salesCommInfo.ratePctLabel}`
          : `مبيعات شهر ${pad(month)}/${year} (${formatWageDecimals(monthSales, 3)} ${getCompanyCurrencySymbol()}) — 1,999 فما دون ← نسبة 0.000`)
      : `مبيعات شهر ${pad(month)}/${year}: 0.000 ${getCompanyCurrencySymbol()} ← 0.000`,
    deduction_social_security: isMonthAfterTermination
      ? `متوقف بعد تاريخ الانقطاع (${terminationDate})`
      : ssStatus === 'مسجّل'
        ? `مسجّل: راتب الضمان (${formatWageDecimals(socialSal, 3)}) × 7.50%`
        : `حالة الضمان (${ssStatus}) ← 0.000`,
    deduction_advances: `مرحّل تلقائياً من سحوبات وسلف الموظف لشهر ${pad(month)}/${year}`,
    deduction_incomplete_hours: dailyHours > 8 && payroll.final_work_hours > 0 && payroll.final_work_hours < monthlyHoursTarget
      ? `تسوية عدم اكتمال ${monthlyHoursTarget} ساعة (دوام ${payroll.final_work_hours} س و ${billedMinutes} د)`
      : payroll.final_work_hours > 0
        ? `مكتمل أو دوام ≤ 8 ساعات (${payroll.final_work_hours} من أصل ${monthlyHoursTarget} ساعة)`
        : `لا يوجد دوام مسجّل في هذا الشهر بعد`
  };

  return {
    ent_year: year,
    ent_month: month,
    ssStatus,
    payrollInput,
    payroll,
    values,
    hints,
    earningsBeforeCommission,
    earnings,
    deductions,
    remainingBeforeCommission,
    net,
    hasMonthlyActivity,
    hasAnyValue
  };
}
(window as any).computeEmployeeMonthlyEntitlementForMonth = computeEmployeeMonthlyEntitlementForMonth;

function renderEmployeeMonthlyEntMonthsBar() {
  const bar = document.getElementById('empMonthlyEntMonthsBar');
  if (!bar) return;

  bar.innerHTML = EMP_MONTHLY_ENT_MONTHS.map(m => {
    const calc = computeEmployeeMonthlyEntitlementForMonth(activeEmployeeMonthlyEntYear, m.num);
    const isActive = m.num === activeEmployeeMonthlyEntMonth;
    const classes = [
      'emp-me-month-btn',
      isActive ? 'active' : '',
      calc.hasMonthlyActivity ? 'has-data' : ''
    ].filter(Boolean).join(' ');
    const valText = calc.hasAnyValue ? formatWageDecimals(calc.net, 2) : '0.00';
    const valClass = calc.hasAnyValue ? 'emp-me-month-val' : 'emp-me-month-val is-empty';
    const monthSSClass = getSocialSecurityStatusCssClass(calc.ssStatus);
    return `
      <button type="button" class="${classes}" onclick="selectEmployeeMonthlyEntMonth(${m.num})">
        <span class="emp-me-month-name">${m.pad} - ${m.name}</span>
        <span class="${valClass}">${valText}</span>
        <span class="emp-me-month-ss ${monthSSClass}">${escapeHtml(calc.ssStatus)}</span>
      </button>
    `;
  }).join('');
}

function recalcActiveEmployeeMonthlyEntitlementUI() {
  populateActiveEmployeeMonthlyEntitlementForm();
}
(window as any).recalcActiveEmployeeMonthlyEntitlementUI = recalcActiveEmployeeMonthlyEntitlementUI;

function populateActiveEmployeeMonthlyEntitlementForm() {
  const calc = computeEmployeeMonthlyEntitlementForMonth(activeEmployeeMonthlyEntYear, activeEmployeeMonthlyEntMonth);
  const allFields = [...EMP_ME_EARNING_FIELDS, ...EMP_ME_DEDUCTION_FIELDS];
  allFields.forEach(f => {
    const input = document.getElementById(f.inputId) as HTMLInputElement | null;
    if (input) {
      const val = Number(calc.values[f.key] || 0);
      input.value = formatWageDecimals(val, 3);
    }
    const hintEl = document.getElementById(`empMeHint_${f.key}`);
    if (hintEl) {
      hintEl.textContent = calc.hints[f.key] || '';
    }
  });

  const earnBeforeCommEl = document.getElementById('empMeEarningsBeforeCommission');
  const earnEl = document.getElementById('empMeSubtotalEarnings');
  const dedEl = document.getElementById('empMeSubtotalDeductions');
  const remBeforeCommEl = document.getElementById('empMeRemainingBeforeCommission');
  const netEl = document.getElementById('empMeNetTotal');
  const pillEl = document.getElementById('empMonthlyEntNetPill');

  if (earnBeforeCommEl) earnBeforeCommEl.textContent = formatWageDecimals(calc.earningsBeforeCommission, 2);
  if (earnEl) earnEl.textContent = formatWageDecimals(calc.earnings, 2);
  if (dedEl) dedEl.textContent = formatWageDecimals(calc.deductions, 3);
  if (remBeforeCommEl) {
    remBeforeCommEl.textContent = formatWageDecimals(calc.remainingBeforeCommission, 2);
    remBeforeCommEl.style.color = calc.remainingBeforeCommission < 0 ? '#dc2626' : '#0f766e';
  }
  if (netEl) {
    netEl.textContent = formatWageDecimals(calc.net, 2);
    netEl.style.color = calc.net < 0 ? '#dc2626' : '#1e3a8a';
  }

  const monthMeta = EMP_MONTHLY_ENT_MONTHS.find(m => m.num === activeEmployeeMonthlyEntMonth);
  const labelEl = document.getElementById('empMonthlyEntActiveLabel');
  if (labelEl && monthMeta) {
    labelEl.textContent = `شهر ${monthMeta.pad} - ${monthMeta.name} ${activeEmployeeMonthlyEntYear}`;
  }
  if (pillEl) {
    pillEl.textContent = `صافي ${monthMeta ? monthMeta.name : 'الشهر'}: ${formatWageDecimals(calc.net, 2)}`;
  }
  const socialBadgeEl = document.getElementById('empMonthlyEntSocialBadge');
  if (socialBadgeEl) {
    socialBadgeEl.textContent = `حالة الضمان: ${calc.ssStatus}`;
    socialBadgeEl.className = `emp-ss-pill ${getSocialSecurityStatusCssClass(calc.ssStatus)}`;
  }
}

function renderEmployeeMonthlyEntAnnualTable() {
  const thead = document.getElementById('empMonthlyEntAnnualHead');
  const tbody = document.getElementById('empMonthlyEntAnnualBody');
  if (!thead || !tbody) return;

  thead.innerHTML = `
    <tr>
      <th style="text-align: right; min-width: 220px; background: #1e3a5f !important; color: #fff !important;">البند (${activeEmployeeMonthlyEntYear})</th>
      ${EMP_MONTHLY_ENT_MONTHS.map(m => `
        <th style="cursor: pointer; background: ${m.num === activeEmployeeMonthlyEntMonth ? '#0f766e' : '#334155'} !important; color: #fff !important;" onclick="selectEmployeeMonthlyEntMonth(${m.num})" title="انقر لعرض شهر ${m.name}">
          ${m.pad}<br><span style="font-size: 7.5pt; font-weight: 600;">${m.name}</span>
        </th>
      `).join('')}
      <th style="background: #065f46 !important; color: #fff !important; min-width: 90px;">الإجمالي السنوي</th>
    </tr>
  `;

  const monthCalcs = EMP_MONTHLY_ENT_MONTHS.map(m => computeEmployeeMonthlyEntitlementForMonth(activeEmployeeMonthlyEntYear, m.num));
  const rowsHtml: string[] = [];

  const ssCells = monthCalcs.map(c => {
    const cls = getSocialSecurityStatusCssClass(c.ssStatus);
    return `<td style="direction: rtl;"><span class="emp-me-month-ss ${cls}" style="display:inline-block;">${escapeHtml(c.ssStatus)}</span></td>`;
  }).join('');
  rowsHtml.push(`
    <tr style="background: #f8fafc;">
      <td class="emp-me-annual-label" style="color: #1e3a5f; font-weight: 800;">حالة الضمان الاجتماعي</td>
      ${ssCells}
      <td style="color: #64748b; font-weight: 700;">—</td>
    </tr>
  `);

  rowsHtml.push(`
    <tr>
      <td colspan="14" style="text-align: right; direction: rtl; background: #e2e8f0; color: #1e3a5f; font-weight: 900; padding: 0.45rem 0.75rem;">تفصيل الأجور (بالدينار الأردني)</td>
    </tr>
  `);

  EMP_ME_EARNING_FIELDS.forEach(f => {
    let rowTotal = 0;
    const cells = monthCalcs.map(c => {
      const v = Math.max(0, Number(c.values[f.key] || 0));
      rowTotal += v;
      return `<td style="color: ${v > 0 ? '#0f766e' : '#94a3b8'}; font-weight: ${v > 0 ? '700' : '500'};">${v > 0 ? formatWageDecimals(v, 3) : '—'}</td>`;
    }).join('');
    rowsHtml.push(`
      <tr>
        <td class="emp-me-annual-label">${f.label}</td>
        ${cells}
        <td style="font-weight: 800; color: #065f46; background: #f0fdf4;">${formatWageDecimals(rowTotal, 3)}</td>
      </tr>
    `);
  });

  // صف إجمالي المستحقات قبل العمولة
  let yearTotalBeforeComm = 0;
  const earnBeforeCommCells = monthCalcs.map(c => {
    yearTotalBeforeComm += c.earningsBeforeCommission;
    return `<td style="font-weight: 800; color: #0f766e; background: #f0fdfa;">${formatWageDecimals(c.earningsBeforeCommission, 2)}</td>`;
  }).join('');
  yearTotalBeforeComm = Math.round(yearTotalBeforeComm * 100) / 100;
  rowsHtml.push(`
    <tr>
      <td class="emp-me-annual-label" style="background: #f0fdfa; color: #0f766e; font-weight: 800;">إجمالي المستحقات قبل العمولة</td>
      ${earnBeforeCommCells}
      <td style="font-weight: 800; color: #0f766e; background: #ccfbf1;">${formatWageDecimals(yearTotalBeforeComm, 2)}</td>
    </tr>
  `);

  // صف إجمالي تفصيل الأجور مع العمولة لكل شهر
  let yearTotalEarnings = 0;
  const earnSubtotalCells = monthCalcs.map(c => {
    yearTotalEarnings += c.earnings;
    return `<td style="font-weight: 900; color: #065f46; background: #ecfdf5;">${formatWageDecimals(c.earnings, 2)}</td>`;
  }).join('');
  yearTotalEarnings = Math.round(yearTotalEarnings * 100) / 100;
  rowsHtml.push(`
    <tr>
      <td class="emp-me-annual-label" style="background: #ecfdf5; color: #065f46; font-weight: 900;">إجمالي تفصيل الأجور (مع العمولة)</td>
      ${earnSubtotalCells}
      <td style="font-weight: 900; color: #065f46; background: #d1fae5;">${formatWageDecimals(yearTotalEarnings, 2)}</td>
    </tr>
  `);

  rowsHtml.push(`
    <tr>
      <td colspan="14" style="text-align: right; direction: rtl; background: #fee2e2; color: #7f1d1d; font-weight: 900; padding: 0.45rem 0.75rem;">اقتطاعات الراتب (بالدينار الأردني)</td>
    </tr>
  `);

  EMP_ME_DEDUCTION_FIELDS.forEach(f => {
    let rowTotal = 0;
    const cells = monthCalcs.map(c => {
      const v = Math.max(0, Number(c.values[f.key] || 0));
      rowTotal += v;
      return `<td style="color: ${v > 0 ? '#b91c1c' : '#94a3b8'}; font-weight: ${v > 0 ? '700' : '500'};">${v > 0 ? formatWageDecimals(v, 3) : '—'}</td>`;
    }).join('');
    rowsHtml.push(`
      <tr>
        <td class="emp-me-annual-label">${f.label}</td>
        ${cells}
        <td style="font-weight: 800; color: #991b1b; background: #fef2f2;">${formatWageDecimals(rowTotal, 3)}</td>
      </tr>
    `);
  });

  // صف إجمالي الاقتطاعات
  let yearTotalDeductions = 0;
  const dedSubtotalCells = monthCalcs.map(c => {
    yearTotalDeductions += c.deductions;
    return `<td style="font-weight: 900; color: #991b1b; background: #fef2f2;">${formatWageDecimals(c.deductions, 3)}</td>`;
  }).join('');
  rowsHtml.push(`
    <tr>
      <td class="emp-me-annual-label" style="background: #fef2f2; color: #991b1b; font-weight: 900;">إجمالي اقتطاعات الراتب</td>
      ${dedSubtotalCells}
      <td style="font-weight: 900; color: #991b1b; background: #fecaca;">${formatWageDecimals(yearTotalDeductions, 3)}</td>
    </tr>
  `);

  // صف المتبقي من الراتب قبل العمولة
  const yearTotalRemBeforeComm = Math.round(monthCalcs.reduce((acc, c) => acc + c.remainingBeforeCommission, 0) * 100) / 100;
  const remBeforeCommCells = monthCalcs.map(c => {
    return `<td style="font-weight: 800; color: ${c.remainingBeforeCommission < 0 ? '#dc2626' : '#0f766e'}; background: #f8fafc;">${formatWageDecimals(c.remainingBeforeCommission, 2)}</td>`;
  }).join('');
  rowsHtml.push(`
    <tr>
      <td class="emp-me-annual-label" style="background: #f8fafc; color: #0f766e; font-weight: 800;">المتبقي من الراتب قبل العمولة</td>
      ${remBeforeCommCells}
      <td style="font-weight: 800; color: ${yearTotalRemBeforeComm < 0 ? '#dc2626' : '#0f766e'}; background: #e2e8f0;">${formatWageDecimals(yearTotalRemBeforeComm, 2)}</td>
    </tr>
  `);

  // صف صافي المستحقات مع العمولة لكل شهر
  const yearTotalNet = Math.round(monthCalcs.reduce((acc, c) => acc + c.net, 0) * 100) / 100;
  const netCells = monthCalcs.map(c => {
    return `<td style="font-weight: 900; color: ${c.net < 0 ? '#dc2626' : '#1e3a8a'}; background: #eff6ff;">${formatWageDecimals(c.net, 2)}</td>`;
  }).join('');
  rowsHtml.push(`
    <tr>
      <td class="emp-me-annual-label" style="background: #eff6ff; color: #1e3a8a; font-weight: 900;">صافي المستحقات والأجور (مع العمولة)</td>
      ${netCells}
      <td style="font-weight: 900; color: ${yearTotalNet < 0 ? '#dc2626' : '#1e3a8a'}; background: #dbeafe;">${formatWageDecimals(yearTotalNet, 2)}</td>
    </tr>
  `);

  tbody.innerHTML = rowsHtml.join('');
}

function setEmployeeMonthlyEntViewMode(mode: 'single' | 'annual') {
  activeEmployeeMonthlyEntViewMode = mode === 'annual' ? 'annual' : 'single';
  const singleView = document.getElementById('empMonthlyEntSingleView');
  const annualView = document.getElementById('empMonthlyEntAnnualView');
  const btnSingle = document.getElementById('btnEmpMeViewSingle');
  const btnAnnual = document.getElementById('btnEmpMeViewAnnual');

  if (singleView) singleView.style.display = activeEmployeeMonthlyEntViewMode === 'single' ? 'block' : 'none';
  if (annualView) annualView.style.display = activeEmployeeMonthlyEntViewMode === 'annual' ? 'block' : 'none';
  if (btnSingle) btnSingle.className = activeEmployeeMonthlyEntViewMode === 'single' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
  if (btnAnnual) btnAnnual.className = activeEmployeeMonthlyEntViewMode === 'annual' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';

  if (activeEmployeeMonthlyEntViewMode === 'annual') {
    renderEmployeeMonthlyEntAnnualTable();
  }
}
(window as any).setEmployeeMonthlyEntViewMode = setEmployeeMonthlyEntViewMode;

function selectEmployeeMonthlyEntMonth(monthNum: number) {
  const m = Math.max(1, Math.min(12, parseInt(String(monthNum), 10) || 1));
  activeEmployeeMonthlyEntMonth = m;
  renderEmployeeMonthlyEntMonthsBar();
  populateActiveEmployeeMonthlyEntitlementForm();
  if (activeEmployeeMonthlyEntViewMode === 'annual') {
    setEmployeeMonthlyEntViewMode('single');
  }
}
(window as any).selectEmployeeMonthlyEntMonth = selectEmployeeMonthlyEntMonth;

function onEmployeeMonthlyEntYearChange() {
  const yearEl = document.getElementById('empMonthlyEntYearFilter') as HTMLSelectElement | null;
  activeEmployeeMonthlyEntYear = parseInt(yearEl?.value || String(new Date().getFullYear()), 10) || new Date().getFullYear();
  renderEmployeeMonthlyEntMonthsBar();
  populateActiveEmployeeMonthlyEntitlementForm();
  if (activeEmployeeMonthlyEntViewMode === 'annual') {
    renderEmployeeMonthlyEntAnnualTable();
  }
}
(window as any).onEmployeeMonthlyEntYearChange = onEmployeeMonthlyEntYearChange;

async function loadEmployeeMonthlyEntitlements(empId: any) {
  try {
    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth() + 1;
    const yearEl = document.getElementById('empMonthlyEntYearFilter') as HTMLSelectElement | null;
    if (yearEl && Array.from(yearEl.options).some(o => o.value === String(curYear))) {
      yearEl.value = String(curYear);
    }
    activeEmployeeMonthlyEntYear = parseInt(yearEl?.value || String(curYear), 10) || curYear;
    activeEmployeeMonthlyEntMonth = curMonth;
    setEmployeeMonthlyEntViewMode('single');

    const res = await fetch('/api/modules/employees/' + empId + '/monthly-entitlements');
    if (!res.ok) throw new Error('تعذر جلب المستحقات الشهرية');
    const rows = await res.json();
    currentEmployeeMonthlyEntitlements = Array.isArray(rows) ? rows : [];
  } catch (err) {
    console.error('Error loading employee monthly entitlements:', err);
    currentEmployeeMonthlyEntitlements = [];
  }
  renderEmployeeMonthlyEntMonthsBar();
  populateActiveEmployeeMonthlyEntitlementForm();
  renderEmployeeMonthlyEntAnnualTable();
}
(window as any).loadEmployeeMonthlyEntitlements = loadEmployeeMonthlyEntitlements;

async function saveActiveEmployeeMonthlyEntitlement(showExplicitToast: boolean = false) {
  if (!activeEmployeeDetailId) return;
  const calc = computeEmployeeMonthlyEntitlementForMonth(activeEmployeeMonthlyEntYear, activeEmployeeMonthlyEntMonth);
  const payload: any = {
    ent_year: activeEmployeeMonthlyEntYear,
    ent_month: activeEmployeeMonthlyEntMonth,
    payrollInput: calc.payrollInput,
    ...calc.values
  };

  populateActiveEmployeeMonthlyEntitlementForm();

  try {
    const res = await fetch('/api/modules/employees/' + activeEmployeeDetailId + '/monthly-entitlements', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('تعذر حفظ مستحقات الشهر');
    const saved = await res.json();

    const idx = currentEmployeeMonthlyEntitlements.findIndex(
      r => Number(r.ent_year) === Number(activeEmployeeMonthlyEntYear) && Number(r.ent_month) === Number(activeEmployeeMonthlyEntMonth)
    );
    if (idx >= 0) {
      currentEmployeeMonthlyEntitlements[idx] = saved;
    } else {
      currentEmployeeMonthlyEntitlements.push(saved);
    }

    renderEmployeeMonthlyEntMonthsBar();
    renderEmployeeMonthlyEntAnnualTable();

    const monthMeta = EMP_MONTHLY_ENT_MONTHS.find(m => m.num === activeEmployeeMonthlyEntMonth);
    const monthLabel = monthMeta ? `${monthMeta.name} ${activeEmployeeMonthlyEntYear}` : String(activeEmployeeMonthlyEntMonth);
    notifyToastSafe(
      showExplicitToast
        ? `تم تثبيت وحفظ مستحقات وأجور شهر ${monthLabel} في قاعدة البيانات بنجاح!`
        : `تم حفظ مستحقات شهر ${monthLabel} تلقائياً`
    );
  } catch (err) {
    console.error('Error saving monthly entitlement:', err);
    alert('حدث خطأ أثناء حفظ مستحقات وأجور الشهر');
  }
}
(window as any).saveActiveEmployeeMonthlyEntitlement = saveActiveEmployeeMonthlyEntitlement;

// ============================================================================
// الإجازات السنوية وجدول كشف الإجازات لكل موظف
// ============================================================================
function addMonthsToIsoDateClient(isoDate: string, months: number): string {
  const s = String(isoDate || '').trim();
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const y = parseInt(match[1], 10);
  const m = parseInt(match[2], 10) - 1;
  const d = parseInt(match[3], 10);
  const targetMonthIndex = m + months;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDay);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${targetYear}-${pad(targetMonth + 1)}-${pad(clampedDay)}`;
}

function getActiveEmployeeDailyWageForLeaves(): number {
  const emp = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  const salInput = document.getElementById('empEntSalary') as HTMLInputElement | null;
  const basicSal = salInput && salInput.value !== '' ? (parseFloat(salInput.value) || 0) : Number(emp?.salary || 0);
  const dailyHours = emp && emp.daily_working_hours !== undefined && emp.daily_working_hours !== null && emp.daily_working_hours !== ''
    ? Number(emp.daily_working_hours)
    : 8;
  return calculateEmployeeEntitlements(basicSal, dailyHours, 0).dailyWage;
}

function parseIsoDateToUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function computeAnnualLeaveEntitlementClient(officialHireDate: string) {
  const off = String(officialHireDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(off)) {
    return {
      days: 14,
      completedYears: 0,
      hasDate: false,
      totalSinceHire: 0,
      breakdownNote: 'أدخل تاريخ مباشرة العمل للاحتساب'
    };
  }
  const emp = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const isTerminated = Boolean(
    emp &&
    emp.employment_status === 'منقطع عن العمل' &&
    emp.termination_date &&
    /^\d{4}-\d{2}-\d{2}$/.test(String(emp.termination_date))
  );
  const refIso = isTerminated ? String(emp.termination_date) : todayIso;

  // إذا كان التاريخ المرجعي قبل أو يساوي تاريخ التعيين الرسمي (لا يزال في فترة التجربة)
  if (refIso <= off) {
    return {
      days: 14,
      completedYears: 0,
      hasDate: true,
      totalSinceHire: 0,
      breakdownNote: 'لم يبدأ التعيين الرسمي بعد'
    };
  }

  // حساب عدد السنوات الكاملة من تاريخ التعيين الرسمي حتى التاريخ المرجعي
  const [oy, om, od] = off.split('-').map(Number);
  const [ry, rm, rd] = refIso.split('-').map(Number);
  let completedYears = ry - oy;
  if (rm < om || (rm === om && rd < od)) {
    completedYears -= 1;
  }
  completedYears = Math.max(0, completedYears);
  while (completedYears > 0 && addMonthsToIsoDateClient(off, completedYears * 12) > refIso) {
    completedYears -= 1;
  }
  while (addMonthsToIsoDateClient(off, (completedYears + 1) * 12) <= refIso) {
    completedYears += 1;
  }

  const fiveYearsDate = addMonthsToIsoDateClient(off, 60);
  const days = (fiveYearsDate && refIso >= fiveYearsDate) ? 21 : 14;

  // حساب رصيد الإجازات الإجمالي منذ التعيين الرسمي:
  // أول 5 سنوات × 14 يوم، وما بعدها × 21 يوم + نسبة وتناسب لكسور السنة الجارية (المادة 61 من قانون العمل الأردني)
  const firstTierYears = Math.min(completedYears, 5);
  const secondTierYears = Math.max(0, completedYears - 5);
  const lastAnnivIso = addMonthsToIsoDateClient(off, completedYears * 12);
  const nextAnnivIso = addMonthsToIsoDateClient(off, (completedYears + 1) * 12);

  const elapsedDaysInCurrentYear = Math.max(
    0,
    Math.round((parseIsoDateToUtcMs(refIso) - parseIsoDateToUtcMs(lastAnnivIso)) / 86400000)
  );
  const totalDaysInCurrentYear = Math.max(
    1,
    Math.round((parseIsoDateToUtcMs(nextAnnivIso) - parseIsoDateToUtcMs(lastAnnivIso)) / 86400000)
  );
  const partialYearRate = completedYears >= 5 ? 21 : 14;
  const partialYearDays = (elapsedDaysInCurrentYear / totalDaysInCurrentYear) * partialYearRate;
  const partialDaysRounded = Math.round(partialYearDays * 100) / 100;

  const totalSinceHire = Math.round(((firstTierYears * 14) + (secondTierYears * 21) + partialYearDays) * 100) / 100;

  const parts: string[] = [];
  if (firstTierYears > 0) parts.push(`${firstTierYears}×14`);
  if (secondTierYears > 0) parts.push(`${secondTierYears}×21`);
  if (partialDaysRounded > 0) parts.push(`كسر السنة ${partialDaysRounded}`);
  let breakdownNote = parts.length > 0 ? parts.join(' + ') : '0 يوم';
  if (isTerminated) {
    breakdownNote += ` (حتى ${refIso})`;
  }

  return { days, completedYears, hasDate: true, totalSinceHire, breakdownNote };
}

function computeInclusiveLeaveDays(fromDate: string, toDate: string): number | null {
  const f = String(fromDate || '').trim();
  const t = String(toDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const [fy, fm, fd] = f.split('-').map(Number);
  const [ty, tm, td] = t.split('-').map(Number);
  const utcFrom = Date.UTC(fy, fm - 1, fd);
  const utcTo = Date.UTC(ty, tm - 1, td);
  if (utcTo < utcFrom) return null;
  return Math.round((utcTo - utcFrom) / 86400000) + 1;
}

function recalcEmployeeLeavesSummaryUI() {
  const startInput = document.getElementById('empLeaveStartDate') as HTMLInputElement | null;
  const officialEl = document.getElementById('empLeaveOfficialDate');
  const entitlementEl = document.getElementById('empLeaveAnnualEntitlement');
  const serviceNoteEl = document.getElementById('empLeaveServiceYearsNote');
  const totalSinceHireEl = document.getElementById('empLeaveTotalSinceHire');
  const totalSinceHireNoteEl = document.getElementById('empLeaveTotalSinceHireNote');
  const remainingEl = document.getElementById('empLeaveRemainingDays');
  const availableNoteEl = document.getElementById('empLeaveAvailableNote');
  const pillEl = document.getElementById('empLeavesRemainingPill');

  const startDate = String(startInput?.value || '').trim();
  const officialDate = startDate ? addMonthsToIsoDateClient(startDate, 3) : '';
  if (officialEl) officialEl.textContent = officialDate || '-';

  const entInfo = computeAnnualLeaveEntitlementClient(officialDate);
  if (entitlementEl) entitlementEl.textContent = `${entInfo.days} يوم`;
  if (serviceNoteEl) {
    serviceNoteEl.textContent = entInfo.hasDate
      ? `مدة الخدمة من التعيين الرسمي: ${entInfo.completedYears} سنة (${entInfo.days === 21 ? '5 سنوات فأكثر' : '5 سنوات فأقل'})`
      : '5 سنوات فأقل: 14 يوم | 5 فأكثر: 21 يوم';
  }

  if (totalSinceHireEl) {
    totalSinceHireEl.textContent = `${entInfo.totalSinceHire} يوم`;
  }
  if (totalSinceHireNoteEl) {
    totalSinceHireNoteEl.textContent = entInfo.breakdownNote;
  }

  // احتساب إجمالي الإجازات الممنوحة والمدفوع بدلاً عنها في كامل الجدول
  let totalLeaveDays = 0;
  let totalCashedDays = 0;
  let totalCashValue = 0;

  (currentEmployeeLeavesList || []).forEach((row: any) => {
    const lDays = Number(row.leave_days || 0);
    const cDays = Number(row.cashed_days || 0);
    const cVal = Number(row.cash_value || 0);
    totalLeaveDays += lDays;
    totalCashedDays += cDays;
    totalCashValue += cVal;
  });

  totalLeaveDays = Math.round(totalLeaveDays * 100) / 100;
  totalCashedDays = Math.round(totalCashedDays * 100) / 100;
  totalCashValue = Math.round(totalCashValue * 100) / 100;

  const totalUsedDays = Math.round((totalLeaveDays + totalCashedDays) * 100) / 100;
  const remaining = Math.round((entInfo.totalSinceHire - totalUsedDays) * 100) / 100;

  if (remainingEl) {
    remainingEl.textContent = `${remaining} يوم`;
    remainingEl.style.color = remaining < 0 ? '#dc2626' : '#065f46';
  }
  if (availableNoteEl) {
    availableNoteEl.textContent = `منذ التعيين: ${entInfo.totalSinceHire} يوم | الممنوح والمدفوع بدله: ${totalUsedDays} يوم`;
  }
  if (pillEl) {
    pillEl.textContent = `المتبقي: ${remaining} يوم`;
  }

  // تحديث تذييل جدول كشف الإجازات
  const tfoot = document.getElementById('empLeavesStatementFoot');
  if (tfoot) {
    if (!currentEmployeeLeavesList || currentEmployeeLeavesList.length === 0) {
      tfoot.innerHTML = '';
    } else {
      tfoot.innerHTML = `
        <tr style="background: #f1f5f9; font-weight: 800;">
          <td style="text-align: center; color: #0f766e;">${totalLeaveDays} يوم</td>
          <td colspan="2" style="text-align: center; color: #334155;">إجمالي كشف الإجازات (${currentEmployeeLeavesList.length} سطر)</td>
          <td style="text-align: center; color: #7c3aed;">${totalCashedDays} يوم</td>
          <td style="text-align: center; color: #059669; direction: ltr;">${formatWageDecimals(totalCashValue, 2)}</td>
          <td></td>
        </tr>
      `;
    }
  }
}
(window as any).recalcEmployeeLeavesSummaryUI = recalcEmployeeLeavesSummaryUI;

function renderEmployeeLeavesTable() {
  const tbody = document.getElementById('empLeavesStatementBody');
  if (!tbody) return;

  if (!Array.isArray(currentEmployeeLeavesList) || currentEmployeeLeavesList.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 1.1rem; color: #94a3b8;">لا توجد إجازات أو استبدالات نقدية مسجلة حالياً. اضغط (+ إضافة سطر إجازة / بدل نقدي) للتسجيل.</td></tr>';
    recalcEmployeeLeavesSummaryUI();
    return;
  }

  tbody.innerHTML = '';
  // ترتيب كشف الإجازات من الأقدم إلى الأحدث
  const sortedLeaves = [...currentEmployeeLeavesList].sort((a: any, b: any) => {
    const da = String(a.from_date || a.to_date || '9999-99-99').trim() || '9999-99-99';
    const db = String(b.from_date || b.to_date || '9999-99-99').trim() || '9999-99-99';
    if (da !== db) return da.localeCompare(db);
    const ta = String(a.to_date || '9999-99-99').trim() || '9999-99-99';
    const tb = String(b.to_date || '9999-99-99').trim() || '9999-99-99';
    if (ta !== tb) return ta.localeCompare(tb);
    return Number(a.id || 0) - Number(b.id || 0);
  });
  sortedLeaves.forEach((row: any) => {
    const tr = document.createElement('tr');
    const leaveDaysVal = Number(row.leave_days || 0);
    const cashedDaysVal = Number(row.cashed_days || 0);
    const cashVal = Number(row.cash_value || 0);

    tr.innerHTML = `
      <td style="text-align: center;">
        <input type="number" step="any" min="0" class="form-input" id="empLeaveDays_${row.id}" value="${leaveDaysVal > 0 ? leaveDaysVal : ''}" placeholder="0" onchange="onEmployeeLeaveRowChange(${row.id}, 'leave_days', this.value)" style="text-align: center; font-weight: 700; color: #0f766e; direction: ltr;">
      </td>
      <td style="text-align: center;">
        <input type="date" min="1950-01-01" max="2099-12-31" class="form-input" id="empLeaveFrom_${row.id}" value="${escapeHtml(row.from_date || '')}" onchange="onEmployeeLeaveRowChange(${row.id}, 'from_date', this.value, false)" onblur="onEmployeeLeaveRowChange(${row.id}, 'from_date', this.value, true)" style="text-align: center; font-weight: 600;">
      </td>
      <td style="text-align: center;">
        <input type="date" min="1950-01-01" max="2099-12-31" class="form-input" id="empLeaveTo_${row.id}" value="${escapeHtml(row.to_date || '')}" onchange="onEmployeeLeaveRowChange(${row.id}, 'to_date', this.value, false)" onblur="onEmployeeLeaveRowChange(${row.id}, 'to_date', this.value, true)" style="text-align: center; font-weight: 600;">
      </td>
      <td style="text-align: center;">
        <input type="number" step="any" min="0" class="form-input" id="empLeaveCashed_${row.id}" value="${cashedDaysVal > 0 ? cashedDaysVal : ''}" placeholder="0" onchange="onEmployeeLeaveRowChange(${row.id}, 'cashed_days', this.value)" style="text-align: center; font-weight: 700; color: #7c3aed; direction: ltr;">
      </td>
      <td style="text-align: center;">
        <input type="number" step="any" min="0" class="form-input erp-locked-field" id="empLeaveCashVal_${row.id}" value="${cashVal > 0 ? cashVal.toFixed(2) : ''}" placeholder="0.00" readonly tabindex="-1" title="خانة محسوبة تلقائياً (أيام الاستبدال × أجر اليوم) — لا يمكن التعديل اليدوي" style="text-align: center; font-weight: 800; color: #059669; direction: ltr;">
      </td>
      <td style="text-align: center;">
        <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteEmployeeLeaveRow(${row.id})">✕</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  recalcEmployeeLeavesSummaryUI();
}

async function loadEmployeeLeaves(empId: any) {
  try {
    const res = await fetch('/api/modules/employees/' + empId + '/leaves');
    if (!res.ok) throw new Error('تعذر جلب الإجازات');
    const data = await res.json();
    currentEmployeeLeavesMeta = data?.meta || null;
    currentEmployeeLeavesList = Array.isArray(data?.leaves) ? data.leaves : [];

    const startInput = document.getElementById('empLeaveStartDate') as HTMLInputElement | null;
    if (startInput) startInput.value = currentEmployeeLeavesMeta?.hire_date || '';

    const target = currentEmployeesList.find(item => Number(item.id) === Number(empId));
    if (target && currentEmployeeLeavesMeta) {
      target.hire_date = currentEmployeeLeavesMeta.hire_date || '';
      target.official_hire_date = currentEmployeeLeavesMeta.official_hire_date || '';
    }

    renderEmployeeLeavesTable();
  } catch (err) {
    console.error('Error loading employee leaves:', err);
    currentEmployeeLeavesList = [];
    renderEmployeeLeavesTable();
  }
}
(window as any).loadEmployeeLeaves = loadEmployeeLeaves;

async function saveEmployeeLeaveMeta() {
  if (!activeEmployeeDetailId) return;
  const startInput = document.getElementById('empLeaveStartDate') as HTMLInputElement | null;
  const hireDate = String(startInput?.value || '').trim();
  // منع الحفظ المبكر أثناء كتابة السنة في خانة التاريخ (قبل اكتمال 4 أرقام مثل 1950-2099)
  if (hireDate) {
    const ym = hireDate.match(/^(\d{4})-\d{2}-\d{2}$/);
    const yNum = ym ? parseInt(ym[1], 10) : 0;
    if (!ym || yNum < 1950 || yNum > 2099) return;
  }
  const officialHireDate = hireDate ? addMonthsToIsoDateClient(hireDate, 3) : '';

  recalcEmployeeLeavesSummaryUI();

  try {
    const res = await fetch('/api/modules/employees/' + activeEmployeeDetailId, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hire_date: hireDate,
        official_hire_date: officialHireDate
      })
    });
    if (!res.ok) throw new Error('تعذر حفظ بيانات الإجازات');
    const updated = await res.json();
    const target = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
    if (target) {
      target.hire_date = updated?.hire_date ?? hireDate;
      target.official_hire_date = updated?.official_hire_date ?? officialHireDate;
    }
    notifyToastSafe('تم حفظ بيانات مباشرة العمل ورصيد الإجازات بنجاح!');
  } catch (err) {
    console.error('Error saving employee leave meta:', err);
    alert('حدث خطأ أثناء حفظ بيانات الإجازات');
  }
}
(window as any).saveEmployeeLeaveMeta = saveEmployeeLeaveMeta;

async function addEmployeeLeaveRow() {
  if (!activeEmployeeDetailId) return;
  try {
    const res = await fetch('/api/modules/employees/' + activeEmployeeDetailId + '/leaves', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_year: new Date().getFullYear(),
        leave_days: 0,
        from_date: '',
        to_date: '',
        cashed_days: 0,
        cash_value: 0
      })
    });
    if (!res.ok) throw new Error('تعذر إضافة سطر الإجازة');
    const created = await res.json();
    currentEmployeeLeavesList.push(created);
    renderEmployeeLeavesTable();
    const focusEl = document.getElementById(`empLeaveFrom_${created.id}`) as HTMLInputElement | null;
    if (focusEl) focusEl.focus();
  } catch (err) {
    console.error('Error adding employee leave row:', err);
    alert('حدث خطأ أثناء إضافة سطر إجازة جديد');
  }
}
(window as any).addEmployeeLeaveRow = addEmployeeLeaveRow;

async function onEmployeeLeaveRowChange(leaveId: number, field: string, rawValue: any, shouldResort: boolean = false) {
  const row = currentEmployeeLeavesList.find((r: any) => Number(r.id) === Number(leaveId));
  if (!row) return;

  if (field === 'cash_value') {
    return;
  }
  if (field === 'from_date' || field === 'to_date') {
    const cleanDate = String(rawValue || '').trim();
    // أثناء كتابة السنة في خانة التاريخ يطلق المتصفح onchange بعد أول رقم (مثل 0002) — ننتظر اكتمال السنة (1950-2099)
    if (cleanDate) {
      const ym = cleanDate.match(/^(\d{4})-\d{2}-\d{2}$/);
      const yNum = ym ? parseInt(ym[1], 10) : 0;
      if (!ym || yNum < 1950 || yNum > 2099) {
        return;
      }
    }
    const unchanged = String(row[field] || '').trim() === cleanDate;
    row[field] = cleanDate;
    // احتساب عدد الأيام تلقائياً عند تغيير التاريخ فقط إذا تغيّر التاريخ فعلاً، مع بقاء خانة عدد الأيام مفتوحة للتعديل اليدوي
    if (!unchanged) {
      const calcDays = computeInclusiveLeaveDays(row.from_date, row.to_date);
      if (calcDays !== null) {
        row.leave_days = calcDays;
        const daysInput = document.getElementById(`empLeaveDays_${leaveId}`) as HTMLInputElement | null;
        if (daysInput) daysInput.value = String(calcDays);
      }
    }
    if (row.from_date && /^\d{4}/.test(row.from_date)) {
      row.leave_year = parseInt(row.from_date.slice(0, 4), 10);
    }
    if (unchanged && shouldResort) {
      renderEmployeeLeavesTable();
      return;
    }
  } else if (field === 'leave_days') {
    row.leave_days = Math.max(0, Math.round((parseFloat(rawValue) || 0) * 100) / 100);
  } else if (field === 'cashed_days') {
    const cDays = Math.max(0, parseFloat(rawValue) || 0);
    row.cashed_days = cDays;
    // احتساب قيمة الإجازات المستبدلة نقداً تلقائياً = عدد الأيام × أجر اليوم
    const dailyWage = getActiveEmployeeDailyWageForLeaves();
    const autoCashVal = Math.round(cDays * dailyWage * 100) / 100;
    row.cash_value = autoCashVal;
    const cashValInput = document.getElementById(`empLeaveCashVal_${leaveId}`) as HTMLInputElement | null;
    if (cashValInput) cashValInput.value = autoCashVal > 0 ? autoCashVal.toFixed(2) : '';
  }

  recalcEmployeeLeavesSummaryUI();
  refreshMonthlyEntitlementSocialStatusUI();
  // إعادة الترتيب من الأقدم إلى الأحدث عند مغادرة خانة التاريخ (onblur) فقط حتى لا ينقطع الكتابة داخل خانة السنة
  if (shouldResort && (field === 'from_date' || field === 'to_date')) {
    renderEmployeeLeavesTable();
  }

  try {
    const res = await fetch('/api/modules/employee-leaves/' + leaveId, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leave_year: row.leave_year || new Date().getFullYear(),
        leave_days: row.leave_days || 0,
        from_date: row.from_date || '',
        to_date: row.to_date || '',
        cashed_days: row.cashed_days || 0,
        cash_value: row.cash_value || 0
      })
    });
    if (!res.ok) throw new Error('تعذر حفظ سجل الإجازة');
    notifyToastSafe('تم حفظ سجل الإجازة بنجاح');
  } catch (err) {
    console.error('Error updating employee leave row:', err);
    alert('حدث خطأ أثناء حفظ التعديل على الإجازة');
  }
}
(window as any).onEmployeeLeaveRowChange = onEmployeeLeaveRowChange;

async function deleteEmployeeLeaveRow(leaveId: number) {
  if (!confirm('هل أنت متأكد من حذف هذا السطر من كشف الإجازات؟')) return;
  try {
    const res = await fetch('/api/modules/employee-leaves/' + leaveId, { method: 'DELETE' });
    if (!res.ok) throw new Error('تعذر حذف سجل الإجازة');
    currentEmployeeLeavesList = currentEmployeeLeavesList.filter((r: any) => Number(r.id) !== Number(leaveId));
    renderEmployeeLeavesTable();
    refreshMonthlyEntitlementSocialStatusUI();
    notifyToastSafe('تم حذف سطر الإجازة بنجاح');
  } catch (err) {
    console.error('Error deleting employee leave row:', err);
    alert('حدث خطأ أثناء حذف السطر');
  }
}
(window as any).deleteEmployeeLeaveRow = deleteEmployeeLeaveRow;

// ============================================================================
// كشف الدوام والحضور والمغادرات لكل موظف
// ============================================================================
// ============================================================================
// العطل الرسمية المعتمدة حكومياً في المملكة الأردنية الهاشمية
// ============================================================================
const JORDAN_OFFICIAL_HOLIDAY_OPTIONS: string[] = [
  'رأس السنة الميلادية',
  'أول أيام عيد الفطر',
  'ثاني أيام عيد الفطر',
  'ثالث أيام عيد الفطر',
  'عيد العمال العالمي',
  'عيد الاستقلال',
  'أول أيام عيد الأضحى',
  'ثاني أيام عيد الأضحى',
  'ثالث أيام عيد الأضحى',
  'رابع أيام عيد الأضحى',
  'رأس السنة الهجرية',
  'المولد النبوي الشريف',
  'عيد الميلاد المجيد',
  'عطلة رسمية أخرى'
];

// تواريخ العطل الرسمية الهجرية المعلنة في المملكة الأردنية الهاشمية (2025 - 2027)
// عيد الفطر: أول وثاني وثالث أيام العيد (3 أيام) | عيد الأضحى: أول وثاني وثالث ورابع أيام العيد (4 أيام) | بدون وقفة عرفة
// ولأي أعوام أخرى يتم الاحتساب تلقائياً عبر تقويم أم القرى الهجري
const JORDAN_DECLARED_HIJRI_HOLIDAYS: Record<string, string> = {
  // 2025
  '2025-03-31': 'أول أيام عيد الفطر',
  '2025-04-01': 'ثاني أيام عيد الفطر',
  '2025-04-02': 'ثالث أيام عيد الفطر',
  '2025-06-06': 'أول أيام عيد الأضحى',
  '2025-06-07': 'ثاني أيام عيد الأضحى',
  '2025-06-08': 'ثالث أيام عيد الأضحى',
  '2025-06-09': 'رابع أيام عيد الأضحى',
  '2025-06-26': 'رأس السنة الهجرية',
  '2025-09-04': 'المولد النبوي الشريف',
  // 2026
  '2026-03-20': 'أول أيام عيد الفطر',
  '2026-03-21': 'ثاني أيام عيد الفطر',
  '2026-03-22': 'ثالث أيام عيد الفطر',
  '2026-05-27': 'أول أيام عيد الأضحى',
  '2026-05-28': 'ثاني أيام عيد الأضحى',
  '2026-05-29': 'ثالث أيام عيد الأضحى',
  '2026-05-30': 'رابع أيام عيد الأضحى',
  '2026-06-16': 'رأس السنة الهجرية',
  '2026-08-25': 'المولد النبوي الشريف',
  // 2027
  '2027-03-09': 'أول أيام عيد الفطر',
  '2027-03-10': 'ثاني أيام عيد الفطر',
  '2027-03-11': 'ثالث أيام عيد الفطر',
  '2027-05-16': 'أول أيام عيد الأضحى',
  '2027-05-17': 'ثاني أيام عيد الأضحى',
  '2027-05-18': 'ثالث أيام عيد الأضحى',
  '2027-05-19': 'رابع أيام عيد الأضحى',
  '2027-06-06': 'رأس السنة الهجرية',
  '2027-08-14': 'المولد النبوي الشريف'
};

function getJordanOfficialHolidayName(isoDate: string): string {
  const s = String(isoDate || '').trim();
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';

  const year = parseInt(match[1], 10);
  const mmdd = `${match[2]}-${match[3]}`;

  // 1. العطل الميلادية الثابتة سنوياً في المملكة الأردنية الهاشمية
  if (mmdd === '01-01') return 'رأس السنة الميلادية';
  if (mmdd === '05-01') return 'عيد العمال العالمي';
  if (mmdd === '05-25') return 'عيد الاستقلال';
  if (mmdd === '12-25') return 'عيد الميلاد المجيد';

  // 2. العطل الهجرية الرسمية المعلنة للأعوام 2025-2027
  if (JORDAN_DECLARED_HIJRI_HOLIDAYS[s]) {
    return JORDAN_DECLARED_HIJRI_HOLIDAYS[s];
  }
  if (year >= 2025 && year <= 2027) {
    return '';
  }

  // 3. احتساب تلقائي للعطل الهجرية في الأعوام الأخرى (2028 وما بعدها وغيرها)
  try {
    const utcDate = new Date(Date.UTC(year, parseInt(match[2], 10) - 1, parseInt(match[3], 10), 12, 0, 0));
    const parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
      month: 'numeric',
      day: 'numeric',
      timeZone: 'UTC'
    }).formatToParts(utcDate);
    const hMonth = parseInt(parts.find(p => p.type === 'month')?.value || '0', 10);
    const hDay = parseInt(parts.find(p => p.type === 'day')?.value || '0', 10);

    if (hMonth === 1 && hDay === 1) return 'رأس السنة الهجرية';
    if (hMonth === 3 && hDay === 12) return 'المولد النبوي الشريف';
    if (hMonth === 10 && hDay === 1) return 'أول أيام عيد الفطر';
    if (hMonth === 10 && hDay === 2) return 'ثاني أيام عيد الفطر';
    if (hMonth === 10 && hDay === 3) return 'ثالث أيام عيد الفطر';
    if (hMonth === 12 && hDay === 10) return 'أول أيام عيد الأضحى';
    if (hMonth === 12 && hDay === 11) return 'ثاني أيام عيد الأضحى';
    if (hMonth === 12 && hDay === 12) return 'ثالث أيام عيد الأضحى';
    if (hMonth === 12 && hDay === 13) return 'رابع أيام عيد الأضحى';
  } catch (e) {
    // fallback silently
  }
  return '';
}

function buildOfficialHolidayOptionsHtml(selectedVal: string): string {
  const cleanSel = String(selectedVal || '').trim();
  let html = `<option value="" ${!cleanSel ? 'selected' : ''}>—</option>`;
  let found = !cleanSel;
  JORDAN_OFFICIAL_HOLIDAY_OPTIONS.forEach(opt => {
    const isSel = cleanSel === opt;
    if (isSel) found = true;
    html += `<option value="${escapeHtml(opt)}" ${isSel ? 'selected' : ''}>${escapeHtml(opt)}</option>`;
  });
  if (!found && cleanSel) {
    html += `<option value="${escapeHtml(cleanSel)}" selected>${escapeHtml(cleanSel)}</option>`;
  }
  return html;
}

function styleOfficialHolidaySelect(selectEl: HTMLSelectElement | null) {
  if (!selectEl) return;
  if (String(selectEl.value || '').trim()) {
    selectEl.style.color = '#0369a1';
    selectEl.style.backgroundColor = '#e0f2fe';
    selectEl.style.borderColor = '#7dd3fc';
  } else {
    selectEl.style.color = '#334155';
    selectEl.style.backgroundColor = '#ffffff';
    selectEl.style.borderColor = '';
  }
}

function getArabicWeekdayForDate(isoDate: string): string {
  const s = String(isoDate || '').trim();
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const dt = new Date(Date.UTC(parseInt(match[1], 10), parseInt(match[2], 10) - 1, parseInt(match[3], 10)));
  const days = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  return days[dt.getUTCDay()] || '';
}

function computeMinutesDiffBetweenTimes(startTime: string, endTime: string): number | null {
  const s = String(startTime || '').trim();
  const e = String(endTime || '').trim();
  const sm = s.match(/^(\d{1,2}):(\d{2})$/);
  const em = e.match(/^(\d{1,2}):(\d{2})$/);
  if (!sm || !em) return null;
  const startMin = parseInt(sm[1], 10) * 60 + parseInt(sm[2], 10);
  let endMin = parseInt(em[1], 10) * 60 + parseInt(em[2], 10);
  if (endMin < startMin) endMin += 24 * 60;
  return endMin - startMin;
}

function hoursToExactMinutes(hours: any): number {
  const num = Number(hours) || 0;
  if (num <= 0) return 0;
  return Math.round(num * 60);
}

function minutesToDecimalHours(minutes: number): number {
  if (!minutes || minutes <= 0) return 0;
  return Math.round((minutes / 60) * 10000) / 10000;
}

function formatHoursAsTime(hours: any): string {
  const totalMins = hoursToExactMinutes(hours);
  const hh = Math.floor(totalMins / 60);
  const mm = totalMins % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function parseTimeDurationToHours(rawVal: any): number {
  const s = String(rawVal ?? '').trim();
  if (!s || s === '-' || s === '—') return 0;
  const hm = s.match(/^(\d{1,4})\s*:\s*(\d{1,2})$/);
  if (hm) {
    const h = parseInt(hm[1], 10);
    const m = parseInt(hm[2], 10);
    if (!isNaN(h) && !isNaN(m) && h >= 0 && m >= 0) {
      return minutesToDecimalHours(h * 60 + m);
    }
  }
  const num = parseFloat(s);
  if (!isNaN(num) && num > 0) {
    return minutesToDecimalHours(Math.round(num * 60));
  }
  return 0;
}

const attendanceDateSaveQueue = new Map<string, Promise<any>>();
let activeAttendanceSavesCount = 0;
let attendanceLoadSeq = 0;

function isUserEditingAttendanceTable(): boolean {
  const tbody = document.getElementById('empAttendanceBody');
  const activeEl = document.activeElement as HTMLElement | null;
  if (!tbody || !activeEl) return false;
  if (!tbody.contains(activeEl)) return false;
  const tag = activeEl.tagName;
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

function getSelectedAttendanceYear(): number {
  const yearEl = document.getElementById('empAttendanceYearFilter') as HTMLSelectElement | null;
  const parsed = parseInt(yearEl?.value || '', 10);
  if (!isNaN(parsed) && parsed >= 2000 && parsed <= 2100) return parsed;
  return new Date().getFullYear();
}

function getActiveEmployeeAttendanceCutoff(): { isTerminated: boolean; terminationDate: string } {
  const emp = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  const isTerminated = String(emp?.employment_status || '').trim() === 'منقطع عن العمل';
  const rawDate = String(emp?.termination_date || '').trim();
  const terminationDate = isTerminated && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : '';
  return { isTerminated, terminationDate };
}

function getAttendanceByDateMap(): Map<string, any> {
  const map = new Map<string, any>();
  const list = Array.isArray(currentEmployeeAttendanceList) ? currentEmployeeAttendanceList : [];
  const scoreRow = (r: any) => {
    let s = 0;
    if (String(r?.check_in || '').trim()) s += 4;
    if (String(r?.check_out || '').trim()) s += 4;
    if (String(r?.lunch_out || '').trim()) s += 2;
    if (String(r?.lunch_in || '').trim()) s += 2;
    if (String(r?.break_out || '').trim()) s += 1;
    if (String(r?.break_in || '').trim()) s += 1;
    if (Number(r?.work_hours || 0) > 0) s += 2;
    if (String(r?.official_holiday || '').trim()) s += 2;
    if (String(r?.leave_status || '').trim()) s += 2;
    if (String(r?.notes || '').trim()) s += 1;
    return s;
  };
  list.forEach((r: any) => {
    const wd = String(r?.work_date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(wd)) return;
    const prev = map.get(wd);
    if (!prev || scoreRow(r) > scoreRow(prev) || (scoreRow(r) === scoreRow(prev) && Number(r.id || 0) > Number(prev.id || 0))) {
      map.set(wd, r);
    }
  });
  return map;
}

function getFilteredEmployeeAttendanceRows(): any[] {
  const year = getSelectedAttendanceYear();
  const monthEl = document.getElementById('empAttendanceMonthFilter') as HTMLSelectElement | null;
  const monthFilter = String(monthEl?.value || 'all').trim();
  const { isTerminated, terminationDate } = getActiveEmployeeAttendanceCutoff();
  const savedByDate = getAttendanceByDateMap();

  const pad = (n: number) => String(n).padStart(2, '0');
  const startMonth = monthFilter !== 'all' && /^\d{2}$/.test(monthFilter) ? parseInt(monthFilter, 10) : 1;
  const endMonth = monthFilter !== 'all' && /^\d{2}$/.test(monthFilter) ? parseInt(monthFilter, 10) : 12;

  const rows: any[] = [];
  for (let m = startMonth; m <= endMonth; m++) {
    const daysInMonth = new Date(Date.UTC(year, m, 0)).getUTCDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const isoDate = `${year}-${pad(m)}-${pad(d)}`;
      // في حال كان الموظف منقطعاً عن العمل نقف عند تاريخ انقطاعه ولا نُظهر الأيام التي تليه
      if (isTerminated && terminationDate && isoDate > terminationDate) {
        break;
      }
      const saved = savedByDate.get(isoDate);
      if (saved) {
        rows.push(saved);
      } else {
        rows.push({
          id: null,
          work_date: isoDate,
          check_in: '',
          break_out: '',
          break_in: '',
          lunch_out: '',
          lunch_in: '',
          check_out: '',
          official_holiday: '',
          leave_status: '',
          holiday_hours: 0,
          work_hours: 0,
          first_leave_hours: 0,
          second_leave_hours: 0,
          lunch_break_hours: 0,
          final_work_hours: 0,
          notes: ''
        });
      }
    }
    if (isTerminated && terminationDate && `${year}-${pad(m)}-01` > terminationDate) {
      break;
    }
  }
  return rows;
}

function formatSignedMinutesAsTime(mins: number): string {
  const m = Math.round(Number(mins) || 0);
  if (m === 0) return '00:00';
  const sign = m > 0 ? '+' : '−';
  return `${sign}${formatHoursAsTime(Math.abs(m) / 60)}`;
}

// احتساب ملخص الدوام الشهري وفق قاعدة نظام الـ 30 يوماً (قانون العمل):
// - 31 يوماً ← خصم يوم (−ساعات العمل اليومية المقررة)
// - 28 يوماً ← إضافة يومين (+2 × ساعات العمل اليومية المقررة)
// - 29 يوماً ← إضافة يوم (+ساعات العمل اليومية المقررة)
// - 30 يوماً ← بدون تعديل
// - يُشترط أن يكون الدوام مثبّتاً من بداية الشهر (اليوم 1 أو 2 كحد أقصى) حتى نهايته؛
//   أما إذا بدأ الموظف بتسجيل الدخول بعد يومين أو أكثر من بداية الشهر (اليوم 3 فأكثر) فيُعد مستجداً ولا تُطبّق التسوية في ذلك الشهر.
function computeMonthlyAttendance30DaySummary(year: number, month: number) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthPrefix = `${year}-${pad(month)}-`;
  const monthEndIso = `${year}-${pad(month)}-${pad(daysInMonth)}`;

  const emp = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  const dailyHours = emp && emp.daily_working_hours !== undefined && emp.daily_working_hours !== null && emp.daily_working_hours !== ''
    ? Math.max(0, Number(emp.daily_working_hours))
    : 8;

  const { isTerminated, terminationDate } = getActiveEmployeeAttendanceCutoff();
  const attMap = getAttendanceByDateMap();

  let rawWorkMins = 0;
  let totalHolidayMins = 0;
  let workedDaysCount = 0;
  let rawOvertimeDaysOver9h = 0;
  let firstActivityDay: number | null = null;
  let lastActivityDay: number | null = null;

  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${monthPrefix}${pad(d)}`;
    if (isTerminated && terminationDate && iso > terminationDate) break;
    const row = attMap.get(iso);
    if (!row) continue;

    const fMins = hoursToExactMinutes(row.final_work_hours);
    const hMins = hoursToExactMinutes(row.holiday_hours);
    const hasCheckIn = Boolean(String(row.check_in || '').trim());
    const hasLeave = Boolean(String(row.leave_status || '').trim());

    rawWorkMins += fMins;
    totalHolidayMins += hMins;
    if (hasCheckIn || fMins > 0) workedDaysCount++;
    if (dailyHours > 8 && fMins >= 9 * 60) {
      const dayExtraOver8 = Math.min(Math.max(1, dailyHours - 8), Math.floor(fMins / 60) - 8);
      rawOvertimeDaysOver9h += dayExtraOver8;
    }

    if (hasCheckIn || fMins > 0 || hasLeave) {
      if (firstActivityDay === null) firstActivityDay = d;
      lastActivityDay = d;
    }
  }

  const hasActivity = rawWorkMins > 0 && firstActivityDay !== null && lastActivityDay !== null;
  const startedAtBeginning = firstActivityDay !== null && firstActivityDay <= 2;
  const reachedEndOfMonth = lastActivityDay !== null && lastActivityDay >= (daysInMonth - 1);
  const terminatedMidMonth = Boolean(isTerminated && terminationDate && terminationDate < monthEndIso);

  const isEligible = hasActivity && startedAtBeginning && reachedEndOfMonth && !terminatedMidMonth;
  const adjustmentDays = isEligible ? (30 - daysInMonth) : 0;
  const adjustmentMins = Math.round(adjustmentDays * dailyHours * 60);
  const adjustedWorkMins = Math.max(0, rawWorkMins + adjustmentMins);
  const extraHoursPerDay = dailyHours > 8 ? Math.max(1, dailyHours - 8) : 0;
  const maxMonthlyOvertimeDaysOver9h = dailyHours > 8 ? Math.max(0, Math.round(dailyHours * 30 - 240)) : 0;
  const overtimeDaysOver9h = dailyHours > 8 && rawOvertimeDaysOver9h > 0
    ? Math.max(
        0,
        Math.min(
          maxMonthlyOvertimeDaysOver9h,
          rawOvertimeDaysOver9h + (isEligible ? adjustmentDays * extraHoursPerDay : 0)
        )
      )
    : 0;

  let statusNote = '';
  if (isEligible) {
    if (daysInMonth === 31) {
      statusNote = `تسوية نظام 30 يوماً (شهر 31 يوماً): خصم يوم واحد (${formatSignedMinutesAsTime(adjustmentMins)})`;
    } else if (daysInMonth === 28) {
      statusNote = `تسوية نظام 30 يوماً (شهر 28 يوماً): إضافة يومين (${formatSignedMinutesAsTime(adjustmentMins)})`;
    } else if (daysInMonth === 29) {
      statusNote = `تسوية نظام 30 يوماً (شهر 29 يوماً): إضافة يوم واحد (${formatSignedMinutesAsTime(adjustmentMins)})`;
    } else {
      statusNote = `شهر 30 يوماً — بدون تسوية`;
    }
  } else if (hasActivity) {
    if (!startedAtBeginning && firstActivityDay !== null) {
      statusNote = `مستجد في هذا الشهر (بدأ الدوام في اليوم ${firstActivityDay}) — لا تُطبّق تسوية الـ 30 يوماً وتبدأ من الشهر التالي`;
    } else if (terminatedMidMonth) {
      statusNote = `منقطع خلال الشهر (${terminationDate}) — لا تُطبّق تسوية الـ 30 يوماً`;
    } else if (!reachedEndOfMonth) {
      statusNote = `الشهر غير مكتمل حتى آخر يوم (آخر يوم مثبّت: ${lastActivityDay} من ${daysInMonth}) — لا تُطبّق تسوية الـ 30 يوماً بعد`;
    }
  }

  return {
    year,
    month,
    daysInMonth,
    dailyHours,
    rawWorkMins,
    totalHolidayMins,
    workedDaysCount,
    firstActivityDay,
    lastActivityDay,
    hasActivity,
    startedAtBeginning,
    reachedEndOfMonth,
    terminatedMidMonth,
    isEligible,
    adjustmentDays,
    adjustmentMins,
    adjustedWorkMins,
    rawOvertimeDaysOver9h,
    overtimeDaysOver9h,
    statusNote
  };
}
(window as any).computeMonthlyAttendance30DaySummary = computeMonthlyAttendance30DaySummary;

function updateEmployeeAttendanceSummaryUI(precomputedRows?: any[]) {
  const rows = precomputedRows || getFilteredEmployeeAttendanceRows();
  const year = getSelectedAttendanceYear();
  const monthEl = document.getElementById('empAttendanceMonthFilter') as HTMLSelectElement | null;
  const monthFilter = String(monthEl?.value || 'all').trim();
  const { isTerminated, terminationDate } = getActiveEmployeeAttendanceCutoff();

  let sumHolidayMins = 0;
  let sumWorkMins = 0;
  let sumFirstLeaveMins = 0;
  let sumSecondLeaveMins = 0;
  let sumLunchBreakMins = 0;
  let sumFinalMins = 0;
  let holidayDaysCount = 0;
  let leaveDaysCount = 0;
  let workedDaysCount = 0;

  rows.forEach((r: any) => {
    const fMins = hoursToExactMinutes(r.final_work_hours);
    sumHolidayMins += hoursToExactMinutes(r.holiday_hours);
    sumWorkMins += hoursToExactMinutes(r.work_hours);
    sumFirstLeaveMins += hoursToExactMinutes(r.first_leave_hours);
    sumSecondLeaveMins += hoursToExactMinutes(r.second_leave_hours);
    sumLunchBreakMins += hoursToExactMinutes(r.lunch_break_hours);
    sumFinalMins += fMins;
    if (String(r.official_holiday || '').trim()) holidayDaysCount++;
    if (String(r.leave_status || '').trim()) leaveDaysCount++;
    if (String(r.check_in || '').trim() || fMins > 0) workedDaysCount++;
  });

  // احتساب تسوية نظام الـ 30 يوماً للشهر المحدد أو لكافة أشهر السنة المعروضة
  let totalAdjustmentMins = 0;
  let adjustmentSummaryText = '';
  let showAdjustmentNoteRow = false;

  if (monthFilter !== 'all' && /^\d{2}$/.test(monthFilter)) {
    const mNum = parseInt(monthFilter, 10);
    const mSum = computeMonthlyAttendance30DaySummary(year, mNum);
    totalAdjustmentMins = mSum.adjustmentMins;
    adjustmentSummaryText = mSum.statusNote;
    showAdjustmentNoteRow = Boolean(mSum.hasActivity && (mSum.adjustmentMins !== 0 || (mSum.daysInMonth !== 30 && mSum.statusNote)));
  } else {
    let adjustedMonthsCount = 0;
    const parts: string[] = [];
    for (let m = 1; m <= 12; m++) {
      const mSum = computeMonthlyAttendance30DaySummary(year, m);
      if (mSum.adjustmentMins !== 0) {
        totalAdjustmentMins += mSum.adjustmentMins;
        adjustedMonthsCount++;
        const mMeta = EMP_MONTHLY_ENT_MONTHS.find(x => x.num === m);
        parts.push(`${mMeta ? mMeta.name : m} (${formatSignedMinutesAsTime(mSum.adjustmentMins)})`);
      }
    }
    if (adjustedMonthsCount > 0) {
      showAdjustmentNoteRow = true;
      adjustmentSummaryText = `تسوية نظام 30 يوماً للأشهر المكتملة (${adjustedMonthsCount} شهر): ${parts.join(' ، ')}`;
    }
  }

  const adjustedFinalMins = Math.max(0, sumFinalMins + totalAdjustmentMins);

  const pillEl = document.getElementById('empAttendanceTotalHoursPill');
  if (pillEl) pillEl.textContent = `${formatHoursAsTime(adjustedFinalMins / 60)} ساعة`;

  const rangeInfoEl = document.getElementById('empAttendanceRangeInfo');
  if (rangeInfoEl) {
    if (isTerminated && terminationDate) {
      rangeInfoEl.textContent = `⛔ متوقف عند تاريخ الانقطاع: ${terminationDate} (${rows.length} يوم معروض | ${workedDaysCount} يوم دوام)`;
      rangeInfoEl.style.background = '#fee2e2';
      rangeInfoEl.style.color = '#991b1b';
    } else {
      rangeInfoEl.textContent = `📅 أيام عام ${year}: ${rows.length} يوم (${workedDaysCount} يوم دوام مسجّل)`;
      rangeInfoEl.style.background = '#e2e8f0';
      rangeInfoEl.style.color = '#1e3a5f';
    }
  }

  const tfoot = document.getElementById('empAttendanceFoot');
  if (tfoot) {
    if (rows.length === 0) {
      tfoot.innerHTML = '';
    } else {
      const adjColor = totalAdjustmentMins < 0 ? '#b91c1c' : totalAdjustmentMins > 0 ? '#047857' : '#92400e';
      const adjBg = totalAdjustmentMins < 0 ? '#fef2f2' : totalAdjustmentMins > 0 ? '#ecfdf5' : '#fffbeb';
      const adjRowHtml = showAdjustmentNoteRow
        ? `
          <tr style="background: ${adjBg}; font-weight: 800;">
            <td colspan="15" style="text-align: right; color: ${adjColor}; padding-right: 0.9rem;">⚖️ ${escapeHtml(adjustmentSummaryText)}</td>
            <td style="text-align: center; color: ${adjColor}; direction: ltr; font-weight: 900;">${formatSignedMinutesAsTime(totalAdjustmentMins)}</td>
            <td colspan="2" style="text-align: center; font-size: 0.78rem; color: ${adjColor};">قاعدة 30 يوماً</td>
          </tr>
        `
        : '';

      const finalApprovedRowHtml = totalAdjustmentMins !== 0
        ? `
          <tr style="background: #eff6ff; font-weight: 900; border-top: 2px solid #1e3a5f;">
            <td colspan="15" style="text-align: right; color: #1e3a8a; padding-right: 0.9rem;">✅ الإجمالي النهائي المعتمد لساعات العمل (بعد تسوية نظام 30 يوماً)</td>
            <td style="text-align: center; color: #1e3a8a; background: #dbeafe; direction: ltr; font-size: 10.5pt;">${formatHoursAsTime(adjustedFinalMins / 60)}</td>
            <td colspan="2"></td>
          </tr>
        `
        : '';

      tfoot.innerHTML = `
        <tr style="background: #f1f5f9; font-weight: 800;">
          <td colspan="8" style="text-align: center; color: #1e293b;">الإجمالي الفعلي (${rows.length} يوم | دوام فعلي: ${workedDaysCount} يوم)</td>
          <td style="text-align: center; color: #0284c7;">${holidayDaysCount} يوم</td>
          <td style="text-align: center; color: #b45309;">${leaveDaysCount} يوم</td>
          <td style="text-align: center; color: #0284c7; direction: ltr;">${formatHoursAsTime(sumHolidayMins / 60)}</td>
          <td style="text-align: center; color: #1e293b; direction: ltr;">${formatHoursAsTime(sumWorkMins / 60)}</td>
          <td style="text-align: center; color: #7c3aed; direction: ltr;">${formatHoursAsTime(sumFirstLeaveMins / 60)}</td>
          <td style="text-align: center; color: #7c3aed; direction: ltr;">${formatHoursAsTime(sumSecondLeaveMins / 60)}</td>
          <td style="text-align: center; color: #0369a1; background: #f0f9ff; direction: ltr;">${formatHoursAsTime(sumLunchBreakMins / 60)}</td>
          <td style="text-align: center; color: #065f46; background: #ecfdf5; direction: ltr;">${formatHoursAsTime(sumFinalMins / 60)}</td>
          <td colspan="2"></td>
        </tr>
        ${adjRowHtml}
        ${finalApprovedRowHtml}
      `;
    }
  }
}

let globalLunchFreeMinutes: number = 30;
(window as any).syncGlobalLunchFreeMinutes = function(mins: number) {
  if (Number.isFinite(Number(mins)) && Number(mins) >= 0) {
    globalLunchFreeMinutes = Math.min(180, Math.max(0, Math.round(Number(mins))));
    if (activeEmployeeDetailId) renderEmployeeAttendanceTable();
  }
};

function isActiveEmployeeLunchAllowed(): boolean {
  const activeEmpObj = (currentEmployeesList || []).find((e: any) => Number(e.id) === Number(activeEmployeeDetailId));
  if (!activeEmpObj) return true;
  const v = activeEmpObj.lunch_break_allowed;
  return !(v === false || v === 0 || v === '0' || v === 'false');
}

function getActiveEmployeeLunchFreeMinutes(): number {
  if (!isActiveEmployeeLunchAllowed()) return 0;
  const activeEmpObj = (currentEmployeesList || []).find((e: any) => Number(e.id) === Number(activeEmployeeDetailId));
  if (
    activeEmpObj &&
    activeEmpObj.lunch_free_minutes !== null &&
    activeEmpObj.lunch_free_minutes !== undefined &&
    String(activeEmpObj.lunch_free_minutes).trim() !== ''
  ) {
    const n = Number(activeEmpObj.lunch_free_minutes);
    if (Number.isFinite(n) && n >= 0) return Math.min(180, Math.round(n));
  }
  return globalLunchFreeMinutes;
}

function renderEmployeeAttendanceTable() {
  const tbody = document.getElementById('empAttendanceBody');
  if (!tbody) return;

  const rows = getFilteredEmployeeAttendanceRows();
  const { isTerminated, terminationDate } = getActiveEmployeeAttendanceCutoff();
  if (rows.length === 0) {
    const emptyMsg = isTerminated && terminationDate
      ? `الموظف منقطع عن العمل بتاريخ ${terminationDate} — لا توجد أيام تُعرض في الفترة المحددة بعد تاريخ الانقطاع.`
      : 'لا توجد أيام في الفترة المحددة.';
    tbody.innerHTML = `<tr><td colspan="18" style="text-align: center; padding: 1.25rem; color: #991b1b; font-weight: 700;">${emptyMsg}</td></tr>`;
    updateEmployeeAttendanceSummaryUI(rows);
    return;
  }

  const activeEmpObj = (currentEmployeesList || []).find((e: any) => Number(e.id) === Number(activeEmployeeDetailId));
  const defaultEmpArrival = normalizeArrivalHHMM(activeEmpObj?.scheduled_arrival_time || '09:00') || '09:00';
  const defaultEmpArrival2 = normalizeArrivalHHMM(activeEmpObj?.scheduled_arrival_time_2 || '');
  const lunchAllowed = isActiveEmployeeLunchAllowed();
  const effectiveLunchFreeMins = getActiveEmployeeLunchFreeMinutes();
  const autoArrivalBadge = document.getElementById('empAutoArrivalSummaryBadge');
  if (autoArrivalBadge) {
    const lunchSummaryText = lunchAllowed
      ? `🍽️ استراحة غداء مجانية: ${effectiveLunchFreeMins} د`
      : '🚫 استراحة غداء: غير مصرّح';
    autoArrivalBadge.textContent = defaultEmpArrival2
      ? `⏰ مواعيد الوصول المعتمدة (تلقائي — الأقرب للدخول): ${defaultEmpArrival}  |  ${defaultEmpArrival2}  •  ${lunchSummaryText}`
      : `⏰ موعد الوصول المعتمد (تلقائي): ${defaultEmpArrival}  •  ${lunchSummaryText}`;
  }

  const parseHHMM = (t: string) => {
    const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  };

  const formatDiffMinsAr = (mins: number) => {
    const abs = Math.abs(Math.round(mins));
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    if (h > 0 && m > 0) return `${h} س ${m} د`;
    if (h > 0) return `${h} س`;
    return `${m} د`;
  };

  const htmlParts: string[] = [];
  rows.forEach((row: any) => {
    const wd = String(row.work_date || '');
    const key = wd.replace(/[^0-9-]/g, '');
    const dayName = getArabicWeekdayForDate(wd);
    const isFriday = dayName === 'الجمعة';
    const hHours = Number(row.holiday_hours || 0);
    const wHours = Number(row.work_hours || 0);
    const fLeave = Number(row.first_leave_hours || 0);
    const sLeave = Number(row.second_leave_hours || 0);
    const lBreak = Number(row.lunch_break_hours || 0);
    const finalH = Number(row.final_work_hours || 0);
    const lockEmptyLunch = !lunchAllowed && !row.lunch_out && !row.lunch_in && lBreak <= 0;

    const lunchTotalMins = computeMinutesDiffBetweenTimes(row.lunch_out || '', row.lunch_in || '');
    const lunchDeductMins = hoursToExactMinutes(lBreak);
    let lunchBadgeHtml = '';
    if (row.lunch_out && !row.lunch_in) {
      lunchBadgeHtml = `<div style="margin-top: 2px; font-size: 0.68rem; font-weight: 800; color: #92400e; background: #fef3c7; border-radius: 4px; padding: 1px 4px; text-align: center;">🍽️ في مغادرة غداء (${escapeHtml(row.lunch_out)})</div>`;
    } else if (lunchTotalMins !== null && lunchTotalMins > 0) {
      if (lunchDeductMins > 0) {
        lunchBadgeHtml = `<div style="margin-top: 2px; font-size: 0.68rem; font-weight: 800; color: #b91c1c; background: #fee2e2; border-radius: 4px; padding: 1px 4px; text-align: center;">🍽️ ${lunchTotalMins} د (خصم ${lunchDeductMins} د)</div>`;
      } else {
        lunchBadgeHtml = `<div style="margin-top: 2px; font-size: 0.68rem; font-weight: 800; color: #047857; background: #dcfce7; border-radius: 4px; padding: 1px 4px; text-align: center;">🍽️ ${lunchTotalMins} د (مجانية)</div>`;
      }
    } else if (row.lunch_out && row.lunch_in && lunchTotalMins === 0) {
      lunchBadgeHtml = `<div style="margin-top: 2px; font-size: 0.68rem; font-weight: 800; color: #047857; background: #dcfce7; border-radius: 4px; padding: 1px 4px; text-align: center;">🍽️ أقل من دقيقة (مجانية)</div>`;
    }
    const offHol = String(row.official_holiday || '').trim();
    const lvStat = String(row.leave_status || '').trim();
    const rowSched = normalizeArrivalHHMM(row.scheduled_arrival_time || '');
    const closestSuggested = row.check_in
      ? resolveClosestScheduledArrival(row.check_in, defaultEmpArrival, defaultEmpArrival2)
      : defaultEmpArrival;
    const effectiveSched = rowSched || closestSuggested;
    const isCustomDaySched = Boolean(
      rowSched &&
      rowSched !== defaultEmpArrival &&
      (!defaultEmpArrival2 || rowSched !== defaultEmpArrival2)
    );

    let arrivalBadgeHtml = '';
    const checkInMins = parseHHMM(row.check_in || '');
    const schedMins = parseHHMM(effectiveSched);
    if (checkInMins !== null && schedMins !== null) {
      const diff = checkInMins - schedMins;
      if (diff > 0) {
        arrivalBadgeHtml = `<div style="margin-top: 2px; font-size: 0.7rem; font-weight: 800; color: #b91c1c; background: #fee2e2; border-radius: 4px; padding: 1px 4px; text-align: center;">⚠️ متأخر ${formatDiffMinsAr(diff)}</div>`;
      } else if (diff < 0) {
        arrivalBadgeHtml = `<div style="margin-top: 2px; font-size: 0.7rem; font-weight: 800; color: #1d4ed8; background: #dbeafe; border-radius: 4px; padding: 1px 4px; text-align: center;">⏰ مبكر ${formatDiffMinsAr(diff)}</div>`;
      } else {
        arrivalBadgeHtml = `<div style="margin-top: 2px; font-size: 0.7rem; font-weight: 800; color: #047857; background: #dcfce7; border-radius: 4px; padding: 1px 4px; text-align: center;">✅ في الموعد</div>`;
      }
    }

    const hasAnyData = Boolean(
      row.id ||
      row.check_in ||
      row.check_out ||
      row.break_out ||
      row.break_in ||
      row.lunch_out ||
      row.lunch_in ||
      offHol ||
      lvStat ||
      hHours > 0 ||
      wHours > 0 ||
      fLeave > 0 ||
      sLeave > 0 ||
      lBreak > 0 ||
      row.notes
    );

    const rowBgStyle = isFriday ? 'background-color: #fffbeb;' : '';
    const holidayStyle = offHol
      ? 'text-align: center; font-weight: 700; color: #0369a1; background-color: #e0f2fe; border-color: #7dd3fc;'
      : 'text-align: center; font-weight: 700;';

    const suggestedButtonsHtml = defaultEmpArrival2
      ? `<div style="display: flex; gap: 3px; justify-content: center; margin-top: 3px;">
           <button type="button" onclick="onEmployeeAttendanceDateChange('${key}', 'scheduled_arrival_time', '${escapeHtml(defaultEmpArrival)}')" title="اعتماد الموعد المقترح الأول" style="font-size: 0.68rem; font-weight: 800; padding: 1px 5px; border-radius: 4px; cursor: pointer; direction: ltr; border: 1px solid ${effectiveSched === defaultEmpArrival ? '#2563eb' : '#cbd5e1'}; background: ${effectiveSched === defaultEmpArrival ? '#2563eb' : '#ffffff'}; color: ${effectiveSched === defaultEmpArrival ? '#ffffff' : '#334155'};">${escapeHtml(defaultEmpArrival)}</button>
           <button type="button" onclick="onEmployeeAttendanceDateChange('${key}', 'scheduled_arrival_time', '${escapeHtml(defaultEmpArrival2)}')" title="اعتماد الموعد المقترح الثاني" style="font-size: 0.68rem; font-weight: 800; padding: 1px 5px; border-radius: 4px; cursor: pointer; direction: ltr; border: 1px solid ${effectiveSched === defaultEmpArrival2 ? '#0f766e' : '#cbd5e1'}; background: ${effectiveSched === defaultEmpArrival2 ? '#0f766e' : '#ffffff'}; color: ${effectiveSched === defaultEmpArrival2 ? '#ffffff' : '#334155'};">${escapeHtml(defaultEmpArrival2)}</button>
         </div>`
      : '';

    htmlParts.push(`
      <tr style="${rowBgStyle}">
        <td style="white-space: nowrap;">
          <div style="font-weight: 800; color: #1e293b; direction: ltr; font-size: 9.8pt;">${escapeHtml(wd)}</div>
          <div style="font-size: 0.76rem; font-weight: 700; color: ${isFriday ? '#b45309' : '#475569'}; margin-top: 1px;">${escapeHtml(dayName || '-')}</div>
        </td>
        <td style="background: ${isCustomDaySched ? '#eff6ff' : '#f8fafc'};">
          <input type="time" class="form-input" id="empAttScheduled_${key}" value="${escapeHtml(effectiveSched)}" onchange="onEmployeeAttendanceDateChange('${key}', 'scheduled_arrival_time', this.value)" title="موعد وصول الموظف لهذا اليوم (مرتبط تلقائياً بإعدادات الحضور QR)" style="text-align: center; direction: ltr; font-weight: 700; color: #1e40af; border-color: ${isCustomDaySched ? '#60a5fa' : '#cbd5e1'};">
          ${suggestedButtonsHtml}
        </td>
        <td>
          <input type="time" class="form-input" id="empAttIn_${key}" value="${escapeHtml(row.check_in || '')}" onchange="onEmployeeAttendanceDateChange('${key}', 'check_in', this.value)" style="text-align: center; direction: ltr;">
          ${arrivalBadgeHtml}
        </td>
        <td>
          <input type="time" class="form-input" id="empAttBreakOut_${key}" value="${escapeHtml(row.break_out || '')}" onchange="onEmployeeAttendanceDateChange('${key}', 'break_out', this.value)" style="text-align: center; direction: ltr;">
        </td>
        <td>
          <input type="time" class="form-input" id="empAttBreakIn_${key}" value="${escapeHtml(row.break_in || '')}" onchange="onEmployeeAttendanceDateChange('${key}', 'break_in', this.value)" style="text-align: center; direction: ltr;">
        </td>
        ${lockEmptyLunch
          ? `<td style="background: #f8fafc; text-align: center;" title="غير مصرّح لهذا الموظف باستراحة غداء"><span style="font-size: 0.72rem; font-weight: 700; color: #94a3b8;">غير مصرّح</span></td>
        <td style="background: #f8fafc; text-align: center;" title="غير مصرّح لهذا الموظف باستراحة غداء"><span style="font-size: 0.72rem; font-weight: 700; color: #94a3b8;">—</span></td>`
          : `<td style="background: #f0f9ff;">
          <input type="time" class="form-input" id="empAttLunchOut_${key}" value="${escapeHtml(row.lunch_out || '')}" onchange="onEmployeeAttendanceDateChange('${key}', 'lunch_out', this.value)" title="وقت الخروج لاستراحة الغداء (${lunchAllowed ? `${effectiveLunchFreeMins} دقيقة مجانية` : 'غير مصرّح — يُخصم بالكامل'})" style="text-align: center; direction: ltr; border-color: #7dd3fc;">
        </td>
        <td style="background: #f0f9ff;">
          <input type="time" class="form-input" id="empAttLunchIn_${key}" value="${escapeHtml(row.lunch_in || '')}" onchange="onEmployeeAttendanceDateChange('${key}', 'lunch_in', this.value)" title="وقت العودة من استراحة الغداء (${lunchAllowed ? `${effectiveLunchFreeMins} دقيقة مجانية` : 'غير مصرّح — يُخصم بالكامل'})" style="text-align: center; direction: ltr; border-color: #7dd3fc;">
        </td>`}
        <td>
          <input type="time" class="form-input" id="empAttOut_${key}" value="${escapeHtml(row.check_out || '')}" onchange="onEmployeeAttendanceDateChange('${key}', 'check_out', this.value)" style="text-align: center; direction: ltr;">
        </td>
        <td>
          <select class="form-input" id="empAttHoliday_${key}" onchange="onEmployeeAttendanceDateChange('${key}', 'official_holiday', this.value)" style="${holidayStyle}" title="${escapeHtml(offHol || 'تُضاف العطلة الرسمية الأردنية تلقائياً عند تسجيل الدخول')}">
            ${buildOfficialHolidayOptionsHtml(offHol)}
          </select>
        </td>
        <td>
          <select class="form-input" id="empAttLeave_${key}" onchange="onEmployeeAttendanceDateChange('${key}', 'leave_status', this.value)" style="text-align: center; font-weight: 700;">
            <option value="" ${!lvStat ? 'selected' : ''}>—</option>
            <option value="إجازة سنوية" ${lvStat === 'إجازة سنوية' ? 'selected' : ''}>إجازة سنوية</option>
            <option value="إجازة مرضية" ${lvStat === 'إجازة مرضية' ? 'selected' : ''}>إجازة مرضية</option>
            <option value="إجازة بدون راتب" ${lvStat === 'إجازة بدون راتب' ? 'selected' : ''}>بدون راتب</option>
            <option value="إجازة أسبوعية مدفوعة" ${lvStat === 'إجازة أسبوعية مدفوعة' ? 'selected' : ''}>إجازة أسبوعية مدفوعة</option>
          </select>
        </td>
        <td>
          <input type="text" inputmode="numeric" class="form-input erp-locked-field" id="empAttHolidayHrs_${key}" value="${hHours > 0 ? formatHoursAsTime(hHours) : ''}" placeholder="00:00" readonly tabindex="-1" title="خانة محسوبة تلقائياً (إجمالي ساعات العمل النهائية × 0.5) — لا يمكن التعديل اليدوي" style="text-align: center; font-weight: 700; color: #0284c7; direction: ltr;">
        </td>
        <td>
          <input type="text" inputmode="numeric" class="form-input erp-locked-field" id="empAttWorkHrs_${key}" value="${wHours > 0 ? formatHoursAsTime(wHours) : ''}" placeholder="00:00" readonly tabindex="-1" title="خانة محسوبة تلقائياً (تسجيل خروج − تسجيل الدخول) — لا يمكن التعديل اليدوي" style="text-align: center; font-weight: 700; color: #1e293b; direction: ltr;">
        </td>
        <td>
          <input type="text" inputmode="numeric" class="form-input erp-locked-field" id="empAttFirstLeave_${key}" value="${fLeave > 0 ? formatHoursAsTime(fLeave) : ''}" placeholder="00:00" readonly tabindex="-1" title="خانة محسوبة تلقائياً (وقت الوصول − وقت المغادرة) — لا يمكن التعديل اليدوي" style="text-align: center; font-weight: 700; color: #7c3aed; direction: ltr;">
        </td>
        <td>
          <input type="text" inputmode="numeric" class="form-input" id="empAttSecondLeave_${key}" value="${sLeave > 0 ? formatHoursAsTime(sLeave) : ''}" placeholder="00:00" onchange="onEmployeeAttendanceDateChange('${key}', 'second_leave_hours', this.value)" style="text-align: center; font-weight: 700; color: #7c3aed; direction: ltr;">
        </td>
        ${lockEmptyLunch
          ? `<td style="background: #f8fafc; text-align: center;" title="غير مصرّح لهذا الموظف باستراحة غداء"><span style="font-size: 0.72rem; font-weight: 700; color: #94a3b8;">—</span></td>`
          : `<td style="background: #f0f9ff;">
          <input type="text" inputmode="numeric" class="form-input erp-locked-field" id="empAttLunchHrs_${key}" value="${lBreak > 0 ? formatHoursAsTime(lBreak) : ''}" placeholder="00:00" readonly tabindex="-1" title="خصم استراحة غداء التلقائي (${lunchAllowed ? `ما يتجاوز ${effectiveLunchFreeMins} دقيقة مجانية فقط يُخصم من ساعات العمل` : 'غير مصرّح — يُخصم الوقت بالكامل'})" style="text-align: center; font-weight: 700; color: ${lBreak > 0 ? '#b91c1c' : '#0369a1'}; direction: ltr;">
          ${lunchBadgeHtml}
        </td>`}
        <td style="background: #ecfdf5; font-weight: 900; color: #065f46; direction: ltr;" id="empAttFinal_${key}">
          ${formatHoursAsTime(finalH)}
        </td>
        <td>
          <input type="text" class="form-input" id="empAttNotes_${key}" value="${escapeHtml(row.notes || '')}" placeholder="ملاحظات..." onchange="onEmployeeAttendanceDateChange('${key}', 'notes', this.value)">
        </td>
        <td id="empAttClear_${key}">
          ${hasAnyData ? `<button type="button" class="btn-del-row" title="تفريغ بيانات هذا اليوم" onclick="clearEmployeeAttendanceDate('${key}')">✕</button>` : '<span style="color:#cbd5e1;">—</span>'}
        </td>
      </tr>
    `);
  });

  tbody.innerHTML = htmlParts.join('');
  updateEmployeeAttendanceSummaryUI(rows);
}
(window as any).renderEmployeeAttendanceTable = renderEmployeeAttendanceTable;

const DEFAULT_CLOUD_PUBLIC_URL = 'https://nadeem-h8rz.onrender.com';

function resolveEmployeePublicOrigin(configuredBaseUrl?: string): string {
  const clean = String(configuredBaseUrl || '').trim().replace(/\/+$/, '');
  if (clean) return clean;
  try {
    const origin = window.location.origin;
    const host = window.location.hostname;
    if (origin && host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') {
      return origin;
    }
  } catch {}
  return DEFAULT_CLOUD_PUBLIC_URL;
}

async function copyTextToClipboard(text: string, successToast?: string): Promise<boolean> {
  const str = String(text || '');
  if (!str) return false;
  let copied = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(str);
      copied = true;
    }
  } catch {}
  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      copied = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {}
  }
  if (copied && successToast) {
    notifyToastSafe(successToast);
  } else if (!copied) {
    notifyToastSafe('تعذر النسخ تلقائياً');
  }
  return copied;
}
(window as any).copyTextToClipboard = copyTextToClipboard;

// Personal QR Phone Link + Live Attendance Schedule Sync for Active Employee
async function fetchActiveEmployeePersonalLink() {
  if (!activeEmployeeDetailId) {
    notifyToastSafe('يرجى فتح ملف الموظف أولاً');
    return null;
  }
  const res = await fetch('/api/attendance/admin/employees/' + activeEmployeeDetailId + '/personal-link', { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success || !data?.path) {
    notifyToastSafe(data?.error || 'تعذر توليد رابط هاتف الموظف');
    return null;
  }
  return {
    ...data,
    fullUrl: resolveEmployeePublicOrigin(data.public_base_url) + data.path
  };
}

(window as any).copyActiveEmployeeQrLink = async function() {
  try {
    const info = await fetchActiveEmployeePersonalLink();
    if (!info) return;
    const brLabel = info.branch_name ? ` — فرع (${info.branch_name})` : '';
    await copyTextToClipboard(
      info.fullUrl,
      `تم نسخ رابط التفعيل المستقل للموظف (${info.name}${brLabel}) بنجاح`
    );
  } catch {
    notifyToastSafe('تعذر نسخ الرابط تلقائياً');
  }
};

(window as any).sendActiveEmployeeQrLinkWhatsApp = async function() {
  try {
    const info = await fetchActiveEmployeePersonalLink();
    if (!info) return;
    const digits = String(info.phone || '').replace(/[^\d]/g, '');
    const intlPhone = digits.startsWith('07') && digits.length === 10 ? ('962' + digits.slice(1)) : digits;
    const brDisplay = info.branch_name || getCompanyDisplayName();
    const msg = `مرحباً ${info.name}،\nهذا رابط التفعيل الشخصي المستقل الخاص بك في فرع (${brDisplay}) لتسجيل الحضور والمغادرات والانصراف عبر مسح رمز QR الخاص بفرع (${brDisplay}):\n${info.fullUrl}\n\n⚠️ مهم: افتح الرابط في متصفح الهاتف الأساسي (Safari أو Chrome) لأن هذا الرابط خاص بفرع (${brDisplay}) فقط ويتفعّل على جهاز واحد معتمد.`;
    const waUrl = intlPhone
      ? `https://wa.me/${intlPhone}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(waUrl, '_blank', 'noopener,noreferrer');
  } catch {
    notifyToastSafe('تعذر فتح واتساب');
  }
};

async function reloadActiveEmployeeAttendancePreservingFilters(silent: boolean = false) {
  if (!activeEmployeeDetailId) return;
  if (silent && (activeAttendanceSavesCount > 0 || isUserEditingAttendanceTable())) {
    return;
  }
  await loadEmployeeAttendance(activeEmployeeDetailId, { preserveFilters: true, silent });
}

(window as any).refreshActiveEmployeeQrAttendance = async function() {
  if (!activeEmployeeDetailId) return;
  try {
    await fetch('/api/attendance/admin/employees/' + activeEmployeeDetailId + '/sync-erp', {
      method: 'POST'
    });
  } catch {}
  await reloadActiveEmployeeAttendancePreservingFilters(false);
  await loadActiveEmployeeEarlyRequests(activeEmployeeDetailId);
  notifyToastSafe('تم تحديث ومزامنة حركات QR (بما فيها مغادرة الغداء) على جدول دوام الموظف');
};

(window as any).syncEmployeeScheduleFromSettings = function(updatedEmp: any) {
  if (!updatedEmp || !updatedEmp.id) return;
  const targetId = Number(updatedEmp.id);
  const empObj = (currentEmployeesList || []).find((e: any) => Number(e.id) === targetId);
  if (empObj) {
    if (updatedEmp.scheduled_arrival_time !== undefined) {
      empObj.scheduled_arrival_time = String(updatedEmp.scheduled_arrival_time || '09:00').trim() || '09:00';
    }
    if (updatedEmp.scheduled_arrival_time_2 !== undefined) {
      empObj.scheduled_arrival_time_2 = String(updatedEmp.scheduled_arrival_time_2 || '').trim();
    }
    if (updatedEmp.daily_working_hours !== undefined && Number(updatedEmp.daily_working_hours) > 0) {
      empObj.daily_working_hours = Number(updatedEmp.daily_working_hours);
    }
    if (updatedEmp.weekly_off_day !== undefined) {
      empObj.weekly_off_day = String(updatedEmp.weekly_off_day || 'الجمعة');
    }
    if (updatedEmp.lunch_free_minutes !== undefined) {
      empObj.lunch_free_minutes = updatedEmp.lunch_free_minutes;
    }
    if (updatedEmp.lunch_break_allowed !== undefined) {
      empObj.lunch_break_allowed = updatedEmp.lunch_break_allowed !== false;
    }
  }
  if (Number(activeEmployeeDetailId) === targetId) {
    renderEmployeeAttendanceTable();
    reloadActiveEmployeeAttendancePreservingFilters(true);
  }
};

async function loadActiveEmployeeEarlyRequests(empId: any) {
  const banner = document.getElementById('empEarlyCheckInApprovalBanner');
  if (!banner || !empId) return;
  try {
    const res = await fetch('/api/attendance/admin/employees/' + empId + '/early-requests', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    const reqs = Array.isArray(data?.requests) ? data.requests : [];
    if (reqs.length === 0) {
      banner.style.display = 'none';
      banner.innerHTML = '';
      return;
    }
    banner.style.display = 'block';
    banner.innerHTML = reqs.map((req: any) => `
      <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.6rem;">
        <div style="font-size: 0.86rem; font-weight: 800; color: #92400e;">
          🔔 أمر موافقة دخول مبكر: الموظف <b>${escapeHtml(req.employee_name)}</b> طلب الدخول بتاريخ <b>${escapeHtml(req.work_date)}</b> قبل موعد وصوله المعتمد (<b>${escapeHtml(req.scheduled_arrival_time)}</b>) بـ <b>${Number(req.early_minutes || 0)} دقيقة</b>!
        </div>
        <div style="display: flex; gap: 0.45rem;">
          <button type="button" class="btn btn-primary btn-sm" style="background: #059669; border-color: #047857; font-weight: 800;" onclick="decideActiveEmployeeEarlyRequest(${req.id}, 'approve')">✅ موافقة وبدء الدوام فوراً</button>
          <button type="button" class="btn btn-sm" style="background: #fef2f2; color: #b91c1c; border: 1px solid #fca5a5; font-weight: 800;" onclick="decideActiveEmployeeEarlyRequest(${req.id}, 'reject')">❌ رفض</button>
        </div>
      </div>
    `).join('<hr style="border:0; border-top:1px solid #fcd34d; margin:0.5rem 0;">');
  } catch {}
}

(window as any).decideActiveEmployeeEarlyRequest = async function(reqId: number, decision: 'approve' | 'reject') {
  try {
    const res = await fetch('/api/attendance/admin/early-requests/' + reqId + '/decision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      notifyToastSafe(data?.error || 'تعذر تنفيذ القرار');
      return;
    }
    notifyToastSafe(data.message || 'تم تحديث قرار الدخول المبكر');
    if (activeEmployeeDetailId) {
      await loadActiveEmployeeEarlyRequests(activeEmployeeDetailId);
      await reloadActiveEmployeeAttendancePreservingFilters();
    }
  } catch {
    notifyToastSafe('تعذر الاتصال بالخادم');
  }
};

// Live auto-refresh of Employee Attendance Schedule when a QR scan occurs
try {
  if (typeof window !== 'undefined' && !(window as any).__nadeemQrAttendanceSyncBound) {
    (window as any).__nadeemQrAttendanceSyncBound = true;
    const triggerLiveReload = (empId?: number) => {
      if (!activeEmployeeDetailId) return;
      if (empId && Number(empId) !== Number(activeEmployeeDetailId)) return;
      const card = document.getElementById('empDetailCardAttendance');
      if (card && !card.classList.contains('emp-card-collapsed')) {
        reloadActiveEmployeeAttendancePreservingFilters(true);
      }
    };
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel('nadeem_attendance_updated_v1');
      ch.onmessage = (ev: MessageEvent) => triggerLiveReload(ev.data?.employeeId);
    }
    window.addEventListener('storage', (ev: StorageEvent) => {
      if (ev.key === 'nadeem_attendance_updated_event' && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue);
          triggerLiveReload(parsed?.employeeId);
        } catch {}
      }
    });
    window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!activeEmployeeDetailId) return;
      const card = document.getElementById('empDetailCardAttendance');
      if (card && !card.classList.contains('emp-card-collapsed')) {
        reloadActiveEmployeeAttendancePreservingFilters(true);
      }
    }, 15000);
  }
} catch {}

async function loadEmployeeAttendance(empId: any, options?: { preserveFilters?: boolean; silent?: boolean }) {
  const preserveFilters = Boolean(options?.preserveFilters);
  const silent = Boolean(options?.silent);
  const mySeq = ++attendanceLoadSeq;
  try {
    // ضبط السنة الافتراضية على السنة الحالية عند فتح صفحة الموظف فقط (بدون تصفير الفلاتر عند المزامنة الدورية)
    if (!preserveFilters) {
      const yearEl = document.getElementById('empAttendanceYearFilter') as HTMLSelectElement | null;
      const monthEl = document.getElementById('empAttendanceMonthFilter') as HTMLSelectElement | null;
      const currentYearStr = String(new Date().getFullYear());
      if (yearEl && Array.from(yearEl.options).some(o => o.value === currentYearStr)) {
        yearEl.value = currentYearStr;
      }
      if (monthEl) monthEl.value = 'all';
    }

    const res = await fetch('/api/modules/employees/' + empId + '/attendance', { cache: 'no-store' });
    if (!res.ok) throw new Error('تعذر جلب سجل الدوام');
    const rows = await res.json();

    // تجاهل الاستجابات المتأخرة إذا انتقل المستخدم لموظف آخر أو بدأ تعديلاً/حفظاً جديداً
    if (mySeq !== attendanceLoadSeq || Number(activeEmployeeDetailId) !== Number(empId)) {
      return;
    }
    if (silent && (activeAttendanceSavesCount > 0 || isUserEditingAttendanceTable())) {
      return;
    }

    currentEmployeeAttendanceList = Array.isArray(rows) ? rows : [];
    loadActiveEmployeeEarlyRequests(empId);
    // Sync global free lunch minutes quietly from attendance settings
    fetch('/api/attendance/admin/overview', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((ov) => {
        const m = Number(ov?.settings?.lunch_free_minutes);
        if (Number.isFinite(m) && m >= 0 && m !== globalLunchFreeMinutes) {
          globalLunchFreeMinutes = Math.min(180, Math.round(m));
          if (Number(activeEmployeeDetailId) === Number(empId)) {
            renderEmployeeAttendanceTable();
          }
        }
      })
      .catch(() => {});

    // فحص وتحديث العطل الرسمية الأردنية تلقائياً لأي يوم فيه تسجيل دخول (مع إلغاء وقفة عرفة وتحديث مسميات أيام العيد)
    const autoUpdates: Array<Promise<any>> = [];
    currentEmployeeAttendanceList.forEach((row: any) => {
      const hasCheckIn = Boolean(String(row.check_in || '').trim());
      const curHol = String(row.official_holiday || '').trim();
      const joHoliday = row.work_date ? getJordanOfficialHolidayName(row.work_date) : '';

      if (curHol === 'وقفة عرفة') {
        row.official_holiday = '';
        row.holiday_hours = 0;
        if (row.id) {
          autoUpdates.push(
            fetch('/api/modules/employee-attendance/' + row.id, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ official_holiday: '', holiday_hours: 0 })
            }).catch(() => {})
          );
        }
      } else if (hasCheckIn && joHoliday) {
        const expectedHolHours = minutesToDecimalHours(Math.round(hoursToExactMinutes(row.final_work_hours) * 0.5));
        const needsHolNameUpdate = !curHol || curHol === 'عيد الفطر السعيد' || curHol === 'عيد الأضحى المبارك';
        const needsHolHrsUpdate = hoursToExactMinutes(row.holiday_hours) !== hoursToExactMinutes(expectedHolHours);
        if (needsHolNameUpdate || needsHolHrsUpdate) {
          if (needsHolNameUpdate) row.official_holiday = joHoliday;
          row.holiday_hours = expectedHolHours;
          if (row.id) {
            autoUpdates.push(
              fetch('/api/modules/employee-attendance/' + row.id, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  official_holiday: row.official_holiday,
                  holiday_hours: row.holiday_hours || 0
                })
              }).catch(() => {})
            );
          }
        }
      } else if (hasCheckIn && curHol && curHol !== 'عيد الفطر السعيد' && curHol !== 'عيد الأضحى المبارك') {
        const expectedHolHours = minutesToDecimalHours(Math.round(hoursToExactMinutes(row.final_work_hours) * 0.5));
        if (hoursToExactMinutes(row.holiday_hours) !== hoursToExactMinutes(expectedHolHours)) {
          row.holiday_hours = expectedHolHours;
          if (row.id) {
            autoUpdates.push(
              fetch('/api/modules/employee-attendance/' + row.id, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ holiday_hours: row.holiday_hours || 0 })
              }).catch(() => {})
            );
          }
        }
      } else if ((curHol === 'عيد الفطر السعيد' || curHol === 'عيد الأضحى المبارك') && !joHoliday) {
        row.official_holiday = '';
        row.holiday_hours = 0;
        if (row.id) {
          autoUpdates.push(
            fetch('/api/modules/employee-attendance/' + row.id, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ official_holiday: '', holiday_hours: 0 })
            }).catch(() => {})
          );
        }
      }
    });
    if (autoUpdates.length > 0) {
      Promise.all(autoUpdates).catch(() => {});
    }

    renderEmployeeAttendanceTable();
  } catch (err) {
    console.error('Error loading employee attendance:', err);
    if (!silent) {
      renderEmployeeAttendanceTable();
    }
  }
}
(window as any).loadEmployeeAttendance = loadEmployeeAttendance;

function onEmployeeAttendanceDateChange(workDate: string, field: string, rawValue: any) {
  if (!activeEmployeeDetailId) return;
  const key = String(workDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return;

  // البحث عن سجل اليوم أو إنشاؤه في الذاكرة المحلية أولاً
  let row = getAttendanceByDateMap().get(key);
  if (!row) {
    row = {
      id: null,
      employee_id: Number(activeEmployeeDetailId),
      work_date: key,
      scheduled_arrival_time: '',
      check_in: '',
      break_out: '',
      break_in: '',
      lunch_out: '',
      lunch_in: '',
      check_out: '',
      official_holiday: '',
      leave_status: '',
      holiday_hours: 0,
      work_hours: 0,
      first_leave_hours: 0,
      second_leave_hours: 0,
      lunch_break_hours: 0,
      final_work_hours: 0,
      notes: ''
    };
    currentEmployeeAttendanceList.push(row);
  }

  let autoHolidayToast = '';

  const applyJordanOfficialHolidayAuto = () => {
    const hasCheckIn = Boolean(String(row.check_in || '').trim());
    const detectedHoliday = getJordanOfficialHolidayName(key);
    const holSel = document.getElementById(`empAttHoliday_${key}`) as HTMLSelectElement | null;
    const holInp = document.getElementById(`empAttHolidayHrs_${key}`) as HTMLInputElement | null;

    if (hasCheckIn && detectedHoliday) {
      if (row.official_holiday !== detectedHoliday) {
        row.official_holiday = detectedHoliday;
        autoHolidayToast = `تم إضافة العطلة الرسمية تلقائياً: ${detectedHoliday}`;
      }
      if (holSel) {
        holSel.innerHTML = buildOfficialHolidayOptionsHtml(row.official_holiday);
        holSel.value = row.official_holiday;
        holSel.title = row.official_holiday;
        styleOfficialHolidaySelect(holSel);
      }
    } else if (!hasCheckIn) {
      if (detectedHoliday && row.official_holiday === detectedHoliday) {
        row.official_holiday = '';
        row.holiday_hours = 0;
        if (holSel) {
          holSel.value = '';
          holSel.title = 'تُضاف العطلة الرسمية الأردنية تلقائياً عند تسجيل الدخول';
          styleOfficialHolidaySelect(holSel);
        }
        if (holInp) holInp.value = '';
      }
    }
  };

  if (field === 'scheduled_arrival_time') {
    row.scheduled_arrival_time = String(rawValue || '').trim();
    renderEmployeeAttendanceTable();
  } else if (field === 'check_in' || field === 'check_out') {
    row[field] = String(rawValue || '').trim();
    const diffMins = computeMinutesDiffBetweenTimes(row.check_in, row.check_out);
    const workInp = document.getElementById(`empAttWorkHrs_${key}`) as HTMLInputElement | null;
    if (diffMins !== null) {
      row.work_hours = minutesToDecimalHours(diffMins);
      if (workInp) workInp.value = diffMins > 0 ? formatHoursAsTime(row.work_hours) : '';
    } else if (!row.check_in || !row.check_out) {
      row.work_hours = 0;
      if (workInp) workInp.value = '';
    }
    if (field === 'check_in') {
      if (row.check_in) {
        const activeEmpObj = (currentEmployeesList || []).find((e: any) => Number(e.id) === Number(activeEmployeeDetailId));
        const def1 = normalizeArrivalHHMM(activeEmpObj?.scheduled_arrival_time || '09:00') || '09:00';
        const def2 = normalizeArrivalHHMM(activeEmpObj?.scheduled_arrival_time_2 || '');
        const curSched = normalizeArrivalHHMM(row.scheduled_arrival_time || '');
        if (def2 && isSuggestedOrDefaultArrival(curSched, def1, def2)) {
          row.scheduled_arrival_time = resolveClosestScheduledArrival(row.check_in, def1, def2);
        }
      }
      applyJordanOfficialHolidayAuto();
      renderEmployeeAttendanceTable();
    }
  } else if (field === 'break_out' || field === 'break_in') {
    row[field] = String(rawValue || '').trim();
    const diffMins = computeMinutesDiffBetweenTimes(row.break_out, row.break_in);
    const flInp = document.getElementById(`empAttFirstLeave_${key}`) as HTMLInputElement | null;
    if (diffMins !== null) {
      row.first_leave_hours = minutesToDecimalHours(diffMins);
      if (flInp) flInp.value = diffMins > 0 ? formatHoursAsTime(row.first_leave_hours) : '';
    } else if (!row.break_out || !row.break_in) {
      row.first_leave_hours = 0;
      if (flInp) flInp.value = '';
    }
  } else if (field === 'lunch_out' || field === 'lunch_in') {
    row[field] = String(rawValue || '').trim();
    const lunchTotalMins = computeMinutesDiffBetweenTimes(row.lunch_out, row.lunch_in);
    const freeAllowance = getActiveEmployeeLunchFreeMinutes();
    const lunchInp = document.getElementById(`empAttLunchHrs_${key}`) as HTMLInputElement | null;
    if (lunchTotalMins !== null) {
      const deductMins = Math.max(0, lunchTotalMins - freeAllowance);
      row.lunch_break_hours = minutesToDecimalHours(deductMins);
      if (lunchInp) lunchInp.value = deductMins > 0 ? formatHoursAsTime(row.lunch_break_hours) : '';
    } else if (!row.lunch_out || !row.lunch_in) {
      row.lunch_break_hours = 0;
      if (lunchInp) lunchInp.value = '';
    }
  } else if (field === 'official_holiday') {
    row.official_holiday = String(rawValue || '').trim();
    const holSel = document.getElementById(`empAttHoliday_${key}`) as HTMLSelectElement | null;
    if (holSel) {
      holSel.title = row.official_holiday || 'تُضاف العطلة الرسمية الأردنية تلقائياً عند تسجيل الدخول';
      styleOfficialHolidaySelect(holSel);
    }
    const holInp = document.getElementById(`empAttHolidayHrs_${key}`) as HTMLInputElement | null;
    if (!row.official_holiday) {
      row.holiday_hours = 0;
      if (holInp) holInp.value = '';
    }
  } else if (field === 'leave_status' || field === 'notes') {
    row[field] = String(rawValue || '').trim();
  } else if (field === 'holiday_hours' || field === 'work_hours' || field === 'first_leave_hours' || field === 'lunch_break_hours') {
    return;
  } else if (field === 'second_leave_hours') {
    const valHours = parseTimeDurationToHours(rawValue);
    row.second_leave_hours = valHours;
    const inp = document.getElementById(`empAttSecondLeave_${key}`) as HTMLInputElement | null;
    if (inp) inp.value = valHours > 0 ? formatHoursAsTime(valHours) : '';
  }

  // إعادة احتساب إجمالي ساعات العمل النهائية بصيغة الوقت (HH:MM) شاملة خصم استراحة الغداء
  const finalMins = Math.max(
    0,
    hoursToExactMinutes(row.work_hours)
      - hoursToExactMinutes(row.first_leave_hours)
      - hoursToExactMinutes(row.second_leave_hours)
      - hoursToExactMinutes(row.lunch_break_hours)
  );
  const finalHours = minutesToDecimalHours(finalMins);
  row.final_work_hours = finalHours;
  const finalEl = document.getElementById(`empAttFinal_${key}`);
  if (finalEl) finalEl.textContent = formatHoursAsTime(finalHours);

  // احتساب عدد ساعات العطل الرسمية تلقائياً إن كان الموظف مسجّل دخول وهناك عطلة رسمية:
  // عدد ساعات العطل الرسمية = إجمالي ساعات العمل النهائية × 0.5 (بصيغة الوقت HH:MM)
  if (field !== 'holiday_hours') {
    const hasCheckInNow = Boolean(String(row.check_in || '').trim());
    const hasOfficialHolidayNow = Boolean(String(row.official_holiday || '').trim());
    const holInp = document.getElementById(`empAttHolidayHrs_${key}`) as HTMLInputElement | null;
    if (hasCheckInNow && hasOfficialHolidayNow) {
      const holMins = Math.round(finalMins * 0.5);
      row.holiday_hours = minutesToDecimalHours(holMins);
      if (holInp) holInp.value = holMins > 0 ? formatHoursAsTime(row.holiday_hours) : '';
    } else if (!hasCheckInNow || !hasOfficialHolidayNow) {
      row.holiday_hours = 0;
      if (holInp) holInp.value = '';
    }
  }

  if (field === 'lunch_out' || field === 'lunch_in') {
    renderEmployeeAttendanceTable();
  }

  updateEmployeeAttendanceSummaryUI();
  refreshMonthlyEntitlementSocialStatusUI();
  if (autoHolidayToast) {
    notifyToastSafe(autoHolidayToast);
  }

  // بناء حمولة تحديث جزئية للحقول المعدّلة فقط حتى لا يمسح تعديل خانة واحدة (مثل الملاحظات أو موعد الوصول) بيانات الـ QR
  const buildPatchPayload = () => {
    const base: Record<string, any> = { work_date: row.work_date || key };
    if (field === 'scheduled_arrival_time') {
      base.scheduled_arrival_time = row.scheduled_arrival_time || '';
    } else if (field === 'notes') {
      base.notes = row.notes || '';
    } else if (field === 'leave_status') {
      base.leave_status = row.leave_status || '';
    } else if (field === 'official_holiday') {
      base.official_holiday = row.official_holiday || '';
      base.holiday_hours = row.holiday_hours || 0;
    } else if (field === 'check_in') {
      base.check_in = row.check_in || '';
      if (row.scheduled_arrival_time) {
        base.scheduled_arrival_time = row.scheduled_arrival_time;
      }
      base.work_hours = row.work_hours || 0;
      base.final_work_hours = row.final_work_hours || 0;
      base.official_holiday = row.official_holiday || '';
      base.holiday_hours = row.holiday_hours || 0;
    } else if (field === 'check_out') {
      base.check_out = row.check_out || '';
      base.work_hours = row.work_hours || 0;
      base.final_work_hours = row.final_work_hours || 0;
      base.holiday_hours = row.holiday_hours || 0;
    } else if (field === 'break_out' || field === 'break_in') {
      base[field] = row[field] || '';
      base.first_leave_hours = row.first_leave_hours || 0;
      base.final_work_hours = row.final_work_hours || 0;
      base.holiday_hours = row.holiday_hours || 0;
    } else if (field === 'lunch_out' || field === 'lunch_in') {
      base[field] = row[field] || '';
      base.lunch_break_hours = row.lunch_break_hours || 0;
      base.final_work_hours = row.final_work_hours || 0;
      base.holiday_hours = row.holiday_hours || 0;
    } else if (field === 'second_leave_hours') {
      base.second_leave_hours = row.second_leave_hours || 0;
      base.final_work_hours = row.final_work_hours || 0;
      base.holiday_hours = row.holiday_hours || 0;
    }
    return base;
  };
  const patchPayload = buildPatchPayload();

  // طابور حفظ متسلسل لكل تاريخ لمنع التكرار عند الكتابة السريعة في عدة خانات لنفس اليوم
  const empIdSnap = Number(activeEmployeeDetailId);
  const queueKey = `${empIdSnap}:${key}`;
  activeAttendanceSavesCount++;
  const prevChain = attendanceDateSaveQueue.get(queueKey) || Promise.resolve();
  const nextChain = prevChain.then(async () => {
    try {
      if (row.id) {
        const res = await fetch('/api/modules/employee-attendance/' + row.id, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patchPayload)
        });
        if (!res.ok) throw new Error('تعذر حفظ سجل الدوام');
        const updated = await res.json().catch(() => null);
        if (updated && updated.id) {
          Object.assign(row, updated);
        }
      } else {
        const res = await fetch('/api/modules/employees/' + empIdSnap + '/attendance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patchPayload)
        });
        if (!res.ok) throw new Error('تعذر إنشاء سجل الدوام');
        const created = await res.json().catch(() => null);
        if (created && created.id) {
          Object.assign(row, created);
          const clearTd = document.getElementById(`empAttClear_${key}`);
          if (clearTd) {
            clearTd.innerHTML = `<button type="button" class="btn-del-row" title="تفريغ بيانات هذا اليوم" onclick="clearEmployeeAttendanceDate('${key}')">✕</button>`;
          }
        }
      }
    } finally {
      activeAttendanceSavesCount = Math.max(0, activeAttendanceSavesCount - 1);
    }
  }).catch((err) => {
    console.error('Error saving attendance date:', err);
  });
  attendanceDateSaveQueue.set(queueKey, nextChain);
}
(window as any).onEmployeeAttendanceDateChange = onEmployeeAttendanceDateChange;

async function clearEmployeeAttendanceDate(workDate: string) {
  const key = String(workDate || '').trim();
  const matching = currentEmployeeAttendanceList.filter((r: any) => String(r?.work_date || '').trim() === key);
  if (matching.length === 0) return;
  if (!confirm(`هل أنت متأكد من تفريغ بيانات يوم ${key}؟`)) return;
  try {
    for (const r of matching) {
      if (r.id) {
        await fetch('/api/modules/employee-attendance/' + r.id, { method: 'DELETE' });
      }
    }
    currentEmployeeAttendanceList = currentEmployeeAttendanceList.filter((r: any) => String(r?.work_date || '').trim() !== key);
    renderEmployeeAttendanceTable();
    refreshMonthlyEntitlementSocialStatusUI();
    notifyToastSafe(`تم تفريغ بيانات يوم ${key}`);
  } catch (err) {
    console.error('Error clearing attendance date:', err);
    alert('حدث خطأ أثناء تفريغ بيانات اليوم');
  }
}
(window as any).clearEmployeeAttendanceDate = clearEmployeeAttendanceDate;

function applyEmployeeDetailFilters() {
  const tbody = document.getElementById('empDetailTransactionsBody');
  const tfoot = document.getElementById('empDetailTransactionsFoot');
  const rowsCountEl = document.getElementById('empDetRowsCount');
  if (!tbody) return;

  const typeSelect = document.getElementById('empDetFilterType') as HTMLSelectElement | null;
  const fromInput = document.getElementById('empDetFilterFrom') as HTMLInputElement | null;
  const toInput = document.getElementById('empDetFilterTo') as HTMLInputElement | null;
  const searchInput = document.getElementById('empDetFilterSearch') as HTMLInputElement | null;

  const fType = typeSelect ? typeSelect.value : 'all';
  const fFrom = fromInput ? String(fromInput.value || '').trim() : '';
  const fTo = toInput ? String(toInput.value || '').trim() : '';
  const fSearch = searchInput ? String(searchInput.value || '').trim().toLowerCase() : '';

  const filtered = (currentEmployeeDetailTransactions || []).filter((tx: any) => {
    if (fType !== 'all' && tx.type !== fType) return false;
    if (fFrom && String(tx.date || '') < fFrom) return false;
    if (fTo && String(tx.date || '') > fTo) return false;
    if (fSearch) {
      const hay = [tx.date, tx.notes, tx.type_label].map(v => String(v || '').toLowerCase()).join(' ');
      if (!hay.includes(fSearch)) return false;
    }
    return true;
  });

  if (rowsCountEl) rowsCountEl.textContent = filtered.length + ' حركة مسجلة';

  let sumSales = 0;
  let sumAdv = 0;
  filtered.forEach((tx: any) => {
    if (tx.type === 'advance') sumAdv += Number(tx.amount || 0);
    else sumSales += Number(tx.amount || 0);
  });

  // Update Employee Detail KPIs dynamically based on active filters
  const activeEmp = currentEmployeesList.find(item => Number(item.id) === Number(activeEmployeeDetailId));
  const basicSal = Number(activeEmp?.salary || 0);
  const extraAllow = Number(activeEmp?.extra_allowance || 0);
  const activeDailyHours = activeEmp && activeEmp.daily_working_hours !== undefined && activeEmp.daily_working_hours !== null && activeEmp.daily_working_hours !== ''
    ? Number(activeEmp.daily_working_hours)
    : 8;
  const totalSalCalc = calculateEmployeeEntitlements(basicSal, activeDailyHours, extraAllow).totalSalary;
  const kpiSales = document.getElementById('empDetKpiSales');
  const kpiAdvances = document.getElementById('empDetKpiAdvances');
  const kpiNet = document.getElementById('empDetKpiNet');
  if (kpiSales) kpiSales.textContent = formatCurrency(sumSales);
  if (kpiAdvances) kpiAdvances.textContent = formatCurrency(sumAdv);
  if (kpiNet) {
    const netRem = totalSalCalc - sumAdv;
    kpiNet.textContent = formatCurrency(netRem);
    kpiNet.style.color = netRem < 0 ? '#dc2626' : '#059669';
  }

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:1.25rem; color:#94a3b8;">لا توجد سلف أو مبيعات مطابقة للفلاتر المحددة.</td></tr>';
    if (tfoot) tfoot.innerHTML = '';
    return;
  }

  tbody.innerHTML = '';
  filtered.forEach((tx: any) => {
    const tr = document.createElement('tr');
    const isAdvance = tx.type === 'advance';
    const badgeClass = isAdvance ? 'badge-bounced' : 'badge-completed';
    const badgeText = isAdvance ? 'سلفة / مسحوبات' : 'مبيعات يومية';
    const amtColor = isAdvance ? '#dc2626' : '#059669';

    tr.innerHTML = `
      <td style="text-align:center; font-weight:600; white-space:nowrap;">${escapeHtml(tx.date)}</td>
      <td style="text-align:center;"><span class="badge-status ${badgeClass}">${badgeText}</span></td>
      <td style="text-align:center; font-weight:800; color:${amtColor}; direction:ltr;">${formatCurrency(tx.amount)}</td>
      <td style="text-align:right; font-weight:600; color:#334155;">${escapeHtml(tx.notes || '-')}</td>
    `;
    tbody.appendChild(tr);
  });

  if (tfoot) {
    tfoot.innerHTML = `
      <tr style="background:#f1f5f9; font-weight:800;">
        <td colspan="2" style="text-align:right; padding:8px 12px;">
          مجموع المبيعات: <span style="color:#059669;">${formatCurrency(sumSales)}</span>
        </td>
        <td style="text-align:center; color:#dc2626;">
          السلف: ${formatCurrency(sumAdv)}
        </td>
        <td style="text-align:right; color:#475569;">${filtered.length} حركة مطابقة</td>
      </tr>
    `;
  }
}
(window as any).applyEmployeeDetailFilters = applyEmployeeDetailFilters;

function setEmpDetailDateQuick(range: string) {
  const fromInput = document.getElementById('empDetFilterFrom') as HTMLInputElement | null;
  const toInput = document.getElementById('empDetFilterTo') as HTMLInputElement | null;
  if (!fromInput || !toInput) return;
  const now = new Date();
  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const todayStr = fmt(now);
  if (range === 'month') {
    fromInput.value = fmt(new Date(now.getFullYear(), now.getMonth(), 1));
    toInput.value = todayStr;
  }
  applyEmployeeDetailFilters();
}
(window as any).setEmpDetailDateQuick = setEmpDetailDateQuick;

function clearEmpDetailFilters() {
  const dType = document.getElementById('empDetFilterType') as HTMLSelectElement | null;
  const dFrom = document.getElementById('empDetFilterFrom') as HTMLInputElement | null;
  const dTo = document.getElementById('empDetFilterTo') as HTMLInputElement | null;
  const dSearch = document.getElementById('empDetFilterSearch') as HTMLInputElement | null;
  if (dType) dType.value = 'all';
  if (dFrom) dFrom.value = '';
  if (dTo) dTo.value = '';
  if (dSearch) dSearch.value = '';
  applyEmployeeDetailFilters();
}
(window as any).clearEmpDetailFilters = clearEmpDetailFilters;

async function loadEmployeeTransactions(empId: any, empName: string) {
  const tbody = document.getElementById('empDetailTransactionsBody');
  if (!tbody) return;

  tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:1.25rem; color:#64748b;">جاري تحميل سجل حركات الموظف...</td></tr>';

  try {
    const res = await fetch('/api/modules/employees/' + empId + '/statement?name=' + encodeURIComponent(empName));
    const data = await res.json();
    currentEmployeeDetailTransactions = data?.statement?.transactions || [];
    applyEmployeeDetailFilters();
  } catch (err) {
    console.error('Error loading employee transactions:', err);
    currentEmployeeDetailTransactions = [];
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:1.25rem; color:#dc2626;">تعذر جلب سجل الحركات</td></tr>';
  }
}

function openEditActiveEmployee() {
  if (activeEmployeeDetailId) {
    openEditEmployeeModal(activeEmployeeDetailId);
  }
}
(window as any).openEditActiveEmployee = openEditActiveEmployee;

function handleEmpDailyHoursChange(val: any) {
  const hours = parseFloat(val) || 0;
  const group = document.getElementById('empOvertimeGroup');
  const input = document.getElementById('empFormOvertimeHours') as HTMLInputElement;
  if (!group) return;
  if (hours > 8) {
    group.style.display = 'block';
    if (input && (!input.value || input.getAttribute('data-auto') === 'true')) {
      const extra = Math.round((hours - 8) * 100) / 100;
      input.value = extra + ' ساعة إضافية يومياً (تزيد عن 8 ساعات)';
      input.setAttribute('data-auto', 'true');
    }
  } else {
    group.style.display = 'none';
    if (input && input.getAttribute('data-auto') === 'true') {
      input.value = '';
    }
  }
}
(window as any).handleEmpDailyHoursChange = handleEmpDailyHoursChange;

let empEditModalQrUrl = '';
let empEditModalQrEmpName = '';
let empEditModalQrEmpPhone = '';

(window as any).copyEmpEditModalQrLink = async function() {
  const inp = document.getElementById('empFormQrLinkPreview') as HTMLInputElement | null;
  const url = String(empEditModalQrUrl || inp?.value || '').trim();
  if (!url) {
    notifyToastSafe('جاري تجهيز رابط QR — حاول بعد لحظة');
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    notifyToastSafe(`تم نسخ رابط QR للموظف (${empEditModalQrEmpName || ''}) بنجاح`);
  } catch {
    if (inp) {
      inp.select();
      document.execCommand('copy');
      notifyToastSafe('تم نسخ رابط QR بنجاح');
    }
  }
};

(window as any).sendEmpEditModalQrWhatsApp = function() {
  const inp = document.getElementById('empFormQrLinkPreview') as HTMLInputElement | null;
  const url = String(empEditModalQrUrl || inp?.value || '').trim();
  if (!url) {
    notifyToastSafe('جاري تجهيز رابط QR — حاول بعد لحظة');
    return;
  }
  const digits = String(empEditModalQrEmpPhone || '').replace(/[^\d]/g, '');
  const intlPhone = digits.startsWith('07') && digits.length === 10 ? ('962' + digits.slice(1)) : digits;
  const msg = `مرحباً ${empEditModalQrEmpName || ''}،\nهذا رابطك الشخصي لتسجيل الحضور والمغادرات والانصراف عبر مسح رمز QR من هاتفك في ${getCompanyDisplayName()}:\n${url}\n\n⚠️ مهم: افتح الرابط في متصفح الهاتف الأساسي (Safari أو Chrome) لأن الرابط يتفعّل على جهاز واحد فقط معتمد (أول جهاز يتم فتح الرابط منه) ويربط هاتفك باسمك تلقائياً.`;
  const waUrl = intlPhone
    ? `https://wa.me/${intlPhone}?text=${encodeURIComponent(msg)}`
    : `https://wa.me/?text=${encodeURIComponent(msg)}`;
  window.open(waUrl, '_blank', 'noopener,noreferrer');
};

window.openEditEmployeeModal = function(empId: number, source?: string) {
  const emp = currentEmployeesList.find(item => Number(item.id) === Number(empId));
  if (!emp) return;
  editingEmployeeId = Number(emp.id);

  const modal = document.getElementById('modalAddEmployee');
  const form = document.getElementById('formAddEmployee') as HTMLFormElement;
  if (!modal || !form) return;

  const titleEl = modal.querySelector('.modal-header h3');
  if (titleEl) titleEl.textContent = '✏️ تعديل بيانات الموظف';

  const qrOnlySection = document.getElementById('empEditQrOnlySection');
  const showQrFields = source === 'performance_table';
  empEditModalQrUrl = '';
  empEditModalQrEmpName = emp.name || '';
  empEditModalQrEmpPhone = emp.phone || '';
  if (qrOnlySection) {
    qrOnlySection.style.display = showQrFields ? 'block' : 'none';
  }
  if (showQrFields) {
    const schedInp = document.getElementById('empFormScheduledArrival') as HTMLInputElement | null;
    const lunchAllowedSel = document.getElementById('empFormLunchAllowed') as HTMLSelectElement | null;
    const lunchInp = document.getElementById('empFormLunchMinutes') as HTMLInputElement | null;
    const qrPreviewInp = document.getElementById('empFormQrLinkPreview') as HTMLInputElement | null;
    if (schedInp) schedInp.value = String(emp.scheduled_arrival_time || '09:00').trim() || '09:00';
    const isLunchPermitted = !(emp.lunch_break_allowed === false || emp.lunch_break_allowed === 0 || emp.lunch_break_allowed === '0' || emp.lunch_break_allowed === 'false');
    if (lunchAllowedSel) {
      lunchAllowedSel.value = isLunchPermitted ? 'true' : 'false';
    }
    if (lunchInp) {
      lunchInp.value = emp.lunch_free_minutes !== undefined && emp.lunch_free_minutes !== null && emp.lunch_free_minutes !== ''
        ? String(emp.lunch_free_minutes)
        : '';
      lunchInp.disabled = !isLunchPermitted;
      lunchInp.style.opacity = isLunchPermitted ? '1' : '0.5';
    }
    if (qrPreviewInp) qrPreviewInp.value = 'جاري تجهيز رابط QR...';
    fetch('/api/attendance/admin/employees/' + emp.id + '/personal-link', { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then(linkData => {
        if (linkData?.success && linkData?.path && Number(editingEmployeeId) === Number(emp.id)) {
          const fullUrl = resolveEmployeePublicOrigin(linkData.public_base_url) + linkData.path;
          empEditModalQrUrl = fullUrl;
          if (qrPreviewInp) qrPreviewInp.value = fullUrl;
        }
      })
      .catch(() => {
        if (qrPreviewInp) qrPreviewInp.value = '';
      });
  }

  const nameInput = form.querySelector('[name="name"]') as HTMLInputElement;
  const empIdInput = form.querySelector('[name="employee_id"]') as HTMLInputElement;
  const empIdModeWrap = document.getElementById('empFormIdModeWrap');
  const empIdModeHidden = document.getElementById('empFormEmployeeIdMode') as HTMLInputElement | null;
  const empIdHint = document.getElementById('empFormEmployeeIdHint');
  if (empIdModeWrap) empIdModeWrap.style.display = 'none';
  if (empIdModeHidden) empIdModeHidden.value = '';
  if (empIdHint) {
    empIdHint.style.display = 'none';
    empIdHint.textContent = '';
  }
  if (empIdInput) {
    empIdInput.readOnly = false;
    empIdInput.required = false;
    empIdInput.style.background = '';
    empIdInput.style.borderColor = '';
    empIdInput.style.color = '';
    empIdInput.style.fontWeight = '';
    empIdInput.title = '';
  }
  const dailyHoursInput = form.querySelector('[name="daily_working_hours"]') as HTMLInputElement;
  const monthlyHoursInput = form.querySelector('[name="monthly_working_hours"]') as HTMLInputElement;
  const phoneInput = form.querySelector('[name="phone"]') as HTMLInputElement;
  const homeAddressInput = form.querySelector('[name="home_address"]') as HTMLInputElement;
  const emergencyPhoneInput = form.querySelector('[name="emergency_phone"]') as HTMLInputElement;
  const statusSelect = form.querySelector('[name="employment_status"]') as HTMLSelectElement;
  const termDateInput = form.querySelector('[name="termination_date"]') as HTMLInputElement;

  if (nameInput) nameInput.value = emp.name || '';
  if (empIdInput) empIdInput.value = emp.employee_id || '';
  const dHours = emp.daily_working_hours !== undefined && emp.daily_working_hours !== null && emp.daily_working_hours !== '' ? String(emp.daily_working_hours) : '8';
  if (dailyHoursInput) dailyHoursInput.value = dHours;
  syncEmpFormMonthlyHours(dHours);
  if (monthlyHoursInput && !monthlyHoursInput.value && Number(dHours) > 0) {
    monthlyHoursInput.value = String(Math.round(Number(dHours) * 30 * 100) / 100);
  }
  if (phoneInput) phoneInput.value = emp.phone || '';
  if (homeAddressInput) homeAddressInput.value = emp.home_address || '';
  if (emergencyPhoneInput) emergencyPhoneInput.value = emp.emergency_phone || '';
  const empStatus = String(emp.employment_status || '').trim() === 'منقطع عن العمل' ? 'منقطع عن العمل' : 'على رأس عمله';
  if (statusSelect) {
    statusSelect.value = empStatus;
  }
  toggleEmpFormTerminationDate(empStatus);
  if (termDateInput) {
    termDateInput.value = empStatus === 'منقطع عن العمل' ? (emp.termination_date || '') : '';
  }

  pendingEmployeeFormFiles = [];
  existingEmployeeFormFiles = [];
  const filesInput = document.getElementById('empFormFilesInput') as HTMLInputElement | null;
  if (filesInput) filesInput.value = '';
  renderEmpFormFilesList();
  fetch('/api/modules/employees/' + emp.id + '/files')
    .then(r => r.ok ? r.json() : [])
    .then(files => {
      existingEmployeeFormFiles = Array.isArray(files) ? files : [];
      renderEmpFormFilesList();
    })
    .catch(() => {});

  modal.classList.add('open');
  setTimeout(() => {
    if (nameInput) {
      nameInput.focus();
      nameInput.select();
    }
  }, 40);
};

// 5. Receivables & Payables (الذمم)
async function loadReceivablesTab() {
  try {
    const res = await fetch('/api/modules/receivables');
    const data = await res.json();

    document.getElementById('recKpiTotalReceivable').textContent = formatCurrency(data.total_receivable);
    document.getElementById('recKpiTotalPayable').textContent = formatCurrency(data.total_payable);
    document.getElementById('recKpiNet').textContent = formatCurrency(data.net_receivable);

    const custBody = document.getElementById('receivablesCustomersBody');
    if (custBody) {
      if (data.customers.length === 0) {
        custBody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:1rem;">لا توجد ذمم مدينة مسجلة</td></tr>';
      } else {
        custBody.innerHTML = '';
        data.customers.forEach(c => {
          const tr = document.createElement('tr');
          tr.innerHTML = `
            <td style="font-weight:700;">${c.name}</td>
            <td>${c.phone || '-'}</td>
            <td>${c.tax_number || '-'}</td>
            <td style="text-align:center; font-weight:700; color:#059669;">${formatCurrency(c.balance)}</td>
          `;
          custBody.appendChild(tr);
        });
      }
    }

    const suppBody = document.getElementById('receivablesSuppliersBody');
    if (suppBody) {
      if (data.suppliers.length === 0) {
        suppBody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:1rem;">لا توجد ذمم دائنة مسجلة</td></tr>';
      } else {
        suppBody.innerHTML = '';
        data.suppliers.forEach(s => {
          const tr = document.createElement('tr');
          tr.innerHTML = `
            <td style="font-weight:700;">${s.name}</td>
            <td>${s.phone || '-'}</td>
            <td>${s.tax_number || '-'}</td>
            <td style="text-align:center; font-weight:700; color:#dc2626;">${formatCurrency(s.balance)}</td>
          `;
          suppBody.appendChild(tr);
        });
      }
    }
  } catch (err) {
    console.error('Error loading receivables:', err);
  }
}

// 6. Checks Module (الشيكات - Managed by React ChecksSection component)

// 7. Partners Module (الشركاء)
async function loadPartnersTab() {
  try {
    const res = await fetch('/api/modules/partners');
    const partners = await res.json();

    let totalCap = 0;
    let totalDraw = 0;
    partners.forEach(p => {
      totalCap += Number(p.capital || 0);
      totalDraw += Number(p.drawings || 0);
    });

    document.getElementById('partKpiTotalCapital').textContent = formatCurrency(totalCap);
    document.getElementById('partKpiTotalDrawings').textContent = formatCurrency(totalDraw);
    document.getElementById('partKpiNetEquity').textContent = formatCurrency(totalCap - totalDraw);

    const tbody = document.getElementById('partnersTableBody');
    if (!tbody) return;
    if (partners.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:1.5rem;">لا يوجد شركاء مسجلون. انقر فوق (+ إضافة شريك جديد)</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    partners.forEach(p => {
      const net = (p.capital || 0) - (p.drawings || 0);
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="font-weight:700; color:#1e293b;">${p.name}</td>
        <td style="text-align:center; font-weight:700;">${p.share_percentage}%</td>
        <td style="text-align:center; font-weight:700; color:#1e40af;">${formatCurrency(p.capital)}</td>
        <td style="text-align:center; color:#dc2626;">${formatCurrency(p.drawings)}</td>
        <td style="text-align:center; font-weight:700; color:#059669;">${formatCurrency(net)}</td>
        <td>${p.phone || '-'}</td>
        <td style="text-align:center;">
          <button class="btn-del-row" title="حذف الشريك" onclick="deleteModuleItem('/api/modules/partners/${p.id}', loadPartnersTab)">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error loading partners:', err);
  }
}

// 8. Investments Module (الاستثمار)
async function loadInvestmentsTab() {
  try {
    const res = await fetch('/api/modules/investments');
    const investments = await res.json();

    let totalInit = 0;
    let totalCur = 0;
    let totalRet = 0;
    investments.forEach(i => {
      totalInit += Number(i.initial_amount || 0);
      totalCur += Number(i.current_value || 0);
      totalRet += Number(i.returns || 0);
    });

    document.getElementById('invKpiInitial').textContent = formatCurrency(totalInit);
    document.getElementById('invKpiCurrent').textContent = formatCurrency(totalCur);
    document.getElementById('invKpiReturns').textContent = formatCurrency(totalRet);

    const tbody = document.getElementById('investmentsTableBody');
    if (!tbody) return;
    if (investments.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:1.5rem;">لا توجد استثمارات مسجلة. انقر فوق (+ إضافة استثمار جديد)</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    investments.forEach(i => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="font-weight:700; color:#0f766e;">${i.title}</td>
        <td><span class="badge-status badge-in_transit">${i.category || 'تطوير أعمال'}</span></td>
        <td style="text-align:center;">${i.start_date}</td>
        <td style="text-align:center; font-weight:700;">${formatCurrency(i.initial_amount)}</td>
        <td style="text-align:center; font-weight:700; color:#1e40af;">${formatCurrency(i.current_value)}</td>
        <td style="text-align:center; font-weight:700; color:#059669;">${formatCurrency(i.returns)}</td>
        <td style="text-align:center;"><span class="badge-status badge-active">${i.status === 'active' ? 'نشط' : i.status}</span></td>
        <td style="text-align:center;">
          <button class="btn-del-row" title="حذف الاستثمار" onclick="deleteModuleItem('/api/modules/investments/${i.id}', loadInvestmentsTab)">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error loading investments:', err);
  }
}

// 9. Imports Module (ادارة الواردات - تحليل المبيعات والربح ورأس المال والالتزامات والاستثمارات)
let importsSalesCache: any[] = [];

async function loadImportsTab() {
  const tbody = document.getElementById('importsSalesBreakdownBody');
  if (tbody && importsSalesCache.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:1.5rem; color:#64748b;">جاري تحميل بيانات المبيعات من دفتر اليومية...</td></tr>';
  }
  try {
    const res = await fetch('/api/modules/sales-summary');
    const data = await res.json();
    importsSalesCache = Array.isArray(data.history) ? data.history : [];
    applyImportsFilters();
  } catch (err) {
    console.error('Error loading imports breakdown:', err);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:1.5rem; color:#dc2626;">تعذر تحميل البيانات من دفتر اليومية.</td></tr>';
    }
  }
}
window.loadImportsTab = loadImportsTab;

function applyImportsFilters() {
  const fromDate = (document.getElementById('importsFilterFrom') as HTMLInputElement)?.value || '';
  const toDate = (document.getElementById('importsFilterTo') as HTMLInputElement)?.value || '';

  let list = importsSalesCache.filter(r => {
    const total = parseFloat(r.day_total) || 0;
    if (total <= 0) return false;
    const rDate = r.sheet_date || '';
    if (fromDate && rDate < fromDate) return false;
    if (toDate && rDate > toDate) return false;
    return true;
  });

  // ترتيب التواريخ من الأقدم إلى الأحدث
  list.sort((a, b) => (a.sheet_date || '').localeCompare(b.sheet_date || ''));

  let sumSales = 0;
  let sumProfit = 0;
  let sumCapital = 0;
  let sumLiabilities = 0;
  let sumInvestments = 0;

  const tbody = document.getElementById('importsSalesBreakdownBody');
  const tfoot = document.getElementById('importsSalesBreakdownFoot');
  if (!tbody) return;

  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:2rem; color:#64748b; font-weight:600;">لا توجد مبيعات مسجلة في دفتر اليومية تطابق الفترة المحددة</td></tr>';
    if (tfoot) tfoot.innerHTML = '';
    updateImportsKpis(0, 0, 0, 0, 0, 0);
    return;
  }

  tbody.innerHTML = '';
  list.forEach(r => {
    const total = Math.round(Number(r.day_total || 0) * 100) / 100;
    const profit = Math.round(total * 0.40 * 100) / 100;
    const capital = Math.round((total - profit) * 100) / 100;
    const liabilities = Math.round(profit * 0.75 * 100) / 100;
    const investments = Math.round(profit * 0.25 * 100) / 100;

    sumSales += total;
    sumProfit += profit;
    sumCapital += capital;
    sumLiabilities += liabilities;
    sumInvestments += investments;

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="padding: 9px 12px; text-align: center; font-weight: 700; border-left: 1px solid #e2e8f0;">${r.day_name || '-'}</td>
      <td style="padding: 9px 12px; text-align: center; font-weight: 600; color: #475569; border-left: 1px solid #e2e8f0;">${r.sheet_date || '-'}</td>
      <td style="padding: 9px 12px; text-align: center; font-weight: 700; color: #1e3a8a; border-left: 1px solid #e2e8f0;">${formatCurrency(total)}</td>
      <td style="padding: 9px 12px; text-align: center; font-weight: 700; color: #059669; border-left: 1px solid #e2e8f0;">${formatCurrency(profit)}</td>
      <td style="padding: 9px 12px; text-align: center; font-weight: 700; color: #2563eb; border-left: 1px solid #e2e8f0;">${formatCurrency(capital)}</td>
      <td style="padding: 9px 12px; text-align: center; font-weight: 700; color: #d97706; border-left: 1px solid #e2e8f0;">${formatCurrency(liabilities)}</td>
      <td style="padding: 9px 12px; text-align: center; font-weight: 700; color: #9333ea;">${formatCurrency(investments)}</td>
    `;
    tbody.appendChild(tr);
  });

  if (tfoot) {
    tfoot.innerHTML = `
      <tr>
        <td style="padding: 10px 14px; text-align: center; font-weight: 900; border-left: 1px solid #cbd5e1;">المجموع الكلي</td>
        <td style="padding: 10px 14px; text-align: center; font-weight: 900; border-left: 1px solid #cbd5e1; color: #475569;">${list.length} يوم</td>
        <td style="padding: 10px 14px; text-align: center; font-weight: 900; border-left: 1px solid #cbd5e1; color: #1e3a8a;">${formatCurrency(sumSales)}</td>
        <td style="padding: 10px 14px; text-align: center; font-weight: 900; border-left: 1px solid #cbd5e1; color: #059669;">${formatCurrency(sumProfit)}</td>
        <td style="padding: 10px 14px; text-align: center; font-weight: 900; border-left: 1px solid #cbd5e1; color: #2563eb;">${formatCurrency(sumCapital)}</td>
        <td style="padding: 10px 14px; text-align: center; font-weight: 900; border-left: 1px solid #cbd5e1; color: #d97706;">${formatCurrency(sumLiabilities)}</td>
        <td style="padding: 10px 14px; text-align: center; font-weight: 900; color: #9333ea;">${formatCurrency(sumInvestments)}</td>
      </tr>
    `;
  }

  updateImportsKpis(list.length, sumSales, sumProfit, sumCapital, sumLiabilities, sumInvestments);
}
window.applyImportsFilters = applyImportsFilters;

function updateImportsKpis(days: number, sales: number, profit: number, capital: number, liabilities: number, investments: number) {
  const setEl = (id: string, val: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  setEl('impKpiSalesDays', String(days));
  setEl('impKpiTotalSales', formatCurrency(sales));
  setEl('impKpiTotalProfit', formatCurrency(profit));
  setEl('impKpiTotalCapital', formatCurrency(capital));
  setEl('impKpiTotalLiabilities', formatCurrency(liabilities));
  setEl('impKpiTotalInvestments', formatCurrency(investments));
}

// 10. Profit & Loss Statement (الارباح و الخسائر + ملخص مجمّع لكل الفروع)
(window as any).setProfitLossReportScope = function(scope: 'branch' | 'all') {
  profitLossReportScope = scope === 'all' ? 'all' : 'branch';
  updateScopeToggleButtons('btnPlScopeBranch', 'btnPlScopeAll', profitLossReportScope);
  loadProfitLossTab();
};

function renderProfitLossBranchesComparison(rows: any[], plTotals: any) {
  const card = document.getElementById('plBranchesComparisonCard');
  const tbody = document.getElementById('plBranchesComparisonBody');
  const tfoot = document.getElementById('plBranchesComparisonFoot');
  const pill = document.getElementById('plBranchesComparisonPill');
  if (!card || !tbody || !tfoot) return;

  if (profitLossReportScope !== 'all' || !Array.isArray(rows) || rows.length === 0) {
    card.style.display = 'none';
    return;
  }

  card.style.display = 'block';
  if (pill) pill.textContent = `${rows.length} فروع`;

  tbody.innerHTML = rows.map((b: any) => {
    const netColor = Number(b.net_profit || 0) >= 0 ? '#059669' : '#dc2626';
    return `
      <tr>
        <td style="text-align:right; font-weight:800; color:#1e3a8a;">
          ${escapeHtml(b.branch_name)} <span style="font-size:0.74rem; color:#64748b;">(${escapeHtml(b.branch_code)})</span>
        </td>
        <td style="text-align:center;">
          <span style="padding:2px 7px; border-radius:999px; font-size:0.72rem; font-weight:700; background:${b.is_active !== false ? '#dcfce7' : '#fee2e2'}; color:${b.is_active !== false ? '#166534' : '#991b1b'};">
            ${b.is_active !== false ? 'نشط' : 'معطّل'}
          </span>
        </td>
        <td style="text-align:center; font-weight:700; color:#059669;">${formatCurrency(b.total_revenues)}</td>
        <td style="text-align:center; font-weight:700; color:#b45309;">${Number(b.items_count || 0).toLocaleString()}</td>
        <td style="text-align:center; font-weight:700; color:#1e40af;">${formatCurrency(b.gross_profit)}</td>
        <td style="text-align:center; font-weight:600; color:#ea580c;">${formatCurrency(b.internal_expenses)}</td>
        <td style="text-align:center; font-weight:600; color:#0f766e;">${formatCurrency(b.employee_expenses)}</td>
        <td style="text-align:center; font-weight:900; color:${netColor};">${formatCurrency(b.net_profit)}</td>
        <td style="text-align:center; font-weight:800; color:${netColor}; direction:ltr;">${b.net_profit_margin || 0}%</td>
      </tr>
    `;
  }).join('');

  const grandNetColor = Number(plTotals?.net_profit || 0) >= 0 ? '#059669' : '#dc2626';
  tfoot.innerHTML = `
    <tr>
      <td colspan="2" style="text-align:right;">الإجمالي المجمّع لكل الفروع</td>
      <td style="text-align:center; color:#059669;">${formatCurrency(plTotals?.total_revenues)}</td>
      <td style="text-align:center; color:#b45309;">${Number(plTotals?.items_count || 0).toLocaleString()}</td>
      <td style="text-align:center; color:#1e40af;">${formatCurrency(plTotals?.gross_profit)}</td>
      <td style="text-align:center; color:#ea580c;">${formatCurrency(plTotals?.breakdown?.internal_expenses)}</td>
      <td style="text-align:center; color:#0f766e;">${formatCurrency(plTotals?.breakdown?.employee_expenses)}</td>
      <td style="text-align:center; color:${grandNetColor}; font-size:0.94rem;">${formatCurrency(plTotals?.net_profit)}</td>
      <td style="text-align:center; color:${grandNetColor}; direction:ltr;">${plTotals?.net_profit_margin || 0}%</td>
    </tr>
  `;
}

async function loadProfitLossTab() {
  updateScopeToggleButtons('btnPlScopeBranch', 'btnPlScopeAll', profitLossReportScope);
  try {
    const url = profitLossReportScope === 'all' ? '/api/modules/profit-loss?scope=all' : '/api/modules/profit-loss';
    const res = await fetch(url);
    const pl = await res.json();

    document.getElementById('plKpiRevenues').textContent = formatCurrency(pl.total_revenues);
    document.getElementById('plKpiCostOfGoods').textContent = formatCurrency(pl.cost_of_goods);
    document.getElementById('plKpiGrossProfit').textContent = formatCurrency(pl.gross_profit);
    document.getElementById('plKpiExpenses').textContent = formatCurrency(pl.operating_expenses);

    const netEl = document.getElementById('plKpiNetProfit');
    netEl.textContent = formatCurrency(pl.net_profit);
    netEl.style.color = pl.net_profit >= 0 ? '#059669' : '#dc2626';

    const marginEl = document.getElementById('plMarginVal');
    if (marginEl) {
      marginEl.textContent = `${pl.net_profit_margin || 0}%`;
    }

    // Populate detailed breakdown rows
    document.getElementById('plValSalesChannels').textContent = formatCurrency(pl.breakdown.sales_channels);
    document.getElementById('plValExtraRev').textContent = formatCurrency(pl.breakdown.extra_revenues);
    document.getElementById('plValTotalRev').textContent = formatCurrency(pl.total_revenues);

    document.getElementById('plValPurchases').textContent = formatCurrency(pl.cost_of_goods);
    document.getElementById('plValGross').textContent = formatCurrency(pl.gross_profit);

    document.getElementById('plValInternalExp').textContent = formatCurrency(pl.breakdown.internal_expenses);
    document.getElementById('plValEmployeeExp').textContent = formatCurrency(pl.breakdown.employee_expenses);
    document.getElementById('plValOtherExp').textContent = formatCurrency(pl.breakdown.other_expenses);
    document.getElementById('plValTotalExp').textContent = formatCurrency(pl.operating_expenses);

    const netFinal = document.getElementById('plValNetFinal');
    netFinal.textContent = formatCurrency(pl.net_profit);
    netFinal.style.color = pl.net_profit >= 0 ? '#059669' : '#dc2626';

    renderProfitLossBranchesComparison(pl.branches_comparison || [], pl);
  } catch (err) {
    console.error('Error loading profit & loss:', err);
  }
}

// Reset all open module views & branch caches immediately when switching branch
let branchEmployeesSyncSeq = 0;
(window as any).resetModuleBranchState = function() {
  salesDataCache = [];
  expensesDataCache = [];
  currentEmployeesList = [];
  currentEmployeeAllTransactions = [];
  empNextNumberRequestSeq += 1;
  empFormAutoNextId = 'EMP-001';
  empFormLastExistingId = '';
  empFormManualIdDraft = '';
  const addEmpModal = document.getElementById('modalAddEmployee');
  if (addEmpModal && addEmpModal.classList.contains('open') && typeof window.closeModal === 'function') {
    window.closeModal('modalAddEmployee');
  }
  if (typeof showSuppliersOverview === 'function') showSuppliersOverview();
  if (typeof showEmployeesOverview === 'function') showEmployeesOverview();
  // Refresh branch-scoped suppliers & employees dropdown caches in background
  fetch('/api/modules/suppliers', { cache: 'no-store' })
    .then(r => r.ok ? r.json() : [])
    .then(sups => { if (Array.isArray(sups)) syncSuppliersPageToDailyDropdown(sups); })
    .catch(() => {});
  const syncSeq = ++branchEmployeesSyncSeq;
  fetch('/api/modules/employees', { cache: 'no-store' })
    .then(r => r.ok ? r.json() : [])
    .then(emps => {
      if (syncSeq !== branchEmployeesSyncSeq) return;
      if (Array.isArray(emps)) {
        currentEmployeesList = emps;
        syncEmployeesPageToDailyDropdown(emps);
      }
    })
    .catch(() => {});
};

// Master Tab Switcher
window.switchTab = function(targetTab) {
  if (
    typeof (window as any).__erpCanAccessPage === 'function' &&
    !(window as any).__erpCanAccessPage(targetTab)
  ) {
    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast('⛔ ليس لديك صلاحية للوصول إلى هذه الصفحة');
    }
    return;
  }
  modulesState.activeTab = targetTab;

  // Update tabs highlight
  document.querySelectorAll('.nav-tab').forEach(t => {
    if (t.dataset.tab === targetTab) {
      t.classList.add('active');
    } else {
      t.classList.remove('active');
    }
  });

  // Views mapping
  const allViews = [
    'tabDailyView', 'tabPosView', 'tabSalesView', 'tabExpensesView', 'tabSuppliersView',
    'tabEmployeesView', 'tabReceivablesView', 'tabChecksView', 'tabPartnersView',
    'tabInvestmentsView', 'tabImportsView', 'tabProfitLossView', 'tabAccountsView',
    'tabSettingsView', 'tabSystemCommandsView', 'tabBanksView', 'tabSoldItemsLedgerView', 'tabGoodsCostView'
  ];

  const viewIdMap = {
    daily: 'tabDailyView',
    pos: 'tabPosView',
    sales: 'tabSalesView',
    expenses: 'tabExpensesView',
    suppliers: 'tabSuppliersView',
    employees: 'tabEmployeesView',
    receivables: 'tabReceivablesView',
    checks: 'tabChecksView',
    banks: 'tabBanksView',
    partners: 'tabPartnersView',
    investments: 'tabInvestmentsView',
    imports: 'tabImportsView',
    'profit-loss': 'tabProfitLossView',
    accounts: 'tabAccountsView',
    settings: 'tabSettingsView',
    'system-commands': 'tabSystemCommandsView'
  };

  const targetViewId = viewIdMap[targetTab] || 'tabDailyView';

  allViews.forEach(vId => {
    const el = document.getElementById(vId);
    if (el) el.style.display = (vId === targetViewId) ? 'block' : 'none';
  });

  // Call loader
  if (targetTab === 'daily') {
    if (!(window as any).__dailyJournalMounted && typeof (window as any).initDailyJournal === 'function') {
      (window as any).initDailyJournal();
    } else if (typeof (window as any).refreshDailyBankAccounts === 'function') {
      (window as any).refreshDailyBankAccounts(true);
    }
  }
  if (targetTab === 'pos' && typeof (window as any).loadPosTab === 'function') (window as any).loadPosTab();
  if (targetTab === 'sales') loadSalesTab();
  if (targetTab === 'expenses') loadExpensesTab();
  if (targetTab === 'suppliers') loadSuppliersTab();
  if (targetTab === 'employees') loadEmployeesTab();
  if (targetTab === 'receivables') loadReceivablesTab();
  if (targetTab === 'checks' && typeof (window as any).loadChecksTab === 'function') (window as any).loadChecksTab();
  if (targetTab === 'banks' && typeof (window as any).loadBanksTab === 'function') (window as any).loadBanksTab();
  if (targetTab === 'partners') loadPartnersTab();
  if (targetTab === 'investments') loadInvestmentsTab();
  if (targetTab === 'imports') loadImportsTab();
  if (targetTab === 'profit-loss') loadProfitLossTab();
  if (targetTab === 'accounts' && typeof window.loadAccountsTab === 'function') window.loadAccountsTab();
  if (targetTab === 'settings' && typeof window.loadSettingsTab === 'function') window.loadSettingsTab();
};

(window as any).openSoldItemsLedgerPage = function() {
  const expEl = document.getElementById('tabExpensesView');
  const soldEl = document.getElementById('tabSoldItemsLedgerView');
  if (expEl) expEl.style.display = 'none';
  if (soldEl) soldEl.style.display = 'block';
  document.querySelectorAll('.nav-tab').forEach(t => {
    if ((t as HTMLElement).dataset.tab === 'expenses') t.classList.add('active');
    else t.classList.remove('active');
  });
  if (typeof (window as any).loadSoldItemsLedger === 'function') {
    (window as any).loadSoldItemsLedger();
  }
};

(window as any).openExpensesMainPage = function() {
  const soldEl = document.getElementById('tabSoldItemsLedgerView');
  const expEl = document.getElementById('tabExpensesView');
  if (soldEl) soldEl.style.display = 'none';
  if (expEl) expEl.style.display = 'block';
  if (typeof loadExpensesTab === 'function') {
    loadExpensesTab();
  }
};

(window as any).openGoodsCostPage = function() {
  const suppEl = document.getElementById('tabSuppliersView');
  const goodsEl = document.getElementById('tabGoodsCostView');
  if (suppEl) suppEl.style.display = 'none';
  if (goodsEl) goodsEl.style.display = 'block';
  document.querySelectorAll('.nav-tab').forEach(t => {
    if ((t as HTMLElement).dataset.tab === 'suppliers') t.classList.add('active');
    else t.classList.remove('active');
  });
  if (typeof (window as any).loadGoodsCostReport === 'function') {
    (window as any).loadGoodsCostReport();
  }
};

(window as any).openSuppliersMainPage = function() {
  const goodsEl = document.getElementById('tabGoodsCostView');
  const suppEl = document.getElementById('tabSuppliersView');
  if (goodsEl) goodsEl.style.display = 'none';
  if (suppEl) suppEl.style.display = 'block';
  if (typeof loadSuppliersTab === 'function') {
    loadSuppliersTab();
  }
};

// 12. Settings Module (الإعدادات)
const DEFAULT_SALES_FIELD_NAMES = {
  sales_cash: { name: 'صندوق', icon: '💵' },
  sales_delivery: { name: 'توصيل', icon: '🛵' },
  sales_visa: { name: 'فيزا / NETWORK', icon: '💳' },
  sales_ittihad: { name: 'فيزا / الاتحاد', icon: '🏦' },
  sales_ittihad_qr: { name: 'الاتحاد / QR', icon: '📱' },
  sales_cliq: { name: 'كليك', icon: '⚡' },
  sales_other: { name: 'مبيعات أخرى', icon: '🌐' },
  sales_items_count: { name: 'عدد القطع المباعة', icon: '📦' }
};

window.getCustomSalesFieldNames = function() {
  try {
    const raw = localStorage.getItem(branchStorageKey('custom_sales_field_names'));
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.error('Error reading custom field names:', e);
  }
  return {};
};

(window as any).loadCustomSalesFieldNamesFromServer = async function() {
  try {
    const res = await fetch('/api/settings/sales-field-names', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data?.success && data?.names && typeof data.names === 'object') {
        localStorage.setItem(branchStorageKey('custom_sales_field_names'), JSON.stringify(data.names));
      }
    }
  } catch {}
  if (typeof window.populateSettingsFieldInputs === 'function') window.populateSettingsFieldInputs();
  if (typeof window.applyCustomFieldNames === 'function') window.applyCustomFieldNames();
};

window.getSalesFieldName = function(key) {
  const custom = window.getCustomSalesFieldNames();
  if (custom && custom[key] && custom[key].trim()) {
    return custom[key].trim();
  }
  return DEFAULT_SALES_FIELD_NAMES[key] ? DEFAULT_SALES_FIELD_NAMES[key].name : key;
};

window.showDailySettingsBranch = function(branchId, btnEl) {
  // Update buttons cleanly using unified CSS classes
  document.querySelectorAll('.daily-branch-btn').forEach(b => {
    b.classList.remove('active');
  });

  const activeBtn = (btnEl || document.querySelector(`.daily-branch-btn[data-branch="${branchId}"]`)) as HTMLElement | null;
  if (activeBtn) {
    activeBtn.classList.add('active');
  }

  // Update panels
  document.querySelectorAll('.daily-settings-branch-panel').forEach(p => {
    (p as HTMLElement).style.display = 'none';
    p.classList.remove('active');
  });

  const target = document.getElementById(branchId);
  if (target) {
    (target as HTMLElement).style.display = 'block';
    target.classList.add('active');
  }

  if (branchId === 'branch_daily_cash' && typeof (window as any).loadCashMovements === 'function') {
    (window as any).loadCashMovements();
  }
  if (branchId === 'branch_daily_extra_revenues' && typeof (window as any).loadExtraRevMovements === 'function') {
    (window as any).loadExtraRevMovements();
  }
};

window.showSettingsSection = function(secId, btnEl) {
  if (secId === 'sec_cash_opening') {
    window.showSettingsSection('sec_daily_sales');
    if (typeof (window as any).showDailySettingsBranch === 'function') {
      (window as any).showDailySettingsBranch('branch_daily_cash');
    }
    return;
  }

  // Enforce permission BEFORE switching visible section!
  if (secId === 'sec_users_permissions') {
    if (
      typeof (window as any).__erpCanPerformAction === 'function' &&
      !(window as any).__erpCanPerformAction('can_manage_users')
    ) {
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('⛔ ليس لديك صلاحية إدارة المستخدمين وتفويض الصلاحيات');
      }
      return;
    }
  }

  // Update buttons (resolve button automatically if not passed explicitly)
  const resolvedBtn = btnEl || document.querySelector(`.settings-nav-btn[data-sec="${secId}"]`);
  document.querySelectorAll('.settings-nav-btn').forEach(b => b.classList.remove('active'));
  if (resolvedBtn) resolvedBtn.classList.add('active');

  // Update panels
  document.querySelectorAll('.settings-sec-panel').forEach(p => p.classList.remove('active'));
  const target = document.getElementById(secId);
  if (target) {
    target.classList.add('active');
  }
  if (secId === 'sec_expenses' && typeof window.renderExpenseSettingsTables === 'function') {
    window.renderExpenseSettingsTables();
  }
  if (secId === 'sec_users_permissions') {
    window.dispatchEvent(new CustomEvent('users-permissions-opened'));
  }
  if (secId === 'sec_attendance_qr') {
    window.dispatchEvent(new CustomEvent('attendance-settings-opened'));
  }
  if (secId === 'sec_system_general') {
    loadCompanySystemSettings(true);
    const curOriginInput = document.getElementById('settingCurrentOriginUrl') as HTMLInputElement | null;
    if (curOriginInput && typeof window !== 'undefined') {
      curOriginInput.value = window.location.origin;
    }
  }
  if (secId === 'sec_daily_sales') {
    const activeBranch = document.querySelector('.daily-settings-branch-panel.active') || document.getElementById('branch_daily_sales_fields');
    if (activeBranch && typeof (window as any).showDailySettingsBranch === 'function') {
      (window as any).showDailySettingsBranch(activeBranch.id);
    }
  }
};

window.updateFieldNamePreview = function(key) {
  const inp = document.getElementById(`custName_${key}`) as HTMLInputElement | null;
  const prev = document.getElementById(`prev_${key}`);
  if (inp && prev) {
    const val = inp.value.trim();
    prev.textContent = val || (DEFAULT_SALES_FIELD_NAMES[key] ? DEFAULT_SALES_FIELD_NAMES[key].name : '');
    if (typeof window.applyCustomFieldNames === 'function') {
      window.applyCustomFieldNames();
    }
  }
};

window.populateSettingsFieldInputs = function() {
  const custom = window.getCustomSalesFieldNames();
  Object.keys(DEFAULT_SALES_FIELD_NAMES).forEach(key => {
    const inp = document.getElementById(`custName_${key}`);
    const prev = document.getElementById(`prev_${key}`);
    const currentCustom = (custom && custom[key]) ? custom[key] : '';
    const defaultName = DEFAULT_SALES_FIELD_NAMES[key].name;
    if (inp) inp.value = currentCustom;
    if (prev) prev.textContent = currentCustom || defaultName;
  });
};

window.saveSalesFieldNames = async function() {
  if (
    typeof (window as any).__erpCanPerformAction === 'function' &&
    !(window as any).__erpCanPerformAction('can_create_edit')
  ) {
    notifyToastSafe('⛔ حسابك في وضع العرض فقط — ليس لديك صلاحية تعديل مسميات الخانات');
    return;
  }
  const custom: Record<string, string> = {};
  Object.keys(DEFAULT_SALES_FIELD_NAMES).forEach(key => {
    const inp = document.getElementById(`custName_${key}`) as HTMLInputElement | null;
    if (inp && inp.value.trim()) {
      custom[key] = inp.value.trim();
    }
  });
  try {
    const res = await fetch('/api/settings/sales-field-names', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ names: custom })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false) {
      notifyToastSafe(data?.error || 'تعذر حفظ مسميات الخانات');
      return;
    }
    localStorage.setItem(branchStorageKey('custom_sales_field_names'), JSON.stringify(custom));
    window.applyCustomFieldNames();
    notifyToastSafe('تم حفظ وتطبيق أسماء الخانات الجديدة لهذا الفرع بنجاح!');
  } catch {
    notifyToastSafe('حدث خطأ في الاتصال بالخادم أثناء حفظ المسميات');
  }
};

window.resetSalesFieldNames = async function() {
  if (
    typeof (window as any).__erpCanPerformAction === 'function' &&
    !(window as any).__erpCanPerformAction('can_create_edit')
  ) {
    notifyToastSafe('⛔ حسابك في وضع العرض فقط — ليس لديك صلاحية استعادة المسميات');
    return;
  }
  if (!confirm('هل أنت متأكد من رغبتك في استعادة الأسماء الافتراضية الأصلية لكافة خانات المبيعات في هذا الفرع؟')) return;
  try {
    const res = await fetch('/api/settings/sales-field-names', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ names: {} })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false) {
      notifyToastSafe(data?.error || 'تعذر استعادة الأسماء الافتراضية');
      return;
    }
    localStorage.removeItem(branchStorageKey('custom_sales_field_names'));
    window.populateSettingsFieldInputs();
    window.applyCustomFieldNames();
    notifyToastSafe('تمت استعادة الأسماء الافتراضية بنجاح.');
  } catch {
    notifyToastSafe('حدث خطأ في الاتصال بالخادم أثناء استعادة المسميات');
  }
};

window.applyCustomFieldNames = function() {
  const custom = window.getCustomSalesFieldNames();

  const getFieldVal = (key: string, fallback: string) => {
    if (custom && custom[key] && String(custom[key]).trim()) return String(custom[key]).trim();
    const prevEl = document.getElementById(`prev_${key}`);
    if (prevEl && prevEl.textContent && prevEl.textContent.trim()) {
      const txt = prevEl.textContent.trim();
      const defaultName = DEFAULT_SALES_FIELD_NAMES[key] ? DEFAULT_SALES_FIELD_NAMES[key].name : '';
      if (txt && txt !== defaultName) return txt;
    }
    const inpEl = document.getElementById(`custName_${key}`) as HTMLInputElement | null;
    if (inpEl && inpEl.value && inpEl.value.trim()) return inpEl.value.trim();
    return fallback;
  };

  const cashName = getFieldVal('sales_cash', 'صندوق');
  const deliveryName = getFieldVal('sales_delivery', 'توصيل');
  const visaName = getFieldVal('sales_visa', 'فيزا / NETWORK');
  const ittihadName = getFieldVal('sales_ittihad', 'فيزا / الاتحاد');
  const ittihadQrName = getFieldVal('sales_ittihad_qr', 'الاتحاد / QR');
  const cliqName = getFieldVal('sales_cliq', 'كليك');
  const otherName = getFieldVal('sales_other', 'مبيعات أخرى');
  const itemsCountName = getFieldVal('sales_items_count', 'عدد القطع المباعة');

  // 1. Daily Journal labels
  const lblCash = document.getElementById('label_sales_cash');
  if (lblCash) lblCash.textContent = `💵 ${cashName}`;
  const lblDel = document.getElementById('label_sales_delivery');
  if (lblDel) lblDel.textContent = `🛵 ${deliveryName}`;
  const lblVisa = document.getElementById('label_sales_visa');
  if (lblVisa) lblVisa.textContent = `💳 ${visaName}`;
  const lblItt = document.getElementById('label_sales_ittihad');
  if (lblItt) lblItt.textContent = `🏦 ${ittihadName}`;
  const lblIttQr = document.getElementById('label_sales_ittihad_qr');
  if (lblIttQr) lblIttQr.textContent = `📱 ${ittihadQrName}`;
  const lblCliq = document.getElementById('label_sales_cliq');
  if (lblCliq) lblCliq.textContent = `⚡ ${cliqName}`;
  const lblOther = document.getElementById('label_sales_other');
  if (lblOther) lblOther.textContent = `🌐 ${otherName}`;
  const lblItems = document.getElementById('label_sales_items_count');
  if (lblItems) {
    lblItems.innerHTML = `📦 ${itemsCountName} <span style="color: #dc2626; font-weight: 900;" title="حقل إجباري">*</span>`;
  }

  // 2. Sales table headers
  const thCash = document.getElementById('th_sales_cash');
  if (thCash) thCash.textContent = cashName;
  const thDel = document.getElementById('th_sales_delivery');
  if (thDel) thDel.textContent = deliveryName;
  const thVisa = document.getElementById('th_sales_visa');
  if (thVisa) thVisa.textContent = visaName;
  const thItt = document.getElementById('th_sales_ittihad');
  if (thItt) thItt.textContent = ittihadName;
  const thIttQr = document.getElementById('th_sales_ittihad_qr');
  if (thIttQr) thIttQr.textContent = ittihadQrName;
  const thCliq = document.getElementById('th_sales_cliq');
  if (thCliq) thCliq.textContent = cliqName;
  const thOther = document.getElementById('th_sales_other');
  if (thOther) thOther.textContent = otherName;
  const thItems = document.getElementById('th_sales_items_count');
  if (thItems) thItems.textContent = itemsCountName;

  // 3. Sales filters dropdown
  const optCash = document.getElementById('opt_sales_cash');
  if (optCash) optCash.textContent = cashName;
  const optDel = document.getElementById('opt_sales_delivery');
  if (optDel) optDel.textContent = deliveryName;
  const optVisa = document.getElementById('opt_sales_visa');
  if (optVisa) optVisa.textContent = visaName;
  const optItt = document.getElementById('opt_sales_ittihad');
  if (optItt) optItt.textContent = ittihadName;
  const optIttQr = document.getElementById('opt_sales_ittihad_qr');
  if (optIttQr) optIttQr.textContent = ittihadQrName;
  const optCliq = document.getElementById('opt_sales_cliq');
  if (optCliq) optCliq.textContent = cliqName;
  const optOther = document.getElementById('opt_sales_other');
  if (optOther) optOther.textContent = otherName;

  // 4. Sales KPI cards titles
  const kpiCash = document.getElementById('kpiTitleCash');
  if (kpiCash) kpiCash.textContent = cashName;
  const kpiDel = document.getElementById('kpiTitleDelivery');
  if (kpiDel) kpiDel.textContent = deliveryName;
  const kpiVisa = document.getElementById('kpiTitleVisa');
  if (kpiVisa) kpiVisa.textContent = visaName;
  const kpiItt = document.getElementById('kpiTitleIttihad');
  if (kpiItt) kpiItt.textContent = ittihadName;
  const kpiIttQr = document.getElementById('kpiTitleIttihadQr');
  if (kpiIttQr) kpiIttQr.textContent = ittihadQrName;
  const kpiCliq = document.getElementById('kpiTitleCliq');
  if (kpiCliq) kpiCliq.textContent = cliqName === 'كليك' ? 'كليك / QLIC' : cliqName;
  const kpiOther = document.getElementById('kpiTitleOther');
  if (kpiOther) kpiOther.textContent = otherName;
};

window.loadSettingsTab = function() {
  loadCompanySystemSettings(true);
  const curOriginInput = document.getElementById('settingCurrentOriginUrl') as HTMLInputElement | null;
  if (curOriginInput && typeof window !== 'undefined') {
    curOriginInput.value = window.location.origin;
  }
  window.populateSettingsFieldInputs();
  window.applyCustomFieldNames();
  if (typeof window.renderExpenseSettingsTables === 'function') {
    window.renderExpenseSettingsTables();
  }
  if (typeof (window as any).__erpApplyAuthPermissionsToDom === 'function') {
    (window as any).__erpApplyAuthPermissionsToDom();
  }
};

// ============================================================================
// Expense Settings Tables (2. إعدادات المصاريف: المصاريف التشغيلية & المصاريف الثابتة بدون القيمة)
// ============================================================================
function sortExpenseRowsArabic(arr) {
  if (!Array.isArray(arr)) return [];
  return [...arr].sort((a, b) => {
    const aCat = String(typeof a === 'object' && a !== null ? (a.mainCategory || '') : (a || '')).trim();
    const bCat = String(typeof b === 'object' && b !== null ? (b.mainCategory || '') : (b || '')).trim();
    if (!aCat && !bCat) return 0;
    if (!aCat) return 1;
    if (!bCat) return -1;
    return aCat.localeCompare(bCat, 'ar');
  });
}

function sortPaymentChannelsArabic(arr) {
  if (!Array.isArray(arr)) return [];
  return [...arr].sort((a, b) => {
    const aVal = String(a || '').trim();
    const bVal = String(b || '').trim();
    if (!aVal && !bVal) return 0;
    if (!aVal) return 1;
    if (!bVal) return -1;
    return aVal.localeCompare(bVal, 'ar');
  });
}

function normalizeExpenseRows(arr) {
  if (!Array.isArray(arr) || arr.length === 0) {
    return [{ mainCategory: '' }];
  }
  const seen = new Set();
  const result = [];

  arr.forEach(item => {
    if (typeof item === 'object' && item !== null) {
      const mainCat = String(item.mainCategory || '').trim();
      if (mainCat) {
        if (!seen.has(mainCat)) {
          seen.add(mainCat);
          result.push({ mainCategory: mainCat });
        }
      } else if (!item.description && (!Array.isArray(item.descriptions) || !item.descriptions.some(Boolean))) {
        result.push({ mainCategory: '' });
      }
    } else {
      const strVal = String(item || '').trim();
      if (strVal && !seen.has(strVal)) {
        seen.add(strVal);
        result.push({ mainCategory: strVal });
      } else if (!strVal) {
        result.push({ mainCategory: '' });
      }
    }
  });

  if (result.length === 0) {
    return [{ mainCategory: '' }];
  }
  return sortExpenseRowsArabic(result);
}

function hasNonEmptyExpenseRow(arr) {
  if (!Array.isArray(arr)) return false;
  return arr.some(item => {
    if (typeof item === 'object' && item !== null) {
      return Boolean(String(item.mainCategory || '').trim());
    }
    return Boolean(String(item || '').trim());
  });
}

function normalizePaymentChannels(arr) {
  if (!Array.isArray(arr) || arr.length === 0) {
    return ['نقدا', 'صندوق'];
  }
  const set = new Set(arr.map(item => String(item || '').trim()).filter(Boolean));
  set.add('نقدا');
  set.add('صندوق');
  return sortPaymentChannelsArabic(Array.from(set));
}

function sortEmployeesSettingsArabic(arr) {
  if (!Array.isArray(arr)) return [];
  return [...arr].sort((a, b) => {
    const aName = String(a?.name || '').trim();
    const bName = String(b?.name || '').trim();
    const aEmpty = !aName && !String(a?.employeeId || '').trim() && !String(a?.basicSalary || '').trim();
    const bEmpty = !bName && !String(b?.employeeId || '').trim() && !String(b?.basicSalary || '').trim();
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    return aName.localeCompare(bName, 'ar');
  });
}

function normalizeEmployeesSettingsRows(arr) {
  if (!Array.isArray(arr) || arr.length === 0) {
    return [{ name: '', employeeId: '', basicSalary: '' }];
  }
  const mapped = arr.map(item => ({
    name: String(item?.name || ''),
    employeeId: String(item?.employeeId || ''),
    basicSalary: String(item?.basicSalary || '')
  }));
  return sortEmployeesSettingsArabic(mapped);
}

function hasNonEmptyEmployeeSettingRow(arr) {
  if (!Array.isArray(arr)) return false;
  return arr.some(item =>
    Boolean(String(item?.name || '').trim() || String(item?.employeeId || '').trim() || String(item?.basicSalary || '').trim())
  );
}

function normalizeSuppliersSettingsRows(arr) {
  if (!Array.isArray(arr) || arr.length === 0) {
    return [''];
  }
  return sortPaymentChannelsArabic(arr.map(item => String(item || '')));
}

function getExpenseSettingsData() {
  try {
    const raw = localStorage.getItem(branchStorageKey('erp_expense_settings_v1'));
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        operational: normalizeExpenseRows(parsed.operational),
        fixed: normalizeExpenseRows(parsed.fixed),
        paymentChannels: normalizePaymentChannels(parsed.paymentChannels),
        employees: normalizeEmployeesSettingsRows(parsed.employees),
        suppliers: normalizeSuppliersSettingsRows(parsed.suppliers)
      };
    }
  } catch (e) {}
  return {
    operational: [{ mainCategory: '' }],
    fixed: [{ mainCategory: '' }],
    paymentChannels: ['نقدا', 'صندوق'],
    employees: [{ name: '', employeeId: '', basicSalary: '' }],
    suppliers: ['']
  };
}

function saveExpenseSettingsData(data) {
  if (
    typeof (window as any).__erpCanPerformAction === 'function' &&
    !(window as any).__erpCanPerformAction('can_create_edit')
  ) {
    notifyToastSafe('⛔ حسابك في وضع العرض فقط — ليس لديك صلاحية تعديل إعدادات المصاريف');
    return;
  }
  try {
    localStorage.setItem(branchStorageKey('erp_expense_settings_v1'), JSON.stringify(data));
    if (typeof (window as any).renderInternalExpensesTable === 'function') {
      (window as any).renderInternalExpensesTable();
    }
    if (typeof (window as any).renderEmployeeAdvancesTable === 'function') {
      (window as any).renderEmployeeAdvancesTable();
    }
    if (typeof (window as any).renderSupplierPaymentsTable === 'function') {
      (window as any).renderSupplierPaymentsTable();
    }
    fetch('/api/settings/expense-definitions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    })
      .then(async (res) => {
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          notifyToastSafe(d?.error || 'تعذر حفظ إعدادات المصاريف على الخادم');
        }
      })
      .catch(() => {});
  } catch (e) {}
}

let expenseSettingsState = getExpenseSettingsData();

async function syncExpenseDefinitionsFromServer() {
  expenseSettingsState = getExpenseSettingsData();
  try {
    const r = await fetch('/api/settings/expense-definitions');
    const cloudData = r.ok ? await r.json() : null;
    if (cloudData && (Array.isArray(cloudData.operational) || Array.isArray(cloudData.fixed) || Array.isArray(cloudData.paymentChannels) || Array.isArray(cloudData.employees) || Array.isArray(cloudData.suppliers))) {
      expenseSettingsState = {
        operational: normalizeExpenseRows(cloudData.operational),
        fixed: normalizeExpenseRows(cloudData.fixed),
        paymentChannels: normalizePaymentChannels(cloudData.paymentChannels),
        employees: normalizeEmployeesSettingsRows(cloudData.employees),
        suppliers: normalizeSuppliersSettingsRows(cloudData.suppliers)
      };
      localStorage.setItem(branchStorageKey('erp_expense_settings_v1'), JSON.stringify(expenseSettingsState));
      if (typeof window.renderExpenseSettingsTables === 'function') window.renderExpenseSettingsTables();
      if (typeof (window as any).renderInternalExpensesTable === 'function') (window as any).renderInternalExpensesTable();
      if (typeof (window as any).renderEmployeeAdvancesTable === 'function') (window as any).renderEmployeeAdvancesTable();
      if (typeof (window as any).renderSupplierPaymentsTable === 'function') (window as any).renderSupplierPaymentsTable();
    }
  } catch {}
}
(window as any).syncExpenseDefinitionsFromServer = syncExpenseDefinitionsFromServer;

// Sync from cloud database on load
syncExpenseDefinitionsFromServer();

window.renderExpenseSettingsTables = function() {
  const renderSection = (type, tbodyId) => {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    const rows = expenseSettingsState[type] || [];
    if (rows.length === 0) {
      tbody.innerHTML = `
        <tr class="empty-row-placeholder">
          <td colspan="2">لا توجد بيانات مسجلة (<span onclick="addExpenseSettingRow('${type}')">+ أضف سطر</span>)</td>
        </tr>
      `;
      return;
    }
    tbody.innerHTML = rows.map((rowObj, idx) => {
      const item = typeof rowObj === 'object' && rowObj !== null
        ? rowObj
        : { mainCategory: String(rowObj || '') };
      const safeMainCat = String(item.mainCategory || '').replace(/"/g, '&quot;');
      return `
        <tr>
          <td>
            <input type="text" class="table-input" style="text-align: center; font-weight: 700;" value="${safeMainCat}" placeholder="التصنيف الرئيسي"
                   oninput="updateExpenseSettingRow('${type}', ${idx}, 'mainCategory', this.value)"
                   onblur="onExpenseSettingInputBlur()">
          </td>
          <td style="width: 38px; text-align: center;">
            <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteExpenseSettingRow('${type}', ${idx})">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  };

  const renderPaymentChannels = (tbodyId) => {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    const rows = expenseSettingsState.paymentChannels || [];
    if (rows.length === 0) {
      tbody.innerHTML = `
        <tr class="empty-row-placeholder">
          <td colspan="2">لا توجد قنوات دفع مسجلة (<span onclick="addExpenseSettingRow('paymentChannels')">+ أضف قناة دفع</span>)</td>
        </tr>
      `;
      return;
    }
    tbody.innerHTML = rows.map((val, idx) => {
      const safeVal = String(val || '').replace(/"/g, '&quot;');
      return `
        <tr>
          <td>
            <input type="text" class="table-input" style="text-align: center;" value="${safeVal}" placeholder="قناة الدفع (مثلاً: صندوق، بنك، كليك...)"
                   oninput="updateExpenseSettingRow('paymentChannels', ${idx}, this.value)"
                   onblur="onExpenseSettingInputBlur()">
          </td>
          <td style="width: 38px; text-align: center;">
            <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteExpenseSettingRow('paymentChannels', ${idx})">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  };

  const renderEmployeesSettings = () => {
    const tbody = document.getElementById('settingsEmployeesBody');
    if (!tbody) return;
    const rows = expenseSettingsState.employees || [];
    if (rows.length === 0) {
      tbody.innerHTML = `
        <tr class="empty-row-placeholder">
          <td colspan="4">لا توجد بيانات موظفين مسجلة (<span onclick="addEmployeeSettingRow()">+ أضف سطر</span>)</td>
        </tr>
      `;
      return;
    }
    tbody.innerHTML = rows.map((emp, idx) => {
      const safeName = String(emp?.name || '').replace(/"/g, '&quot;');
      const safeId = String(emp?.employeeId || '').replace(/"/g, '&quot;');
      const safeSalary = String(emp?.basicSalary || '').replace(/"/g, '&quot;');
      return `
        <tr>
          <td>
            <input type="text" class="table-input" style="text-align: center; font-weight: 700;" value="${safeName}" placeholder="اسم الموظف"
                   oninput="updateEmployeeSettingRow(${idx}, 'name', this.value)"
                   onblur="onExpenseSettingInputBlur()">
          </td>
          <td style="width: 240px;">
            <input type="text" class="table-input" style="text-align: center; font-weight: 600;" value="${safeId}" placeholder="الرقم الوظيفي"
                   oninput="updateEmployeeSettingRow(${idx}, 'employeeId', this.value)"
                   onblur="onExpenseSettingInputBlur()">
          </td>
          <td style="width: 220px;">
            <input type="text" inputmode="decimal" class="table-input num" style="text-align: center; font-weight: 700;" value="${safeSalary}" placeholder="الراتب الأساسي"
                   oninput="updateEmployeeSettingRow(${idx}, 'basicSalary', this.value)"
                   onblur="onExpenseSettingInputBlur()">
          </td>
          <td style="width: 38px; text-align: center;">
            <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteEmployeeSettingRow(${idx})">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  };

  const renderSuppliersSettings = (tbodyId) => {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    const rows = expenseSettingsState.suppliers || [];
    if (rows.length === 0) {
      tbody.innerHTML = `
        <tr class="empty-row-placeholder">
          <td colspan="2">لا توجد بيانات موردين مسجلة (<span onclick="addExpenseSettingRow('suppliers')">+ أضف سطر</span>)</td>
        </tr>
      `;
      return;
    }
    tbody.innerHTML = rows.map((val, idx) => {
      const safeVal = String(val || '').replace(/"/g, '&quot;');
      return `
        <tr>
          <td>
            <input type="text" class="table-input" style="text-align: center; font-weight: 700;" value="${safeVal}" placeholder="اسم المورد"
                   oninput="updateExpenseSettingRow('suppliers', ${idx}, this.value)"
                   onblur="onExpenseSettingInputBlur()">
          </td>
          <td style="width: 38px; text-align: center;">
            <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteExpenseSettingRow('suppliers', ${idx})">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  };

  renderSection('operational', 'settingsOperationalExpensesBody');
  renderSection('fixed', 'settingsFixedExpensesBody');
  renderEmployeesSettings();
  renderSuppliersSettings('settingsSuppliersBody');
};

window.onExpenseSettingInputBlur = function() {
  setTimeout(() => {
    const active = document.activeElement;
    if (active && active.tagName === 'INPUT' && active.closest('#settingsOperationalExpensesBody, #settingsFixedExpensesBody, #settingsPaymentChannelsBody, #settingsGeneralPaymentChannelsBody, #settingsEmployeesBody, #settingsSuppliersBody')) {
      return;
    }
    expenseSettingsState.operational = sortExpenseRowsArabic(expenseSettingsState.operational);
    expenseSettingsState.fixed = sortExpenseRowsArabic(expenseSettingsState.fixed);
    expenseSettingsState.paymentChannels = sortPaymentChannelsArabic(expenseSettingsState.paymentChannels);
    expenseSettingsState.employees = sortEmployeesSettingsArabic(expenseSettingsState.employees);
    expenseSettingsState.suppliers = sortPaymentChannelsArabic(expenseSettingsState.suppliers);
    saveExpenseSettingsData(expenseSettingsState);
    window.renderExpenseSettingsTables();
  }, 120);
};

function getNextEmployeeNumberDetailsFromCache(includeExpenseSettings = false): { next_employee_id: string; last_employee_id: string } {
  const codes: Array<string | number | null | undefined> = [];
  if (Array.isArray(currentEmployeesList)) {
    currentEmployeesList.forEach((emp: any) => {
      if (emp && emp.employee_id) codes.push(emp.employee_id);
    });
  }
  if (includeExpenseSettings && Array.isArray(expenseSettingsState?.employees)) {
    expenseSettingsState.employees.forEach((row: any) => {
      if (row && row.employeeId) codes.push(row.employeeId);
    });
  }
  return computeNextEmployeeNumberDetails(codes);
}

function getNextEmployeeNumberFromCache(includeExpenseSettings = false): string {
  return getNextEmployeeNumberDetailsFromCache(includeExpenseSettings).next_employee_id;
}

let empFormIdMode: 'auto' | 'manual' = 'auto';
let empFormAutoNextId = 'EMP-001';
let empFormLastExistingId = '';
let empFormManualIdDraft = '';
let empNextNumberRequestSeq = 0;

function normalizeEmpCodeDigits(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toLowerCase();
}

function findDuplicateEmployeeByCode(codeStr: string) {
  const clean = normalizeEmpCodeDigits(codeStr);
  if (!clean || !Array.isArray(currentEmployeesList)) return null;
  return currentEmployeesList.find((emp: any) => normalizeEmpCodeDigits(emp?.employee_id || '') === clean) || null;
}

function updateEmpFormEmployeeIdHint() {
  const hintEl = document.getElementById('empFormEmployeeIdHint');
  const empIdInput = document.getElementById('empFormEmployeeId') as HTMLInputElement | null;
  if (!hintEl) return;

  if (empFormIdMode === 'auto') {
    hintEl.style.color = '#1d4ed8';
    hintEl.textContent = empFormLastExistingId
      ? `تلقائي تسلسلي حسب آخر رقم وظيفي (${empFormLastExistingId})`
      : 'أول رقم وظيفي تسلسلي تلقائي';
    if (empIdInput) {
      empIdInput.style.borderColor = '#93c5fd';
    }
    return;
  }

  const currentVal = String(empIdInput?.value || '').trim();
  const dup = currentVal ? findDuplicateEmployeeByCode(currentVal) : null;
  if (dup) {
    hintEl.style.color = '#dc2626';
    hintEl.textContent = `⚠️ هذا الرقم الوظيفي مستخدم مسبقاً للموظف: ${dup.name || ''}`;
    if (empIdInput) {
      empIdInput.style.borderColor = '#ef4444';
    }
  } else {
    hintEl.style.color = '#475569';
    hintEl.textContent = empFormLastExistingId
      ? `أدخل الرقم الوظيفي يدوياً (آخر رقم مسجل: ${empFormLastExistingId})`
      : 'أدخل الرقم الوظيفي يدوياً';
    if (empIdInput) {
      empIdInput.style.borderColor = '';
    }
  }
}

function setEmpFormIdMode(mode: 'auto' | 'manual', options?: { focusInput?: boolean }) {
  empFormIdMode = mode === 'manual' ? 'manual' : 'auto';
  const modeHidden = document.getElementById('empFormEmployeeIdMode') as HTMLInputElement | null;
  const btnAuto = document.getElementById('btnEmpIdModeAuto') as HTMLButtonElement | null;
  const btnManual = document.getElementById('btnEmpIdModeManual') as HTMLButtonElement | null;
  const empIdInput = document.getElementById('empFormEmployeeId') as HTMLInputElement | null;

  if (modeHidden) modeHidden.value = empFormIdMode;

  const applyBtnStyle = (btn: HTMLButtonElement | null, active: boolean) => {
    if (!btn) return;
    btn.style.background = active ? '#2563eb' : '#ffffff';
    btn.style.borderColor = active ? '#2563eb' : '#cbd5e1';
    btn.style.color = active ? '#ffffff' : '#475569';
  };
  applyBtnStyle(btnAuto, empFormIdMode === 'auto');
  applyBtnStyle(btnManual, empFormIdMode === 'manual');

  if (empIdInput) {
    if (empFormIdMode === 'auto') {
      empIdInput.readOnly = true;
      empIdInput.required = false;
      empIdInput.value = empFormAutoNextId;
      empIdInput.dataset.autoAssigned = empFormAutoNextId;
      empIdInput.placeholder = empFormAutoNextId || 'EMP-001';
      empIdInput.style.background = '#f0f7ff';
      empIdInput.style.borderColor = '#93c5fd';
      empIdInput.style.color = '#1e40af';
      empIdInput.style.fontWeight = '700';
      empIdInput.title = 'رقم وظيفي تسلسلي تلقائي حسب آخر رقم مسجل';
    } else {
      empIdInput.readOnly = false;
      empIdInput.required = true;
      empIdInput.value = empFormManualIdDraft;
      empIdInput.placeholder = 'أدخل الرقم الوظيفي يدوياً...';
      empIdInput.style.background = '#ffffff';
      empIdInput.style.borderColor = '';
      empIdInput.style.color = '';
      empIdInput.style.fontWeight = '700';
      empIdInput.title = 'إدخال الرقم الوظيفي يدوياً';
      if (options?.focusInput !== false) {
        setTimeout(() => {
          empIdInput.focus();
          empIdInput.select();
        }, 20);
      }
    }
  }

  updateEmpFormEmployeeIdHint();
}

function handleEmpFormEmployeeIdInput(val: string) {
  if (editingEmployeeId !== null) return;
  if (empFormIdMode === 'manual') {
    empFormManualIdDraft = String(val ?? '');
    updateEmpFormEmployeeIdHint();
  }
}

(window as any).setEmpFormIdMode = setEmpFormIdMode;
(window as any).handleEmpFormEmployeeIdInput = handleEmpFormEmployeeIdInput;

window.addEmployeeSettingRow = function() {
  if (!Array.isArray(expenseSettingsState.employees)) expenseSettingsState.employees = [];
  const nextEmployeeId = getNextEmployeeNumberFromCache(true);
  expenseSettingsState.employees.push({ name: '', employeeId: nextEmployeeId, basicSalary: '' });
  saveExpenseSettingsData(expenseSettingsState);
  window.renderExpenseSettingsTables();
};

window.updateEmployeeSettingRow = function(idx, field, val) {
  if (!Array.isArray(expenseSettingsState.employees) || !expenseSettingsState.employees[idx]) return;
  expenseSettingsState.employees[idx][field] = val;
  saveExpenseSettingsData(expenseSettingsState);
};

window.deleteEmployeeSettingRow = function(idx) {
  if (!Array.isArray(expenseSettingsState.employees)) return;
  expenseSettingsState.employees.splice(idx, 1);
  saveExpenseSettingsData(expenseSettingsState);
  window.renderExpenseSettingsTables();
};

window.addExpenseSettingRow = function(type) {
  if (!expenseSettingsState[type]) expenseSettingsState[type] = [];
  if (type === 'paymentChannels' || type === 'suppliers') {
    expenseSettingsState[type].push('');
  } else {
    expenseSettingsState[type].push({ mainCategory: '', descriptions: [''], description: '' });
  }
  saveExpenseSettingsData(expenseSettingsState);
  window.renderExpenseSettingsTables();
};

window.addExpenseStatementOnRow = function(type, idx) {
  if (!expenseSettingsState[type] || !expenseSettingsState[type][idx]) return;
  const current = expenseSettingsState[type][idx];
  const obj = typeof current === 'object' && current !== null
    ? current
    : { mainCategory: '', descriptions: [String(current || '')] };
  if (!Array.isArray(obj.descriptions) || obj.descriptions.length === 0) {
    obj.descriptions = [String(obj.description || '')];
  }
  obj.descriptions.push('');
  const newDescIdx = obj.descriptions.length - 1;
  expenseSettingsState[type][idx] = obj;
  saveExpenseSettingsData(expenseSettingsState);
  window.renderExpenseSettingsTables();
  setTimeout(() => {
    const input = document.getElementById(`expDescInput_${type}_${idx}_${newDescIdx}`) as HTMLInputElement;
    if (input) input.focus();
  }, 30);
};

window.updateExpenseStatementInRow = function(type, idx, descIdx, val) {
  if (!expenseSettingsState[type] || !expenseSettingsState[type][idx]) return;
  const current = expenseSettingsState[type][idx];
  const obj = typeof current === 'object' && current !== null
    ? current
    : { mainCategory: '', descriptions: [String(current || '')] };
  if (!Array.isArray(obj.descriptions)) {
    obj.descriptions = [String(obj.description || '')];
  }
  obj.descriptions[descIdx] = val;
  obj.description = obj.descriptions[0] || '';
  expenseSettingsState[type][idx] = obj;
  saveExpenseSettingsData(expenseSettingsState);
};

window.deleteExpenseStatementFromRow = function(type, idx, descIdx) {
  if (!expenseSettingsState[type] || !expenseSettingsState[type][idx]) return;
  const current = expenseSettingsState[type][idx];
  if (typeof current === 'object' && current !== null && Array.isArray(current.descriptions)) {
    current.descriptions.splice(descIdx, 1);
    if (current.descriptions.length === 0) {
      current.descriptions = [''];
    }
    current.description = current.descriptions[0] || '';
    saveExpenseSettingsData(expenseSettingsState);
    window.renderExpenseSettingsTables();
  }
};

window.updateExpenseSettingRow = function(type, idx, fieldOrVal, maybeVal) {
  if (!expenseSettingsState[type]) return;
  if (type === 'paymentChannels' || type === 'suppliers') {
    expenseSettingsState[type][idx] = String(fieldOrVal || '');
    saveExpenseSettingsData(expenseSettingsState);
    return;
  }
  const current = expenseSettingsState[type][idx];
  const obj = typeof current === 'object' && current !== null
    ? current
    : { mainCategory: '', descriptions: [String(current || '')], description: String(current || '') };
  if (!Array.isArray(obj.descriptions)) {
    obj.descriptions = [String(obj.description || '')];
  }
  if (maybeVal !== undefined) {
    obj[fieldOrVal] = maybeVal;
    if (fieldOrVal === 'description') {
      obj.descriptions[0] = maybeVal;
    }
  } else {
    obj.description = fieldOrVal;
    obj.descriptions[0] = fieldOrVal;
  }
  expenseSettingsState[type][idx] = obj;
  saveExpenseSettingsData(expenseSettingsState);
};

window.deleteExpenseSettingRow = function(type, idx) {
  if (!expenseSettingsState[type]) return;
  expenseSettingsState[type].splice(idx, 1);
  saveExpenseSettingsData(expenseSettingsState);
  window.renderExpenseSettingsTables();
};

setTimeout(() => {
  if (typeof window.renderExpenseSettingsTables === 'function') {
    window.renderExpenseSettingsTables();
  }
}, 50);

window.clearAllDailySheetsConfirm = function() {
  if (typeof window.clearCurrentSheetFields === 'function') {
    window.clearCurrentSheetFields();
  }
};

// Generic delete helper
window.deleteModuleItem = async function(url, reloadFn) {
  if (!confirm('هل أنت متأكد من رغبتك في حذف هذا السجل؟')) return;
  try {
    const res = await fetch(url, { method: 'DELETE' });
    if (res.ok) {
      notifyToastSafe('تم الحذف بنجاح');
      if (typeof reloadFn === 'function') reloadFn();
    } else {
      notifyToastSafe('تعذر الحذف');
    }
  } catch (err) {
    console.error(err);
  }
};

// Modal Open / Close
window.openModal = function(modalId) {
  if (modalId === 'modalAddEmployee') {
    editingEmployeeId = null;
    pendingEmployeeFormFiles = [];
    existingEmployeeFormFiles = [];
    const form = document.getElementById('formAddEmployee') as HTMLFormElement;
    if (form) form.reset();
    const filesInput = document.getElementById('empFormFilesInput') as HTMLInputElement | null;
    if (filesInput) filesInput.value = '';
    renderEmpFormFilesList();
    const modal = document.getElementById('modalAddEmployee');
    const qrOnlySection = document.getElementById('empEditQrOnlySection');
    if (qrOnlySection) qrOnlySection.style.display = 'none';
    empEditModalQrUrl = '';
    const titleEl = modal?.querySelector('.modal-header h3');
    if (titleEl) titleEl.textContent = '+ إضافة موظف جديد';
    const empIdModeWrap = document.getElementById('empFormIdModeWrap');
    const empIdHint = document.getElementById('empFormEmployeeIdHint');
    if (empIdModeWrap) empIdModeWrap.style.display = 'flex';
    if (empIdHint) empIdHint.style.display = 'block';
    const empIdInput = form?.querySelector('[name="employee_id"]') as HTMLInputElement | null;
    if (empIdInput) {
      const cachedDetails = getNextEmployeeNumberDetailsFromCache(false);
      empFormAutoNextId = cachedDetails.next_employee_id;
      empFormLastExistingId = cachedDetails.last_employee_id;
      empFormManualIdDraft = '';
      setEmpFormIdMode('auto', { focusInput: false });
      const reqSeq = ++empNextNumberRequestSeq;
      fetch('/api/modules/employees/next-number', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((resData) => {
          if (reqSeq !== empNextNumberRequestSeq) return;
          const serverNext = String(resData?.next_employee_id || '').trim();
          const serverLast = String(resData?.last_employee_id || '').trim();
          if (editingEmployeeId !== null) return;
          if (serverNext) empFormAutoNextId = serverNext;
          if (serverLast || resData?.last_employee_id === '') {
            empFormLastExistingId = serverLast;
          }
          if (empFormIdMode === 'auto' && serverNext) {
            empIdInput.value = serverNext;
            empIdInput.dataset.autoAssigned = serverNext;
          }
          updateEmpFormEmployeeIdHint();
        })
        .catch(() => {});
    }
    const dailyHoursInput = form?.querySelector('[name="daily_working_hours"]') as HTMLInputElement;
    if (dailyHoursInput) dailyHoursInput.value = '8';
    syncEmpFormMonthlyHours(8);
    const statusSelect = form?.querySelector('[name="employment_status"]') as HTMLSelectElement;
    if (statusSelect) statusSelect.value = 'على رأس عمله';
    toggleEmpFormTerminationDate('على رأس عمله');
    const nameInput = form?.querySelector('[name="name"]') as HTMLInputElement;
    setTimeout(() => {
      if (nameInput) nameInput.focus();
    }, 40);
  }
  const m = document.getElementById(modalId);
  if (m) m.classList.add('open');
};

window.closeModal = function(modalId) {
  if (modalId === 'modalAddEmployee') {
    editingEmployeeId = null;
    pendingEmployeeFormFiles = [];
    existingEmployeeFormFiles = [];
    const qrOnlySection = document.getElementById('empEditQrOnlySection');
    if (qrOnlySection) qrOnlySection.style.display = 'none';
    empEditModalQrUrl = '';
  }
  const m = document.getElementById(modalId);
  if (m) m.classList.remove('open');
};

// Form Handlers
async function submitForm(url, formId, modalId, reloadFn) {
  const form = document.getElementById(formId);
  if (!form) return;
  const formData = new FormData(form);
  const data = Object.fromEntries(formData.entries());

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (res.ok) {
      form.reset();
      closeModalSafe(modalId);
      notifyToastSafe('تمت الإضافة بنجاح!');
      if (typeof reloadFn === 'function') reloadFn();
    } else {
      const err = await res.json();
      alert('خطأ: ' + (err.error || 'تعذر الحفظ'));
    }
  } catch (e) {
    console.error(e);
    alert('حدث خطأ أثناء الحفظ');
  }
}

window.submitAddSupplier = function(e) {
  e.preventDefault();
  submitForm('/api/modules/suppliers', 'formAddSupplier', 'modalAddSupplier', loadSuppliersTab);
};

window.submitAddEmployee = async function(e) {
  e.preventDefault();
  const form = document.getElementById('formAddEmployee') as HTMLFormElement;
  if (!form) return;
  const formData = new FormData(form);
  const data: Record<string, any> = Object.fromEntries(formData.entries());

  const qrOnlySection = document.getElementById('empEditQrOnlySection');
  const isQrSectionVisible = Boolean(qrOnlySection && qrOnlySection.style.display !== 'none');
  if (!isQrSectionVisible) {
    delete data.scheduled_arrival_time;
    delete data.lunch_free_minutes;
    delete data.lunch_break_allowed;
  } else if (data.lunch_break_allowed !== undefined) {
    data.lunch_break_allowed = data.lunch_break_allowed === 'false' ? false : true;
  }

  if (data.current_year_start_date && !data.hire_date) {
    data.hire_date = data.current_year_start_date;
  }

  if (editingEmployeeId !== null) {
    const oldEmp = currentEmployeesList.find(item => Number(item.id) === Number(editingEmployeeId));
    const updatedId = editingEmployeeId;
    try {
      const res = await fetch('/api/modules/employees/' + editingEmployeeId, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (res.ok) {
        if (pendingEmployeeFormFiles.length > 0) {
          try {
            await fetch('/api/modules/employees/' + updatedId + '/files', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ files: pendingEmployeeFormFiles })
            });
          } catch (uploadErr) {
            console.error('Error uploading employee files:', uploadErr);
          }
        }
        if (oldEmp && Array.isArray(expenseSettingsState.employees)) {
          expenseSettingsState.employees.forEach(row => {
            if (String(row.name || '').trim() === String(oldEmp.name || '').trim()) {
              row.name = String(data.name || row.name);
              if (data.employee_id) row.employeeId = String(data.employee_id);
              if (data.salary !== undefined && data.salary !== '') row.basicSalary = String(data.salary);
            }
          });
          saveExpenseSettingsData(expenseSettingsState);
          if (typeof window.renderExpenseSettingsTables === 'function') window.renderExpenseSettingsTables();
        }
        editingEmployeeId = null;
        pendingEmployeeFormFiles = [];
        existingEmployeeFormFiles = [];
        form.reset();
        closeModal('modalAddEmployee');
        showToast('تم تعديل بيانات الموظف بنجاح!');
        await loadEmployeesTab(true);
        if (activeEmployeeDetailId && Number(activeEmployeeDetailId) === Number(updatedId)) {
          openEmployeeDetailPage(updatedId, true);
        }
      } else {
        const err = await res.json();
        alert('خطأ: ' + (err.error || 'تعذر حفظ التعديلات'));
      }
    } catch (err) {
      console.error(err);
      alert('حدث خطأ أثناء حفظ التعديلات');
    }
    return;
  }

  if (editingEmployeeId === null) {
    const idMode = empFormIdMode === 'manual' ? 'manual' : 'auto';
    data.employee_id_mode = idMode;
    if (idMode === 'manual') {
      const manualCode = String(data.employee_id || '').trim();
      if (!manualCode) {
        alert('يرجى إدخال الرقم الوظيفي يدوياً أو اختيار الترقيم التسلسلي');
        const empIdInput = document.getElementById('empFormEmployeeId') as HTMLInputElement | null;
        if (empIdInput) empIdInput.focus();
        return;
      }
      const dupEmp = findDuplicateEmployeeByCode(manualCode);
      if (dupEmp) {
        alert(`⚠️ الرقم الوظيفي "${manualCode}" مستخدم مسبقاً للموظف (${dupEmp.name || ''})، يرجى إدخال رقم آخر`);
        const empIdInput = document.getElementById('empFormEmployeeId') as HTMLInputElement | null;
        if (empIdInput) {
          empIdInput.focus();
          empIdInput.select();
        }
        return;
      }
      data.employee_id = manualCode;
    } else {
      data.employee_id = empFormAutoNextId;
    }
  }

  try {
    const res = await fetch('/api/modules/employees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (res.ok) {
      const newEmp = await res.json();
      if (newEmp && newEmp.id && pendingEmployeeFormFiles.length > 0) {
        try {
          await fetch('/api/modules/employees/' + newEmp.id + '/files', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ files: pendingEmployeeFormFiles })
          });
        } catch (uploadErr) {
          console.error('Error uploading employee files:', uploadErr);
        }
      }
      pendingEmployeeFormFiles = [];
      existingEmployeeFormFiles = [];
      form.reset();
      closeModal('modalAddEmployee');
      showToast('تمت إضافة الموظف بنجاح!');
      await loadEmployeesTab(true);
      if (newEmp && newEmp.id) {
        openEmployeeDetailPage(newEmp.id, false);
      }
    } else {
      const err = await res.json();
      alert('خطأ: ' + (err.error || 'تعذر الحفظ'));
    }
  } catch (e) {
    console.error(e);
    alert('حدث خطأ أثناء الحفظ');
  }
};

window.submitAddPartner = function(e) {
  e.preventDefault();
  submitForm('/api/modules/partners', 'formAddPartner', 'modalAddPartner', loadPartnersTab);
};

window.submitAddInvestment = function(e) {
  e.preventDefault();
  submitForm('/api/modules/investments', 'formAddInvestment', 'modalAddInvestment', loadInvestmentsTab);
};

window.submitAddImport = function(e) {
  e.preventDefault();
  submitForm('/api/modules/imports', 'formAddImport', 'modalAddImport', loadImportsTab);
};

// Initial startup: apply custom field names if set
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    if (typeof window.applyCustomFieldNames === 'function') window.applyCustomFieldNames();
  });
} else {
  if (typeof window.applyCustomFieldNames === 'function') window.applyCustomFieldNames();
}



// ====================================================
// Cash Opening Balance & Movements Management (إدارة رصيد وحركات الصندوق الافتتاحي)
// ====================================================
let cashMovementsCache = [];

async function loadCashMovements() {
  const tbody = document.getElementById('cashMovementsTableBody');
  const tfoot = document.getElementById('cashMovementsTableFoot');
  const dateInput = document.getElementById('inputCashOpeningDate') as HTMLInputElement | null;
  if (dateInput && !dateInput.value) {
    dateInput.value = new Date().toISOString().split('T')[0];
  }

  try {
    const res = await fetch('/api/settings/cash-movements');
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'فشل جلب الحركات');

    cashMovementsCache = Array.isArray(data.movements) ? data.movements : [];
    const summary = data.summary || { total_credit: 0, total_debit: 0, net_balance: 0, count: 0 };
    const cashCustodyOpening = Math.max(0, Number(data.cash_custody_opening || 0));

    // Update KPI Cards
    const curSym = getCompanyCurrencySymbol();
    const custodyKpiEl = document.getElementById('kpiCashCustodyOpening');
    if (custodyKpiEl) custodyKpiEl.textContent = formatCurrency(cashCustodyOpening) + ' ' + curSym;

    const custodyInput = document.getElementById('inputCashCustodyOpening') as HTMLInputElement | null;
    if (custodyInput) {
      custodyInput.value = cashCustodyOpening > 0 ? String(cashCustodyOpening) : '0';
    }

    const netEl = document.getElementById('kpiCashOpeningNet');
    if (netEl) netEl.textContent = formatCurrency(summary.net_balance) + ' ' + curSym;

    const creditEl = document.getElementById('kpiCashOpeningTotalCredit');
    if (creditEl) creditEl.textContent = '+' + formatCurrency(summary.total_credit) + ' ' + curSym;

    const debitEl = document.getElementById('kpiCashOpeningTotalDebit');
    if (debitEl) debitEl.textContent = '-' + formatCurrency(summary.total_debit) + ' ' + curSym;

    const countEl = document.getElementById('kpiCashOpeningCount');
    if (countEl) countEl.textContent = String(summary.count);

    // Sync with Daily Journal if loaded
    if (typeof (window as any).updateCashOpeningBalanceInDaily === 'function') {
      (window as any).updateCashOpeningBalanceInDaily(summary.net_balance);
    }
    if (typeof (window as any).updateCashCustodyOpeningInDaily === 'function') {
      (window as any).updateCashCustodyOpeningInDaily(cashCustodyOpening);
    }

    // Render Table
    if (tbody) {
      if (cashMovementsCache.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding: 2rem; color: #64748b;">لا توجد حركات مسجلة حتى الآن. استخدم النموذج أعلاه لتسجيل رصيد أو حركة.</td></tr>';
      } else {
        tbody.innerHTML = cashMovementsCache.map((m, idx) => {
          const c = Number(m.credit || 0);
          const d = Number(m.debit || 0);
          const bal = Number(m.balance_after || 0);
          return `
            <tr>
              <td style="text-align: center; font-weight: 700; color: #64748b;">${idx + 1}</td>
              <td style="text-align: center; font-size: 0.82rem; font-weight: 600;">${m.movement_date || ''}</td>
              <td style="font-weight: 700; color: #1e293b;">${(window as any).escapeHtml ? (window as any).escapeHtml(m.description) : m.description}</td>
              <td style="text-align: center; font-weight: 800; color: #059669; background: #f0fdf4;">
                ${c > 0 ? '+' + formatCurrency(c) : '-'}
              </td>
              <td style="text-align: center; font-weight: 800; color: #dc2626; background: #fef2f2;">
                ${d > 0 ? '-' + formatCurrency(d) : '-'}
              </td>
              <td style="text-align: center; font-weight: 800; color: #0284c7; background: #f0f9ff; direction: ltr;">
                ${formatCurrency(bal)} ${curSym}
              </td>
              <td style="text-align: center;">
                <button type="button" class="btn btn-danger btn-sm" onclick="deleteCashMovement(${m.id})" title="حذف هذه الحركة" style="padding: 2px 7px; font-size: 0.75rem;">
                  🗑️
                </button>
              </td>
            </tr>
          `;
        }).join('');
      }
    }

    if (tfoot) {
      tfoot.innerHTML = `
        <tr>
          <td colspan="3" style="text-align: right; padding: 0.75rem 1rem;">المجموع الكلي:</td>
          <td style="text-align: center; color: #059669; font-weight: 800; background: #ecfdf5;">+${formatCurrency(summary.total_credit)}</td>
          <td style="text-align: center; color: #dc2626; font-weight: 800; background: #fef2f2;">-${formatCurrency(summary.total_debit)}</td>
          <td style="text-align: center; color: #0284c7; font-weight: 900; background: #e0f2fe; direction: ltr;">${formatCurrency(summary.net_balance)} ${curSym}</td>
          <td></td>
        </tr>
      `;
    }
  } catch (err) {
    console.error('Error loading cash movements:', err);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding: 1.5rem; color:#dc2626;">تعذر تحميل حركات الصندوق: ${err.message}</td></tr>`;
    }
  }
}

async function handleCashMovementSubmit(e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();

  const initInput = document.getElementById('inputCashOpeningInitial') as HTMLInputElement | null;
  const creditInput = document.getElementById('inputCashOpeningCredit') as HTMLInputElement | null;
  const debitInput = document.getElementById('inputCashOpeningDebit') as HTMLInputElement | null;
  const descInput = document.getElementById('inputCashOpeningDesc') as HTMLInputElement | null;
  const dateInput = document.getElementById('inputCashOpeningDate') as HTMLInputElement | null;

  const initial_balance = parseFloat(initInput?.value || '0') || 0;
  const credit = parseFloat(creditInput?.value || '0') || 0;
  const debit = parseFloat(debitInput?.value || '0') || 0;
  let description = (descInput?.value || '').trim();
  const date = dateInput?.value || new Date().toISOString().split('T')[0];

  if (initial_balance <= 0 && credit <= 0 && debit <= 0) {
    alert('يرجى إدخال مبلغ في خانة رصيد الصندوق الافتتاحي أو الدائن أو المدين أولاً');
    return;
  }

  if (!description) {
    if (initial_balance > 0) description = 'رصيد الصندوق الافتتاحي';
    else if (credit > 0) description = 'إضافة رصيد إلى الصندوق (دائن)';
    else description = 'صرف من الصندوق (مدين)';
  }

  try {
    const res = await fetch('/api/settings/cash-movements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initial_balance,
        credit,
        debit,
        description,
        date
      })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || 'فشل حفظ الحركة');

    if (initInput) initInput.value = '';
    if (creditInput) creditInput.value = '';
    if (debitInput) debitInput.value = '';
    if (descInput) descInput.value = '';

    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast('تم تسجيل حركة الصندوق بنجاح');
    } else {
      alert('تم تسجيل حركة الصندوق بنجاح');
    }

    await loadCashMovements();
  } catch (err) {
    console.error('Error submitting cash movement:', err);
    alert('خطأ أثناء حفظ الحركة: ' + err.message);
  }
}

async function deleteCashMovement(id) {
  if (!confirm('هل أنت متأكد من رغبتك في حذف حركة الصندوق هذه؟')) return;
  try {
    const res = await fetch(`/api/settings/cash-movements/${id}`, { method: 'DELETE' });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || 'فشل الحذف');

    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast('تم حذف الحركة بنجاح');
    }
    await loadCashMovements();
  } catch (err) {
    console.error('Error deleting cash movement:', err);
    alert('خطأ أثناء الحذف: ' + err.message);
  }
}

async function handleCashCustodySubmit(e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();

  const custodyInput = document.getElementById('inputCashCustodyOpening') as HTMLInputElement | null;
  const saveBtn = document.getElementById('btnSaveCashCustodyOpening') as HTMLButtonElement | null;
  const rawVal = custodyInput ? custodyInput.value.trim() : '0';
  const amount = rawVal === '' ? 0 : parseFloat(rawVal);

  if (isNaN(amount) || amount < 0) {
    alert('يرجى إدخال قيمة صحيحة (0 أو أكبر) لرصيد افتتاحي عهدة الكاش');
    return;
  }

  try {
    if (saveBtn) saveBtn.disabled = true;
    const res = await fetch('/api/settings/cash-custody', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || 'فشل حفظ رصيد افتتاحي عهدة الكاش');

    const savedAmt = Math.max(0, Number(result.amount || 0));
    const curSym = getCompanyCurrencySymbol();
    const custodyKpiEl = document.getElementById('kpiCashCustodyOpening');
    if (custodyKpiEl) custodyKpiEl.textContent = formatCurrency(savedAmt) + ' ' + curSym;
    if (custodyInput) custodyInput.value = String(savedAmt);

    if (typeof (window as any).updateCashCustodyOpeningInDaily === 'function') {
      (window as any).updateCashCustodyOpeningInDaily(savedAmt);
    }

    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast('تم حفظ رصيد افتتاحي عهدة الكاش بنجاح');
    } else {
      alert('تم حفظ رصيد افتتاحي عهدة الكاش بنجاح');
    }
  } catch (err: any) {
    console.error('Error saving cash custody opening balance:', err);
    alert('خطأ أثناء حفظ رصيد عهدة الكاش: ' + (err?.message || err));
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

(window as any).loadCashMovements = loadCashMovements;
(window as any).handleCashMovementSubmit = handleCashMovementSubmit;
(window as any).handleCashCustodySubmit = handleCashCustodySubmit;
(window as any).deleteCashMovement = deleteCashMovement;

  (window as any).formatCurrency = formatCurrency;
  (window as any).loadSalesTab = loadSalesTab;
  (window as any).loadExpensesTab = loadExpensesTab;
  (window as any).loadSuppliersTab = loadSuppliersTab;
  (window as any).loadEmployeesTab = loadEmployeesTab;
  (window as any).loadReceivablesTab = loadReceivablesTab;
  (window as any).loadPartnersTab = loadPartnersTab;
  (window as any).loadInvestmentsTab = loadInvestmentsTab;
  (window as any).loadImportsTab = loadImportsTab;
  (window as any).applyImportsFilters = applyImportsFilters;
  (window as any).loadProfitLossTab = loadProfitLossTab;

// ====================================================
// Extra Revenues Opening Movements Management (إدارة رصيد وحركات إيرادات أخرى)
// ====================================================
let extraRevMovementsCache: any[] = [];

async function loadExtraRevMovements() {
  const tbody = document.getElementById('extraRevMovementsTableBody');
  const tfoot = document.getElementById('extraRevMovementsTableFoot');
  const dateInput = document.getElementById('inputExtraRevOpeningDate') as HTMLInputElement | null;
  if (dateInput && !dateInput.value) {
    dateInput.value = new Date().toISOString().split('T')[0];
  }

  try {
    const res = await fetch('/api/settings/extra-revenue-movements');
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'فشل جلب حركات إيرادات أخرى');

    extraRevMovementsCache = Array.isArray(data.movements) ? data.movements : [];
    const summary = data.summary || { total_credit: 0, total_debit: 0, net_balance: 0, count: 0 };

    const curSym = getCompanyCurrencySymbol();
    const allCreditSum = extraRevMovementsCache.reduce((acc, m) => acc + Number(m.credit || 0), 0);
    const allDebitSum = extraRevMovementsCache.reduce((acc, m) => acc + Number(m.debit || 0), 0);
    const currentAvailableBalance = Math.round((allCreditSum - allDebitSum) * 100) / 100;

    const netEl = document.getElementById('kpiExtraRevOpeningNet');
    if (netEl) {
      netEl.textContent = formatCurrency(currentAvailableBalance) + ' ' + curSym;
      netEl.style.color = currentAvailableBalance < 0 ? '#dc2626' : '#1e3a5f';
    }

    const creditEl = document.getElementById('kpiExtraRevOpeningTotalCredit');
    if (creditEl) creditEl.textContent = '+' + formatCurrency(allCreditSum) + ' ' + curSym;

    const debitEl = document.getElementById('kpiExtraRevOpeningTotalDebit');
    if (debitEl) debitEl.textContent = '-' + formatCurrency(allDebitSum) + ' ' + curSym;

    const countEl = document.getElementById('kpiExtraRevOpeningCount');
    if (countEl) countEl.textContent = String(extraRevMovementsCache.length);

    if (typeof (window as any).updateExtraRevOpeningBalanceInDaily === 'function') {
      (window as any).updateExtraRevOpeningBalanceInDaily(summary.net_balance);
    }

    if (tbody) {
      if (extraRevMovementsCache.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: 2rem; color: #64748b;">لا توجد حركات مسجلة لإيرادات أخرى حتى الآن. استخدم النموذج أعلاه لتسجيل رصيد افتتاحي أو حركة، وستظهر حركات دفتر اليومية هنا تلقائياً.</td></tr>';
      } else {
        let totalTableCredit = 0;
        let totalTableDebit = 0;

        tbody.innerHTML = extraRevMovementsCache.map((m, idx) => {
          const c = Number(m.credit || 0);
          const d = Number(m.debit || 0);
          const bal = Number(m.balance_after || 0);
          totalTableCredit += c;
          totalTableDebit += d;

          const isDaily = m.source === 'daily_sheet';
          const sourceBadge = isDaily
            ? `<span style="display: inline-flex; align-items: center; gap: 3px; background: #e0e7ff; color: #3730a3; padding: 3px 8px; border-radius: 4px; font-size: 0.75rem; font-weight: 700;">📑 دفتر اليومية</span>`
            : `<span style="display: inline-flex; align-items: center; gap: 3px; background: #ccfbf1; color: #0f766e; padding: 3px 8px; border-radius: 4px; font-size: 0.75rem; font-weight: 700;">✨ إعدادات الإيرادات</span>`;

          const actionBtn = isDaily
            ? `<button type="button" class="btn btn-secondary btn-sm" onclick="selectHistoryDay('${m.movement_date}'); switchTab('daily');" title="فتح دفتر اليومية" style="padding: 2px 7px; font-size: 0.73rem;">اليومية</button>`
            : `<button type="button" class="btn btn-danger btn-sm" onclick="deleteExtraRevMovement(${m.id})" title="حذف هذه الحركة" style="padding: 2px 7px; font-size: 0.75rem;">🗑️</button>`;

          return `
            <tr style="${isDaily ? 'background: #fafafa;' : ''}">
              <td style="text-align: center; font-weight: 700; color: #64748b;">${idx + 1}</td>
              <td style="text-align: center;">${sourceBadge}</td>
              <td style="text-align: center; font-size: 0.82rem; font-weight: 600; white-space: nowrap;">${m.movement_date || ''}</td>
              <td style="font-weight: 700; color: #1e293b;">${(window as any).escapeHtml ? (window as any).escapeHtml(m.description) : m.description}</td>
              <td style="text-align: center; font-weight: 800; color: #059669; background: #f0fdf4;">
                ${c > 0 ? '+' + formatCurrency(c) : '-'}
              </td>
              <td style="text-align: center; font-weight: 800; color: #dc2626; background: #fef2f2;">
                ${d > 0 ? '-' + formatCurrency(d) : '-'}
              </td>
              <td style="text-align: center; font-weight: 900; color: #0f766e; background: #f0fdfa; direction: ltr;">
                ${formatCurrency(bal)} ${curSym}
              </td>
              <td style="text-align: center;">
                ${actionBtn}
              </td>
            </tr>
          `;
        }).join('');

        if (tfoot) {
          const finalBal = extraRevMovementsCache.length > 0 ? Number(extraRevMovementsCache[extraRevMovementsCache.length - 1].balance_after || 0) : 0;
          tfoot.innerHTML = `
            <tr>
              <td colspan="4" style="text-align: right; padding: 0.75rem 1rem;">إجمالي كافة الحركات المثبتة:</td>
              <td style="text-align: center; color: #059669; font-weight: 800; background: #ecfdf5;">+${formatCurrency(totalTableCredit)}</td>
              <td style="text-align: center; color: #dc2626; font-weight: 800; background: #fef2f2;">-${formatCurrency(totalTableDebit)}</td>
              <td style="text-align: center; color: #0f766e; font-weight: 900; background: #ccfbf1; direction: ltr;">${formatCurrency(finalBal)} ${curSym}</td>
              <td></td>
            </tr>
          `;
        }
      }
    }
  } catch (err: any) {
    console.error('Error loading extra revenue movements:', err);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding: 1.5rem; color:#dc2626;">تعذر تحميل حركات إيرادات أخرى: ${err.message}</td></tr>`;
    }
  }
}

async function handleExtraRevMovementSubmit(e: any) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();

  const initInput = document.getElementById('inputExtraRevOpeningInitial') as HTMLInputElement | null;
  const creditInput = document.getElementById('inputExtraRevOpeningCredit') as HTMLInputElement | null;
  const debitInput = document.getElementById('inputExtraRevOpeningDebit') as HTMLInputElement | null;
  const descInput = document.getElementById('inputExtraRevOpeningDesc') as HTMLInputElement | null;
  const dateInput = document.getElementById('inputExtraRevOpeningDate') as HTMLInputElement | null;

  const initial_balance = parseFloat(initInput?.value || '0') || 0;
  const credit = parseFloat(creditInput?.value || '0') || 0;
  const debit = parseFloat(debitInput?.value || '0') || 0;
  let description = (descInput?.value || '').trim();
  const date = dateInput?.value || new Date().toISOString().split('T')[0];

  if (initial_balance <= 0 && credit <= 0 && debit <= 0) {
    alert('يرجى إدخال مبلغ في خانة الرصيد الافتتاحي أو الدائن أو المدين أولاً');
    return;
  }

  if (!description) {
    if (initial_balance > 0) description = 'رصيد إيرادات أخرى الافتتاحي';
    else if (credit > 0) description = 'إضافة رصيد إيرادات أخرى (دائن)';
    else description = 'خصم من رصيد إيرادات أخرى (مدين)';
  }

  try {
    const res = await fetch('/api/settings/extra-revenue-movements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initial_balance,
        credit,
        debit,
        description,
        date
      })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || 'فشل حفظ الحركة');

    if (initInput) initInput.value = '';
    if (creditInput) creditInput.value = '';
    if (debitInput) debitInput.value = '';
    if (descInput) descInput.value = '';

    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast('تم تسجيل حركة إيرادات أخرى بنجاح');
    } else {
      alert('تم تسجيل حركة إيرادات أخرى بنجاح');
    }

    await loadExtraRevMovements();
  } catch (err: any) {
    console.error('Error submitting extra revenue movement:', err);
    alert('خطأ أثناء حفظ الحركة: ' + err.message);
  }
}

async function deleteExtraRevMovement(id: number) {
  if (!confirm('هل أنت متأكد من رغبتك في حذف حركة إيرادات أخرى هذه؟')) return;
  try {
    const res = await fetch(`/api/settings/extra-revenue-movements/${id}`, { method: 'DELETE' });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || 'فشل الحذف');

    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast('تم حذف حركة إيرادات أخرى بنجاح');
    }
    await loadExtraRevMovements();
  } catch (err: any) {
    console.error('Error deleting extra revenue movement:', err);
    alert('خطأ أثناء الحذف: ' + err.message);
  }
}

(window as any).loadExtraRevMovements = loadExtraRevMovements;
(window as any).handleExtraRevMovementSubmit = handleExtraRevMovementSubmit;
(window as any).deleteExtraRevMovement = deleteExtraRevMovement;

  (window as any).submitForm = submitForm;
}


