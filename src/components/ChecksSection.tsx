'use client';
import React, { memo, useState, useEffect, useMemo, useCallback } from 'react';

type CheckSectionKey = 'suppliers' | 'obligations' | 'other';
type CheckStatusKey = 'pending' | 'collected' | 'bounced';

interface CheckPayment {
  id: number;
  check_id: number;
  payment_date: string;
  amount: number;
  notes: string;
  created_at?: string;
}

interface CheckRecord {
  id: number;
  check_number: string;
  section: CheckSectionKey;
  type?: string;
  party_name: string;
  bank_name: string;
  due_date: string;
  day_name: string;
  amount: number;
  paid_amount: number;
  remaining_amount: number;
  status: CheckStatusKey;
  notes: string;
  payments: CheckPayment[];
}

interface BankAccountOption {
  id: number;
  name: string;
  bank_name?: string;
}

const DAY_NAMES = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const SECTION_META: Record<
  CheckSectionKey,
  {
    label: string;
    shortLabel: string;
    icon: string;
    accent: string;
    borderColor: string;
    headerBg: string;
    badgeBg: string;
    badgeColor: string;
  }
> = {
  suppliers: {
    label: 'شيكات المورّدون',
    shortLabel: 'المورّدون',
    icon: '🚚',
    accent: '#2563eb',
    borderColor: '#bfdbfe',
    headerBg: 'linear-gradient(135deg, #1d4ed8 0%, #2563eb 100%)',
    badgeBg: '#dbeafe',
    badgeColor: '#1e40af',
  },
  obligations: {
    label: 'شيكات الالتزامات',
    shortLabel: 'الالتزامات',
    icon: '📑',
    accent: '#7c3aed',
    borderColor: '#ddd6fe',
    headerBg: 'linear-gradient(135deg, #6d28d9 0%, #7c3aed 100%)',
    badgeBg: '#ede9fe',
    badgeColor: '#5b21b6',
  },
  other: {
    label: 'شيكات أخرى',
    shortLabel: 'أخرى',
    icon: '📂',
    accent: '#0f766e',
    borderColor: '#99f6e4',
    headerBg: 'linear-gradient(135deg, #0f766e 0%, #0d9488 100%)',
    badgeBg: '#ccfbf1',
    badgeColor: '#115e59',
  },
};

const STATUS_OPTIONS: { value: CheckStatusKey; label: string; bg: string; color: string; border: string }[] = [
  { value: 'pending', label: 'قيد التحصيل', bg: '#fffbeb', color: '#b45309', border: '#fcd34d' },
  { value: 'collected', label: 'صرف', bg: '#ecfdf5', color: '#047857', border: '#6ee7b7' },
  { value: 'bounced', label: 'مرتجع', bg: '#fef2f2', color: '#b91c1c', border: '#fca5a5' },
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

function getDaysRemaining(dueDateStr: string): number | null {
  if (!dueDateStr) return null;
  const parts = String(dueDateStr).split('-');
  if (parts.length !== 3) return null;
  const due = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  if (isNaN(due.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((due.getTime() - today.getTime()) / 86400000);
}

function formatDaysRemainingText(days: number | null): string {
  if (days === null) return '-';
  if (days === 0) return 'اليوم (0 يوم)';
  if (days > 0) return `${days} يوم`;
  return `متأخر ${Math.abs(days)} يوم (${days})`;
}

function formatMoney(val: number): string {
  const n = Number(val) || 0;
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function round2(val: number): number {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function normalizeSection(sec: string | undefined): CheckSectionKey {
  if (sec === 'obligations' || sec === 'شيكات الالتزامات') return 'obligations';
  if (sec === 'other' || sec === 'شيكات أخرى') return 'other';
  return 'suppliers';
}

function normalizeStatus(status: string | undefined): CheckStatusKey {
  if (status === 'collected' || status === 'cashed' || status === 'صرف') return 'collected';
  if (status === 'bounced' || status === 'returned' || status === 'مرتجع') return 'bounced';
  return 'pending';
}

function ChecksContent() {
  const [checks, setChecks] = useState<CheckRecord[]>([]);
  const [bankOptions, setBankOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  // Filters
  const [sectionFilter, setSectionFilter] = useState<'all' | CheckSectionKey>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | CheckStatusKey>('all');
  const [bankFilter, setBankFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sectionDateFilters, setSectionDateFilters] = useState<
    Record<CheckSectionKey, { from: string; to: string }>
  >({
    suppliers: { from: '', to: '' },
    obligations: { from: '', to: '' },
    other: { from: '', to: '' },
  });

  const updateSectionDate = (secKey: CheckSectionKey, field: 'from' | 'to', value: string) => {
    setSectionDateFilters((prev) => ({
      ...prev,
      [secKey]: {
        ...prev[secKey],
        [field]: value,
      },
    }));
  };

  // Add / Edit Check Modal State
  const [checkModalOpen, setCheckModalOpen] = useState<boolean>(false);
  const [editingCheck, setEditingCheck] = useState<CheckRecord | null>(null);
  const [savingCheck, setSavingCheck] = useState<boolean>(false);

  const [formSection, setFormSection] = useState<CheckSectionKey>('suppliers');
  const [formCheckNumber, setFormCheckNumber] = useState<string>('');
  const [formPartyName, setFormPartyName] = useState<string>('');
  const [formBankName, setFormBankName] = useState<string>('');
  const [formAmount, setFormAmount] = useState<string>('');
  const [formDueDate, setFormDueDate] = useState<string>(getTodayStr());
  const [formPaidAmount, setFormPaidAmount] = useState<string>('0');
  const [formStatus, setFormStatus] = useState<CheckStatusKey>('pending');
  const [formNotes, setFormNotes] = useState<string>('');

  // Add Payment Modal State
  const [paymentModalCheckId, setPaymentModalCheckId] = useState<number | null>(null);
  const [payAmount, setPayAmount] = useState<string>('');
  const [payDate, setPayDate] = useState<string>(getTodayStr());
  const [payNotes, setPayNotes] = useState<string>('');
  const [markCashedIfPaid, setMarkCashedIfPaid] = useState<boolean>(false);
  const [savingPayment, setSavingPayment] = useState<boolean>(false);

  const fetchBankOptions = useCallback(async (): Promise<string[]> => {
    try {
      const res = await fetch('/api/modules/banks');
      if (!res.ok) return [];
      const list: BankAccountOption[] = await res.json();
      const names: string[] = [];
      const seen = new Set<string>();
      (Array.isArray(list) ? list : []).forEach((acc) => {
        const accName = String(acc.name || '').trim();
        const bankLabel = String(acc.bank_name || '').trim();
        const display =
          accName && bankLabel && bankLabel !== accName
            ? `${accName} - ${bankLabel}`
            : accName || bankLabel;
        if (display && !seen.has(display)) {
          seen.add(display);
          names.push(display);
        }
      });
      setBankOptions(names);
      return names;
    } catch (err) {
      console.error('Error loading banks for checks dropdown:', err);
      return [];
    }
  }, []);

  const loadChecksData = useCallback(async () => {
    setLoading(true);
    try {
      const [checksRes] = await Promise.all([fetch('/api/modules/checks'), fetchBankOptions()]);
      const data = checksRes.ok ? await checksRes.json() : [];
      const safeList: CheckRecord[] = (Array.isArray(data) ? data : []).map((c: any) => {
        const amt = round2(Number(c.amount || 0));
        const paid = round2(Number(c.paid_amount || 0));
        const rem = round2(amt - paid);
        const normStatus = normalizeStatus(c.status);
        const effStatus: CheckStatusKey = amt > 0 && rem <= 0 && normStatus === 'pending' ? 'collected' : normStatus;
        return {
          ...c,
          id: Number(c.id),
          check_number: String(c.check_number || ''),
          section: normalizeSection(c.section),
          party_name: String(c.party_name || ''),
          bank_name: String(c.bank_name || ''),
          due_date: String(c.due_date || ''),
          day_name: getArabicDayName(c.due_date) || String(c.day_name || ''),
          amount: amt,
          paid_amount: paid,
          remaining_amount: rem,
          status: effStatus,
          notes: String(c.notes || ''),
          payments: Array.isArray(c.payments) ? c.payments : [],
        };
      });
      setChecks(safeList);
    } catch (err) {
      console.error('Error loading checks:', err);
    } finally {
      setLoading(false);
    }
  }, [fetchBankOptions]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as any).loadChecksTab = loadChecksData;
    loadChecksData();
  }, [loadChecksData]);

  // Combined bank dropdown choices: all banks from Banks page + "كمبيالة"
  const dropdownBanks = useMemo(() => {
    const list = [...bankOptions];
    if (!list.includes('كمبيالة')) {
      list.push('كمبيالة');
    }
    return list;
  }, [bankOptions]);

  // Include current editing check's bank if it's a legacy custom name not in the list
  const modalBankChoices = useMemo(() => {
    const list = [...dropdownBanks];
    const current = formBankName.trim();
    if (current && !list.includes(current)) {
      list.unshift(current);
    }
    return list;
  }, [dropdownBanks, formBankName]);

  // Filtered checks
  const filteredChecks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return checks.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (bankFilter !== 'all' && c.bank_name !== bankFilter) return false;
      if (q) {
        const hay = [
          c.check_number,
          c.party_name,
          c.bank_name,
          c.due_date,
          c.day_name,
          c.notes,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [checks, statusFilter, bankFilter, searchQuery]);

  const filterBySectionDate = useCallback(
    (list: CheckRecord[], secKey: CheckSectionKey) => {
      const { from, to } = sectionDateFilters[secKey];
      return list.filter((c) => {
        if (c.section !== secKey) return false;
        const d = c.due_date || '';
        if (from && (!d || d < from)) return false;
        if (to && (!d || d > to)) return false;
        return true;
      });
    },
    [sectionDateFilters]
  );

  const supplierChecks = useMemo(
    () => filterBySectionDate(filteredChecks, 'suppliers'),
    [filteredChecks, filterBySectionDate]
  );
  const obligationChecks = useMemo(
    () => filterBySectionDate(filteredChecks, 'obligations'),
    [filteredChecks, filterBySectionDate]
  );
  const otherChecks = useMemo(
    () => filterBySectionDate(filteredChecks, 'other'),
    [filteredChecks, filterBySectionDate]
  );

  // Totals for KPI cards
  const kpiStats = useMemo(() => {
    let totalAmount = 0;
    let totalPaid = 0;
    let totalRemaining = 0;
    let suppliersTotal = 0;
    let obligationsTotal = 0;
    let otherTotal = 0;

    [...supplierChecks, ...obligationChecks, ...otherChecks].forEach((c) => {
      const amt = round2(c.amount);
      const paid = round2(c.paid_amount);
      const rem = round2(amt - paid);
      totalAmount += amt;
      totalPaid += paid;
      totalRemaining += rem;
      if (c.section === 'suppliers') suppliersTotal += amt;
      else if (c.section === 'obligations') obligationsTotal += amt;
      else otherTotal += amt;
    });

    return {
      totalAmount: round2(totalAmount),
      totalPaid: round2(totalPaid),
      totalRemaining: round2(totalRemaining),
      suppliersTotal: round2(suppliersTotal),
      obligationsTotal: round2(obligationsTotal),
      otherTotal: round2(otherTotal),
    };
  }, [supplierChecks, obligationChecks, otherChecks]);

  // Counts across all checks (for tab badges)
  const sectionCounts = useMemo(() => {
    let suppliers = 0;
    let obligations = 0;
    let other = 0;
    checks.forEach((c) => {
      if (c.section === 'suppliers') suppliers++;
      else if (c.section === 'obligations') obligations++;
      else other++;
    });
    return { suppliers, obligations, other, all: checks.length };
  }, [checks]);

  // Live computed fields for Add/Edit modal
  const modalDayName = useMemo(() => getArabicDayName(formDueDate) || '-', [formDueDate]);
  const modalDaysRemaining = useMemo(() => getDaysRemaining(formDueDate), [formDueDate]);
  const modalRemainingAmount = useMemo(() => {
    const amt = parseFloat(formAmount) || 0;
    const paid = parseFloat(formPaidAmount) || 0;
    return round2(amt - paid);
  }, [formAmount, formPaidAmount]);

  // Open Add Check modal
  const openAddCheckModal = async (defaultSection: CheckSectionKey = 'suppliers') => {
    const freshBanks = await fetchBankOptions();
    setEditingCheck(null);
    setFormSection(defaultSection);
    setFormCheckNumber('');
    setFormPartyName('');
    setFormBankName(freshBanks[0] || bankOptions[0] || 'كمبيالة');
    setFormAmount('');
    setFormDueDate(getTodayStr());
    setFormPaidAmount('0');
    setFormStatus('pending');
    setFormNotes('');
    setCheckModalOpen(true);
  };

  // Open Edit Check modal
  const openEditCheckModal = async (chk: CheckRecord) => {
    const freshBanks = await fetchBankOptions();
    setEditingCheck(chk);
    setFormSection(chk.section);
    setFormCheckNumber(chk.check_number || '');
    setFormPartyName(chk.party_name || '');
    setFormBankName(chk.bank_name || freshBanks[0] || bankOptions[0] || 'كمبيالة');
    setFormAmount(String(chk.amount ?? 0));
    setFormDueDate(chk.due_date || getTodayStr());
    setFormPaidAmount(String(chk.paid_amount ?? 0));
    setFormStatus(chk.status || 'pending');
    setFormNotes(chk.notes || '');
    setCheckModalOpen(true);
  };

  // Save (Add or Edit) Check
  const handleSaveCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formPartyName.trim()) {
      alert('يرجى إدخال اسم المستفيد');
      return;
    }
    const amtNum = parseFloat(formAmount);
    if (isNaN(amtNum) || amtNum < 0) {
      alert('يرجى إدخال قيمة الشيك بشكل صحيح');
      return;
    }
    if (!formDueDate) {
      alert('يرجى تحديد تاريخ الشيك');
      return;
    }

    setSavingCheck(true);
    try {
      const payload = {
        section: formSection,
        check_number: formCheckNumber.trim(),
        party_name: formPartyName.trim(),
        bank_name: formBankName.trim() || 'كمبيالة',
        amount: round2(amtNum),
        due_date: formDueDate,
        day_name: getArabicDayName(formDueDate),
        paid_amount: round2(parseFloat(formPaidAmount) || 0),
        status: formStatus,
        notes: formNotes.trim(),
      };

      const url = editingCheck ? `/api/modules/checks/${editingCheck.id}` : '/api/modules/checks';
      const method = editingCheck ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || 'تعذر حفظ الشيك');

      setCheckModalOpen(false);
      setEditingCheck(null);
      if (typeof (window as any).showToast === 'function') {
        const secLabel = SECTION_META[formSection].label;
        (window as any).showToast(
          editingCheck
            ? `تم تعديل الشيك ونقله إلى (${secLabel}) بنجاح`
            : `تمت إضافة الشيك إلى (${secLabel}) بنجاح`
        );
      }
      await loadChecksData();
    } catch (err: any) {
      alert(err.message || 'حدث خطأ أثناء حفظ الشيك');
    } finally {
      setSavingCheck(false);
    }
  };

  // Inline Status Change
  const handleStatusChange = async (checkId: number, newStatus: CheckStatusKey) => {
    try {
      const res = await fetch(`/api/modules/checks/${checkId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) throw new Error('تعذر تحديث حالة الشيك');
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('تم تحديث حالة الشيك بنجاح');
      }
      await loadChecksData();
    } catch (err: any) {
      alert(err.message || 'حدث خطأ أثناء تحديث الحالة');
    }
  };

  // Delete Check
  const handleDeleteCheck = async (chk: CheckRecord) => {
    if (
      !confirm(
        `هل أنت متأكد من مسح الشيك رقم (${chk.check_number}) للمستفيد "${chk.party_name}"؟`
      )
    ) {
      return;
    }
    try {
      const res = await fetch(`/api/modules/checks/${chk.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('تعذر مسح الشيك');
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('تم مسح الشيك بنجاح');
      }
      await loadChecksData();
    } catch (err: any) {
      alert(err.message || 'حدث خطأ أثناء المسح');
    }
  };

  // Active check for payment modal
  const activePaymentCheck = useMemo(
    () => (paymentModalCheckId !== null ? checks.find((c) => c.id === paymentModalCheckId) || null : null),
    [checks, paymentModalCheckId]
  );

  const openPaymentModal = (chk: CheckRecord) => {
    setPaymentModalCheckId(chk.id);
    setPayAmount('');
    setPayDate(getTodayStr());
    setPayNotes('');
    setMarkCashedIfPaid(true);
  };

  const handleAddPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePaymentCheck) return;
    const amt = parseFloat(payAmount);
    if (isNaN(amt) || amt <= 0) {
      alert('يرجى إدخال قيمة دفعة أكبر من صفر');
      return;
    }

    setSavingPayment(true);
    try {
      const res = await fetch(`/api/modules/checks/${activePaymentCheck.id}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: round2(amt),
          payment_date: payDate || getTodayStr(),
          notes: payNotes.trim(),
          mark_cashed_if_paid: markCashedIfPaid,
        }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || 'تعذر تسجيل الدفعة');

      setPayAmount('');
      setPayNotes('');
      setMarkCashedIfPaid(false);
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast(
          `تمت إضافة دفعة بقيمة (${formatMoney(amt)}) للشيك رقم ${activePaymentCheck.check_number}`
        );
      }
      await loadChecksData();
    } catch (err: any) {
      alert(err.message || 'حدث خطأ أثناء تسجيل الدفعة');
    } finally {
      setSavingPayment(false);
    }
  };

  const handleDeletePayment = async (payment: CheckPayment) => {
    if (!confirm(`هل أنت متأكد من حذف الدفعة بقيمة (${formatMoney(payment.amount)})؟`)) return;
    try {
      const res = await fetch(`/api/modules/checks/payments/${payment.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('تعذر حذف الدفعة');
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('تم حذف الدفعة وتحديث المتبقي من الشيك');
      }
      await loadChecksData();
    } catch (err: any) {
      alert(err.message || 'حدث خطأ أثناء حذف الدفعة');
    }
  };

  const renderDaysBadge = (chk: CheckRecord) => {
    const remaining = round2(chk.amount - chk.paid_amount);
    if (chk.amount > 0 && remaining <= 0) {
      return (
        <span
          style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '12px',
            fontSize: '0.75rem',
            fontWeight: 800,
            background: '#ecfdf5',
            color: '#047857',
            border: '1px solid #a7f3d0',
            whiteSpace: 'nowrap',
          }}
        >
          ✓ تم التسديد
        </span>
      );
    }

    if (chk.status === 'collected') {
      return (
        <span
          style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '12px',
            fontSize: '0.75rem',
            fontWeight: 800,
            background: '#ecfdf5',
            color: '#047857',
            border: '1px solid #a7f3d0',
            whiteSpace: 'nowrap',
          }}
        >
          ✓ تم الصرف
        </span>
      );
    }

    const days = getDaysRemaining(chk.due_date);
    if (days === null) return <span style={{ color: '#94a3b8' }}>-</span>;

    if (days < 0) {
      return (
        <span
          style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '12px',
            fontSize: '0.75rem',
            fontWeight: 800,
            background: '#fef2f2',
            color: '#b91c1c',
            border: '1px solid #fecaca',
            whiteSpace: 'nowrap',
          }}
        >
          متأخر {Math.abs(days)} يوم
        </span>
      );
    }
    if (days === 0) {
      return (
        <span
          style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '12px',
            fontSize: '0.75rem',
            fontWeight: 800,
            background: '#fffbeb',
            color: '#b45309',
            border: '1px solid #fde68a',
            whiteSpace: 'nowrap',
          }}
        >
          اليوم (0)
        </span>
      );
    }
    if (days <= 7) {
      return (
        <span
          style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '12px',
            fontSize: '0.75rem',
            fontWeight: 800,
            background: '#fff7ed',
            color: '#c2410c',
            border: '1px solid #fed7aa',
            whiteSpace: 'nowrap',
          }}
        >
          {days} يوم
        </span>
      );
    }
    return (
      <span
        style={{
          display: 'inline-block',
          padding: '2px 8px',
          borderRadius: '12px',
          fontSize: '0.75rem',
          fontWeight: 800,
          background: '#eff6ff',
          color: '#1d4ed8',
          border: '1px solid #bfdbfe',
          whiteSpace: 'nowrap',
        }}
      >
        {days} يوم
      </span>
    );
  };

  const renderSectionTable = (secKey: CheckSectionKey, rows: CheckRecord[]) => {
    const meta = SECTION_META[secKey];
    const dateRange = sectionDateFilters[secKey];
    const hasDateFilter = Boolean(dateRange.from || dateRange.to);
    let sumAmount = 0;
    let sumPaid = 0;
    let sumRemaining = 0;
    rows.forEach((r) => {
      sumAmount += round2(r.amount);
      sumPaid += round2(r.paid_amount);
      sumRemaining += round2(r.amount - r.paid_amount);
    });

    return (
      <div
        key={secKey}
        className="card"
        style={{
          marginBottom: '1rem',
          border: `1.5px solid ${meta.borderColor}`,
          borderRadius: '10px',
          overflow: 'hidden',
          boxShadow: '0 2px 6px rgba(15, 23, 42, 0.05)',
        }}
      >
        <div
          className="card-header"
          style={{
            background: meta.headerBg,
            color: '#ffffff',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.6rem',
            padding: '0.65rem 1rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '1.05rem', fontWeight: 900 }}>
              {meta.icon} {meta.label}
            </span>
            <span
              style={{
                background: 'rgba(255,255,255,0.2)',
                color: '#ffffff',
                padding: '2px 9px',
                borderRadius: '12px',
                fontSize: '0.78rem',
                fontWeight: 800,
              }}
            >
              {rows.length} شيك
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', fontSize: '0.82rem', fontWeight: 800 }}>
            <span style={{ background: 'rgba(255,255,255,0.16)', padding: '3px 9px', borderRadius: '6px' }}>
              القيمة: {formatMoney(sumAmount)}
            </span>
            <span style={{ background: 'rgba(255,255,255,0.16)', padding: '3px 9px', borderRadius: '6px' }}>
              الدفعات: {formatMoney(sumPaid)}
            </span>
            <span style={{ background: 'rgba(255,255,255,0.24)', padding: '3px 9px', borderRadius: '6px' }}>
              المتبقي: {formatMoney(sumRemaining)}
            </span>
            <button
              type="button"
              onClick={() => openAddCheckModal(secKey)}
              style={{
                background: '#ffffff',
                color: meta.accent,
                border: 'none',
                borderRadius: '6px',
                padding: '4px 10px',
                fontSize: '0.78rem',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              + إضافة شيك هنا
            </button>
          </div>
        </div>

        {/* Per-Section Date Range Filter (من تاريخ / إلى تاريخ) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.5rem',
            padding: '0.5rem 0.9rem',
            background: '#f8fafc',
            borderBottom: '1px solid #e2e8f0',
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              flexWrap: 'wrap',
              fontSize: '0.82rem',
              fontWeight: 700,
            }}
          >
            <label style={{ color: '#475569', fontWeight: 700 }}>من تاريخ:</label>
            <input
              type="date"
              className="form-input"
              style={{
                height: '32px',
                padding: '2px 10px',
                fontSize: '0.84rem',
                width: 'auto',
                borderRadius: '8px',
                background: '#ffffff',
                border: '1px solid #cbd5e1',
              }}
              value={dateRange.from}
              onChange={(e) => updateSectionDate(secKey, 'from', e.target.value)}
            />
            <label style={{ color: '#475569', fontWeight: 700, marginRight: '0.35rem' }}>إلى تاريخ:</label>
            <input
              type="date"
              className="form-input"
              style={{
                height: '32px',
                padding: '2px 10px',
                fontSize: '0.84rem',
                width: 'auto',
                borderRadius: '8px',
                background: '#ffffff',
                border: '1px solid #cbd5e1',
              }}
              value={dateRange.to}
              onChange={(e) => updateSectionDate(secKey, 'to', e.target.value)}
            />
            {hasDateFilter && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ height: '30px', padding: '0 10px', fontSize: '0.76rem' }}
                onClick={() =>
                  setSectionDateFilters((prev) => ({
                    ...prev,
                    [secKey]: { from: '', to: '' },
                  }))
                }
              >
                ✕ مسح التاريخ
              </button>
            )}
          </div>
          {hasDateFilter && (
            <span style={{ fontSize: '0.76rem', fontWeight: 700, color: meta.accent }}>
              عرض الشيكات المفلترة بالتاريخ ({rows.length} شيك)
            </span>
          )}
        </div>

        <div className="table-responsive">
          <table className="custom-table" style={{ fontSize: '0.82rem', margin: 0 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>رقم الشيك</th>
                <th style={{ textAlign: 'center', minWidth: '130px' }}>اسم المستفيد</th>
                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>مسحوب على بنك</th>
                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>قيمة الشيك</th>
                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>تاريخ الشيك</th>
                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>اليوم</th>
                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>متبقي على تحصيله / يوم</th>
                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>الدفعات</th>
                <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>المتبقي من الشيك</th>
                <th style={{ textAlign: 'center', width: '122px' }}>حالة الشيك</th>
                <th style={{ textAlign: 'center', minWidth: '120px' }}>ملاحظات</th>
                <th style={{ textAlign: 'center', width: '120px', whiteSpace: 'nowrap' }}>إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={12} style={{ textAlign: 'center', padding: '1.6rem', color: '#64748b', fontWeight: 600 }}>
                    لا توجد شيكات مسجلة في قسم ({meta.label}) حالياً.
                  </td>
                </tr>
              ) : (
                rows.map((c) => {
                  const remaining = round2(c.amount - c.paid_amount);
                  const statusStyle =
                    STATUS_OPTIONS.find((s) => s.value === c.status) || STATUS_OPTIONS[0];
                  return (
                    <tr key={c.id}>
                      <td style={{ textAlign: 'center', fontWeight: 800, color: '#1e40af', whiteSpace: 'nowrap' }}>
                        {c.check_number}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 700, color: '#0f172a' }}>
                        {c.party_name}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {c.bank_name === 'كمبيالة' ? (
                          <span
                            style={{
                              background: '#fef3c7',
                              color: '#92400e',
                              padding: '2px 8px',
                              borderRadius: '6px',
                              fontSize: '0.76rem',
                              fontWeight: 800,
                            }}
                          >
                            📜 كمبيالة
                          </span>
                        ) : (
                          c.bank_name || '-'
                        )}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 800, color: '#0f172a', direction: 'ltr' }}>
                        {formatMoney(c.amount)}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 600, color: '#334155', whiteSpace: 'nowrap' }}>
                        {c.due_date || '-'}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 700, color: '#475569', whiteSpace: 'nowrap' }}>
                        {c.day_name || getArabicDayName(c.due_date) || '-'}
                      </td>
                      <td style={{ textAlign: 'center' }}>{renderDaysBadge(c)}</td>
                      <td
                        style={{
                          textAlign: 'center',
                          fontWeight: 800,
                          color: c.paid_amount > 0 ? '#059669' : '#94a3b8',
                          direction: 'ltr',
                        }}
                      >
                        {formatMoney(c.paid_amount)}
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          fontWeight: 900,
                          color: remaining > 0 ? '#dc2626' : '#059669',
                          background: remaining > 0 ? '#fef2f2' : '#f0fdf4',
                          direction: 'ltr',
                        }}
                      >
                        {formatMoney(remaining)}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <select
                          className="form-input"
                          value={c.status}
                          onChange={(e) => handleStatusChange(c.id, e.target.value as CheckStatusKey)}
                          style={{
                            height: '28px',
                            padding: '0 6px',
                            fontSize: '0.76rem',
                            fontWeight: 800,
                            borderRadius: '6px',
                            background: statusStyle.bg,
                            color: statusStyle.color,
                            border: `1px solid ${statusStyle.border}`,
                            minWidth: '104px',
                          }}
                        >
                          {STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td
                        style={{
                          textAlign: 'center',
                          fontSize: '0.78rem',
                          color: '#475569',
                          maxWidth: '180px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={c.notes || ''}
                      >
                        {c.notes || '-'}
                      </td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          {/* 1. إضافة دفعة للشيك */}
                          <button
                            type="button"
                            title="إضافة دفعة للشيك"
                            onClick={() => openPaymentModal(c)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: '28px',
                              height: '28px',
                              borderRadius: '6px',
                              border: '1px solid #86efac',
                              background: '#ecfdf5',
                              color: '#047857',
                              cursor: 'pointer',
                            }}
                          >
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                              <circle cx="12" cy="12" r="9" />
                              <line x1="12" y1="8" x2="12" y2="16" />
                              <line x1="8" y1="12" x2="16" y2="12" />
                            </svg>
                          </button>

                          {/* 2. تعديل */}
                          <button
                            type="button"
                            title="تعديل الشيك"
                            onClick={() => openEditCheckModal(c)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: '28px',
                              height: '28px',
                              borderRadius: '6px',
                              border: '1px solid #bfdbfe',
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              cursor: 'pointer',
                            }}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                            </svg>
                          </button>

                          {/* 3. مسح */}
                          <button
                            type="button"
                            title="مسح الشيك"
                            onClick={() => handleDeleteCheck(c)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: '28px',
                              height: '28px',
                              borderRadius: '6px',
                              border: '1px solid #fecaca',
                              background: '#fef2f2',
                              color: '#dc2626',
                              cursor: 'pointer',
                            }}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            </svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot style={{ background: '#f1f5f9', fontWeight: 900, borderTop: '2px solid #cbd5e1' }}>
                <tr>
                  <td colSpan={3} style={{ textAlign: 'center', padding: '0.55rem', color: '#0f172a' }}>
                    إجمالي {meta.label} ({rows.length} شيك)
                  </td>
                  <td style={{ textAlign: 'center', color: '#0f172a', direction: 'ltr' }}>
                    {formatMoney(sumAmount)}
                  </td>
                  <td colSpan={3}></td>
                  <td style={{ textAlign: 'center', color: '#059669', background: '#dcfce7', direction: 'ltr' }}>
                    {formatMoney(sumPaid)}
                  </td>
                  <td style={{ textAlign: 'center', color: '#dc2626', background: '#fee2e2', direction: 'ltr' }}>
                    {formatMoney(sumRemaining)}
                  </td>
                  <td colSpan={3}></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    );
  };

  const resetFilters = () => {
    setSectionFilter('all');
    setStatusFilter('all');
    setBankFilter('all');
    setSearchQuery('');
    setSectionDateFilters({
      suppliers: { from: '', to: '' },
      obligations: { from: '', to: '' },
      other: { from: '', to: '' },
    });
  };

  const showSuppliersSection = sectionFilter === 'all' || sectionFilter === 'suppliers';
  const showObligationsSection = sectionFilter === 'all' || sectionFilter === 'obligations';
  const showOtherSection =
    sectionFilter === 'other' ||
    (sectionFilter === 'all' &&
      (sectionCounts.other > 0 ||
        Boolean(sectionDateFilters.other.from || sectionDateFilters.other.to)));

  return (
    <>
      {/* Header */}
      <div className="module-header" style={{ flexWrap: 'wrap', gap: '0.6rem' }}>
        <span className="module-title">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#7c3aed" strokeWidth="2.4">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="16" y1="13" x2="8" y2="13" />
            <line x1="16" y1="17" x2="8" y2="17" />
          </svg>
          حافظة وسجل الشيكات (شيكات المورّدون وشيكات الالتزامات)
        </span>
        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadChecksData} disabled={loading}>
            🔄 تحديث البيانات
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.print()}>
            🖨️ طباعة
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openAddCheckModal('suppliers')}>
            + إضافة شيك جديد
          </button>
        </div>
      </div>

      {/* Section Switcher & Filters */}
      <div
        className="card"
        style={{
          marginBottom: '0.8rem',
          padding: '0.7rem 0.95rem',
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '10px',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', marginBottom: '0.6rem' }}>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => setSectionFilter('all')}
              style={{
                padding: '5px 12px',
                fontSize: '0.8rem',
                fontWeight: 800,
                borderRadius: '7px',
                cursor: 'pointer',
                border: sectionFilter === 'all' ? '1.5px solid #0f172a' : '1px solid #cbd5e1',
                background: sectionFilter === 'all' ? '#0f172a' : '#f8fafc',
                color: sectionFilter === 'all' ? '#ffffff' : '#334155',
              }}
            >
              📋 كل الأقسام ({sectionCounts.all})
            </button>

            {(['suppliers', 'obligations', 'other'] as CheckSectionKey[]).map((key) => {
              const meta = SECTION_META[key];
              const isSel = sectionFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSectionFilter(key)}
                  style={{
                    padding: '5px 12px',
                    fontSize: '0.8rem',
                    fontWeight: 800,
                    borderRadius: '7px',
                    cursor: 'pointer',
                    border: isSel ? `1.5px solid ${meta.accent}` : `1px solid ${meta.borderColor}`,
                    background: isSel ? meta.accent : meta.badgeBg,
                    color: isSel ? '#ffffff' : meta.badgeColor,
                  }}
                >
                  {meta.icon} {meta.label} ({sectionCounts[key]})
                </button>
              );
            })}
          </div>

          <div style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: 700 }}>
            💡 المتبقي من الشيك = قيمة الشيك − الدفعات | الإشارات: ➕ دفعة • ✏️ تعديل • 🗑️ مسح
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.55rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569' }}>الحالة:</label>
            <select
              className="form-input"
              style={{ height: '30px', fontSize: '0.8rem', borderRadius: '6px', width: 'auto' }}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | CheckStatusKey)}
            >
              <option value="all">كل الحالات</option>
              {STATUS_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569' }}>البنك:</label>
            <select
              className="form-input"
              style={{ height: '30px', fontSize: '0.8rem', borderRadius: '6px', width: 'auto' }}
              value={bankFilter}
              onChange={(e) => setBankFilter(e.target.value)}
            >
              <option value="all">كل البنوك والكمبيالات</option>
              {dropdownBanks.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div style={{ flex: 1, minWidth: '180px' }}>
            <input
              type="text"
              className="form-input"
              style={{ height: '30px', fontSize: '0.8rem', borderRadius: '6px', width: '100%' }}
              placeholder="🔍 بحث برقم الشيك، اسم المستفيد، البنك، أو الملاحظات..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {(sectionFilter !== 'all' || statusFilter !== 'all' || bankFilter !== 'all' || searchQuery) && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={resetFilters}>
              إعادة ضبط
            </button>
          )}
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div
        className="module-kpi-grid"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', marginBottom: '0.95rem', gap: '0.6rem' }}
      >
        <div className="kpi-card" style={{ borderRight: '4px solid #2563eb', background: '#eff6ff', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#1e40af', fontWeight: 800, fontSize: '0.84rem' }}>
            🚚 شيكات المورّدون
          </span>
          <span className="kpi-value" style={{ color: '#1d4ed8', fontSize: '1.35rem' }}>
            {formatMoney(kpiStats.suppliersTotal)}
          </span>
        </div>

        <div className="kpi-card" style={{ borderRight: '4px solid #7c3aed', background: '#f5f3ff', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#5b21b6', fontWeight: 800, fontSize: '0.84rem' }}>
            📑 شيكات الالتزامات
          </span>
          <span className="kpi-value" style={{ color: '#6d28d9', fontSize: '1.35rem' }}>
            {formatMoney(kpiStats.obligationsTotal)}
          </span>
        </div>

        <div className="kpi-card" style={{ borderRight: '4px solid #0f172a', background: '#f8fafc', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#334155', fontWeight: 800, fontSize: '0.84rem' }}>
            💵 إجمالي قيمة الشيكات
          </span>
          <span className="kpi-value" style={{ color: '#0f172a', fontSize: '1.35rem' }}>
            {formatMoney(kpiStats.totalAmount)}
          </span>
        </div>

        <div className="kpi-card" style={{ borderRight: '4px solid #059669', background: '#ecfdf5', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#065f46', fontWeight: 800, fontSize: '0.84rem' }}>
            ✅ إجمالي الدفعات
          </span>
          <span className="kpi-value" style={{ color: '#059669', fontSize: '1.35rem' }}>
            {formatMoney(kpiStats.totalPaid)}
          </span>
        </div>

        <div className="kpi-card" style={{ borderRight: '4px solid #dc2626', background: '#fef2f2', padding: '0.7rem' }}>
          <span className="kpi-title" style={{ color: '#991b1b', fontWeight: 800, fontSize: '0.84rem' }}>
            ⏳ المتبقي من الشيكات
          </span>
          <span className="kpi-value" style={{ color: '#dc2626', fontSize: '1.35rem' }}>
            {formatMoney(kpiStats.totalRemaining)}
          </span>
        </div>
      </div>

      {/* Sections Tables */}
      {showSuppliersSection && renderSectionTable('suppliers', supplierChecks)}
      {showObligationsSection && renderSectionTable('obligations', obligationChecks)}
      {showOtherSection && renderSectionTable('other', otherChecks)}

      {/* Modal: Add / Edit Check */}
      {checkModalOpen && (
        <div className="modal-overlay open" onClick={() => setCheckModalOpen(false)}>
          <div
            className="modal-content"
            style={{ maxWidth: '680px', width: '95%' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: '#1e3a8a' }}>
                {editingCheck ? `✏️ تعديل الشيك (${editingCheck.check_number})` : '+ إضافة شيك جديد'}
              </h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setCheckModalOpen(false)}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveCheck}>
              <div className="form-grid" style={{ padding: '0.9rem 1rem' }}>
                {/* 1- القسم */}
                <div className="form-group">
                  <label>1- القسم *</label>
                  <select
                    className="form-input"
                    required
                    value={formSection}
                    onChange={(e) => setFormSection(e.target.value as CheckSectionKey)}
                  >
                    <option value="suppliers">شيكات المورّدون</option>
                    <option value="obligations">شيكات الالتزامات</option>
                    <option value="other">شيكات أخرى</option>
                  </select>
                </div>

                {/* 2- رقم الشيك */}
                <div className="form-group">
                  <label>2- رقم الشيك *</label>
                  <input
                    type="text"
                    className="form-input"
                    required
                    placeholder="مثال: CHK-1001 أو رقم الشيك"
                    value={formCheckNumber}
                    onChange={(e) => setFormCheckNumber(e.target.value)}
                  />
                </div>

                {/* 3- اسم المستفيد */}
                <div className="form-group">
                  <label>3- اسم المستفيد *</label>
                  <input
                    type="text"
                    className="form-input"
                    required
                    placeholder="اسم المورد أو الجهة المستفيدة"
                    value={formPartyName}
                    onChange={(e) => setFormPartyName(e.target.value)}
                  />
                </div>

                {/* 4- مسحوب على بنك */}
                <div className="form-group">
                  <label>4- مسحوب على بنك *</label>
                  <select
                    className="form-input"
                    required
                    value={formBankName}
                    onChange={(e) => setFormBankName(e.target.value)}
                  >
                    {modalBankChoices.map((bank) => (
                      <option key={bank} value={bank}>
                        {bank === 'كمبيالة' ? '📜 كمبيالة' : `🏦 ${bank}`}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 5- قيمة الشيك */}
                <div className="form-group">
                  <label>5- قيمة الشيك *</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="form-input"
                    required
                    placeholder="0.00"
                    value={formAmount}
                    onChange={(e) => {
                      const nextAmtStr = e.target.value;
                      setFormAmount(nextAmtStr);
                      const a = parseFloat(nextAmtStr) || 0;
                      const p = parseFloat(formPaidAmount) || 0;
                      if (a > 0 && round2(a - p) <= 0 && formStatus === 'pending') {
                        setFormStatus('collected');
                      } else if (a > 0 && round2(a - p) > 0 && formStatus === 'collected') {
                        setFormStatus('pending');
                      }
                    }}
                  />
                </div>

                {/* 6- تاريخ الشيك */}
                <div className="form-group">
                  <label>6- تاريخ الشيك (تاريخ الاستحقاق) *</label>
                  <input
                    type="date"
                    className="form-input"
                    required
                    value={formDueDate}
                    onChange={(e) => setFormDueDate(e.target.value)}
                  />
                </div>

                {/* 7- اليوم */}
                <div className="form-group">
                  <label>7- اليوم (يوم الاستحقاق)</label>
                  <input
                    type="text"
                    className="form-input"
                    readOnly
                    value={modalDayName}
                    style={{ background: '#f8fafc', fontWeight: 800, color: '#1e3a8a' }}
                  />
                </div>

                {/* 8- متبقي على تحصيله / يوم */}
                <div className="form-group">
                  <label>8- متبقي على تحصيله / يوم</label>
                  <input
                    type="text"
                    className="form-input"
                    readOnly
                    value={
                      (parseFloat(formAmount) || 0) > 0 && modalRemainingAmount <= 0
                        ? 'تم التسديد'
                        : formatDaysRemainingText(modalDaysRemaining)
                    }
                    style={{
                      background:
                        (parseFloat(formAmount) || 0) > 0 && modalRemainingAmount <= 0
                          ? '#ecfdf5'
                          : modalDaysRemaining !== null && modalDaysRemaining < 0
                          ? '#fef2f2'
                          : modalDaysRemaining === 0
                          ? '#fffbeb'
                          : '#eff6ff',
                      fontWeight: 800,
                      color:
                        (parseFloat(formAmount) || 0) > 0 && modalRemainingAmount <= 0
                          ? '#047857'
                          : modalDaysRemaining !== null && modalDaysRemaining < 0
                          ? '#b91c1c'
                          : modalDaysRemaining === 0
                          ? '#b45309'
                          : '#1d4ed8',
                    }}
                  />
                </div>

                {/* 9- الدفعات */}
                <div className="form-group">
                  <label>9- الدفعات</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="form-input"
                    placeholder="0.00"
                    value={formPaidAmount}
                    onChange={(e) => {
                      const nextPaidStr = e.target.value;
                      setFormPaidAmount(nextPaidStr);
                      const a = parseFloat(formAmount) || 0;
                      const p = parseFloat(nextPaidStr) || 0;
                      if (a > 0 && round2(a - p) <= 0 && formStatus === 'pending') {
                        setFormStatus('collected');
                      } else if (a > 0 && round2(a - p) > 0 && formStatus === 'collected') {
                        setFormStatus('pending');
                      }
                    }}
                  />
                </div>

                {/* 10- المتبقي من الشيك */}
                <div className="form-group">
                  <label>10- المتبقي من الشيك (القيمة − الدفعات)</label>
                  <input
                    type="text"
                    className="form-input"
                    readOnly
                    value={formatMoney(modalRemainingAmount)}
                    style={{
                      background: modalRemainingAmount > 0 ? '#fef2f2' : '#ecfdf5',
                      color: modalRemainingAmount > 0 ? '#dc2626' : '#059669',
                      fontWeight: 900,
                      direction: 'ltr',
                      textAlign: 'right',
                    }}
                  />
                </div>

                {/* 11- حالة الشيك */}
                <div className="form-group">
                  <label>11- حالة الشيك *</label>
                  <select
                    className="form-input"
                    value={formStatus}
                    onChange={(e) => setFormStatus(e.target.value as CheckStatusKey)}
                  >
                    {STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 12- ملاحظات */}
                <div className="form-group">
                  <label>12- ملاحظات</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="ملاحظات اختيارية..."
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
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
                  onClick={() => setCheckModalOpen(false)}
                >
                  إلغاء
                </button>
                <button type="submit" disabled={savingCheck} className="btn btn-primary btn-sm">
                  {savingCheck ? 'جاري الحفظ...' : editingCheck ? 'حفظ التعديلات' : 'حفظ الشيك'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add Payment to Check */}
      {activePaymentCheck && (
        <div className="modal-overlay open" onClick={() => setPaymentModalCheckId(null)}>
          <div
            className="modal-content"
            style={{ maxWidth: '620px', width: '95%' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 style={{ fontSize: '1.03rem', fontWeight: 800, color: '#047857' }}>
                💵 إضافة دفعة للشيك رقم ({activePaymentCheck.check_number})
              </h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setPaymentModalCheckId(null)}
              >
                ✕
              </button>
            </div>

            <div style={{ padding: '0.9rem 1rem' }}>
              {/* Check summary strip */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
                  gap: '0.5rem',
                  marginBottom: '0.85rem',
                  padding: '0.65rem',
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: '8px',
                }}
              >
                <div>
                  <div style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: 700 }}>اسم المستفيد</div>
                  <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0f172a' }}>
                    {activePaymentCheck.party_name}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: 700 }}>قيمة الشيك</div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#1e3a8a', direction: 'ltr', textAlign: 'right' }}>
                    {formatMoney(activePaymentCheck.amount)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: 700 }}>إجمالي الدفعات</div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#059669', direction: 'ltr', textAlign: 'right' }}>
                    {formatMoney(activePaymentCheck.paid_amount)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: 700 }}>المتبقي من الشيك</div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 900, color: '#dc2626', direction: 'ltr', textAlign: 'right' }}>
                    {formatMoney(round2(activePaymentCheck.amount - activePaymentCheck.paid_amount))}
                  </div>
                </div>
              </div>

              <form onSubmit={handleAddPayment}>
                <div className="form-grid" style={{ padding: 0, marginBottom: '0.75rem' }}>
                  <div className="form-group">
                    <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>قيمة الدفعة الجديدة *</span>
                      {round2(activePaymentCheck.amount - activePaymentCheck.paid_amount) > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPayAmount(
                              String(round2(activePaymentCheck.amount - activePaymentCheck.paid_amount))
                            )
                          }
                          style={{
                            border: 'none',
                            background: '#dcfce7',
                            color: '#166534',
                            fontSize: '0.72rem',
                            fontWeight: 800,
                            padding: '1px 7px',
                            borderRadius: '5px',
                            cursor: 'pointer',
                          }}
                        >
                          سداد كامل المتبقي
                        </button>
                      )}
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0.01"
                      required
                      className="form-input"
                      placeholder="0.00"
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                    />
                  </div>

                  <div className="form-group">
                    <label>تاريخ الدفعة *</label>
                    <input
                      type="date"
                      required
                      className="form-input"
                      value={payDate}
                      onChange={(e) => setPayDate(e.target.value)}
                    />
                  </div>

                  <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                    <label>ملاحظة الدفعة</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="مثال: دفعة نقدية / تحويل بنكي..."
                      value={payNotes}
                      onChange={(e) => setPayNotes(e.target.value)}
                    />
                  </div>
                </div>

                {parseFloat(payAmount) > 0 && (
                  <div
                    style={{
                      marginBottom: '0.7rem',
                      padding: '0.5rem 0.75rem',
                      borderRadius: '7px',
                      background: '#ecfdf5',
                      border: '1px solid #a7f3d0',
                      fontSize: '0.82rem',
                      fontWeight: 800,
                      color: '#065f46',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <span>المتبقي من الشيك بعد هذه الدفعة:</span>
                    <span style={{ direction: 'ltr', fontSize: '0.92rem' }}>
                      {formatMoney(
                        round2(
                          activePaymentCheck.amount -
                            activePaymentCheck.paid_amount -
                            (parseFloat(payAmount) || 0)
                        )
                      )}
                    </span>
                  </div>
                )}

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    color: '#334155',
                    marginBottom: '0.8rem',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={markCashedIfPaid}
                    onChange={(e) => setMarkCashedIfPaid(e.target.checked)}
                  />
                  تغيير حالة الشيك تلقائياً إلى &quot;صرف&quot; عند سداد كامل قيمة الشيك
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginBottom: '0.9rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setPaymentModalCheckId(null)}
                  >
                    إغلاق
                  </button>
                  <button
                    type="submit"
                    disabled={savingPayment}
                    className="btn btn-primary btn-sm"
                    style={{ background: '#059669', borderColor: '#047857' }}
                  >
                    {savingPayment ? 'جاري التسجيل...' : '+ تثبيت الدفعة'}
                  </button>
                </div>
              </form>

              {/* Payments History Table */}
              <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.75rem' }}>
                <div style={{ fontSize: '0.83rem', fontWeight: 800, color: '#334155', marginBottom: '0.45rem' }}>
                  📋 سجل الدفعات المسجلة على هذا الشيك ({activePaymentCheck.payments.length})
                </div>
                {activePaymentCheck.payments.length === 0 ? (
                  <div style={{ fontSize: '0.8rem', color: '#64748b', textAlign: 'center', padding: '0.75rem' }}>
                    لا توجد دفعات تفصيلية مسجلة بعد.
                  </div>
                ) : (
                  <div className="table-responsive" style={{ maxHeight: '200px', overflowY: 'auto' }}>
                    <table className="custom-table" style={{ fontSize: '0.78rem', margin: 0 }}>
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'center' }}>التاريخ</th>
                          <th style={{ textAlign: 'center' }}>قيمة الدفعة</th>
                          <th style={{ textAlign: 'center' }}>ملاحظات</th>
                          <th style={{ textAlign: 'center', width: '55px' }}>حذف</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activePaymentCheck.payments.map((p) => (
                          <tr key={p.id}>
                            <td style={{ textAlign: 'center', fontWeight: 600 }}>{p.payment_date}</td>
                            <td style={{ textAlign: 'center', fontWeight: 800, color: '#059669', direction: 'ltr' }}>
                              {formatMoney(p.amount)}
                            </td>
                            <td style={{ textAlign: 'center', color: '#475569' }}>{p.notes || '-'}</td>
                            <td style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                className="btn-del-row"
                                title="حذف هذه الدفعة"
                                onClick={() => handleDeletePayment(p)}
                              >
                                ✕
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// Memoized outer shell so switchTab()'s imperative display toggle is never overwritten by React re-renders
const ChecksSection = memo(function ChecksSection() {
  return (
    <div id="tabChecksView" className="module-view" style={{ display: 'none' }}>
      <ChecksContent />
    </div>
  );
});

export default ChecksSection;
