'use client';

import React, { useEffect, useState } from 'react';
import { ClientErpUser, setCurrentErpUser } from '@/lib/authClient';

interface AuthLoginScreenProps {
  onSuccess: (user: ClientErpUser) => void;
  expiredReason?: string;
}

export default function AuthLoginScreen({ onSuccess, expiredReason }: AuthLoginScreenProps) {
  const [companyName, setCompanyName] = useState('نديم للحسابات');
  const [hasDefaultPassword, setHasDefaultPassword] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(expiredReason || '');

  useEffect(() => {
    if (expiredReason) setError(expiredReason);
  }, [expiredReason]);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/public-info', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (!active || !data?.success) return;
        if (data.company_name) setCompanyName(String(data.company_name));
        setHasDefaultPassword(Boolean(data.has_default_admin_password));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('يرجى إدخال اسم المستخدم وكلمة المرور');
      return;
    }
    setSubmitting(true);
    setError('');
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
          maxWidth: 440,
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
            background: 'linear-gradient(135deg, #1e3a8a 0%, #2563eb 60%, #0284c7 100%)',
            padding: '1.75rem 1.5rem 1.5rem',
            textAlign: 'center',
            color: '#ffffff'
          }}
        >
          <div
            style={{
              width: 60,
              height: 60,
              borderRadius: 16,
              background: 'rgba(255, 255, 255, 0.16)',
              border: '1.5px solid rgba(255, 255, 255, 0.28)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '1.8rem',
              marginBottom: '0.75rem',
              backdropFilter: 'blur(6px)'
            }}
          >
            🔐
          </div>
          <h1 style={{ margin: 0, fontSize: '1.4rem', fontWeight: 900, letterSpacing: '-0.01em' }}>
            {companyName}
          </h1>
          <p style={{ margin: '0.35rem 0 0', fontSize: '0.84rem', opacity: 0.9, fontWeight: 600 }}>
            نظام دفتر اليومية والحسابات وتفويض الصلاحيات
          </p>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} style={{ padding: '1.5rem 1.5rem 1.25rem' }}>
          {error && (
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                color: '#b91c1c',
                borderRadius: 10,
                padding: '0.7rem 0.9rem',
                fontSize: '0.84rem',
                fontWeight: 700,
                marginBottom: '1rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem'
              }}
            >
              <span>⚠️</span>
              <span>{error}</span>
            </div>
          )}

          {hasDefaultPassword && (
            <div
              style={{
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                color: '#1e40af',
                borderRadius: 10,
                padding: '0.7rem 0.9rem',
                fontSize: '0.79rem',
                fontWeight: 700,
                marginBottom: '1rem',
                lineHeight: 1.55
              }}
            >
              💡 <b>الدخول لأول مرة (حساب المالك):</b>
              <br />
              اسم المستخدم: <code style={{ background: '#dbeafe', padding: '1px 6px', borderRadius: 4 }}>admin</code> • كلمة المرور:{' '}
              <code style={{ background: '#dbeafe', padding: '1px 6px', borderRadius: 4 }}>1234</code>
              <div style={{ fontSize: '0.73rem', color: '#475569', marginTop: 2 }}>
                يُرجى تغيير كلمة المرور الافتراضية فور الدخول من قائمة المستخدمين والصلاحيات.
              </div>
            </div>
          )}

          <div style={{ marginBottom: '0.95rem' }}>
            <label
              htmlFor="erpLoginUsername"
              style={{
                display: 'block',
                fontSize: '0.83rem',
                fontWeight: 800,
                color: '#334155',
                marginBottom: 6
              }}
            >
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
              style={{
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
              }}
            />
          </div>

          <div style={{ marginBottom: '0.85rem' }}>
            <label
              htmlFor="erpLoginPassword"
              style={{
                display: 'block',
                fontSize: '0.83rem',
                fontWeight: 800,
                color: '#334155',
                marginBottom: 6
              }}
            >
              🔑 كلمة المرور
            </label>
            <div style={{ position: 'relative' }}>
              <input
                id="erpLoginPassword"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="أدخل كلمة المرور..."
                style={{
                  width: '100%',
                  height: 44,
                  borderRadius: 10,
                  border: '1.5px solid #cbd5e1',
                  padding: '0 0.9rem 0 3rem',
                  fontSize: '0.95rem',
                  fontWeight: 700,
                  color: '#0f172a',
                  background: '#f8fafc',
                  outline: 'none'
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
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
                {showPassword ? 'إخفاء' : 'إظهار'}
              </button>
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              fontSize: '0.82rem',
              fontWeight: 700,
              color: '#475569',
              marginBottom: '1.15rem',
              cursor: 'pointer',
              userSelect: 'none'
            }}
          >
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              style={{ width: 16, height: 16, accentColor: '#2563eb' }}
            />
            تذكر تسجيل الدخول على هذا الجهاز (30 يوماً)
          </label>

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
                : 'linear-gradient(135deg, #1d4ed8 0%, #2563eb 100%)',
              color: '#ffffff',
              fontSize: '1rem',
              fontWeight: 800,
              cursor: submitting ? 'wait' : 'pointer',
              boxShadow: '0 10px 22px rgba(37, 99, 235, 0.28)',
              transition: 'transform 0.1s ease'
            }}
          >
            {submitting ? 'جاري التحقق والدخول...' : '🔓 تسجيل الدخول إلى البرنامج'}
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
