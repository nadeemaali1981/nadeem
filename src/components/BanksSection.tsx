'use client';
import React, { memo, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { BRANCH_CHANGED_EVENT, branchStorageKey } from '@/lib/branchClient';

interface BankAccount {
  id: number;
  name: string;
  bank_name: string;
  account_number: string;
  opening_balance: number;
  linked_deposit_field: string;
  linked_deposit_label: string;
  notes: string;
  total_credit: number;
  total_debit: number;
  current_balance: number;
  daily_deposits_total: number;
  transferred_expenses_total: number;
  movements_count: number;
}

interface BankMovement {
  id: string | number;
  source: 'opening' | 'daily_deposit' | 'manual';
  tx_date: string;
  day_name: string;
  credit: number;
  credit_description: string;
  debit: number;
  debit_description: string;
  running_balance: number;
  matched_expense: boolean;
  matched_expense_type: string;
  matched_expense_category: string;
  matched_expense_mode?: string;
  sheet_date: string;
  can_delete: boolean;
  slip_entity_id?: string;
  has_deposit_slip?: boolean;
  deposit_slip_id?: number | null;
  deposit_slip_title?: string;
}

interface ExpenseDefOption {
  type: 'fixed' | 'operational';
  label: string;
  norm: string;
}

const DAY_NAMES = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const LINKED_FIELD_OPTIONS = [
  { value: '', label: 'بدون ربط تلقائي بدفتر اليومية (حركات يدوية فقط)' },
  { value: 'deposit_personal', label: '👤 إيداع الحساب الشخصي (من جدول الإيداعات بدفتر اليومية)' },
  { value: 'deposit_business', label: '🏢 إيداع حساب المؤسسة (من جدول الإيداعات بدفتر اليومية)' },
  { value: 'deposit_owner_hand', label: '🤝 تسليم المالك باليد (من جدول الإيداعات بدفتر اليومية)' },
  { value: 'sales_visa', label: '💳 مبيعات فيزا / NETWORK (من المبيعات اليومية)' },
  { value: 'sales_ittihad', label: '🏦 مبيعات فيزا / الاتحاد (من المبيعات اليومية)' },
  { value: 'sales_ittihad_qr', label: '📱 مبيعات الاتحاد / QR (من المبيعات اليومية)' },
  { value: 'sales_cliq', label: '⚡ مبيعات كليك (من المبيعات اليومية)' },
];

function getTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getArabicDayName(dateStr: string): string {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) {
    const dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
    if (!isNaN(dt.getTime())) return DAY_NAMES[dt.getDay()];
  }
  return '';
}

function formatMoneyNum(val: number): string {
  const n = Number(val) || 0;
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function normalizeArabicText(str: string): string {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function extractExpenseOptions(defs: any): ExpenseDefOption[] {
  const list: ExpenseDefOption[] = [];
  const seen = new Set<string>();
  const addArr = (arr: any[], type: 'fixed' | 'operational') => {
    (Array.isArray(arr) ? arr : []).forEach((item) => {
      const mainCat =
        typeof item === 'object' && item !== null
          ? String(item.mainCategory || item.description || '').trim()
          : String(item || '').trim();
      if (mainCat && mainCat.length >= 2) {
        const key = `${type}::${mainCat}`;
        if (!seen.has(key)) {
          seen.add(key);
          list.push({ type, label: mainCat, norm: normalizeArabicText(mainCat) });
        }
      }
    });
  };
  addArr(defs?.fixed, 'fixed');
  addArr(defs?.operational, 'operational');
  return list.sort((a, b) => b.norm.length - a.norm.length);
}

function BanksContent() {
  const [accounts, setAccounts] = useState<BankAccount[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<number | 'overview'>('overview');
  const [activeAccountDetails, setActiveAccountDetails] = useState<{
    account: BankAccount;
    summary: {
      opening_balance: number;
      total_credit: number;
      total_debit: number;
      current_balance: number;
      daily_deposits_total: number;
      transferred_expenses_total: number;
      movements_count: number;
    };
    movements: BankMovement[];
  } | null>(null);
  const [expenseOptions, setExpenseOptions] = useState<ExpenseDefOption[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [savingTx, setSavingTx] = useState<boolean>(false);
  const pendingPreferredAccountIdRef = useRef<number | 'overview' | null>(null);

  // Add movement form state
  const [txDate, setTxDate] = useState<string>(getTodayStr());
  const [txCredit, setTxCredit] = useState<string>('');
  const [txCreditDesc, setTxCreditDesc] = useState<string>('');
  const [txDebit, setTxDebit] = useState<string>('');
  const [txDebitDesc, setTxDebitDesc] = useState<string>('');
  const [txManualExpense, setTxManualExpense] = useState<string>('auto');

  // Filter states
  const [filterFrom, setFilterFrom] = useState<string>('');
  const [filterTo, setFilterTo] = useState<string>('');
  const [filterDay, setFilterDay] = useState<string>('all');
  const [filterType, setFilterType] = useState<string>('all'); // all | credit | debit
  const [filterSource, setFilterSource] = useState<string>('all'); // all | daily_deposit | manual | linked_expense
  const [filterSearch, setFilterSearch] = useState<string>('');

  // Modal state (Add / Edit Bank Account)
  const [accountModalOpen, setAccountModalOpen] = useState<boolean>(false);
  const [editingAccount, setEditingAccount] = useState<BankAccount | null>(null);
  const [formAccName, setFormAccName] = useState<string>('');
  const [formBankName, setFormBankName] = useState<string>('');
  const [formAccNumber, setFormAccNumber] = useState<string>('');
  const [formOpeningBal, setFormOpeningBal] = useState<string>('0');
  const [formLinkedField, setFormLinkedField] = useState<string>('');
  const [formAccNotes, setFormAccNotes] = useState<string>('');
  const [savingAccount, setSavingAccount] = useState<boolean>(false);

  const loadExpenseDefs = useCallback(async () => {
    try {
      const res = await fetch('/api/settings/expense-definitions');
      let cloudDefs = res.ok ? await res.json() : null;
      let opts = extractExpenseOptions(cloudDefs);

      // If cloud is empty, check branch-scoped localStorage and sync up so auto-matching always works
      if (opts.length === 0 && typeof window !== 'undefined') {
        const rawLocal = localStorage.getItem(branchStorageKey('erp_expense_settings_v1'));
        if (rawLocal) {
          const parsedLocal = JSON.parse(rawLocal);
          const localOpts = extractExpenseOptions(parsedLocal);
          if (localOpts.length > 0) {
            opts = localOpts;
            fetch('/api/settings/expense-definitions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(parsedLocal),
            }).catch(() => {});
          }
        }
      }
      setExpenseOptions(opts);
    } catch {
      // fallback silently
    }
  }, []);

  const loadAccountMovements = useCallback(async (accId: number) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/modules/banks/${accId}/movements`);
      if (res.ok) {
        const data = await res.json();
        setActiveAccountDetails(data);
      }
    } catch (err) {
      console.error('Error loading bank account movements:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadBanksData = useCallback(
    async (preferredAccountId?: number | 'overview') => {
      setLoading(true);
      try {
        await loadExpenseDefs();
        const res = await fetch('/api/modules/banks');
        const list: BankAccount[] = res.ok ? await res.json() : [];
        const safeList = Array.isArray(list) ? list : [];
        setAccounts(safeList);

        const queuedTarget = pendingPreferredAccountIdRef.current;
        if (queuedTarget !== null) {
          pendingPreferredAccountIdRef.current = null;
        }
        const effectivePreferred = preferredAccountId !== undefined ? preferredAccountId : (queuedTarget !== null ? queuedTarget : undefined);

        let nextActive: number | 'overview' =
          effectivePreferred !== undefined ? effectivePreferred : activeAccountId;

        // If preferred/current doesn't exist anymore, fallback to first account or overview
        if (nextActive !== 'overview' && !safeList.some((a) => a.id === nextActive)) {
          nextActive = safeList.length > 0 ? safeList[0].id : 'overview';
        }
        // On first open with accounts, open first account directly if overview wasn't explicitly requested
        if (effectivePreferred === undefined && activeAccountId === 'overview' && safeList.length > 0 && !activeAccountDetails) {
          nextActive = safeList[0].id;
        }

        setActiveAccountId(nextActive);
        if (nextActive !== 'overview') {
          await loadAccountMovements(nextActive);
        } else {
          setActiveAccountDetails(null);
        }
      } catch (err) {
        console.error('Error loading bank accounts:', err);
      } finally {
        setLoading(false);
      }
    },
    [activeAccountId, activeAccountDetails, loadAccountMovements, loadExpenseDefs]
  );

  // Register global hooks for tab switching & cross-module refreshes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as any).loadBanksTab = (preferredId?: number | 'overview') => {
      loadBanksData(preferredId);
    };
    (window as any).openBankAccountById = (accountId: number) => {
      pendingPreferredAccountIdRef.current = accountId;
      setActiveAccountId(accountId);
      if (typeof (window as any).switchTab === 'function') {
        (window as any).switchTab('banks');
      } else {
        loadBanksData(accountId);
      }
    };
    (window as any).refreshBankDepositSlipBadges = () => {
      if (activeAccountId !== 'overview') {
        loadAccountMovements(activeAccountId);
      }
    };
    const onBranchChanged = () => {
      setActiveAccountId('overview');
      setActiveAccountDetails(null);
      setAccounts([]);
      setExpenseOptions([]);
      loadBanksData('overview');
    };
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
    return () => {
      window.removeEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
    };
  }, [activeAccountId, loadAccountMovements, loadBanksData]);

  // Live auto-match preview for Debit Description
  const liveExpenseMatch = useMemo(() => {
    const debitVal = parseFloat(txDebit) || 0;
    if (debitVal <= 0) return null;

    if (txManualExpense !== 'auto') {
      const [expType, ...catParts] = txManualExpense.split('::');
      const cat = catParts.join('::');
      if ((expType === 'fixed' || expType === 'operational') && cat) {
        return {
          type: expType as 'fixed' | 'operational',
          label: cat,
          mode: 'manual' as const,
        };
      }
      return null;
    }

    const normDesc = normalizeArabicText(txDebitDesc);
    if (!normDesc || normDesc.length < 2) return null;

    for (const opt of expenseOptions) {
      if (
        normDesc === opt.norm ||
        normDesc.includes(opt.norm) ||
        (opt.norm.includes(normDesc) && normDesc.length >= 4)
      ) {
        return { type: opt.type, label: opt.label, mode: 'auto' as const };
      }
    }
    return null;
  }, [txDebit, txDebitDesc, txManualExpense, expenseOptions]);

  // Filtered movements for the active account
  const filteredMovements = useMemo(() => {
    const list = activeAccountDetails?.movements || [];
    const q = filterSearch.trim().toLowerCase();

    return list.filter((m) => {
      if (filterFrom && m.tx_date !== '-' && m.tx_date < filterFrom) return false;
      if (filterTo && m.tx_date !== '-' && m.tx_date > filterTo) return false;

      if (filterDay !== 'all' && m.day_name !== filterDay) return false;

      if (filterType === 'credit' && !(m.credit > 0)) return false;
      if (filterType === 'debit' && !(m.debit > 0)) return false;

      if (filterSource === 'daily_deposit' && m.source !== 'daily_deposit') return false;
      if (filterSource === 'manual' && m.source !== 'manual') return false;
      if (filterSource === 'linked_expense' && !m.matched_expense) return false;

      if (q) {
        const hay = [
          m.credit_description,
          m.debit_description,
          m.day_name,
          m.tx_date,
          m.matched_expense_category,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [activeAccountDetails, filterFrom, filterTo, filterDay, filterType, filterSource, filterSearch]);

  const filteredTotals = useMemo(() => {
    let sumCredit = 0;
    let sumDebit = 0;
    let sumDailyDeposits = 0;
    let sumTransferredExpenses = 0;
    filteredMovements.forEach((m) => {
      sumCredit += Number(m.credit || 0);
      sumDebit += Number(m.debit || 0);
      if (m.source === 'daily_deposit') sumDailyDeposits += Number(m.credit || 0);
      if (m.matched_expense) sumTransferredExpenses += Number(m.debit || 0);
    });
    return {
      credit: Math.round(sumCredit * 100) / 100,
      debit: Math.round(sumDebit * 100) / 100,
      net: Math.round((sumCredit - sumDebit) * 100) / 100,
      dailyDeposits: Math.round(sumDailyDeposits * 100) / 100,
      transferredExpenses: Math.round(sumTransferredExpenses * 100) / 100,
    };
  }, [filteredMovements]);

  const overviewTotals = useMemo(() => {
    let totalBalance = 0;
    let totalCredit = 0;
    let totalDebit = 0;
    let totalDaily = 0;
    let totalExp = 0;
    accounts.forEach((a) => {
      totalBalance += Number(a.current_balance || 0);
      totalCredit += Number(a.total_credit || 0);
      totalDebit += Number(a.total_debit || 0);
      totalDaily += Number(a.daily_deposits_total || 0);
      totalExp += Number(a.transferred_expenses_total || 0);
    });
    return {
      balance: Math.round(totalBalance * 100) / 100,
      credit: Math.round(totalCredit * 100) / 100,
      debit: Math.round(totalDebit * 100) / 100,
      daily: Math.round(totalDaily * 100) / 100,
      expenses: Math.round(totalExp * 100) / 100,
    };
  }, [accounts]);

  const setQuickDate = (range: 'today' | 'week' | 'month' | 'year' | 'all') => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    if (range === 'today') {
      const t = fmt(now);
      setFilterFrom(t);
      setFilterTo(t);
    } else if (range === 'week') {
      const start = new Date(now);
      start.setDate(now.getDate() - 6);
      setFilterFrom(fmt(start));
      setFilterTo(fmt(now));
    } else if (range === 'month') {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      setFilterFrom(fmt(first));
      setFilterTo(fmt(last));
    } else if (range === 'year') {
      setFilterFrom(`${now.getFullYear()}-01-01`);
      setFilterTo(`${now.getFullYear()}-12-31`);
    } else {
      setFilterFrom('');
      setFilterTo('');
    }
  };

  const resetFilters = () => {
    setFilterFrom('');
    setFilterTo('');
    setFilterDay('all');
    setFilterType('all');
    setFilterSource('all');
    setFilterSearch('');
  };

  const openCreateAccountModal = () => {
    setEditingAccount(null);
    setFormAccName('');
    setFormBankName('');
    setFormAccNumber('');
    setFormOpeningBal('0');
    setFormLinkedField('');
    setFormAccNotes('');
    setAccountModalOpen(true);
  };

  const openEditAccountModal = (acc: BankAccount) => {
    setEditingAccount(acc);
    setFormAccName(acc.name || '');
    setFormBankName(acc.bank_name || '');
    setFormAccNumber(acc.account_number || '');
    setFormOpeningBal(String(acc.opening_balance || 0));
    setFormLinkedField(acc.linked_deposit_field || '');
    setFormAccNotes(acc.notes || '');
    setAccountModalOpen(true);
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formAccName.trim()) {
      alert('يرجى إدخال اسم الحساب البنكي');
      return;
    }
    setSavingAccount(true);
    try {
      const payload = {
        name: formAccName.trim(),
        bank_name: formBankName.trim(),
        account_number: formAccNumber.trim(),
        opening_balance: parseFloat(formOpeningBal) || 0,
        linked_deposit_field: formLinkedField,
        notes: formAccNotes.trim(),
      };

      const url = editingAccount ? `/api/modules/banks/${editingAccount.id}` : '/api/modules/banks';
      const method = editingAccount ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر حفظ الحساب البنكي');

      setAccountModalOpen(false);
      const targetId = data?.account?.id || editingAccount?.id;
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast(
          editingAccount ? 'تم تحديث بيانات الحساب البنكي بنجاح' : 'تم فتح الحساب البنكي الجديد بنجاح'
        );
      }
      if (typeof (window as any).refreshDailyBankAccounts === 'function') {
        (window as any).refreshDailyBankAccounts(true);
      }
      await loadBanksData(targetId || 'overview');
    } catch (err: any) {
      alert(err.message || 'حدث خطأ أثناء حفظ الحساب');
    } finally {
      setSavingAccount(false);
    }
  };

  const handleDeleteAccount = async (acc: BankAccount) => {
    if (
      !confirm(
        `هل أنت متأكد من حذف الحساب البنكي "${acc.name}" وجميع حركاته المسجلة؟\n(ملاحظة: لا يتم حذف الإيداعات الموجودة في دفتر اليومية)`
      )
    ) {
      return;
    }
    try {
      const res = await fetch(`/api/modules/banks/${acc.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('تعذر حذف الحساب');
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('تم حذف الحساب البنكي بنجاح');
      }
      if (typeof (window as any).loadExpensesTab === 'function') {
        (window as any).loadExpensesTab();
      }
      if (typeof (window as any).refreshDailyBankAccounts === 'function') {
        (window as any).refreshDailyBankAccounts(true);
      }
      await loadBanksData('overview');
    } catch (err: any) {
      alert(err.message || 'خطأ أثناء الحذف');
    }
  };

  const handleAddTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeAccountId === 'overview') return;

    const creditVal = parseFloat(txCredit) || 0;
    const debitVal = parseFloat(txDebit) || 0;
    if (creditVal <= 0 && debitVal <= 0) {
      alert('يرجى إدخال قيمة في خانة دائن (+) أو خانة مدين (-)');
      return;
    }

    let linked_expense_type = '';
    let linked_expense_category = '';
    if (debitVal > 0 && txManualExpense !== 'auto' && txManualExpense !== 'none') {
      const [expType, ...catParts] = txManualExpense.split('::');
      linked_expense_type = expType || '';
      linked_expense_category = catParts.join('::') || '';
    }

    setSavingTx(true);
    try {
      const res = await fetch(`/api/modules/banks/${activeAccountId}/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tx_date: txDate || getTodayStr(),
          day_name: getArabicDayName(txDate || getTodayStr()),
          credit: creditVal,
          credit_description: txCreditDesc.trim(),
          debit: debitVal,
          debit_description: txDebitDesc.trim(),
          linked_expense_type,
          linked_expense_category,
        }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || 'تعذر حفظ الحركة البنكية');

      setTxCredit('');
      setTxCreditDesc('');
      setTxDebit('');
      setTxDebitDesc('');
      setTxManualExpense('auto');

      if (result.transferred_to_expense) {
        const expTypeLabel =
          result.linked_expense_type === 'fixed' ? 'المصاريف الثابتة' : 'المصاريف التشغيلية';
        if (typeof (window as any).showToast === 'function') {
          (window as any).showToast(
            `✅ تم تثبيت الحركة وترحيل (${formatMoneyNum(debitVal)}) تلقائياً إلى ${expTypeLabel} ➔ ${result.linked_expense_category}`
          );
        }
        if (typeof (window as any).loadExpensesTab === 'function') {
          (window as any).loadExpensesTab();
        }
      } else if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('تم تثبيت الحركة البنكية بنجاح');
      }

      await loadBanksData(activeAccountId);
    } catch (err: any) {
      alert(err.message || 'خطأ أثناء حفظ الحركة');
    } finally {
      setSavingTx(false);
    }
  };

  const handleDeleteTransaction = async (txId: number | string) => {
    if (!confirm('هل أنت متأكد من حذف هذه الحركة البنكية؟')) return;
    try {
      const res = await fetch(`/api/modules/banks/transactions/${txId}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'تعذر حذف الحركة');
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('تم حذف الحركة البنكية بنجاح');
      }
      if (typeof (window as any).loadExpensesTab === 'function') {
        (window as any).loadExpensesTab();
      }
      await loadBanksData(activeAccountId);
    } catch (err: any) {
      alert(err.message || 'حدث خطأ أثناء الحذف');
    }
  };

  const openDailySheetDate = (sheetDate: string) => {
    if (!sheetDate) return;
    if (typeof (window as any).selectHistoryDay === 'function') {
      (window as any).selectHistoryDay(sheetDate);
    }
    if (typeof (window as any).switchTab === 'function') {
      (window as any).switchTab('daily');
    }
  };

  const openDepositSlipsArchive = () => {
    const engine = (window as any).ERPImageEngine;
    if (engine && typeof engine.openGalleryModal === 'function') {
      engine.openGalleryModal({
        entity_type: 'deposit_slip',
        entity_id: '',
        title: 'أرشيف جميع فيش الإيداع البنكي',
      });
    } else if (typeof (window as any).openDepositSlip === 'function') {
      (window as any).openDepositSlip('all', 'جميع فيش الإيداع');
    }
  };

  const openMovementDepositSlip = (m: BankMovement) => {
    const engine = (window as any).ERPImageEngine;
    const accLabel = activeAccountDetails?.account?.name || 'حساب بنكي';
    const refDate = m.sheet_date || m.tx_date || '';
    const fallbackEntityId =
      m.source === 'daily_deposit' && activeAccountDetails?.account?.id
        ? `${refDate}_bank:${activeAccountDetails.account.id}`
        : `${refDate}_bank_tx_${m.id}`;
    const entityId = String(m.slip_entity_id || fallbackEntityId).trim();
    const title = `فيشة إيداع - ${accLabel} - ${refDate}`;

    if (engine && typeof engine.openGalleryModal === 'function') {
      engine.openGalleryModal({
        entity_type: 'deposit_slip',
        entity_id: entityId,
        title,
      });
    }
  };

  const activeAccount = activeAccountDetails?.account || null;

  return (
    <>
      {/* Module Header */}
      <div className="module-header" style={{ flexWrap: 'wrap', gap: '0.6rem' }}>
        <span className="module-title">
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#1e40af"
            strokeWidth="2.3"
          >
            <path d="M3 21h18" />
            <path d="M3 10h18" />
            <path d="M5 6l7-3 7 3" />
            <path d="M4 10v11" />
            <path d="M20 10v11" />
            <path d="M8 14v3" />
            <path d="M12 14v3" />
            <path d="M16 14v3" />
          </svg>
          إدارة البنوك والحسابات البنكية
        </span>
        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={openDepositSlipsArchive}
            style={{ color: '#0284c7', background: '#f0f9ff', borderColor: '#bae6fd', fontWeight: 700 }}
            title="عرض أرشيف جميع فيش الإيداع البنكي"
          >
            📷 أرشيف فيش الإيداع
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => loadBanksData(activeAccountId)}
          >
            🔄 تحديث البيانات
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => window.print()}
          >
            🖨️ طباعة
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={openCreateAccountModal}
          >
            + فتح حساب بنكي جديد
          </button>
        </div>
      </div>

      {/* Bank Accounts Navigation Strip */}
      <div
        className="card"
        style={{
          marginBottom: '0.75rem',
          padding: '0.65rem 0.9rem',
          background: '#ffffff',
          border: '1px solid #cbd5e1',
          borderRadius: '10px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '0.6rem',
            flexWrap: 'wrap',
            gap: '0.5rem',
          }}
        >
          <span style={{ fontSize: '11pt', fontWeight: 700, color: '#152b47' }}>
            🏦 الحسابات البنكية المفتوحة (اختر الحساب لعرض جدول الحركات دائن/مدين):
          </span>
          <span style={{ fontSize: '10.5pt', fontWeight: 700, color: '#475569' }}>
            ({accounts.length} حساب مفتوح)
          </span>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => {
              setActiveAccountId('overview');
              setActiveAccountDetails(null);
            }}
            className={activeAccountId === 'overview' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
          >
            📊 جميع الحسابات (نظرة عامة)
          </button>

          {accounts.map((acc) => {
            const isSel = activeAccountId === acc.id;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => {
                  setActiveAccountId(acc.id);
                  loadAccountMovements(acc.id);
                }}
                className={isSel ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
              >
                <span>🏦 {acc.name}</span>
                <span
                  style={{
                    fontSize: '10pt',
                    padding: '1px 8px',
                    borderRadius: '6px',
                    background: isSel ? 'rgba(255,255,255,0.2)' : '#eef3f9',
                    color: isSel ? '#ffffff' : '#152b47',
                    direction: 'ltr',
                  }}
                >
                  {formatMoneyNum(acc.current_balance)}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={openCreateAccountModal}
            className="btn btn-secondary btn-sm"
            style={{ borderStyle: 'dashed', borderColor: '#047857', color: '#047857' }}
          >
            + فتح حساب جديد
          </button>
        </div>
      </div>

      {/* VIEW 1: ALL ACCOUNTS OVERVIEW */}
      {activeAccountId === 'overview' && (
        <div>
          <div className="module-kpi-grid">
            <div className="kpi-card mod-kpi-navy">
              <span className="kpi-title">إجمالي أرصدة البنوك</span>
              <span className="kpi-value" style={{ color: '#1e3a5f' }}>{formatMoneyNum(overviewTotals.balance)}</span>
            </div>
            <div className="kpi-card mod-kpi-green">
              <span className="kpi-title">إجمالي الدائن (زيادة)</span>
              <span className="kpi-value" style={{ color: '#047857' }}>+{formatMoneyNum(overviewTotals.credit)}</span>
            </div>
            <div className="kpi-card mod-kpi-red">
              <span className="kpi-title">إجمالي المدين (نقصان)</span>
              <span className="kpi-value" style={{ color: '#b91c1c' }}>-{formatMoneyNum(overviewTotals.debit)}</span>
            </div>
            <div className="kpi-card mod-kpi-slate">
              <span className="kpi-title">إيداعات اليومية المنقولة</span>
              <span className="kpi-value">{formatMoneyNum(overviewTotals.daily)}</span>
            </div>
            <div className="kpi-card mod-kpi-amber">
              <span className="kpi-title">مرحّل تلقائياً للمصاريف</span>
              <span className="kpi-value" style={{ color: '#b45309' }}>{formatMoneyNum(overviewTotals.expenses)}</span>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <span className="card-title">📋 جدول ملخص كافة الحسابات البنكية</span>
              <button type="button" className="btn btn-sm" onClick={openCreateAccountModal}>
                + فتح حساب جديد
              </button>
            </div>
            <div className="table-responsive">
              <table className="custom-table">
                <thead>
                  <tr>
                    <th style={{ width: '42px' }}>#</th>
                    <th>اسم الحساب</th>
                    <th>البنك / رقم الحساب</th>
                    <th>ربط إيداعات دفتر اليومية</th>
                    <th>الرصيد الافتتاحي</th>
                    <th style={{ color: '#047857' }}>إجمالي الدائن (+)</th>
                    <th style={{ color: '#b91c1c' }}>إجمالي المدين (-)</th>
                    <th style={{ color: '#1e40af' }}>الرصيد الحالي</th>
                    <th style={{ width: '165px' }}>إجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.length === 0 ? (
                    <tr>
                      <td colSpan={9} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                        لا توجد حسابات بنكية مفتوحة بعد. اضغط على (+ فتح حساب بنكي جديد) لبدء العمل.
                      </td>
                    </tr>
                  ) : (
                    accounts.map((acc, idx) => (
                      <tr key={acc.id}>
                        <td style={{ textAlign: 'center', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                        <td style={{ textAlign: 'center', fontWeight: 800 }}>
                          <a
                            href="javascript:void(0)"
                            onClick={() => {
                              setActiveAccountId(acc.id);
                              loadAccountMovements(acc.id);
                            }}
                            style={{ color: '#1e40af', textDecoration: 'underline', fontSize: '0.9rem' }}
                          >
                            🏦 {acc.name}
                          </a>
                        </td>
                        <td style={{ textAlign: 'center', color: '#475569' }}>
                          {acc.bank_name || '-'}
                          {acc.account_number ? (
                            <div style={{ fontSize: '0.73rem', color: '#64748b', direction: 'ltr' }}>
                              {acc.account_number}
                            </div>
                          ) : null}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {acc.linked_deposit_label ? (
                            <span
                              style={{
                                background: '#e0f2fe',
                                color: '#0369a1',
                                padding: '2px 8px',
                                borderRadius: '6px',
                                fontSize: '0.75rem',
                                fontWeight: 700,
                              }}
                            >
                              🔗 {acc.linked_deposit_label}
                            </span>
                          ) : (
                            <span style={{ color: '#94a3b8', fontSize: '0.76rem' }}>حركات يدوية</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 700, direction: 'ltr' }}>
                          {formatMoneyNum(acc.opening_balance)}
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 800, color: '#059669', direction: 'ltr' }}>
                          +{formatMoneyNum(acc.total_credit)}
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 800, color: '#dc2626', direction: 'ltr' }}>
                          -{formatMoneyNum(acc.total_debit)}
                        </td>
                        <td
                          style={{
                            textAlign: 'center',
                            fontWeight: 900,
                            color: acc.current_balance >= 0 ? '#1e40af' : '#dc2626',
                            background: '#f0f7ff',
                            direction: 'ltr',
                          }}
                        >
                          {formatMoneyNum(acc.current_balance)}
                        </td>
                        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: '4px' }}>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                setActiveAccountId(acc.id);
                                loadAccountMovements(acc.id);
                              }}
                            >
                              كشف الحساب
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => openEditAccountModal(acc)}
                              title="تعديل الحساب"
                            >
                              ✏️
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => handleDeleteAccount(acc)}
                              title="حذف الحساب"
                            >
                              🗑️
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: SPECIFIC BANK ACCOUNT LEDGER */}
      {activeAccountId !== 'overview' && activeAccount && activeAccountDetails && (
        <div>
          {/* Account Info Banner */}
          <div
            className="card"
            style={{
              marginBottom: '0.85rem',
              padding: '0.85rem 1.1rem',
              background: '#eef3f9',
              borderRight: '5px solid #1e3a5f',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                  <h2 style={{ fontSize: '13pt', fontWeight: 700, color: '#152b47', margin: 0 }}>
                    🏦 {activeAccount.name}
                  </h2>
                  {activeAccount.bank_name && activeAccount.bank_name !== activeAccount.name && (
                    <span style={{ fontSize: '11pt', fontWeight: 600, color: '#475569' }}>
                      ({activeAccount.bank_name})
                    </span>
                  )}
                  {activeAccount.account_number && (
                    <span
                      style={{
                        fontSize: '10.5pt',
                        fontWeight: 700,
                        background: '#ffffff',
                        border: '1px solid #c5d4e6',
                        padding: '2px 10px',
                        borderRadius: '6px',
                        direction: 'ltr',
                        color: '#1e3a5f',
                      }}
                    >
                      {activeAccount.account_number}
                    </span>
                  )}
                  {activeAccount.linked_deposit_label && (
                    <span
                      style={{
                        fontSize: '10pt',
                        fontWeight: 700,
                        background: '#ffffff',
                        border: '1px solid #c5d4e6',
                        color: '#1e3a5f',
                        padding: '2px 10px',
                        borderRadius: '6px',
                      }}
                    >
                      🔗 نقل تلقائي: {activeAccount.linked_deposit_label}
                    </span>
                  )}
                </div>
                {activeAccount.notes && (
                  <div style={{ fontSize: '10.5pt', color: '#475569', marginTop: '4px' }}>
                    {activeAccount.notes}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => openEditAccountModal(activeAccount)}
                >
                  ✏️ تعديل إعدادات الحساب
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => handleDeleteAccount(activeAccount)}
                >
                  🗑️ حذف الحساب
                </button>
              </div>
            </div>
          </div>

          {/* Account KPIs */}
          <div className="module-kpi-grid">
            <div className="kpi-card mod-kpi-navy">
              <span className="kpi-title">الرصيد الحالي للحساب</span>
              <span
                className="kpi-value"
                style={{
                  color: activeAccountDetails.summary.current_balance >= 0 ? '#1e3a5f' : '#b91c1c',
                }}
              >
                {formatMoneyNum(activeAccountDetails.summary.current_balance)}
              </span>
            </div>
            <div className="kpi-card mod-kpi-green">
              <span className="kpi-title">إجمالي الدائن (المفلتر)</span>
              <span className="kpi-value" style={{ color: '#047857' }}>
                +{formatMoneyNum(filteredTotals.credit)}
              </span>
            </div>
            <div className="kpi-card mod-kpi-red">
              <span className="kpi-title">إجمالي المدين (المفلتر)</span>
              <span className="kpi-value" style={{ color: '#b91c1c' }}>
                -{formatMoneyNum(filteredTotals.debit)}
              </span>
            </div>
            <div className="kpi-card mod-kpi-slate">
              <span className="kpi-title">إيداعات اليومية المنقولة</span>
              <span className="kpi-value">
                {formatMoneyNum(filteredTotals.dailyDeposits)}
              </span>
            </div>
            <div className="kpi-card mod-kpi-amber">
              <span className="kpi-title">مرحّل تلقائياً للمصاريف</span>
              <span className="kpi-value" style={{ color: '#b45309' }}>
                {formatMoneyNum(filteredTotals.transferredExpenses)}
              </span>
            </div>
          </div>

          {/* Add Bank Movement Form */}
          <div className="card">
            <div className="card-header mod-header-light">
              <span className="card-title">
                📝 تثبيت حركة جديدة في حساب ({activeAccount.name}) — دائن (+) / مدين (-)
              </span>
              <span style={{ fontSize: '10pt', fontWeight: 600, color: '#047857' }}>
                ✨ الترحيل التلقائي للمصاريف مفعّل عند مطابقة بيان المدين
              </span>
            </div>
            <form onSubmit={handleAddTransaction} style={{ padding: '0.85rem 0.95rem' }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                  gap: '0.65rem',
                  alignItems: 'end',
                }}
              >
                <div className="form-group">
                  <label>
                    التاريخ ({getArabicDayName(txDate) || 'اليوم'}):
                  </label>
                  <input
                    type="date"
                    className="form-input"
                    value={txDate}
                    onChange={(e) => setTxDate(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label style={{ color: '#047857' }}>دائن (+) [يزيد الحساب]:</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="form-input"
                    style={{
                      textAlign: 'center',
                      fontWeight: 800,
                      color: '#047857',
                      borderColor: '#a7f3d0',
                      background: '#f0fdf4',
                    }}
                    placeholder="0.00"
                    value={txCredit}
                    onChange={(e) => setTxCredit(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label style={{ color: '#047857' }}>البيان (بيان الدائن):</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="مثال: إيداع نقدي، تحصيل شيك، حوالة واردة..."
                    value={txCreditDesc}
                    onChange={(e) => setTxCreditDesc(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label style={{ color: '#b91c1c' }}>مدين (-) [ينقص الحساب]:</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="form-input"
                    style={{
                      textAlign: 'center',
                      fontWeight: 800,
                      color: '#b91c1c',
                      borderColor: '#fecaca',
                      background: '#fef2f2',
                    }}
                    placeholder="0.00"
                    value={txDebit}
                    onChange={(e) => setTxDebit(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label style={{ color: '#b91c1c' }}>البيان (بيان المدين):</label>
                  <input
                    type="text"
                    list="bankExpenseCategorySuggestions"
                    className="form-input"
                    placeholder="مثال: عمولات بنكية، حوالة مورد، سحب..."
                    value={txDebitDesc}
                    onChange={(e) => setTxDebitDesc(e.target.value)}
                  />
                  <datalist id="bankExpenseCategorySuggestions">
                    {expenseOptions.map((opt) => (
                      <option
                        key={`${opt.type}-${opt.label}`}
                        value={opt.label}
                        label={`${opt.type === 'fixed' ? 'مصاريف ثابتة' : 'مصاريف تشغيلية'}`}
                      />
                    ))}
                  </datalist>
                </div>

                <div className="form-group">
                  <label style={{ color: '#5b21b6' }}>ربط ببند المصاريف (للمدين):</label>
                  <select
                    className="form-input"
                    style={{ fontWeight: 600 }}
                    value={txManualExpense}
                    onChange={(e) => setTxManualExpense(e.target.value)}
                  >
                    <option value="auto">✨ مطابقة تلقائية حسب بيان المدين</option>
                    <option value="none">بدون ترحيل للمصاريف</option>
                    {expenseOptions.filter((o) => o.type === 'fixed').length > 0 && (
                      <optgroup label="🔵 المصاريف الثابتة">
                        {expenseOptions
                          .filter((o) => o.type === 'fixed')
                          .map((opt) => (
                            <option key={`fixed::${opt.label}`} value={`fixed::${opt.label}`}>
                              {opt.label}
                            </option>
                          ))}
                      </optgroup>
                    )}
                    {expenseOptions.filter((o) => o.type === 'operational').length > 0 && (
                      <optgroup label="🟠 المصاريف التشغيلية">
                        {expenseOptions
                          .filter((o) => o.type === 'operational')
                          .map((opt) => (
                            <option key={`operational::${opt.label}`} value={`operational::${opt.label}`}>
                              {opt.label}
                            </option>
                          ))}
                      </optgroup>
                    )}
                  </select>
                </div>

                <div>
                  <button
                    type="submit"
                    disabled={savingTx}
                    className="btn btn-primary"
                    style={{ width: '100%', height: '32px', fontWeight: 800 }}
                  >
                    {savingTx ? 'جاري الحفظ...' : '💾 تثبيت الحركة'}
                  </button>
                </div>
              </div>

              {/* Live Auto-Transfer to Expense Indicator */}
              {liveExpenseMatch && (
                <div
                  style={{
                    marginTop: '0.65rem',
                    padding: '0.5rem 0.85rem',
                    borderRadius: '6px',
                    background: '#f0fdfa',
                    border: '1.5px solid #14b8a6',
                    color: '#0f766e',
                    fontSize: '0.82rem',
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.4rem',
                  }}
                >
                  <span>
                    ✅ ترحيل تلقائي للمصاريف: سيتم نقل مبلغ المدين (
                    <span style={{ direction: 'ltr', display: 'inline-block' }}>
                      {formatMoneyNum(parseFloat(txDebit) || 0)}
                    </span>
                    ) تلقائياً إلى صفحة المصاريف ➔{' '}
                    <b>{liveExpenseMatch.type === 'fixed' ? 'المصاريف الثابتة' : 'المصاريف التشغيلية'}</b> ➔ بند{' '}
                    <b>&quot;{liveExpenseMatch.label}&quot;</b>
                  </span>
                  <span style={{ fontSize: '0.73rem', background: '#ccfbf1', padding: '2px 8px', borderRadius: '10px' }}>
                    {liveExpenseMatch.mode === 'auto' ? 'مطابقة تلقائية بالاسم' : 'ربط محدد يدوياً'}
                  </span>
                </div>
              )}
            </form>
          </div>

          {/* Filters Bar */}
          <div className="sales-filters-card" style={{ marginBottom: '0.75rem' }}>
            <div className="filters-row" style={{ gap: '0.55rem' }}>
              <div className="filter-item">
                <label>من تاريخ:</label>
                <input
                  type="date"
                  className="form-input"
                  style={{ height: '29px' }}
                  value={filterFrom}
                  onChange={(e) => setFilterFrom(e.target.value)}
                />
              </div>

              <div className="filter-item">
                <label>إلى تاريخ:</label>
                <input
                  type="date"
                  className="form-input"
                  style={{ height: '29px' }}
                  value={filterTo}
                  onChange={(e) => setFilterTo(e.target.value)}
                />
              </div>

              <div className="filter-item">
                <label>اليوم:</label>
                <select
                  className="form-input"
                  style={{ height: '29px', fontWeight: 600 }}
                  value={filterDay}
                  onChange={(e) => setFilterDay(e.target.value)}
                >
                  <option value="all">كل الأيام</option>
                  <option value="السبت">السبت</option>
                  <option value="الأحد">الأحد</option>
                  <option value="الإثنين">الإثنين</option>
                  <option value="الثلاثاء">الثلاثاء</option>
                  <option value="الأربعاء">الأربعاء</option>
                  <option value="الخميس">الخميس</option>
                  <option value="الجمعة">الجمعة</option>
                </select>
              </div>

              <div className="filter-item">
                <label>دائن / مدين:</label>
                <select
                  className="form-input"
                  style={{ height: '29px', fontWeight: 600 }}
                  value={filterType}
                  onChange={(e) => setFilterType(e.target.value)}
                >
                  <option value="all">الكل (دائن ومدين)</option>
                  <option value="credit">➕ دائن فقط (زيادة الحساب)</option>
                  <option value="debit">➖ مدين فقط (نقصان الحساب)</option>
                </select>
              </div>

              <div className="filter-item">
                <label>المصدر:</label>
                <select
                  className="form-input"
                  style={{ height: '29px', fontWeight: 600 }}
                  value={filterSource}
                  onChange={(e) => setFilterSource(e.target.value)}
                >
                  <option value="all">جميع المصادر</option>
                  <option value="daily_deposit">📑 إيداعات دفتر اليومية</option>
                  <option value="manual">🏦 حركات بنكية مباشرة</option>
                  <option value="linked_expense">💳 المرحّل للمصاريف</option>
                </select>
              </div>

              <div className="filter-item" style={{ flex: 1, minWidth: '175px' }}>
                <label>البيان:</label>
                <input
                  type="text"
                  className="form-input"
                  style={{ height: '29px', width: '100%' }}
                  placeholder="🔍 بحث في بيان الدائن أو المدين..."
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('today')}>
                  اليوم
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('week')}>
                  الأسبوع
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('month')}>
                  الشهر
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('year')}>
                  السنة
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuickDate('all')}>
                  الكل
                </button>
                <button type="button" className="btn btn-danger btn-sm" onClick={resetFilters}>
                  إعادة ضبط
                </button>
              </div>
            </div>
          </div>

          {/* Bank Movements Ledger Table */}
          <div className="card" style={{ marginBottom: 0 }}>
            <div className="card-header">
              <span className="card-title">
                📋 جدول حركات الحساب البنكي — {activeAccount.name} ({filteredMovements.length} حركة)
              </span>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={openDepositSlipsArchive}
                  style={{ color: '#0284c7', background: '#ffffff', borderColor: '#bae6fd', fontWeight: 700 }}
                  title="عرض أرشيف جميع فيش الإيداع البنكي"
                >
                  📷 أرشيف فيش الإيداع
                </button>
                <span className="mod-header-total-pill">
                  الترتيب: من الأقدم إلى الأحدث
                </span>
              </div>
            </div>
            <div className="table-responsive" style={{ maxHeight: '68vh', overflowY: 'auto' }}>
              <table className="custom-table" style={{ minWidth: '1040px' }}>
                <thead style={{ position: 'sticky', top: 0, zIndex: 5 }}>
                  <tr>
                    <th style={{ width: '48px' }}>#</th>
                    <th style={{ width: '98px' }}>اليوم</th>
                    <th style={{ width: '115px' }}>التاريخ</th>
                    <th style={{ width: '120px' }}>دائن (+)</th>
                    <th>البيان (دائن)</th>
                    <th style={{ width: '120px' }}>مدين (-)</th>
                    <th>البيان (مدين)</th>
                    <th style={{ width: '130px' }}>الرصيد التراكمي</th>
                    <th style={{ width: '125px' }}>المصدر</th>
                    <th style={{ width: '132px' }}>فيشة الإيداع</th>
                    <th style={{ width: '85px' }}>إجراء</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && filteredMovements.length === 0 ? (
                    <tr>
                      <td colSpan={11} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                        جاري تحميل حركات الحساب البنكي...
                      </td>
                    </tr>
                  ) : filteredMovements.length === 0 ? (
                    <tr>
                      <td colSpan={11} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                        لا توجد حركات مسجلة تطابق الفلاتر الحالية.
                      </td>
                    </tr>
                  ) : (
                    filteredMovements.map((m, idx) => {
                      const isOpening = m.source === 'opening';
                      const isDaily = m.source === 'daily_deposit';
                      return (
                        <tr
                          key={String(m.id)}
                          style={{
                            background: isOpening ? '#fffbeb' : isDaily ? '#f8fafc' : '#ffffff',
                          }}
                        >
                          <td style={{ textAlign: 'center', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                          <td style={{ textAlign: 'center', fontWeight: 700, color: '#1e293b' }}>
                            {m.day_name || '-'}
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 600, whiteSpace: 'nowrap' }}>
                            {m.tx_date}
                          </td>
                          <td
                            style={{
                              textAlign: 'center',
                              fontWeight: 800,
                              color: m.credit > 0 ? '#059669' : '#94a3b8',
                              background: m.credit > 0 ? '#f0fdf4' : undefined,
                              direction: 'ltr',
                            }}
                          >
                            {m.credit > 0 ? `+${formatMoneyNum(m.credit)}` : '-'}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 600, color: '#1e293b', padding: '0.35rem 0.5rem' }}>
                            {m.credit_description || <span style={{ color: '#cbd5e1' }}>-</span>}
                          </td>
                          <td
                            style={{
                              textAlign: 'center',
                              fontWeight: 800,
                              color: m.debit > 0 ? '#dc2626' : '#94a3b8',
                              background: m.debit > 0 ? '#fef2f2' : undefined,
                              direction: 'ltr',
                            }}
                          >
                            {m.debit > 0 ? `-${formatMoneyNum(m.debit)}` : '-'}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 600, color: '#1e293b', padding: '0.35rem 0.5rem' }}>
                            <div>{m.debit_description || <span style={{ color: '#cbd5e1' }}>-</span>}</div>
                            {m.matched_expense && (
                              <div style={{ marginTop: '3px' }}>
                                <span
                                  style={{
                                    display: 'inline-block',
                                    fontSize: '0.7rem',
                                    fontWeight: 800,
                                    background: '#f5f3ff',
                                    color: '#6d28d9',
                                    border: '1px solid #ddd6fe',
                                    padding: '1px 7px',
                                    borderRadius: '10px',
                                  }}
                                >
                                  💳 مرحّل تلقائياً للمصاريف ({m.matched_expense_type === 'fixed' ? 'ثابتة' : 'تشغيلية'}:{' '}
                                  {m.matched_expense_category})
                                </span>
                              </div>
                            )}
                          </td>
                          <td
                            style={{
                              textAlign: 'center',
                              fontWeight: 900,
                              color: m.running_balance >= 0 ? '#1e40af' : '#dc2626',
                              background: '#eff6ff',
                              direction: 'ltr',
                            }}
                          >
                            {formatMoneyNum(m.running_balance)}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {isOpening ? (
                              <span
                                style={{
                                  background: '#fef3c7',
                                  color: '#92400e',
                                  padding: '2px 7px',
                                  borderRadius: '5px',
                                  fontSize: '0.72rem',
                                  fontWeight: 700,
                                }}
                              >
                                🏛️ رصيد افتتاحي
                              </span>
                            ) : isDaily ? (
                              <span
                                style={{
                                  background: '#e0e7ff',
                                  color: '#3730a3',
                                  padding: '2px 7px',
                                  borderRadius: '5px',
                                  fontSize: '0.72rem',
                                  fontWeight: 700,
                                }}
                              >
                                📑 إيداع اليومية
                              </span>
                            ) : (
                              <span
                                style={{
                                  background: '#f1f5f9',
                                  color: '#334155',
                                  padding: '2px 7px',
                                  borderRadius: '5px',
                                  fontSize: '0.72rem',
                                  fontWeight: 700,
                                }}
                              >
                                🏦 حركة بنكية
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                            {!isOpening && m.credit > 0 ? (
                              <button
                                type="button"
                                onClick={() => openMovementDepositSlip(m)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '4px',
                                  padding: '3px 8px',
                                  fontSize: '0.73rem',
                                  fontWeight: 800,
                                  borderRadius: '6px',
                                  cursor: 'pointer',
                                  background: m.has_deposit_slip ? '#ecfdf5' : '#f0f9ff',
                                  border: m.has_deposit_slip ? '1px solid #10b981' : '1px solid #bae6fd',
                                  color: m.has_deposit_slip ? '#047857' : '#0284c7',
                                }}
                                title={
                                  m.has_deposit_slip
                                    ? `عرض صورة فيشة الإيداع المرفقة (${m.deposit_slip_title || 'فيشة إيداع'})`
                                    : 'إرفاق أو استعراض صورة فيشة الإيداع لهذه الحركة'
                                }
                              >
                                {m.has_deposit_slip ? '📷 عرض الفيشة ✓' : '📷 إرفاق فيشة'}
                              </button>
                            ) : (
                              <span style={{ color: '#cbd5e1', fontSize: '0.72rem' }}>-</span>
                            )}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {isDaily && m.sheet_date ? (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ padding: '2px 7px', fontSize: '0.73rem' }}
                                onClick={() => openDailySheetDate(m.sheet_date)}
                                title="فتح دفتر اليومية لهذا الإيداع"
                              >
                                اليومية
                              </button>
                            ) : m.can_delete ? (
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                style={{ padding: '2px 7px', fontSize: '0.73rem' }}
                                onClick={() => handleDeleteTransaction(m.id)}
                                title="حذف الحركة"
                              >
                                🗑️
                              </button>
                            ) : (
                              <span style={{ color: '#94a3b8', fontSize: '0.72rem' }}>-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                {filteredMovements.length > 0 && (
                  <tfoot
                    style={{
                      background: '#f1f5f9',
                      fontWeight: 900,
                      borderTop: '2px solid #94a3b8',
                      position: 'sticky',
                      bottom: 0,
                      zIndex: 4,
                    }}
                  >
                    <tr>
                      <td colSpan={3} style={{ textAlign: 'center', padding: '0.6rem' }}>
                        المجموع ({filteredMovements.length} حركة)
                      </td>
                      <td style={{ textAlign: 'center', color: '#059669', background: '#dcfce7', direction: 'ltr' }}>
                        +{formatMoneyNum(filteredTotals.credit)}
                      </td>
                      <td style={{ textAlign: 'center', color: '#64748b', fontSize: '0.76rem' }}>
                        صافي المفلتر:
                      </td>
                      <td style={{ textAlign: 'center', color: '#dc2626', background: '#fee2e2', direction: 'ltr' }}>
                        -{formatMoneyNum(filteredTotals.debit)}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 800, color: '#0f172a', direction: 'ltr' }}>
                        {formatMoneyNum(filteredTotals.net)}
                      </td>
                      <td style={{ textAlign: 'center', color: '#1e40af', background: '#dbeafe', direction: 'ltr' }}>
                        {formatMoneyNum(activeAccountDetails.summary.current_balance)}
                      </td>
                      <td colSpan={3}></td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Open / Edit Bank Account */}
      {accountModalOpen && (
        <div className="modal-overlay open" onClick={() => setAccountModalOpen(false)}>
          <div className="modal-content" style={{ maxWidth: '560px' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 style={{ fontSize: '1.02rem', fontWeight: 800, color: '#1e3a8a' }}>
                {editingAccount ? `✏️ تعديل الحساب البنكي (${editingAccount.name})` : '+ فتح حساب بنكي جديد'}
              </h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setAccountModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleSaveAccount}>
              <div className="form-grid">
                <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                  <label>اسم الحساب البنكي *</label>
                  <input
                    type="text"
                    className="form-input"
                    required
                    placeholder="مثال: حساب بنك الاتحاد - المؤسسة / الحساب الشخصي / البنك العربي..."
                    value={formAccName}
                    onChange={(e) => setFormAccName(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label>اسم البنك</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="مثال: بنك الاتحاد / البنك العربي / الإسلامي..."
                    value={formBankName}
                    onChange={(e) => setFormBankName(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label>رقم الحساب / IBAN (اختياري)</label>
                  <input
                    type="text"
                    className="form-input"
                    style={{ direction: 'ltr', textAlign: 'left' }}
                    placeholder="JO00 XXXX ..."
                    value={formAccNumber}
                    onChange={(e) => setFormAccNumber(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label>الرصيد الافتتاحي للحساب</label>
                  <input
                    type="number"
                    step="any"
                    className="form-input"
                    placeholder="0.00"
                    value={formOpeningBal}
                    onChange={(e) => setFormOpeningBal(e.target.value)}
                  />
                </div>

                <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                  <label style={{ color: '#1e40af' }}>
                    🔗 ربط ونقل الإيداعات تلقائياً من دفتر اليومية:
                  </label>
                  <select
                    className="form-input"
                    style={{ fontWeight: 700 }}
                    value={formLinkedField}
                    onChange={(e) => setFormLinkedField(e.target.value)}
                  >
                    {LINKED_FIELD_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                  <label>ملاحظات</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="ملاحظات اختيارية حول الحساب..."
                    value={formAccNotes}
                    onChange={(e) => setFormAccNotes(e.target.value)}
                  />
                </div>
              </div>

              <div
                style={{
                  padding: '0.75rem 1rem',
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: '0.5rem',
                  background: '#f8fafc',
                  borderTop: '1px solid #e2e8f0',
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setAccountModalOpen(false)}
                >
                  إلغاء
                </button>
                <button type="submit" disabled={savingAccount} className="btn btn-primary btn-sm">
                  {savingAccount ? 'جاري الحفظ...' : editingAccount ? 'حفظ التعديلات' : 'فتح الحساب البنكي'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

// Memoized outer shell so switchTab()'s imperative display toggle is never overwritten by React re-renders
const BanksSection = memo(function BanksSection() {
  return (
    <div id="tabBanksView" className="module-view" style={{ display: 'none' }}>
      <BanksContent />
    </div>
  );
});

export default BanksSection;
