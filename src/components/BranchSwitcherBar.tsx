'use client';

import React, { useEffect, useState } from 'react';
import {
  BRANCH_CHANGED_EVENT,
  BRANCH_LIST_UPDATED_EVENT,
  BranchRecord,
  getActiveBranchId,
  getBranchesList,
  loadBranchesFromServer,
  switchActiveBranch
} from '@/lib/branchClient';
import {
  AUTH_CHANGED_EVENT,
  canAccessPage,
  canPerformAction,
  ClientErpUser,
  getCurrentErpUser,
  logoutErpUser,
  setCurrentErpUser
} from '@/lib/authClient';
import { getRoleTemplate } from '@/lib/authPermissions';

export default function BranchSwitcherBar() {
  const [branches, setBranches] = useState<BranchRecord[]>(() => getBranchesList());
  const [activeId, setActiveId] = useState<number | null>(() => getActiveBranchId());
  const [authUser, setAuthUser] = useState<ClientErpUser | null>(() => getCurrentErpUser());

  // Change own password modal
  const [pwdOpen, setPwdOpen] = useState(false);
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [showOwnPwds, setShowOwnPwds] = useState(false);
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdError, setPwdError] = useState('');

  useEffect(() => {
    loadBranchesFromServer(false).then((list) => {
      setBranches(list);
      setActiveId(getActiveBranchId());
    });

    const handleListUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (Array.isArray(detail?.branches)) {
        setBranches(detail.branches);
      } else {
        setBranches(getBranchesList());
      }
      setActiveId(getActiveBranchId());
    };

    const handleBranchChanged = () => {
      setActiveId(getActiveBranchId());
      setBranches(getBranchesList());
    };

    const handleAuthChanged = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      setAuthUser(detail?.user ?? getCurrentErpUser());
    };

    window.addEventListener(BRANCH_LIST_UPDATED_EVENT, handleListUpdate);
    window.addEventListener(BRANCH_CHANGED_EVENT, handleBranchChanged);
    window.addEventListener(AUTH_CHANGED_EVENT, handleAuthChanged);
    return () => {
      window.removeEventListener(BRANCH_LIST_UPDATED_EVENT, handleListUpdate);
      window.removeEventListener(BRANCH_CHANGED_EVENT, handleBranchChanged);
      window.removeEventListener(AUTH_CHANGED_EVENT, handleAuthChanged);
    };
  }, []);

  const activeBranches = branches.filter((b) => b.is_active);
  const currentBranch =
    activeBranches.find((b) => Number(b.id) === Number(activeId)) ||
    activeBranches[0] ||
    branches[0] ||
    null;

  const canSwitchBranches =
    (!authUser || authUser.role === 'owner' || canPerformAction('can_switch_branches', authUser)) &&
    activeBranches.length > 1;
  const canOpenSettings = !authUser || canAccessPage('settings', authUser);
  const canManageUsers = Boolean(authUser && (authUser.role === 'owner' || canPerformAction('can_manage_users', authUser)));
  const isReadOnly = Boolean(authUser && authUser.role !== 'owner' && !canPerformAction('can_create_edit', authUser));
  const roleMeta = authUser ? getRoleTemplate(authUser.role) : null;

  const openBranchesManager = () => {
    if (typeof (window as any).switchTab === 'function') {
      (window as any).switchTab('settings');
    }
    setTimeout(() => {
      const btn = document.querySelector('.settings-nav-btn[data-sec="sec_branches"]') as HTMLElement | null;
      if (typeof (window as any).showSettingsSection === 'function') {
        (window as any).showSettingsSection('sec_branches', btn);
      }
    }, 30);
  };

  const openUsersPermissions = () => {
    if (typeof (window as any).switchTab === 'function') {
      (window as any).switchTab('settings');
    }
    setTimeout(() => {
      const btn = document.querySelector('.settings-nav-btn[data-sec="sec_users_permissions"]') as HTMLElement | null;
      if (typeof (window as any).showSettingsSection === 'function') {
        (window as any).showSettingsSection('sec_users_permissions', btn);
      }
    }, 30);
  };

  const handleChangeOwnPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdError('');
    if (newPwd.trim().length < 4) {
      setPwdError('كلمة المرور الجديدة يجب أن تكون 4 أحرف أو أرقام على الأقل (بدون مسافات فارغة)');
      return;
    }
    if (newPwd === currentPwd) {
      setPwdError('يرجى اختيار كلمة مرور جديدة مختلفة عن كلمة المرور الحالية');
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdError('تأكيد كلمة المرور غير مطابق');
      return;
    }
    setPwdSaving(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: currentPwd, newPassword: newPwd })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setPwdError(data?.error || 'تعذر تغيير كلمة المرور');
        return;
      }
      if (data.user) {
        setCurrentErpUser(data.user);
      }
      setPwdOpen(false);
      setCurrentPwd('');
      setNewPwd('');
      setConfirmPwd('');
      if (typeof (window as any).showToast === 'function') {
        (window as any).showToast('✅ تم تغيير كلمة المرور بنجاح');
      }
    } catch {
      setPwdError('تعذر الاتصال بالخادم');
    } finally {
      setPwdSaving(false);
    }
  };

  return (
    <>
      <div
        className="erp-branch-switcher-bar no-print"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.6rem',
          flexWrap: 'wrap',
          background: 'linear-gradient(90deg, #eff6ff 0%, #f8fafc 100%)',
          border: '1px solid #bfdbfe',
          borderRadius: '10px',
          padding: '0.45rem 0.75rem',
          marginTop: '0.45rem',
          marginBottom: '0.35rem'
        }}
      >
        {/* Right side: Branch selector */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              fontSize: '0.8rem',
              fontWeight: 800,
              color: '#1e3a8a',
              background: '#dbeafe',
              padding: '0.25rem 0.6rem',
              borderRadius: '999px'
            }}
          >
            🏢 الفرع النشط:
          </span>

          {canSwitchBranches ? (
            <select
              id="globalBranchSelector"
              aria-label="تبديل الفرع النشط"
              value={currentBranch ? String(currentBranch.id) : ''}
              onChange={(e) => {
                const nextId = parseInt(e.target.value, 10);
                if (Number.isInteger(nextId) && nextId > 0) {
                  switchActiveBranch(nextId);
                }
              }}
              style={{
                height: '32px',
                minWidth: '185px',
                padding: '0 0.65rem',
                borderRadius: '8px',
                border: '1.5px solid #3b82f6',
                background: '#ffffff',
                color: '#0f172a',
                fontWeight: 800,
                fontSize: '0.85rem',
                cursor: 'pointer'
              }}
            >
              {activeBranches.length === 0 ? (
                <option value="">جاري تحميل الفروع...</option>
              ) : (
                activeBranches.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name} ({b.code}){b.is_default ? ' ★' : ''}
                  </option>
                ))
              )}
            </select>
          ) : (
            <span
              style={{
                height: '30px',
                display: 'inline-flex',
                alignItems: 'center',
                padding: '0 0.75rem',
                borderRadius: '8px',
                border: '1px solid #bfdbfe',
                background: '#ffffff',
                color: '#0f172a',
                fontWeight: 800,
                fontSize: '0.84rem'
              }}
            >
              {currentBranch ? `${currentBranch.name} (${currentBranch.code})` : 'الفرع الرئيسي'}
            </span>
          )}

          {canSwitchBranches && activeBranches.length <= 6 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', flexWrap: 'wrap' }}>
              {activeBranches.map((b) => {
                const isSelected = currentBranch && Number(b.id) === Number(currentBranch.id);
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      if (!isSelected) switchActiveBranch(b.id);
                    }}
                    style={{
                      height: '28px',
                      padding: '0 0.6rem',
                      borderRadius: '999px',
                      border: isSelected ? '1.5px solid #1d4ed8' : '1px solid #cbd5e1',
                      background: isSelected ? '#1d4ed8' : '#ffffff',
                      color: isSelected ? '#ffffff' : '#334155',
                      fontSize: '0.76rem',
                      fontWeight: 800,
                      cursor: isSelected ? 'default' : 'pointer',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    {b.name}
                  </button>
                );
              })}
            </div>
          )}

          {canOpenSettings && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={openBranchesManager}
              style={{
                height: '29px',
                padding: '0 0.6rem',
                fontSize: '0.76rem',
                fontWeight: 800,
                background: '#ffffff',
                borderColor: '#93c5fd',
                color: '#1d4ed8'
              }}
            >
              ⚙️ الفروع ({branches.length})
            </button>
          )}
        </div>

        {/* Left side: Active User Badge & Auth Actions */}
        {authUser && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: '999px',
                padding: '0.2rem 0.7rem',
                fontSize: '0.78rem',
                fontWeight: 800,
                color: '#0f172a'
              }}
            >
              <span>{roleMeta?.icon || '👤'}</span>
              <span>{authUser.full_name}</span>
              <span
                style={{
                  background: roleMeta?.bg || '#f1f5f9',
                  color: roleMeta?.color || '#334155',
                  padding: '1px 7px',
                  borderRadius: '999px',
                  fontSize: '0.7rem',
                  fontWeight: 800
                }}
              >
                {roleMeta?.label || 'مستخدم'}
              </span>
              {isReadOnly && (
                <span
                  style={{
                    background: '#fef3c7',
                    color: '#92400e',
                    padding: '1px 6px',
                    borderRadius: '999px',
                    fontSize: '0.68rem',
                    fontWeight: 800
                  }}
                >
                  👁️ عرض فقط
                </span>
              )}
            </div>

            {canManageUsers && (
              <button
                type="button"
                onClick={openUsersPermissions}
                style={{
                  height: '29px',
                  padding: '0 0.6rem',
                  borderRadius: '8px',
                  border: '1px solid #c4b5fd',
                  background: '#f5f3ff',
                  color: '#6d28d9',
                  fontSize: '0.76rem',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
                title="إدارة المستخدمين وتفويض الصلاحيات"
              >
                🔐 الصلاحيات
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setPwdError('');
                setCurrentPwd('');
                setNewPwd('');
                setConfirmPwd('');
                setPwdOpen(true);
              }}
              style={{
                height: '29px',
                padding: '0 0.55rem',
                borderRadius: '8px',
                border: authUser.is_default_password ? '1.5px solid #f59e0b' : '1px solid #cbd5e1',
                background: authUser.is_default_password ? '#fffbeb' : '#ffffff',
                color: authUser.is_default_password ? '#b45309' : '#334155',
                fontSize: '0.75rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
              title="تغيير كلمة المرور الخاصة بحسابي"
            >
              🔑 كلمة المرور
            </button>

            <button
              type="button"
              onClick={() => {
                if (window.confirm('هل تريد تسجيل الخروج من البرنامج؟')) {
                  logoutErpUser();
                }
              }}
              style={{
                height: '29px',
                padding: '0 0.65rem',
                borderRadius: '8px',
                border: '1px solid #fca5a5',
                background: '#fef2f2',
                color: '#b91c1c',
                fontSize: '0.76rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              🚪 خروج
            </button>
          </div>
        )}
      </div>

      {/* Change Own Password Modal */}
      {pwdOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10000,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
            backdropFilter: 'blur(3px)'
          }}
        >
          <form
            onSubmit={handleChangeOwnPassword}
            style={{
              width: '100%',
              maxWidth: 420,
              background: '#ffffff',
              borderRadius: 16,
              padding: '1.25rem',
              boxShadow: '0 25px 50px rgba(15, 23, 42, 0.35)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.8rem'
            }}
          >
            <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: 900, color: '#1e3a8a' }}>
              🔑 تغيير كلمة المرور لحسابي ({authUser?.full_name})
            </h4>

            {pwdError && (
              <div
                style={{
                  background: '#fef2f2',
                  border: '1px solid #fca5a5',
                  color: '#b91c1c',
                  borderRadius: 8,
                  padding: '0.55rem 0.75rem',
                  fontSize: '0.8rem',
                  fontWeight: 700
                }}
              >
                ⚠️ {pwdError}
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#334155', marginBottom: 4 }}>
                كلمة المرور الحالية:
              </label>
              <input
                type={showOwnPwds ? 'text' : 'password'}
                className="form-input"
                value={currentPwd}
                onChange={(e) => setCurrentPwd(e.target.value)}
                required
                autoFocus
                style={{ direction: 'ltr', textAlign: 'left', fontWeight: 700 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#334155', marginBottom: 4 }}>
                كلمة المرور الجديدة (4 أحرف أو أرقام فأكثر):
              </label>
              <input
                type={showOwnPwds ? 'text' : 'password'}
                className="form-input"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                required
                minLength={4}
                style={{ direction: 'ltr', textAlign: 'left', fontWeight: 700 }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#334155', marginBottom: 4 }}>
                تأكيد كلمة المرور الجديدة:
              </label>
              <input
                type={showOwnPwds ? 'text' : 'password'}
                className="form-input"
                value={confirmPwd}
                onChange={(e) => setConfirmPwd(e.target.value)}
                required
                minLength={4}
                style={{ direction: 'ltr', textAlign: 'left', fontWeight: 700 }}
              />
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', fontWeight: 700, color: '#475569', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showOwnPwds}
                onChange={(e) => setShowOwnPwds(e.target.checked)}
              />
              إظهار كلمات المرور
            </label>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setPwdOpen(false)}
                disabled={pwdSaving}
              >
                إلغاء
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={pwdSaving} style={{ fontWeight: 800 }}>
                {pwdSaving ? 'جاري الحفظ...' : '💾 حفظ كلمة المرور'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
