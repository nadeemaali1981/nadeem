'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  ALL_ERP_ACTIONS,
  ALL_ERP_PAGE_KEYS,
  ALL_ERP_PAGES,
  ErpActionPermissions,
  ErpPageKey,
  ErpPermissions,
  ErpRoleKey,
  getRoleTemplate,
  ROLE_TEMPLATES
} from '@/lib/authPermissions';
import {
  AUTH_CHANGED_EVENT,
  canPerformAction,
  ClientErpUser,
  getCurrentErpUser,
  setCurrentErpUser
} from '@/lib/authClient';
import { formatAmmanDateTimeAr } from '@/lib/ammanTime';

interface LinkedEmployeeOption {
  id: number;
  employee_id: string;
  name: string;
  job_title: string;
  branch_id: number;
  branch_name: string;
}

interface BranchOption {
  id: number;
  code: string;
  name: string;
  is_active: boolean;
  is_default: boolean;
}

function notifyToast(msg: string) {
  if (typeof window !== 'undefined' && typeof (window as any).showToast === 'function') {
    (window as any).showToast(msg);
  }
}

function generateEasyPassword(): string {
  const digits = '23456789';
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let out = '';
  for (let i = 0; i < 2; i++) out += letters[Math.floor(Math.random() * letters.length)];
  for (let i = 0; i < 4; i++) out += digits[Math.floor(Math.random() * digits.length)];
  return out;
}

const DEFAULT_NEW_PERMISSIONS: ErpPermissions = {
  ...getRoleTemplate('cashier').permissions,
  pages: [...getRoleTemplate('cashier').permissions.pages],
  actions: { ...getRoleTemplate('cashier').permissions.actions },
  all_branches: true,
  allowed_branch_ids: []
};

export default function UsersPermissionsPanel() {
  const [users, setUsers] = useState<ClientErpUser[]>([]);
  const [employees, setEmployees] = useState<LinkedEmployeeOption[]>([]);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Add / Edit User Modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<ClientErpUser | null>(null);
  const [formFullName, setFormFullName] = useState('');
  const [formUsername, setFormUsername] = useState('');
  const [formPassword, setFormPassword] = useState('');
  const [showFormPassword, setShowFormPassword] = useState(true);
  const [formRole, setFormRole] = useState<ErpRoleKey>('cashier');
  const [formEmployeeId, setFormEmployeeId] = useState<string>('');
  const [formIsActive, setFormIsActive] = useState(true);
  const [formNotes, setFormNotes] = useState('');
  const [formPermissions, setFormPermissions] = useState<ErpPermissions>(DEFAULT_NEW_PERMISSIONS);

  // Quick Password Reset Modal state
  const [pwdModalUser, setPwdModalUser] = useState<ClientErpUser | null>(null);
  const [newResetPassword, setNewResetPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(true);
  const [modalError, setModalError] = useState('');
  const [pwdModalError, setPwdModalError] = useState('');
  const [currentUser, setCurrentUserState] = useState<ClientErpUser | null>(() => getCurrentErpUser());

  const canManageUsers = Boolean(
    currentUser && (currentUser.role === 'owner' || canPerformAction('can_manage_users', currentUser))
  );
  const isCurrentUserOwner = currentUser?.role === 'owner';

  const loadUsersData = useCallback(async (silent = false) => {
    const activeUser = getCurrentErpUser();
    if (!activeUser || (activeUser.role !== 'owner' && !canPerformAction('can_manage_users', activeUser))) {
      if (!silent) setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/auth/users', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        setUsers(Array.isArray(data.users) ? data.users : []);
        setEmployees(Array.isArray(data.employees) ? data.employees : []);
        setBranches(Array.isArray(data.branches) ? data.branches : []);
      } else if (res.status === 403) {
        setBanner({ type: 'error', text: data?.error || 'ليس لديك صلاحية عرض المستخدمين' });
      }
    } catch {
      setBanner({ type: 'error', text: 'تعذر تحميل بيانات المستخدمين والصلاحيات' });
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onAuthChanged = (ev: Event) => {
      const nextUser = (ev as CustomEvent)?.detail?.user ?? getCurrentErpUser();
      setCurrentUserState(nextUser);
    };
    window.addEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    if (canManageUsers) {
      loadUsersData(false);
    } else {
      setLoading(false);
    }
    const onOpened = () => loadUsersData(true);
    window.addEventListener('users-permissions-opened', onOpened);
    return () => {
      window.removeEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
      window.removeEventListener('users-permissions-opened', onOpened);
    };
  }, [loadUsersData, canManageUsers]);

  const openCreateModal = () => {
    setEditingUser(null);
    setFormFullName('');
    setFormUsername('');
    setFormPassword('');
    setShowFormPassword(true);
    setFormRole('cashier');
    setFormEmployeeId('');
    setFormIsActive(true);
    setFormNotes('');
    const tmpl = getRoleTemplate('cashier');
    setFormPermissions({
      pages: [...tmpl.permissions.pages],
      actions: { ...tmpl.permissions.actions },
      all_branches: true,
      allowed_branch_ids: []
    });
    setBanner(null);
    setModalError('');
    setEditorOpen(true);
  };

  const openEditModal = (u: ClientErpUser) => {
    if (u.role === 'owner' && !isCurrentUserOwner) {
      setBanner({ type: 'error', text: '⛔ لا يمكن تعديل حساب المالك إلا من خلال حساب المالك نفسه' });
      return;
    }
    setEditingUser(u);
    setFormFullName(u.full_name || '');
    setFormUsername(u.username || '');
    setFormPassword('');
    setShowFormPassword(false);
    setFormRole(u.role || 'custom');
    setFormEmployeeId(u.employee_id ? String(u.employee_id) : '');
    setFormIsActive(u.is_active !== false);
    setFormNotes(u.notes || '');
    setFormPermissions({
      pages: [...(u.permissions?.pages || [])],
      actions: { ...(u.permissions?.actions || getRoleTemplate('custom').permissions.actions) },
      all_branches: u.permissions?.all_branches !== false,
      allowed_branch_ids: [...(u.permissions?.allowed_branch_ids || [])]
    });
    setBanner(null);
    setModalError('');
    setEditorOpen(true);
  };

  const handleApplyRoleTemplate = (roleKey: ErpRoleKey) => {
    setFormRole(roleKey);
    const tmpl = getRoleTemplate(roleKey);
    setFormPermissions((prev) => ({
      pages: [...tmpl.permissions.pages],
      actions: { ...tmpl.permissions.actions },
      all_branches: roleKey === 'owner' ? true : prev.all_branches,
      allowed_branch_ids: roleKey === 'owner' ? [] : prev.allowed_branch_ids
    }));
  };

  const handleSelectLinkedEmployee = (empIdStr: string) => {
    setFormEmployeeId(empIdStr);
    if (!empIdStr) return;
    const emp = employees.find((e) => String(e.id) === empIdStr);
    if (!emp) return;
    if (!formFullName.trim()) {
      setFormFullName(emp.name);
    }
    if (!formUsername.trim()) {
      const codeClean = String(emp.employee_id || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
      setFormUsername(codeClean ? `emp${codeClean}` : `user${emp.id}`);
    }
    if (!editingUser && emp.branch_id && formRole === 'cashier') {
      setFormPermissions((prev) => ({
        ...prev,
        all_branches: false,
        allowed_branch_ids: [Number(emp.branch_id)]
      }));
    }
  };

  const togglePage = (pageKey: ErpPageKey) => {
    if (formRole === 'owner') return;
    setFormRole('custom');
    setFormPermissions((prev) => {
      const exists = prev.pages.includes(pageKey);
      const nextPages = exists ? prev.pages.filter((p) => p !== pageKey) : [...prev.pages, pageKey];
      return { ...prev, pages: nextPages };
    });
  };

  const toggleAction = (actionKey: keyof ErpActionPermissions) => {
    if (formRole === 'owner') return;
    setFormRole('custom');
    setFormPermissions((prev) => {
      const nextVal = !prev.actions[actionKey];
      const nextActions = { ...prev.actions, [actionKey]: nextVal };
      let nextPages = [...prev.pages];
      if (actionKey === 'can_manage_users' && nextVal && !nextPages.includes('settings')) {
        nextPages.push('settings');
      }
      return { ...prev, actions: nextActions, pages: nextPages };
    });
  };

  const toggleBranchScope = (branchId: number) => {
    if (formRole === 'owner') return;
    setFormPermissions((prev) => {
      const exists = prev.allowed_branch_ids.includes(branchId);
      const nextIds = exists
        ? prev.allowed_branch_ids.filter((id) => id !== branchId)
        : [...prev.allowed_branch_ids, branchId];
      return {
        ...prev,
        all_branches: false,
        allowed_branch_ids: nextIds
      };
    });
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError('');
    if (!formFullName.trim()) {
      setModalError('يرجى إدخال الاسم الكامل للمستخدم');
      return;
    }
    if (formUsername.trim().replace(/^@+/, '').length < 2) {
      setModalError('اسم المستخدم يجب أن يتكون من حرفين على الأقل');
      return;
    }
    if (!editingUser && formPassword.trim().length < 4) {
      setModalError('كلمة المرور يجب أن تكون 4 أحرف أو أرقام على الأقل (بدون مسافات فارغة)');
      return;
    }
    if (editingUser && formPassword.length > 0 && formPassword.trim().length < 4) {
      setModalError('كلمة المرور الجديدة يجب أن تكون 4 أحرف أو أرقام على الأقل');
      return;
    }
    if (formRole !== 'owner' && formPermissions.pages.length === 0) {
      setModalError('يرجى اختيار صفحة واحدة على الأقل للسماح بها لهذا المستخدم');
      return;
    }
    if (formRole !== 'owner' && !formPermissions.all_branches && formPermissions.allowed_branch_ids.length === 0) {
      setModalError('يرجى اختيار فرع واحد على الأقل أو تفعيل خيار "جميع الفروع"');
      return;
    }

    setSaving(true);
    setBanner(null);
    try {
      const payload: Record<string, any> = {
        full_name: formFullName.trim(),
        username: formUsername.trim().replace(/^@+/, ''),
        role: formRole,
        employee_id: formEmployeeId ? Number(formEmployeeId) : null,
        is_active: formIsActive,
        notes: formNotes.trim(),
        permissions: formPermissions
      };
      if (formPassword.length > 0) {
        payload.password = formPassword;
      }

      const url = editingUser ? `/api/auth/users/${editingUser.id}` : '/api/auth/users';
      const method = editingUser ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setModalError(data?.error || 'تعذر حفظ بيانات المستخدم');
        return;
      }

      if (currentUser && data.user && Number(data.user.id) === Number(currentUser.id)) {
        setCurrentErpUser(data.user);
      }

      setEditorOpen(false);
      setModalError('');
      setBanner({
        type: 'success',
        text: editingUser
          ? `تم تحديث صلاحيات المستخدم "${data.user.full_name}" بنجاح`
          : `تم إنشاء حساب المستخدم "${data.user.full_name}" بنجاح`
      });
      notifyToast(editingUser ? 'تم تحديث صلاحيات المستخدم بنجاح' : 'تم إنشاء حساب المستخدم بنجاح');
      await loadUsersData(true);
    } catch {
      setModalError('حدث خطأ في الاتصال بالخادم');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (u: ClientErpUser) => {
    setBanner(null);
    try {
      const res = await fetch(`/api/auth/users/${u.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !u.is_active })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setBanner({ type: 'error', text: data?.error || 'تعذر تغيير حالة الحساب' });
        return;
      }
      notifyToast(!u.is_active ? `تم تفعيل حساب ${u.full_name}` : `تم إيقاف حساب ${u.full_name} فوراً`);
      await loadUsersData(true);
    } catch {
      setBanner({ type: 'error', text: 'تعذر الاتصال بالخادم' });
    }
  };

  const handleSaveResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pwdModalUser) return;
    setPwdModalError('');
    if (newResetPassword.trim().length < 4) {
      setPwdModalError('كلمة المرور يجب أن تكون 4 أحرف أو أرقام على الأقل (بدون مسافات فارغة)');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/auth/users/${pwdModalUser.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: newResetPassword })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setPwdModalError(data?.error || 'تعذر تحديث كلمة المرور');
        return;
      }
      const isSelf = currentUser && Number(pwdModalUser.id) === Number(currentUser.id);
      if (isSelf && data.user) {
        setCurrentErpUser(data.user);
      }
      setPwdModalUser(null);
      setNewResetPassword('');
      setPwdModalError('');
      notifyToast(`تم تحديث كلمة مرور "${pwdModalUser.full_name}" بنجاح`);
      setBanner({
        type: 'success',
        text: isSelf
          ? 'تم تحديث كلمة مرور حسابك بنجاح مع استمرار جلستك الحالية'
          : `تم تحديث كلمة مرور "${pwdModalUser.full_name}" وإلغاء جلساته القديمة فوراً`
      });
      await loadUsersData(true);
    } catch {
      setPwdModalError('تعذر الاتصال بالخادم');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteUser = async (u: ClientErpUser) => {
    if (!window.confirm(`هل أنت متأكد من حذف حساب المستخدم "${u.full_name}" (${u.username}) نهائياً؟`)) {
      return;
    }
    setBanner(null);
    try {
      const res = await fetch(`/api/auth/users/${u.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setBanner({ type: 'error', text: data?.error || 'تعذر حذف المستخدم' });
        return;
      }
      notifyToast(`تم حذف حساب ${u.full_name}`);
      await loadUsersData(true);
    } catch {
      setBanner({ type: 'error', text: 'تعذر الاتصال بالخادم' });
    }
  };

  const pageLabelMap = new Map(ALL_ERP_PAGES.map((p) => [p.key, `${p.icon} ${p.label}`]));
  const branchNameMap = new Map(branches.map((b) => [Number(b.id), b.name]));
  const ownerWithDefaultPwd = users.find((u) => u.is_default_password);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Header Banner */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.75rem',
          background: 'linear-gradient(135deg, #eff6ff 0%, #f5f3ff 100%)',
          padding: '1rem 1.15rem',
          borderRadius: 12,
          border: '1px solid #c7d2fe'
        }}
      >
        <div>
          <h3 style={{ fontSize: '1.02rem', fontWeight: 900, color: '#1e1b4b', margin: '0 0 4px' }}>
            🔐 إدارة المستخدمين وتفويض الصلاحيات والتحديدات
          </h3>
          <p style={{ fontSize: '0.82rem', color: '#475569', margin: 0 }}>
            أنشئ حسابات بكلمات مرور للموظفين والمحاسبين، وحدّد لكل شخص الصفحات المسموحة، الفروع، والقيود (منع الحذف، عرض فقط، أو اليوم الحالي فقط).
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => loadUsersData(false)}
            style={{ fontWeight: 700 }}
          >
            🔄 تحديث
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={openCreateModal}
            style={{
              background: 'linear-gradient(135deg, #4f46e5, #2563eb)',
              borderColor: '#4338ca',
              fontWeight: 800,
              padding: '0.45rem 0.95rem'
            }}
          >
            ➕ إضافة مستخدم / تفويض موظف
          </button>
        </div>
      </div>

      {/* Default Admin Password Warning */}
      {ownerWithDefaultPwd && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
            background: '#fffbeb',
            border: '1.5px solid #fcd34d',
            borderRadius: 10,
            padding: '0.8rem 1rem',
            color: '#92400e',
            fontWeight: 700,
            fontSize: '0.84rem'
          }}
        >
          <span>
            ⚠️ تنبيه أمني: حساب المالك (<b>{ownerWithDefaultPwd.username}</b>) ما زال يستخدم كلمة المرور الافتراضية (<code>1234</code>). يُنصح بتغييرها الآن لحماية النظام.
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setPwdModalUser(ownerWithDefaultPwd);
              setNewResetPassword('');
              setShowResetPassword(true);
            }}
            style={{
              background: '#d97706',
              color: '#ffffff',
              border: 'none',
              fontWeight: 800
            }}
          >
            🔑 تغيير كلمة مرور المالك الآن
          </button>
        </div>
      )}

      {banner && (
        <div
          style={{
            padding: '0.75rem 1rem',
            borderRadius: 10,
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

      {/* Users Table */}
      <div className="card" style={{ marginBottom: 0 }}>
        <div className="card-header">
          <span className="card-title">👥 قائمة الحسابات والصلاحيات المفوّضة ({users.length})</span>
          <span className="mod-header-total-pill" style={{ background: '#ede9fe', color: '#5b21b6' }}>
            تُطبّق التعديلات فورياً على كل الأجهزة
          </span>
        </div>

        <div className="table-responsive">
          {loading ? (
            <div style={{ textAlign: 'center', padding: '2rem', color: '#64748b', fontWeight: 700 }}>
              جاري تحميل قائمة المستخدمين والصلاحيات...
            </div>
          ) : (
            <table className="custom-table" style={{ marginBottom: 0, minWidth: 920 }}>
              <thead>
                <tr style={{ background: '#f1f5f9' }}>
                  <th style={{ width: 200 }}>المستخدم</th>
                  <th style={{ width: 145, textAlign: 'center' }}>الدور الوظيفي</th>
                  <th>الصفحات المسموحة</th>
                  <th style={{ width: 225 }}>التحديدات ونطاق الفروع</th>
                  <th style={{ width: 135, textAlign: 'center' }}>الحالة / آخر دخول</th>
                  <th style={{ width: 185, textAlign: 'center' }}>إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const tmpl = getRoleTemplate(u.role);
                  const isOwner = u.role === 'owner';
                  const pages = u.permissions?.pages || [];
                  const acts = u.permissions?.actions;

                  const restrictionBadges: { text: string; bg: string; color: string }[] = [];
                  if (isOwner) {
                    restrictionBadges.push({ text: 'صلاحيات كاملة غير مقيدة', bg: '#fef3c7', color: '#92400e' });
                  } else {
                    if (!acts?.can_create_edit) {
                      restrictionBadges.push({ text: '👁️ عرض فقط', bg: '#f1f5f9', color: '#334155' });
                    }
                    if (!acts?.can_delete) {
                      restrictionBadges.push({ text: '🚫 منع الحذف', bg: '#fef2f2', color: '#b91c1c' });
                    }
                    if (!acts?.can_edit_past_days && pages.includes('daily')) {
                      restrictionBadges.push({ text: '📅 اليوم الحالي فقط', bg: '#fffbeb', color: '#b45309' });
                    }
                    if (!acts?.can_view_reports_summary) {
                      restrictionBadges.push({ text: '🖨️ بدون طباعة/نسخ', bg: '#f8fafc', color: '#64748b' });
                    }
                    if (acts?.can_manage_users) {
                      restrictionBadges.push({ text: '🔐 إدارة المستخدمين', bg: '#ede9fe', color: '#6d28d9' });
                    }
                  }

                  const branchSummary =
                    isOwner || u.permissions?.all_branches !== false
                      ? '🏢 كل الفروع'
                      : `📍 ${(u.permissions?.allowed_branch_ids || [])
                          .map((id) => branchNameMap.get(id) || `#${id}`)
                          .join('، ')}`;

                  return (
                    <tr key={u.id} style={{ opacity: u.is_active ? 1 : 0.65 }}>
                      <td>
                        <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.9rem' }}>
                          {u.full_name}
                          {currentUser && Number(currentUser.id) === Number(u.id) && (
                            <span
                              style={{
                                marginRight: 6,
                                fontSize: '0.68rem',
                                background: '#dbeafe',
                                color: '#1d4ed8',
                                padding: '1px 6px',
                                borderRadius: 999,
                                fontWeight: 800
                              }}
                            >
                              أنت
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.76rem', color: '#475569', direction: 'ltr', textAlign: 'right' }}>
                          @{u.username}
                        </div>
                        {u.employee_name && (
                          <div style={{ fontSize: '0.72rem', color: '#047857', fontWeight: 700, marginTop: 2 }}>
                            🪪 موظف مرتبط: {u.employee_name}
                          </div>
                        )}
                        {u.notes && (
                          <div style={{ fontSize: '0.71rem', color: '#64748b', marginTop: 2 }}>{u.notes}</div>
                        )}
                      </td>

                      <td style={{ textAlign: 'center' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            background: tmpl.bg,
                            color: tmpl.color,
                            padding: '4px 10px',
                            borderRadius: 999,
                            fontSize: '0.77rem',
                            fontWeight: 800
                          }}
                        >
                          {tmpl.icon} {tmpl.label}
                        </span>
                      </td>

                      <td>
                        {isOwner || pages.length >= ALL_ERP_PAGE_KEYS.length ? (
                          <span
                            style={{
                              display: 'inline-block',
                              background: '#ecfdf5',
                              color: '#047857',
                              border: '1px solid #a7f3d0',
                              padding: '3px 9px',
                              borderRadius: 8,
                              fontSize: '0.77rem',
                              fontWeight: 800
                            }}
                          >
                            ✅ جميع صفحات البرنامج ({ALL_ERP_PAGE_KEYS.length})
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {pages.map((pk) => (
                              <span
                                key={pk}
                                style={{
                                  fontSize: '0.72rem',
                                  fontWeight: 700,
                                  background: '#eff6ff',
                                  color: '#1e40af',
                                  border: '1px solid #bfdbfe',
                                  padding: '2px 7px',
                                  borderRadius: 6
                                }}
                              >
                                {pageLabelMap.get(pk) || pk}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#1e3a8a' }}>
                            {branchSummary}
                          </span>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {restrictionBadges.map((b, i) => (
                              <span
                                key={i}
                                style={{
                                  fontSize: '0.7rem',
                                  fontWeight: 800,
                                  background: b.bg,
                                  color: b.color,
                                  padding: '2px 6px',
                                  borderRadius: 6
                                }}
                              >
                                {b.text}
                              </span>
                            ))}
                          </div>
                        </div>
                      </td>

                      <td style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          onClick={() => handleToggleActive(u)}
                          disabled={isOwner && users.filter((x) => x.role === 'owner' && x.is_active).length <= 1}
                          style={{
                            padding: '3px 10px',
                            borderRadius: 999,
                            fontSize: '0.74rem',
                            fontWeight: 800,
                            cursor: 'pointer',
                            border: u.is_active ? '1px solid #86efac' : '1px solid #fca5a5',
                            background: u.is_active ? '#f0fdf4' : '#fef2f2',
                            color: u.is_active ? '#166534' : '#b91c1c'
                          }}
                        >
                          {u.is_active ? '✅ مفعّل' : '🚫 موقوف'}
                        </button>
                        <div style={{ fontSize: '0.69rem', color: '#64748b', marginTop: 4 }}>
                          {u.last_login_at ? formatAmmanDateTimeAr(u.last_login_at) : 'لم يسجل دخول بعد'}
                        </div>
                      </td>

                      <td style={{ textAlign: 'center' }}>
                        <div style={{ display: 'flex', gap: 4, justifyContent: 'center', flexWrap: 'wrap' }}>
                          {(!isOwner || isCurrentUserOwner) && (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => openEditModal(u)}
                                style={{ fontWeight: 700, fontSize: '0.74rem' }}
                              >
                                ✏️ صلاحيات
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  setPwdModalError('');
                                  setPwdModalUser(u);
                                  setNewResetPassword('');
                                  setShowResetPassword(true);
                                }}
                                style={{
                                  background: '#fffbeb',
                                  color: '#b45309',
                                  border: '1px solid #fcd34d',
                                  fontWeight: 700,
                                  fontSize: '0.74rem'
                                }}
                                title="تغيير كلمة المرور"
                              >
                                🔑
                              </button>
                              {!(currentUser && Number(currentUser.id) === Number(u.id)) && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => handleDeleteUser(u)}
                                  style={{
                                    background: '#fef2f2',
                                    color: '#b91c1c',
                                    border: '1px solid #fca5a5',
                                    fontWeight: 700,
                                    fontSize: '0.74rem'
                                  }}
                                  title="حذف الحساب"
                                >
                                  🗑️
                                </button>
                              )}
                            </>
                          )}
                          {isOwner && !isCurrentUserOwner && (
                            <span style={{ fontSize: '0.72rem', color: '#92400e', fontWeight: 700 }}>
                              👑 محمي
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Add / Edit User & Permissions Modal */}
      {editorOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(15, 23, 42, 0.58)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
            backdropFilter: 'blur(3px)'
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 860,
              maxHeight: '92vh',
              overflowY: 'auto',
              background: '#ffffff',
              borderRadius: 16,
              boxShadow: '0 25px 60px rgba(15, 23, 42, 0.35)',
              border: '1px solid #cbd5e1'
            }}
          >
            <div
              style={{
                position: 'sticky',
                top: 0,
                zIndex: 5,
                background: 'linear-gradient(135deg, #1e3a8a, #2563eb)',
                color: '#ffffff',
                padding: '1rem 1.25rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
            >
              <div>
                <h4 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 900 }}>
                  {editingUser
                    ? `✏️ تعديل صلاحيات المستخدم: ${editingUser.full_name}`
                    : '➕ إنشاء مستخدم جديد وتفويض صلاحياته'}
                </h4>
                <div style={{ fontSize: '0.76rem', opacity: 0.9, marginTop: 2 }}>
                  اختر قالباً جاهزاً أو خصّص الصفحات والتحديدات والفروع بسهولة
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                style={{
                  background: 'rgba(255,255,255,0.2)',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: 8,
                  padding: '5px 10px',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                ✕ إغلاق
              </button>
            </div>

            <form onSubmit={handleSaveUser} style={{ padding: '1.2rem', display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
              {modalError && (
                <div
                  style={{
                    background: '#fef2f2',
                    border: '1.5px solid #fca5a5',
                    color: '#991b1b',
                    borderRadius: 10,
                    padding: '0.7rem 0.9rem',
                    fontSize: '0.84rem',
                    fontWeight: 800
                  }}
                >
                  ❌ {modalError}
                </div>
              )}
              {/* 1. Identity & Login Credentials */}
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: 12,
                  padding: '0.95rem'
                }}
              >
                <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#1e3a8a', marginBottom: '0.7rem' }}>
                  1️⃣ بيانات الدخول والربط بالموظف
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.75rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#334155', marginBottom: 4 }}>
                      ربط بموظف مسجّل (اختياري):
                    </label>
                    <select
                      className="form-input"
                      value={formEmployeeId}
                      onChange={(e) => handleSelectLinkedEmployee(e.target.value)}
                      style={{ fontWeight: 700 }}
                    >
                      <option value="">— حساب مستقل (غير مرتبط بموظف) —</option>
                      {employees.map((emp) => (
                        <option key={emp.id} value={String(emp.id)}>
                          {emp.name} ({emp.employee_id}){emp.branch_name ? ` — ${emp.branch_name}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#334155', marginBottom: 4 }}>
                      الاسم الظاهر في البرنامج *:
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      value={formFullName}
                      onChange={(e) => setFormFullName(e.target.value)}
                      placeholder="مثال: أحمد — كاشير الفرع الرئيسي"
                      required
                      style={{ fontWeight: 700 }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#334155', marginBottom: 4 }}>
                      اسم المستخدم للدخول (Username) *:
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      value={formUsername}
                      onChange={(e) => setFormUsername(e.target.value)}
                      placeholder="مثال: ahmad أو cashier1"
                      required
                      style={{ fontWeight: 700, direction: 'ltr', textAlign: 'left' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#334155', marginBottom: 4 }}>
                      {editingUser ? 'كلمة مرور جديدة (اتركها فارغة بدون تغيير):' : 'كلمة المرور للدخول *:'}
                    </label>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <input
                        type={showFormPassword ? 'text' : 'password'}
                        className="form-input"
                        value={formPassword}
                        onChange={(e) => setFormPassword(e.target.value)}
                        placeholder={editingUser ? '••••••••' : '4 أحرف/أرقام فأكثر'}
                        required={!editingUser}
                        style={{ fontWeight: 800, direction: 'ltr', textAlign: 'left', flex: 1 }}
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setShowFormPassword((v) => !v)}
                        title="إظهار/إخفاء"
                      >
                        {showFormPassword ? '🙈' : '👁️'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setFormPassword(generateEasyPassword());
                          setShowFormPassword(true);
                        }}
                        title="توليد كلمة مرور سهلة وقوية"
                      >
                        ⚡
                      </button>
                    </div>
                  </div>

                  <div style={{ gridColumn: '1 / -1', display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      type="text"
                      className="form-input"
                      value={formNotes}
                      onChange={(e) => setFormNotes(e.target.value)}
                      placeholder="ملاحظة إدارية (اختياري): مثل شفت صباحي، محاسب خارجي..."
                      style={{ flex: 1, minWidth: 220 }}
                    />
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: '0.82rem', cursor: 'pointer', color: formIsActive ? '#166534' : '#b91c1c' }}>
                      <input
                        type="checkbox"
                        checked={formIsActive}
                        onChange={(e) => setFormIsActive(e.target.checked)}
                        style={{ width: 17, height: 17 }}
                      />
                      {formIsActive ? '✅ الحساب مفعّل ويمكنه الدخول' : '🚫 الحساب موقوف'}
                    </label>
                  </div>
                </div>
              </div>

              {/* 2. Role Presets */}
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#1e3a8a', marginBottom: '0.55rem' }}>
                  2️⃣ اختر قالب صلاحيات جاهز (يمكنك تخصيصه بالأسفل)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.55rem' }}>
                  {ROLE_TEMPLATES.filter((t) => t.key !== 'owner' || isCurrentUserOwner).map((t) => {
                    const selected = formRole === t.key;
                    return (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => handleApplyRoleTemplate(t.key)}
                        style={{
                          textAlign: 'right',
                          padding: '0.65rem 0.75rem',
                          borderRadius: 10,
                          cursor: 'pointer',
                          border: selected ? `2px solid ${t.color}` : '1.5px solid #e2e8f0',
                          background: selected ? t.bg : '#ffffff',
                          transition: 'all 0.15s'
                        }}
                      >
                        <div style={{ fontWeight: 900, fontSize: '0.84rem', color: t.color }}>
                          {t.icon} {t.label}
                        </div>
                        <div style={{ fontSize: '0.71rem', color: '#475569', marginTop: 3, lineHeight: 1.35 }}>
                          {t.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. Pages Permission Grid */}
              <div
                style={{
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 12,
                  padding: '0.95rem'
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '0.5rem',
                    marginBottom: '0.65rem'
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#1e3a8a' }}>
                    3️⃣ الصفحات المصرّح باستخدامها ({formRole === 'owner' ? ALL_ERP_PAGE_KEYS.length : formPermissions.pages.length} / {ALL_ERP_PAGE_KEYS.length})
                  </div>
                  {formRole !== 'owner' && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setFormRole('custom');
                          setFormPermissions((p) => ({ ...p, pages: [...ALL_ERP_PAGE_KEYS] }));
                        }}
                        style={{ fontSize: '0.74rem', fontWeight: 700 }}
                      >
                        ✅ تحديد الكل
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setFormRole('custom');
                          setFormPermissions((p) => ({ ...p, pages: [] }));
                        }}
                        style={{ fontSize: '0.74rem', fontWeight: 700 }}
                      >
                        ✕ إلغاء الكل
                      </button>
                    </div>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: '0.45rem' }}>
                  {ALL_ERP_PAGES.map((page) => {
                    const checked = formRole === 'owner' || formPermissions.pages.includes(page.key);
                    return (
                      <label
                        key={page.key}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '0.5rem 0.65rem',
                          borderRadius: 8,
                          border: checked ? '1.5px solid #3b82f6' : '1px solid #e2e8f0',
                          background: checked ? '#eff6ff' : '#f8fafc',
                          cursor: formRole === 'owner' ? 'not-allowed' : 'pointer',
                          userSelect: 'none'
                        }}
                        title={page.description}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={formRole === 'owner'}
                          onChange={() => togglePage(page.key)}
                          style={{ width: 16, height: 16, accentColor: '#2563eb' }}
                        />
                        <span style={{ fontSize: '0.8rem', fontWeight: 800, color: checked ? '#1e3a8a' : '#475569' }}>
                          {page.icon} {page.label}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* 4. Action Restrictions & Limits */}
              <div
                style={{
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 12,
                  padding: '0.95rem'
                }}
              >
                <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#1e3a8a', marginBottom: '0.65rem' }}>
                  4️⃣ التحديدات والقيود داخل الصفحات
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '0.55rem' }}>
                  {ALL_ERP_ACTIONS.map((act) => {
                    const checked = formRole === 'owner' || Boolean(formPermissions.actions[act.key]);
                    return (
                      <label
                        key={act.key}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 9,
                          padding: '0.65rem 0.75rem',
                          borderRadius: 10,
                          border: checked ? '1.5px solid #10b981' : '1px solid #e2e8f0',
                          background: checked ? '#f0fdf4' : '#f8fafc',
                          cursor: formRole === 'owner' ? 'not-allowed' : 'pointer'
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={formRole === 'owner'}
                          onChange={() => toggleAction(act.key)}
                          style={{ width: 17, height: 17, marginTop: 2, accentColor: '#059669' }}
                        />
                        <div>
                          <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#0f172a' }}>
                            {act.icon} {act.label}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: '#475569', marginTop: 2, lineHeight: 1.35 }}>
                            {act.description}
                          </div>
                          {act.dangerNote && (
                            <div style={{ fontSize: '0.69rem', color: '#b45309', fontWeight: 700, marginTop: 2 }}>
                              ⚠️ {act.dangerNote}
                            </div>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* 5. Branch Delegation Scope */}
              {branches.length > 0 && (
                <div
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: 12,
                    padding: '0.95rem'
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '0.5rem',
                      marginBottom: '0.6rem'
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#1e3a8a' }}>
                      5️⃣ نطاق الفروع المسموح العمل عليها
                    </div>
                    {formRole !== 'owner' && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => setFormPermissions((p) => ({ ...p, all_branches: true, allowed_branch_ids: [] }))}
                          style={{
                            padding: '4px 10px',
                            borderRadius: 8,
                            fontSize: '0.76rem',
                            fontWeight: 800,
                            cursor: 'pointer',
                            border: formPermissions.all_branches ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                            background: formPermissions.all_branches ? '#2563eb' : '#ffffff',
                            color: formPermissions.all_branches ? '#ffffff' : '#334155'
                          }}
                        >
                          🏢 جميع الفروع
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setFormPermissions((p) => ({
                              ...p,
                              all_branches: false,
                              allowed_branch_ids:
                                p.allowed_branch_ids.length > 0
                                  ? p.allowed_branch_ids
                                  : [Number(branches[0]?.id || 1)]
                            }))
                          }
                          style={{
                            padding: '4px 10px',
                            borderRadius: 8,
                            fontSize: '0.76rem',
                            fontWeight: 800,
                            cursor: 'pointer',
                            border: !formPermissions.all_branches ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                            background: !formPermissions.all_branches ? '#2563eb' : '#ffffff',
                            color: !formPermissions.all_branches ? '#ffffff' : '#334155'
                          }}
                        >
                          📍 فروع محددة فقط
                        </button>
                      </div>
                    )}
                  </div>

                  {formRole === 'owner' || formPermissions.all_branches ? (
                    <div style={{ fontSize: '0.8rem', color: '#047857', fontWeight: 700 }}>
                      ✅ يُسمح لهذا المستخدم بالوصول إلى جميع الفروع الحالية والمستقبلية.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                      {branches.map((b) => {
                        const checked = formPermissions.allowed_branch_ids.includes(Number(b.id));
                        return (
                          <label
                            key={b.id}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '0.45rem 0.75rem',
                              borderRadius: 8,
                              border: checked ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                              background: checked ? '#eff6ff' : '#ffffff',
                              cursor: 'pointer',
                              fontWeight: 800,
                              fontSize: '0.8rem',
                              color: checked ? '#1e3a8a' : '#475569'
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBranchScope(Number(b.id))}
                              style={{ width: 16, height: 16, accentColor: '#2563eb' }}
                            />
                            🏢 {b.name} ({b.code})
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Footer Actions */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: '0.6rem',
                  borderTop: '1px solid #e2e8f0',
                  paddingTop: '0.9rem'
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setEditorOpen(false)}
                  disabled={saving}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={saving}
                  style={{ fontWeight: 800, padding: '0.55rem 1.4rem' }}
                >
                  {saving ? 'جاري الحفظ...' : editingUser ? '💾 حفظ وتطبيق الصلاحيات' : '✅ إنشاء الحساب وتفعيل الصلاحيات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Password Reset Modal */}
      {pwdModalUser && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(15, 23, 42, 0.58)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
            backdropFilter: 'blur(3px)'
          }}
        >
          <form
            onSubmit={handleSaveResetPassword}
            style={{
              width: '100%',
              maxWidth: 420,
              background: '#ffffff',
              borderRadius: 16,
              padding: '1.25rem',
              boxShadow: '0 25px 50px rgba(15, 23, 42, 0.35)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.85rem'
            }}
          >
            <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: 900, color: '#1e3a8a' }}>
              🔑 تعيين كلمة مرور جديدة
            </h4>
            <div style={{ fontSize: '0.83rem', color: '#475569', fontWeight: 700 }}>
              المستخدم: <b>{pwdModalUser.full_name}</b> (<code dir="ltr">@{pwdModalUser.username}</code>)
            </div>

            {pwdModalError && (
              <div
                style={{
                  background: '#fef2f2',
                  border: '1px solid #fca5a5',
                  color: '#991b1b',
                  borderRadius: 8,
                  padding: '0.55rem 0.75rem',
                  fontSize: '0.8rem',
                  fontWeight: 700
                }}
              >
                ❌ {pwdModalError}
              </div>
            )}

            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type={showResetPassword ? 'text' : 'password'}
                className="form-input"
                value={newResetPassword}
                onChange={(e) => setNewResetPassword(e.target.value)}
                placeholder="أدخل كلمة المرور الجديدة (4 أحرف فأكثر)"
                required
                minLength={4}
                autoFocus
                style={{ flex: 1, fontWeight: 800, direction: 'ltr', textAlign: 'left' }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowResetPassword((v) => !v)}
              >
                {showResetPassword ? '🙈' : '👁️'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setNewResetPassword(generateEasyPassword());
                  setShowResetPassword(true);
                }}
                title="توليد تلقائي"
              >
                ⚡
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setPwdModalUser(null)}
                disabled={saving}
              >
                إلغاء
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={saving} style={{ fontWeight: 800 }}>
                {saving ? 'جاري التحديث...' : '💾 حفظ كلمة المرور'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
