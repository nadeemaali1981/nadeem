'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { formatAmmanFullDateAr, formatAmmanTime12Ar } from '@/lib/ammanTime';
import {
  getBranchTerminalStorageKeys,
  TERMINAL_BROADCAST_CHANNEL,
  TERMINAL_DEVICE_ID_KEY,
  TERMINAL_DEVICE_NAME_KEY,
  TERMINAL_SESSION_TOKEN_KEY,
  TERMINAL_STORAGE_EVENT_KEY,
  TerminalRevocationPayload
} from '@/lib/terminalSync';

const BRANCH_ACCENTS = [
  { bg: 'linear-gradient(135deg, #0ea5e9, #2563eb)', pillBg: 'rgba(14, 165, 233, 0.2)', border: '#38bdf8', text: '#7dd3fc' },
  { bg: 'linear-gradient(135deg, #8b5cf6, #6d28d9)', pillBg: 'rgba(139, 92, 246, 0.2)', border: '#a78bfa', text: '#ddd6fe' },
  { bg: 'linear-gradient(135deg, #10b981, #047857)', pillBg: 'rgba(16, 185, 129, 0.2)', border: '#34d399', text: '#a7f3d0' },
  { bg: 'linear-gradient(135deg, #f59e0b, #d97706)', pillBg: 'rgba(245, 158, 11, 0.2)', border: '#fbbf24', text: '#fde68a' },
  { bg: 'linear-gradient(135deg, #ec4899, #be185d)', pillBg: 'rgba(236, 72, 153, 0.2)', border: '#f472b6', text: '#fbcfe8' }
];

function getBranchAccent(branchId?: number | string | null) {
  const n = Math.abs(Number(branchId || 0));
  return BRANCH_ACCENTS[n % BRANCH_ACCENTS.length];
}

export default function TerminalQrPage() {
  const [authorized, setAuthorized] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [pin, setPin] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [revokedNotice, setRevokedNotice] = useState('');

  const [shopName, setShopName] = useState('نديم للحسابات');
  const [activeBranchCode, setActiveBranchCode] = useState('');
  const [branches, setBranches] = useState<Array<{ id: number; code: string; name: string; is_default?: boolean }>>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [deviceInfo, setDeviceInfo] = useState<{ device_id: string; device_name: string } | null>(null);
  const [refreshSeconds, setRefreshSeconds] = useState(8);
  const [expiresInSeconds, setExpiresInSeconds] = useState(22);
  const [countdownMs, setCountdownMs] = useState(8000);
  const [tokenError, setTokenError] = useState('');
  const [lastTokenAt, setLastTokenAt] = useState<number>(0);
  const [qrSequence, setQrSequence] = useState(0);

  const [nowDate, setNowDate] = useState<Date>(() => new Date());
  const [isBlurred, setIsBlurred] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionTokenRef = useRef<string>('');
  const deviceIdRef = useRef<string>('');
  const activeBranchIdRef = useRef<string>('');
  const refreshSecondsRef = useRef<number>(8);
  const nextRefreshAtRef = useRef<number>(0);
  const fetchingTokenRef = useRef<boolean>(false);

  const clearCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const lockTerminal = useCallback(
    (notice?: string, clearDeviceToken = true) => {
      clearCanvas();
      setAuthorized(false);
      setTokenError('');
      setPin('');
      if (clearDeviceToken) {
        sessionTokenRef.current = '';
        try {
          const bid = activeBranchIdRef.current;
          if (bid) {
            const keys = getBranchTerminalStorageKeys(bid);
            localStorage.removeItem(keys.sessionTokenKey);
          } else {
            localStorage.removeItem(TERMINAL_SESSION_TOKEN_KEY);
          }
        } catch {}
      }
      if (notice) {
        setRevokedNotice(notice);
      }
    },
    [clearCanvas]
  );

  const drawQrOnCanvas = useCallback(async (qrToken: string, publicBaseUrl?: string, branchId?: number | string) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      // Encode as direct HTTPS URL with explicit branch param (?b=<branchId>&t=SHOP2_...) so every branch has a distinct,
      // self-identifying QR URL and always lands on the exact same origin as employee activation links!
      const configuredOrigin = String(publicBaseUrl || '').trim().replace(/\/+$/, '');
      const fallbackOrigin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
      const qrOrigin = configuredOrigin || fallbackOrigin;
      const cleanBid = String(branchId || activeBranchIdRef.current || '').trim();
      const bQuery = cleanBid ? `b=${encodeURIComponent(cleanBid)}&` : '';
      const directScanUrl = qrOrigin
        ? `${qrOrigin}/q?${bQuery}t=${encodeURIComponent(qrToken)}`
        : qrToken;

      await QRCode.toCanvas(canvas, directScanUrl, {
        width: 320,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0f172a',
          light: '#ffffff'
        }
      });
    } catch (err) {
      console.error('QR draw error:', err);
    }
  }, []);

  const fetchAndRenderToken = useCallback(async () => {
    const token = sessionTokenRef.current;
    if (!token || fetchingTokenRef.current) return;
    fetchingTokenRef.current = true;

    try {
      const res = await fetch('/api/terminal/token', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Device-Token': token
        },
        cache: 'no-store'
      });

      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || data?.revoked) {
        lockTerminal(data?.error || 'تم إلغاء تفويض هذا الجهاز من قبل الإدارة', true);
        return;
      }

      if (!res.ok || !data?.success || !data?.token) {
        setTokenError(data?.error || 'تعذر تجديد رمز QR، جاري إعادة المحاولة...');
        return;
      }

      // Strict branch isolation guard: if stored token belongs to a DIFFERENT branch than requested ?branch=X,
      // DO NOT display the wrong branch's QR — prompt to authorize THIS branch cleanly!
      const expectedBranchId = activeBranchIdRef.current;
      const serverBranchId = data.branchId ? String(data.branchId) : '';
      if (expectedBranchId && serverBranchId && serverBranchId !== expectedBranchId) {
        sessionTokenRef.current = '';
        deviceIdRef.current = '';
        clearCanvas();
        setAuthorized(false);
        setCheckingSession(false);
        return;
      }

      if (serverBranchId) {
        activeBranchIdRef.current = serverBranchId;
        setSelectedBranchId(serverBranchId);
        // Migrate/persist under branch-scoped localStorage keys so branches never collide
        try {
          const bKeys = getBranchTerminalStorageKeys(serverBranchId);
          localStorage.setItem(bKeys.sessionTokenKey, token);
          if (data.device?.device_id) localStorage.setItem(bKeys.deviceIdKey, data.device.device_id);
          if (data.device?.device_name) localStorage.setItem(bKeys.deviceNameKey, data.device.device_name);
        } catch {}
      }

      const nextRefresh = Math.max(4, Number(data.refreshSeconds || 8));
      refreshSecondsRef.current = nextRefresh;
      setRefreshSeconds(nextRefresh);
      setExpiresInSeconds(Number(data.expiresInSeconds || 22));
      if (data.branchName || data.shopName) setShopName(String(data.branchName || data.shopName));
      if (data.branchCode) setActiveBranchCode(String(data.branchCode));
      if (data.device) {
        setDeviceInfo({
          device_id: data.device.device_id,
          device_name: data.device.device_name
        });
        deviceIdRef.current = data.device.device_id;
      }

      setTokenError('');
      setAuthorized(true);
      setLastTokenAt(Date.now());
      nextRefreshAtRef.current = Date.now() + nextRefresh * 1000;
      setCountdownMs(nextRefresh * 1000);
      setQrSequence((prev) => prev + 1);

      // Draw directly onto HTML <canvas> (no img/dataURL copyable)
      await drawQrOnCanvas(data.token, data.publicBaseUrl, serverBranchId || expectedBranchId);
    } catch {
      setTokenError('انقطع الاتصال بالخادم — جاري إعادة المحاولة تلقائياً...');
    } finally {
      fetchingTokenRef.current = false;
      setCheckingSession(false);
    }
  }, [clearCanvas, drawQrOnCanvas, lockTerminal]);

  useEffect(() => {
    try {
      document.title = `${shopName} — شاشة الحضور والانصراف (QR)`;
    } catch {}
  }, [shopName]);

  // 1. Load active branches first, resolve target branch (?branch=X), then restore ONLY that branch's isolated session!
  useEffect(() => {
    let active = true;
    (async () => {
      let urlBranch = '';
      try {
        const params = new URLSearchParams(window.location.search);
        urlBranch = (params.get('branch') || params.get('branchId') || '').trim();
      } catch {}

      let resolvedBranchId = urlBranch;
      let matchedBranch: { id: number; code: string; name: string; is_default?: boolean } | null = null;
      try {
        const res = await fetch('/api/branches?activeOnly=1', { cache: 'no-store' });
        const data = await res.json();
        const list = Array.isArray(data?.branches) ? data.branches : [];
        if (active && list.length > 0) {
          setBranches(list);
          matchedBranch =
            list.find((b: any) => String(b.id) === String(urlBranch)) ||
            list.find((b: any) => b.is_default) ||
            list[0];
          if (matchedBranch) {
            resolvedBranchId = String(matchedBranch.id);
            setSelectedBranchId(resolvedBranchId);
            setShopName(String(matchedBranch.name));
            setActiveBranchCode(String(matchedBranch.code || ''));
          }
        }
      } catch {}

      if (!active) return;
      activeBranchIdRef.current = resolvedBranchId;

      try {
        const bKeys = getBranchTerminalStorageKeys(resolvedBranchId);
        let savedToken = localStorage.getItem(bKeys.sessionTokenKey) || '';
        let savedDevId = localStorage.getItem(bKeys.deviceIdKey) || '';
        let savedDevName = localStorage.getItem(bKeys.deviceNameKey) || '';

        // Safe legacy migration: ONLY check legacy global key if no branch-scoped key exists yet;
        // fetchAndRenderToken strictly verifies serverBranchId === resolvedBranchId before accepting it!
        if (!savedToken && (!urlBranch || matchedBranch?.is_default)) {
          savedToken = localStorage.getItem(TERMINAL_SESSION_TOKEN_KEY) || '';
          if (!savedDevId) savedDevId = localStorage.getItem(TERMINAL_DEVICE_ID_KEY) || '';
          if (!savedDevName) savedDevName = localStorage.getItem(TERMINAL_DEVICE_NAME_KEY) || '';
        }

        if (savedDevId) deviceIdRef.current = savedDevId;
        if (savedDevName) setDeviceLabel(savedDevName);

        if (savedToken) {
          sessionTokenRef.current = savedToken;
          setTimeout(() => {
            if (active) fetchAndRenderToken();
          }, 40);
        } else {
          setCheckingSession(false);
        }
      } catch {
        setCheckingSession(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [fetchAndRenderToken]);

  // 2. Live Amman clock + smooth countdown progress + auto refresh every N seconds
  useEffect(() => {
    const clockInterval = window.setInterval(() => {
      setNowDate(new Date());
    }, 1000);
    return () => window.clearInterval(clockInterval);
  }, []);

  useEffect(() => {
    if (!authorized) return;

    // Ensure initial draw once canvas is mounted
    if (lastTokenAt === 0) {
      fetchAndRenderToken();
    }

    const tickInterval = window.setInterval(() => {
      if (!nextRefreshAtRef.current) return;
      const remaining = nextRefreshAtRef.current - Date.now();
      if (remaining <= 0) {
        setCountdownMs(0);
        fetchAndRenderToken();
      } else {
        setCountdownMs(remaining);
      }
    }, 120);

    return () => window.clearInterval(tickInterval);
  }, [authorized, lastTokenAt, fetchAndRenderToken]);

  // 3. Instant Revocation Sync via BroadcastChannel + storage event
  useEffect(() => {
    const handleRevocationEvent = (payload: TerminalRevocationPayload | null) => {
      if (!payload) return;
      const myDevId = deviceIdRef.current;
      const matchesMe =
        payload.type === 'REVOKE_ALL' ||
        (payload.deviceId && myDevId && payload.deviceId === myDevId);

      if (matchesMe) {
        lockTerminal(
          payload.reason ||
            (payload.type === 'DELETED'
              ? 'تم حذف هذا الجهاز من قائمة الأجهزة المفوضة — تم قفل الشاشة فوراً'
              : 'تم إلغاء تفويض هذا الجهاز لحظياً من لوحة إعدادات المالك'),
          true
        );
      }
    };

    let channel: BroadcastChannel | null = null;
    try {
      if ('BroadcastChannel' in window) {
        channel = new BroadcastChannel(TERMINAL_BROADCAST_CHANNEL);
        channel.onmessage = (ev) => {
          handleRevocationEvent(ev.data as TerminalRevocationPayload);
        };
      }
    } catch {}

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === TERMINAL_STORAGE_EVENT_KEY && ev.newValue) {
        try {
          handleRevocationEvent(JSON.parse(ev.newValue));
        } catch {}
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      window.removeEventListener('storage', onStorage);
      try {
        channel?.close();
      } catch {}
    };
  }, [lockTerminal]);

  // 4. Anti-copy, Anti-inspect, Anti-screenshot & Blur-on-unfocus protections
  useEffect(() => {
    const prevent = (e: Event) => {
      e.preventDefault();
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (
        e.key === 'F12' ||
        e.key === 'PrintScreen' ||
        ((e.ctrlKey || e.metaKey) && ['c', 'u', 's', 'p'].includes(key)) ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ['i', 'j', 'c', 's'].includes(key))
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'PrintScreen') {
          setIsBlurred(true);
        }
      }
    };

    const onBlur = () => setIsBlurred(true);
    const onFocus = () => {
      if (document.visibilityState === 'visible') {
        setIsBlurred(false);
        if (sessionTokenRef.current) {
          fetchAndRenderToken();
        }
      }
    };
    const onVisibility = () => {
      if (document.hidden || document.visibilityState !== 'visible') {
        setIsBlurred(true);
      } else {
        setIsBlurred(false);
        if (sessionTokenRef.current) {
          fetchAndRenderToken();
        }
      }
    };

    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    document.addEventListener('contextmenu', prevent);
    document.addEventListener('dragstart', prevent);
    document.addEventListener('copy', prevent);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFullscreenChange);

    return () => {
      document.removeEventListener('contextmenu', prevent);
      document.removeEventListener('dragstart', prevent);
      document.removeEventListener('copy', prevent);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, [fetchAndRenderToken]);

  const handleAuthorizeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim()) {
      setAuthError('يرجى إدخال رمز الأمان (PIN)');
      return;
    }
    setAuthLoading(true);
    setAuthError('');
    setRevokedNotice('');

    try {
      const parsedBranchId = parseInt(selectedBranchId, 10);
      const bKeys = getBranchTerminalStorageKeys(Number.isInteger(parsedBranchId) && parsedBranchId > 0 ? parsedBranchId : '');
      const existingDeviceId = localStorage.getItem(bKeys.deviceIdKey) || undefined;
      const res = await fetch('/api/terminal/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: pin.trim(),
          deviceId: existingDeviceId,
          deviceName: deviceLabel.trim() || undefined,
          branchId: Number.isInteger(parsedBranchId) && parsedBranchId > 0 ? parsedBranchId : undefined
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setAuthError(data?.error || 'فشل التفويض — تأكد من صحة رمز الأمان');
        return;
      }

      const finalBranchId = String(data.branch_id || parsedBranchId || '');
      activeBranchIdRef.current = finalBranchId;
      setSelectedBranchId(finalBranchId);
      sessionTokenRef.current = data.deviceSessionToken;
      deviceIdRef.current = data.device.device_id;
      try {
        const finalKeys = getBranchTerminalStorageKeys(finalBranchId);
        localStorage.setItem(finalKeys.sessionTokenKey, data.deviceSessionToken);
        localStorage.setItem(finalKeys.deviceIdKey, data.device.device_id);
        localStorage.setItem(finalKeys.deviceNameKey, data.device.device_name || '');
        if (finalBranchId) {
          window.history.replaceState({}, '', `/terminal?branch=${encodeURIComponent(finalBranchId)}`);
        }
      } catch {}

      setDeviceInfo({
        device_id: data.device.device_id,
        device_name: data.device.device_name
      });
      if (data.branch_name || data.settings?.shop_name) setShopName(String(data.branch_name || data.settings?.shop_name));
      if (data.branch_code) setActiveBranchCode(String(data.branch_code));
      if (data.settings?.qr_refresh_seconds) {
        refreshSecondsRef.current = data.settings.qr_refresh_seconds;
        setRefreshSeconds(data.settings.qr_refresh_seconds);
      }

      setPin('');
      setAuthorized(true);
      setTimeout(() => {
        fetchAndRenderToken();
      }, 60);
    } catch {
      setAuthError('تعذر الاتصال بالخادم — تحقق من الإنترنت');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSwitchTerminalBranch = (nextBranchId: string) => {
    if (!nextBranchId || nextBranchId === selectedBranchId) return;
    window.location.href = `/terminal?branch=${encodeURIComponent(nextBranchId)}`;
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {}
  };

  const handleManualLock = () => {
    lockTerminal('تم قفل شاشة المحل يدوياً — أدخل رمز الأمان PIN لإعادة الفتح', true);
  };

  const handleKeypadPress = (digit: string) => {
    if (digit === 'clear') {
      setPin('');
    } else if (digit === 'back') {
      setPin((prev) => prev.slice(0, -1));
    } else if (pin.length < 12) {
      setPin((prev) => prev + digit);
    }
  };

  const progressPercent = Math.max(0, Math.min(100, (countdownMs / (refreshSeconds * 1000)) * 100));
  const countdownSec = Math.max(0, Math.ceil(countdownMs / 1000));

  return (
    <div
      dir="rtl"
      className="terminal-kiosk-root"
      style={{
        minHeight: '100vh',
        background: 'radial-gradient(circle at top right, #1e293b 0%, #0f172a 55%, #020617 100%)',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        position: 'relative',
        overflow: 'hidden'
      }}
    >
      <style>{`
        .terminal-kiosk-root, .terminal-kiosk-root * {
          -webkit-user-select: none !important;
          user-select: none !important;
          -webkit-touch-callout: none !important;
        }
        .terminal-kiosk-root input {
          -webkit-user-select: text !important;
          user-select: text !important;
        }
        .terminal-kiosk-root canvas {
          pointer-events: none !important;
          -webkit-user-drag: none !important;
        }
        @media print {
          .terminal-kiosk-root {
            display: none !important;
            visibility: hidden !important;
          }
        }
        @keyframes pulseGlow {
          0%, 100% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.35); }
          50% { box-shadow: 0 0 0 12px rgba(16, 185, 129, 0); }
        }
      `}</style>

      {/* Auto-Blur Privacy Curtain when window loses focus or tab hidden */}
      {authorized && isBlurred && (
        <div
          onClick={() => setIsBlurred(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(2, 6, 23, 0.92)',
            backdropFilter: 'blur(26px)',
            WebkitBackdropFilter: 'blur(26px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '1rem',
            padding: '2rem',
            textAlign: 'center'
          }}
        >
          <div
            style={{
              width: 72,
              height: 72,
              borderRadius: '50%',
              background: 'rgba(245, 158, 11, 0.16)',
              border: '2px solid #f59e0b',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '2rem'
            }}
          >
            🛡️
          </div>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 800, color: '#fef3c7' }}>
            تم إخفاء رمز QR تلقائياً للحماية
          </h2>
          <p style={{ color: '#cbd5e1', maxWidth: 420, fontSize: '0.95rem' }}>
            لأغراض الأمان ومنع التصوير أو مشاركة الرمز، يتم تعتيم الشاشة تلقائياً عند مغادرة النافذة.
            اضغط هنا للعودة إلى شاشة المحل وتحديث الرمز.
          </p>
        </div>
      )}

      {/* Top Header Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.75rem',
          padding: '1rem 1.5rem',
          background: 'rgba(15, 23, 42, 0.72)',
          borderBottom: '1px solid rgba(148, 163, 184, 0.18)',
          backdropFilter: 'blur(12px)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: getBranchAccent(selectedBranchId).bg,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 900,
              fontSize: '1.25rem',
              boxShadow: '0 6px 18px rgba(37, 99, 235, 0.35)'
            }}
          >
            QR
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '1.15rem', fontWeight: 800, color: '#fff' }}>
                {shopName} — شاشة الحضور والانصراف
              </span>
              <span
                style={{
                  background: getBranchAccent(selectedBranchId).pillBg,
                  border: `1px solid ${getBranchAccent(selectedBranchId).border}`,
                  color: getBranchAccent(selectedBranchId).text,
                  padding: '0.15rem 0.65rem',
                  borderRadius: 999,
                  fontSize: '0.76rem',
                  fontWeight: 800
                }}
              >
                🏢 فرع مستقل: {shopName}{activeBranchCode ? ` (${activeBranchCode})` : ''}
              </span>
            </div>
            <div style={{ fontSize: '0.8rem', color: '#94a3b8' }}>
              رمز QR خاص ومشفّر حصرياً لهذا الفرع • توقيت الأردن (Asia/Amman)
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          {branches.length > 1 && (
            <select
              value={selectedBranchId}
              onChange={(e) => handleSwitchTerminalBranch(e.target.value)}
              title="فتح شاشة QR لفرع آخر (كل فرع مستقل برمزه)"
              style={{
                background: 'rgba(30, 41, 59, 0.9)',
                color: '#f8fafc',
                border: `1px solid ${getBranchAccent(selectedBranchId).border}`,
                borderRadius: 10,
                padding: '0.45rem 0.75rem',
                fontSize: '0.84rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              {branches.map((b) => (
                <option key={b.id} value={String(b.id)}>
                  🏢 شاشة فرع: {b.name} ({b.code})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            style={{
              background: 'rgba(51, 65, 85, 0.75)',
              color: '#f8fafc',
              border: '1px solid rgba(148, 163, 184, 0.3)',
              borderRadius: 10,
              padding: '0.5rem 0.9rem',
              fontSize: '0.85rem',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            {isFullscreen ? '🗗 إنهاء ملء الشاشة' : '⛶ ملء الشاشة'}
          </button>

          {authorized && (
            <button
              type="button"
              onClick={handleManualLock}
              style={{
                background: 'rgba(220, 38, 38, 0.18)',
                color: '#fca5a5',
                border: '1px solid rgba(239, 68, 68, 0.45)',
                borderRadius: 10,
                padding: '0.5rem 0.9rem',
                fontSize: '0.85rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              🔒 قفل الشاشة
            </button>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '1.5rem 1rem'
        }}
      >
        {checkingSession ? (
          <div style={{ textAlign: 'center', color: '#cbd5e1' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700 }}>جاري التحقق من تفويض الجهاز...</div>
          </div>
        ) : !authorized ? (
          /* PIN Authorization Card */
          <div
            style={{
              width: '100%',
              maxWidth: 440,
              background: 'rgba(15, 23, 42, 0.88)',
              border: '1px solid rgba(148, 163, 184, 0.22)',
              borderRadius: 20,
              padding: '1.75rem',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.55)'
            }}
          >
            <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
              <div
                style={{
                  width: 60,
                  height: 60,
                  margin: '0 auto 0.75rem',
                  borderRadius: 16,
                  background: 'rgba(56, 189, 248, 0.14)',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '1.75rem'
                }}
              >
                🔐
              </div>
              <h1 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#fff', marginBottom: 4 }}>
                تفويض شاشة المحل (Terminal)
              </h1>
              <p style={{ fontSize: '0.85rem', color: '#94a3b8' }}>
                أدخل رمز الأمان (PIN) الخاص بالمالك لتفعيل هذا الجهاز كشاشة QR معتمدة
              </p>
            </div>

            {revokedNotice && (
              <div
                style={{
                  background: 'rgba(239, 68, 68, 0.15)',
                  border: '1px solid rgba(239, 68, 68, 0.45)',
                  color: '#fecaca',
                  padding: '0.75rem 1rem',
                  borderRadius: 12,
                  fontSize: '0.85rem',
                  fontWeight: 700,
                  marginBottom: '1rem',
                  textAlign: 'center'
                }}
              >
                ⚠️ {revokedNotice}
              </div>
            )}

            <form onSubmit={handleAuthorizeSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              {branches.length > 0 && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', color: '#cbd5e1', fontWeight: 700, marginBottom: 5 }}>
                    🏢 الفرع التابع لهذه الشاشة:
                  </label>
                  <select
                    value={selectedBranchId}
                    onChange={(e) => handleSwitchTerminalBranch(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '0.7rem 0.9rem',
                      borderRadius: 10,
                      border: '1px solid rgba(56, 189, 248, 0.45)',
                      background: 'rgba(30, 41, 59, 0.95)',
                      color: '#fff',
                      fontSize: '0.92rem',
                      fontWeight: 700,
                      outline: 'none'
                    }}
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        {b.name} ({b.code}){b.is_default ? ' ★' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', color: '#cbd5e1', fontWeight: 700, marginBottom: 5 }}>
                  اسم الشاشة / الجهاز (اختياري):
                </label>
                <input
                  type="text"
                  value={deviceLabel}
                  onChange={(e) => setDeviceLabel(e.target.value)}
                  placeholder="مثال: شاشة الكاشير الرئيسية / تابلت الاستقبال"
                  style={{
                    width: '100%',
                    padding: '0.7rem 0.9rem',
                    borderRadius: 10,
                    border: '1px solid rgba(148, 163, 184, 0.3)',
                    background: 'rgba(30, 41, 59, 0.85)',
                    color: '#fff',
                    fontSize: '0.9rem',
                    outline: 'none'
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', color: '#cbd5e1', fontWeight: 700, marginBottom: 5 }}>
                  رمز الأمان (PIN):
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="••••"
                  autoFocus
                  style={{
                    width: '100%',
                    padding: '0.85rem',
                    borderRadius: 12,
                    border: '1px solid rgba(56, 189, 248, 0.45)',
                    background: 'rgba(2, 6, 23, 0.7)',
                    color: '#fff',
                    fontSize: '1.45rem',
                    fontWeight: 800,
                    textAlign: 'center',
                    letterSpacing: '0.45rem',
                    outline: 'none'
                  }}
                />
              </div>

              {/* Touch Keypad for tablets / wall kiosks */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.5rem' }}>
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => handleKeypadPress(k)}
                    style={{
                      padding: '0.7rem',
                      borderRadius: 10,
                      border: '1px solid rgba(148, 163, 184, 0.22)',
                      background:
                        k === 'clear' || k === 'back'
                          ? 'rgba(51, 65, 85, 0.55)'
                          : 'rgba(30, 41, 59, 0.85)',
                      color: '#f8fafc',
                      fontSize: k === 'clear' ? '0.82rem' : '1.15rem',
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    {k === 'clear' ? 'مسح' : k === 'back' ? '⌫' : k}
                  </button>
                ))}
              </div>

              {authError && (
                <div
                  style={{
                    background: 'rgba(220, 38, 38, 0.18)',
                    border: '1px solid rgba(248, 113, 113, 0.45)',
                    color: '#fecaca',
                    padding: '0.65rem 0.9rem',
                    borderRadius: 10,
                    fontSize: '0.84rem',
                    fontWeight: 700,
                    textAlign: 'center'
                  }}
                >
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={authLoading}
                style={{
                  width: '100%',
                  padding: '0.85rem',
                  borderRadius: 12,
                  border: 'none',
                  background: 'linear-gradient(135deg, #0ea5e9, #2563eb)',
                  color: '#fff',
                  fontSize: '1rem',
                  fontWeight: 800,
                  cursor: authLoading ? 'wait' : 'pointer',
                  opacity: authLoading ? 0.7 : 1
                }}
              >
                {authLoading ? 'جاري التفويض...' : '✅ تفويض الجهاز وتشغيل شاشة QR'}
              </button>
            </form>
          </div>
        ) : (
          /* Authorized Live Dynamic QR Display */
          <div
            style={{
              width: '100%',
              maxWidth: 960,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))',
              gap: '1.5rem',
              alignItems: 'center'
            }}
          >
            {/* Right Column: Live Jordan Clock & Security Info */}
            <div
              style={{
                background: 'rgba(15, 23, 42, 0.78)',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                borderRadius: 22,
                padding: '1.75rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '1.2rem'
              }}
            >
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  alignSelf: 'flex-start',
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  color: '#6ee7b7',
                  padding: '0.35rem 0.85rem',
                  borderRadius: 999,
                  fontSize: '0.82rem',
                  fontWeight: 800
                }}
              >
                <span
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: '50%',
                    background: '#10b981',
                    animation: 'pulseGlow 1.8s infinite'
                  }}
                />
                الجهاز مفوّض ونشط
              </div>

              <div>
                <div style={{ fontSize: '0.88rem', color: '#94a3b8', fontWeight: 700, marginBottom: 4 }}>
                  الساعة الآن بتوقيت عمّان (الأردن)
                </div>
                <div
                  style={{
                    fontSize: 'clamp(2.2rem, 5vw, 3.25rem)',
                    fontWeight: 900,
                    color: '#fff',
                    letterSpacing: '0.03em',
                    lineHeight: 1.15
                  }}
                >
                  {formatAmmanTime12Ar(nowDate)}
                </div>
                <div style={{ fontSize: '1.05rem', color: '#38bdf8', fontWeight: 700, marginTop: 6 }}>
                  {formatAmmanFullDateAr(nowDate)}
                </div>
              </div>

              <div
                style={{
                  background: 'rgba(30, 41, 59, 0.7)',
                  border: '1px solid rgba(148, 163, 184, 0.16)',
                  borderRadius: 14,
                  padding: '1rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.5rem',
                  fontSize: '0.86rem'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <span style={{ color: '#94a3b8' }}>اسم الجهاز:</span>
                  <span style={{ fontWeight: 700, color: '#f1f5f9' }}>{deviceInfo?.device_name || 'شاشة المحل'}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <span style={{ color: '#94a3b8' }}>معرّف الجهاز:</span>
                  <span style={{ fontWeight: 700, color: '#38bdf8', direction: 'ltr' }}>
                    {deviceInfo?.device_id || '—'}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <span style={{ color: '#94a3b8' }}>دورة التجديد التلقائي:</span>
                  <span style={{ fontWeight: 700, color: '#34d399' }}>كل {refreshSeconds} ثوانٍ</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <span style={{ color: '#94a3b8' }}>صلاحية التحقق الأمنية:</span>
                  <span style={{ fontWeight: 700, color: '#fbbf24' }}>{expiresInSeconds} ثانية فقط</span>
                </div>
              </div>

              <div style={{ fontSize: '0.82rem', color: '#94a3b8', lineHeight: 1.65 }}>
                📷 يمكن للموظف المسح مباشرة من <b style={{ color: '#e2e8f0' }}>كاميرا الهاتف العادية</b> (بعد ربط جهازه مرة واحدة)
                أو من صفحة دوام الموظف لتسجيل الدخول والمغادرات والخروج تلقائياً. الرمز محمي بتوقيع HMAC-SHA256.
              </div>
            </div>

            {/* Left Column: Canvas QR Card + Progress Bar */}
            <div
              style={{
                background: 'rgba(15, 23, 42, 0.9)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                borderRadius: 24,
                padding: '1.75rem',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '1.15rem',
                boxShadow: '0 25px 60px -15px rgba(14, 165, 233, 0.25)'
              }}
            >
              <div style={{ textAlign: 'center' }}>
                <div
                  style={{
                    display: 'inline-block',
                    background: getBranchAccent(selectedBranchId).pillBg,
                    border: `1px solid ${getBranchAccent(selectedBranchId).border}`,
                    color: getBranchAccent(selectedBranchId).text,
                    padding: '0.25rem 0.85rem',
                    borderRadius: 999,
                    fontSize: '0.84rem',
                    fontWeight: 900,
                    marginBottom: 8
                  }}
                >
                  🏢 QR حصري لفرع: {shopName}{activeBranchCode ? ` (${activeBranchCode})` : ''}
                </div>
                <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#fff' }}>
                  امسح رمز الحضور والانصراف
                </div>
                <div style={{ fontSize: '0.8rem', color: '#94a3b8', marginTop: 2 }}>
                  يتجدد الرمز تلقائياً لمنع التصوير والمشاركة • تحديث #{qrSequence}
                </div>
              </div>

              {/* QR Canvas Container */}
              <div
                style={{
                  background: '#ffffff',
                  padding: '1rem',
                  borderRadius: 20,
                  boxShadow: '0 15px 35px rgba(0, 0, 0, 0.35)',
                  position: 'relative',
                  filter: isBlurred ? 'blur(24px)' : 'none',
                  transition: 'filter 0.15s ease'
                }}
              >
                <canvas
                  ref={canvasRef}
                  width={310}
                  height={310}
                  style={{
                    display: 'block',
                    width: 'min(72vw, 310px)',
                    height: 'min(72vw, 310px)',
                    borderRadius: 8
                  }}
                />
              </div>

              {/* Countdown & Animated Progress Bar */}
              <div style={{ width: '100%', maxWidth: 330 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 6,
                    fontSize: '0.85rem',
                    fontWeight: 700
                  }}
                >
                  <span style={{ color: '#cbd5e1' }}>التجديد التلقائي خلال:</span>
                  <span
                    style={{
                      color: countdownSec <= 2 ? '#fbbf24' : '#38bdf8',
                      fontSize: '1.05rem',
                      fontWeight: 900
                    }}
                  >
                    {countdownSec} ث
                  </span>
                </div>
                <div
                  style={{
                    width: '100%',
                    height: 10,
                    background: 'rgba(51, 65, 85, 0.85)',
                    borderRadius: 999,
                    overflow: 'hidden'
                  }}
                >
                  <div
                    style={{
                      width: `${progressPercent}%`,
                      height: '100%',
                      background:
                        countdownSec <= 2
                          ? 'linear-gradient(90deg, #f59e0b, #ef4444)'
                          : 'linear-gradient(90deg, #0ea5e9, #10b981)',
                      transition: 'width 0.12s linear',
                      borderRadius: 999
                    }}
                  />
                </div>
              </div>

              {tokenError && (
                <div
                  style={{
                    width: '100%',
                    background: 'rgba(245, 158, 11, 0.16)',
                    border: '1px solid rgba(245, 158, 11, 0.4)',
                    color: '#fde68a',
                    padding: '0.6rem 0.9rem',
                    borderRadius: 10,
                    fontSize: '0.82rem',
                    textAlign: 'center',
                    fontWeight: 700
                  }}
                >
                  ⚠️ {tokenError}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Footer */}
      <footer
        style={{
          padding: '0.75rem 1.5rem',
          textAlign: 'center',
          fontSize: '0.78rem',
          color: '#64748b',
          borderTop: '1px solid rgba(148, 163, 184, 0.12)'
        }}
      >
        شاشة حضور وانصراف مؤمّنة • حماية ضد النسخ والتصوير وتعتيم تلقائي عند فقدان التركيز
      </footer>
    </div>
  );
}
