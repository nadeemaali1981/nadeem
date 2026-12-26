'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatAmmanDateTimeAr,
  formatAmmanShortTime12Ar,
  formatSecondsHoursMinutesAr,
  parseTimeToMinutes
} from '@/lib/ammanTime';
import { BRANCH_CHANGED_EVENT, getActiveBranchId } from '@/lib/branchClient';
import { AUTH_CHANGED_EVENT, canAccessPage, canPerformAction, getCurrentErpUser } from '@/lib/authClient';
import {
  broadcastAttendanceUpdated,
  broadcastCompanySettingsUpdated,
  broadcastTerminalRevocation,
  COMPANY_SETTINGS_BROADCAST_CHANNEL,
  COMPANY_SETTINGS_STORAGE_EVENT_KEY
} from '@/lib/terminalSync';

interface AttendanceSettings {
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

const DEFAULT_CLOUD_PUBLIC_URL = 'https://nadeem-h8rz.onrender.com';

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function isLocalhostOrigin(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
  } catch {
    return false;
  }
}

interface TerminalDevice {
  id: number;
  device_id: string;
  device_name: string;
  browser_info: string;
  os_info: string;
  ip_address: string;
  status: 'active' | 'revoked';
  authorized_at: string;
  last_activity_at: string;
  revoked_at: string | null;
}

interface EarlyRequest {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string;
  job_title: string;
  work_date: string;
  requested_at: string;
  scheduled_arrival_time: string;
  early_minutes: number;
  status: 'pending' | 'approved' | 'rejected' | 'consumed';
  notes?: string;
}

interface EmployeeScheduleRow {
  id: number;
  employee_id: string;
  name: string;
  job_title: string;
  phone?: string;
  personal_token?: string;
  qr_link_version?: number;
  bound_device_id?: string;
  bound_device_name?: string;
  bound_device_at?: string | null;
  is_device_bound?: boolean;
  daily_working_hours: number;
  scheduled_arrival_time: string;
  scheduled_arrival_time_2: string;
  weekly_off_day: string;
  employment_status?: string;
  attendance_pin: string;
  lunch_free_minutes: number | string | null;
  lunch_break_allowed?: boolean;
}

interface TodayLogBreak {
  id: number;
  break_type: 'regular' | 'lunch';
  departed_at: string;
  returned_at: string | null;
  total_seconds: number;
  free_seconds: number;
  deductible_seconds: number;
}

interface TodayLogRow {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string;
  work_date: string;
  status: 'active' | 'on_break' | 'completed';
  active_break_type?: 'regular' | 'lunch' | null;
  check_in_at: string;
  check_out_at: string | null;
  total_shift_seconds: number;
  deductible_break_seconds: number;
  free_lunch_seconds?: number;
  net_work_seconds: number;
  is_early_checkin?: boolean;
  scheduled_arrival_time?: string;
  arrival_diff_minutes?: number | null;
  employee_notes?: string;
  lunch_out?: string;
  lunch_in?: string;
  lunch_break_hours?: number;
  breaks?: TodayLogBreak[];
}

function formatHHMM12Ar(hhmm?: string | null): string {
  const mins = parseTimeToMinutes(hhmm);
  if (mins === null) return '';
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const period = h24 >= 12 ? 'م' : 'ص';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

const WEEKDAYS_AR = ['الجمعة', 'السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'بدون'];

function notifyToast(msg: string) {
  if (typeof window !== 'undefined' && typeof (window as any).showToast === 'function') {
    (window as any).showToast(msg);
  }
}

export default function AttendanceSettingsPanel() {
  const [subTab, setSubTab] = useState<'general' | 'devices' | 'early' | 'schedules' | 'live'>('general');
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingEmpId, setSavingEmpId] = useState<number | null>(null);
  const [busyKey, setBusyKey] = useState<string>('');
  const [showPin, setShowPin] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [settings, setSettings] = useState<AttendanceSettings>({
    terminal_pin: '1234',
    qr_refresh_seconds: 8,
    qr_token_ttl_seconds: 22,
    lunch_free_minutes: 30,
    early_checkin_grace_minutes: 0,
    require_qr_for_lunch_depart: true,
    auto_sync_to_erp_attendance: true,
    shop_name: 'نديم للحسابات',
    public_base_url: ''
  });
  const [canEditSettings, setCanEditSettings] = useState<boolean>(() => canPerformAction('can_create_edit'));
  const [canDeleteDevices, setCanDeleteDevices] = useState<boolean>(() => canPerformAction('can_delete'));
  const [activeBranchId, setActiveBranchId] = useState<number | null>(() => getActiveBranchId());

  const [devices, setDevices] = useState<TerminalDevice[]>([]);
  const [earlyRequests, setEarlyRequests] = useState<EarlyRequest[]>([]);
  const [employees, setEmployees] = useState<EmployeeScheduleRow[]>([]);
  const [savedEmpBadgeId, setSavedEmpBadgeId] = useState<number | null>(null);
  const [todayLogs, setTodayLogs] = useState<TodayLogRow[]>([]);
  const [originUrl, setOriginUrl] = useState('');

  const subTabRef = useRef(subTab);
  const employeesRef = useRef<EmployeeScheduleRow[]>([]);
  const autoSaveTimersRef = useRef<Record<number, number>>({});
  const dirtyEmpIdsRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    subTabRef.current = subTab;
  }, [subTab]);

  useEffect(() => {
    employeesRef.current = employees;
  }, [employees]);

  useEffect(() => {
    return () => {
      Object.values(autoSaveTimersRef.current).forEach((t) => window.clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOriginUrl(window.location.origin);
    }
  }, []);

  const loadOverview = useCallback(async (silent = false, forceReplaceForms = false) => {
    const curUser = getCurrentErpUser();
    if (curUser && !canAccessPage('settings', curUser)) {
      if (!silent) setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/attendance/admin/overview', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data?.success) {
        // Never overwrite form inputs while user is actively viewing/editing them during background polling
        const isEditingGeneral = silent && !forceReplaceForms && subTabRef.current === 'general';
        const isEditingSchedules = silent && !forceReplaceForms && subTabRef.current === 'schedules';

        if (data.settings && !isEditingGeneral) {
          setSettings(data.settings);
        }
        setDevices(Array.isArray(data.devices) ? data.devices : []);
        setEarlyRequests(Array.isArray(data.early_requests) ? data.early_requests : []);
        if (Array.isArray(data.employees)) {
          const activeSortedEmployees = data.employees
            .filter((e: EmployeeScheduleRow) => String(e?.employment_status || '').trim() !== 'منقطع عن العمل')
            .sort((a: EmployeeScheduleRow, b: EmployeeScheduleRow) => {
              const aId = String(a?.employee_id || '').trim();
              const bId = String(b?.employee_id || '').trim();
              if (!aId && !bId) return 0;
              if (!aId) return 1;
              if (!bId) return -1;
              return aId.localeCompare(bId, undefined, { numeric: true, sensitivity: 'base' });
            });
          if (!isEditingSchedules) {
            setEmployees((prev) => {
              if (!silent || forceReplaceForms || dirtyEmpIdsRef.current.size === 0) {
                return activeSortedEmployees;
              }
              const prevMap = new Map(prev.map((e) => [e.id, e]));
              return activeSortedEmployees.map((row: EmployeeScheduleRow) =>
                dirtyEmpIdsRef.current.has(row.id) && prevMap.has(row.id) ? prevMap.get(row.id)! : row
              );
            });
          }
        }
        setTodayLogs(Array.isArray(data.today_logs) ? data.today_logs : []);
      }
    } catch {
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const syncPerms = () => {
      const u = getCurrentErpUser();
      setCanEditSettings(canPerformAction('can_create_edit', u));
      setCanDeleteDevices(canPerformAction('can_delete', u));
    };
    syncPerms();
    if (canAccessPage('settings')) {
      loadOverview(false);
    } else {
      setLoading(false);
    }
    const onOpened = () => {
      setActiveBranchId(getActiveBranchId());
      loadOverview(true);
    };
    const onAuthChanged = () => {
      syncPerms();
      if (canAccessPage('settings')) loadOverview(true);
    };
    const onBranchChanged = () => {
      setActiveBranchId(getActiveBranchId());
      dirtyEmpIdsRef.current.clear();
      setDevices([]);
      setEarlyRequests([]);
      setEmployees([]);
      setTodayLogs([]);
      if (canAccessPage('settings')) loadOverview(false, true);
    };
    const onCompanyUpdated = (ev: any) => {
      const nextName = ev?.detail?.company_name;
      if (nextName) {
        setSettings((prev) => ({ ...prev, shop_name: String(nextName) }));
      }
    };
    window.addEventListener('attendance-settings-opened', onOpened);
    window.addEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
    window.addEventListener('company-settings-updated', onCompanyUpdated as EventListener);

    let compCh: BroadcastChannel | null = null;
    try {
      if ('BroadcastChannel' in window) {
        compCh = new BroadcastChannel(COMPANY_SETTINGS_BROADCAST_CHANNEL);
        compCh.onmessage = (ev) => {
          const nextName = ev?.data?.settings?.company_name;
          if (nextName) setSettings((prev) => ({ ...prev, shop_name: String(nextName) }));
        };
      }
    } catch {}

    const onCompStorage = (ev: StorageEvent) => {
      if (ev.key === COMPANY_SETTINGS_STORAGE_EVENT_KEY && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue);
          if (parsed?.settings?.company_name) {
            setSettings((prev) => ({ ...prev, shop_name: String(parsed.settings.company_name) }));
          }
        } catch {}
      }
    };
    window.addEventListener('storage', onCompStorage);

    // Light polling for live early check-in requests & device activity
    const poll = window.setInterval(() => {
      const panel = document.getElementById('sec_attendance_qr');
      if (panel?.classList.contains('active') && document.visibilityState === 'visible') {
        loadOverview(true);
      }
    }, 6000);

    return () => {
      window.removeEventListener('attendance-settings-opened', onOpened);
      window.removeEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
      window.removeEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
      window.removeEventListener('company-settings-updated', onCompanyUpdated as EventListener);
      window.removeEventListener('storage', onCompStorage);
      try {
        compCh?.close();
      } catch {}
      window.clearInterval(poll);
    };
  }, [loadOverview]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settings.terminal_pin.trim().length < 4) {
      setBanner({ type: 'error', text: 'يجب أن يكون رمز الأمان (PIN) 4 أرقام أو أحرف على الأقل' });
      return;
    }
    setSavingSettings(true);
    setBanner(null);
    try {
      const res = await fetch('/api/attendance/admin/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings)
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setBanner({ type: 'error', text: data?.error || 'تعذر حفظ الإعدادات' });
        return;
      }
      setSettings(data.settings);
      if (data.settings?.shop_name) {
        broadcastCompanySettingsUpdated({ company_name: data.settings.shop_name });
        if (typeof (window as any).loadCompanySystemSettings === 'function') {
          (window as any).loadCompanySystemSettings(true);
        }
      }
      if (data.settings?.lunch_free_minutes !== undefined && typeof (window as any).syncGlobalLunchFreeMinutes === 'function') {
        (window as any).syncGlobalLunchFreeMinutes(Number(data.settings.lunch_free_minutes));
      }
      setBanner({ type: 'success', text: 'تم حفظ إعدادات نظام الحضور والانصراف (QR) بنجاح' });
      notifyToast('تم حفظ إعدادات نظام الحضور والانصراف (QR)');
    } catch {
      setBanner({ type: 'error', text: 'حدث خطأ في الاتصال بالخادم' });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleDevice = async (dev: TerminalDevice) => {
    const nextStatus = dev.status === 'active' ? 'revoked' : 'active';
    setBusyKey(`dev-${dev.id}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/terminal/devices/${dev.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus })
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setBanner({ type: 'error', text: data?.error || 'تعذر تحديث حالة الجهاز' });
        return;
      }

      if (nextStatus === 'revoked') {
        // Instant sync to lock /terminal via BroadcastChannel + storage event!
        broadcastTerminalRevocation({
          type: 'REVOKED',
          deviceId: dev.device_id,
          reason: 'تم إلغاء تفويض هذا الجهاز فوراً من صفحة إعدادات المالك'
        });
        notifyToast(`تم إلغاء تفويض الجهاز ${dev.device_id} وقفل شاشته فوراً`);
      } else {
        notifyToast(`تم إعادة تفعيل الجهاز ${dev.device_id}`);
      }
      await loadOverview(true);
    } catch {
      setBanner({ type: 'error', text: 'تعذر تحديث حالة الجهاز' });
    } finally {
      setBusyKey('');
    }
  };

  const handleDeleteDevice = async (dev: TerminalDevice) => {
    if (!window.confirm(`هل أنت متأكد من حذف الجهاز "${dev.device_name}" (${dev.device_id}) نهائياً؟`)) return;
    setBusyKey(`del-${dev.id}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/terminal/devices/${dev.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok && data?.success) {
        broadcastTerminalRevocation({
          type: 'DELETED',
          deviceId: dev.device_id,
          reason: 'تم حذف هذا الجهاز من قائمة الأجهزة المفوضة — تم قفل الشاشة فوراً'
        });
        notifyToast('تم حذف الجهاز وإغلاق جلسته فوراً');
        await loadOverview(true);
      }
    } finally {
      setBusyKey('');
    }
  };

  const handleEarlyDecision = async (req: EarlyRequest, decision: 'approve' | 'reject') => {
    setBusyKey(`early-${req.id}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/attendance/admin/early-requests/${req.id}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision })
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setBanner({ type: 'error', text: data?.error || 'تعذر تنفيذ القرار' });
        return;
      }
      setBanner({ type: 'success', text: data.message });
      notifyToast(data.message);
      if (decision === 'approve') {
        broadcastAttendanceUpdated(req.employee_id, 'early_approved');
      }
      await loadOverview(true, true);
    } catch {
      setBanner({ type: 'error', text: 'تعذر الاتصال بالخادم' });
    } finally {
      setBusyKey('');
    }
  };

  const persistEmployeeSchedule = useCallback(async (emp: EmployeeScheduleRow, showBannerFeedback = false) => {
    setSavingEmpId(emp.id);
    if (showBannerFeedback) setBanner(null);
    try {
      const rawLunch = emp.lunch_free_minutes;
      const lunchPayload =
        rawLunch === null || rawLunch === undefined || String(rawLunch).trim() === ''
          ? null
          : Math.min(180, Math.max(0, Math.round(Number(rawLunch))));

      const res = await fetch(`/api/attendance/admin/employees/${emp.id}/schedule`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduled_arrival_time: emp.scheduled_arrival_time || '09:00',
          scheduled_arrival_time_2: String(emp.scheduled_arrival_time_2 || '').trim(),
          daily_working_hours: Number(emp.daily_working_hours || 8),
          weekly_off_day: emp.weekly_off_day || 'الجمعة',
          attendance_pin: String(emp.attendance_pin || '').trim(),
          lunch_free_minutes: Number.isNaN(lunchPayload as any) ? null : lunchPayload,
          lunch_break_allowed: emp.lunch_break_allowed !== false
        })
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setBanner({ type: 'error', text: data?.error || 'تعذر حفظ إعدادات الموظف' });
        return;
      }
      dirtyEmpIdsRef.current.delete(emp.id);
      const savedEmp = data.employee || emp;

      // Sync immediately into every employee's "كشف الدوام والحضور والمغادرات" ledger!
      if (typeof (window as any).syncEmployeeScheduleFromSettings === 'function') {
        (window as any).syncEmployeeScheduleFromSettings(savedEmp);
      }
      try {
        window.dispatchEvent(new CustomEvent('employee-schedule-updated', { detail: savedEmp }));
      } catch {}

      setSavedEmpBadgeId(emp.id);
      window.setTimeout(() => {
        setSavedEmpBadgeId((curr) => (curr === emp.id ? null : curr));
      }, 2200);

      notifyToast(`تم حفظ وتثبيت مواعيد دوام الموظف (${emp.name}) تلقائياً`);
      if (showBannerFeedback) {
        setBanner({
          type: 'success',
          text: `تم حفظ وتثبيت إعدادات دوام الموظف "${emp.name}" تلقائياً في كشف الدوام والحضور والمغادرات`
        });
      }
    } catch {
      setBanner({ type: 'error', text: 'تعذر حفظ إعدادات الموظف' });
    } finally {
      setSavingEmpId((curr) => (curr === emp.id ? null : curr));
    }
  }, []);

  const handleEmpFieldChange = (
    id: number,
    field: keyof EmployeeScheduleRow,
    value: any,
    autoSaveDelayMs: number = 0
  ) => {
    dirtyEmpIdsRef.current.add(id);
    let updatedRow: EmployeeScheduleRow | null = null;
    setEmployees((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        updatedRow = { ...row, [field]: value };
        return updatedRow;
      })
    );

    if (autoSaveTimersRef.current[id]) {
      window.clearTimeout(autoSaveTimersRef.current[id]);
    }
    const delay = Math.max(0, autoSaveDelayMs);
    autoSaveTimersRef.current[id] = window.setTimeout(() => {
      delete autoSaveTimersRef.current[id];
      const latest = employeesRef.current.find((r) => r.id === id) || updatedRow;
      if (latest) {
        persistEmployeeSchedule(latest, false);
      }
    }, delay);
  };

  const handleSaveEmployeeSchedule = async (emp: EmployeeScheduleRow) => {
    if (autoSaveTimersRef.current[emp.id]) {
      window.clearTimeout(autoSaveTimersRef.current[emp.id]);
      delete autoSaveTimersRef.current[emp.id];
    }
    await persistEmployeeSchedule(emp, true);
  };

  const handleForceCheckout = async (log: TodayLogRow) => {
    if (!window.confirm(`هل تريد إنهاء شفت الموظف "${log.employee_name}" إدارياً الآن؟`)) return;
    setBusyKey(`force-${log.id}`);
    try {
      const res = await fetch(`/api/attendance/admin/logs/${log.id}/force-checkout`, { method: 'POST' });
      const data = await res.json();
      if (res.ok && data?.success) {
        notifyToast(data.message);
        broadcastAttendanceUpdated(log.employee_id, 'force_checkout');
        await loadOverview(true);
      } else {
        setBanner({ type: 'error', text: data?.error || 'تعذر إنهاء الشفت' });
      }
    } finally {
      setBusyKey('');
    }
  };

  const resolvePublicBaseUrl = () => {
    const configured = String(settings.public_base_url || '').trim().replace(/\/+$/, '');
    if (configured) return configured;
    const currentOrigin = originUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    if (currentOrigin && !isLocalhostOrigin(currentOrigin)) {
      return currentOrigin;
    }
    return DEFAULT_CLOUD_PUBLIC_URL;
  };

  const terminalPathWithBranch = activeBranchId ? `/terminal?branch=${encodeURIComponent(String(activeBranchId))}` : '/terminal';

  const copyUrl = async (path: string, label: string, usePublicOrigin = false) => {
    const base = usePublicOrigin ? resolvePublicBaseUrl() : (originUrl || window.location.origin);
    const full = `${base}${path}`;
    const ok = await copyTextSafe(full);
    notifyToast(ok ? `تم نسخ رابط ${label}` : 'تعذر نسخ الرابط تلقائياً');
  };

  const buildPersonalEmployeeUrl = (
    emp: EmployeeScheduleRow,
    overrideToken?: string,
    overrideBase?: string,
    overridePath?: string
  ) => {
    const cleanOverrideBase = String(overrideBase || '').trim().replace(/\/+$/, '');
    const base = cleanOverrideBase || resolvePublicBaseUrl();
    if (overridePath && overridePath.startsWith('/')) {
      return `${base}${overridePath}`;
    }
    const token = String(overrideToken || emp.personal_token || '').trim();
    if (!token) return `${base}/employee/attendance`;
    const bParam = activeBranchId ? `branch=${encodeURIComponent(String(activeBranchId))}&` : '';
    return `${base}/employee/attendance?${bParam}link=${encodeURIComponent(token)}`;
  };

  const fetchFreshPersonalLinkForEmployee = async (emp: EmployeeScheduleRow): Promise<string> => {
    try {
      const res = await fetch(`/api/attendance/admin/employees/${emp.id}/personal-link`, {
        cache: 'no-store'
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success && data?.token) {
        setEmployees((prev) =>
          prev.map((row) =>
            row.id === emp.id
              ? {
                  ...row,
                  qr_link_version: Number(data.qr_link_version || row.qr_link_version || 1),
                  is_device_bound: Boolean(data.is_device_bound),
                  bound_device_id: data.bound_device_id || '',
                  bound_device_name: data.bound_device_name || '',
                  bound_device_at: data.bound_device_at || null,
                  personal_token: String(data.token)
                }
              : row
          )
        );
        return buildPersonalEmployeeUrl(
          emp,
          String(data.token),
          String(data.public_base_url || ''),
          String(data.path || '')
        );
      }
    } catch {}
    return buildPersonalEmployeeUrl(emp);
  };

  const handleCopyEmployeePhoneLink = async (emp: EmployeeScheduleRow) => {
    const url = await fetchFreshPersonalLinkForEmployee(emp);
    const ok = await copyTextSafe(url);
    if (!ok) {
      setBanner({ type: 'error', text: 'تعذر نسخ الرابط تلقائياً — يرجى استخدام زر واتساب أو النسخ اليدوي' });
      return;
    }
    notifyToast(`تم نسخ رابط فرع (${settings.shop_name}) للموظف (${emp.name}) بنجاح`);
    setBanner({
      type: 'success',
      text: `تم نسخ رابط التفعيل المستقل لفرع "${settings.shop_name}" للموظف "${emp.name}" — هذا الرابط حصري لفرع "${settings.shop_name}" فقط ولا يتداخل مع أي فرع آخر.`
    });
  };

  const handleResetEmployeeDevice = async (emp: EmployeeScheduleRow) => {
    const confirmText = emp.is_device_bound
      ? `هل تريد إلغاء ربط الجهاز الحالي للموظف "${emp.name}" وتوليد رابط تفعيل جديد؟\nسيتم إيقاف الجهاز القديم فوراً ولن يعمل إلا أول جهاز جديد يفتح الرابط الجديد.`
      : `هل تريد إلغاء الرابط السابق غير المفعّل للموظف "${emp.name}" وتوليد رابط تفعيل جديد؟\nسيصبح الرابط القديم غير صالح فوراً.`;
    if (!window.confirm(confirmText)) {
      return;
    }
    setBusyKey(`reset-emp-dev-${emp.id}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/attendance/admin/employees/${emp.id}/reset-device`, {
        method: 'POST'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setBanner({ type: 'error', text: data?.error || 'تعذر إلغاء ربط الجهاز' });
        return;
      }
      notifyToast(data.message || `تم تحديث رابط تفعيل الموظف ${emp.name}`);
      setBanner({
        type: 'success',
        text: data.message || `تم توليد رابط تفعيل جديد للموظف "${emp.name}" — يمكنك الآن نسخ أو إرسال الرابط الجديد.`
      });
      await loadOverview(true, true);
    } catch {
      setBanner({ type: 'error', text: 'تعذر الاتصال بالخادم' });
    } finally {
      setBusyKey('');
    }
  };

  const handleWhatsAppEmployeeLink = async (emp: EmployeeScheduleRow) => {
    const url = await fetchFreshPersonalLinkForEmployee(emp);
    const digits = String(emp.phone || '').replace(/[^\d]/g, '');
    const intlPhone = digits.startsWith('07') && digits.length === 10 ? `962${digits.slice(1)}` : digits;
    const msg = `مرحباً ${emp.name}،\nهذا رابط التفعيل الشخصي المستقل الخاص بك في فرع (${settings.shop_name}) لتسجيل الحضور والمغادرات والانصراف عبر مسح رمز QR الخاص بفرع (${settings.shop_name}):\n${url}\n\n⚠️ مهم: افتح الرابط من متصفح الهاتف الأساسي (Safari أو Chrome) لأن هذا الرابط خاص بفرع (${settings.shop_name}) فقط ويتفعّل على جهاز واحد معتمد.`;
    const waUrl = intlPhone
      ? `https://wa.me/${intlPhone}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(waUrl, '_blank', 'noopener,noreferrer');
  };

  const pendingEarlyCount = earlyRequests.filter((r) => r.status === 'pending').length;
  const activeDevicesCount = devices.filter((d) => d.status === 'active').length;
  const activeShiftsCount = todayLogs.filter((l) => l.status === 'active' || l.status === 'on_break').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Top Header Banner with Quick Links to /terminal & /employee/attendance */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.75rem',
          background: 'linear-gradient(135deg, #eef6ff 0%, #f0fdf4 100%)',
          padding: '0.9rem 1.1rem',
          borderRadius: 10,
          border: '1px solid #bfdbfe'
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: 3 }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 800, color: '#1e3a5f', margin: 0 }}>
              🛡️ لوحة تحكم المالك — نظام الحضور والانصراف الذكي عبر QR
            </h3>
            <span
              style={{
                background: '#dbeafe',
                color: '#1e40af',
                border: '1px solid #93c5fd',
                padding: '2px 10px',
                borderRadius: 999,
                fontSize: '0.76rem',
                fontWeight: 900
              }}
            >
              🏢 فرع مستقل: {settings.shop_name}
            </span>
          </div>
          <p style={{ fontSize: '0.82rem', color: '#475569', margin: 0 }}>
            شاشة QR وروابط تفعيل هواتف الموظفين معزولة ومشفّرة بشكل مستقل تماماً لفرع ({settings.shop_name}) دون أي تداخل مع الفروع الأخرى.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <a
            href={terminalPathWithBranch}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary btn-sm"
            style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            🖥️ فتح شاشة QR فرع ({settings.shop_name})
          </a>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => copyUrl(terminalPathWithBranch, `شاشة QR فرع (${settings.shop_name})`, false)}
          >
            📋 نسخ رابط شاشة الفرع
          </button>
          <a
            href="/employee/attendance"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary btn-sm"
            style={{
              textDecoration: 'none',
              background: '#059669',
              borderColor: '#047857',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5
            }}
          >
            📱 صفحة دوام الموظفين
          </a>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => copyUrl('/employee/attendance', 'دوام الموظفين', true)}
          >
            📋 نسخ رابط الموظفين
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => loadOverview(false)}
          >
            🔄 تحديث
          </button>
        </div>
      </div>

      {/* Alert if this branch has NO authorized QR Terminal screen yet */}
      {!loading && activeDevicesCount === 0 && (
        <div
          style={{
            background: '#fef2f2',
            border: '1.5px solid #fca5a5',
            borderRadius: 10,
            padding: '0.75rem 1rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.5rem'
          }}
        >
          <div style={{ fontWeight: 800, color: '#991b1b', fontSize: '0.86rem' }}>
            ⚠️ لا توجد أي شاشة QR مفوضة لفرع ({settings.shop_name}) حالياً — لن يتمكن موظفو هذا الفرع من تسجيل الدخول عبر QR حتى يتم تفويض شاشة لهذا الفرع!
          </div>
          <a
            href={terminalPathWithBranch}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary btn-sm"
            style={{ background: '#dc2626', borderColor: '#b91c1c', textDecoration: 'none' }}
          >
            🖥️ فتح وتفويض شاشة فرع {settings.shop_name} الآن
          </a>
        </div>
      )}

      {/* Urgent Pending Early Check-In Alert Strip (always visible if pending > 0) */}
      {pendingEarlyCount > 0 && subTab !== 'early' && (
        <div
          style={{
            background: '#fffbeb',
            border: '1.5px solid #f59e0b',
            borderRadius: 10,
            padding: '0.75rem 1rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.5rem'
          }}
        >
          <div style={{ fontWeight: 800, color: '#92400e', fontSize: '0.88rem' }}>
            🔔 يوجد ({pendingEarlyCount}) طلب دخول مبكر بانتظار موافقتك الآن!
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ background: '#d97706', borderColor: '#b45309' }}
            onClick={() => setSubTab('early')}
          >
            مراجعة الطلبات والموافقة الآن ⬅️
          </button>
        </div>
      )}

      {/* Sub-navigation Pills inside Attendance Settings */}
      <div
        style={{
          display: 'flex',
          gap: '0.5rem',
          flexWrap: 'wrap',
          borderBottom: '2px solid #e2e8f0',
          paddingBottom: '0.75rem'
        }}
      >
        {[
          { id: 'general', label: '⚙️ الإعدادات العامة ورمز PIN', color: '#1e3a5f' },
          { id: 'devices', label: `🖥️ الأجهزة المفوضة (${activeDevicesCount}/${devices.length})`, color: '#2563eb' },
          {
            id: 'early',
            label: `⏳ طلبات الدخول المبكر${pendingEarlyCount > 0 ? ` (${pendingEarlyCount} معلق)` : ''}`,
            color: pendingEarlyCount > 0 ? '#d97706' : '#0f766e'
          },
          { id: 'schedules', label: `👥 جداول ومواعيد الموظفين (${employees.length})`, color: '#059669' },
          { id: 'live', label: `📡 مراقبة دوام اليوم (${activeShiftsCount} نشط)`, color: '#7c3aed' }
        ].map((tab) => {
          const isActive = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as any)}
              style={{
                padding: '0.5rem 1rem',
                borderRadius: 7,
                fontWeight: 700,
                fontSize: '0.85rem',
                cursor: 'pointer',
                border: `1.5px solid ${tab.color}`,
                background: isActive ? tab.color : '#ffffff',
                color: isActive ? '#ffffff' : tab.color,
                transition: 'all 0.15s'
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {banner && (
        <div
          style={{
            padding: '0.7rem 1rem',
            borderRadius: 8,
            fontWeight: 700,
            fontSize: '0.85rem',
            background: banner.type === 'success' ? '#ecfdf5' : '#fef2f2',
            border: `1px solid ${banner.type === 'success' ? '#6ee7b7' : '#fca5a5'}`,
            color: banner.type === 'success' ? '#065f46' : '#991b1b'
          }}
        >
          {banner.type === 'success' ? '✅ ' : '❌ '}
          {banner.text}
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
          جاري تحميل بيانات نظام الحضور والانصراف...
        </div>
      ) : (
        <>
          {/* 1. General Settings & PIN */}
          {subTab === 'general' && (
            <form onSubmit={handleSaveSettings} className="card" style={{ marginBottom: 0 }}>
              <div className="card-header mod-header-light">
                <span className="card-title">⚙️ إعدادات شاشة الـ QR وسياسة الدوام والمغادرات</span>
              </div>
              <div style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                    gap: '1rem'
                  }}
                >
                  <div>
                    <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: 4 }}>
                      رمز الأمان (PIN) لتفويض شاشة المحل (/terminal):
                    </label>
                    <div style={{ display: 'flex', gap: '0.35rem' }}>
                      <input
                        type={showPin ? 'text' : 'password'}
                        className="form-input"
                        value={settings.terminal_pin}
                        onChange={(e) => setSettings({ ...settings, terminal_pin: e.target.value })}
                        required
                        minLength={4}
                        style={{ fontWeight: 800, textAlign: 'center', letterSpacing: showPin ? '0.1rem' : '0.25rem' }}
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setShowPin((v) => !v)}
                      >
                        {showPin ? 'إخفاء' : 'إظهار'}
                      </button>
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                      يُدخله المالك مرة واحدة على كل شاشة محل لتفويضها (الافتراضي: 1234).
                    </span>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: 4 }}>
                      مدة تجديد رمز QR على الشاشة (بالثواني):
                    </label>
                    <input
                      type="number"
                      min={4}
                      max={Math.max(4, Number(settings.qr_token_ttl_seconds || 22) - 4)}
                      className="form-input"
                      value={settings.qr_refresh_seconds}
                      onChange={(e) => setSettings({ ...settings, qr_refresh_seconds: Number(e.target.value) })}
                      style={{ textAlign: 'center', fontWeight: 700 }}
                    />
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                      الموصى به: 8 ثوانٍ (يجب أن يكون أقل من صلاحية التحقق بـ 4 ثوانٍ على الأقل)
                    </span>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: 4 }}>
                      صلاحية التحقق الأمنية لرمز QR (20 - 25 ثانية):
                    </label>
                    <input
                      type="number"
                      min={20}
                      max={25}
                      className="form-input"
                      value={settings.qr_token_ttl_seconds}
                      onChange={(e) => setSettings({ ...settings, qr_token_ttl_seconds: Number(e.target.value) })}
                      style={{ textAlign: 'center', fontWeight: 700 }}
                    />
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>لمنع تصوير الرمز وإرساله عبر واتساب</span>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#0369a1', marginBottom: 4 }}>
                      مدة استراحة الغداء المجانية (بالدقائق):
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={180}
                      className="form-input"
                      value={settings.lunch_free_minutes}
                      onChange={(e) => setSettings({ ...settings, lunch_free_minutes: Number(e.target.value) })}
                      style={{ textAlign: 'center', fontWeight: 800, borderColor: '#7dd3fc' }}
                    />
                    <span style={{ fontSize: '0.72rem', color: '#0369a1' }}>
                      يبقى الدوام شغالاً دون خصم خلالها، وما يتجاوزها يُخصم فقط.
                    </span>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: 4 }}>
                      فترة السماح قبل موعد الوصول (بالدقائق):
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      className="form-input"
                      value={settings.early_checkin_grace_minutes}
                      onChange={(e) =>
                        setSettings({ ...settings, early_checkin_grace_minutes: Number(e.target.value) })
                      }
                      style={{ textAlign: 'center', fontWeight: 700 }}
                    />
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                      0 = أي حضور قبل الموعد يتطلب موافقة المدير للدخول المبكر.
                    </span>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: 4 }}>
                      اسم المنشأة الظاهر على شاشة المحل:
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      value={settings.shop_name}
                      readOnly
                      tabIndex={-1}
                      style={{ fontWeight: 800, background: '#f1f5f9', color: '#1e3a5f' }}
                    />
                    <span style={{ fontSize: '0.72rem', color: '#059669', fontWeight: 700 }}>
                      🔗 يؤخذ تلقائياً من خانة &quot;اسم المنشأة / المحل&quot; في إعدادات النظام والمنشأة
                    </span>
                  </div>

                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#1e40af', marginBottom: 4 }}>
                      🌐 الرابط العام لروابط تفعيل هواتف الموظفين (اختياري):
                    </label>
                    <input
                      type="url"
                      className="form-input"
                      value={settings.public_base_url || ''}
                      onChange={(e) => setSettings({ ...settings, public_base_url: e.target.value })}
                      placeholder={`تلقائي (${resolvePublicBaseUrl()})`}
                      style={{ direction: 'ltr', textAlign: 'left', fontWeight: 700 }}
                    />
                    <span style={{ fontSize: '0.72rem', color: '#475569' }}>
                      يُستخدم عند نسخ أو إرسال روابط تفعيل هواتف الموظفين عبر واتساب. اتركه فارغاً لاستخدام الدومين الحالي تلقائياً (وعند العمل على localhost يُستخدم الرابط السحابي تلقائياً حتى يعمل على هواتف الموظفين).
                    </span>
                  </div>
                </div>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.6rem',
                    fontSize: '0.86rem',
                    fontWeight: 700,
                    color: '#075985',
                    background: '#f0f9ff',
                    padding: '0.7rem 0.9rem',
                    borderRadius: 8,
                    border: '1px solid #7dd3fc',
                    cursor: 'pointer'
                  }}
                >
                  <input
                    type="checkbox"
                    checked={settings.require_qr_for_lunch_depart !== false}
                    onChange={(e) =>
                      setSettings({ ...settings, require_qr_for_lunch_depart: e.target.checked })
                    }
                    style={{ width: 18, height: 18 }}
                  />
                  📷 إلزام الموظف بمسح رمز QR عند الخروج لاستراحة الغداء (كما هو عند العودة)
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.6rem',
                    fontSize: '0.86rem',
                    fontWeight: 700,
                    color: '#1e293b',
                    background: '#f8fafc',
                    padding: '0.7rem 0.9rem',
                    borderRadius: 8,
                    border: '1px solid #e2e8f0',
                    cursor: 'pointer'
                  }}
                >
                  <input
                    type="checkbox"
                    checked={settings.auto_sync_to_erp_attendance}
                    onChange={(e) =>
                      setSettings({ ...settings, auto_sync_to_erp_attendance: e.target.checked })
                    }
                    style={{ width: 18, height: 18 }}
                  />
                  مزامنة حركات الدوام تلقائياً مع جدول دوام الموظفين ورواتبهم داخل النظام المحاسبي
                </label>

                {canEditSettings && (
                  <div>
                    <button type="submit" disabled={savingSettings} className="btn btn-primary">
                      {savingSettings ? 'جاري الحفظ...' : '💾 حفظ جميع إعدادات نظام الحضور (QR)'}
                    </button>
                  </div>
                )}
              </div>
            </form>
          )}

          {/* 2. Authorized Terminal Devices Management (/api/terminal/devices) */}
          {subTab === 'devices' && (
            <div className="card" style={{ marginBottom: 0 }}>
              <div className="card-header">
                <span className="card-title">🖥️ إدارة الأجهزة المفوضة لشاشة المحل (مزامنة قفل لحظية)</span>
                <span className="mod-header-total-pill">
                  نشط: {activeDevicesCount} | الإجمالي: {devices.length}
                </span>
              </div>
              <div className="table-responsive">
                <table className="custom-table" style={{ marginBottom: 0, minWidth: 780 }}>
                  <thead>
                    <tr style={{ background: '#f1f5f9' }}>
                      <th style={{ textAlign: 'center' }}>معرّف الجهاز</th>
                      <th>اسم الجهاز والمتصفح</th>
                      <th style={{ textAlign: 'center' }}>عنوان IP</th>
                      <th style={{ textAlign: 'center' }}>وقت التفويض</th>
                      <th style={{ textAlign: 'center' }}>آخر نشاط</th>
                      <th style={{ textAlign: 'center' }}>الحالة</th>
                      <th style={{ textAlign: 'center', width: 200 }}>إجراءات المالك</th>
                    </tr>
                  </thead>
                  <tbody>
                    {devices.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                          لا توجد أجهزة مفوضة بعد — افتح صفحة <b>/terminal</b> وأدخل رمز PIN لتفويض أول شاشة محل.
                        </td>
                      </tr>
                    ) : (
                      devices.map((dev) => (
                        <tr key={dev.id}>
                          <td style={{ textAlign: 'center', fontWeight: 800, direction: 'ltr', color: '#1e40af' }}>
                            {dev.device_id}
                          </td>
                          <td>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{dev.device_name}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                              {dev.browser_info} • {dev.os_info}
                            </div>
                          </td>
                          <td style={{ textAlign: 'center', direction: 'ltr', fontFamily: 'monospace' }}>
                            {dev.ip_address || '—'}
                          </td>
                          <td style={{ textAlign: 'center', fontSize: '0.8rem' }}>
                            {formatAmmanDateTimeAr(dev.authorized_at)}
                          </td>
                          <td style={{ textAlign: 'center', fontSize: '0.8rem' }}>
                            {formatAmmanDateTimeAr(dev.last_activity_at)}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '0.22rem 0.7rem',
                                borderRadius: 999,
                                fontSize: '0.76rem',
                                fontWeight: 800,
                                background: dev.status === 'active' ? '#dcfce7' : '#fee2e2',
                                color: dev.status === 'active' ? '#166534' : '#991b1b'
                              }}
                            >
                              {dev.status === 'active' ? '🟢 نشط (active)' : '🔴 ملغى (revoked)'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'center' }}>
                              {canEditSettings && (
                                <button
                                  type="button"
                                  disabled={busyKey === `dev-${dev.id}`}
                                  onClick={() => handleToggleDevice(dev)}
                                  className="btn btn-sm"
                                  style={{
                                    background: dev.status === 'active' ? '#fef2f2' : '#ecfdf5',
                                    color: dev.status === 'active' ? '#b91c1c' : '#047857',
                                    border: `1px solid ${dev.status === 'active' ? '#fca5a5' : '#6ee7b7'}`,
                                    fontWeight: 700
                                  }}
                                >
                                  {dev.status === 'active' ? '🔒 إلغاء التفويض' : '✅ تفعيل'}
                                </button>
                              )}
                              {canDeleteDevices && (
                                <button
                                  type="button"
                                  disabled={busyKey === `del-${dev.id}`}
                                  onClick={() => handleDeleteDevice(dev)}
                                  className="btn btn-sm"
                                  style={{
                                    background: '#f8fafc',
                                    color: '#64748b',
                                    border: '1px solid #cbd5e1',
                                    fontWeight: 700
                                  }}
                                >
                                  🗑️ حذف
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3. Early Check-In Requests Approval Queue */}
          {subTab === 'early' && (
            <div className="card" style={{ marginBottom: 0 }}>
              <div className="card-header">
                <span className="card-title">⏳ طلبات الدخول المبكر (فوراً عند الموافقة يبدأ دوام الموظف تلقائياً)</span>
                <span className="mod-header-total-pill">معلق: {pendingEarlyCount}</span>
              </div>
              <div className="table-responsive">
                <table className="custom-table" style={{ marginBottom: 0, minWidth: 720 }}>
                  <thead>
                    <tr style={{ background: '#f1f5f9' }}>
                      <th>الموظف</th>
                      <th style={{ textAlign: 'center' }}>التاريخ</th>
                      <th style={{ textAlign: 'center' }}>موعد الوصول المعتمد</th>
                      <th style={{ textAlign: 'center' }}>وقت الطلب</th>
                      <th style={{ textAlign: 'center' }}>مدة التبكير</th>
                      <th style={{ textAlign: 'center' }}>الحالة</th>
                      <th style={{ textAlign: 'center', width: 220 }}>قرار المدير</th>
                    </tr>
                  </thead>
                  <tbody>
                    {earlyRequests.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                          لا توجد طلبات دخول مبكر معلقة أو مسجلة اليوم.
                        </td>
                      </tr>
                    ) : (
                      earlyRequests.map((req) => (
                        <tr key={req.id} style={{ background: req.status === 'pending' ? '#fffbeb' : undefined }}>
                          <td>
                            <div style={{ fontWeight: 800, color: '#0f172a' }}>{req.employee_name}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                              {req.employee_code} • {req.job_title}
                            </div>
                            {req.notes && (
                              <div
                                style={{
                                  fontSize: '0.74rem',
                                  color: '#0369a1',
                                  background: '#e0f2fe',
                                  padding: '2px 6px',
                                  borderRadius: 6,
                                  marginTop: 4,
                                  display: 'inline-block'
                                }}
                              >
                                📝 {req.notes}
                              </div>
                            )}
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 700 }}>{req.work_date}</td>
                          <td style={{ textAlign: 'center', fontWeight: 800, color: '#1e3a5f' }}>
                            {req.scheduled_arrival_time}
                          </td>
                          <td style={{ textAlign: 'center' }}>{formatAmmanShortTime12Ar(req.requested_at)}</td>
                          <td style={{ textAlign: 'center', fontWeight: 800, color: '#b45309' }}>
                            {req.early_minutes} دقيقة
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '0.2rem 0.65rem',
                                borderRadius: 999,
                                fontSize: '0.76rem',
                                fontWeight: 800,
                                background:
                                  req.status === 'pending'
                                    ? '#fef3c7'
                                    : req.status === 'approved' || req.status === 'consumed'
                                      ? '#dcfce7'
                                      : '#fee2e2',
                                color:
                                  req.status === 'pending'
                                    ? '#92400e'
                                    : req.status === 'approved' || req.status === 'consumed'
                                      ? '#166534'
                                      : '#991b1b'
                              }}
                            >
                              {req.status === 'pending'
                                ? '⏳ بانتظار القرار'
                                : req.status === 'approved'
                                  ? '✅ تمت الموافقة وبدأ الدوام'
                                  : req.status === 'consumed'
                                    ? '✅ مكتمل'
                                    : '❌ مرفوض'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {req.status === 'pending' ? (
                              <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'center' }}>
                                <button
                                  type="button"
                                  disabled={busyKey === `early-${req.id}`}
                                  onClick={() => handleEarlyDecision(req, 'approve')}
                                  className="btn btn-primary btn-sm"
                                  style={{ background: '#059669', borderColor: '#047857' }}
                                >
                                  ✅ موافقة وبدء الدوام
                                </button>
                                <button
                                  type="button"
                                  disabled={busyKey === `early-${req.id}`}
                                  onClick={() => handleEarlyDecision(req, 'reject')}
                                  className="btn btn-sm"
                                  style={{
                                    background: '#fef2f2',
                                    color: '#b91c1c',
                                    border: '1px solid #fca5a5',
                                    fontWeight: 700
                                  }}
                                >
                                  ❌ رفض
                                </button>
                              </div>
                            ) : (
                              <span style={{ fontSize: '0.78rem', color: '#64748b' }}>تمت المعالجة</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 4. Employee Attendance Schedules (Auto-Saved & Synced to Employee Attendance Ledger) */}
          {subTab === 'schedules' && (
            <div className="card" style={{ marginBottom: 0 }}>
              <div className="card-header">
                <span className="card-title">👥 إعدادات دوام الموظفين (موعدا الوصول المقترحان، الساعات اليومية، العطلة، استراحة غداء)</span>
                <span className="mod-header-total-pill" style={{ background: '#dcfce7', color: '#166534' }}>
                  ✅ حفظ وتثبيت تلقائي في كشف دوام كل موظف
                </span>
              </div>
              <div className="table-responsive">
                <table className="custom-table" style={{ marginBottom: 0, minWidth: 820 }}>
                  <thead>
                    <tr style={{ background: '#f1f5f9' }}>
                      <th>الموظف</th>
                      <th style={{ textAlign: 'center', width: 220 }}>
                        <div>موعد الوصول (موعدان مقترحان)</div>
                        <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#047857', marginTop: 2 }}>
                          يُعتمد تلقائياً الموعد الأقرب للدخول
                        </div>
                      </th>
                      <th style={{ textAlign: 'center', width: 105 }}>الساعات اليومية</th>
                      <th style={{ textAlign: 'center', width: 130 }}>العطلة الأسبوعية</th>
                      <th style={{ textAlign: 'center', width: 170 }}>استراحة غداء (د)</th>
                      <th style={{ textAlign: 'center', width: 110 }}>رمز PIN (اختياري)</th>
                      <th style={{ textAlign: 'center', width: 225 }}>رابط هاتف الموظف (QR)</th>
                      <th style={{ textAlign: 'center', width: 95 }}>الحالة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {employees.length === 0 ? (
                      <tr>
                        <td colSpan={8} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                          لا يوجد موظفون مضافون في النظام بعد.
                        </td>
                      </tr>
                    ) : (
                      employees.map((emp) => (
                        <tr key={emp.id}>
                          <td>
                            <div style={{ fontWeight: 800, color: '#0f172a' }}>{emp.name}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                              {emp.employee_id} • {emp.job_title}
                            </div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#1e40af', minWidth: 44 }}>
                                  موعد 1:
                                </span>
                                <input
                                  type="time"
                                  className="form-input"
                                  value={emp.scheduled_arrival_time || '09:00'}
                                  onChange={(e) =>
                                    handleEmpFieldChange(emp.id, 'scheduled_arrival_time', e.target.value, 150)
                                  }
                                  style={{
                                    height: 30,
                                    textAlign: 'center',
                                    fontWeight: 800,
                                    direction: 'ltr',
                                    color: '#1e40af',
                                    borderColor: '#93c5fd',
                                    flex: 1
                                  }}
                                />
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                                <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#0f766e', minWidth: 44 }}>
                                  موعد 2:
                                </span>
                                <input
                                  type="time"
                                  className="form-input"
                                  value={emp.scheduled_arrival_time_2 || ''}
                                  onChange={(e) =>
                                    handleEmpFieldChange(emp.id, 'scheduled_arrival_time_2', e.target.value, 150)
                                  }
                                  title="الموعد المقترح الثاني (اختياري - مثل الشفت المسائي)"
                                  style={{
                                    height: 30,
                                    textAlign: 'center',
                                    fontWeight: 700,
                                    direction: 'ltr',
                                    color: '#0f766e',
                                    borderColor: '#99f6e4',
                                    flex: 1
                                  }}
                                />
                                {emp.scheduled_arrival_time_2 && (
                                  <button
                                    type="button"
                                    title="مسح الموعد الثاني"
                                    onClick={() => handleEmpFieldChange(emp.id, 'scheduled_arrival_time_2', '', 50)}
                                    style={{
                                      background: '#f1f5f9',
                                      border: '1px solid #cbd5e1',
                                      borderRadius: 6,
                                      padding: '2px 6px',
                                      fontSize: '0.7rem',
                                      cursor: 'pointer',
                                      color: '#64748b'
                                    }}
                                  >
                                    ✕
                                  </button>
                                )}
                              </div>
                            </div>
                          </td>
                          <td>
                            <input
                              type="number"
                              min={1}
                              max={24}
                              step={0.5}
                              className="form-input"
                              value={emp.daily_working_hours}
                              onChange={(e) =>
                                handleEmpFieldChange(emp.id, 'daily_working_hours', e.target.value, 450)
                              }
                              style={{ height: 32, textAlign: 'center', fontWeight: 700 }}
                            />
                          </td>
                          <td>
                            <select
                              className="form-input"
                              value={emp.weekly_off_day || 'الجمعة'}
                              onChange={(e) => handleEmpFieldChange(emp.id, 'weekly_off_day', e.target.value, 100)}
                              style={{ height: 32, fontWeight: 700 }}
                            >
                              {WEEKDAYS_AR.map((day) => (
                                <option key={day} value={day}>
                                  {day}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', alignItems: 'center' }}>
                              <button
                                type="button"
                                onClick={() =>
                                  handleEmpFieldChange(
                                    emp.id,
                                    'lunch_break_allowed',
                                    emp.lunch_break_allowed === false ? true : false,
                                    50
                                  )
                                }
                                title={
                                  emp.lunch_break_allowed === false
                                    ? 'غير مصرّح لهذا الموظف باستراحة غداء — اضغط للتصريح'
                                    : 'مصرّح لهذا الموظف باستراحة غداء — اضغط لإلغاء التصريح'
                                }
                                style={{
                                  width: '100%',
                                  height: 26,
                                  borderRadius: 6,
                                  fontSize: '0.73rem',
                                  fontWeight: 800,
                                  cursor: 'pointer',
                                  border: emp.lunch_break_allowed === false ? '1px solid #fca5a5' : '1px solid #86efac',
                                  background: emp.lunch_break_allowed === false ? '#fef2f2' : '#f0fdf4',
                                  color: emp.lunch_break_allowed === false ? '#b91c1c' : '#166534',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: 4
                                }}
                              >
                                {emp.lunch_break_allowed === false ? '🚫 غير مصرّح' : '✅ مصرّح'}
                              </button>
                              {emp.lunch_break_allowed !== false ? (
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  placeholder={`عام (${settings.lunch_free_minutes} د)`}
                                  className="form-input"
                                  value={
                                    emp.lunch_free_minutes === null || emp.lunch_free_minutes === undefined
                                      ? ''
                                      : String(emp.lunch_free_minutes)
                                  }
                                  onChange={(e) => {
                                    const cleaned = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
                                    handleEmpFieldChange(
                                      emp.id,
                                      'lunch_free_minutes',
                                      cleaned === '' ? '' : cleaned,
                                      450
                                    );
                                  }}
                                  onBlur={() => {
                                    const latest = employeesRef.current.find((r) => r.id === emp.id) || emp;
                                    if (dirtyEmpIdsRef.current.has(emp.id)) {
                                      handleSaveEmployeeSchedule(latest);
                                    }
                                  }}
                                  title="مدة استراحة الغداء المجانية بالدقائق لهذا الموظف (اتركها فارغة لاستخدام المدة العامة)"
                                  style={{ height: 28, textAlign: 'center', fontWeight: 700, borderColor: '#7dd3fc', fontSize: '0.82rem' }}
                                />
                              ) : (
                                <span
                                  style={{
                                    fontSize: '0.7rem',
                                    fontWeight: 700,
                                    color: '#94a3b8',
                                    lineHeight: 1.25
                                  }}
                                >
                                  بدون استراحة غداء
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <input
                              type="text"
                              inputMode="numeric"
                              className="form-input"
                              value={emp.attendance_pin || ''}
                              disabled={!canEditSettings}
                              onChange={(e) => {
                                const val = e.target.value.slice(0, 12);
                                handleEmpFieldChange(emp.id, 'attendance_pin', val, 500);
                              }}
                              placeholder="بدون PIN"
                              title="رمز دخول اختياري للهاتف (اتركه فارغاً للدخول المباشر من الجهاز المعتمد)"
                              style={{ height: 30, textAlign: 'center', fontWeight: 800, direction: 'ltr', fontSize: '0.8rem' }}
                            />
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', alignItems: 'center' }}>
                              <div style={{ display: 'flex', gap: '0.3rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  onClick={() => handleCopyEmployeePhoneLink(emp)}
                                  className="btn btn-secondary btn-sm"
                                  title="نسخ الرابط الشخصي لفتح صفحة QR على هاتف الموظف (يتفعّل على جهاز واحد فقط)"
                                  style={{ fontWeight: 700, fontSize: '0.76rem' }}
                                >
                                  🔗 نسخ الرابط
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleWhatsAppEmployeeLink(emp)}
                                  className="btn btn-sm"
                                  title="إرسال الرابط الشخصي للموظف عبر واتساب"
                                  style={{
                                    background: '#ecfdf5',
                                    color: '#047857',
                                    border: '1px solid #6ee7b7',
                                    fontWeight: 700,
                                    fontSize: '0.76rem'
                                  }}
                                >
                                  💬 واتساب
                                </button>
                              </div>
                              {emp.is_device_bound ? (
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                                  <span
                                    title={
                                      emp.bound_device_name
                                        ? `${emp.bound_device_name}${emp.bound_device_at ? ` — ${formatAmmanDateTimeAr(emp.bound_device_at)}` : ''}`
                                        : 'مرتبط بجهاز واحد معتمد'
                                    }
                                    style={{
                                      display: 'inline-block',
                                      padding: '2px 7px',
                                      borderRadius: 999,
                                      fontSize: '0.68rem',
                                      fontWeight: 800,
                                      background: '#dcfce7',
                                      color: '#166534',
                                      border: '1px solid #86efac'
                                    }}
                                  >
                                    🔒 مرتبط بجهاز معتمد
                                  </span>
                                  {emp.bound_device_name && (
                                    <div style={{ fontSize: '0.66rem', color: '#475569', maxWidth: 210, lineHeight: 1.3 }}>
                                      {emp.bound_device_name}
                                      {emp.bound_device_at ? ` • ${formatAmmanDateTimeAr(emp.bound_device_at)}` : ''}
                                    </div>
                                  )}
                                  {canEditSettings && (
                                    <button
                                      type="button"
                                      disabled={busyKey === `reset-emp-dev-${emp.id}`}
                                      onClick={() => handleResetEmployeeDevice(emp)}
                                      style={{
                                        background: '#fef2f2',
                                        color: '#b91c1c',
                                        border: '1px solid #fca5a5',
                                        borderRadius: 6,
                                        padding: '2px 7px',
                                        fontSize: '0.68rem',
                                        fontWeight: 700,
                                        cursor: 'pointer'
                                      }}
                                    >
                                      {busyKey === `reset-emp-dev-${emp.id}` ? '...' : '🔓 إلغاء ربط الجهاز'}
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                                  <span
                                    style={{
                                      display: 'inline-block',
                                      padding: '2px 7px',
                                      borderRadius: 999,
                                      fontSize: '0.68rem',
                                      fontWeight: 700,
                                      background: '#f1f5f9',
                                      color: '#475569',
                                      border: '1px solid #cbd5e1'
                                    }}
                                  >
                                    ⏳ بانتظار التفعيل (جهاز واحد)
                                  </span>
                                  {canEditSettings && (
                                    <button
                                      type="button"
                                      disabled={busyKey === `reset-emp-dev-${emp.id}`}
                                      onClick={() => handleResetEmployeeDevice(emp)}
                                      title="إلغاء الرابط السابق وتوليد رابط جديد"
                                      style={{
                                        background: '#f8fafc',
                                        color: '#475569',
                                        border: '1px solid #cbd5e1',
                                        borderRadius: 6,
                                        padding: '1px 6px',
                                        fontSize: '0.66rem',
                                        fontWeight: 700,
                                        cursor: 'pointer'
                                      }}
                                    >
                                      {busyKey === `reset-emp-dev-${emp.id}` ? '...' : '🔄 تجديد الرابط'}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {savingEmpId === emp.id ? (
                              <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#2563eb' }}>جاري الحفظ...</span>
                            ) : savedEmpBadgeId === emp.id ? (
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '3px 7px',
                                  borderRadius: 999,
                                  fontSize: '0.72rem',
                                  fontWeight: 800,
                                  background: '#dcfce7',
                                  color: '#166534'
                                }}
                              >
                                ✅ تم التثبيت
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSaveEmployeeSchedule(emp)}
                                className="btn btn-secondary btn-sm"
                                style={{ fontSize: '0.74rem', fontWeight: 700 }}
                              >
                                💾 حفظ
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 5. Live Today's Attendance Monitor */}
          {subTab === 'live' && (
            <div className="card" style={{ marginBottom: 0 }}>
              <div className="card-header">
                <span className="card-title">📡 مراقبة حركات الدوام المباشرة اليوم والشفتات المفتوحة</span>
                <span className="mod-header-total-pill">السجلات: {todayLogs.length}</span>
              </div>
              <div className="table-responsive">
                <table className="custom-table" style={{ marginBottom: 0, minWidth: 880 }}>
                  <thead>
                    <tr style={{ background: '#f1f5f9' }}>
                      <th>الموظف</th>
                      <th style={{ textAlign: 'center' }}>التاريخ</th>
                      <th style={{ textAlign: 'center' }}>الدخول</th>
                      <th style={{ textAlign: 'center', background: '#e0f2fe', color: '#075985', minWidth: 160 }}>🍽️ مغادرة الغداء</th>
                      <th style={{ textAlign: 'center' }}>الخروج</th>
                      <th style={{ textAlign: 'center' }}>مغادرات مخصومة</th>
                      <th style={{ textAlign: 'center' }}>صافي الساعات</th>
                      <th style={{ textAlign: 'center' }}>الحالة</th>
                      <th style={{ textAlign: 'right' }}>ملاحظة الموظف</th>
                      <th style={{ textAlign: 'center' }}>تحكم</th>
                    </tr>
                  </thead>
                  <tbody>
                    {todayLogs.length === 0 ? (
                      <tr>
                        <td colSpan={10} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                          لم يسجل أي موظف دخوله اليوم عبر QR بعد.
                        </td>
                      </tr>
                    ) : (
                      todayLogs.map((log) => {
                        const allBreaks = Array.isArray(log.breaks) ? log.breaks : [];
                        const lunchBreaks = allBreaks.filter((b) => b.break_type === 'lunch');
                        const openLunchBreak = lunchBreaks.find((b) => !b.returned_at) || null;
                        const firstLunch = lunchBreaks[0] || null;
                        const lastLunch = lunchBreaks.length > 0 ? lunchBreaks[lunchBreaks.length - 1] : null;
                        const lunchTotalSec = lunchBreaks
                          .filter((b) => Boolean(b.returned_at))
                          .reduce((sum, b) => sum + Number(b.total_seconds || 0), 0);
                        const lunchDeductSec = lunchBreaks
                          .filter((b) => Boolean(b.returned_at))
                          .reduce((sum, b) => sum + Number(b.deductible_seconds || 0), 0);

                        const manualLunchOut = !firstLunch ? String(log.lunch_out || '').trim() : '';
                        const manualLunchIn = !firstLunch ? String(log.lunch_in || '').trim() : '';
                        const manualLunchOutMins = parseTimeToMinutes(manualLunchOut);
                        const manualLunchInMins = parseTimeToMinutes(manualLunchIn);
                        let manualLunchTotalMins: number | null = null;
                        if (manualLunchOutMins !== null && manualLunchInMins !== null) {
                          manualLunchTotalMins =
                            manualLunchInMins >= manualLunchOutMins
                              ? manualLunchInMins - manualLunchOutMins
                              : 1440 - manualLunchOutMins + manualLunchInMins;
                        }
                        const manualLunchDeductSec = Math.max(0, Math.round(Number(log.lunch_break_hours || 0) * 3600));

                        const hasLunchRecord = Boolean(firstLunch || manualLunchOut || manualLunchIn);
                        const lunchStartLabel = firstLunch?.departed_at
                          ? formatAmmanShortTime12Ar(firstLunch.departed_at)
                          : formatHHMM12Ar(manualLunchOut);
                        const lunchEndLabel = openLunchBreak
                          ? 'الآن'
                          : lastLunch?.returned_at
                            ? formatAmmanShortTime12Ar(lastLunch.returned_at)
                            : manualLunchIn
                              ? formatHHMM12Ar(manualLunchIn)
                              : manualLunchOut
                                ? 'لم يعد بعد'
                                : '';
                        const isLunchCurrentlyOpen = Boolean(openLunchBreak || (manualLunchOut && !manualLunchIn));
                        const displayLunchTotalSec = firstLunch
                          ? lunchTotalSec
                          : manualLunchTotalMins !== null
                            ? manualLunchTotalMins * 60
                            : 0;
                        const displayLunchDeductSec = firstLunch ? lunchDeductSec : manualLunchDeductSec;

                        return (
                        <tr key={log.id}>
                          <td>
                            <div style={{ fontWeight: 800 }}>{log.employee_name}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{log.employee_code}</div>
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 700 }}>{log.work_date}</td>
                          <td style={{ textAlign: 'center' }}>
                            <div style={{ fontWeight: 700 }}>{formatAmmanShortTime12Ar(log.check_in_at)}</div>
                            {typeof log.arrival_diff_minutes === 'number' && log.arrival_diff_minutes > 0 && (
                              <div
                                title={
                                  log.scheduled_arrival_time
                                    ? `متأخر عن موعد الوصول المعتمد (${log.scheduled_arrival_time})`
                                    : undefined
                                }
                                style={{
                                  display: 'inline-block',
                                  marginTop: 3,
                                  padding: '1px 7px',
                                  borderRadius: 999,
                                  fontSize: '0.7rem',
                                  fontWeight: 800,
                                  background: '#fee2e2',
                                  color: '#b91c1c',
                                  border: '1px solid #fca5a5'
                                }}
                              >
                                ⚠️ متأخر {formatSecondsHoursMinutesAr(log.arrival_diff_minutes * 60)}
                              </div>
                            )}
                            {typeof log.arrival_diff_minutes === 'number' && log.arrival_diff_minutes < 0 && (
                              <div
                                title={
                                  log.scheduled_arrival_time
                                    ? `مبكر عن موعد الوصول المعتمد (${log.scheduled_arrival_time})`
                                    : undefined
                                }
                                style={{
                                  display: 'inline-block',
                                  marginTop: 3,
                                  padding: '1px 7px',
                                  borderRadius: 999,
                                  fontSize: '0.7rem',
                                  fontWeight: 800,
                                  background: '#dbeafe',
                                  color: '#1d4ed8',
                                  border: '1px solid #93c5fd'
                                }}
                              >
                                ⏰ مبكر {formatSecondsHoursMinutesAr(Math.abs(log.arrival_diff_minutes) * 60)}
                              </div>
                            )}
                            {log.arrival_diff_minutes === 0 && (
                              <div
                                title={
                                  log.scheduled_arrival_time
                                    ? `وصل في الموعد المعتمد (${log.scheduled_arrival_time})`
                                    : undefined
                                }
                                style={{
                                  display: 'inline-block',
                                  marginTop: 3,
                                  padding: '1px 7px',
                                  borderRadius: 999,
                                  fontSize: '0.7rem',
                                  fontWeight: 800,
                                  background: '#dcfce7',
                                  color: '#047857',
                                  border: '1px solid #86efac'
                                }}
                              >
                                ✅ في الموعد
                              </div>
                            )}
                          </td>
                          <td style={{ textAlign: 'center', background: hasLunchRecord ? '#f0f9ff' : 'transparent' }}>
                            {hasLunchRecord ? (
                              <div>
                                <div style={{ fontWeight: 800, color: '#075985', fontSize: '0.82rem', whiteSpace: 'nowrap' }}>
                                  {lunchStartLabel}
                                  {lunchEndLabel ? ` ← ${lunchEndLabel}` : ''}
                                </div>
                                {isLunchCurrentlyOpen ? (
                                  <div
                                    style={{
                                      display: 'inline-block',
                                      marginTop: 3,
                                      padding: '1px 7px',
                                      borderRadius: 999,
                                      fontSize: '0.7rem',
                                      fontWeight: 800,
                                      background: '#fef3c7',
                                      color: '#92400e',
                                      border: '1px solid #fcd34d'
                                    }}
                                  >
                                    🍽️ في مغادرة غداء
                                  </div>
                                ) : displayLunchDeductSec > 0 ? (
                                  <div
                                    style={{
                                      display: 'inline-block',
                                      marginTop: 3,
                                      padding: '1px 7px',
                                      borderRadius: 999,
                                      fontSize: '0.7rem',
                                      fontWeight: 800,
                                      background: '#fee2e2',
                                      color: '#b91c1c',
                                      border: '1px solid #fca5a5'
                                    }}
                                  >
                                    🍽️ {formatSecondsHoursMinutesAr(displayLunchTotalSec)} (خصم {formatSecondsHoursMinutesAr(displayLunchDeductSec)})
                                  </div>
                                ) : (
                                  <div
                                    style={{
                                      display: 'inline-block',
                                      marginTop: 3,
                                      padding: '1px 7px',
                                      borderRadius: 999,
                                      fontSize: '0.7rem',
                                      fontWeight: 800,
                                      background: '#dcfce7',
                                      color: '#047857',
                                      border: '1px solid #86efac'
                                    }}
                                  >
                                    🍽️ {formatSecondsHoursMinutesAr(displayLunchTotalSec)} (مجانية)
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span style={{ color: '#94a3b8' }}>—</span>
                            )}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {log.check_out_at ? formatAmmanShortTime12Ar(log.check_out_at) : '—'}
                          </td>
                          <td style={{ textAlign: 'center', color: log.deductible_break_seconds > 0 ? '#b91c1c' : '#64748b' }}>
                            {formatSecondsHoursMinutesAr(log.deductible_break_seconds)}
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 800, color: '#047857' }}>
                            {log.status === 'completed' ? formatSecondsHoursMinutesAr(log.net_work_seconds) : 'جاري الحساب'}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '0.2rem 0.65rem',
                                borderRadius: 999,
                                fontSize: '0.75rem',
                                fontWeight: 800,
                                background:
                                  log.status === 'active'
                                    ? '#dcfce7'
                                    : log.status === 'on_break'
                                      ? '#fef3c7'
                                      : '#dbeafe',
                                color:
                                  log.status === 'active'
                                    ? '#166534'
                                    : log.status === 'on_break'
                                      ? '#92400e'
                                      : '#1e40af'
                              }}
                            >
                              {log.status === 'active'
                                ? '🟢 على رأس عمله'
                                : log.status === 'on_break'
                                  ? log.active_break_type === 'lunch'
                                    ? '🍽️ في استراحة غداء'
                                    : '☕ في مغادرة'
                                  : '✅ مكتمل'}
                            </span>
                          </td>
                          <td
                            style={{
                              textAlign: 'right',
                              fontSize: '0.8rem',
                              color: log.employee_notes ? '#0f172a' : '#94a3b8',
                              maxWidth: 220,
                              wordBreak: 'break-word'
                            }}
                          >
                            {log.employee_notes || '—'}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {log.status !== 'completed' ? (
                              <button
                                type="button"
                                disabled={busyKey === `force-${log.id}`}
                                onClick={() => handleForceCheckout(log)}
                                className="btn btn-sm"
                                style={{
                                  background: '#fef2f2',
                                  color: '#b91c1c',
                                  border: '1px solid #fca5a5',
                                  fontWeight: 700
                                }}
                              >
                                إنهاء إداري
                              </button>
                            ) : (
                              <span style={{ fontSize: '0.76rem', color: '#64748b' }}>—</span>
                            )}
                          </td>
                        </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
