// @ts-nocheck
import { branchStorageKey } from '@/lib/branchClient';

export function mountDailyController() {
  if (typeof window === 'undefined') return;
  if ((window as any).__mountDailyController_loaded) return;
  (window as any).__mountDailyController_loaded = true;

// Daily Journal (دفتر اليومية المطور) - Logic & Calculations

// Day Names in Arabic
const DAY_NAMES = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function formatLocalDate(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDayNameFromDateStr(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) {
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);
    // Use noon 12:00:00 to avoid any timezone/DST shift issues
    const dt = new Date(y, m, d, 12, 0, 0);
    return DAY_NAMES[dt.getDay()];
  }
  const dt = new Date(dateStr);
  return !isNaN(dt) ? DAY_NAMES[dt.getDay()] : '';
}

function formatDisplayDateTime(dtStr) {
  if (!dtStr) return '';
  try {
    const d = new Date(dtStr);
    if (isNaN(d.getTime())) return dtStr;
    return d.toLocaleString('ar-JO', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  } catch (e) {
    return dtStr;
  }
}

let state = {
  date: formatLocalDate(new Date()),
  dayName: '',
  isLocked: false,
  hasSavedData: false,
  updatedAt: null,
  kpiMode: 'daily', // 'daily' or 'cumulative'
  cum_stats: {
    cum_sales: 0,
    cum_items: 0,
    year_sales: 0,
    year_items: 0
  },
  sales: {
    cash: 0,
    delivery: 0,
    visa: 0,
    ittihad: 0,
    ittihad_qr: 0,
    cliq: 0,
    other: 0,
    items_count: ''
  },
  deposits: {
    personal: 0,
    business: 0,
    owner_hand: 0,
    personal_date: '',
    business_date: '',
    owner_hand_date: ''
  },
  notes: '',
  priorUndepositedCash: 0,
  cashOpeningBalance: 0,
  cashCustodyOpening: 0,
  extraRevOpeningBalance: 0,
  priorExtraRevenues: 0,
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

let dailyBankAccountsCache: Array<{ id: number; name: string; bank_name?: string; linked_deposit_field?: string }> = [];

async function loadDailyBankAccounts(shouldRerender = true) {
  try {
    const res = await fetch('/api/modules/banks');
    if (!res.ok) return dailyBankAccountsCache;
    const list = await res.json();
    dailyBankAccountsCache = Array.isArray(list) ? list : [];
    if (shouldRerender) {
      renderBankDepositsTable();
      if (state.isLocked) setSheetLockedState(true);
    }
    return dailyBankAccountsCache;
  } catch (err) {
    console.error('Error loading bank accounts for daily journal:', err);
    return dailyBankAccountsCache;
  }
}
(window as any).refreshDailyBankAccounts = loadDailyBankAccounts;

let autoSaveTimer = null;

// Initialize on Load (supports both React useEffect mount and standard DOMContentLoaded)
function initDailyJournal() {
  if (!document.getElementById('sheetDateInput')) return;
  if (typeof (window as any).__erpCanAccessPage === 'function' && !(window as any).__erpCanAccessPage('daily')) {
    return;
  }
  if (window.__dailyJournalMounted) return;
  window.__dailyJournalMounted = true;
  setupEventListeners();
  loadDailyBankAccounts(false).finally(() => {
    loadSheet(state.date);
  });
}
window.initDailyJournal = initDailyJournal;

// Reset cached daily-journal branch state immediately on branch switch
(window as any).resetDailyBranchState = function() {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  dailyBankAccountsCache = [];
  (window as any).erpSuppliersPageNames = null;
  (window as any).erpEmployeesPageNames = null;
  (window as any).erpEmployeesPageRecords = null;
  (window as any).erpActiveEmployeeRecords = null;
  (window as any).__fetchingSuppliers = false;
  (window as any).__fetchingEmployees = false;
};

(window as any).reloadDailyJournalForBranch = async function() {
  if (!document.getElementById('sheetDateInput')) return;
  await loadDailyBankAccounts(false);
  await loadSheet(state.date);
};

// Defer initialization to ErpWorkspaceShell (after loadBranchesFromServer resolves active branch)
// to prevent firing requests with a stale branch ID on first login.

function setupEventListeners() {
  const dateInput = document.getElementById('sheetDateInput');
  if (dateInput) {
    dateInput.value = state.date;
    dateInput.addEventListener('change', (e) => {
      state.date = e.target.value;
      loadSheet(state.date);
    });
  }

  // Prev / Next day buttons
  document.getElementById('btnPrevDay')?.addEventListener('click', () => changeDay(-1));
  document.getElementById('btnNextDay')?.addEventListener('click', () => changeDay(1));
  document.getElementById('btnToday')?.addEventListener('click', () => {
    state.date = formatLocalDate(new Date());
    if (dateInput) dateInput.value = state.date;
    loadSheet(state.date);
  });

  // Action Buttons
  document.getElementById('btnEditSheet')?.addEventListener('click', requestEditSheet);
  document.getElementById('btnSaveManual')?.addEventListener('click', () => saveSheet(true));
  document.getElementById('btnPrint')?.addEventListener('click', () => window.print());
  document.getElementById('btnHistory')?.addEventListener('click', openHistoryModal);
  document.getElementById('btnCloseHistory')?.addEventListener('click', closeHistoryModal);
  document.getElementById('btnClearSheetFields')?.addEventListener('click', clearCurrentSheetFields);

  // Bind Sales and Deposits Inputs
  const salesInputs = document.querySelectorAll('.sales-binding');
  salesInputs.forEach(input => {
    input.addEventListener('input', (e) => {
      const field = e.target.dataset.field;
      if (field === 'sales_items_count') {
        const valStr = e.target.value.trim();
        if (valStr === '') {
          state.sales.items_count = '';
        } else {
          state.sales.items_count = parseInt(valStr, 10);
        }
        if (valStr !== '' && !isNaN(parseInt(valStr, 10)) && parseInt(valStr, 10) >= 0) {
          e.target.style.borderColor = '';
          e.target.style.boxShadow = '';
          e.target.classList.remove('input-error');
        }
      } else {
        const numVal = parseMoney(e.target.value);
        if (field.startsWith('deposit_')) {
          const sub = field.replace('deposit_', '');
          state.deposits[sub] = numVal;
        } else {
          state.sales[field] = numVal;
        }
      }
      recalculateAll();
      markUnsaved();
    });

    input.addEventListener('blur', (e) => {
      const field = e.target.dataset.field;
      if (field !== 'sales_items_count') {
        const n = parseMoney(e.target.value);
        e.target.value = n > 0 ? formatMoney(n) : '';
      }
    });
  });

  // Bind Deposit Date Inputs
  document.querySelectorAll('.deposit-date-binding').forEach(input => {
    input.addEventListener('change', (e) => {
      const field = e.target.dataset.field;
      if (field === 'deposit_personal_date') {
        state.deposits.personal_date = e.target.value;
      } else if (field === 'deposit_business_date') {
        state.deposits.business_date = e.target.value;
      } else if (field === 'deposit_owner_hand_date') {
        state.deposits.owner_hand_date = e.target.value;
      }
      markUnsaved();
    });
  });

  // Click on locked input field to prompt for edit (once per click)
  document.addEventListener('click', (e) => {
    if (!state.isLocked) return;
    const target = e.target as HTMLElement;
    if (!target) return;
    if (
      target.classList.contains('sales-binding') ||
      target.classList.contains('table-input') ||
      target.classList.contains('deposit-date-binding')
    ) {
      e.stopImmediatePropagation();
      requestEditSheet(target);
    }
  });

  // Notes
  const notesEl = document.getElementById('notesTextarea');
  if (notesEl) {
    notesEl.addEventListener('input', (e) => {
      state.notes = e.target.value;
      markUnsaved();
    });
  }
}

function changeDay(delta) {
  const parts = state.date.split('-');
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2], 10);
  const dt = new Date(y, m, d + delta, 12, 0, 0);
  state.date = formatLocalDate(dt);
  const dateInput = document.getElementById('sheetDateInput');
  if (dateInput) dateInput.value = state.date;
  loadSheet(state.date);
}

function getDailyEditRestrictionReason(): string | null {
  const canPerform = (window as any).__erpCanPerformAction;
  if (typeof canPerform !== 'function') return null;
  if (!canPerform('can_create_edit')) {
    return '👁️ حسابك في وضع العرض فقط — لا يمكنك تعديل أو حفظ بيانات دفتر اليومية.';
  }
  const todayStr = formatLocalDate(new Date());
  if (state.date && /^\d{4}-\d{2}-\d{2}$/.test(state.date) && state.date < todayStr && !canPerform('can_edit_past_days')) {
    return '📅 صلاحيتك مقتصرة على اليوم الحالي فقط — هذا الدفتر ليوم سابق ومقفل للعرض فقط.';
  }
  return null;
}

// قفل / فتح حقول الدفتر والتأكيد على التعديل
function setSheetLockedState(locked) {
  const restrictionReason = getDailyEditRestrictionReason();
  const effectiveLocked = restrictionReason ? true : Boolean(locked);
  state.isLocked = effectiveLocked;
  locked = effectiveLocked;

  // الحقول التي يتم تفعيلها أو إيقافها
  const inputsToToggle = document.querySelectorAll(
    '.sales-binding, .table-input, #notesTextarea, .deposit-date-binding'
  );
  inputsToToggle.forEach(input => {
    if (input.classList.contains('erp-locked-field')) return;
    const isSelect = input.tagName === 'SELECT';
    if (locked) {
      if (isSelect) {
        input.setAttribute('disabled', 'disabled');
      } else {
        input.setAttribute('readonly', 'readonly');
        input.removeAttribute('disabled');
      }
      input.style.backgroundColor = '#f8fafc';
      input.style.cursor = 'pointer';
      input.title = 'الدفتر مقفل للحماية - انقر هنا أو على [✏️ تعديل الدفتر] لتعديل الأرقام';
    } else {
      input.removeAttribute('readonly');
      input.removeAttribute('disabled');
      input.style.backgroundColor = '';
      input.style.cursor = '';
      input.title = '';
    }
  });

  const btnAddDeposit = document.getElementById('btnAddBankDepositRow') as HTMLButtonElement | null;
  if (btnAddDeposit) {
    btnAddDeposit.disabled = locked;
    btnAddDeposit.style.opacity = locked ? '0.45' : '1';
    btnAddDeposit.style.cursor = locked ? 'not-allowed' : 'pointer';
  }

  document.querySelectorAll('.btn-del-row, .btn-pay-from').forEach(btn => {
    btn.disabled = locked;
    btn.style.opacity = locked ? '0.4' : '1';
    btn.style.cursor = locked ? 'not-allowed' : 'pointer';
  });

  // إيقاف نقرات إضافة السطور في الجداول إذا كان مقفولاً
  document.querySelectorAll('.empty-row-placeholder span, .card-body tfoot button').forEach(el => {
    if (locked) {
      el.style.pointerEvents = 'none';
      el.style.opacity = '0.4';
    } else {
      el.style.pointerEvents = '';
      el.style.opacity = '';
    }
  });

  const btnEditSheet = document.getElementById('btnEditSheet');
  const btnBannerEdit = document.getElementById('btnBannerEditSheet');
  const btnSaveManual = document.getElementById('btnSaveManual');
  const btnSaveManualText = document.getElementById('btnSaveManualText');
  const btnClear = document.getElementById('btnClearSheetFields');
  const banner = document.getElementById('sheetStatusBanner');
  const bannerText = document.getElementById('sheetBannerText');
  const bannerDate = document.getElementById('sheetBannerDate');

  if (btnClear) {
    btnClear.disabled = locked;
    btnClear.style.opacity = locked ? '0.5' : '1';
    btnClear.style.cursor = locked ? 'not-allowed' : 'pointer';
  }

  if (locked) {
    if (btnEditSheet) btnEditSheet.style.display = restrictionReason ? 'none' : 'inline-flex';
    if (btnBannerEdit) btnBannerEdit.style.display = restrictionReason ? 'none' : 'inline-flex';
    if (btnSaveManual) btnSaveManual.style.display = 'none';

    if (banner) {
      banner.style.display = 'flex';
      banner.style.background = restrictionReason ? '#f1f5f9' : '#fef3c7';
      banner.style.color = restrictionReason ? '#334155' : '#92400e';
      banner.style.border = restrictionReason ? '1px solid #cbd5e1' : '1px solid #fde68a';
      if (bannerText) {
        bannerText.innerHTML = restrictionReason
          ? `🔒 <b>${restrictionReason}</b>`
          : '🔒 <b>الدفتر مقفل للعرض والحماية</b>. لتعديل أي أرقام انقر على الخانة أو زر <b>[✏️ تعديل الأرقام الآن]</b>:';
      }
      if (bannerDate) {
        const dtStr = state.updatedAt ? formatDisplayDateTime(state.updatedAt) : '';
        bannerDate.textContent = dtStr ? `آخر حفظ/تعديل: ${dtStr}` : '';
      }
    }
  } else {
    if (btnEditSheet) btnEditSheet.style.display = 'none';
    if (btnBannerEdit) btnBannerEdit.style.display = 'none';
    if (btnSaveManual) btnSaveManual.style.display = 'inline-flex';
    if (btnSaveManualText) {
      btnSaveManualText.textContent = state.hasSavedData ? 'حفظ التعديلات' : 'حفظ اليومية';
    }

    if (state.hasSavedData) {
      if (banner) {
        banner.style.display = 'flex';
        banner.style.background = '#eff6ff';
        banner.style.color = '#1e40af';
        banner.style.border = '1px solid #bfdbfe';
        if (bannerText) {
          bannerText.innerHTML = '✏️ <b>وضع التعديل مفعّل</b>: يمكنك الآن تعديل الأرقام، وبعد الانتهاء انقر على زر <b>[💾 حفظ التعديلات]</b> بالأعلى لحفظ التعديلات.';
        }
        if (bannerDate) bannerDate.textContent = '';
      }
    } else {
      if (banner) banner.style.display = 'none';
    }
  }
}

// المطالبة بتأكيد التعديل عبر نافذة منبثقة
let editPromptActive = false;
function requestEditSheet(clickedInput) {
  if (!state.isLocked || editPromptActive) return;
  const restrictionReason = getDailyEditRestrictionReason();
  if (restrictionReason) {
    if (clickedInput && typeof clickedInput.blur === 'function') clickedInput.blur();
    showToast(restrictionReason);
    return;
  }
  editPromptActive = true;
  try {
    const confirmed = window.confirm(
      'هل أنت متأكد من تعديل الدفتر؟\n\n' +
      'عند النقر على "موافق" (OK)، سيتم فتح جميع الخانات لتعديل الأرقام وستتمكن من حفظ التعديلات الجديدة.'
    );
    if (!confirmed) {
      if (clickedInput && typeof clickedInput.blur === 'function') clickedInput.blur();
      if (document.activeElement && typeof (document.activeElement as HTMLElement).blur === 'function') {
        (document.activeElement as HTMLElement).blur();
      }
      return;
    }
    setSheetLockedState(false);
    renderBankDepositsTable();
    checkDepositSlipBadges();
    showToast('تم فتح الدفتر للتعديل');
    const targetToFocus = (clickedInput && typeof clickedInput.focus === 'function')
      ? clickedInput
      : document.getElementById('input_sales_cash');
    if (targetToFocus) targetToFocus.focus();
  } finally {
    setTimeout(() => { editPromptActive = false; }, 150);
  }
}
window.requestEditSheet = requestEditSheet;

// Fetch Sheet from Server
async function loadSheet(dateStr) {
  showToast('جاري تحميل اليومية...');
  try {
    const res = await fetch(`/api/daily-sheet?date=${dateStr}`);
    if (!res.ok) throw new Error('فشل جلب بيانات اليومية');
    const data = await res.json();

    // المطابقة الدقيقة لليوم والتاريخ دائماً
    state.dayName = getDayNameFromDateStr(dateStr);

    state.sales = {
      cash: data.sales_cash || 0,
      delivery: data.sales_delivery || 0,
      visa: data.sales_visa || 0,
      ittihad: data.sales_ittihad || 0,
      ittihad_qr: data.sales_ittihad_qr || 0,
      cliq: data.sales_cliq || 0,
      other: data.sales_other || 0,
      items_count:
        data.id && data.sales_items_count !== undefined && data.sales_items_count !== null && data.sales_items_count !== ''
          ? data.sales_items_count
          : Number(data.sales_items_count || 0) > 0
            ? Number(data.sales_items_count)
            : ''
    };

    state.deposits = {
      personal: data.deposit_personal || 0,
      business: data.deposit_business || 0,
      owner_hand: data.deposit_owner_hand || 0,
      personal_date: data.deposit_personal_date || state.date || '',
      business_date: data.deposit_business_date || state.date || '',
      owner_hand_date: data.deposit_owner_hand_date || state.date || ''
    };

    state.notes = data.notes || '';
    state.priorUndepositedCash = Number(data.prior_undeposited_cash || 0);
      state.cashOpeningBalance = Number(data.cash_opening_balance || 0);
    state.cashCustodyOpening = Math.max(0, Number(data.cash_custody_opening || 0));
    state.extraRevOpeningBalance = Number(data.extra_revenue_opening_balance || 0);
    state.priorExtraRevenues = Number(data.prior_extra_revenues || 0);
    state.cum_stats = data.cum_stats || { cum_sales: 0, cum_items: 0, year_sales: 0, year_items: 0 };

    state.items = {
      internal_expenses: (data.items && data.items.internal_expenses) || [],
      employee_advances: (data.items && data.items.employee_advances) || [],
      supplier_payments: (data.items && data.items.supplier_payments) || [],
      cash_purchases: (data.items && data.items.cash_purchases) || [],
      merchant_dispatches: (data.items && data.items.merchant_dispatches) || [],
      employee_sales: (data.items && data.items.employee_sales) || [],
      extra_revenues: (data.items && data.items.extra_revenues) || [],
      revenue_expenses: (data.items && data.items.revenue_expenses) || [],
      daily_obligations: (data.items && data.items.daily_obligations) || [],
      daily_notes: (data.items && data.items.daily_notes) || [],
      bank_deposits: (data.items && data.items.bank_deposits) || []
    };

    // If daily_notes is empty but notes exists from legacy sheet
    if ((!state.items.daily_notes || state.items.daily_notes.length === 0) && data.notes && data.notes.trim()) {
      const lines = data.notes.split('\n').map(l => l.trim()).filter(Boolean);
      state.items.daily_notes = lines.map(line => {
        const cleaned = line.replace(/^#\d+[:\- ]\s*/, '');
        return { col1: cleaned, amount1: 0, amount2: 0 };
      });
    }

    // Filter out any blank rows without data
    filterEmptyRows();

    // التحقق مما إذا كان الدفتر يحتوي على أرقام أو بيانات مسجلة فعلياً
    const hasExistingRecord = Boolean(
      (Number(data.sales_cash || 0) > 0) ||
      (Number(data.sales_delivery || 0) > 0) ||
      (Number(data.sales_visa || 0) > 0) ||
      (Number(data.sales_ittihad || 0) > 0) ||
      (Number(data.sales_ittihad_qr || 0) > 0) ||
      (Number(data.sales_cliq || 0) > 0) ||
      (Number(data.sales_other || 0) > 0) ||
      (Number(data.sales_items_count || 0) > 0) ||
      (Number(data.deposit_personal || 0) > 0) ||
      (Number(data.deposit_business || 0) > 0) ||
      (Number(data.deposit_owner_hand || 0) > 0) ||
      (data.notes && data.notes.trim() !== '') ||
      (data.items && Object.values(data.items).some(arr => Array.isArray(arr) && arr.length > 0))
    );

    state.hasSavedData = hasExistingRecord;
    state.updatedAt = data.updated_at || null;

    renderUI();
    recalculateAll();

    // تطبيق حالة القفل بناءً على وجود سجل سابق
    setSheetLockedState(state.hasSavedData);

    showToast('تم تحميل اليومية بنجاح');
  } catch (err) {
    console.error(err);
    showToast('حدث خطأ أثناء تحميل اليومية');
  }
}

// Clean up all empty rows across all dynamic tables
function filterEmptyRows() {
  const allCategories = [
    'internal_expenses', 'employee_advances', 'supplier_payments',
    'cash_purchases', 'merchant_dispatches',
    'employee_sales', 'extra_revenues', 'revenue_expenses', 'daily_obligations', 'daily_notes', 'bank_deposits'
  ];

  for (const cat of allCategories) {
    if (state.items[cat]) {
      state.items[cat] = state.items[cat].filter(r =>
        (r.col1 && String(r.col1).trim() !== '') ||
        (r.col2 && String(r.col2).trim() !== '') ||
        (r.col3 && String(r.col3).trim() !== '') ||
        (r.col4 && String(r.col4).trim() !== '') ||
        (r.col5 && String(r.col5).trim() !== '') ||
        (parseFloat(r.amount1) > 0) ||
        (parseFloat(r.amount2) > 0)
      );
    }
  }
}

// Render DOM from State
function renderUI() {
  // Update Header Date & Day
  const dayBadge = document.getElementById('dayNameBadge');
  if (dayBadge) dayBadge.textContent = state.dayName || 'اليوم';

  const printDateBadge = document.getElementById('printDateText');
  if (printDateBadge) printDateBadge.textContent = `${state.dayName} - ${state.date}`;

  // Populate Sales Inputs
  for (const [k, v] of Object.entries(state.sales)) {
    const input = document.getElementById(`input_sales_${k}`);
    if (input) {
      if (k === 'items_count') {
        input.value = (v !== '' && v !== null && v !== undefined && !isNaN(v) && Number(v) >= 0) ? v : '';
        input.style.borderColor = '';
        input.style.boxShadow = '';
      } else {
        input.value = v > 0 ? formatMoney(v) : '';
      }
    }
  }

  // Notes
  const notesEl = document.getElementById('notesTextarea');
  if (notesEl) notesEl.value = state.notes;

  // Render Tables
  renderInternalExpensesTable();
  renderEmployeeAdvancesTable();
  renderSupplierPaymentsTable();
  renderCashPurchasesTable();
  renderExtraRevenuesTable();
  renderEmployeeSalesTable();
  renderBankDepositsTable();
  renderMerchantDispatchesTable();
  renderDailyNotesTable();

  // فحص وتحديث شارات فيش الإيداع البنكي
  checkDepositSlipBadges();

  // إخفاء جسم وترويسة أعمدة ومجموع الجداول الفارغة وإظهارها فقط عند إضافة سطر
  syncDailyCardsCollapseState();

  // الحفاظ على حالة القفل بعد إعادة بناء الجداول
  if (state.isLocked) {
    setSheetLockedState(true);
  }
}

function syncDailyCardsCollapseState() {
  const tableMap: Array<[string, string]> = [
    ['internalExpensesBody', 'internal_expenses'],
    ['employeeAdvancesBody', 'employee_advances'],
    ['supplierPaymentsBody', 'supplier_payments'],
    ['cashPurchasesBody', 'cash_purchases'],
    ['extraRevenuesBody', 'extra_revenues'],
    ['employeeSalesBody', 'employee_sales'],
    ['bankDepositsBody', 'bank_deposits'],
    ['merchantDispatchesBody', 'merchant_dispatches'],
    ['dailyNotesBody', 'daily_notes'],
  ];

  tableMap.forEach(([tbodyId, catKey]) => {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    const card = tbody.closest('.card') as HTMLElement | null;
    if (!card) return;
    const rows = state.items[catKey];
    const hasRows = Array.isArray(rows) && rows.length > 0;
    card.classList.toggle('daily-card-collapsed', !hasRows);
  });
}

function getBankDepositAccountLabel(accountKey, fallbackName = '') {
  if (accountKey === 'owner_hand' || accountKey === 'deposit_owner_hand') {
    return 'تسليم المالك باليد';
  }
  if (String(accountKey || '').startsWith('bank:')) {
    const idNum = parseInt(String(accountKey).replace('bank:', ''), 10);
    const found = dailyBankAccountsCache.find(b => Number(b.id) === idNum);
    if (found) return found.name;
  }
  return fallbackName || '';
}

function renderBankDepositsTable() {
  const tbody = document.getElementById('bankDepositsBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!Array.isArray(state.items.bank_deposits)) {
    state.items.bank_deposits = [];
  }

  const depositsCard = tbody.closest('.card') as HTMLElement | null;
  if (state.items.bank_deposits.length === 0) {
    if (depositsCard) depositsCard.classList.add('daily-card-collapsed');
    return;
  }
  if (depositsCard) depositsCard.classList.remove('daily-card-collapsed');

  state.items.bank_deposits.forEach((row, idx) => {
    const tr = document.createElement('tr');
    const selectedKey = String(row.col3 || '').trim();
    const rowName = String(row.col1 || '').trim();
    const rowDate = String(row.col2 || '').trim() || state.date || '';
    const amountVal = parseFloat(row.amount1) > 0 ? formatMoney(row.amount1) : '';

    // Build dropdown options from Banks page accounts + تسليم المالك باليد
    let optionsHtml = `<option value="">-- اختر الحساب من صفحة البنوك / تسليم المالك باليد --</option>`;
    let matchedInList = false;

    dailyBankAccountsCache.forEach(acc => {
      const optVal = `bank:${acc.id}`;
      const displayLabel = acc.bank_name && acc.bank_name !== acc.name
        ? `🏦 ${acc.name} (${acc.bank_name})`
        : `🏦 ${acc.name}`;
      const isSel = selectedKey === optVal || (!selectedKey && rowName && rowName === String(acc.name || '').trim());
      if (isSel) matchedInList = true;
      optionsHtml += `<option value="${escapeHtml(optVal)}" ${isSel ? 'selected' : ''}>${escapeHtml(displayLabel)}</option>`;
    });

    const isOwnerSelected = selectedKey === 'owner_hand' || selectedKey === 'deposit_owner_hand' || (!selectedKey && rowName === 'تسليم المالك باليد');
    if (isOwnerSelected) matchedInList = true;
    optionsHtml += `<option value="owner_hand" ${isOwnerSelected ? 'selected' : ''}>🤝 تسليم المالك باليد</option>`;

    // Preserve legacy / deleted bank account name if present on an old record
    if (!matchedInList && (selectedKey || rowName)) {
      const fallbackVal = selectedKey || rowName;
      const fallbackLabel = rowName || selectedKey;
      optionsHtml += `<option value="${escapeHtml(fallbackVal)}" selected>🏦 ${escapeHtml(fallbackLabel)}</option>`;
    }

    const slipKey = String(row.col4 || selectedKey || `bank_dep_${idx}`).replace(/[^a-zA-Z0-9_:-]/g, '_');
    const slipLabel = `فيشة إيداع - ${rowName || getBankDepositAccountLabel(selectedKey) || 'حساب بنكي'}`;
    const btnId = `btn_slip_dep_${idx}`;
    const labelId = `label_slip_dep_${idx}`;
    const hasAmt = parseFloat(row.amount1) > 0;
    const isMissingAccount = hasAmt && !selectedKey && !matchedInList;
    const linkedBankId = selectedKey.startsWith('bank:') ? parseInt(selectedKey.slice(5), 10) : 0;
    const statusHintHtml = isMissingAccount
      ? `<div style="margin-top: 3px; font-size: 0.72rem; font-weight: 700; color: #dc2626;">⚠️ يرجى اختيار الحساب البنكي ليتم تثبيت الإيداع في كشف البنك</div>`
      : (hasAmt && linkedBankId > 0 && state.hasSavedData
        ? `<div style="margin-top: 3px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            <button type="button"
              onclick="event.stopPropagation(); if (typeof window.openBankAccountById === 'function') window.openBankAccountById(${linkedBankId});"
              style="display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; font-size: 0.7rem; font-weight: 800; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 10px; cursor: pointer;"
              title="فتح كشف الحساب البنكي لعرض حركة الإيداع المثبّتة">
              ✓ مثبّت في حساب البنك (${escapeHtml(rowDate)}) — عرض الكشف
            </button>
          </div>`
        : '');

    tr.innerHTML = `
      <td onclick="if (typeof requestEditSheet === 'function') requestEditSheet(this.querySelector('select'))">
        <select class="table-input deposit-account-select" data-deposit-idx="${idx}"
                style="font-weight: 700; color: #1e293b; font-size: 0.84rem;${isMissingAccount ? ' border: 1.5px solid #ef4444; background: #fef2f2;' : ''}"
                onchange="updateBankDepositAccount(${idx}, this.value)">
          ${optionsHtml}
        </select>
        ${statusHintHtml}
      </td>
      <td>
        <input type="text" inputmode="decimal" class="table-input num"
               value="${amountVal}" placeholder="0:00"
               oninput="updateRowAmount('bank_deposits', ${idx}, 'amount1', this.value)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td>
        <input type="date" class="table-input deposit-date-binding" style="font-size: 0.78rem;"
               value="${escapeHtml(rowDate)}"
               onchange="updateRowCol('bank_deposits', ${idx}, 'col2', this.value)">
      </td>
      <td style="text-align: center; vertical-align: middle;">
        <button type="button" class="btn-deposit-slip" id="${btnId}" data-slip-key="${escapeHtml(slipKey)}"
                onclick="openDepositSlip('${escapeHtml(slipKey)}', '${escapeHtml(slipLabel)}')"
                style="display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 4px 10px; font-size: 0.78rem; font-weight: 700; color: #0284c7; background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 6px; cursor: pointer; transition: all 0.2s;"
                title="إرفاق أو استعراض صورة فيشة الإيداع">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
          <span id="${labelId}">صورة فيشة الإيداع</span>
        </button>
      </td>
      <td style="text-align: center;">
        <button type="button" class="btn-del-row" title="حذف سطر الإيداع" onclick="deleteRow('bank_deposits', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

(window as any).updateBankDepositAccount = function(idx, selectedVal) {
  if (!state.items.bank_deposits || !state.items.bank_deposits[idx]) return;
  const row = state.items.bank_deposits[idx];
  row.col3 = selectedVal || '';
  row.col1 = getBankDepositAccountLabel(selectedVal, selectedVal);
  if (!row.col2) row.col2 = state.date || '';
  // Reset legacy slip key if user switches account
  if (row.col4 && row.col4 !== selectedVal) row.col4 = '';
  renderBankDepositsTable();
  checkDepositSlipBadges();
  recalculateAll();
  markUnsaved();
};

// ----------------------------------------------------
// Deposit Slip Image Attachments (صور فيش الإيداع البنكي)
// ----------------------------------------------------
async function openDepositSlip(accountKey, accountLabel) {
  const sheetDate = state.date || (document.getElementById('sheetDateInput') as HTMLInputElement)?.value || '';
  const isAll = (accountKey === 'all');
  const entityId = isAll ? '' : (sheetDate ? `${sheetDate}_${accountKey}` : accountKey);
  const title = isAll ? `فياش إيداع اليوم - ${sheetDate}` : `${accountLabel} - ${sheetDate}`;

  if (window.ERPImageEngine && typeof window.ERPImageEngine.openGalleryModal === 'function') {
    window.ERPImageEngine.openGalleryModal({
      entity_type: 'deposit_slip',
      entity_id: entityId,
      title: title
    });
  } else {
    showToast('جاري تهيئة محرك صور الإيداع...');
  }
}
window.openDepositSlip = openDepositSlip;

async function checkDepositSlipBadges() {
  const sheetDate = state.date || (document.getElementById('sheetDateInput') as HTMLInputElement)?.value || '';
  const buttons = document.querySelectorAll('#bankDepositsBody .btn-deposit-slip');
  if (!buttons || buttons.length === 0) return;

  try {
    const res = await fetch(`/api/media?entity_type=deposit_slip&limit=200`);
    const items = await res.json();
    const mediaList = Array.isArray(items) ? items : [];

    buttons.forEach(btnEl => {
      const btn = btnEl as HTMLElement;
      const slipKey = btn.getAttribute('data-slip-key') || '';
      const label = btn.querySelector('span');
      if (!label || !slipKey) return;

      const expectedId = `${sheetDate}_${slipKey}`;
      const found = mediaList.find(m => m.entity_id === expectedId || (m.entity_id === slipKey && sheetDate === ''));

      if (found) {
        btn.style.background = '#ecfdf5';
        btn.style.borderColor = '#10b981';
        btn.style.color = '#047857';
        btn.title = `تم إرفاق فيشة الإيداع (${found.title || 'صورة'}) - انقر للاستعراض أو إضافة المزيد`;
        label.innerHTML = `فيشة الإيداع <span style="background: #10b981; color: #fff; padding: 1px 6px; border-radius: 10px; font-size: 0.72rem; margin-right: 2px;">مرفقة ✓</span>`;
      } else {
        btn.style.background = '#f0f9ff';
        btn.style.borderColor = '#bae6fd';
        btn.style.color = '#0284c7';
        btn.title = 'إرفاق أو استعراض صورة فيشة الإيداع';
        label.textContent = 'صورة فيشة الإيداع';
      }
    });
  } catch (e) {
    // Background badge check
  }
}
window.checkDepositSlipBadges = checkDepositSlipBadges;

// Render Internal Expenses Table (تصنيف المصروف، التصنيف الرئيسي، بيان المصروف من إعدادات المصاريف، القيمة)
function getConfiguredExpenseRowsByType(typeLabel) {
  try {
    const raw = localStorage.getItem(branchStorageKey('erp_expense_settings_v1'));
    if (raw) {
      const parsed = JSON.parse(raw);
      const list = typeLabel === 'المصاريف الثابتة' ? (parsed.fixed || []) : (parsed.operational || []);
      const expanded = [];
      list.forEach(item => {
        if (typeof item === 'object' && item !== null) {
          const mainCat = String(item.mainCategory || '').trim();
          if (Array.isArray(item.descriptions) && item.descriptions.length > 0) {
            item.descriptions.forEach(d => {
              expanded.push({
                mainCategory: mainCat,
                description: String(d || '').trim()
              });
            });
          } else {
            expanded.push({
              mainCategory: mainCat,
              description: String(item.description || '').trim()
            });
          }
        } else {
          expanded.push({
            mainCategory: '',
            description: String(item || '').trim()
          });
        }
      });
      return expanded;
    }
  } catch (e) {}
  return [];
}

function getConfiguredMainCategoriesByType(typeLabel) {
  const rows = getConfiguredExpenseRowsByType(typeLabel);
  const seen = new Set();
  const result = [];
  rows.forEach(r => {
    if (r.mainCategory && !seen.has(r.mainCategory)) {
      seen.add(r.mainCategory);
      result.push(r.mainCategory);
    }
  });
  return result.sort((a, b) => a.localeCompare(b, 'ar'));
}

function getConfiguredExpensesByType(typeLabel, selectedMainCategory = '') {
  const rows = getConfiguredExpenseRowsByType(typeLabel);
  const mainCat = String(selectedMainCategory || '').trim();
  let filtered = rows;
  if (mainCat) {
    const matching = rows.filter(r => r.mainCategory === mainCat && r.description);
    if (matching.length > 0) {
      filtered = matching;
    }
  }
  const seen = new Set();
  const result = [];
  filtered.forEach(r => {
    if (r.description && !seen.has(r.description)) {
      seen.add(r.description);
      result.push(r.description);
    }
  });
  return result.sort((a, b) => a.localeCompare(b, 'ar'));
}

function onCategorizedRowMainTypeChange(categoryKey, idx, newType) {
  if (!state.items[categoryKey] || !state.items[categoryKey][idx]) return;
  const row = state.items[categoryKey][idx];
  row.col2 = newType;
  if (categoryKey === 'employee_advances') {
    row.col3 = 'الرواتب';
  } else {
    const validMainCats = getConfiguredMainCategoriesByType(newType);
    if (!validMainCats.includes(row.col3)) {
      row.col3 = '';
    }
  }
  markUnsaved();
  if (categoryKey === 'employee_advances') {
    renderEmployeeAdvancesTable();
  } else {
    renderInternalExpensesTable();
  }
}
window.onCategorizedRowMainTypeChange = onCategorizedRowMainTypeChange;

function onInternalExpenseCategoryChange(idx, newType) {
  onCategorizedRowMainTypeChange('internal_expenses', idx, newType);
}
window.onInternalExpenseCategoryChange = onInternalExpenseCategoryChange;

function onCategorizedRowSubCategoryChange(categoryKey, idx, newMainCat) {
  if (!state.items[categoryKey] || !state.items[categoryKey][idx]) return;
  const row = state.items[categoryKey][idx];
  row.col3 = newMainCat;
  markUnsaved();
}
window.onCategorizedRowSubCategoryChange = onCategorizedRowSubCategoryChange;

function onInternalExpenseMainCategoryChange(idx, newMainCat) {
  onCategorizedRowSubCategoryChange('internal_expenses', idx, newMainCat);
}
window.onInternalExpenseMainCategoryChange = onInternalExpenseMainCategoryChange;

function onCategorizedRowDescriptionChange(categoryKey, idx, newDesc) {
  if (!state.items[categoryKey] || !state.items[categoryKey][idx]) return;
  const row = state.items[categoryKey][idx];
  row.col1 = newDesc;
  const selectedType = row.col2 || 'المصاريف التشغيلية';
  if (newDesc && !row.col3) {
    const configuredRows = getConfiguredExpenseRowsByType(selectedType);
    const match = configuredRows.find(r => r.description === newDesc && r.mainCategory);
    if (match) {
      row.col3 = match.mainCategory;
      markUnsaved();
      if (categoryKey === 'employee_advances') {
        renderEmployeeAdvancesTable();
      } else {
        renderInternalExpensesTable();
      }
      return;
    }
  }
  markUnsaved();
}
window.onCategorizedRowDescriptionChange = onCategorizedRowDescriptionChange;

function onInternalExpenseDescriptionChange(idx, newDesc) {
  onCategorizedRowDescriptionChange('internal_expenses', idx, newDesc);
}
window.onInternalExpenseDescriptionChange = onInternalExpenseDescriptionChange;

function getConfiguredPaymentChannels() {
  try {
    const raw = localStorage.getItem(branchStorageKey('erp_expense_settings_v1'));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.paymentChannels)) {
        const seen = new Set();
        const list = [];
        parsed.paymentChannels.forEach(s => {
          const val = String(s || '').trim();
          if (val && !seen.has(val)) {
            seen.add(val);
            list.push(val);
          }
        });
        if (!seen.has('نقدا')) {
          list.unshift('نقدا');
          seen.add('نقدا');
        }
        if (!seen.has('صندوق')) {
          list.push('صندوق');
          seen.add('صندوق');
        }
        if (list.length > 0) {
          return list;
        }
      }
    }
  } catch (e) {}
  return ['نقدا', 'صندوق'];
}

function onCategorizedRowPaymentChannelChange(categoryKey, idx, newChannel, selectEl?: HTMLElement) {
  if (!state.items[categoryKey] || !state.items[categoryKey][idx]) return;
  state.items[categoryKey][idx].col4 = newChannel;
  if (selectEl) {
    const tr = selectEl.closest('tr');
    if (newChannel) {
      selectEl.style.border = '';
      selectEl.style.backgroundColor = '';
      if (tr) {
        const amountInput = tr.querySelector('input.num') as HTMLInputElement | null;
        if (amountInput) {
          amountInput.placeholder = '0:00';
          amountInput.title = '';
          amountInput.style.backgroundColor = '';
          amountInput.style.cursor = '';
          setTimeout(() => amountInput.focus(), 50);
        }
      }
    } else {
      selectEl.style.border = '2px solid #ef4444';
      selectEl.style.backgroundColor = '#fff1f2';
      if (tr) {
        const amountInput = tr.querySelector('input.num') as HTMLInputElement | null;
        if (amountInput) {
          amountInput.value = '';
          amountInput.placeholder = 'اختر جهة الدفع أولاً';
          amountInput.title = '⚠️ يجب اختيار جهة الدفع قبل كتابة القيمة';
          amountInput.style.backgroundColor = '#f8fafc';
        }
      }
    }
  }
  recalculateAll();
  markUnsaved();
}
window.onCategorizedRowPaymentChannelChange = onCategorizedRowPaymentChannelChange;

// التحقق من جهة الدفع والسماح بكتابة القيمة في الجدول
function checkPaymentChannelBeforeAmount(categoryKey: string, idx: number, inputEl: HTMLInputElement, e?: any) {
  return true;
}
(window as any).checkPaymentChannelBeforeAmount = checkPaymentChannelBeforeAmount;

function handleRowAmountInput(categoryKey: string, idx: number, amountKey: string, inputEl: HTMLInputElement) {
  (window as any).updateRowAmount(categoryKey, idx, amountKey, inputEl.value);
}
(window as any).handleRowAmountInput = handleRowAmountInput;

function onInternalExpensePaymentChannelChange(idx, newChannel) {
  onCategorizedRowPaymentChannelChange('internal_expenses', idx, newChannel);
}
window.onInternalExpensePaymentChannelChange = onInternalExpensePaymentChannelChange;

function getConfiguredEmployeeNames() {
  try {
    const seen = new Set();
    const list = [];
    const fromWindow = Array.isArray((window as any).erpEmployeesPageNames)
      ? (window as any).erpEmployeesPageNames
      : null;
    let source = fromWindow;
    if (!source) {
      const rawCache = localStorage.getItem(branchStorageKey('erp_employees_page_names_v1'));
      if (rawCache) {
        const parsedCache = JSON.parse(rawCache);
        if (Array.isArray(parsedCache)) source = parsedCache;
      }
    }
    if (Array.isArray(source)) {
      source.forEach(name => {
        const val = String(name || '').trim();
        if (val && !seen.has(val)) {
          seen.add(val);
          list.push(val);
        }
      });
      return list;
    }
  } catch (e) {}
  return [];
}

function renderCategorizedExpenseTable(categoryKey, tbodyId) {
  const tbody = document.getElementById(tbodyId);
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items[categoryKey] || state.items[categoryKey].length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="5">لا توجد بيانات مسجلة (<span onclick="addRow('${categoryKey}')">+ أضف سطر</span>)</td>
      </tr>
    `;
    return;
  }

  const mainTypeList = ['المصاريف التشغيلية', 'المصاريف الثابتة'];
  const isEmployeeAdvances = categoryKey === 'employee_advances';

  state.items[categoryKey].forEach((row, idx) => {
    const selectedType = row.col2 || 'المصاريف التشغيلية';
    row.col2 = selectedType;
    if (isEmployeeAdvances) {
      row.col3 = 'الرواتب';
    }
    const currentMainCat = (row.col3 || '').trim();
    const currentPaymentSource = (row.col4 || '').trim();
    const currentDesc = (row.col1 || '').trim();

    const mainTypeOptionsHtml = mainTypeList.map(t => {
      const isSelected = selectedType === t ? 'selected' : '';
      return `<option value="${escapeHtml(t)}" ${isSelected}>${escapeHtml(t)}</option>`;
    }).join('');

    let mainCatOptionsHtml = '';
    if (isEmployeeAdvances) {
      mainCatOptionsHtml = `<option value="الرواتب" selected>الرواتب</option>`;
    } else {
      const configuredMainCats = getConfiguredMainCategoriesByType(selectedType);
      mainCatOptionsHtml = `<option value="">-- اختر التصنيف الرئيسي --</option>`;
      if (currentMainCat && !configuredMainCats.includes(currentMainCat)) {
        mainCatOptionsHtml += `<option value="${escapeHtml(currentMainCat)}" selected>${escapeHtml(currentMainCat)}</option>`;
      }
      configuredMainCats.forEach(cat => {
        const isSelected = currentMainCat === cat ? 'selected' : '';
        mainCatOptionsHtml += `<option value="${escapeHtml(cat)}" ${isSelected}>${escapeHtml(cat)}</option>`;
      });
    }

    const configuredChannels = getConfiguredPaymentChannels();
    let paymentOptionsHtml = `<option value="">-- اختر جهة الدفع (إجباري *) --</option>`;
    if (currentPaymentSource && !configuredChannels.includes(currentPaymentSource)) {
      paymentOptionsHtml += `<option value="${escapeHtml(currentPaymentSource)}" selected>${escapeHtml(currentPaymentSource)}</option>`;
    }
    configuredChannels.forEach(ch => {
      const isSelected = currentPaymentSource === ch ? 'selected' : '';
      paymentOptionsHtml += `<option value="${escapeHtml(ch)}" ${isSelected}>${escapeHtml(ch)}</option>`;
    });

    let descriptionCellHtml = '';
    if (isEmployeeAdvances) {
      const employeeNames = getConfiguredEmployeeNames();
      let empOptionsHtml = `<option value="">-- اختر اسم الموظف --</option>`;
      if (currentDesc && !employeeNames.includes(currentDesc)) {
        empOptionsHtml += `<option value="${escapeHtml(currentDesc)}" selected>${escapeHtml(currentDesc)}</option>`;
      }
      employeeNames.forEach(empName => {
        const isSelected = currentDesc === empName ? 'selected' : '';
        empOptionsHtml += `<option value="${escapeHtml(empName)}" ${isSelected}>${escapeHtml(empName)}</option>`;
      });
      descriptionCellHtml = `
        <select class="table-input" style="font-weight: 600; text-align: center;"
                onchange="updateRowCol('${categoryKey}', ${idx}, 'col1', this.value)">
          ${empOptionsHtml}
        </select>
      `;
    } else {
      descriptionCellHtml = `
        <input type="text" class="table-input" style="font-weight: 600; text-align: center;" value="${escapeHtml(currentDesc)}" placeholder="بيان المصروف"
               oninput="updateRowCol('${categoryKey}', ${idx}, 'col1', this.value)">
      `;
    }

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="width: 20%; min-width: 175px;">
        <select class="table-input" style="font-weight: 600; text-align: center;"
                onchange="onCategorizedRowMainTypeChange('${categoryKey}', ${idx}, this.value)">
          ${mainTypeOptionsHtml}
        </select>
      </td>
      <td style="width: 22%; min-width: 175px;">
        <select class="table-input" style="font-weight: 600; text-align: center;"
                onchange="onCategorizedRowSubCategoryChange('${categoryKey}', ${idx}, this.value)">
          ${mainCatOptionsHtml}
        </select>
      </td>
      <td style="width: 44%; min-width: 220px;">
        ${descriptionCellHtml}
      </td>
      <td style="width: 14%; min-width: 120px;">
        <input type="text" inputmode="decimal" class="table-input num" style="text-align: center;" 
               value="${row.amount1 > 0 ? formatMoney(row.amount1) : ''}" 
               placeholder="0:00"
               onfocus="this.select()"
               oninput="handleRowAmountInput('${categoryKey}', ${idx}, 'amount1', this)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="width: 40px; text-align: center;">
        <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteRow('${categoryKey}', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (state.isLocked) {
    setSheetLockedState(true);
  }
}

function renderInternalExpensesTable() {
  renderCategorizedExpenseTable('internal_expenses', 'internalExpensesBody');
}
window.renderInternalExpensesTable = renderInternalExpensesTable;

function renderEmployeeAdvancesTable() {
  renderCategorizedExpenseTable('employee_advances', 'employeeAdvancesBody');
}
window.renderEmployeeAdvancesTable = renderEmployeeAdvancesTable;

function getConfiguredSuppliers() {
  try {
    const seen = new Set();
    const list = [];
    const fromWindow = Array.isArray((window as any).erpSuppliersPageNames)
      ? (window as any).erpSuppliersPageNames
      : null;
    let source = fromWindow;
    if (!source || source.length === 0) {
      const rawCache = localStorage.getItem(branchStorageKey('erp_suppliers_page_names_v1'));
      if (rawCache) {
        const parsedCache = JSON.parse(rawCache);
        if (Array.isArray(parsedCache) && parsedCache.length > 0) source = parsedCache;
      }
    }
    if (Array.isArray(source) && source.length > 0) {
      source.forEach(s => {
        const val = String(s || '').trim();
        if (val && !seen.has(val)) {
          seen.add(val);
          list.push(val);
        }
      });
      return list.sort((a, b) => a.localeCompare(b, 'ar'));
    }

    // Trigger background fetch if not yet loaded
    if (typeof fetch === 'function' && !(window as any).__fetchingSuppliers) {
      (window as any).__fetchingSuppliers = true;
      fetch('/api/modules/suppliers')
        .then(r => r.json())
        .then(data => {
          (window as any).__fetchingSuppliers = false;
          if (Array.isArray(data) && data.length > 0) {
            const names = Array.from(new Set(data.map(s => String(s?.name || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ar'));
            (window as any).erpSuppliersPageNames = names;
            localStorage.setItem(branchStorageKey('erp_suppliers_page_names_v1'), JSON.stringify(names));
            if (typeof renderSupplierPaymentsTable === 'function') {
              renderSupplierPaymentsTable();
            }
          }
        })
        .catch(() => {
          (window as any).__fetchingSuppliers = false;
        });
    }

    // Fallback to legacy settings if any
    const raw = localStorage.getItem(branchStorageKey('erp_expense_settings_v1'));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.suppliers)) {
        parsed.suppliers.forEach(s => {
          const val = String(s || '').trim();
          if (val && !seen.has(val)) {
            seen.add(val);
            list.push(val);
          }
        });
        return list.sort((a, b) => a.localeCompare(b, 'ar'));
      }
    }
  } catch (e) {}
  return [];
}

let activeSuppPayTargetRowIdx = -1;

window.handleSupplierPaymentNameChange = function(idx, newName) {
  if (!state.items.supplier_payments || !state.items.supplier_payments[idx]) return;
  const row = state.items.supplier_payments[idx];
  const prevName = String(row.col1 || '').trim();
  const nextName = String(newName || '').trim();
  row.col1 = nextName;
  if (prevName !== nextName) {
    row.col2 = '';
    row.col3 = '';
    row.col5 = '';
    renderSupplierPaymentsTable();
  }
  markUnsaved();
};

function renderSupplierPaymentTargetBadge(row, idx) {
  const targetType = String(row.col2 || '').trim();
  const targetLabel = String(row.col5 || '').trim();

  let badgeText = '+ دفعة من';
  let badgeStyle = 'background:#eff6ff; color:#1d4ed8; border:1px dashed #60a5fa;';
  let badgeTitle = 'انقر لاختيار جهة الدفع المراد الخصم منها (شيكات، كمبيالات، أو حساب الفواتير)';

  if (targetType === 'check') {
    badgeText = `🏦 ${targetLabel || 'شيك'}`;
    badgeStyle = 'background:#ede9fe; color:#5b21b6; border:1px solid #c4b5fd;';
    badgeTitle = `مرتبط بـ ${targetLabel || 'شيك'} (سيُخصم من الشيك) — انقر للتغيير`;
  } else if (targetType === 'promissory') {
    badgeText = `📜 ${targetLabel || 'كمبيالة'}`;
    badgeStyle = 'background:#fef3c7; color:#92400e; border:1px solid #fcd34d;';
    badgeTitle = `مرتبط بـ ${targetLabel || 'كمبيالة'} (سيُخصم من الكمبيالة) — انقر للتغيير`;
  } else if (targetType === 'invoices') {
    badgeText = '🧾 الفواتير';
    badgeStyle = 'background:#dbeafe; color:#1e40af; border:1px solid #93c5fd;';
    badgeTitle = 'مرتبط بحساب الفواتير للمورد — انقر للتغيير';
  }

  return `<button type="button" class="btn-pay-from" title="${escapeHtml(badgeTitle)}" onclick="openSupplierPaymentTargetModal(${idx})" style="display:inline-flex; align-items:center; justify-content:center; gap:3px; padding:3px 8px; border-radius:999px; font-size:0.74rem; font-weight:800; cursor:pointer; white-space:nowrap; max-width:118px; overflow:hidden; text-overflow:ellipsis; transition:all 0.15s; ${badgeStyle}">${escapeHtml(badgeText)}</button>`;
}

window.openSupplierPaymentTargetModal = async function(idx) {
  if (state.isLocked) {
    showToast('الدفتر مقفل حالياً — انقر على [تعديل الأرقام الآن] أولاً');
    return;
  }
  const row = state.items.supplier_payments && state.items.supplier_payments[idx];
  if (!row) return;

  const supplierName = String(row.col1 || '').trim();
  if (!supplierName) {
    alert('يرجى اختيار اسم المورد في السطر أولاً قبل تحديد جهة الدفع.');
    return;
  }

  activeSuppPayTargetRowIdx = idx;

  const modal = document.getElementById('modalSupplierPaymentTarget');
  const titleEl = document.getElementById('modalSuppPayTargetTitle');
  const subEl = document.getElementById('modalSuppPayTargetSub');
  const bodyEl = document.getElementById('modalSuppPayTargetBody');

  if (titleEl) titleEl.textContent = `💳 دفعة من — حسابات المورد: ${supplierName}`;
  const enteredAmt = Number(row.amount1 || 0);
  if (subEl) {
    subEl.textContent = enteredAmt > 0
      ? `قيمة الدفعة المدخلة في السطر: ${formatMoney(enteredAmt)} — اختر الجهة المراد الخصم منها`
      : 'اختر الحساب المراد الخصم منه (حساب الفواتير، شيك، أو كمبيالة)';
  }
  if (bodyEl) {
    bodyEl.innerHTML = '<div style="text-align:center; padding:2rem; color:#64748b; font-weight:700;">جاري تحميل حسابات وشيكات وكمبيالات المورد...</div>';
  }
  if (modal) modal.classList.add('open');

  try {
    const res = await fetch(`/api/modules/suppliers/payment-targets?name=${encodeURIComponent(supplierName)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'تعذر تحميل حسابات المورد');

    const currentType = String(row.col2 || '').trim();
    const currentId = String(row.col3 || '').trim();

    const invAcc = data.invoices_account || {
      opening_balance: 0, total_invoices: 0, total_discounts: 0, total_returns: 0, total_paid: 0, net_balance: 0, invoice_count: 0
    };
    const checksList = Array.isArray(data.checks) ? data.checks : [];
    const promList = Array.isArray(data.promissory_notes) ? data.promissory_notes : [];
    const otherList = Array.isArray(data.other_instruments) ? data.other_instruments : [];

    const fmtNum = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const statusBadgeHtml = (st) => {
      if (st === 'collected') return '<span style="background:#ecfdf5; color:#047857; border:1px solid #6ee7b7; padding:1px 7px; border-radius:999px; font-size:0.7rem; font-weight:800;">صرف</span>';
      if (st === 'bounced') return '<span style="background:#fef2f2; color:#b91c1c; border:1px solid #fca5a5; padding:1px 7px; border-radius:999px; font-size:0.7rem; font-weight:800;">مرتجع</span>';
      return '<span style="background:#fffbeb; color:#b45309; border:1px solid #fcd34d; padding:1px 7px; border-radius:999px; font-size:0.7rem; font-weight:800;">قيد التحصيل</span>';
    };

    const isInvSelected = currentType === 'invoices';
    const invNetColor = invAcc.net_balance > 0 ? '#b91c1c' : (invAcc.net_balance < 0 ? '#059669' : '#475569');

    const renderInstrumentCard = (item, kind) => {
      const isSelected = currentType === kind && currentId === String(item.id);
      const isProm = kind === 'promissory';
      const accent = isProm ? '#d97706' : '#7c3aed';
      const softBg = isSelected ? (isProm ? '#fef3c7' : '#ede9fe') : '#ffffff';
      const borderStyle = isSelected ? `2px solid ${accent}` : '1px solid #e2e8f0';
      const icon = isProm ? '📜' : '🏦';
      const shortLabel = isProm ? `كمبيالة #${item.check_number}` : `شيك #${item.check_number}`;
      const safeLabelAttr = escapeHtml(shortLabel).replace(/'/g, '&#39;');
      const remColor = item.remaining_amount > 0 ? '#b91c1c' : '#059669';

      return `
        <div onclick="selectSupplierPaymentTarget('${kind}', '${item.id}', '${safeLabelAttr}')"
             style="cursor:pointer; border:${borderStyle}; border-right:4px solid ${accent}; background:${softBg}; border-radius:8px; padding:0.65rem 0.8rem; margin-bottom:0.5rem; transition:all 0.15s; display:flex; justify-content:space-between; align-items:center; gap:0.65rem; flex-wrap:wrap;">
          <div style="min-width:190px; flex:1;">
            <div style="display:flex; align-items:center; gap:0.45rem; flex-wrap:wrap; margin-bottom:3px;">
              <span style="font-weight:900; color:#1e293b; font-size:0.9rem;">${icon} ${escapeHtml(shortLabel)}</span>
              ${statusBadgeHtml(item.status)}
              ${isSelected ? `<span style="background:${accent}; color:#fff; padding:1px 7px; border-radius:999px; font-size:0.7rem; font-weight:800;">✓ محدد حالياً</span>` : ''}
            </div>
            <div style="font-size:0.76rem; color:#475569; font-weight:600;">
              ${!isProm ? `البنك: <b>${escapeHtml(item.bank_name || '-')}</b> • ` : ''}تاريخ الاستحقاق: <b>${escapeHtml(item.due_date || '-')}</b>${item.day_name ? ` (${escapeHtml(item.day_name)})` : ''}
              ${item.party_name ? ` • المستفيد: <b>${escapeHtml(item.party_name)}</b>` : ''}
            </div>
            ${item.notes ? `<div style="font-size:0.74rem; color:#64748b; margin-top:2px;">ملاحظة: ${escapeHtml(item.notes)}</div>` : ''}
          </div>
          <div style="display:flex; gap:0.75rem; align-items:center; flex-wrap:wrap; text-align:center;">
            <div>
              <div style="font-size:0.68rem; color:#64748b; font-weight:700;">القيمة</div>
              <div style="font-size:0.86rem; font-weight:800; color:#1e293b; direction:ltr;">${fmtNum(item.amount)}</div>
            </div>
            <div>
              <div style="font-size:0.68rem; color:#64748b; font-weight:700;">المدفوع</div>
              <div style="font-size:0.86rem; font-weight:800; color:#0891b2; direction:ltr;">${fmtNum(item.paid_amount)}</div>
            </div>
            <div>
              <div style="font-size:0.68rem; color:#64748b; font-weight:700;">المتبقي</div>
              <div style="font-size:0.92rem; font-weight:900; color:${remColor}; direction:ltr;">${fmtNum(item.remaining_amount)}</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" style="background:${accent}; border-color:${accent}; font-weight:800;">اختيار</button>
          </div>
        </div>
      `;
    };

    let html = `
      <!-- 1. حساب الفواتير -->
      <div style="margin-bottom:1rem;">
        <div style="font-size:0.86rem; font-weight:900; color:#1e40af; margin-bottom:0.45rem; display:flex; align-items:center; gap:0.35rem;">
          🧾 حساب الفواتير (كشف حساب المورد)
        </div>
        <div onclick="selectSupplierPaymentTarget('invoices', '', 'حساب الفواتير')"
             style="cursor:pointer; border:${isInvSelected ? '2px solid #2563eb' : '1px solid #bfdbfe'}; border-right:4px solid #2563eb; background:${isInvSelected ? '#dbeafe' : '#eff6ff'}; border-radius:8px; padding:0.7rem 0.85rem; display:flex; justify-content:space-between; align-items:center; gap:0.75rem; flex-wrap:wrap;">
          <div style="flex:1; min-width:200px;">
            <div style="display:flex; align-items:center; gap:0.45rem; margin-bottom:4px;">
              <span style="font-weight:900; color:#1e3a8a; font-size:0.92rem;">🧾 الخصم من حساب الفواتير — ${escapeHtml(invAcc.name)}</span>
              ${isInvSelected ? '<span style="background:#2563eb; color:#fff; padding:1px 7px; border-radius:999px; font-size:0.7rem; font-weight:800;">✓ محدد حالياً</span>' : ''}
            </div>
            <div style="font-size:0.76rem; color:#334155; font-weight:600;">
              رصيد مدور: <b>${fmtNum(invAcc.opening_balance)}</b> • فواتير (${invAcc.invoice_count}): <b>${fmtNum(invAcc.total_invoices)}</b> • مسدد: <b>${fmtNum(invAcc.total_paid)}</b>
            </div>
          </div>
          <div style="display:flex; gap:0.75rem; align-items:center;">
            <div style="text-align:center;">
              <div style="font-size:0.7rem; color:#475569; font-weight:700;">صافي الرصيد المستحق</div>
              <div style="font-size:1rem; font-weight:900; color:${invNetColor}; direction:ltr;">${fmtNum(invAcc.net_balance)}</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" style="font-weight:800;">اختيار</button>
          </div>
        </div>
      </div>

      <!-- 2. الشيكات -->
      <div style="margin-bottom:1rem;">
        <div style="font-size:0.86rem; font-weight:900; color:#5b21b6; margin-bottom:0.45rem; display:flex; align-items:center; justify-content:space-between;">
          <span>🏦 الشيكات المسجلة لهذا المورد (${checksList.length})</span>
        </div>
        ${checksList.length > 0
          ? checksList.map(c => renderInstrumentCard(c, 'check')).join('')
          : '<div style="padding:0.65rem 0.85rem; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:8px; color:#64748b; font-size:0.8rem; font-weight:600;">لا توجد شيكات مسجلة باسم هذا المورد حالياً.</div>'
        }
      </div>

      <!-- 3. الكمبيالات -->
      <div style="margin-bottom:0.5rem;">
        <div style="font-size:0.86rem; font-weight:900; color:#92400e; margin-bottom:0.45rem; display:flex; align-items:center; justify-content:space-between;">
          <span>📜 الكمبيالات المسجلة لهذا المورد (${promList.length})</span>
        </div>
        ${promList.length > 0
          ? promList.map(p => renderInstrumentCard(p, 'promissory')).join('')
          : '<div style="padding:0.65rem 0.85rem; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:8px; color:#64748b; font-size:0.8rem; font-weight:600;">لا توجد كمبيالات مسجلة باسم هذا المورد حالياً.</div>'
        }
      </div>
    `;

    if (otherList.length > 0) {
      html += `
        <div style="margin-top:0.85rem; border-top:1px solid #e2e8f0; padding-top:0.65rem;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="const box=document.getElementById('otherSuppInstrumentsBox'); if(box) box.style.display = box.style.display === 'none' ? 'block' : 'none';" style="font-weight:700; font-size:0.78rem;">
            🔎 عرض شيكات / كمبيالات موردين أخرى قيد التحصيل (${otherList.length})
          </button>
          <div id="otherSuppInstrumentsBox" style="display:none; margin-top:0.55rem;">
            ${otherList.map(item => renderInstrumentCard(item, item.instrument_type === 'promissory' ? 'promissory' : 'check')).join('')}
          </div>
        </div>
      `;
    }

    if (bodyEl) bodyEl.innerHTML = html;
  } catch (err) {
    console.error('Error loading supplier payment targets:', err);
    if (bodyEl) {
      bodyEl.innerHTML = `<div style="text-align:center; padding:1.5rem; color:#dc2626; font-weight:700;">${escapeHtml(err.message || 'تعذر تحميل حسابات المورد')}</div>`;
    }
  }
};

window.selectSupplierPaymentTarget = function(targetType, targetId, targetLabel) {
  if (activeSuppPayTargetRowIdx < 0 || !state.items.supplier_payments || !state.items.supplier_payments[activeSuppPayTargetRowIdx]) {
    return;
  }
  const row = state.items.supplier_payments[activeSuppPayTargetRowIdx];
  row.col2 = String(targetType || 'invoices');
  row.col3 = String(targetId || '');
  row.col5 = String(targetLabel || (targetType === 'invoices' ? 'حساب الفواتير' : ''));

  const modal = document.getElementById('modalSupplierPaymentTarget');
  if (modal) modal.classList.remove('open');

  renderSupplierPaymentsTable();
  markUnsaved();
  showToast(`تم اختيار الخصم من: ${row.col5 || 'حساب الفواتير'}`);
};

function renderSupplierPaymentsTable() {
  const tbody = document.getElementById('supplierPaymentsBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items.supplier_payments || state.items.supplier_payments.length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="3">لا توجد بيانات مسجلة (<span onclick="addRow('supplier_payments')">+ أضف سطر</span>)</td>
      </tr>
    `;
    return;
  }

  const configuredSuppliers = getConfiguredSuppliers();

  state.items.supplier_payments.forEach((row, idx) => {
    const currentSupplier = (row.col1 || '').trim();

    let supplierOptionsHtml = `<option value="">-- اختر اسم المورد --</option>`;
    if (currentSupplier && !configuredSuppliers.includes(currentSupplier)) {
      supplierOptionsHtml += `<option value="${escapeHtml(currentSupplier)}" selected>${escapeHtml(currentSupplier)}</option>`;
    }
    configuredSuppliers.forEach(supp => {
      const isSelected = currentSupplier === supp ? 'selected' : '';
      supplierOptionsHtml += `<option value="${escapeHtml(supp)}" ${isSelected}>${escapeHtml(supp)}</option>`;
    });

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <select class="table-input" style="font-weight: 600; text-align: center;"
                onchange="handleSupplierPaymentNameChange(${idx}, this.value)">
          ${supplierOptionsHtml}
        </select>
      </td>
      <td style="width: 140px;">
        <input type="text" inputmode="decimal" class="table-input num" style="text-align: center;" 
               value="${row.amount1 > 0 ? formatMoney(row.amount1) : ''}" 
               placeholder="0:00"
               onfocus="this.select()"
               oninput="handleRowAmountInput('supplier_payments', ${idx}, 'amount1', this)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="width: 160px; text-align: center; white-space: nowrap;">
        <div style="display:inline-flex; align-items:center; justify-content:center; gap:6px;">
          ${renderSupplierPaymentTargetBadge(row, idx)}
          <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteRow('supplier_payments', ${idx})">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (state.isLocked) {
    setSheetLockedState(true);
  }
}
window.renderSupplierPaymentsTable = renderSupplierPaymentsTable;

window.getDailyJournalLiveExpenses = function() {
  const result = [];
  const pushCategory = (catKey, singularCat, sourceLabel) => {
    const list = (state.items && state.items[catKey]) || [];
    list.forEach((r, idx) => {
      const amt = parseMoney(r.amount1);
      if (amt > 0 || (r.col1 && String(r.col1).trim()) || (r.col3 && String(r.col3).trim())) {
        const mainCat = r.col2 || 'المصاريف التشغيلية';
        result.push({
          id: r.id || 0,
          sheet_date: state.date,
          day_name: state.dayName,
          category: singularCat,
          source_table: sourceLabel,
          main_category: mainCat,
          sub_category: r.col3 || '',
          payment_channel: r.col4 || '',
          description: r.col1 || '',
          amount: amt,
          expense_type: mainCat === 'المصاريف الثابتة' ? 'fixed' : 'operational',
          _order: idx
        });
      }
    });
  };
  pushCategory('internal_expenses', 'internal_expense', 'مصاريف داخلية');
  pushCategory('employee_advances', 'employee_advance', 'سحوبات موظفين');
  return {
    sheet_date: state.date,
    day_name: state.dayName,
    items: result
  };
};

// Render Cash Purchases Table with Payment Channel (مشتريات نقدية)
function renderCashPurchasesTable() {
  const tbody = document.getElementById('cashPurchasesBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items.cash_purchases || state.items.cash_purchases.length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="3">لا توجد بيانات مسجلة (<span onclick="addRow('cash_purchases')">+ أضف سطر</span>)</td>
      </tr>
    `;
    return;
  }

  const configuredChannels = getConfiguredPaymentChannels();

  state.items.cash_purchases.forEach((row, idx) => {
    const currentDesc = (row.col1 || '').trim();
    const currentPaymentSource = (row.col4 || '').trim();

    let paymentOptionsHtml = `<option value="">-- اختر جهة الدفع (إجباري *) --</option>`;
    if (currentPaymentSource && !configuredChannels.includes(currentPaymentSource)) {
      paymentOptionsHtml += `<option value="${escapeHtml(currentPaymentSource)}" selected>${escapeHtml(currentPaymentSource)}</option>`;
    }
    configuredChannels.forEach(ch => {
      const isSelected = currentPaymentSource === ch ? 'selected' : '';
      paymentOptionsHtml += `<option value="${escapeHtml(ch)}" ${isSelected}>${escapeHtml(ch)}</option>`;
    });

    const isChannelMissing = !currentPaymentSource && (row.amount1 > 0 || currentDesc);

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <input type="text" class="table-input" value="${escapeHtml(currentDesc)}" placeholder="بيان المشتريات"
               oninput="updateRowCol('cash_purchases', ${idx}, 'col1', this.value)">
      </td>
      <td style="width: 130px;">
        <input type="text" inputmode="decimal" class="table-input num" style="text-align: center;" 
               value="${row.amount1 > 0 ? formatMoney(row.amount1) : ''}" 
               placeholder="0:00"
               onfocus="this.select()"
               oninput="handleRowAmountInput('cash_purchases', ${idx}, 'amount1', this)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="width: 38px; text-align: center;">
        <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteRow('cash_purchases', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (state.isLocked) {
    setSheetLockedState(true);
  }
}
window.renderCashPurchasesTable = renderCashPurchasesTable;

// Render Standard 2-Column Table (Description & Amount)
function renderSimpleTable(categoryKey, tbodyId, placeholder) {
  const tbody = document.getElementById(tbodyId);
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items[categoryKey] || state.items[categoryKey].length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="3">لا توجد بيانات مسجلة (<span onclick="addRow('${categoryKey}')">+ أضف سطر</span>)</td>
      </tr>
    `;
    return;
  }

  state.items[categoryKey].forEach((row, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <input type="text" class="table-input" value="${escapeHtml(row.col1 || '')}" placeholder="${placeholder}"
               oninput="updateRowCol('${categoryKey}', ${idx}, 'col1', this.value)">
      </td>
      <td style="width: 130px;">
        <input type="text" inputmode="decimal" class="table-input num" value="${row.amount1 > 0 ? formatMoney(row.amount1) : ''}" placeholder="0:00"
               oninput="updateRowAmount('${categoryKey}', ${idx}, 'amount1', this.value)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="width: 38px; text-align: center;">
        <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteRow('${categoryKey}', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// Render Employee Sales Table (المبيعات اليومية للموظف)
function getConfiguredEmployeeRecords() {
  try {
    let source = Array.isArray((window as any).erpEmployeesPageRecords)
      ? (window as any).erpEmployeesPageRecords
      : null;
    if (!source) {
      const raw = localStorage.getItem(branchStorageKey('erp_employees_page_records_v1'));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) source = parsed;
      }
    }
    if (Array.isArray(source)) {
      return source.map(r => ({
        name: String(r?.name || '').trim(),
        employee_id: String(r?.employee_id || '').trim(),
        employment_status: String(r?.employment_status || '').trim() === 'منقطع عن العمل' ? 'منقطع عن العمل' : 'على رأس عمله'
      })).filter(r => r.name || r.employee_id);
    }
  } catch (e) {}
  return [];
}

// إرجاع الموظفين الذين على رأس عملهم فقط لجدول مبيعات الموظفين في دفتر اليومية
function getActiveEmployeeRecords() {
  try {
    if (Array.isArray((window as any).erpActiveEmployeeRecords)) {
      return (window as any).erpActiveEmployeeRecords
        .map((r: any) => ({
          name: String(r?.name || '').trim(),
          employee_id: String(r?.employee_id || '').trim(),
          employment_status: 'على رأس عمله'
        }))
        .filter((r: any) => r.name || r.employee_id);
    }

    // تحديث تلقائي من الخادم إذا لم تكن قائمة الموظفين النشطين محمّلة بالذاكرة بعد
    if (!(window as any).__fetchingEmployees) {
      (window as any).__fetchingEmployees = true;
      fetch('/api/modules/employees', { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(emps => {
          (window as any).__fetchingEmployees = false;
          if (Array.isArray(emps) && typeof (window as any).syncEmployeesPageToDailyDropdown === 'function') {
            (window as any).syncEmployeesPageToDailyDropdown(emps);
          }
        })
        .catch(() => {
          (window as any).__fetchingEmployees = false;
        });
    }

    const rawActive = localStorage.getItem(branchStorageKey('erp_active_employee_records_v1'));
    if (rawActive) {
      const parsed = JSON.parse(rawActive);
      if (Array.isArray(parsed)) {
        return parsed
          .map((r: any) => ({
            name: String(r?.name || '').trim(),
            employee_id: String(r?.employee_id || '').trim(),
            employment_status: 'على رأس عمله'
          }))
          .filter((r: any) => r.name || r.employee_id);
      }
    }

    return getConfiguredEmployeeRecords().filter(r => r.employment_status !== 'منقطع عن العمل');
  } catch (e) {}
  return [];
}

function onEmployeeSalesNameChange(idx, newName) {
  if (!state.items.employee_sales || !state.items.employee_sales[idx]) return;
  const row = state.items.employee_sales[idx];
  const trimmedName = String(newName || '').trim();

  if (trimmedName) {
    // 1. التحقق من عدم تكرار اسم الموظف في سطر آخر
    const isNameDuplicate = state.items.employee_sales.some((r, i) => i !== idx && String(r.col1 || '').trim() === trimmedName);
    if (isNameDuplicate) {
      alert(`⚠️ لا يُسمح بالتكرار:\nالموظف "${trimmedName}" مسجل مسبقاً في سطر آخر من مبيعات الموظفين!`);
      showToast(`الموظف "${trimmedName}" مضاف مسبقاً`);
      renderEmployeeSalesTable();
      return;
    }

    const records = getActiveEmployeeRecords();
    const match = records.find(r => r.name === trimmedName && r.employee_id) || getConfiguredEmployeeRecords().find(r => r.name === trimmedName && r.employee_id);
    if (match) {
      const matchedId = String(match.employee_id || '').trim();
      const isIdDuplicate = matchedId && state.items.employee_sales.some((r, i) => i !== idx && String(r.col2 || '').trim() === matchedId);
      if (isIdDuplicate) {
        alert(`⚠️ لا يُسمح بالتكرار:\nالرقم الوظيفي (${matchedId}) للموظف "${trimmedName}" مسجل مسبقاً في سطر آخر!`);
        showToast(`الرقم الوظيفي (${matchedId}) مسجل مسبقاً`);
        renderEmployeeSalesTable();
        return;
      }
      row.col2 = matchedId;
    }
  } else {
    row.col2 = '';
  }

  row.col1 = trimmedName;
  markUnsaved();
  renderEmployeeSalesTable();
}
window.onEmployeeSalesNameChange = onEmployeeSalesNameChange;

function onEmployeeSalesIdChange(idx, newId) {
  if (!state.items.employee_sales || !state.items.employee_sales[idx]) return;
  const row = state.items.employee_sales[idx];
  const trimmedId = String(newId || '').trim();

  if (trimmedId) {
    // 1. التحقق من عدم تكرار الرقم الوظيفي في سطر آخر
    const isIdDuplicate = state.items.employee_sales.some((r, i) => i !== idx && String(r.col2 || '').trim() === trimmedId);
    if (isIdDuplicate) {
      alert(`⚠️ لا يُسمح بالتكرار:\nالرقم الوظيفي "${trimmedId}" مسجل مسبقاً في سطر آخر من مبيعات الموظفين!`);
      showToast(`الرقم الوظيفي "${trimmedId}" مسجل مسبقاً`);
      renderEmployeeSalesTable();
      return;
    }

    const records = getActiveEmployeeRecords();
    const match = records.find(r => r.employee_id === trimmedId && r.name) || getConfiguredEmployeeRecords().find(r => r.employee_id === trimmedId && r.name);
    if (match) {
      const matchedName = String(match.name || '').trim();
      const isNameDuplicate = matchedName && state.items.employee_sales.some((r, i) => i !== idx && String(r.col1 || '').trim() === matchedName);
      if (isNameDuplicate) {
        alert(`⚠️ لا يُسمح بالتكرار:\nالموظف "${matchedName}" صاحب الرقم الوظيفي (${trimmedId}) مسجل مسبقاً في سطر آخر!`);
        showToast(`الموظف "${matchedName}" مسجل مسبقاً`);
        renderEmployeeSalesTable();
        return;
      }
      row.col1 = matchedName;
    }
    row.col2 = trimmedId;
  } else {
    row.col1 = '';
  }

  markUnsaved();
  renderEmployeeSalesTable();
}
window.onEmployeeSalesIdChange = onEmployeeSalesIdChange;

function renderEmployeeSalesTable() {
  const tbody = document.getElementById('employeeSalesBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items.employee_sales || state.items.employee_sales.length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="4" style="padding: 1.25rem;">لا توجد مبيعات موظفين مسجلة اليوم (<span onclick="addRow('employee_sales')">+ إضافة موظف</span>)</td>
      </tr>
    `;
    return;
  }

  // إظهار الموظفين الذين على رأس عملهم فقط في قوائم جدول مبيعات الموظفين
  const records = getActiveEmployeeRecords();
  const namesList: string[] = [];
  const seenNames = new Set<string>();
  records.forEach(r => {
    if (r.name && !seenNames.has(r.name)) {
      seenNames.add(r.name);
      namesList.push(r.name);
    }
  });

  const idsList: string[] = [];
  const seenIds = new Set<string>();
  records.forEach(r => {
    if (r.employee_id && !seenIds.has(r.employee_id)) {
      seenIds.add(r.employee_id);
      idsList.push(r.employee_id);
    }
  });

  state.items.employee_sales.forEach((row, idx) => {
    const currentName = String(row.col1 || '').trim();
    const currentId = String(row.col2 || '').trim();

    // فحص ما إذا كان السطر مكرراً مع أي سطر آخر في الجدول
    const isNameDuplicate = currentName && state.items.employee_sales.some((r, i) => i !== idx && String(r.col1 || '').trim() === currentName);
    const isIdDuplicate = currentId && state.items.employee_sales.some((r, i) => i !== idx && String(r.col2 || '').trim() === currentId);
    const isRowDuplicate = isNameDuplicate || isIdDuplicate;

    // مجموعات الأسماء والأرقام الوظيفية المستخدمة في أسطر أخرى لتعطيلها بالقائمة المنسدلة
    const otherUsedNames = new Set(
      state.items.employee_sales
        .filter((_, i) => i !== idx)
        .map(r => String(r.col1 || '').trim())
        .filter(Boolean)
    );
    const otherUsedIds = new Set(
      state.items.employee_sales
        .filter((_, i) => i !== idx)
        .map(r => String(r.col2 || '').trim())
        .filter(Boolean)
    );

    let nameOptionsHtml = `<option value="">-- اختر اسم الموظف --</option>`;
    if (currentName && !namesList.includes(currentName)) {
      nameOptionsHtml += `<option value="${escapeHtml(currentName)}" selected>${escapeHtml(currentName)}</option>`;
    }
    namesList.forEach(n => {
      const isSelected = currentName === n;
      const isUsedElsewhere = otherUsedNames.has(n);
      if (isSelected) {
        nameOptionsHtml += `<option value="${escapeHtml(n)}" selected>${escapeHtml(n)}</option>`;
      } else if (isUsedElsewhere) {
        nameOptionsHtml += `<option value="${escapeHtml(n)}" disabled style="color: #94a3b8; background: #f8fafc;">${escapeHtml(n)} (محدد بسطر آخر ⛔)</option>`;
      } else {
        nameOptionsHtml += `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`;
      }
    });

    let idOptionsHtml = `<option value="">-- اختر الرقم الوظيفي --</option>`;
    if (currentId && !idsList.includes(currentId)) {
      idOptionsHtml += `<option value="${escapeHtml(currentId)}" selected>${escapeHtml(currentId)}</option>`;
    }
    idsList.forEach(empId => {
      const isSelected = currentId === empId;
      const isUsedElsewhere = otherUsedIds.has(empId);
      if (isSelected) {
        idOptionsHtml += `<option value="${escapeHtml(empId)}" selected>${escapeHtml(empId)}</option>`;
      } else if (isUsedElsewhere) {
        idOptionsHtml += `<option value="${escapeHtml(empId)}" disabled style="color: #94a3b8; background: #f8fafc;">${escapeHtml(empId)} (محدد بسطر آخر ⛔)</option>`;
      } else {
        idOptionsHtml += `<option value="${escapeHtml(empId)}">${escapeHtml(empId)}</option>`;
      }
    });

    const tr = document.createElement('tr');
    if (isRowDuplicate) {
      tr.style.background = '#fef2f2';
      tr.style.border = '2px solid #ef4444';
      tr.title = '⚠️ تنبيه: هذا الموظف مكرر في أكثر من سطر!';
    }
    tr.innerHTML = `
      <td>
        <select class="table-input" style="font-weight: 600; text-align: center; ${isNameDuplicate ? 'border-color: #ef4444; background: #fff1f2;' : ''}"
                onchange="onEmployeeSalesNameChange(${idx}, this.value)">
          ${nameOptionsHtml}
        </select>
      </td>
      <td>
        <select class="table-input" style="font-weight: 600; text-align: center; ${isIdDuplicate ? 'border-color: #ef4444; background: #fff1f2;' : ''}"
                onchange="onEmployeeSalesIdChange(${idx}, this.value)">
          ${idOptionsHtml}
        </select>
      </td>
      <td>
        <input type="text" inputmode="decimal" class="table-input num" style="text-align: center;" value="${row.amount1 > 0 ? formatMoney(row.amount1) : ''}" placeholder="0:00"
               oninput="updateRowAmount('employee_sales', ${idx}, 'amount1', this.value)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="width: 38px; text-align: center;">
        <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteRow('employee_sales', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (state.isLocked) {
    setSheetLockedState(true);
  }
}
window.renderEmployeeSalesTable = renderEmployeeSalesTable;

// Render Merchant Dispatches (سند اخراج بضاعة/فروع)
function renderMerchantDispatchesTable() {
  const tbody = document.getElementById('merchantDispatchesBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items.merchant_dispatches || state.items.merchant_dispatches.length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="8" style="padding: 1.25rem;">لا توجد بضاعة مخرجة أو محولة اليوم (<span onclick="addRow('merchant_dispatches')">+ إضافة صنف / سطر</span>)</td>
      </tr>
    `;
    return;
  }

  state.items.merchant_dispatches.forEach((row, idx) => {
    const tr = document.createElement('tr');
    const total = (parseFloat(row.amount1) || 0) * (parseFloat(row.amount2) || 0);

    tr.innerHTML = `
      <td>
        <input type="text" class="table-input" value="${escapeHtml(row.col1 || '')}" placeholder="رقم الموديل"
               oninput="updateRowCol('merchant_dispatches', ${idx}, 'col1', this.value)">
      </td>
      <td>
        <input type="text" class="table-input" value="${escapeHtml(row.col2 || '')}" placeholder="الصنف"
               oninput="updateRowCol('merchant_dispatches', ${idx}, 'col2', this.value)">
      </td>
      <td>
        <input type="text" class="table-input" value="${escapeHtml(row.col3 || '')}" placeholder="الماركة"
               oninput="updateRowCol('merchant_dispatches', ${idx}, 'col3', this.value)">
      </td>
      <td>
        <input type="number" step="any" class="table-input num" value="${row.amount1 > 0 ? row.amount1 : ''}" placeholder="الكمية"
               oninput="updateRowAmount('merchant_dispatches', ${idx}, 'amount1', this.value)">
      </td>
      <td>
        <input type="text" class="table-input" value="${escapeHtml(row.col4 || '')}" placeholder="التاجر / الفرع / العميل"
               oninput="updateRowCol('merchant_dispatches', ${idx}, 'col4', this.value)">
      </td>
      <td>
        <input type="text" inputmode="decimal" class="table-input num" value="${row.amount2 > 0 ? formatMoney(row.amount2) : ''}" placeholder="0:00"
               oninput="updateRowAmount('merchant_dispatches', ${idx}, 'amount2', this.value)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="font-weight: 700; text-align: center; direction: ltr;">
        ${formatMoney(total)}
      </td>
      <td style="width: 38px; text-align: center;">
        <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteRow('merchant_dispatches', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// Render Extra Revenues Table
function renderExtraRevenuesTable() {
  const tbody = document.getElementById('extraRevenuesBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items.extra_revenues || state.items.extra_revenues.length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="4">لا توجد إيرادات إضافية (<span onclick="addRow('extra_revenues')">+ أضف سطر</span>)</td>
      </tr>
    `;
    return;
  }

  state.items.extra_revenues.forEach((row, idx) => {
    const debitVal = parseFloat(row.amount2) || 0;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <input type="text" class="table-input" value="${escapeHtml(row.col1 || '')}" placeholder="نوع الإيراد / البيان (مثلاً: فرق توصيل)"
               oninput="updateRowCol('extra_revenues', ${idx}, 'col1', this.value)">
      </td>
      <td style="width: 115px;">
        <input type="text" inputmode="decimal" class="table-input num" value="${row.amount1 > 0 ? formatMoney(row.amount1) : ''}" placeholder="0:00"
               style="color: #059669; font-weight: 700;"
               oninput="updateRowAmount('extra_revenues', ${idx}, 'amount1', this.value)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="width: 115px;">
        <input type="text" inputmode="decimal" class="table-input num" value="${debitVal > 0 ? formatMoney(debitVal) : ''}" placeholder="0:00"
               style="color: #dc2626; font-weight: 700;${debitVal > 0 ? ' border-color: #fca5a5; background: #fef2f2;' : ''}"
               oninput="updateRowAmount('extra_revenues', ${idx}, 'amount2', this.value)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="width: 38px; text-align: center;">
        <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteRow('extra_revenues', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// Render Revenue Expenses Table
function renderRevenueExpensesTable() {
  const tbody = document.getElementById('revenueExpensesBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items.revenue_expenses || state.items.revenue_expenses.length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="3">لا توجد مصروفات إيرادات (<span onclick="addRow('revenue_expenses')">+ أضف سطر</span>)</td>
      </tr>
    `;
    return;
  }

  state.items.revenue_expenses.forEach((row, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <input type="text" class="table-input" value="${escapeHtml(row.col1 || '')}" placeholder="بيان مصروف الإيرادات"
               oninput="updateRowCol('revenue_expenses', ${idx}, 'col1', this.value)">
      </td>
      <td style="width: 130px;">
        <input type="text" inputmode="decimal" class="table-input num" value="${row.amount1 > 0 ? formatMoney(row.amount1) : ''}" placeholder="0:00"
               oninput="updateRowAmount('revenue_expenses', ${idx}, 'amount1', this.value)"
               onblur="this.value = parseMoney(this.value) > 0 ? formatMoney(parseMoney(this.value)) : ''">
      </td>
      <td style="width: 38px; text-align: center;">
        <button type="button" class="btn-del-row" title="حذف السطر" onclick="deleteRow('revenue_expenses', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// Render Daily Notes Table (الملاحظات اليومية المرقمة تسلسلياً)
function renderDailyNotesTable() {
  const tbody = document.getElementById('dailyNotesBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!state.items.daily_notes || state.items.daily_notes.length === 0) {
    tbody.innerHTML = `
      <tr class="empty-row-placeholder">
        <td colspan="3" style="padding: 1.1rem; text-align: center; color: #854d0e;">
          لا توجد ملاحظات مسجلة اليوم (<span onclick="addRow('daily_notes')" style="color: #b45309; cursor: pointer; text-decoration: underline; font-weight: 700;">+ أضف ملاحظة</span>)
        </td>
      </tr>
    `;
    return;
  }

  state.items.daily_notes.forEach((row, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="width: 75px; text-align: center; font-weight: 800; color: #854d0e; background: #fefce8; font-size: 0.85rem;">
        #${idx + 1}
      </td>
      <td>
        <input type="text" class="table-input" value="${escapeHtml(row.col1 || '')}" placeholder="اكتب نص الملاحظة هنا..."
               oninput="updateRowCol('daily_notes', ${idx}, 'col1', this.value)">
      </td>
      <td style="width: 45px; text-align: center;">
        <button type="button" class="btn-del-row" title="حذف الملاحظة" onclick="deleteRow('daily_notes', ${idx})">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// Helper: Add / Delete Rows
window.addRow = function(categoryKey) {
  if (!state.items[categoryKey]) state.items[categoryKey] = [];
  if (categoryKey === 'employee_sales') {
    // 1. التحقق من وجود سطر فارغ غير مكتمل أولاً
    const hasEmptyRow = state.items.employee_sales.some(r => !String(r.col1 || '').trim() && !String(r.col2 || '').trim());
    if (hasEmptyRow) {
      showToast('يرجى اختيار الموظف في السطر الفارغ الحالي أولاً');
      return;
    }
    // 2. التحقق مما إذا تمت إضافة جميع الموظفين الذين على رأس عملهم
    const records = getActiveEmployeeRecords();
    const currentFilledCount = state.items.employee_sales.filter(r => String(r.col1 || '').trim() || String(r.col2 || '').trim()).length;
    if (records.length > 0 && currentFilledCount >= records.length) {
      alert('⚠️ تنبيه: تمت إضافة جميع الموظفين الذين على رأس عملهم بالفعل، ولا يُسمح بتكرار نفس الموظف في أكثر من سطر.');
      showToast('جميع الموظفين على رأس عملهم مضافون بالفعل');
      return;
    }
  }
  if (categoryKey === 'bank_deposits') {
    state.items[categoryKey].push({ col1: '', col2: state.date || '', col3: '', col4: '', col5: '', amount1: 0, amount2: 0 });
  } else {
    state.items[categoryKey].push({ col1: '', col2: '', col3: '', col4: '', col5: '', amount1: 0, amount2: 0 });
  }
  renderUI();
  recalculateAll();
  markUnsaved();
};

window.deleteRow = function(categoryKey, idx) {
  state.items[categoryKey].splice(idx, 1);
  renderUI();
  recalculateAll();
  markUnsaved();
};

window.updateRowCol = function(categoryKey, idx, colKey, val) {
  if (state.items[categoryKey][idx]) {
    state.items[categoryKey][idx][colKey] = val;
    if (categoryKey === 'internal_expenses' && colKey === 'col4') {
      recalculateAll();
    }
    markUnsaved();
  }
};

window.updateRowAmount = function(categoryKey, idx, amountKey, val) {
  if (state.items[categoryKey] && state.items[categoryKey][idx]) {
    state.items[categoryKey][idx][amountKey] = parseMoney(val);
    recalculateAll();
    // If merchant dispatches, update the total cell directly without stealing input focus
    if (categoryKey === 'merchant_dispatches') {
      const tbody = document.getElementById('merchantDispatchesBody');
      if (tbody && tbody.children[idx]) {
        const totalCell = tbody.children[idx].children[6];
        if (totalCell) {
          const tot = (parseFloat(state.items[categoryKey][idx].amount1) || 0) * (parseFloat(state.items[categoryKey][idx].amount2) || 0);
          totalCell.textContent = formatMoney(tot);
        }
      }
    }
    markUnsaved();
  }
};

// KPI Mode Toggle (اليوم الحالي / تراكمي السنة)
function setKpiMode(mode) {
  state.kpiMode = mode;
  const btnDaily = document.getElementById('btnKpiDaily');
  const btnCum = document.getElementById('btnKpiCumulative');
  const hint = document.getElementById('kpiModeHint');

  if (mode === 'cumulative') {
    if (btnDaily) {
      btnDaily.style.background = 'transparent';
      btnDaily.style.color = '#475569';
    }
    if (btnCum) {
      btnCum.style.background = '#1e3a5f';
      btnCum.style.color = '#fff';
    }
    if (hint) hint.textContent = 'معروض حالياً: أرقام تراكمية للسنة (حتى تاريخ اليومية)';
  } else {
    if (btnDaily) {
      btnDaily.style.background = '#1e3a5f';
      btnDaily.style.color = '#fff';
    }
    if (btnCum) {
      btnCum.style.background = 'transparent';
      btnCum.style.color = '#475569';
    }
    if (hint) hint.textContent = 'معروض حالياً: أرقام اليوم المحدد';
  }
  recalculateAll();
}
window.setKpiMode = setKpiMode;

// Calculate all Totals and KPIs
// تحديث إنذار تطابق إجمالي المبيعات مع مجموع مبيعات الموظفين
function updateSalesMismatchAlert(totalSales: number, sumEmployeeSales: number) {
  const diff = Math.round(Math.abs(totalSales - sumEmployeeSales) * 100) / 100;
  const isMismatch = diff > 0.01 && (totalSales > 0 || sumEmployeeSales > 0);
  const isMatch = diff <= 0.01 && (totalSales > 0 || sumEmployeeSales > 0);

  const banner = document.getElementById('salesMismatchBanner');
  const bannerText = document.getElementById('salesMismatchText');
  const footerAlert = document.getElementById('employeeSalesMismatchAlert');
  const channelAlert = document.getElementById('salesChannelMismatchAlert');
  const sumEmpSalesEl = document.getElementById('sumEmployeeSales');
  const totalSalesEl = document.getElementById('totalSalesVal');

  if (isMismatch) {
    if (banner) {
      banner.style.display = 'block';
      if (bannerText) {
        bannerText.innerHTML = `⚠️ <b>إنذار عدم تطابق المبيعات:</b> إجمالي مبيعات القنوات (<b>${formatMoney(totalSales)}</b>) غير مطابق لمجموع سطر إجمالي مبيعات الموظفين (<b>${formatMoney(sumEmployeeSales)}</b>). <span style="background: #fee2e2; padding: 2px 8px; border-radius: 4px; border: 1px solid #f87171; margin-right: 6px; display: inline-block;">الفارق: ${formatMoney(diff)}</span>`;
      }
    }
    if (footerAlert) {
      footerAlert.style.display = 'inline-flex';
      footerAlert.style.background = '#fef2f2';
      footerAlert.style.border = '1.5px solid #ef4444';
      footerAlert.style.color = '#b91c1c';
      footerAlert.innerHTML = `⚠️ غير مطابق لإجمالي المبيعات (${formatMoney(totalSales)}) — فارق: ${formatMoney(diff)}`;
    }
    if (channelAlert) {
      channelAlert.style.display = 'block';
      channelAlert.style.background = '#fef2f2';
      channelAlert.style.border = '1px solid #ef4444';
      channelAlert.style.color = '#b91c1c';
      channelAlert.innerHTML = `⚠️ غير مطابق لمبيعات الموظفين (${formatMoney(sumEmployeeSales)}) بفارق: ${formatMoney(diff)}`;
    }
    if (sumEmpSalesEl) {
      sumEmpSalesEl.style.color = '#dc2626';
    }
    if (totalSalesEl) {
      totalSalesEl.style.color = '#dc2626';
    }
  } else if (isMatch) {
    if (banner) banner.style.display = 'none';
    if (footerAlert) {
      footerAlert.style.display = 'inline-flex';
      footerAlert.style.background = '#ecfdf5';
      footerAlert.style.border = '1px solid #10b981';
      footerAlert.style.color = '#047857';
      footerAlert.innerHTML = `✅ متطابق تماماً مع إجمالي المبيعات (${formatMoney(totalSales)})`;
    }
    if (channelAlert) {
      channelAlert.style.display = 'block';
      channelAlert.style.background = '#ecfdf5';
      channelAlert.style.border = '1px solid #10b981';
      channelAlert.style.color = '#047857';
      channelAlert.innerHTML = `✅ متطابق مع مبيعات الموظفين`;
    }
    if (sumEmpSalesEl) {
      sumEmpSalesEl.style.color = '#0f766e';
    }
    if (totalSalesEl) {
      totalSalesEl.style.color = '#2563eb';
    }
  } else {
    // كلاهما صفر (أو فارغ)
    if (banner) banner.style.display = 'none';
    if (footerAlert) footerAlert.style.display = 'none';
    if (channelAlert) channelAlert.style.display = 'none';
    if (sumEmpSalesEl) {
      sumEmpSalesEl.style.color = '#0f766e';
    }
    if (totalSalesEl) {
      totalSalesEl.style.color = '#2563eb';
    }
  }
}

function recalculateAll() {
  // 1. Sales Total
  const totalSales = (state.sales.cash || 0) +
                     (state.sales.delivery || 0) +
                     (state.sales.visa || 0) +
                     (state.sales.ittihad || 0) +
                     (state.sales.ittihad_qr || 0) +
                     (state.sales.cliq || 0) +
                     (state.sales.other || 0);

  setText('totalSalesVal', formatMoney(totalSales));

  // Cumulative vs Daily stats
  const isCumulative = state.kpiMode === 'cumulative';
  const cumSales = (state.cum_stats && state.cum_stats.cum_sales) || totalSales;
  const cumItems = (state.cum_stats && state.cum_stats.cum_items) || (state.sales.items_count || 0);
  const yearSales = (state.cum_stats && state.cum_stats.year_sales) || cumSales;
  const yearItems = (state.cum_stats && state.cum_stats.year_items) || cumItems;
  const dailyItems = state.sales.items_count || 0;

  // KPI 1: إجمالي المبيعات
  const salesTitleEl = document.querySelector('.kpi-card.sales .kpi-title');
  const salesSubEl = document.querySelector('.kpi-card.sales .kpi-subtitle');
  if (isCumulative) {
    if (salesTitleEl) salesTitleEl.textContent = 'إجمالي المبيعات (تراكمي)';
    setText('kpiTotalSales', formatMoney(cumSales));
    if (salesSubEl) salesSubEl.textContent = `مبيعات اليوم: ${formatMoney(totalSales)} | إجمالي السنة: ${formatMoney(yearSales)}`;
  } else {
    if (salesTitleEl) salesTitleEl.textContent = 'إجمالي المبيعات (اليومي)';
    setText('kpiTotalSales', formatMoney(totalSales));
    if (salesSubEl) salesSubEl.textContent = `تراكمي حتى اليوم: ${formatMoney(cumSales)} | إجمالي السنة: ${formatMoney(yearSales)}`;
  }

  // KPI 2: عدد القطع المباعة
  const itemsTitleEl = document.querySelector('#kpiItemsCard .kpi-title');
  const itemsCountEl = document.getElementById('kpiItemsCount');
  const itemsSubEl = document.getElementById('kpiItemsSub');
  if (isCumulative) {
    if (itemsTitleEl) itemsTitleEl.textContent = '📦 القطع المباعة (تراكمي)';
    if (itemsCountEl) itemsCountEl.textContent = Number(cumItems).toLocaleString();
    if (itemsSubEl) itemsSubEl.textContent = `مبيعات اليوم: ${dailyItems.toLocaleString()} قطعة | إجمالي السنة: ${yearItems.toLocaleString()} قطعة`;
  } else {
    if (itemsTitleEl) itemsTitleEl.textContent = '📦 القطع المباعة (اليومي)';
    if (itemsCountEl) itemsCountEl.textContent = Number(dailyItems).toLocaleString();
    if (itemsSubEl) itemsSubEl.textContent = `تراكمي حتى اليوم: ${cumItems.toLocaleString()} قطعة | إجمالي السنة: ${yearItems.toLocaleString()} قطعة`;
  }

  // 2. Deposits Total (من جدول الإيداعات البنكية الديناميكي)
  const totalDeposits = sumCategory('bank_deposits', 'amount1');
  setText('totalDepositsVal', formatMoney(totalDeposits));
  setText('kpiTotalDeposits', formatMoney(totalDeposits));

  // Remaining after deposits
  const remainingSales = totalSales - totalDeposits;
  setText('remainingVal', formatMoney(remainingSales));

  // 3. Category Sums
  const sumInternalExpenses = sumCategory('internal_expenses', 'amount1');
  const sumEmployeeAdvances = sumCategory('employee_advances', 'amount1');
  const sumSupplierPayments = sumCategory('supplier_payments', 'amount1');
  const sumCashPurchases = sumCategory('cash_purchases', 'amount1');
  const sumExtraRevenuesCredit = sumCategory('extra_revenues', 'amount1');
  const sumExtraRevenuesDebit = sumCategory('extra_revenues', 'amount2');
  const sumExtraRevenues = Math.round((sumExtraRevenuesCredit - sumExtraRevenuesDebit) * 100) / 100;
  const sumRevenueExpenses = sumCategory('revenue_expenses', 'amount1');

  // Merchant dispatches total
  let sumDispatchesTotal = 0;
  state.items.merchant_dispatches.forEach(r => {
    sumDispatchesTotal += (parseFloat(r.amount1) || 0) * (parseFloat(r.amount2) || 0);
  });

  // Footers
  setText('sumInternalExpenses', formatMoney(sumInternalExpenses));
  setText('sumEmployeeAdvances', formatMoney(sumEmployeeAdvances));
  setText('sumSupplierPayments', formatMoney(sumSupplierPayments));
  setText('sumCashPurchases', formatMoney(sumCashPurchases));
  setText('sumExtraRevenues', formatMoney(sumExtraRevenues));
  setText('sumRevenueExpenses', formatMoney(sumRevenueExpenses));
  setText('sumMerchantDispatches', formatMoney(sumDispatchesTotal));
  const sumEmployeeSales = sumCategory('employee_sales', 'amount1');
  setText('sumEmployeeSales', formatMoney(sumEmployeeSales));
  updateSalesMismatchAlert(totalSales, sumEmployeeSales);

  // KPIs
  const totalExpenses = sumInternalExpenses;
  setText('kpiExpenses', formatMoney(totalExpenses));
  setText('kpiCashPurchases', formatMoney(sumCashPurchases));

  setText('kpiEmployeeAdvances', formatMoney(sumEmployeeAdvances));
  setText('kpiSupplierPayments', formatMoney(sumSupplierPayments));

  // إيرادات أخرى KPI (اليوم الحالي صافي دائن - مدين + التراكمي مع الرصيد الافتتاحي في الإعدادات)
  const sumExtraEl = document.getElementById('sumExtraRevenues');
  if (sumExtraEl) {
    sumExtraEl.style.color = sumExtraRevenues < 0 ? '#dc2626' : '';
  }
  setText('kpiExtraRevenues', formatMoney(sumExtraRevenues));
  const totalExtraRevenues = Math.round(((state.priorExtraRevenues || 0) + (state.extraRevOpeningBalance || 0) + sumExtraRevenues) * 100) / 100;
  setText('kpiTotalExtraRevenues', formatMoney(totalExtraRevenues));

  // 1. معادلة الصندوق الحالي لليوم:
  // يخصم من المصاريف الداخلية وسحوبات الموظفين ما كانت جهة الدفع فيه "صندوق" أو غير محددة
  const sumCashInternalExpenses = (state.items.internal_expenses || []).reduce((acc, r) => {
    const paySource = String(r.col4 || '').trim();
    if (!paySource || paySource.includes('صندوق') || paySource.includes('نقدا') || paySource.includes('نقد')) {
      return acc + (parseFloat(r.amount1) || 0);
    }
    return acc;
  }, 0);

  const sumCashEmployeeAdvances = (state.items.employee_advances || []).reduce((acc, r) => {
    const paySource = String(r.col4 || '').trim();
    if (!paySource || paySource.includes('صندوق') || paySource.includes('نقدا') || paySource.includes('نقد')) {
      return acc + (parseFloat(r.amount1) || 0);
    }
    return acc;
  }, 0);

  const sumCashSupplierPayments = (state.items.supplier_payments || []).reduce((acc, r) => {
    const paySource = String(r.col4 || '').trim();
    if (!paySource || paySource.includes('صندوق') || paySource.includes('نقدا') || paySource.includes('نقد')) {
      return acc + (parseFloat(r.amount1) || 0);
    }
    return acc;
  }, 0);

  const sumCashFromPurchases = (state.items.cash_purchases || []).reduce((acc, r) => {
    const paySource = String(r.col4 || '').trim();
    if ((paySource.includes('صندوق') || paySource.includes('نقدا') || paySource.includes('نقد')) || !paySource) {
      return acc + (parseFloat(r.amount1) || 0);
    }
    return acc;
  }, 0);

  const salesCash = state.sales.cash || 0;
  const salesDelivery = state.sales.delivery || 0;
  const netCashRemaining = (salesCash + salesDelivery) - (sumCashInternalExpenses + sumCashEmployeeAdvances + sumCashSupplierPayments + sumCashFromPurchases + sumExtraRevenuesCredit);

  setText('kpiNetCash', formatMoney(netCashRemaining));
  const kpiNetCard = document.getElementById('kpiNetCashCard');
  if (kpiNetCard) {
    if (netCashRemaining >= 0) {
      kpiNetCard.style.borderRightColor = '#10b981';
    } else {
      kpiNetCard.style.borderRightColor = '#ef4444';
    }
  }

  // 2. إجمالي الصندوق التراكمي + عهدة الكاش الحالية:
  // الصافي الخام للصندوق قبل فصل عهدة الكاش:
  const rawTotalCashInSafe = Math.round(((state.priorUndepositedCash || 0) + (state.cashOpeningBalance || 0) + (netCashRemaining - totalDeposits)) * 100) / 100;
  const openingCashCustody = Math.max(0, Math.round((state.cashCustodyOpening || 0) * 100) / 100);

  let usedFromCustody = 0;
  let currentCashCustody = openingCashCustody;
  let totalCashInSafe = rawTotalCashInSafe;

  if (openingCashCustody > 0 && rawTotalCashInSafe < 0) {
    usedFromCustody = Math.min(openingCashCustody, Math.abs(rawTotalCashInSafe));
    currentCashCustody = Math.round((openingCashCustody - usedFromCustody) * 100) / 100;
    totalCashInSafe = Math.round((rawTotalCashInSafe + usedFromCustody) * 100) / 100;
    if (Math.abs(totalCashInSafe) < 0.005) totalCashInSafe = 0;
  }

  setText('kpiCurrentCashCustody', formatMoney(currentCashCustody));
  const kpiCashCustodySub = document.getElementById('kpiCashCustodySub');
  if (kpiCashCustodySub) {
    if (openingCashCustody <= 0) {
      kpiCashCustodySub.textContent = '';
      kpiCashCustodySub.classList.remove('kpi-sub-visible');
      kpiCashCustodySub.style.color = '';
    } else if (usedFromCustody > 0) {
      kpiCashCustodySub.textContent = `مستخدم: ${formatMoney(usedFromCustody)} من ${formatMoney(openingCashCustody)}`;
      kpiCashCustodySub.classList.add('kpi-sub-visible');
      kpiCashCustodySub.style.color = currentCashCustody <= 0 ? '#b91c1c' : '#b45309';
    } else {
      kpiCashCustodySub.textContent = `الافتتاحي: ${formatMoney(openingCashCustody)}`;
      kpiCashCustodySub.classList.add('kpi-sub-visible');
      kpiCashCustodySub.style.color = '#0369a1';
    }
  }
  const kpiCashCustodyCard = document.getElementById('kpiCashCustodyCard');
  const kpiCashCustodyValEl = document.getElementById('kpiCurrentCashCustody');
  if (kpiCashCustodyCard) {
    if (openingCashCustody > 0 && currentCashCustody <= 0) {
      kpiCashCustodyCard.style.borderRightColor = '#ef4444';
      kpiCashCustodyCard.style.background = '#fef2f2';
      if (kpiCashCustodyValEl) kpiCashCustodyValEl.style.color = '#b91c1c';
    } else if (usedFromCustody > 0) {
      kpiCashCustodyCard.style.borderRightColor = '#d97706';
      kpiCashCustodyCard.style.background = '#fffbeb';
      if (kpiCashCustodyValEl) kpiCashCustodyValEl.style.color = '#b45309';
    } else {
      kpiCashCustodyCard.style.borderRightColor = '#0284c7';
      kpiCashCustodyCard.style.background = '#f0f9ff';
      if (kpiCashCustodyValEl) kpiCashCustodyValEl.style.color = '#0369a1';
    }
  }

  setText('kpiTotalCashInSafe', formatMoney(totalCashInSafe));
  const kpiTotalSafeSub = document.getElementById('kpiTotalCashInSafeSub');
  if (kpiTotalSafeSub) {
    if (usedFromCustody > 0) {
      kpiTotalSafeSub.textContent = `مغطّى من العهدة: ${formatMoney(usedFromCustody)} (صافي: ${formatMoney(rawTotalCashInSafe)})`;
      kpiTotalSafeSub.classList.add('kpi-sub-visible');
      kpiTotalSafeSub.style.color = '#b45309';
    } else {
      kpiTotalSafeSub.textContent = 'المتبقي التراكمي الفعلي في الصندوق';
      kpiTotalSafeSub.classList.remove('kpi-sub-visible');
      kpiTotalSafeSub.style.color = '';
    }
  }
  const kpiTotalSafeCard = document.getElementById('kpiTotalSafeCard');
  const kpiTotalSafeValEl = document.getElementById('kpiTotalCashInSafe');
  if (kpiTotalSafeCard) {
    if (totalCashInSafe < 0) {
      kpiTotalSafeCard.style.borderRightColor = '#ef4444';
      kpiTotalSafeCard.style.background = '#fef2f2';
      if (kpiTotalSafeValEl) kpiTotalSafeValEl.style.color = '#b91c1c';
    } else if (usedFromCustody > 0) {
      kpiTotalSafeCard.style.borderRightColor = '#d97706';
      kpiTotalSafeCard.style.background = '#fffbeb';
      if (kpiTotalSafeValEl) kpiTotalSafeValEl.style.color = '#b45309';
    } else {
      kpiTotalSafeCard.style.borderRightColor = '#059669';
      kpiTotalSafeCard.style.background = '';
      if (kpiTotalSafeValEl) kpiTotalSafeValEl.style.color = '';
    }
  }
}

function parseMoney(val) {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  let str = String(val).trim();
  const arabicDigits = ['٠','١','٢','٣','٤','٥','٦','٧','٨','٩'];
  for (let i = 0; i < 10; i++) {
    str = str.split(arabicDigits[i]).join(String(i));
  }
  const persianDigits = ['۰','۱','۲','۳','۴','۵','۶','۷','۸','۹'];
  for (let i = 0; i < 10; i++) {
    str = str.split(persianDigits[i]).join(String(i));
  }
  str = str.replace(/,/g, '').replace(/،/g, '').replace(':', '.').trim();
  const n = parseFloat(str);
  return isNaN(n) ? 0 : n;
}

function sumCategory(cat, key) {
  let s = 0;
  if (state.items[cat]) {
    for (const item of state.items[cat]) {
      s += parseMoney(item[key]);
    }
  }
  return s;
}

function formatMoney(num) {
  const n = parseFloat(num) || 0;
  const parts = (Math.round(n * 100) / 100).toFixed(2).split('.');
  const integerPart = Math.abs(Number(parts[0])).toLocaleString('en-US');
  const sign = n < 0 ? '-' : '';
  return sign + integerPart + ':' + parts[1];
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Unsaved changes badge indicator (بدون أي حفظ تلقائي في الخلفية)
function markUnsaved() {
  const statusEl = document.getElementById('autoSaveBadge');
  if (statusEl) {
    statusEl.textContent = 'تعديلات غير محفوظة (اضغط حفظ اليومية)';
    statusEl.style.color = '#d97706';
  }
}

async function saveSheet(isManual = true) {
  const restrictionReason = getDailyEditRestrictionReason();
  if (restrictionReason) {
    showToast(restrictionReason);
    return false;
  }
  // 1. التحقق الصارم من عدم تكرار اسم الموظف أو الرقم الوظيفي في أكثر من سطر
  const empSalesList = state.items.employee_sales || [];
  const seenEmpNamesForSave = new Set<string>();
  const seenEmpIdsForSave = new Set<string>();
  for (let i = 0; i < empSalesList.length; i++) {
    const eName = String(empSalesList[i].col1 || '').trim();
    const eId = String(empSalesList[i].col2 || '').trim();
    if (eName) {
      if (seenEmpNamesForSave.has(eName)) {
        alert(`⚠️ لا يمكن الحفظ لوجود تكرار:\nالموظف "${eName}" مكرر في أكثر من سطر في مبيعات الموظفين!\nيرجى حذف أو تعديل السطر المكرر قبل حفظ اليومية.`);
        showToast(`تكرار في مبيعات الموظفين: ${eName}`);
        return false;
      }
      seenEmpNamesForSave.add(eName);
    }
    if (eId) {
      if (seenEmpIdsForSave.has(eId)) {
        alert(`⚠️ لا يمكن الحفظ لوجود تكرار:\nالرقم الوظيفي "${eId}" مكرر في أكثر من سطر في مبيعات الموظفين!\nيرجى حذف أو تعديل السطر المكرر قبل حفظ اليومية.`);
        showToast(`تكرار في الرقم الوظيفي: ${eId}`);
        return false;
      }
      seenEmpIdsForSave.add(eId);
    }
  }

  // التحقق من تطابق إجمالي المبيعات مع مجموع سطر إجمالي المبيعات للموظفين
  const totalSalesForCheck = (state.sales.cash || 0) +
                             (state.sales.delivery || 0) +
                             (state.sales.visa || 0) +
                             (state.sales.ittihad || 0) +
                             (state.sales.ittihad_qr || 0) +
                             (state.sales.cliq || 0) +
                             (state.sales.other || 0);
  const sumEmpSalesForCheck = sumCategory('employee_sales', 'amount1');
  const salesDiff = Math.round(Math.abs(totalSalesForCheck - sumEmpSalesForCheck) * 100) / 100;
  if (isManual && salesDiff > 0.01 && (totalSalesForCheck > 0 || sumEmpSalesForCheck > 0)) {
    const confirmSave = confirm(
      `⚠️ إنذار عدم تطابق المبيعات:\n\n` +
      `إجمالي المبيعات من القنوات: ${formatMoney(totalSalesForCheck)}\n` +
      `مجموع سطر إجمالي مبيعات الموظفين: ${formatMoney(sumEmpSalesForCheck)}\n` +
      `الفارق غير المطابق: ${formatMoney(salesDiff)}\n\n` +
      `هل أنت متأكد من رغبتك في حفظ اليومية مع وجود هذا الفارق؟`
    );
    if (!confirmSave) {
      showToast('تم إلغاء الحفظ لمراجعة الفارق بين إجمالي المبيعات ومبيعات الموظفين');
      const statusEl = document.getElementById('autoSaveBadge');
      if (statusEl) {
        statusEl.textContent = 'تم إلغاء الحفظ لوجود عدم تطابق';
        statusEl.style.color = '#ef4444';
      }
      return false;
    }
  }

  // التحقق من اختيار الحساب البنكي لكل سطر إيداع بقيمة أكبر من صفر حتى يتم تثبيته تلقائياً في حساب البنك
  const bankDepositRows = state.items.bank_deposits || [];
  for (let i = 0; i < bankDepositRows.length; i++) {
    const depRow = bankDepositRows[i];
    const depAmt = parseFloat(depRow.amount1) || 0;
    if (depAmt <= 0) continue;
    let depKey = String(depRow.col3 || '').trim();
    const depLabel = String(depRow.col1 || '').trim();
    if (!depKey && depLabel) {
      if (depLabel === 'تسليم المالك باليد') {
        depKey = 'owner_hand';
        depRow.col3 = depKey;
      } else {
        const matchedAcc = dailyBankAccountsCache.find(acc => String(acc.name || '').trim() === depLabel);
        if (matchedAcc) {
          depKey = `bank:${matchedAcc.id}`;
          depRow.col3 = depKey;
        }
      }
    }
    if (!depKey) {
      renderBankDepositsTable();
      const selEl = document.querySelector(`#bankDepositsBody select[data-deposit-idx="${i}"]`) as HTMLSelectElement | null;
      if (selEl) {
        selEl.style.borderColor = '#ef4444';
        selEl.style.boxShadow = '0 0 0 2px rgba(239,68,68,0.25)';
        selEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        selEl.focus();
      }
      alert(
        `⚠️ يرجى اختيار الحساب البنكي المودع فيه لسطر الإيداع بقيمة (${formatMoney(depAmt)}) قبل حفظ اليومية،\n` +
        `حتى يتم تثبيت حركة الإيداع في حساب البنك بنفس اليوم تلقائياً.`
      );
      showToast('يرجى اختيار الحساب البنكي المودع فيه أولاً');
      return false;
    }
    if (!String(depRow.col2 || '').trim()) {
      depRow.col2 = state.date || '';
    }
    if (!depLabel || depKey.startsWith('bank:') || depKey === 'owner_hand') {
      depRow.col1 = getBankDepositAccountLabel(depKey, depLabel);
    }
  }

  // التحقق الإجباري من إدخال حقل «عدد القطع المباعة» قبل حفظ اليومية
  const itemsCountInput = document.getElementById('input_sales_items_count') as HTMLInputElement | null;
  const itemsCountVal = itemsCountInput ? itemsCountInput.value.trim() : '';
  const parsedCount = itemsCountVal === '' ? NaN : parseInt(itemsCountVal, 10);

  const highlightItemsCountError = (msg: string, toastMsg: string) => {
    if (itemsCountInput) {
      itemsCountInput.style.borderColor = '#ef4444';
      itemsCountInput.style.boxShadow = '0 0 0 3px rgba(239, 68, 68, 0.28)';
      itemsCountInput.classList.add('input-error');
      itemsCountInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
      itemsCountInput.focus();
    }
    const badgeEl = document.getElementById('autoSaveBadge');
    if (badgeEl) {
      badgeEl.textContent = toastMsg;
      badgeEl.style.color = '#ef4444';
    }
    alert(msg);
    showToast(toastMsg);
  };

  if (itemsCountVal === '' || isNaN(parsedCount) || parsedCount < 0) {
    highlightItemsCountError(
      '⚠️ حقل «عدد القطع المباعة» إجباري!\nيرجى إدخال عدد القطع المباعة قبل حفظ دفتر اليومية.',
      'حقل عدد القطع المباعة إجباري'
    );
    return false;
  }

  if (totalSalesForCheck > 0 && parsedCount <= 0) {
    highlightItemsCountError(
      '⚠️ لا يمكن حفظ اليومية بعدد قطع (0) مع وجود مبيعات مسجلة!\nيرجى إدخال عدد القطع المباعة الفعلي (أكبر من صفر) قبل الحفظ.',
      'يرجى إدخال عدد القطع المباعة الفعلي'
    );
    return false;
  }

  // إزالة أي تمييز خطأ قديم
  if (itemsCountInput) {
    itemsCountInput.style.borderColor = '';
    itemsCountInput.style.boxShadow = '';
    itemsCountInput.classList.remove('input-error');
  }

  state.sales.items_count = parsedCount;

  const statusEl = document.getElementById('autoSaveBadge');
  if (statusEl) {
    statusEl.textContent = 'جاري الحفظ...';
    statusEl.style.color = '#2563eb';
  }

  try {
    const allCategories = [
      'internal_expenses', 'employee_advances', 'supplier_payments',
      'cash_purchases', 'merchant_dispatches',
      'employee_sales', 'extra_revenues', 'revenue_expenses', 'daily_obligations', 'daily_notes', 'bank_deposits'
    ];
    const cleanedItems = {};
    for (const cat of allCategories) {
      if (cat === 'bank_deposits') {
        cleanedItems[cat] = (state.items[cat] || [])
          .filter(r => parseFloat(r.amount1) > 0)
          .map(r => ({
            ...r,
            col2: String(r.col2 || '').trim() || state.date || '',
            col1: getBankDepositAccountLabel(r.col3, r.col1) || r.col1 || ''
          }));
        continue;
      }
      cleanedItems[cat] = (state.items[cat] || []).filter(r =>
        (r.col1 && String(r.col1).trim() !== '') ||
        (r.col2 && String(r.col2).trim() !== '') ||
        (r.col3 && String(r.col3).trim() !== '') ||
        (r.col4 && String(r.col4).trim() !== '') ||
        (r.col5 && String(r.col5).trim() !== '') ||
        (parseFloat(r.amount1) > 0) ||
        (parseFloat(r.amount2) > 0)
      );
    }

    const notesSummary = (cleanedItems.daily_notes || [])
      .map((r, i) => `#${i + 1}: ${r.col1 || ''}`)
      .filter(Boolean)
      .join('\n');

    const payload = {
      sheet_date: state.date,
      day_name: state.dayName,
      sales_cash: state.sales.cash,
      sales_delivery: state.sales.delivery,
      sales_visa: state.sales.visa,
      sales_ittihad: state.sales.ittihad,
      sales_ittihad_qr: state.sales.ittihad_qr,
      sales_cliq: state.sales.cliq,
      sales_other: state.sales.other,
      sales_items_count: parsedCount,
      deposit_personal: 0,
      deposit_business: 0,
      deposit_owner_hand: 0,
      deposit_personal_date: '',
      deposit_business_date: '',
      deposit_owner_hand_date: '',
      notes: notesSummary || state.notes || '',
      items: cleanedItems
    };

    const res = await fetch('/api/daily-sheet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error || 'فشل حفظ البيانات في الخادم');
    }
    const savedData = await res.json();
    if (savedData && savedData.prior_undeposited_cash !== undefined) {
      state.priorUndepositedCash = Number(savedData.prior_undeposited_cash || 0);
    }
    if (savedData && savedData.cash_opening_balance !== undefined) {
      state.cashOpeningBalance = Number(savedData.cash_opening_balance || 0);
    }
    if (savedData && savedData.cash_custody_opening !== undefined) {
      state.cashCustodyOpening = Math.max(0, Number(savedData.cash_custody_opening || 0));
    }
    if (savedData && savedData.prior_extra_revenues !== undefined) {
      state.priorExtraRevenues = Number(savedData.prior_extra_revenues || 0);
    }
    if (savedData && savedData.extra_revenue_opening_balance !== undefined) {
      state.extraRevOpeningBalance = Number(savedData.extra_revenue_opening_balance || 0);
    }
    if (savedData && savedData.cum_stats !== undefined) {
      state.cum_stats = savedData.cum_stats;
    }
    if (savedData && savedData.items && Array.isArray(savedData.items.bank_deposits)) {
      state.items.bank_deposits = savedData.items.bank_deposits;
    }
    const postedDeposits = Array.isArray(savedData?.posted_bank_deposits) ? savedData.posted_bank_deposits : [];

    state.hasSavedData = true;
    const now = new Date();
    const nowFormatted = now.toLocaleString('ar-JO', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    state.updatedAt = now.toISOString();

    renderBankDepositsTable();
    checkDepositSlipBadges();
    recalculateAll();

    // قفل الدفتر بعد الحفظ الناجح
    setSheetLockedState(true);

    // إظهار رسالة النجاح وتاريخ التعديل أعلى الدفتر
    const banner = document.getElementById('sheetStatusBanner');
    const bannerText = document.getElementById('sheetBannerText');
    const bannerDate = document.getElementById('sheetBannerDate');
    const postedBanksNote = postedDeposits.length > 0
      ? ` — وتم تثبيت (${postedDeposits.length}) حركة إيداع في حساب البنك تلقائياً`
      : '';
    if (banner) {
      banner.style.display = 'flex';
      banner.style.background = '#ecfdf5';
      banner.style.color = '#065f46';
      banner.style.border = '1px solid #a7f3d0';
      if (bannerText) {
        bannerText.innerHTML = `✅ <b>تم حفظ اليومية وتعديلاتك بنجاح${postedBanksNote}</b>`;
      }
      if (bannerDate) {
        bannerDate.innerHTML = `<b>تاريخ ووقت التعديل:</b> ${nowFormatted}`;
      }
    }

    if (statusEl) {
      statusEl.textContent = postedDeposits.length > 0
        ? `تم الحفظ وتثبيت ${postedDeposits.length} إيداع بنكي`
        : 'تم حفظ اليومية بنجاح';
      statusEl.style.color = '#059669';
    }

    if (typeof (window as any).loadExpensesTab === 'function') {
      (window as any).loadExpensesTab();
    }
    if (typeof (window as any).loadSuppliersTab === 'function') {
      (window as any).loadSuppliersTab();
    }
    if (typeof (window as any).loadChecksTab === 'function') {
      (window as any).loadChecksTab();
    }
    if (typeof (window as any).loadEmployeesTab === 'function') {
      (window as any).loadEmployeesTab();
    }
    if (typeof (window as any).loadImportsTab === 'function') {
      (window as any).loadImportsTab();
    }
    if (typeof (window as any).loadBanksTab === 'function') {
      (window as any).loadBanksTab();
    }
    if (typeof (window as any).loadExtraRevMovements === 'function') {
      (window as any).loadExtraRevMovements();
    }
    if (typeof (window as any).loadSoldItemsLedger === 'function') {
      (window as any).loadSoldItemsLedger();
    }

    showToast(
      postedDeposits.length > 0
        ? `✅ تم حفظ اليومية وتثبيت ${postedDeposits.length} حركة إيداع بنكي في الحساب المودع فيه!`
        : 'تم حفظ اليومية بنجاح!'
    );
    return true;
  } catch (err) {
    console.error(err);
    if (statusEl) {
      statusEl.textContent = 'خطأ في الحفظ';
      statusEl.style.color = '#dc2626';
    }
    alert('حدث خطأ أثناء الحفظ في الخادم: ' + err.message);
    return false;
  }
}

// تفريغ خانات اليوم الحالي المعروض فقط (دون حذف أي سجلات تاريخية)
function clearCurrentSheetFields() {
  const confirmed = confirm(
    'هل أنت متأكد من تفريغ وتصفير خانات اليوم الحالي المعروض في الشاشة؟\n\n' +
    '📌 ملاحظة هامة: هذا التصفير للشاشة الحالية فقط ولا يحذف أي سجلات سابقة، ولن يُحفظ في الخادم إلا عند نقرك على "حفظ اليومية".'
  );
  if (!confirmed) return;

  state.sales = { cash: 0, delivery: 0, visa: 0, ittihad: 0, ittihad_qr: 0, cliq: 0, other: 0, items_count: '' };
  state.deposits = { personal: 0, business: 0, owner_hand: 0, personal_date: '', business_date: '', owner_hand_date: '' };
  state.notes = '';
  state.items = {
    internal_expenses: [],
    employee_advances: [],
    supplier_payments: [],
    cash_purchases: [],
    merchant_dispatches: [],
    employee_sales: [],
    extra_revenues: [],
    revenue_expenses: [],
    daily_notes: [],
    bank_deposits: []
  };

  state.hasSavedData = false;
  setSheetLockedState(false);
  renderUI();
  recalculateAll();

  // تفريغ المدخلات على الشاشة
  document.querySelectorAll('.sales-binding').forEach(inp => {
    inp.value = '';
    inp.style.borderColor = '';
    inp.style.boxShadow = '';
    inp.classList.remove('input-error');
  });

  const notesEl = document.getElementById('notesTextarea');
  if (notesEl) notesEl.value = '';

  const statusEl = document.getElementById('autoSaveBadge');
  if (statusEl) {
    statusEl.textContent = 'تم تفريغ خانات اليوم (غير محفوظ - اضغط حفظ اليومية إذا أردت تثبيت التصفير)';
    statusEl.style.color = '#64748b';
  }

  showToast('تم تفريغ خانات اليوم الحالي في الشاشة');
}
window.clearCurrentSheetFields = clearCurrentSheetFields;

// استرجاع وإعادة تحميل بيانات الإكسل (321 يوم)
async function reSeedHistoricalData() {
  const confirmed = confirm(
    'هل ترغب في استرجاع وإعادة تحميل كافة بيانات ملف الإكسل (321 يوماً مع عدد القطع المباعة) إلى قاعدة البيانات؟\n\n' +
    'سيتم تحديث كافة المبيعات والقنوات وعدد القطع بالكامل.'
  );
  if (!confirmed) return;

  showToast('جاري استرجاع بيانات الإكسل إلى قاعدة البيانات...');
  try {
    const res = await fetch('/api/seed-historical', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      alert(`✅ تم استرجاع وتحميل بيانات الإكسل بنجاح!\nعدد السجلات: ${data.count || 321} يوماً\nتم تحديث المبيعات وعدد القطع المباعة.`);
      await loadSheet(state.date);
      await openHistoryModal();
    } else {
      alert('ملاحظة: ' + (data.message || data.error));
    }
  } catch (err) {
    console.error(err);
    alert('حدث خطأ أثناء الاتصال بالخادم: ' + err.message);
  }
}
window.reSeedHistoricalData = reSeedHistoricalData;

// History Modal
let allHistoryData = [];

async function openHistoryModal() {
  const modal = document.getElementById('historyModal');
  const tbody = document.getElementById('historyListBody');
  const summaryEl = document.getElementById('historySummaryText');
  if (!modal || !tbody) return;

  tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 2rem;">جاري التحميل...</td></tr>';
  modal.classList.add('open');

  try {
    const res = await fetch('/api/daily-sheets-history?limit=500');
    allHistoryData = await res.json();

    if (!allHistoryData || allHistoryData.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 2rem;">لا توجد يوميات مسجلة سابقاً</td></tr>';
      if (summaryEl) summaryEl.textContent = 'إجمالي السجلات: 0 يوم';
      return;
    }

    let sumSales = 0;
    let sumItems = 0;
    allHistoryData.forEach(item => {
      sumSales += Number(item.total_sales || 0);
      sumItems += Number(item.sales_items_count || 0);
    });

    if (summaryEl) {
      const curSym = typeof (window as any).getCompanyCurrencySymbol === 'function' ? (window as any).getCompanyCurrencySymbol() : 'د.أ';
      summaryEl.innerHTML = `إجمالي السجلات: <b>${allHistoryData.length} يوم</b> | إجمالي المبيعات: <b>${formatMoney(sumSales)} ${curSym}</b> | إجمالي القطع: <b>${sumItems.toLocaleString()} قطعة</b>`;
    }

    renderHistoryRows(allHistoryData);
  } catch (err) {
    console.error(err);
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#dc2626;">فشل تحميل السجل</td></tr>';
  }
}

function renderHistoryRows(list) {
  const tbody = document.getElementById('historyListBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 1.5rem; color:#64748b;">لا توجد نتائج مطابقة للبحث</td></tr>';
    return;
  }

  list.forEach(item => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="font-weight:700;">${item.sheet_date} <span style="color:#64748b; font-weight:normal;">(${item.day_name || ''})</span></td>
      <td style="text-align:left; direction:ltr; font-weight:700; color:#1e3a8a;">${formatMoney(item.total_sales || 0)}</td>
      <td style="text-align:center; font-weight:700; color:#be185d;">${Number(item.sales_items_count || 0).toLocaleString()} قطعة</td>
      <td style="text-align:left; direction:ltr; color:#dc2626;">${formatMoney(item.total_expenses || 0)}</td>
      <td style="text-align:left; direction:ltr;">${formatMoney(item.total_deposits || 0)}</td>
      <td style="text-align:center;">
        <button class="btn btn-secondary btn-sm" onclick="selectHistoryDay('${item.sheet_date}')">فتح اليومية</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function filterHistoryList(query) {
  const q = (query || '').trim().toLowerCase();
  if (!q) {
    renderHistoryRows(allHistoryData);
    return;
  }
  const filtered = allHistoryData.filter(item => {
    return (item.sheet_date && item.sheet_date.includes(q)) ||
           (item.day_name && item.day_name.toLowerCase().includes(q));
  });
  renderHistoryRows(filtered);
}
window.filterHistoryList = filterHistoryList;

function closeHistoryModal() {
  const modal = document.getElementById('historyModal');
  if (modal) modal.classList.remove('open');
}

window.selectHistoryDay = function(dateStr) {
  state.date = dateStr;
  const dateInput = document.getElementById('sheetDateInput');
  if (dateInput) dateInput.value = state.date;
  closeHistoryModal();
  loadSheet(state.date);
};

// Toast notification
function showToast(msg) {
  let toast = document.getElementById('statusToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'statusToast';
    toast.className = 'status-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2500);
}


  (window as any).formatLocalDate = formatLocalDate;
  (window as any).getDayNameFromDateStr = getDayNameFromDateStr;
  (window as any).formatDisplayDateTime = formatDisplayDateTime;
  (window as any).initDailyJournal = initDailyJournal;
  (window as any).setupEventListeners = setupEventListeners;
  (window as any).changeDay = changeDay;
  (window as any).setSheetLockedState = setSheetLockedState;
  (window as any).requestEditSheet = requestEditSheet;
  (window as any).loadSheet = loadSheet;
  (window as any).filterEmptyRows = filterEmptyRows;
  (window as any).renderUI = renderUI;
  (window as any).renderSimpleTable = renderSimpleTable;
  (window as any).renderEmployeeSalesTable = renderEmployeeSalesTable;
  (window as any).renderMerchantDispatchesTable = renderMerchantDispatchesTable;
  (window as any).renderExtraRevenuesTable = renderExtraRevenuesTable;
  (window as any).renderRevenueExpensesTable = renderRevenueExpensesTable;
  (window as any).renderDailyNotesTable = renderDailyNotesTable;
  (window as any).setKpiMode = setKpiMode;
  (window as any).recalculateAll = recalculateAll;
  (window as any).parseMoney = parseMoney;
  (window as any).sumCategory = sumCategory;
  (window as any).formatMoney = formatMoney;
  (window as any).setText = setText;
  (window as any).escapeHtml = escapeHtml;
  (window as any).markUnsaved = markUnsaved;
  (window as any).saveSheet = saveSheet;
  (window as any).clearCurrentSheetFields = clearCurrentSheetFields;
    (window as any).updateCashOpeningBalanceInDaily = function(newBalance) {
      state.cashOpeningBalance = Number(newBalance || 0);
      recalculateAll();
    };
    (window as any).updateCashCustodyOpeningInDaily = function(newCustody) {
      state.cashCustodyOpening = Math.max(0, Number(newCustody || 0));
      recalculateAll();
    };
    (window as any).updateExtraRevOpeningBalanceInDaily = function(newBalance) {
      state.extraRevOpeningBalance = Number(newBalance || 0);
      recalculateAll();
    };
  (window as any).reSeedHistoricalData = reSeedHistoricalData;
  (window as any).openHistoryModal = openHistoryModal;
  (window as any).renderHistoryRows = renderHistoryRows;
  (window as any).filterHistoryList = filterHistoryList;
  (window as any).closeHistoryModal = closeHistoryModal;
  (window as any).showToast = showToast;
  (window as any).openDepositSlip = openDepositSlip;
  (window as any).checkDepositSlipBadges = checkDepositSlipBadges;
}
