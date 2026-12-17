'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ClientErpUser, setCurrentErpUser } from '@/lib/authClient';

interface AuthLoginScreenProps {
  onSuccess: (user: ClientErpUser) => void;
  expiredReason?: string;
}

type AuthScreenMode = 'login' | 'change-password';

export default function AuthLoginScreen({ onSuccess, expiredReason }: AuthLoginScreenProps) {
  const [mode, setMode] = useState<AuthScreenMode>('login');
  const [companyName, setCompanyName] = useState('نديم للحسابات');
  const [hasDefaultPassword, setHasDefaultPassword] = useState(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [autoLoginAfterChange, setAutoLoginAfterChange] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(expiredReason || '');
  const [successMessage, setSuccessMessage] = useState('');

  const redirectTimerRef = useRef<number | null>(null);

  const loadPublicInfo = useCallback(async () => {
    try {
      const r = await fetch('/api/auth/public-info', { cache: 'no-store' });
      const data = await r.json();
      if (!data?.success) return;
      if (data.company_name) setCompanyName(String(data.company_name));
      setHasDefaultPassword(Boolean(data.has_default_admin_password));
    } catch {}
  }, []);

  useEffect(() => {
    if (expiredReason) setError(expiredReason);
  }, [expiredReason]);

  useEffect(() => {
    loadPublicInfo();
    return () => {
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
      }
    };
  }, [loadPublicInfo]);

  const switchMode = (nextMode: AuthScreenMode) => {
    if (submitting) return;
    setMode(nextMode);
    setError('');
    setSuccessMessage('');
    if (nextMode === 'login') {
      setNewPassword('');
      setConfirmPassword('');
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('يرجى إدخال اسم المستخدم وكلمة المرور');
      return;
    }
    setSubmitting(true);
    setError('');
    setSuccessMessage('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          password,
          rememberMe
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.user) {
        setError(data?.error || 'اسم المستخدم أو كلمة المرور غير صحيحة');
        return;
      }
      setCurrentErpUser(data.user);
      onSuccess(data.user);
    } catch {
      setError('تعذر الاتصال بالخادم — يرجى المحاولة مرة أخرى');
    } finally {
      setSubmitting(false);
    }
  };

  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMessage('');

    if (!username.trim() || !password) {
      setError('يرجى إدخال اسم المستخدم وكلمة المرور الحالية');
      return;
    }
    if (newPassword.trim().length < 4) {
      setError('كلمة المرور الجديدة يجب أن تكون 4 أحرف أو أرقام على الأقل (بدون مسافات فارغة)');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('تأكيد كلمة المرور الجديدة غير مطابق');
      return;
    }
    if (newPassword === password) {
      setError('يرجى اختيار كلمة مرور جديدة مختلفة عن كلمة المرور الحالية');
      return;
    }

    setSubmitting(true);
    let keepSubmitting = false;
    try {
      const res = await fetch('/api/auth/change-password-on-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          currentPassword: password,
          newPassword,
          rememberMe,
          autoLogin: autoLoginAfterChange
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setError(data?.error || 'تعذر تغيير كلمة المرور — يرجى التأكد من البيانات');
        return;
      }

      setPassword('');
      setNewPassword('');
      setConfirmPassword('');

      if (data.loggedIn && data.user) {
        keepSubmitting = true;
        setSuccessMessage('تم تغيير كلمة المرور بنجاح — جاري الدخول إلى البرنامج...');
        setCurrentErpUser(data.user);
        redirectTimerRef.current = window.setTimeout(() => {
          onSuccess(data.user);
        }, 750);
      } else {
        await loadPublicInfo();
        setMode('login');
        setSuccessMessage(
          data?.message || 'تم تغيير كلمة المرور بنجاح — يمكنك الآن تسجيل الدخول بكلمة المرور الجديدة'
        );
      }
    } catch {
      setError('تعذر الاتصال بالخادم — يرجى المحاولة مرة أخرى');
    } finally {
      if (!keepSubmitting) setSubmitting(false);
    }
  };

  const inputBaseStyle: React.CSSProperties = {
    width: '100%',
    height: 44,
    borderRadius: 10,
    border: '1.5px solid #cbd5e1',
    padding: '0 0.9rem',
    fontSize: '0.95rem',
    fontWeight: 700,
    color: '#0f172a',
    background: '#f8fafc',
    outline: 'none'
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '0.83rem',
    fontWeight: 800,
    color: '#334155',
    marginBottom: 6
  };

  const toggleShowBtnStyle: React.CSSProperties = {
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
  };

  return (
    <div
      dir="rtl"
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.25rem',
        background:
          'radial-gradient(circle at 20% 20%, rgba(37, 99, 235, 0.14), transparent 42%), radial-gradient(circle at 80% 80%, rgba(16, 185, 129, 0.12), transparent 45%), linear-gradient(135deg, #0f172a 0%, #1e293b 52%, #0f2942 100%)'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 450,
          background: '#ffffff',
          borderRadius: 20,
          boxShadow: '0 25px 60px rgba(15, 23, 42, 0.45)',
          overflow: 'hidden',
          border: '1px solid rgba(255,255,255,0.16)'
        }}
      >
        {/* Top Hero Banner */}
        <div
          style={{
            background:
              mode === 'change-password'
                ? 'linear-gradient(135deg, #0f766e 0%, #0284c7 60%, #1d4ed8 100%)'
                : 'linear-gradient(135deg, #1e3a8a 0%, #2563eb 60%, #0284c7 100%)',
            padding: '1.65rem 1.5rem 1.35rem',
            textAlign: 'center',
            color: '#ffffff',
            transition: 'background 0.25s ease'
          }}
        >
          <div
            style={{
              width: 58,
              height: 58,
              borderRadius: 16,
              background: 'rgba(255, 255, 255, 0.16)',
              border: '1.5px solid rgba(255, 255, 255, 0.28)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '1.75rem',
              marginBottom: '0.65rem',
              backdropFilter: 'blur(6px)'
            }}
          >
            {mode === 'change-password' ? '🔑' : '🔐'}
          </div>
          <h1 style={{ margin: 0, fontSize: '1.38rem', fontWeight: 900, letterSpacing: '-0.01em' }}>
            {companyName}
          </h1>
          <p style={{ margin: '0.32rem 0 0', fontSize: '0.83rem', opacity: 0.92, fontWeight: 600 }}>
            {mode === 'change-password'
              ? 'تغيير كلمة مرور المستخدم مباشرة عند تسجيل الدخول'
              : 'نظام دفتر اليومية والحسابات وتفويض الصلاحيات'}
          </p>
        </div>

        {/* Mode Switcher Tabs */}
        <div style={{ padding: '1rem 1.5rem 0' }}>
          <div
            role="tablist"
            aria-label="خيارات شاشة الدخول"
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '0.35rem',
              background: '#f1f5f9',
              padding: '0.3rem',
              borderRadius: 12,
              border: '1px solid #e2e8f0'
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => switchMode('login')}
              disabled={submitting}
              style={{
                height: 38,
                borderRadius: 9,
                border: 'none',
                background: mode === 'login' ? '#ffffff' : 'transparent',
                color: mode === 'login' ? '#1d4ed8' : '#64748b',
                fontSize: '0.84rem',
                fontWeight: 800,
                cursor: submitting ? 'not-allowed' : 'pointer',
                boxShadow: mode === 'login' ? '0 2px 8px rgba(15, 23, 42, 0.08)' : 'none',
                transition: 'all 0.15s ease'
              }}
            >
              🔓 تسجيل الدخول
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'change-password'}
              onClick={() => switchMode('change-password')}
              disabled={submitting}
              style={{
                height: 38,
                borderRadius: 9,
                border: 'none',
                background: mode === 'change-password' ? '#ffffff' : 'transparent',
                color: mode === 'change-password' ? '#0f766e' : '#64748b',
                fontSize: '0.84rem',
                fontWeight: 800,
                cursor: submitting ? 'not-allowed' : 'pointer',
                boxShadow: mode === 'change-password' ? '0 2px 8px rgba(15, 23, 42, 0.08)' : 'none',
                transition: 'all 0.15s ease'
              }}
            >
              🔑 تغيير كلمة المرور
            </button>
          </div>
        </div>

        {/* Form Body */}
        <form
          onSubmit={mode === 'login' ? handleLoginSubmit : handleChangePasswordSubmit}
          style={{ padding: '1.15rem 1.5rem 1.25rem' }}
        >
          {error && (
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                color: '#b91c1c',
                borderRadius: 10,
                padding: '0.7rem 0.9rem',
                fontSize: '0.83rem',
                fontWeight: 700,
                marginBottom: '0.95rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem'
              }}
            >
              <span>⚠️</span>
              <span>{error}</span>
            </div>
          )}

          {successMessage && (
            <div
              style={{
                background: '#ecfdf5',
                border: '1px solid #a7f3d0',
                color: '#065f46',
                borderRadius: 10,
                padding: '0.7rem 0.9rem',
                fontSize: '0.83rem',
                fontWeight: 700,
                marginBottom: '0.95rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem'
              }}
            >
              <span>✅</span>
              <span>{successMessage}</span>
            </div>
          )}

          {hasDefaultPassword && mode === 'login' && (
            <div
              style={{
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                color: '#1e40af',
                borderRadius: 10,
                padding: '0.7rem 0.9rem',
                fontSize: '0.79rem',
                fontWeight: 700,
                marginBottom: '0.95rem',
                lineHeight: 1.55
              }}
            >
              💡 <b>الدخول لأول مرة (حساب المالك):</b>
              <br />
              اسم المستخدم: <code style={{ background: '#dbeafe', padding: '1px 6px', borderRadius: 4 }}>admin</code> • كلمة المرور:{' '}
              <code style={{ background: '#dbeafe', padding: '1px 6px', borderRadius: 4 }}>1234</code>
              <div style={{ fontSize: '0.73rem', color: '#475569', marginTop: 2 }}>
                يمكنك تغيير كلمة المرور الافتراضية مباشرة من تبويب «تغيير كلمة المرور» أعلاه.
              </div>
            </div>
          )}

          {mode === 'change-password' && (
            <div
              style={{
                background: '#f0fdfa',
                border: '1px solid #99f6e4',
                color: '#115e59',
                borderRadius: 10,
                padding: '0.65rem 0.85rem',
                fontSize: '0.78rem',
                fontWeight: 700,
                marginBottom: '0.95rem',
                lineHeight: 1.5
              }}
            >
              🛡️ يمكن لأي مستخدم تغيير كلمة مرور حسابه من هنا بإدخال اسم المستخدم وكلمة المرور الحالية ثم اختيار كلمة مرور جديدة.
            </div>
          )}

          {/* Username Field (Shared across both modes) */}
          <div style={{ marginBottom: '0.9rem' }}>
            <label htmlFor="erpLoginUsername" style={labelStyle}>
              👤 اسم المستخدم
            </label>
            <input
              id="erpLoginUsername"
              type="text"
              autoComplete="username"
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="أدخل اسم المستخدم..."
              style={inputBaseStyle}
            />
          </div>

          {/* Password / Current Password Field */}
          <div style={{ marginBottom: '0.85rem' }}>
            <label htmlFor="erpLoginPassword" style={labelStyle}>
              {mode === 'change-password' ? '🔒 كلمة المرور الحالية' : '🔑 كلمة المرور'}
            </label>
            <div style={{ position: 'relative' }}>
              <input
                id="erpLoginPassword"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'change-password' ? 'أدخل كلمة المرور الحالية...' : 'أدخل كلمة المرور...'}
                style={{ ...inputBaseStyle, padding: '0 0.9rem 0 3.2rem' }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                style={toggleShowBtnStyle}
              >
                {showPassword ? 'إخفاء' : 'إظهار'}
              </button>
            </div>
          </div>

          {/* Change Password Additional Fields */}
          {mode === 'change-password' && (
            <>
              <div style={{ marginBottom: '0.85rem' }}>
                <label htmlFor="erpNewPassword" style={labelStyle}>
                  🔑 كلمة المرور الجديدة
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    id="erpNewPassword"
                    type={showNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="4 أحرف أو أرقام على الأقل..."
                    minLength={4}
                    style={{ ...inputBaseStyle, padding: '0 0.9rem 0 3.2rem' }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((v) => !v)}
                    aria-label={showNewPassword ? 'إخفاء كلمة المرور الجديدة' : 'إظهار كلمة المرور الجديدة'}
                    style={toggleShowBtnStyle}
                  >
                    {showNewPassword ? 'إخفاء' : 'إظهار'}
                  </button>
                </div>
              </div>

              <div style={{ marginBottom: '0.9rem' }}>
                <label htmlFor="erpConfirmNewPassword" style={labelStyle}>
                  ✅ تأكيد كلمة المرور الجديدة
                </label>
                <input
                  id="erpConfirmNewPassword"
                  type={showNewPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="أعد إدخال كلمة المرور الجديدة..."
                  minLength={4}
                  style={inputBaseStyle}
                />
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.81rem',
                  fontWeight: 700,
                  color: '#0f766e',
                  marginBottom: autoLoginAfterChange ? '0.55rem' : '1.05rem',
                  cursor: 'pointer',
                  userSelect: 'none'
                }}
              >
                <input
                  type="checkbox"
                  checked={autoLoginAfterChange}
                  onChange={(e) => setAutoLoginAfterChange(e.target.checked)}
                  style={{ width: 16, height: 16, accentColor: '#0f766e' }}
                />
                الدخول إلى البرنامج مباشرة بعد تغيير كلمة المرور
              </label>
            </>
          )}

          {/* Remember Me Checkbox */}
          {(mode === 'login' || autoLoginAfterChange) && (
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                fontSize: '0.81rem',
                fontWeight: 700,
                color: '#475569',
                marginBottom: '1.1rem',
                cursor: 'pointer',
                userSelect: 'none'
              }}
            >
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                style={{ width: 16, height: 16, accentColor: mode === 'change-password' ? '#0f766e' : '#2563eb' }}
              />
              تذكر تسجيل الدخول على هذا الجهاز (30 يوماً)
            </label>
          )}

          {/* Primary Submit Button */}
          <button
            type="submit"
            disabled={submitting}
            style={{
              width: '100%',
              height: 46,
              borderRadius: 12,
              border: 'none',
              background: submitting
                ? '#94a3b8'
                : mode === 'change-password'
                  ? 'linear-gradient(135deg, #0f766e 0%, #0284c7 100%)'
                  : 'linear-gradient(135deg, #1d4ed8 0%, #2563eb 100%)',
              color: '#ffffff',
              fontSize: '0.97rem',
              fontWeight: 800,
              cursor: submitting ? 'wait' : 'pointer',
              boxShadow:
                mode === 'change-password'
                  ? '0 10px 22px rgba(15, 118, 110, 0.25)'
                  : '0 10px 22px rgba(37, 99, 235, 0.28)',
              transition: 'transform 0.1s ease'
            }}
          >
            {submitting
              ? mode === 'change-password'
                ? 'جاري تحديث كلمة المرور...'
                : 'جاري التحقق والدخول...'
              : mode === 'change-password'
                ? autoLoginAfterChange
                  ? '🔐 تغيير كلمة المرور والدخول إلى البرنامج'
                  : '💾 حفظ كلمة المرور الجديدة'
                : '🔓 تسجيل الدخول إلى البرنامج'}
          </button>

          {/* Secondary Quick Switch Button */}
          <button
            type="button"
            onClick={() => switchMode(mode === 'login' ? 'change-password' : 'login')}
            disabled={submitting}
            style={{
              width: '100%',
              marginTop: '0.65rem',
              height: 38,
              borderRadius: 10,
              border: '1px solid #cbd5e1',
              background: '#f8fafc',
              color: mode === 'login' ? '#0f766e' : '#334155',
              fontSize: '0.82rem',
              fontWeight: 800,
              cursor: submitting ? 'not-allowed' : 'pointer'
            }}
          >
            {mode === 'login'
              ? '🔑 هل تريد تغيير كلمة مرور حسابك عند الدخول؟'
              : '↩️ العودة إلى شاشة تسجيل الدخول'}
          </button>
        </form>

        {/* Independent QR Portals Footer */}
        <div
          style={{
            background: '#f8fafc',
            borderTop: '1px solid #e2e8f0',
            padding: '0.85rem 1.5rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.5rem'
          }}
        >
          <span style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 700 }}>
            بوابات الدوام المستقلة:
          </span>
          <div style={{ display: 'flex', gap: '0.45rem' }}>
            <a
              href="/terminal"
              style={{
                textDecoration: 'none',
                fontSize: '0.76rem',
                fontWeight: 800,
                color: '#1d4ed8',
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                padding: '4px 10px',
                borderRadius: 8
              }}
            >
              🖥️ شاشة QR المحل
            </a>
            <a
              href="/employee/attendance"
              style={{
                textDecoration: 'none',
                fontSize: '0.76rem',
                fontWeight: 800,
                color: '#047857',
                background: '#ecfdf5',
                border: '1px solid #a7f3d0',
                padding: '4px 10px',
                borderRadius: 8
              }}
            >
              📱 دوام الموظف
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
