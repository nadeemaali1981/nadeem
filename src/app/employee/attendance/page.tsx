'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatAmmanFullDateAr,
  formatAmmanShortTime12Ar,
  formatAmmanTime12Ar,
  formatSecondsHMS,
  formatSecondsHoursMinutesAr,
  getAmmanMonthString,
  getAmmanShortTime,
  parseTimeToMinutes,
  resolveClosestScheduledArrival
} from '@/lib/ammanTime';
import {
  broadcastAttendanceUpdated,
  COMPANY_SETTINGS_BROADCAST_CHANNEL,
  COMPANY_SETTINGS_STORAGE_EVENT_KEY
} from '@/lib/terminalSync';

type ScannerAction = 'auto' | 'check_in' | 'depart_lunch' | 'return' | 'check_out';

interface BoundProfile {
  id: number;
  branch_id: number | null;
  branch_name: string;
  employee_id: string;
  name: string;
  job_title: string;
  has_pin?: boolean;
}

interface EmployeeUser {
  id: number;
  branch_id?: number | null;
  branch_name?: string;
  employee_id: string;
  name: string;
  job_title: string;
  daily_working_hours: number;
  scheduled_arrival_time: string;
  scheduled_arrival_time_1?: string;
  scheduled_arrival_time_2?: string;
  weekly_off_day: string;
  lunch_break_allowed?: boolean;
  lunch_free_minutes: number;
  has_pin?: boolean;
  bound_device_name?: string;
  bound_device_at?: string | null;
}

interface AttendanceBreak {
  id: number;
  break_type: 'regular' | 'lunch';
  departed_at: string;
  returned_at: string | null;
  total_seconds: number;
  free_seconds: number;
  deductible_seconds: number;
}

interface AttendanceLog {
  id: number;
  employee_id: number;
  work_date: string;
  scheduled_arrival_time?: string;
  status: 'active' | 'on_break' | 'completed';
  check_in_at: string;
  check_out_at: string | null;
  total_shift_seconds: number;
  deductible_break_seconds: number;
  free_lunch_seconds: number;
  net_work_seconds: number;
  closed_deductible_seconds?: number;
  lunch_allowance_seconds?: number;
  remaining_free_lunch_seconds?: number;
  is_early_checkin?: boolean;
  employee_notes?: string;
  lunch_out?: string;
  lunch_in?: string;
  lunch_break_hours?: number;
  breaks: AttendanceBreak[];
  open_break: AttendanceBreak | null;
}

interface EarlyRequest {
  id: number;
  work_date: string;
  requested_at: string;
  scheduled_arrival_time: string;
  early_minutes: number;
  status: 'pending' | 'approved' | 'rejected' | 'consumed';
}

interface MonthlySummary {
  month: string;
  total_days: number;
  completed_days: number;
  total_net_seconds: number;
  total_deductible_break_seconds: number;
}

const EMP_TOKEN_KEY = 'nadeem_emp_attendance_token';
const EMP_USER_KEY = 'nadeem_emp_attendance_user';
const EMP_DEVICE_ID_KEY = 'nadeem_emp_device_id_v1';
const EMP_COOKIE_NAME = 'nadeem_emp_token';
const EMP_DEVICE_COOKIE_NAME = 'nadeem_emp_device_id';
const SCAN_COOLDOWN_MS = 2500;

function formatHHMM12Ar(hhmm?: string | null): string {
  const mins = parseTimeToMinutes(hhmm);
  if (mins === null) return '';
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const period = h24 >= 12 ? 'م' : 'ص';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

function writeCookie(name: string, value: string, maxAgeSec: number) {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAgeSec}; SameSite=Lax${secure}`;
  } catch {}
}

function readCookie(name: string): string {
  try {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    return '';
  }
}

function saveEmployeeCookie(token: string) {
  writeCookie(EMP_COOKIE_NAME, token, 60 * 60 * 24 * 365);
}

function readEmployeeCookie(): string {
  return readCookie(EMP_COOKIE_NAME);
}

function clearEmployeeCookie() {
  writeCookie(EMP_COOKIE_NAME, '', 0);
}

const IDB_DB_NAME = 'nadeem_attendance_device_db';
const IDB_STORE_NAME = 'kv';

function isValidDeviceIdFormat(val: string): boolean {
  return /^[A-Za-z0-9_-]{8,128}$/.test(val);
}

function readIdbDeviceId(): Promise<string> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve('');
      const req = indexedDB.open(IDB_DB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          if (!req.result.objectStoreNames.contains(IDB_STORE_NAME)) {
            req.result.createObjectStore(IDB_STORE_NAME);
          }
        } catch {}
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(IDB_STORE_NAME, 'readonly');
          const getReq = tx.objectStore(IDB_STORE_NAME).get(EMP_DEVICE_ID_KEY);
          getReq.onsuccess = () => {
            const val = String(getReq.result || '').trim();
            db.close();
            resolve(isValidDeviceIdFormat(val) ? val : '');
          };
          getReq.onerror = () => {
            db.close();
            resolve('');
          };
        } catch {
          resolve('');
        }
      };
      req.onerror = () => resolve('');
    } catch {
      resolve('');
    }
  });
}

function writeIdbDeviceId(deviceId: string): void {
  if (!isValidDeviceIdFormat(deviceId)) return;
  try {
    if (typeof indexedDB === 'undefined') return;
    const req = indexedDB.open(IDB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      try {
        if (!req.result.objectStoreNames.contains(IDB_STORE_NAME)) {
          req.result.createObjectStore(IDB_STORE_NAME);
        }
      } catch {}
    };
    req.onsuccess = () => {
      try {
        const db = req.result;
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        tx.objectStore(IDB_STORE_NAME).put(deviceId, EMP_DEVICE_ID_KEY);
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
      } catch {}
    };
  } catch {}
}

async function readExistingEmployeeDeviceId(): Promise<string> {
  let id = '';
  try {
    id = (localStorage.getItem(EMP_DEVICE_ID_KEY) || '').trim();
  } catch {}
  if (isValidDeviceIdFormat(id)) return id;

  id = readCookie(EMP_DEVICE_COOKIE_NAME).trim();
  if (isValidDeviceIdFormat(id)) {
    try {
      localStorage.setItem(EMP_DEVICE_ID_KEY, id);
    } catch {}
    writeIdbDeviceId(id);
    return id;
  }

  id = await readIdbDeviceId();
  if (isValidDeviceIdFormat(id)) {
    try {
      localStorage.setItem(EMP_DEVICE_ID_KEY, id);
    } catch {}
    return id;
  }
  return '';
}

function generateFreshClientDeviceId(): string {
  let randPart = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      randPart = crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();
    } else if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      randPart = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
  } catch {}
  if (!randPart) {
    randPart = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.toUpperCase();
  }
  return `EMPDEV-${randPart}`;
}

function getOrCreateEmployeeDeviceId(): string {
  let id = '';
  try {
    id = (localStorage.getItem(EMP_DEVICE_ID_KEY) || '').trim();
  } catch {}
  if (!isValidDeviceIdFormat(id)) {
    id = readCookie(EMP_DEVICE_COOKIE_NAME).trim();
  }
  if (!isValidDeviceIdFormat(id)) {
    id = generateFreshClientDeviceId();
  }
  try {
    localStorage.setItem(EMP_DEVICE_ID_KEY, id);
  } catch {}
  writeIdbDeviceId(id);
  return id;
}

function persistEmployeeDeviceId(deviceId: string) {
  const clean = String(deviceId || '').trim();
  if (!isValidDeviceIdFormat(clean)) return;
  try {
    localStorage.setItem(EMP_DEVICE_ID_KEY, clean);
  } catch {}
  writeIdbDeviceId(clean);
}

function sanitizeIncomingLinkToken(raw: string): string {
  let cleaned = String(raw || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
    .trim();
  if (!cleaned) return '';
  try {
    if (/%[0-9A-Fa-f]{2}/.test(cleaned)) {
      cleaned = decodeURIComponent(cleaned).trim();
    }
  } catch {}
  const match = cleaned.match(/EMP1_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
  return match ? match[0] : cleaned;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 2
): Promise<Response> {
  let lastErr: any = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, { credentials: 'same-origin', ...init });
      if (res.status !== 502 && res.status !== 503 && res.status !== 504) {
        return res;
      }
      if (attempt === maxRetries) return res;
    } catch (err) {
      lastErr = err;
      if (attempt === maxRetries) throw err;
    }
    await new Promise((r) => window.setTimeout(r, 850 * (attempt + 1)));
  }
  throw lastErr || new Error('Network error');
}

function isInAppWebViewBrowser(): boolean {
  try {
    const ua = navigator.userAgent || '';
    return /WhatsApp|FBAN|FBAV|FB_IAB|Instagram|Line\/|Snapchat|Telegram|Messenger|\bwv\b/i.test(ua);
  } catch {
    return false;
  }
}

async function copyTextWithFallback(text: string): Promise<boolean> {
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

export default function EmployeeAttendancePage() {
  // Company name (synced live from "بيانات المنشأة والنظام")
  const [companyName, setCompanyName] = useState<string>('نديم للحسابات');

  // Device-bound identity & login state (NO employee dropdown list!)
  const [checkingIdentity, setCheckingIdentity] = useState(true);
  const [boundEmployee, setBoundEmployee] = useState<EmployeeUser | null>(null);
  const [boundProfiles, setBoundProfiles] = useState<BoundProfile[]>([]);
  const [switchingProfileId, setSwitchingProfileId] = useState<number | null>(null);
  const [pendingInAppLinkToken, setPendingInAppLinkToken] = useState<string>('');
  const [retryableLinkToken, setRetryableLinkToken] = useState<string>('');
  const [activatingLink, setActivatingLink] = useState(false);
  const [deviceLockError, setDeviceLockError] = useState('');
  const [empPin, setEmpPin] = useState('');
  const [showEmpPin, setShowEmpPin] = useState(false);
  const [copiedInAppLink, setCopiedInAppLink] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);

  // Authenticated employee & attendance state
  const [user, setUser] = useState<EmployeeUser | null>(null);
  const [empToken, setEmpToken] = useState<string>('');
  const [attendanceState, setAttendanceState] = useState<'not_checked_in' | 'active' | 'on_break' | 'completed'>('not_checked_in');
  const [activeCheckinLog, setActiveCheckinLog] = useState<AttendanceLog | null>(null);
  const [completedLog, setCompletedLog] = useState<AttendanceLog | null>(null);
  const [earlyCheckinStatus, setEarlyCheckinStatus] = useState<'none' | 'pending' | 'approved' | 'rejected'>('none');
  const [earlyCheckinRequest, setEarlyCheckinRequest] = useState<EarlyRequest | null>(null);
  const [monthlyLogs, setMonthlyLogs] = useState<AttendanceLog[]>([]);
  const [monthlySummary, setMonthlySummary] = useState<MonthlySummary | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getAmmanMonthString());
  const [ammanDate, setAmmanDate] = useState<string>('');
  const [statusLoading, setStatusLoading] = useState(false);

  // Live clock & server time offset
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const serverOffsetMsRef = useRef<number>(0);

  // Feedback banner
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Scanner modal state
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerAction, setScannerAction] = useState<ScannerAction | null>(null);
  const [cameraError, setCameraError] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [manualQrInput, setManualQrInput] = useState('');
  const [pendingActiveQrToken, setPendingActiveQrToken] = useState<string | null>(null);
  const [personalLinkBound, setPersonalLinkBound] = useState(false);
  const [cameraAutoProcessing, setCameraAutoProcessing] = useState(false);
  const [hasPendingCameraQr, setHasPendingCameraQr] = useState(false);
  const [requireQrForLunchDepart, setRequireQrForLunchDepart] = useState(true);
  const [shiftNote, setShiftNote] = useState('');
  const [savedShiftNote, setSavedShiftNote] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteSavedToast, setNoteSavedToast] = useState(false);

  // Mandatory React Refs to prevent stale closures & duplicate camera submissions
  const isProcessingRef = useRef<boolean>(false);
  const noteDirtyRef = useRef<boolean>(false);
  const scannerActionRef = useRef<ScannerAction | null>(null);
  const activeLogRef = useRef<AttendanceLog | null>(null);
  const userRef = useRef<EmployeeUser | null>(null);
  const empTokenRef = useRef<string>('');
  const deviceIdRef = useRef<string>('');
  const lastScanAtRef = useRef<number>(0);
  const html5QrRef = useRef<any>(null);
  const selectedMonthRef = useRef<string>(selectedMonth);
  const justCompletedWorkDateRef = useRef<string | null>(null);
  const pendingCameraQrRef = useRef<string | null>(null);
  const statusLoadedForUserIdRef = useRef<number | null>(null);

  // Keep refs in sync on every render
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    empTokenRef.current = empToken;
  }, [empToken]);

  useEffect(() => {
    activeLogRef.current = activeCheckinLog;
  }, [activeCheckinLog]);

  useEffect(() => {
    scannerActionRef.current = scannerAction;
  }, [scannerAction]);

  useEffect(() => {
    selectedMonthRef.current = selectedMonth;
  }, [selectedMonth]);

  // Live 1-second clock tick
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now() + serverOffsetMsRef.current);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Sync live company name from "بيانات المنشأة والنظام"
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/settings/company', { cache: 'no-store' });
        const data = await res.json();
        if (active && res.ok && data?.success && data?.settings?.company_name) {
          setCompanyName(String(data.settings.company_name));
        }
      } catch {}
    })();

    let compChannel: BroadcastChannel | null = null;
    try {
      if ('BroadcastChannel' in window) {
        compChannel = new BroadcastChannel(COMPANY_SETTINGS_BROADCAST_CHANNEL);
        compChannel.onmessage = (ev) => {
          const nextName = ev?.data?.settings?.company_name;
          if (nextName) setCompanyName(String(nextName));
        };
      }
    } catch {}

    const onCompStorage = (ev: StorageEvent) => {
      if (ev.key === COMPANY_SETTINGS_STORAGE_EVENT_KEY && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue);
          if (parsed?.settings?.company_name) setCompanyName(String(parsed.settings.company_name));
        } catch {}
      }
    };
    window.addEventListener('storage', onCompStorage);

    return () => {
      active = false;
      window.removeEventListener('storage', onCompStorage);
      try {
        compChannel?.close();
      } catch {}
    };
  }, []);

  useEffect(() => {
    try {
      document.title = `${companyName} — بوابة دوام الموظفين (QR)`;
    } catch {}
  }, [companyName]);

  const clearInvalidSession = useCallback((reason?: string) => {
    clearEmployeeCookie();
    try {
      localStorage.removeItem(EMP_TOKEN_KEY);
      localStorage.removeItem(EMP_USER_KEY);
      localStorage.removeItem('nadeem_emp_personal_link_bound');
    } catch {}
    empTokenRef.current = '';
    userRef.current = null;
    activeLogRef.current = null;
    justCompletedWorkDateRef.current = null;
    statusLoadedForUserIdRef.current = null;
    setEmpToken('');
    setUser(null);
    setBoundEmployee(null);
    setPersonalLinkBound(false);
    setActiveCheckinLog(null);
    setCompletedLog(null);
    setMonthlyLogs([]);
    noteDirtyRef.current = false;
    setShiftNote('');
    setSavedShiftNote('');
    if (reason) setDeviceLockError(reason);
  }, []);

  const clearPinSessionOnly = useCallback((reason?: string) => {
    clearEmployeeCookie();
    try {
      localStorage.removeItem(EMP_TOKEN_KEY);
    } catch {}
    empTokenRef.current = '';
    userRef.current = null;
    activeLogRef.current = null;
    statusLoadedForUserIdRef.current = null;
    setEmpToken('');
    setUser(null);
    setActiveCheckinLog(null);
    setCompletedLog(null);
    if (reason) setLoginError(reason);
  }, []);

  const activateLinkOnThisDevice = useCallback(async (rawLinkToken: string) => {
    const linkToken = sanitizeIncomingLinkToken(rawLinkToken);
    if (!linkToken) {
      setDeviceLockError('رابط التفعيل غير مكتمل أو تالف — يرجى إعادة نسخ الرابط كاملاً من الإدارة.');
      return false;
    }
    // Prefer an existing stored ID if present; otherwise mint one as fallback (server still prioritizes its HttpOnly cookie!)
    const existingId = deviceIdRef.current || (await readExistingEmployeeDeviceId());
    const devId = existingId || generateFreshClientDeviceId();
    deviceIdRef.current = devId;
    setActivatingLink(true);
    setDeviceLockError('');
    setLoginError('');
    try {
      const linkRes = await fetchWithRetry(
        '/api/attendance/activate-link',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Employee-Device-Id': devId
          },
          body: JSON.stringify({ link: linkToken, deviceId: devId }),
          cache: 'no-store'
        },
        2
      );
      const linkData = await linkRes.json().catch(() => ({}));
      if (linkRes.ok && linkData?.success && linkData?.employee) {
        const finalDevId = String(linkData.device_id || devId);
        deviceIdRef.current = finalDevId;
        persistEmployeeDeviceId(finalDevId);
        setPendingInAppLinkToken('');
        setRetryableLinkToken('');
        setBoundEmployee(linkData.employee);
        if (Array.isArray(linkData.bound_profiles)) {
          setBoundProfiles(linkData.bound_profiles);
        }
        if (linkData.employee.branch_name) {
          setCompanyName(String(linkData.employee.branch_name));
        }

        // Clean ?link= from URL ONLY after activation succeeds
        try {
          window.history.replaceState({}, '', '/employee/attendance');
        } catch {}

        if (linkData.has_pin) {
          clearEmployeeCookie();
          try {
            localStorage.removeItem(EMP_TOKEN_KEY);
            localStorage.setItem(EMP_USER_KEY, JSON.stringify(linkData.employee));
            localStorage.setItem('nadeem_emp_personal_link_bound', '1');
          } catch {}
          empTokenRef.current = '';
          setEmpToken('');
          setUser(null);
          userRef.current = null;
          setPersonalLinkBound(true);
        } else {
          empTokenRef.current = linkData.token;
          userRef.current = linkData.employee;
          setEmpToken(linkData.token);
          setUser(linkData.employee);
          setPersonalLinkBound(true);
          saveEmployeeCookie(linkData.token);
          try {
            localStorage.setItem(EMP_TOKEN_KEY, linkData.token);
            localStorage.setItem(EMP_USER_KEY, JSON.stringify(linkData.employee));
            localStorage.setItem('nadeem_emp_personal_link_bound', '1');
          } catch {}
          if (linkData.newly_bound) {
            const brSuffix = linkData.employee.branch_name ? ` — فرع ${linkData.employee.branch_name}` : '';
            setFeedback({
              type: 'success',
              text: `🔒 تم تفعيل واعتماد هذا الجهاز باسمك (${linkData.employee.name}${brSuffix}) حصرياً — لن يعمل الرابط على أي جهاز آخر.`
            });
          }
        }
        return true;
      } else {
        setPendingInAppLinkToken('');
        const isPermanentFailure =
          linkRes.status === 401 ||
          linkRes.status === 403 ||
          linkRes.status === 404 ||
          Boolean(linkData?.device_locked) ||
          Boolean(linkData?.link_revoked) ||
          Boolean(linkData?.device_revoked);
        if (isPermanentFailure) {
          setRetryableLinkToken('');
          try {
            window.history.replaceState({}, '', '/employee/attendance');
          } catch {}
        } else {
          // Transient server error: keep ?link= in URL and allow instant 1-tap retry!
          setRetryableLinkToken(linkToken);
        }
        setDeviceLockError(
          linkData?.error ||
            '⛔ تعذر تفعيل الرابط — قد يكون مفعّلاً مسبقاً على جهاز آخر معتمد أو منتهي الصلاحية.'
        );
        return false;
      }
    } catch {
      // Network / cold-start error: NEVER strip ?link= from URL — let user retry immediately!
      setRetryableLinkToken(linkToken);
      setDeviceLockError('حدث خطأ مؤقت في الاتصال بالخادم أثناء تفعيل الجهاز — اضغط إعادة المحاولة بالأسفل');
      return false;
    } finally {
      setActivatingLink(false);
    }
  }, []);

  // Switch between bound branch profiles on the SAME device (for employees working in both branches)
  const handleSwitchBoundProfile = useCallback(async (targetEmpId: number) => {
    if (!targetEmpId || switchingProfileId) return;
    setSwitchingProfileId(targetEmpId);
    setFeedback(null);
    try {
      const devId = deviceIdRef.current || (await readExistingEmployeeDeviceId());
      const query = new URLSearchParams();
      if (devId) query.set('deviceId', devId);
      query.set('employeeId', String(targetEmpId));
      const res = await fetchWithRetry(
        `/api/attendance/device-identity?${query.toString()}`,
        {
          headers: devId ? { 'X-Employee-Device-Id': devId } : {},
          cache: 'no-store'
        },
        1
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success && data?.bound && data?.employee) {
        if (data.device_id) {
          deviceIdRef.current = String(data.device_id);
          persistEmployeeDeviceId(String(data.device_id));
        }
        setBoundEmployee(data.employee);
        if (Array.isArray(data.bound_profiles)) setBoundProfiles(data.bound_profiles);
        if (data.employee.branch_name) setCompanyName(String(data.employee.branch_name));
        justCompletedWorkDateRef.current = null;
        if (!data.requires_pin && data.token) {
          empTokenRef.current = data.token;
          userRef.current = data.employee;
          setEmpToken(data.token);
          setUser(data.employee);
          saveEmployeeCookie(data.token);
          try {
            localStorage.setItem(EMP_TOKEN_KEY, data.token);
            localStorage.setItem(EMP_USER_KEY, JSON.stringify(data.employee));
          } catch {}
        } else {
          clearEmployeeCookie();
          empTokenRef.current = '';
          setEmpToken('');
          setUser(null);
          userRef.current = null;
        }
      }
    } finally {
      setSwitchingProfileId(null);
    }
  }, [switchingProfileId]);

  // Capture direct phone-camera QR (?t= / ?qr=), activate personal link (?link=) on FIRST device only,
  // or resolve ONLY the employee profile(s) bound to this device (NEVER list other employees!).
  useEffect(() => {
    let mounted = true;
    (async () => {
      // Read existing stored ID WITHOUT prematurely minting a random ID (lets server HttpOnly cookie recover Safari!)
      const existingDevId = await readExistingEmployeeDeviceId();
      if (existingDevId) {
        deviceIdRef.current = existingDevId;
      }

      // 0. Check if employee arrived directly from native phone camera scan (/q?b=1&t=SHOP2_... or ?qr=SHOP2_...)
      let params: URLSearchParams | null = null;
      let linkToken = '';
      let directCameraQr = '';
      let urlBranchId = '';
      try {
        params = new URLSearchParams(window.location.search);
        directCameraQr = (params.get('t') || params.get('qr') || '').trim();
        urlBranchId = (params.get('b') || params.get('branch') || params.get('branchId') || '').trim();
        if (directCameraQr && directCameraQr.startsWith('SHOP2_')) {
          pendingCameraQrRef.current = directCameraQr;
          if (mounted) setHasPendingCameraQr(true);
        }
        linkToken = sanitizeIncomingLinkToken(params.get('link') || '');
      } catch {}

      // 1. Personal Activation Link (?link=EMP1_...) -> Single-device activation!
      // IMPORTANT: Do NOT strip ?link= from URL before checking in-app WebView,
      // otherwise tapping "Open in Safari/Chrome" loses the activation token!
      if (linkToken) {
        const existingLocalToken = (() => {
          try {
            return localStorage.getItem(EMP_TOKEN_KEY) || '';
          } catch {
            return '';
          }
        })();
        // Guard against WhatsApp/Instagram/Messenger in-app webview burning the 1-device lock accidentally
        if (isInAppWebViewBrowser() && !existingLocalToken && !existingDevId) {
          if (mounted) {
            setPendingInAppLinkToken(linkToken);
            setCheckingIdentity(false);
          }
          return;
        }

        await activateLinkOnThisDevice(linkToken);
        if (mounted) setCheckingIdentity(false);
        return;
      }

      // Clean URL params (?t=, ?qr=) when no activation link is pending so refreshing never replays an old QR token
      try {
        if (window.location.pathname === '/q' || window.location.search) {
          window.history.replaceState({}, '', '/employee/attendance');
        }
      } catch {}

      // 2. Fast-path restore from localStorage ONLY if we also verify against the server bound device
      const savedToken = (() => {
        try {
          return localStorage.getItem(EMP_TOKEN_KEY) || readEmployeeCookie() || '';
        } catch {
          return readEmployeeCookie() || '';
        }
      })();
      const savedUser = (() => {
        try {
          const s = localStorage.getItem(EMP_USER_KEY) || '';
          return s ? (JSON.parse(s) as EmployeeUser) : null;
        } catch {
          return null;
        }
      })();

      // Always verify device identity with server (/api/attendance/device-identity)
      // Notice: Even when existingDevId is empty (e.g., iOS Safari cleared localStorage), the browser still sends
      // the server-managed HttpOnly cookie (nadeem_emp_did_srv) and automatically heals this phone's identity!
      try {
        const identityParams = new URLSearchParams();
        if (existingDevId) identityParams.set('deviceId', existingDevId);
        if (directCameraQr) identityParams.set('qr', directCameraQr);
        if (urlBranchId) identityParams.set('branchId', urlBranchId);
        if (!directCameraQr && !urlBranchId && savedUser?.id) {
          identityParams.set('employeeId', String(savedUser.id));
        }

        const headers: Record<string, string> = {};
        if (existingDevId) headers['X-Employee-Device-Id'] = existingDevId;
        if (savedToken) {
          headers['X-Employee-Token'] = savedToken;
          headers['Authorization'] = `Bearer ${savedToken}`;
        }

        const res = await fetchWithRetry(
          `/api/attendance/device-identity${identityParams.toString() ? `?${identityParams.toString()}` : ''}`,
          { headers, cache: 'no-store' },
          2
        );
        const data = await res.json().catch(() => ({}));

        if (!mounted) return;

        if (res.ok && data?.success && data?.bound && data?.employee) {
          if (data.device_id) {
            deviceIdRef.current = String(data.device_id);
            persistEmployeeDeviceId(String(data.device_id));
          }
          if (Array.isArray(data.bound_profiles)) {
            setBoundProfiles(data.bound_profiles);
          }
          if (data.employee.branch_name) {
            setCompanyName(String(data.employee.branch_name));
          }
          setBoundEmployee(data.employee);
          setPersonalLinkBound(true);
          if (!data.requires_pin && data.token) {
            empTokenRef.current = data.token;
            userRef.current = data.employee;
            setEmpToken(data.token);
            setUser(data.employee);
            saveEmployeeCookie(data.token);
            try {
              localStorage.setItem(EMP_TOKEN_KEY, data.token);
              localStorage.setItem(EMP_USER_KEY, JSON.stringify(data.employee));
              localStorage.setItem('nadeem_emp_personal_link_bound', '1');
            } catch {}
          } else if (data.session_valid && savedToken) {
            // PIN-protected employee has a server-verified session token on this same bound device
            empTokenRef.current = savedToken;
            userRef.current = data.employee;
            setEmpToken(savedToken);
            setUser(data.employee);
            try {
              localStorage.setItem(EMP_USER_KEY, JSON.stringify(data.employee));
            } catch {}
          } else {
            // PIN required: clear any stale token and show ONLY this single bound employee's name + PIN input
            clearEmployeeCookie();
            try {
              localStorage.removeItem(EMP_TOKEN_KEY);
            } catch {}
            empTokenRef.current = '';
            setEmpToken('');
            setUser(null);
            userRef.current = null;
          }
        } else if (res.ok && data?.branch_not_activated) {
          // Device IS bound to another branch, but NOT yet activated for the scanned/requested branch!
          // Keep device identity intact and show the clear branch-specific activation notice + switch buttons
          if (data.device_id) {
            deviceIdRef.current = String(data.device_id);
            persistEmployeeDeviceId(String(data.device_id));
          }
          if (Array.isArray(data.bound_profiles)) {
            setBoundProfiles(data.bound_profiles);
          }
          pendingCameraQrRef.current = null;
          setHasPendingCameraQr(false);
          setUser(null);
          userRef.current = null;
          setBoundEmployee(null);
          setDeviceLockError(
            data.error ||
              '🔒 هذا الجهاز غير مفعّل لهذا الفرع بعد — يرجى فتح رابط تفعيل هذا الفرع المرسل من الإدارة لمرة واحدة.'
          );
        } else {
          // Device is NOT bound to any employee (or binding was reset by admin / employee inactive)
          clearInvalidSession(data?.error || undefined);
        }
      } catch {
        // Offline fallback only if we already had a locally saved bound session
        if (mounted && savedToken && savedUser?.id) {
          empTokenRef.current = savedToken;
          userRef.current = savedUser;
          setEmpToken(savedToken);
          setUser(savedUser);
          setBoundEmployee(savedUser);
          setPersonalLinkBound(true);
        }
      } finally {
        if (mounted) setCheckingIdentity(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [activateLinkOnThisDevice, clearInvalidSession]);

  const applyAttendancePayload = useCallback((data: any, isFromCheckout = false) => {
    if (!data) return;

    if (typeof data.serverTime === 'number') {
      serverOffsetMsRef.current = data.serverTime - Date.now();
      setNowMs(Date.now() + serverOffsetMsRef.current);
    }
    if (data.ammanDate) setAmmanDate(data.ammanDate);
    if (data.branch_name || data.shop_name) {
      setCompanyName(String(data.branch_name || data.shop_name));
    }
    if (typeof data.require_qr_for_lunch_depart === 'boolean') {
      setRequireQrForLunchDepart(data.require_qr_for_lunch_depart);
    }
    if (data.employee) {
      setUser(data.employee);
      userRef.current = data.employee;
      try {
        localStorage.setItem(EMP_USER_KEY, JSON.stringify(data.employee));
      } catch {}
    }

    // Never allow polling to reactivate a completed shift
    if (isFromCheckout || data.state === 'completed') {
      setAttendanceState('completed');
      setActiveCheckinLog(null);
      activeLogRef.current = null;
      setCompletedLog(data.completed_log || null);
      setEarlyCheckinStatus('none');
      setEarlyCheckinRequest(null);
      if (data.completed_log?.work_date) {
        justCompletedWorkDateRef.current = data.completed_log.work_date;
      }
    } else if (data.state === 'active' || data.state === 'on_break') {
      // Extra guard: if a log was already completed for this work_date, never reactivate it
      if (
        justCompletedWorkDateRef.current &&
        data.active_checkin_log?.work_date === justCompletedWorkDateRef.current &&
        data.active_checkin_log?.status === 'completed'
      ) {
        setAttendanceState('completed');
        setActiveCheckinLog(null);
        activeLogRef.current = null;
        setEarlyCheckinStatus('none');
      } else {
        justCompletedWorkDateRef.current = null;
        setAttendanceState(data.state);
        setActiveCheckinLog(data.active_checkin_log || null);
        activeLogRef.current = data.active_checkin_log || null;
        setCompletedLog(null);
        setEarlyCheckinStatus('none');
        setEarlyCheckinRequest(null);
      }
    } else {
      setAttendanceState('not_checked_in');
      setActiveCheckinLog(null);
      activeLogRef.current = null;
      setCompletedLog(data.completed_log || null);
      setEarlyCheckinStatus(data.early_checkin_status || 'none');
      setEarlyCheckinRequest(data.early_checkin_request || null);
    }

    if (Array.isArray(data.monthly_logs)) {
      setMonthlyLogs(data.monthly_logs);
    }
    if (data.monthly_summary) {
      setMonthlySummary(data.monthly_summary);
    }
    const serverNote = String(
      data.today_employee_note ??
        data.active_checkin_log?.employee_notes ??
        data.completed_log?.employee_notes ??
        ''
    );
    setSavedShiftNote(serverNote);
    if (!noteDirtyRef.current) {
      setShiftNote(serverNote);
    }
  }, []);

  const fetchStatus = useCallback(
    async (monthOverride?: string, silent = false) => {
      const currentUser = userRef.current;
      if (!currentUser?.id) return;
      if (!silent) setStatusLoading(true);

      try {
        const month = monthOverride || selectedMonthRef.current;
        const headers: Record<string, string> = {};
        if (empTokenRef.current) {
          headers['Authorization'] = `Bearer ${empTokenRef.current}`;
          headers['X-Employee-Token'] = empTokenRef.current;
        }
        if (deviceIdRef.current) {
          headers['X-Employee-Device-Id'] = deviceIdRef.current;
        }
        const res = await fetch(
          `/api/attendance/status?employeeId=${currentUser.id}&month=${encodeURIComponent(month)}`,
          { headers, cache: 'no-store' }
        );
        const data = await res.json();
        if (data?.requires_pin) {
          clearPinSessionOnly(data?.error || 'يرجى إدخال رمز الدخول (PIN) الخاص بك');
          return null;
        }
        if (res.status === 401 || res.status === 403 || data?.device_revoked || data?.device_locked) {
          clearInvalidSession(data?.error || 'تم إلغاء اعتماد هذا الجهاز — يرجى التواصل مع الإدارة');
          return null;
        }
        if (res.ok && data?.success) {
          applyAttendancePayload(data, false);
          statusLoadedForUserIdRef.current = currentUser.id;
          return data;
        }
      } catch {
      } finally {
        if (!silent) setStatusLoading(false);
      }
      return null;
    },
    [applyAttendancePayload, clearInvalidSession, clearPinSessionOnly]
  );

  // Smart Polling: polls faster (4s) while waiting for early check-in approval,
  // and gently (15s) while active/on_break; never reactivates completed shifts!
  useEffect(() => {
    if (!user?.id) return;
    if (attendanceState === 'completed') {
      // Completed shift does NOT need aggressive polling and must never reactivate
      return;
    }
    const intervalMs = earlyCheckinStatus === 'pending' ? 4000 : 15000;
    const id = window.setInterval(() => {
      if (!isProcessingRef.current && document.visibilityState === 'visible') {
        fetchStatus(selectedMonthRef.current, true);
      }
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [user?.id, attendanceState, earlyCheckinStatus, fetchStatus]);

  // Stop and cleanly release camera scanner
  const stopScannerInstance = useCallback(async () => {
    const inst = html5QrRef.current;
    html5QrRef.current = null;
    if (inst) {
      try {
        const state = typeof inst.getState === 'function' ? inst.getState() : 2;
        if (state === 2 || state === 3) {
          await inst.stop();
        }
      } catch {}
      try {
        await inst.clear();
      } catch {}
    }
    setCameraReady(false);
  }, []);

  const closeScanner = useCallback(async () => {
    await stopScannerInstance();
    setScannerOpen(false);
    setScannerAction(null);
    scannerActionRef.current = null;
    setCameraError('');
    setManualMode(false);
    setManualQrInput('');
  }, [stopScannerInstance]);

  // Submit scanned (or manually entered) QR token using REFS (zero stale closures!)
  const processQrToken = useCallback(
    async (rawQrText: string, explicitAction?: 'check_in' | 'depart_lunch' | 'return' | 'check_out') => {
      const token = String(rawQrText || '').trim();
      if (!token) return;

      // Cooldown & in-flight duplicate request guard
      const now = Date.now();
      if (isProcessingRef.current) return;
      if (!explicitAction && now - lastScanAtRef.current < SCAN_COOLDOWN_MS) return;

      const requestedAction = explicitAction || scannerActionRef.current;
      const currentUser = userRef.current;
      if (!requestedAction || !currentUser?.id) return;

      // Resolve Smart Auto Action based on live activeLogRef!
      let resolvedAction: 'check_in' | 'depart_lunch' | 'return' | 'check_out' | null = null;
      if (requestedAction === 'auto') {
        const liveLog = activeLogRef.current;
        if (!liveLog) {
          resolvedAction = 'check_in';
        } else if (liveLog.status === 'on_break') {
          resolvedAction = 'return';
        } else if (liveLog.status === 'active') {
          // Employee is currently working: stop camera and let them tap Check-Out or Break using this fresh QR!
          lastScanAtRef.current = now;
          await stopScannerInstance();
          setScannerOpen(false);
          setScannerAction(null);
          scannerActionRef.current = null;
          setManualQrInput('');
          setManualMode(false);
          setPendingActiveQrToken(token);
          return;
        } else {
          return;
        }
      } else {
        resolvedAction = requestedAction;
      }

      if (resolvedAction === 'depart_lunch' && currentUser.lunch_break_allowed === false) {
        await stopScannerInstance();
        setScannerOpen(false);
        setScannerAction(null);
        scannerActionRef.current = null;
        setPendingActiveQrToken(null);
        setFeedback({
          type: 'error',
          text: 'غير مصرّح لك باستراحة غداء حسب إعدادات دوامك — يمكنك استخدام استراحة عادية فقط'
        });
        return;
      }

      isProcessingRef.current = true;
      lastScanAtRef.current = now;
      setActionBusy(true);

      try {
        await stopScannerInstance();

        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (empTokenRef.current) {
          headers['Authorization'] = `Bearer ${empTokenRef.current}`;
          headers['X-Employee-Token'] = empTokenRef.current;
        }
        if (deviceIdRef.current) {
          headers['X-Employee-Device-Id'] = deviceIdRef.current;
        }

        let endpoint = '/api/attendance/action';
        let bodyPayload: Record<string, any> = {
          employeeId: currentUser.id,
          deviceId: deviceIdRef.current,
          action: resolvedAction,
          qrToken: token
        };

        if (resolvedAction === 'check_in') {
          endpoint = '/api/attendance/check-in';
          bodyPayload = {
            employeeId: currentUser.id,
            deviceId: deviceIdRef.current,
            qrToken: token
          };
        } else if (resolvedAction === 'depart_lunch') {
          endpoint = '/api/attendance/action';
          bodyPayload = {
            employeeId: currentUser.id,
            deviceId: deviceIdRef.current,
            action: 'depart',
            breakType: 'lunch',
            qrToken: token
          };
        }

        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyPayload)
        });
        const data = await res.json().catch(() => ({}));

        // Close scanner modal cleanly
        setScannerOpen(false);
        setScannerAction(null);
        scannerActionRef.current = null;
        setPendingActiveQrToken(null);
        setManualQrInput('');
        setManualMode(false);

        if (data?.requires_pin) {
          clearPinSessionOnly(data?.error || 'يرجى إدخال رمز الدخول (PIN) الخاص بك');
          return;
        }
        if (data?.branch_not_activated) {
          // Keep current branch session intact; inform employee this QR belongs to another unactivated branch
          setFeedback({
            type: 'error',
            text:
              data?.error ||
              '⛔ رمز QR هذا خاص بفرع آخر غير مفعّل على هذا الهاتف — يرجى مسح رمز فرعك أو تفعيل رابط الفرع الآخر من الإدارة'
          });
          return;
        }
        if (res.status === 401 || res.status === 403 || data?.device_revoked || data?.device_locked) {
          clearInvalidSession(data?.error || '⛔ هذا الجهاز غير معتمد — يرجى مراجعة الإدارة');
          return;
        }

        if (data?.early_checkin_required) {
          if (data.attendance) applyAttendancePayload(data.attendance, false);
          else {
            setEarlyCheckinStatus('pending');
            setEarlyCheckinRequest(data.early_checkin_request || null);
          }
          setFeedback({
            type: 'warning',
            text: data.message || 'تم إرسال طلب دخول مبكر للمدير تلقائياً — بانتظار الموافقة'
          });
          return;
        }

        if (!res.ok || !data?.success) {
          setFeedback({
            type: 'error',
            text: data?.error || 'تعذر تنفيذ العملية — تأكد من مسح الرمز المتجدد من شاشة المحل'
          });
          return;
        }

        if (resolvedAction === 'check_out') {
          // Strictly reset early check-in and active log on check_out
          setEarlyCheckinStatus('none');
          setEarlyCheckinRequest(null);
          setActiveCheckinLog(null);
          activeLogRef.current = null;
          if (data.attendance) {
            applyAttendancePayload(data.attendance, true);
          }
        } else if (data.attendance) {
          applyAttendancePayload(data.attendance, false);
        } else {
          await fetchStatus(selectedMonthRef.current, true);
        }

        broadcastAttendanceUpdated(currentUser.id, resolvedAction);
        setFeedback({
          type: 'success',
          text: `${data.message || 'تم تسجيل الحركة بنجاح'} — ✅ تم التثبيت تلقائياً في صفحة جدول دوامك`
        });
      } catch {
        setFeedback({ type: 'error', text: 'حدث خطأ في الاتصال بالخادم — حاول مرة أخرى' });
      } finally {
        isProcessingRef.current = false;
        setActionBusy(false);
      }
    },
    [applyAttendancePayload, clearInvalidSession, clearPinSessionOnly, fetchStatus, stopScannerInstance]
  );

  // Initial status fetch when user or month changes + auto-process direct native phone camera QR scan!
  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    (async () => {
      const statusData = await fetchStatus(selectedMonth, false);
      if (!active || !statusData) return;

      const cameraQr = pendingCameraQrRef.current;
      if (!cameraQr) return;

      // Consume immediately so it can NEVER execute twice
      pendingCameraQrRef.current = null;
      setHasPendingCameraQr(false);

      if (statusData.state === 'completed') {
        setFeedback({
          type: 'success',
          text: '✅ دوامك لهذا اليوم مكتمل بالفعل وتم تثبيته في صفحة جدول دوامك.'
        });
        return;
      }

      setCameraAutoProcessing(true);
      try {
        if (statusData.state === 'not_checked_in') {
          await processQrToken(cameraQr, 'check_in');
        } else if (statusData.state === 'on_break') {
          await processQrToken(cameraQr, 'return');
        } else if (statusData.state === 'active') {
          setPendingActiveQrToken(cameraQr);
        }
      } finally {
        if (active) setCameraAutoProcessing(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [user?.id, selectedMonth, fetchStatus, processQrToken]);

  // Start html5-qrcode rear camera when modal opens in camera mode
  useEffect(() => {
    if (!scannerOpen || manualMode) {
      stopScannerInstance();
      return;
    }

    let cancelled = false;
    setCameraError('');
    setCameraReady(false);

    const startCamera = async () => {
      try {
        const mod = await import('html5-qrcode');
        const Html5Qrcode = mod.Html5Qrcode;
        if (cancelled) return;

        const containerId = 'nadeem-qr-reader-region';
        const el = document.getElementById(containerId);
        if (!el) return;

        const scanner = new Html5Qrcode(containerId, {
          verbose: false,
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true
          }
        });
        html5QrRef.current = scanner;

        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 15,
            qrbox: (viewfinderWidth: number, viewfinderHeight: number) => {
              const size = Math.max(190, Math.min(280, Math.floor(Math.min(viewfinderWidth, viewfinderHeight) * 0.72)));
              return { width: size, height: size };
            },
            aspectRatio: 1
          },
          (decodedText: string) => {
            if (!cancelled && decodedText) {
              processQrToken(decodedText);
            }
          },
          () => {
            // Frame scan miss — expected and ignored
          }
        );

        if (!cancelled) {
          setCameraReady(true);
        }
      } catch (err: any) {
        if (!cancelled) {
          const msg = String(err?.message || err || '');
          setCameraError(
            msg.includes('NotAllowed') || msg.includes('Permission')
              ? 'تم رفض إذن الكاميرا — يرجى السماح بالوصول للكاميرا أو استخدام الإدخال اليدوي بالأسفل.'
              : 'تعذر تشغيل الكاميرا الخلفية على هذا الجهاز — يمكنك استخدام خيار إدخال الرمز يدوياً.'
          );
        }
      }
    };

    const timer = window.setTimeout(startCamera, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stopScannerInstance();
    };
  }, [scannerOpen, manualMode, processQrToken, stopScannerInstance]);

  // Open QR scanner for a specific action
  const openScannerFor = (action: ScannerAction) => {
    setFeedback(null);
    setManualMode(false);
    setManualQrInput('');
    setCameraError('');
    scannerActionRef.current = action;
    setScannerAction(action);
    setScannerOpen(true);
  };

  // Direct break depart (no QR required)
  const handleDepart = async (breakType: 'regular' | 'lunch', skipConfirm = false) => {
    const currentUser = userRef.current;
    if (!currentUser?.id || isProcessingRef.current) return;

    if (breakType === 'lunch' && currentUser.lunch_break_allowed === false) {
      setFeedback({
        type: 'error',
        text: 'غير مصرّح لك باستراحة غداء حسب إعدادات دوامك — يمكنك استخدام استراحة عادية فقط'
      });
      return;
    }

    if (!skipConfirm) {
      const confirmText =
        breakType === 'lunch'
          ? `هل تريد بدء مغادرة غداء؟ (مدة مجانية حتى ${currentUser.lunch_free_minutes} دقيقة بدون خصم، وما يتجاوزها يُخصم من الدوام)`
          : 'هل تريد تسجيل مغادرة استراحة عادية؟ سيتم إيقاف عداد الدوام فوراً واحتساب الوقت كمغادرة مخصومة.';
      if (!window.confirm(confirmText)) return;
    }

    setPendingActiveQrToken(null);
    isProcessingRef.current = true;
    setActionBusy(true);
    setFeedback(null);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (empTokenRef.current) {
        headers['Authorization'] = `Bearer ${empTokenRef.current}`;
        headers['X-Employee-Token'] = empTokenRef.current;
      }
      if (deviceIdRef.current) {
        headers['X-Employee-Device-Id'] = deviceIdRef.current;
      }

      const res = await fetch('/api/attendance/action', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeId: currentUser.id,
          deviceId: deviceIdRef.current,
          action: 'depart',
          breakType
        })
      });
      const data = await res.json().catch(() => ({}));
      if (data?.requires_pin) {
        clearPinSessionOnly(data?.error || 'يرجى إدخال رمز الدخول (PIN) الخاص بك');
        return;
      }
      if (res.status === 401 || res.status === 403 || data?.device_revoked || data?.device_locked) {
        clearInvalidSession(data?.error || '⛔ هذا الجهاز غير معتمد — يرجى مراجعة الإدارة');
        return;
      }
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'error', text: data?.error || 'تعذر تسجيل المغادرة' });
        return;
      }
      if (data.attendance) applyAttendancePayload(data.attendance, false);
      broadcastAttendanceUpdated(currentUser.id, `depart_${breakType}`);
      setFeedback({
        type: 'success',
        text: `${data.message || 'تم تسجيل المغادرة بنجاح'} — ✅ تم التثبيت تلقائياً في صفحة جدول دوامك`
      });
    } catch {
      setFeedback({ type: 'error', text: 'تعذر الاتصال بالخادم' });
    } finally {
      isProcessingRef.current = false;
      setActionBusy(false);
    }
  };

  // Save employee shift note (synced immediately to ERP attendance ledger & live admin monitor)
  const handleSaveShiftNote = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const currentUser = userRef.current;
    if (!currentUser?.id || noteSaving) return;

    setNoteSaving(true);
    setNoteSavedToast(false);
    setFeedback(null);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (empTokenRef.current) {
        headers['Authorization'] = `Bearer ${empTokenRef.current}`;
        headers['X-Employee-Token'] = empTokenRef.current;
      }
      if (deviceIdRef.current) {
        headers['X-Employee-Device-Id'] = deviceIdRef.current;
      }

      const cleanedNote = shiftNote.trim();
      const targetLog = activeCheckinLog || completedLog;

      const res = await fetch('/api/attendance/note', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          employeeId: currentUser.id,
          deviceId: deviceIdRef.current,
          note: cleanedNote,
          logId: targetLog?.id,
          workDate: targetLog?.work_date || ammanDate || undefined
        })
      });
      const data = await res.json().catch(() => ({}));
      if (data?.requires_pin) {
        clearPinSessionOnly(data?.error || 'يرجى إدخال رمز الدخول (PIN) الخاص بك');
        return;
      }
      if (res.status === 401 || res.status === 403 || data?.device_revoked || data?.device_locked) {
        clearInvalidSession(data?.error || '⛔ هذا الجهاز غير معتمد — يرجى مراجعة الإدارة');
        return;
      }
      if (!res.ok || !data?.success) {
        setFeedback({ type: 'error', text: data?.error || 'تعذر حفظ الملاحظة — حاول مرة أخرى' });
        return;
      }

      noteDirtyRef.current = false;
      const persistedNote = String(data.note ?? cleanedNote);
      setShiftNote(persistedNote);
      setSavedShiftNote(persistedNote);
      if (data.attendance) {
        applyAttendancePayload(data.attendance, data.attendance.state === 'completed');
      }
      broadcastAttendanceUpdated(currentUser.id, 'note_updated');
      setNoteSavedToast(true);
      window.setTimeout(() => setNoteSavedToast(false), 3000);
      setFeedback({
        type: 'success',
        text: data.message || 'تم حفظ ملاحظتك حول الدوام بنجاح'
      });
    } catch {
      setFeedback({ type: 'error', text: 'حدث خطأ في الاتصال بالخادم أثناء حفظ الملاحظة' });
    } finally {
      setNoteSaving(false);
    }
  };

  // Employee PIN login handler (strictly locked to the SINGLE employee bound to this device!)
  const handleEmployeeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!boundEmployee?.id) {
      setLoginError('هذا الجهاز غير مرتبط بموظف بعد — يرجى فتح رابط التفعيل الخاص بك من الإدارة');
      return;
    }
    setLoginLoading(true);
    setLoginError('');

    try {
      const devId = deviceIdRef.current || getOrCreateEmployeeDeviceId();
      const res = await fetch('/api/attendance/employee-login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Employee-Device-Id': devId
        },
        body: JSON.stringify({ employeeId: boundEmployee.id, pin: empPin.trim(), deviceId: devId })
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403 || data?.device_locked) {
        clearInvalidSession(data?.error || '⛔ هذا الجهاز غير معتمد لهذا الموظف');
        return;
      }
      if (!res.ok || !data?.success) {
        setLoginError(data?.error || 'فشل الدخول — تأكد من رمز PIN الخاص بك');
        return;
      }
      if (data.device_id) {
        deviceIdRef.current = String(data.device_id);
        persistEmployeeDeviceId(String(data.device_id));
      }
      if (Array.isArray(data.bound_profiles)) {
        setBoundProfiles(data.bound_profiles);
      }
      if (data.employee?.branch_name) {
        setCompanyName(String(data.employee.branch_name));
      }
      empTokenRef.current = data.token;
      userRef.current = data.employee;
      setEmpToken(data.token);
      setUser(data.employee);
      setBoundEmployee(data.employee);
      setEmpPin('');
      setPersonalLinkBound(true);
      justCompletedWorkDateRef.current = null;
      saveEmployeeCookie(data.token);
      try {
        localStorage.setItem(EMP_TOKEN_KEY, data.token);
        localStorage.setItem(EMP_USER_KEY, JSON.stringify(data.employee));
        localStorage.setItem('nadeem_emp_personal_link_bound', '1');
      } catch {}
    } catch {
      setLoginError('تعذر الاتصال بالخادم');
    } finally {
      setLoginLoading(false);
    }
  };

  // ------------------------------------------------------------------
  // Live Work & Break Timer Calculations
  // ------------------------------------------------------------------
  let liveWorkSeconds = 0;
  let liveBreakSeconds = 0;
  let liveLunchRemainingSec = 0;
  let liveLunchOvertimeSec = 0;
  let isOvernightShift = false;
  const isLunchBreakAllowed = user?.lunch_break_allowed !== false;

  if (attendanceState === 'completed' && completedLog) {
    liveWorkSeconds = Number(completedLog.net_work_seconds || 0);
    liveBreakSeconds = Number(completedLog.deductible_break_seconds || 0);
  } else if (activeCheckinLog && (attendanceState === 'active' || attendanceState === 'on_break')) {
    const checkInMs = new Date(activeCheckinLog.check_in_at).getTime();
    const totalElapsedSec = Math.max(0, Math.floor((nowMs - checkInMs) / 1000));
    const closedDeductible = Number(activeCheckinLog.closed_deductible_seconds ?? activeCheckinLog.deductible_break_seconds ?? 0);

    if (ammanDate && activeCheckinLog.work_date && activeCheckinLog.work_date !== ammanDate) {
      isOvernightShift = true;
    }

    if (attendanceState === 'active' || !activeCheckinLog.open_break) {
      liveWorkSeconds = Math.max(0, totalElapsedSec - closedDeductible);
      liveBreakSeconds = closedDeductible;
    } else {
      const openBreak = activeCheckinLog.open_break;
      const breakStartMs = new Date(openBreak.departed_at).getTime();
      const openBreakElapsedSec = Math.max(0, Math.floor((nowMs - breakStartMs) / 1000));
      liveBreakSeconds = openBreakElapsedSec;

      if (openBreak.break_type === 'regular') {
        // Regular break: work timer stops immediately at departure time!
        const elapsedUntilDepart = Math.max(0, Math.floor((breakStartMs - checkInMs) / 1000));
        liveWorkSeconds = Math.max(0, elapsedUntilDepart - closedDeductible);
      } else {
        // Lunch break: work timer keeps running during free allowance; only excess is deducted!
        const remainingFree = Number(
          activeCheckinLog.remaining_free_lunch_seconds ?? (user?.lunch_free_minutes ?? 30) * 60
        );
        liveLunchRemainingSec = Math.max(0, remainingFree - openBreakElapsedSec);
        liveLunchOvertimeSec = Math.max(0, openBreakElapsedSec - remainingFree);
        liveWorkSeconds = Math.max(0, totalElapsedSec - closedDeductible - liveLunchOvertimeSec);
      }
    }
  }

  const scannerActionMeta: Record<ScannerAction, { title: string; subtitle: string; accent: string }> = {
    auto: {
      title: 'المسح الذكي التلقائي لرمز QR',
      subtitle: 'وجّه الكاميرا نحو شاشة المحل ليتم تسجيل حركتك وتثبيتها في جدول دوامك تلقائياً',
      accent: '#1e3a5f'
    },
    check_in: {
      title: 'مسح QR لتسجيل الدخول',
      subtitle: 'وجّه الكاميرا نحو رمز QR المتجدد على شاشة المحل لبدء دوامك',
      accent: '#059669'
    },
    depart_lunch: {
      title: 'مسح QR لمغادرة استراحة الغداء',
      subtitle: 'وجّه الكاميرا نحو رمز QR المتجدد على شاشة المحل لتسجيل خروجك لاستراحة الغداء',
      accent: '#0284c7'
    },
    return: {
      title: 'مسح QR للعودة من المغادرة',
      subtitle: 'امسح الرمز من شاشة المحل لإثبات التواجد وإغلاق فترة المغادرة',
      accent: '#2563eb'
    },
    check_out: {
      title: 'مسح QR لإنهاء الدوام (خروج)',
      subtitle: 'امسح الرمز من شاشة المحل لإغلاق الشفت واحتساب صافي ساعات العمل',
      accent: '#dc2626'
    }
  };

  return (
    <div
      dir="rtl"
      style={{
        minHeight: '100vh',
        background: 'linear-gradient(180deg, #eef3f9 0%, #f8fafc 45%, #f1f5f9 100%)',
        color: '#0f172a',
        paddingBottom: '2.5rem'
      }}
    >
      {/* Top Bar */}
      <header
        style={{
          background: 'linear-gradient(135deg, #152b47 0%, #1e3a5f 100%)',
          color: '#ffffff',
          padding: '0.9rem 1.25rem',
          boxShadow: '0 4px 16px rgba(15, 23, 42, 0.16)',
          position: 'sticky',
          top: 0,
          zIndex: 40
        }}
      >
        <div
          style={{
            maxWidth: 1080,
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.75rem'
          }}
        >
          <div>
            <div style={{ fontSize: '1.1rem', fontWeight: 800 }}>⏱️ {companyName} — بوابة دوام الموظفين (QR)</div>
            <div style={{ fontSize: '0.78rem', color: '#cbd5e1' }}>
              توقيت الأردن (عمّان): <b style={{ color: '#38bdf8' }}>{formatAmmanTime12Ar(new Date(nowMs))}</b> —{' '}
              {formatAmmanFullDateAr(new Date(nowMs))}
            </div>
          </div>

          {user && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <div
                style={{
                  background: 'rgba(255,255,255,0.14)',
                  border: '1px solid rgba(255,255,255,0.25)',
                  padding: '0.35rem 0.85rem',
                  borderRadius: 999,
                  fontSize: '0.84rem',
                  fontWeight: 800
                }}
              >
                👤 {user.name} ({user.employee_id})
                {user.branch_name ? ` • 🏢 ${user.branch_name}` : ''}
              </div>
              {boundProfiles.length > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', flexWrap: 'wrap' }}>
                  {boundProfiles.map((prof) => {
                    const isCurrent = Number(prof.id) === Number(user.id);
                    return (
                      <button
                        key={prof.id}
                        type="button"
                        disabled={isCurrent || switchingProfileId === prof.id}
                        onClick={() => handleSwitchBoundProfile(prof.id)}
                        style={{
                          padding: '0.26rem 0.65rem',
                          borderRadius: 999,
                          fontSize: '0.74rem',
                          fontWeight: 800,
                          cursor: isCurrent ? 'default' : 'pointer',
                          border: isCurrent
                            ? '1.5px solid #38bdf8'
                            : '1px solid rgba(255,255,255,0.35)',
                          background: isCurrent
                            ? 'rgba(56, 189, 248, 0.25)'
                            : 'rgba(255,255,255,0.1)',
                          color: '#ffffff'
                        }}
                      >
                        {switchingProfileId === prof.id
                          ? '...'
                          : `🏢 ${prof.branch_name || `فرع ${prof.branch_id}`}`}
                      </button>
                    );
                  })}
                </div>
              )}
              <div
                style={{
                  background: 'rgba(16, 185, 129, 0.2)',
                  border: '1px solid rgba(110, 231, 183, 0.45)',
                  color: '#a7f3d0',
                  padding: '0.28rem 0.65rem',
                  borderRadius: 999,
                  fontSize: '0.74rem',
                  fontWeight: 800
                }}
              >
                🔒 جهاز معتمد
              </div>
            </div>
          )}
        </div>
      </header>

      <main style={{ maxWidth: 1080, margin: '1.25rem auto 0', padding: '0 1rem' }}>
        {!user ? (
          /* Locked Single-Device Identity / Activation Card (NO Employee Dropdown!) */
          <div
            style={{
              maxWidth: 480,
              margin: '2rem auto',
              background: '#ffffff',
              borderRadius: 18,
              padding: '1.75rem',
              border: '1px solid #d5dde7',
              boxShadow: '0 12px 30px rgba(15, 23, 42, 0.08)'
            }}
          >
            {checkingIdentity ? (
              <div style={{ textAlign: 'center', padding: '2rem 1rem', color: '#475569' }}>
                <div style={{ fontSize: '2rem', marginBottom: 8 }}>🔐</div>
                <div style={{ fontWeight: 800, fontSize: '1rem', color: '#152b47', marginBottom: 4 }}>
                  جاري التحقق من الجهاز المعتمد...
                </div>
                <div style={{ fontSize: '0.82rem', color: '#64748b' }}>
                  يتم مطابقة جهازك مع رابط التفعيل الشخصي الخاص بك
                </div>
              </div>
            ) : pendingInAppLinkToken ? (
              <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div
                  style={{
                    width: 60,
                    height: 60,
                    borderRadius: 16,
                    background: '#fffbeb',
                    border: '1.5px solid #f59e0b',
                    color: '#b45309',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '1.8rem',
                    margin: '0 auto'
                  }}
                >
                  📱
                </div>
                <h1 style={{ fontSize: '1.18rem', fontWeight: 800, color: '#92400e', margin: 0 }}>
                  افتح الرابط في المتصفح الأساسي قبل التفعيل
                </h1>
                <p style={{ fontSize: '0.86rem', color: '#475569', lineHeight: 1.65, margin: 0 }}>
                  يبدو أنك فتحت رابط التفعيل داخل متصفح التطبيق الداخلي (مثل واتساب). لأن الرابط يُفعّل على{' '}
                  <b>جهاز ومتصفح واحد فقط معتمد</b>، يُنصح بالضغط على <b>&quot;فتح في المتصفح&quot; (Safari أو Chrome)</b>{' '}
                  أولاً حتى يتعرف عليك هاتفك تلقائياً عند مسح QR بالكاميرا.
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    const fullLink = `${window.location.origin}/employee/attendance?link=${encodeURIComponent(pendingInAppLinkToken)}`;
                    const ok = await copyTextWithFallback(fullLink);
                    if (ok) {
                      setCopiedInAppLink(true);
                      window.setTimeout(() => setCopiedInAppLink(false), 3000);
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '0.78rem',
                    borderRadius: 12,
                    border: '1.5px solid #2563eb',
                    background: copiedInAppLink ? '#ecfdf5' : '#eff6ff',
                    color: copiedInAppLink ? '#047857' : '#1d4ed8',
                    fontSize: '0.92rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {copiedInAppLink
                    ? '✅ تم نسخ الرابط — الصقه الآن في Safari أو Chrome'
                    : '📋 نسخ رابط التفعيل لفتحه في Safari / Chrome'}
                </button>
                <button
                  type="button"
                  disabled={activatingLink}
                  onClick={() => activateLinkOnThisDevice(pendingInAppLinkToken)}
                  style={{
                    width: '100%',
                    padding: '0.85rem',
                    borderRadius: 12,
                    border: 'none',
                    background: 'linear-gradient(135deg, #059669, #047857)',
                    color: '#ffffff',
                    fontSize: '0.96rem',
                    fontWeight: 800,
                    cursor: activatingLink ? 'wait' : 'pointer'
                  }}
                >
                  {activatingLink ? 'جاري التفعيل...' : '✅ تفعيل واعتماد هذا المتصفح الآن'}
                </button>
              </div>
            ) : boundEmployee ? (
              /* Bound Device Recognized: Show ONLY THIS EMPLOYEE'S NAME (NO DROPDOWN!) */
              <div>
                <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
                  <div
                    style={{
                      width: 60,
                      height: 60,
                      borderRadius: 16,
                      background: '#ecfdf5',
                      border: '1.5px solid #6ee7b7',
                      color: '#047857',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '1.8rem',
                      margin: '0 auto 0.75rem'
                    }}
                  >
                    🪪
                  </div>
                  <h1 style={{ fontSize: '1.22rem', fontWeight: 800, color: '#152b47', marginBottom: 4 }}>
                    تسجيل دخول الموظف المعتمد
                  </h1>
                  <p style={{ fontSize: '0.83rem', color: '#64748b', margin: 0 }}>
                    هذا الجهاز معتمد ومرتبط حصرياً بملفك ورابط التفعيل الخاص بك
                  </p>
                </div>

                {hasPendingCameraQr && (
                  <div
                    style={{
                      background: '#ecfdf5',
                      border: '1.5px solid #10b981',
                      color: '#065f46',
                      padding: '0.75rem 0.9rem',
                      borderRadius: 12,
                      fontSize: '0.84rem',
                      fontWeight: 700,
                      marginBottom: '1rem',
                      textAlign: 'center'
                    }}
                  >
                    📷 تم التقاط رمز QR من كاميرا هاتفك — أدخل رمزك لتأكيد الدخول وتسجيل حركتك تلقائياً!
                  </div>
                )}

                {/* Single Locked Employee Identity Card — NO Dropdown! */}
                <div
                  style={{
                    background: 'linear-gradient(135deg, #f0f9ff 0%, #ecfdf5 100%)',
                    border: '1.5px solid #93c5fd',
                    borderRadius: 14,
                    padding: '1rem 1.1rem',
                    marginBottom: '1rem',
                    textAlign: 'center'
                  }}
                >
                  <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#1e40af', marginBottom: 4 }}>
                    🔒 الموظف المرتبط بهذا الجهاز
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 900, color: '#0f172a' }}>
                    {boundEmployee.name}
                  </div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#475569', marginTop: 2 }}>
                    {boundEmployee.employee_id} • {boundEmployee.job_title}
                  </div>
                </div>

                <form onSubmit={handleEmployeeLogin} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                  {boundEmployee.has_pin && (
                    <div>
                      <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, color: '#334155', marginBottom: 6 }}>
                        رمز الدخول الخاص بك (PIN):
                      </label>
                      <div style={{ position: 'relative' }}>
                        <input
                          type={showEmpPin ? 'text' : 'password'}
                          inputMode="numeric"
                          value={empPin}
                          onChange={(e) => setEmpPin(e.target.value)}
                          placeholder="أدخل رمز PIN الخاص بك"
                          required
                          autoFocus
                          style={{
                            width: '100%',
                            padding: '0.75rem 0.75rem 0.75rem 3.5rem',
                            borderRadius: 10,
                            border: '1.5px solid #cbd5e1',
                            fontSize: '1.1rem',
                            textAlign: 'center',
                            letterSpacing: showEmpPin ? '0.12rem' : '0.25rem',
                            fontWeight: 700
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setShowEmpPin((v) => !v)}
                          style={{
                            position: 'absolute',
                            left: 8,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            border: 'none',
                            background: '#e2e8f0',
                            color: '#334155',
                            borderRadius: 7,
                            padding: '4px 8px',
                            fontSize: '0.74rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          {showEmpPin ? 'إخفاء' : 'إظهار'}
                        </button>
                      </div>
                    </div>
                  )}

                  {loginError && (
                    <div
                      style={{
                        background: '#fef2f2',
                        border: '1px solid #fecaca',
                        color: '#b91c1c',
                        padding: '0.7rem',
                        borderRadius: 10,
                        fontSize: '0.84rem',
                        fontWeight: 700,
                        textAlign: 'center'
                      }}
                    >
                      ⚠️ {loginError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loginLoading}
                    style={{
                      width: '100%',
                      padding: '0.85rem',
                      borderRadius: 12,
                      border: 'none',
                      background: 'linear-gradient(135deg, #1e3a5f, #2563eb)',
                      color: '#ffffff',
                      fontSize: '1rem',
                      fontWeight: 800,
                      cursor: loginLoading ? 'wait' : 'pointer'
                    }}
                  >
                    {loginLoading ? 'جاري الدخول...' : `متابعة باسم ${boundEmployee.name} ⬅️`}
                  </button>
                </form>
              </div>
            ) : (
              /* Unbound Device or Rejected Duplicate-Device Activation — NO Dropdown! */
              <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div
                  style={{
                    width: 64,
                    height: 64,
                    borderRadius: 18,
                    background: deviceLockError ? '#fef2f2' : '#eef3f9',
                    border: `1.5px solid ${deviceLockError ? '#fca5a5' : '#cbd5e1'}`,
                    color: deviceLockError ? '#dc2626' : '#1e3a5f',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '1.9rem',
                    margin: '0 auto'
                  }}
                >
                  {deviceLockError ? '⛔' : '🔒'}
                </div>

                <h1 style={{ fontSize: '1.2rem', fontWeight: 900, color: deviceLockError ? '#991b1b' : '#152b47', margin: 0 }}>
                  {deviceLockError ? 'لا يمكن تفعيل الرابط على هذا الجهاز' : 'هذا الجهاز غير مفعّل بعد'}
                </h1>

                {deviceLockError ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    <div
                      style={{
                        background: '#fef2f2',
                        border: '1.5px solid #fca5a5',
                        color: '#991b1b',
                        padding: '0.9rem 1rem',
                        borderRadius: 12,
                        fontSize: '0.86rem',
                        fontWeight: 700,
                        lineHeight: 1.65
                      }}
                    >
                      {deviceLockError}
                    </div>
                    {retryableLinkToken && (
                      <button
                        type="button"
                        disabled={activatingLink}
                        onClick={() => activateLinkOnThisDevice(retryableLinkToken)}
                        style={{
                          width: '100%',
                          padding: '0.85rem',
                          borderRadius: 12,
                          border: 'none',
                          background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                          color: '#ffffff',
                          fontSize: '0.95rem',
                          fontWeight: 800,
                          cursor: activatingLink ? 'wait' : 'pointer'
                        }}
                      >
                        {activatingLink ? 'جاري إعادة المحاولة...' : '🔄 إعادة محاولة تفعيل الرابط'}
                      </button>
                    )}
                    {boundProfiles.length > 0 && !retryableLinkToken && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                        <div style={{ fontSize: '0.78rem', color: '#475569', fontWeight: 700 }}>
                          أو افتح صفحة دوامك في الفرع المفعّل على هاتفك حالياً:
                        </div>
                        {boundProfiles.map((prof) => (
                          <button
                            key={prof.id}
                            type="button"
                            disabled={switchingProfileId === prof.id}
                            onClick={() => {
                              setDeviceLockError('');
                              handleSwitchBoundProfile(prof.id);
                            }}
                            style={{
                              width: '100%',
                              padding: '0.75rem',
                              borderRadius: 12,
                              border: '1.5px solid #0284c7',
                              background: '#f0f9ff',
                              color: '#0369a1',
                              fontSize: '0.9rem',
                              fontWeight: 800,
                              cursor: 'pointer'
                            }}
                          >
                            🏢 متابعة إلى فرع {prof.branch_name || `#${prof.branch_id}`} ({prof.name})
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      color: '#334155',
                      padding: '1rem',
                      borderRadius: 12,
                      fontSize: '0.86rem',
                      lineHeight: 1.7
                    }}
                  >
                    {hasPendingCameraQr && (
                      <div style={{ color: '#047857', fontWeight: 800, marginBottom: 8 }}>
                        📷 تم قراءة رمز QR من كاميرا هاتفك، لكن جهازك غير مربوط بحسابك بعد.
                      </div>
                    )}
                    لتسجيل الدخول عبر QR، يجب أولاً فتح <b>&quot;رابط هاتف الموظف (QR)&quot;</b> المرسل لك من الإدارة
                    على هذا الهاتف لمرة واحدة فقط، ليتم ربط جهازك باسمك حصرياً كجهازك الوحيد المعتمد.
                  </div>
                )}

                <div style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 600 }}>
                  🛡️ لأغراض الأمان: لا يُسمح باختيار الأسماء يدوياً أو تفعيل رابط الموظف على أكثر من جهاز واحد.
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Authenticated Employee Attendance Dashboard */
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
            {/* Personal Phone Binding Tip & Smart Auto Scan Hero */}
            {personalLinkBound && (
              <div
                style={{
                  background: '#eef6ff',
                  border: '1px solid #bfdbfe',
                  color: '#1e40af',
                  padding: '0.65rem 1rem',
                  borderRadius: 12,
                  fontSize: '0.82rem',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.5rem'
                }}
              >
                <span>📲 تم التعرف على هاتفك تلقائياً ({user.name}) — يمكنك المسح مباشرة من كاميرا الهاتف العادية كل يوم بدون الرجوع لأي رابط!</span>
              </div>
            )}

            {cameraAutoProcessing && (
              <div
                style={{
                  background: '#eff6ff',
                  border: '1.5px solid #3b82f6',
                  color: '#1d4ed8',
                  padding: '0.9rem 1rem',
                  borderRadius: 12,
                  fontSize: '0.92rem',
                  fontWeight: 800,
                  textAlign: 'center'
                }}
              >
                📷 جاري التحقق من مسح كاميرا الهاتف وتسجيل حركتك وتثبيتها في جدول دوامك تلقائياً...
              </div>
            )}

            {attendanceState !== 'completed' && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => openScannerFor('auto')}
                style={{
                  width: '100%',
                  padding: '1.1rem 1.25rem',
                  borderRadius: 16,
                  border: 'none',
                  background: 'linear-gradient(135deg, #0f172a 0%, #1e3a5f 55%, #0284c7 100%)',
                  color: '#ffffff',
                  fontSize: '1.08rem',
                  fontWeight: 900,
                  cursor: actionBusy ? 'wait' : 'pointer',
                  boxShadow: '0 10px 26px rgba(15, 23, 42, 0.22)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.65rem',
                  flexWrap: 'wrap'
                }}
              >
                <span style={{ fontSize: '1.35rem' }}>📷</span>
                <span>
                  {attendanceState === 'not_checked_in'
                    ? 'امسح QR المحل الآن لتسجيل دخولك تلقائياً'
                    : attendanceState === 'on_break'
                      ? 'امسح QR المحل الآن للعودة من المغادرة تلقائياً'
                      : 'امسح QR المحل الآن (تسجيل خروج / مغادرة تلقائي)'}
                </span>
              </button>
            )}

            {/* Feedback Alert */}
            {feedback && (
              <div
                style={{
                  padding: '0.85rem 1.1rem',
                  borderRadius: 12,
                  fontWeight: 700,
                  fontSize: '0.9rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  background:
                    feedback.type === 'success'
                      ? '#ecfdf5'
                      : feedback.type === 'warning'
                        ? '#fffbeb'
                        : '#fef2f2',
                  border:
                    feedback.type === 'success'
                      ? '1px solid #6ee7b7'
                      : feedback.type === 'warning'
                        ? '1px solid #fcd34d'
                        : '1px solid #fca5a5',
                  color:
                    feedback.type === 'success'
                      ? '#065f46'
                      : feedback.type === 'warning'
                        ? '#92400e'
                        : '#991b1b'
                }}
              >
                <span>
                  {feedback.type === 'success' ? '✅ ' : feedback.type === 'warning' ? '⏳ ' : '❌ '}
                  {feedback.text}
                </span>
                <button
                  type="button"
                  onClick={() => setFeedback(null)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: '1rem',
                    color: 'inherit',
                    fontWeight: 900
                  }}
                >
                  ✕
                </button>
              </div>
            )}

            {/* Main Status & Live Timers Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                gap: '1.1rem'
              }}
            >
              {/* Primary Status + Live Counter Card */}
              <div
                style={{
                  background: '#ffffff',
                  borderRadius: 18,
                  padding: '1.4rem',
                  border: '1px solid #d5dde7',
                  boxShadow: '0 6px 20px rgba(15, 23, 42, 0.05)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <span style={{ fontSize: '0.88rem', fontWeight: 700, color: '#64748b' }}>حالة الدوام الحالية</span>
                  <span
                    style={{
                      padding: '0.35rem 0.9rem',
                      borderRadius: 999,
                      fontSize: '0.84rem',
                      fontWeight: 800,
                      background:
                        attendanceState === 'active'
                          ? '#dcfce7'
                          : attendanceState === 'on_break'
                            ? '#fef3c7'
                            : attendanceState === 'completed'
                              ? '#dbeafe'
                              : earlyCheckinStatus === 'pending'
                                ? '#fef9c3'
                                : '#f1f5f9',
                      color:
                        attendanceState === 'active'
                          ? '#166534'
                          : attendanceState === 'on_break'
                            ? '#92400e'
                            : attendanceState === 'completed'
                              ? '#1e40af'
                              : earlyCheckinStatus === 'pending'
                                ? '#854d0e'
                                : '#475569'
                    }}
                  >
                    {attendanceState === 'active'
                      ? '🟢 على رأس عمله'
                      : attendanceState === 'on_break'
                        ? activeCheckinLog?.open_break?.break_type === 'lunch'
                          ? '🍽️ في مغادرة غداء'
                          : '☕ في مغادرة مؤقتة (استراحة)'
                        : attendanceState === 'completed'
                          ? '✅ تم إنهاء الدوام'
                          : earlyCheckinStatus === 'pending'
                            ? '⏳ بانتظار موافقة الدخول المبكر'
                            : '⚪ لم يسجل دخول بعد'}
                  </span>
                </div>

                {isOvernightShift && (
                  <div
                    style={{
                      background: '#eff6ff',
                      border: '1px solid #bfdbfe',
                      color: '#1d4ed8',
                      padding: '0.5rem 0.75rem',
                      borderRadius: 10,
                      fontSize: '0.8rem',
                      fontWeight: 700
                    }}
                  >
                    🌙 شفت ليلي ممتد بدأ بتاريخ {activeCheckinLog?.work_date} — يمكنك إنهاؤه بشكل طبيعي عبر QR
                  </div>
                )}

                {/* Early Check-in Pending Banner */}
                {attendanceState === 'not_checked_in' && earlyCheckinStatus === 'pending' && (
                  <div
                    style={{
                      background: '#fffbeb',
                      border: '1.5px solid #f59e0b',
                      borderRadius: 14,
                      padding: '1rem',
                      color: '#92400e'
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: '0.95rem', marginBottom: 4 }}>
                      ⏳ تم إرسال طلب دخول مبكر للمدير
                    </div>
                    <div style={{ fontSize: '0.84rem', lineHeight: 1.55 }}>
                      موعد وصولك المعتمد هو <b>{earlyCheckinRequest?.scheduled_arrival_time || user.scheduled_arrival_time}</b>.
                      بمجرد موافقة المدير من صفحة الإعدادات، سيبدأ دوامك تلقائياً على هذه الشاشة خلال ثوانٍ!
                    </div>
                  </div>
                )}

                {attendanceState === 'not_checked_in' && earlyCheckinStatus === 'rejected' && (
                  <div
                    style={{
                      background: '#fef2f2',
                      border: '1px solid #fca5a5',
                      borderRadius: 12,
                      padding: '0.85rem',
                      color: '#991b1b',
                      fontSize: '0.84rem',
                      fontWeight: 700
                    }}
                  >
                    ❌ تم رفض طلب الدخول المبكر من قبل الإدارة — يرجى تسجيل الدخول عند حلول موعدك ({user.scheduled_arrival_time}).
                  </div>
                )}

                {/* Live Timers Box */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <div
                    style={{
                      background:
                        attendanceState === 'completed'
                          ? '#eff6ff'
                          : attendanceState === 'active'
                            ? '#ecfdf5'
                            : '#f8fafc',
                      border:
                        attendanceState === 'completed'
                          ? '1px solid #93c5fd'
                          : attendanceState === 'active'
                            ? '1px solid #6ee7b7'
                            : '1px solid #e2e8f0',
                      borderRadius: 14,
                      padding: '0.95rem',
                      textAlign: 'center'
                    }}
                  >
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569', marginBottom: 4 }}>
                      {attendanceState === 'completed' ? 'صافي ساعات الدوام' : 'عداد ساعات الدوام الحي'}
                    </div>
                    <div
                      style={{
                        fontSize: '1.65rem',
                        fontWeight: 900,
                        color:
                          attendanceState === 'completed'
                            ? '#1d4ed8'
                            : attendanceState === 'active'
                              ? '#047857'
                              : '#334155',
                        direction: 'ltr',
                        fontVariantNumeric: 'tabular-nums'
                      }}
                    >
                      {formatSecondsHMS(liveWorkSeconds)}
                    </div>
                    {attendanceState === 'on_break' && activeCheckinLog?.open_break?.break_type === 'regular' && (
                      <div style={{ fontSize: '0.72rem', color: '#dc2626', fontWeight: 700, marginTop: 2 }}>
                        ⏸️ متوقف أثناء الاستراحة
                      </div>
                    )}
                    {attendanceState === 'on_break' && activeCheckinLog?.open_break?.break_type === 'lunch' && (
                      <div
                        style={{
                          fontSize: '0.72rem',
                          color: liveLunchRemainingSec > 0 ? '#059669' : '#dc2626',
                          fontWeight: 700,
                          marginTop: 2
                        }}
                      >
                        {liveLunchRemainingSec > 0
                          ? `✅ شغال (غداء مجاني: متبقي ${formatSecondsHMS(liveLunchRemainingSec)})`
                          : `⚠️ تجاوز الغداء المجاني (خصم: ${formatSecondsHMS(liveLunchOvertimeSec)})`}
                      </div>
                    )}
                  </div>

                  <div
                    style={{
                      background: attendanceState === 'on_break' ? '#fffbeb' : '#f8fafc',
                      border: attendanceState === 'on_break' ? '1px solid #fcd34d' : '1px solid #e2e8f0',
                      borderRadius: 14,
                      padding: '0.95rem',
                      textAlign: 'center'
                    }}
                  >
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#475569', marginBottom: 4 }}>
                      {attendanceState === 'on_break' ? 'عداد المغادرة الحالية' : 'إجمالي المغادرات المخصومة'}
                    </div>
                    <div
                      style={{
                        fontSize: '1.65rem',
                        fontWeight: 900,
                        color: attendanceState === 'on_break' ? '#b45309' : '#475569',
                        direction: 'ltr',
                        fontVariantNumeric: 'tabular-nums'
                      }}
                    >
                      {formatSecondsHMS(liveBreakSeconds)}
                    </div>
                    {attendanceState === 'completed' && completedLog && (
                      <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: 2 }}>
                        إجمالي الشفت: {formatSecondsHoursMinutesAr(completedLog.total_shift_seconds)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Check-in / Check-out timestamps summary */}
                {(activeCheckinLog || completedLog) && (
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-around',
                      background: '#f8fafc',
                      borderRadius: 10,
                      padding: '0.6rem',
                      fontSize: '0.82rem',
                      border: '1px solid #e2e8f0'
                    }}
                  >
                    <div>
                      <span style={{ color: '#64748b' }}>وقت الدخول: </span>
                      <b style={{ color: '#0f172a' }}>
                        {formatAmmanShortTime12Ar((activeCheckinLog || completedLog)?.check_in_at)}
                      </b>
                    </div>
                    <div>
                      <span style={{ color: '#64748b' }}>وقت الخروج: </span>
                      <b style={{ color: '#0f172a' }}>
                        {completedLog?.check_out_at ? formatAmmanShortTime12Ar(completedLog.check_out_at) : 'جاري العمل...'}
                      </b>
                    </div>
                  </div>
                )}

                {/* Action Buttons */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginTop: '0.2rem' }}>
                  {attendanceState === 'not_checked_in' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => openScannerFor('check_in')}
                      style={{
                        width: '100%',
                        padding: '0.95rem 1.2rem',
                        borderRadius: 14,
                        border: 'none',
                        background: 'linear-gradient(135deg, #059669, #10b981)',
                        color: '#ffffff',
                        fontSize: '1.05rem',
                        fontWeight: 800,
                        cursor: actionBusy ? 'wait' : 'pointer',
                        boxShadow: '0 8px 20px rgba(5, 150, 105, 0.25)'
                      }}
                    >
                      📷 مسح QR لتسجيل الدخول (بدء الدوام)
                    </button>
                  )}

                  {attendanceState === 'active' && (
                    <>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: isLunchBreakAllowed ? '1fr 1fr' : '1fr',
                          gap: '0.65rem'
                        }}
                      >
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => handleDepart('regular')}
                          style={{
                            padding: '0.85rem 0.75rem',
                            borderRadius: 12,
                            border: '1.5px solid #f59e0b',
                            background: '#fffbeb',
                            color: '#92400e',
                            fontSize: '0.88rem',
                            fontWeight: 800,
                            cursor: actionBusy ? 'wait' : 'pointer'
                          }}
                        >
                          ☕ مغادرة استراحة عادية
                          <div style={{ fontSize: '0.7rem', fontWeight: 600, opacity: 0.85 }}>بدون QR • تُخصم من الدوام</div>
                        </button>

                        {isLunchBreakAllowed && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              requireQrForLunchDepart ? openScannerFor('depart_lunch') : handleDepart('lunch')
                            }
                            style={{
                              padding: '0.85rem 0.75rem',
                              borderRadius: 12,
                              border: '1.5px solid #0284c7',
                              background: '#f0f9ff',
                              color: '#075985',
                              fontSize: '0.88rem',
                              fontWeight: 800,
                              cursor: actionBusy ? 'wait' : 'pointer'
                            }}
                          >
                            {requireQrForLunchDepart ? '📷 مغادرة غداء (QR)' : '🍽️ مغادرة غداء'}
                            <div style={{ fontSize: '0.7rem', fontWeight: 600, opacity: 0.85 }}>
                              {requireQrForLunchDepart
                                ? `يتطلب مسح QR • ${user.lunch_free_minutes} د مجانية`
                                : `بدون QR • ${user.lunch_free_minutes} د مجانية`}
                            </div>
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => openScannerFor('check_out')}
                        style={{
                          width: '100%',
                          padding: '0.9rem 1.2rem',
                          borderRadius: 14,
                          border: 'none',
                          background: 'linear-gradient(135deg, #dc2626, #b91c1c)',
                          color: '#ffffff',
                          fontSize: '0.98rem',
                          fontWeight: 800,
                          cursor: actionBusy ? 'wait' : 'pointer',
                          boxShadow: '0 8px 18px rgba(220, 38, 38, 0.22)'
                        }}
                      >
                        📷 مسح QR لتسجيل الخروج وإنهاء الدوام
                      </button>
                    </>
                  )}

                  {attendanceState === 'on_break' && (
                    <>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => openScannerFor('return')}
                        style={{
                          width: '100%',
                          padding: '0.95rem 1.2rem',
                          borderRadius: 14,
                          border: 'none',
                          background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                          color: '#ffffff',
                          fontSize: '1.02rem',
                          fontWeight: 800,
                          cursor: actionBusy ? 'wait' : 'pointer',
                          boxShadow: '0 8px 20px rgba(37, 99, 235, 0.25)'
                        }}
                      >
                        📷 مسح QR للعودة من المغادرة
                      </button>

                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => openScannerFor('check_out')}
                        style={{
                          width: '100%',
                          padding: '0.82rem 1rem',
                          borderRadius: 12,
                          border: '1.5px solid #dc2626',
                          background: '#fef2f2',
                          color: '#b91c1c',
                          fontSize: '0.9rem',
                          fontWeight: 800,
                          cursor: actionBusy ? 'wait' : 'pointer'
                        }}
                      >
                        🚪 مسح QR لإنهاء الدوام مباشرة (إغلاق المغادرة والخروج)
                      </button>
                    </>
                  )}

                  {attendanceState === 'completed' && completedLog && (
                    <div
                      style={{
                        background: '#ecfdf5',
                        border: '1.5px solid #10b981',
                        borderRadius: 14,
                        padding: '1rem',
                        textAlign: 'center',
                        color: '#065f46'
                      }}
                    >
                      <div style={{ fontSize: '1rem', fontWeight: 800, marginBottom: 4 }}>
                        🎉 تم إنهاء دوام اليوم بنجاح — يعطيك العافية!
                      </div>
                      <div style={{ fontSize: '0.88rem' }}>
                        صافي ساعات العمل المسجلة: <b>{formatSecondsHoursMinutesAr(completedLog.net_work_seconds)}</b> (
                        {formatSecondsHMS(completedLog.net_work_seconds)})
                      </div>
                    </div>
                  )}
                </div>

                {/* Employee Shift Notes Box */}
                <form
                  onSubmit={handleSaveShiftNote}
                  style={{
                    borderTop: '1px solid #e2e8f0',
                    paddingTop: '0.9rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.5rem'
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '0.4rem'
                    }}
                  >
                    <label
                      htmlFor="employee-shift-note-input"
                      style={{ fontSize: '0.86rem', fontWeight: 800, color: '#152b47' }}
                    >
                      📝 ملاحظات الموظف حول دوامه
                    </label>
                    {noteSavedToast ? (
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 800,
                          color: '#047857',
                          background: '#dcfce7',
                          padding: '2px 8px',
                          borderRadius: 999
                        }}
                      >
                        ✅ تم الحفظ وإظهارها للإدارة
                      </span>
                    ) : savedShiftNote && shiftNote.trim() === savedShiftNote.trim() ? (
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          color: '#0369a1',
                          background: '#e0f2fe',
                          padding: '2px 8px',
                          borderRadius: 999
                        }}
                      >
                        📌 محفوظة في كشف الدوام
                      </span>
                    ) : shiftNote.trim() !== savedShiftNote.trim() ? (
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          color: '#b45309',
                          background: '#fef3c7',
                          padding: '2px 8px',
                          borderRadius: 999
                        }}
                      >
                        ✏️ غير محفوظة بعد
                      </span>
                    ) : null}
                  </div>
                  <textarea
                    id="employee-shift-note-input"
                    rows={2}
                    maxLength={500}
                    value={shiftNote}
                    onChange={(e) => {
                      noteDirtyRef.current = true;
                      setShiftNote(e.target.value);
                    }}
                    placeholder="اكتب أي ملاحظة تخص دوامك اليوم (مثال: سبب التأخير، مهمة عمل خارجية، ملاحظة حول استراحة الغداء أو الخروج)..."
                    style={{
                      width: '100%',
                      padding: '0.65rem 0.8rem',
                      borderRadius: 10,
                      border: '1.5px solid #cbd5e1',
                      background: '#f8fafc',
                      color: '#0f172a',
                      fontSize: '0.86rem',
                      lineHeight: 1.55,
                      resize: 'vertical',
                      fontFamily: 'inherit',
                      outline: 'none'
                    }}
                  />
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.5rem',
                      flexWrap: 'wrap'
                    }}
                  >
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                      تظهر الملاحظة مباشرة للإدارة وفي كشف دوامك ({shiftNote.length}/500)
                    </span>
                    <button
                      type="submit"
                      disabled={noteSaving || shiftNote.trim() === savedShiftNote.trim()}
                      style={{
                        padding: '0.48rem 1rem',
                        borderRadius: 10,
                        border: 'none',
                        background:
                          noteSaving || shiftNote.trim() === savedShiftNote.trim()
                            ? '#cbd5e1'
                            : 'linear-gradient(135deg, #1e3a5f, #0284c7)',
                        color:
                          noteSaving || shiftNote.trim() === savedShiftNote.trim() ? '#64748b' : '#ffffff',
                        fontSize: '0.82rem',
                        fontWeight: 800,
                        cursor:
                          noteSaving || shiftNote.trim() === savedShiftNote.trim()
                            ? 'not-allowed'
                            : 'pointer'
                      }}
                    >
                      {noteSaving ? 'جاري الحفظ...' : '💾 حفظ الملاحظة'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Employee Schedule & Settings Card */}
              <div
                style={{
                  background: '#ffffff',
                  borderRadius: 18,
                  padding: '1.4rem',
                  border: '1px solid #d5dde7',
                  boxShadow: '0 6px 20px rgba(15, 23, 42, 0.05)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '1rem'
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.9rem' }}>
                    <h2 style={{ fontSize: '1rem', fontWeight: 800, color: '#152b47' }}>📋 إعدادات وجدول الموظف</h2>
                    <button
                      type="button"
                      onClick={() => fetchStatus(selectedMonth, false)}
                      disabled={statusLoading}
                      style={{
                        background: '#eef3f9',
                        color: '#1e3a5f',
                        border: '1px solid #cbd5e1',
                        borderRadius: 8,
                        padding: '0.3rem 0.65rem',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      {statusLoading ? 'جاري التحديث...' : '🔄 تحديث'}
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.7rem' }}>
                    <div style={{ background: '#f8fafc', borderRadius: 12, padding: '0.8rem', border: '1px solid #e2e8f0' }}>
                      <div style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 700 }}>
                        {user.scheduled_arrival_time_2 ? 'مواعيد الوصول المعتمدة' : 'موعد الوصول المعتمد'}
                      </div>
                      <div style={{ fontSize: user.scheduled_arrival_time_2 ? '1.02rem' : '1.2rem', fontWeight: 900, color: '#1e3a5f', marginTop: 2, direction: 'ltr' }}>
                        {user.scheduled_arrival_time_2
                          ? `${user.scheduled_arrival_time_1 || user.scheduled_arrival_time} | ${user.scheduled_arrival_time_2}`
                          : user.scheduled_arrival_time}
                      </div>
                    </div>

                    <div style={{ background: '#f8fafc', borderRadius: 12, padding: '0.8rem', border: '1px solid #e2e8f0' }}>
                      <div style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 700 }}>الساعات اليومية</div>
                      <div style={{ fontSize: '1.2rem', fontWeight: 900, color: '#047857', marginTop: 2 }}>
                        {user.daily_working_hours} ساعات
                      </div>
                    </div>

                    <div style={{ background: '#f8fafc', borderRadius: 12, padding: '0.8rem', border: '1px solid #e2e8f0' }}>
                      <div style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 700 }}>يوم العطلة الأسبوعية</div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#b45309', marginTop: 2 }}>
                        {user.weekly_off_day || 'الجمعة'}
                      </div>
                    </div>

                    <div style={{ background: '#f8fafc', borderRadius: 12, padding: '0.8rem', border: '1px solid #e2e8f0' }}>
                      <div style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 700 }}>استراحة الغداء</div>
                      <div
                        style={{
                          fontSize: '1.1rem',
                          fontWeight: 800,
                          color: isLunchBreakAllowed ? '#0284c7' : '#b91c1c',
                          marginTop: 2
                        }}
                      >
                        {isLunchBreakAllowed ? `${user.lunch_free_minutes} دقيقة مجانية` : '🚫 غير مصرّح'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Today's breaks list if any */}
                {((activeCheckinLog || completedLog)?.breaks?.length || 0) > 0 && (
                  <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.85rem' }}>
                    <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#334155', marginBottom: 6 }}>
                      مغادرات الشفت الحالي:
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                      {(activeCheckinLog || completedLog)!.breaks.map((b, idx) => (
                        <div
                          key={b.id || idx}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontSize: '0.78rem',
                            background: b.returned_at ? '#f8fafc' : '#fffbeb',
                            padding: '0.45rem 0.7rem',
                            borderRadius: 8,
                            border: '1px solid #e2e8f0'
                          }}
                        >
                          <span style={{ fontWeight: 700 }}>
                            {b.break_type === 'lunch' ? '🍽️ غداء' : '☕ استراحة'} ({formatAmmanShortTime12Ar(b.departed_at)}
                            {b.returned_at ? ` - ${formatAmmanShortTime12Ar(b.returned_at)}` : ' - الآن'})
                          </span>
                          <span style={{ fontWeight: 700, color: b.deductible_seconds > 0 ? '#dc2626' : '#059669' }}>
                            {!b.returned_at
                              ? 'مفتوحة'
                              : b.deductible_seconds > 0
                                ? `خصم ${formatSecondsHoursMinutesAr(b.deductible_seconds)}`
                                : 'مجانية بالكامل'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Monthly Attendance Movements Table */}
            <div
              style={{
                background: '#ffffff',
                borderRadius: 18,
                border: '1px solid #d5dde7',
                boxShadow: '0 6px 20px rgba(15, 23, 42, 0.05)',
                overflow: 'hidden'
              }}
            >
              <div
                style={{
                  padding: '1rem 1.25rem',
                  borderBottom: '1px solid #e2e8f0',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.75rem',
                  background: '#f8fafc'
                }}
              >
                <div>
                  <h2 style={{ fontSize: '1.02rem', fontWeight: 800, color: '#152b47' }}>
                    📅 جدول حركات الدوام للشهر الحالي
                  </h2>
                  {monthlySummary && (
                    <div style={{ fontSize: '0.8rem', color: '#475569', marginTop: 2 }}>
                      أيام الدوام: <b>{monthlySummary.total_days}</b> • إجمالي صافي الساعات:{' '}
                      <b style={{ color: '#047857' }}>{formatSecondsHoursMinutesAr(monthlySummary.total_net_seconds)}</b> •
                      المغادرات المخصومة:{' '}
                      <b style={{ color: '#b91c1c' }}>
                        {formatSecondsHoursMinutesAr(monthlySummary.total_deductible_break_seconds)}
                      </b>
                    </div>
                  )}
                </div>

                <input
                  type="month"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value || getAmmanMonthString())}
                  style={{
                    padding: '0.45rem 0.75rem',
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    fontSize: '0.86rem',
                    fontWeight: 700,
                    background: '#ffffff'
                  }}
                />
              </div>

              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 780, fontSize: '0.86rem' }}>
                  <thead>
                    <tr style={{ background: '#f1f5f9', borderBottom: '2px solid #cbd5e1' }}>
                      <th style={{ padding: '0.75rem', textAlign: 'center' }}>التاريخ</th>
                      <th style={{ padding: '0.75rem', textAlign: 'center', color: '#1e40af', background: '#eff6ff' }}>موعد وصول الموظف</th>
                      <th style={{ padding: '0.75rem', textAlign: 'center' }}>وقت الدخول</th>
                      <th style={{ padding: '0.75rem', textAlign: 'center', color: '#075985', background: '#e0f2fe', minWidth: 165 }}>🍽️ مغادرة الغداء</th>
                      <th style={{ padding: '0.75rem', textAlign: 'center' }}>وقت الخروج</th>
                      <th style={{ padding: '0.75rem', textAlign: 'center' }}>إجمالي الشفت</th>
                      <th style={{ padding: '0.75rem', textAlign: 'center' }}>مغادرات مخصومة</th>
                      <th style={{ padding: '0.75rem', textAlign: 'center' }}>صافي الدوام</th>
                      <th style={{ padding: '0.75rem', textAlign: 'center' }}>الحالة</th>
                      <th style={{ padding: '0.75rem', textAlign: 'right' }}>ملاحظاتك</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyLogs.length === 0 ? (
                      <tr>
                        <td colSpan={10} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                          لا توجد حركات دوام مسجلة لهذا الشهر حتى الآن.
                        </td>
                      </tr>
                    ) : (
                      monthlyLogs.map((log) => {
                        const inShort = log.check_in_at ? getAmmanShortTime(new Date(log.check_in_at)) : '';
                        const schedStr =
                          log.scheduled_arrival_time ||
                          resolveClosestScheduledArrival(
                            inShort,
                            user?.scheduled_arrival_time_1 || user?.scheduled_arrival_time,
                            user?.scheduled_arrival_time_2
                          );
                        const schedMins = parseTimeToMinutes(schedStr);
                        const inMins = parseTimeToMinutes(inShort);
                        const diffMins = schedMins !== null && inMins !== null ? inMins - schedMins : null;

                        const allLogBreaks = Array.isArray(log.breaks) ? log.breaks : [];
                        const lunchBreaks = allLogBreaks.filter((b) => b.break_type === 'lunch');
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
                        <tr key={log.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                          <td style={{ padding: '0.7rem', textAlign: 'center', fontWeight: 700 }}>{log.work_date}</td>
                          <td style={{ padding: '0.7rem', textAlign: 'center', fontWeight: 800, color: '#1e40af', background: '#f8fafc', direction: 'ltr' }}>
                            {schedStr}
                          </td>
                          <td style={{ padding: '0.7rem', textAlign: 'center' }}>
                            <div>{formatAmmanShortTime12Ar(log.check_in_at)}</div>
                            {diffMins !== null && diffMins > 0 && (
                              <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#b91c1c', background: '#fee2e2', borderRadius: 6, padding: '1px 6px', display: 'inline-block', marginTop: 2 }}>
                                ⚠️ متأخر {formatSecondsHoursMinutesAr(diffMins * 60)}
                              </div>
                            )}
                            {diffMins !== null && diffMins < 0 && (
                              <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#1d4ed8', background: '#dbeafe', borderRadius: 6, padding: '1px 6px', display: 'inline-block', marginTop: 2 }}>
                                ⏰ مبكر {formatSecondsHoursMinutesAr(Math.abs(diffMins) * 60)}
                              </div>
                            )}
                            {diffMins === 0 && (
                              <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#047857', background: '#dcfce7', borderRadius: 6, padding: '1px 6px', display: 'inline-block', marginTop: 2 }}>
                                ✅ في الموعد
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '0.7rem', textAlign: 'center', background: hasLunchRecord ? '#f0f9ff' : 'transparent' }}>
                            {hasLunchRecord ? (
                              <div>
                                <div style={{ fontWeight: 800, color: '#075985', fontSize: '0.82rem', whiteSpace: 'nowrap' }}>
                                  {lunchStartLabel}
                                  {lunchEndLabel ? ` ← ${lunchEndLabel}` : ''}
                                </div>
                                {isLunchCurrentlyOpen ? (
                                  <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#92400e', background: '#fef3c7', borderRadius: 6, padding: '1px 6px', display: 'inline-block', marginTop: 2 }}>
                                    🍽️ في مغادرة غداء
                                  </div>
                                ) : displayLunchDeductSec > 0 ? (
                                  <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#b91c1c', background: '#fee2e2', borderRadius: 6, padding: '1px 6px', display: 'inline-block', marginTop: 2 }}>
                                    🍽️ {formatSecondsHoursMinutesAr(displayLunchTotalSec)} (خصم {formatSecondsHoursMinutesAr(displayLunchDeductSec)})
                                  </div>
                                ) : (
                                  <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#047857', background: '#dcfce7', borderRadius: 6, padding: '1px 6px', display: 'inline-block', marginTop: 2 }}>
                                    🍽️ {formatSecondsHoursMinutesAr(displayLunchTotalSec)} (مجانية)
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span style={{ color: '#94a3b8' }}>—</span>
                            )}
                          </td>
                          <td style={{ padding: '0.7rem', textAlign: 'center' }}>
                            {log.check_out_at ? formatAmmanShortTime12Ar(log.check_out_at) : '—'}
                          </td>
                          <td style={{ padding: '0.7rem', textAlign: 'center' }}>
                            {log.status === 'completed' ? formatSecondsHoursMinutesAr(log.total_shift_seconds) : 'جاري'}
                          </td>
                          <td
                            style={{
                              padding: '0.7rem',
                              textAlign: 'center',
                              color: log.deductible_break_seconds > 0 ? '#b91c1c' : '#64748b',
                              fontWeight: log.deductible_break_seconds > 0 ? 700 : 400
                            }}
                          >
                            {log.deductible_break_seconds > 0
                              ? formatSecondsHoursMinutesAr(log.deductible_break_seconds)
                              : '0 د'}
                          </td>
                          <td style={{ padding: '0.7rem', textAlign: 'center', fontWeight: 800, color: '#047857' }}>
                            {log.status === 'completed' ? formatSecondsHoursMinutesAr(log.net_work_seconds) : 'جاري'}
                          </td>
                          <td style={{ padding: '0.7rem', textAlign: 'center' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '0.2rem 0.65rem',
                                borderRadius: 999,
                                fontSize: '0.76rem',
                                fontWeight: 700,
                                background:
                                  log.status === 'completed'
                                    ? '#dcfce7'
                                    : log.status === 'on_break'
                                      ? '#fef3c7'
                                      : '#dbeafe',
                                color:
                                  log.status === 'completed'
                                    ? '#166534'
                                    : log.status === 'on_break'
                                      ? '#92400e'
                                      : '#1e40af'
                              }}
                            >
                                {log.status === 'completed'
                                  ? 'مكتمل'
                                  : log.status === 'on_break'
                                    ? openLunchBreak
                                      ? '🍽️ في مغادرة غداء'
                                      : 'في مغادرة'
                                    : 'نشط'}
                              </span>
                            </td>
                            <td
                              style={{
                                padding: '0.7rem',
                                textAlign: 'right',
                                fontSize: '0.8rem',
                                color: log.employee_notes ? '#1e293b' : '#94a3b8',
                                maxWidth: 220,
                                wordBreak: 'break-word'
                              }}
                            >
                              {log.employee_notes || '—'}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Post-Scan Quick Choice Sheet (when employee is Active and tapped Smart Auto Scan) */}
      {pendingActiveQrToken && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1050,
            background: 'rgba(2, 6, 23, 0.78)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 420,
              background: '#ffffff',
              borderRadius: 20,
              padding: '1.4rem',
              boxShadow: '0 25px 60px rgba(0, 0, 0, 0.4)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.8rem'
            }}
          >
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: '1.5rem', marginBottom: 4 }}>✅</div>
              <div style={{ fontSize: '1.08rem', fontWeight: 900, color: '#152b47' }}>
                تم التقاط رمز QR بنجاح — اختر الحركة المطلوبة:
              </div>
              <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: 2 }}>
                سيتم تنفيذ الحركة وتثبيتها تلقائياً في صفحة جدول دوامك
              </div>
            </div>

            <button
              type="button"
              disabled={actionBusy}
              onClick={() => processQrToken(pendingActiveQrToken, 'check_out')}
              style={{
                width: '100%',
                padding: '0.9rem',
                borderRadius: 12,
                border: 'none',
                background: 'linear-gradient(135deg, #dc2626, #b91c1c)',
                color: '#fff',
                fontSize: '0.98rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              🚪 تسجيل الخروج وإنهاء الدوام
            </button>

            <button
              type="button"
              disabled={actionBusy}
              onClick={() => handleDepart('regular', true)}
              style={{
                width: '100%',
                padding: '0.85rem',
                borderRadius: 12,
                border: '1.5px solid #f59e0b',
                background: '#fffbeb',
                color: '#92400e',
                fontSize: '0.92rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              ☕ تسجيل مغادرة استراحة عادية (تُخصم من الدوام)
            </button>

            {isLunchBreakAllowed && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  requireQrForLunchDepart
                    ? processQrToken(pendingActiveQrToken, 'depart_lunch')
                    : handleDepart('lunch', true)
                }
                style={{
                  width: '100%',
                  padding: '0.85rem',
                  borderRadius: 12,
                  border: '1.5px solid #0284c7',
                  background: '#f0f9ff',
                  color: '#075985',
                  fontSize: '0.92rem',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                🍽️ تسجيل مغادرة غداء ({user?.lunch_free_minutes ?? 30} دقيقة مجانية
                {requireQrForLunchDepart ? ' • عبر QR' : ''})
              </button>
            )}

            <button
              type="button"
              onClick={() => setPendingActiveQrToken(null)}
              style={{
                width: '100%',
                padding: '0.65rem',
                borderRadius: 10,
                border: '1px solid #cbd5e1',
                background: '#f8fafc',
                color: '#475569',
                fontSize: '0.85rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {/* QR Scanner Modal */}
      {scannerOpen && scannerAction && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(2, 6, 23, 0.82)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 460,
              background: '#ffffff',
              borderRadius: 20,
              overflow: 'hidden',
              boxShadow: '0 25px 60px rgba(0, 0, 0, 0.45)'
            }}
          >
            {/* Modal Header */}
            <div
              style={{
                background: scannerActionMeta[scannerAction].accent,
                color: '#ffffff',
                padding: '1rem 1.25rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between'
              }}
            >
              <div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800 }}>
                  📷 {scannerActionMeta[scannerAction].title}
                </div>
                <div style={{ fontSize: '0.78rem', opacity: 0.92 }}>
                  {scannerActionMeta[scannerAction].subtitle}
                </div>
              </div>
              <button
                type="button"
                onClick={closeScanner}
                style={{
                  background: 'rgba(255,255,255,0.2)',
                  color: '#fff',
                  border: 'none',
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  fontSize: '1.05rem',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                ✕
              </button>
            </div>

            <div style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              {!manualMode ? (
                <>
                  <div
                    style={{
                      position: 'relative',
                      width: '100%',
                      minHeight: 280,
                      borderRadius: 14,
                      overflow: 'hidden',
                      background: '#0f172a',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}
                  >
                    <div id="nadeem-qr-reader-region" style={{ width: '100%' }} />
                    {!cameraReady && !cameraError && (
                      <div
                        style={{
                          position: 'absolute',
                          inset: 0,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#cbd5e1',
                          fontSize: '0.9rem',
                          fontWeight: 700
                        }}
                      >
                        جاري تشغيل الكاميرا الخلفية...
                      </div>
                    )}
                  </div>

                  {cameraError && (
                    <div
                      style={{
                        background: '#fef2f2',
                        border: '1px solid #fecaca',
                        color: '#b91c1c',
                        padding: '0.75rem',
                        borderRadius: 10,
                        fontSize: '0.82rem',
                        fontWeight: 700
                      }}
                    >
                      ⚠️ {cameraError}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setManualMode(true)}
                    style={{
                      width: '100%',
                      padding: '0.7rem',
                      borderRadius: 10,
                      border: '1px solid #cbd5e1',
                      background: '#f8fafc',
                      color: '#334155',
                      fontSize: '0.84rem',
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    ⌨️ تعذّر تشغيل الكاميرا؟ إدخال رمز QR يدوياً
                  </button>
                </>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (manualQrInput.trim()) {
                      processQrToken(manualQrInput.trim());
                    }
                  }}
                  style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}
                >
                  <label style={{ fontSize: '0.84rem', fontWeight: 700, color: '#334155' }}>
                    الصق أو أدخل رمز QR الموقع (يبدأ بـ SHOP2_):
                  </label>
                  <input
                    type="text"
                    value={manualQrInput}
                    onChange={(e) => setManualQrInput(e.target.value)}
                    placeholder="SHOP2_..."
                    dir="ltr"
                    required
                    style={{
                      width: '100%',
                      padding: '0.75rem',
                      borderRadius: 10,
                      border: '1.5px solid #94a3b8',
                      fontSize: '0.9rem',
                      fontFamily: 'monospace'
                    }}
                  />
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      type="submit"
                      disabled={actionBusy}
                      style={{
                        flex: 1,
                        padding: '0.78rem',
                        borderRadius: 10,
                        border: 'none',
                        background: scannerActionMeta[scannerAction].accent,
                        color: '#fff',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      تأكيد الرمز
                    </button>
                    <button
                      type="button"
                      onClick={() => setManualMode(false)}
                      style={{
                        padding: '0.78rem 1rem',
                        borderRadius: 10,
                        border: '1px solid #cbd5e1',
                        background: '#f8fafc',
                        color: '#334155',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      العودة للكاميرا
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
