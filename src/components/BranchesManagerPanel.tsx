'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  BRANCH_CHANGED_EVENT,
  BRANCH_LIST_UPDATED_EVENT,
  BranchRecord,
  getActiveBranchId,
  loadBranchesFromServer,
  notifyBranchesUpdated,
  switchActiveBranch
} from '@/lib/branchClient';
import { AUTH_CHANGED_EVENT, canPerformAction, ClientErpUser, getCurrentErpUser } from '@/lib/authClient';

interface BranchFormState {
  id: number | null;
  name: string;
  code: string;
  manager_name: string;
  phone: string;
  address: string;
  notes: string;
  is_default: boolean;
}

const EMPTY_FORM: BranchFormState = {
  id: null,
  name: '',
  code: '',
  manager_name: '',
  phone: '',
  address: '',
  notes: '',
  is_default: false
};

export default function BranchesManagerPanel() {
  const [branches, setBranches] = useState<BranchRecord[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyBranchId, setBusyBranchId] = useState<number | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<BranchFormState>(EMPTY_FORM);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [authUser, setAuthUser] = useState<ClientErpUser | null>(() => getCurrentErpUser());

  const canManageBranches = Boolean(
    !authUser ||
      authUser.role === 'owner' ||
      (canPerformAction('can_create_edit', authUser) && authUser.permissions?.all_branches !== false)
  );
  const canDeleteBranches = Boolean(
    !authUser ||
      authUser.role === 'owner' ||
      (canPerformAction('can_delete', authUser) && authUser.permissions?.all_branches !== false)
  );
  const canSwitchBranch = Boolean(
    !authUser || authUser.role === 'owner' || canPerformAction('can_switch_branches', authUser)
  );

  const refreshBranches = useCallback(async () => {
    setLoading(true);
    try {
      const list = await loadBranchesFromServer(false);
      setBranches(list);
      setActiveId(getActiveBranchId());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshBranches();

    const onListUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (Array.isArray(detail?.branches)) {
        setBranches(detail.branches);
      }
      setActiveId(getActiveBranchId());
    };

    const onBranchChanged = () => {
      setActiveId(getActiveBranchId());
    };

    const onAuthChanged = () => {
      setAuthUser(getCurrentErpUser());
    };

    window.addEventListener(BRANCH_LIST_UPDATED_EVENT, onListUpdated);
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
    window.addEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    return () => {
      window.removeEventListener(BRANCH_LIST_UPDATED_EVENT, onListUpdated);
      window.removeEventListener(BRANCH_CHANGED_EVENT, onBranchChanged);
      window.removeEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    };
  }, [refreshBranches]);

  const showNotice = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast(text, type);
    }
  };

  const openCreateForm = () => {
    setForm(EMPTY_FORM);
    setFormOpen(true);
    setFeedback(null);
  };

  const openEditForm = (branch: BranchRecord) => {
    setForm({
      id: branch.id,
      name: branch.name || '',
      code: branch.code || '',
      manager_name: branch.manager_name || '',
      phone: branch.phone || '',
      address: branch.address || '',
      notes: branch.notes || '',
      is_default: Boolean(branch.is_default)
    });
    setFormOpen(true);
    setFeedback(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = form.name.trim();
    if (!cleanName) {
      showNotice('error', 'يرجى إدخال اسم الفرع');
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const isEdit = Boolean(form.id);
      const url = isEdit ? `/api/branches/${form.id}` : '/api/branches';
      const method = isEdit ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanName,
          code: form.code.trim(),
          manager_name: form.manager_name.trim(),
          phone: form.phone.trim(),
          address: form.address.trim(),
          notes: form.notes.trim(),
          is_default: form.is_default
        })
      });
      const data = await res.json();
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || 'تعذر حفظ بيانات الفرع');
      }

      await loadBranchesFromServer(false);
      notifyBranchesUpdated();
      setFormOpen(false);
      setForm(EMPTY_FORM);
      showNotice(
        'success',
        isEdit
          ? `✅ تم تحديث بيانات الفرع "${cleanName}" بنجاح`
          : `✅ تم إنشاء الفرع "${cleanName}" وتجهيز حساباته الافتراضية بنجاح`
      );
    } catch (err: any) {
      showNotice('error', err?.message || 'حدث خطأ أثناء حفظ الفرع');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (branch: BranchRecord) => {
    const nextActive = !branch.is_active;
    if (!nextActive) {
      const ok = window.confirm(
        `هل تريد تعطيل الفرع "${branch.name}"؟\n\nسيتم إخفاؤه من مبدّل الفروع اليومي مع الاحتفاظ الكامل بجميع بياناته وحركاته في التقارير المجمّعة.`
      );
      if (!ok) return;
    }

    setBusyBranchId(branch.id);
    try {
      const res = await fetch(`/api/branches/${branch.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: nextActive })
      });
      const data = await res.json();
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || 'تعذر تغيير حالة الفرع');
      }
      await loadBranchesFromServer(true);
      notifyBranchesUpdated();
      showNotice(
        'success',
        nextActive ? `✅ تم تفعيل الفرع "${branch.name}"` : `⏸️ تم تعطيل الفرع "${branch.name}" مع حفظ كافة بياناته`
      );
    } catch (err: any) {
      showNotice('error', err?.message || 'تعذر تغيير حالة الفرع');
    } finally {
      setBusyBranchId(null);
    }
  };

  const handleSetDefault = async (branch: BranchRecord) => {
    if (branch.is_default) return;
    setBusyBranchId(branch.id);
    try {
      const res = await fetch(`/api/branches/${branch.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_default: true, is_active: true })
      });
      const data = await res.json();
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || 'تعذر تعيين الفرع كافتراضي');
      }
      await loadBranchesFromServer(false);
      notifyBranchesUpdated();
      showNotice('success', `⭐ تم تعيين "${branch.name}" كالفرع الافتراضي (الرئيسي)`);
    } catch (err: any) {
      showNotice('error', err?.message || 'تعذر تعيين الفرع كافتراضي');
    } finally {
      setBusyBranchId(null);
    }
  };

  const handleDeleteBranch = async (branch: BranchRecord) => {
    const ok = window.confirm(
      `هل أنت متأكد من حذف الفرع "${branch.name}" (${branch.code})؟\n\nملاحظة: لحماية بياناتك، يُمنع حذف الفرع الافتراضي أو أي فرع يحتوي على حركات دون تأكيد صريح.`
    );
    if (!ok) return;

    setBusyBranchId(branch.id);
    try {
      let res = await fetch(`/api/branches/${branch.id}`, { method: 'DELETE' });
      let data = await res.json();

      if (!res.ok && String(data?.error || '').includes('تأكيد الحذف النهائي')) {
        const forceConfirm = window.prompt(
          `${data.error}\n\nإذا كنت متأكداً تماماً من حذف الفرع وجميع بياناته نهائياً، اكتب اسم الفرع بالضبط (${branch.name}):`
        );
        if (forceConfirm && forceConfirm.trim() === branch.name.trim()) {
          res = await fetch(`/api/branches/${branch.id}?force=1`, { method: 'DELETE' });
          data = await res.json();
        } else {
          showNotice('error', 'تم إلغاء الحذف النهائي للحفاظ على بيانات الفرع. يمكنك استخدام زر "تعطيل" بدلاً من الحذف.');
          return;
        }
      }

      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || 'تعذر حذف الفرع');
      }

      await loadBranchesFromServer(true);
      notifyBranchesUpdated();
      showNotice('success', data?.message || `🗑️ تم حذف الفرع "${branch.name}" بنجاح`);
    } catch (err: any) {
      showNotice('error', err?.message || 'تعذر حذف الفرع');
    } finally {
      setBusyBranchId(null);
    }
  };

  const totalBranches = branches.length;
  const activeCount = branches.filter((b) => b.is_active).length;
  const inactiveCount = totalBranches - activeCount;
  const currentActiveBranch = branches.find((b) => Number(b.id) === Number(activeId)) || branches[0];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.65rem',
          background: '#eff6ff',
          padding: '0.85rem 1.1rem',
          borderRadius: '10px',
          border: '1px solid #bfdbfe'
        }}
      >
        <div>
          <h3 style={{ fontSize: '1rem', fontWeight: 800, color: '#1e3a8a', marginBottom: '3px' }}>
            🏢 إدارة فروع المؤسسة (البيانات والحسابات المستقلة لكل فرع)
          </h3>
          <p style={{ fontSize: '0.82rem', color: '#334155', margin: 0 }}>
            كل فرع يعمل بدفتر يومية، مبيعات، مصاريف، موردين، موظفين، رواتب، شيكات، بنوك، ودليل حسابات مستقل تماماً، مع عملة موحدة وتقارير مجمّعة على مستوى المؤسسة.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={refreshBranches} disabled={loading}>
            🔄 تحديث القائمة
          </button>
          {canManageBranches && (
            <button type="button" className="btn btn-primary btn-sm" onClick={openCreateForm}>
              + إضافة فرع جديد
            </button>
          )}
        </div>
      </div>

      {/* KPIs */}
      <div className="module-kpi-grid">
        <div className="kpi-card mod-kpi-navy">
          <span className="kpi-title">إجمالي الفروع المسجلة</span>
          <span className="kpi-value" style={{ color: '#1e3a5f' }}>{totalBranches}</span>
        </div>
        <div className="kpi-card mod-kpi-green">
          <span className="kpi-title">الفروع النشطة</span>
          <span className="kpi-value" style={{ color: '#047857' }}>{activeCount}</span>
        </div>
        <div className="kpi-card mod-kpi-amber">
          <span className="kpi-title">الفروع المعطّلة</span>
          <span className="kpi-value" style={{ color: '#b45309' }}>{inactiveCount}</span>
        </div>
        <div className="kpi-card mod-kpi-slate">
          <span className="kpi-title">الفرع النشط حالياً</span>
          <span className="kpi-value" style={{ fontSize: '1.05rem', color: '#1d4ed8' }}>
            {currentActiveBranch ? currentActiveBranch.name : '—'}
          </span>
        </div>
      </div>

      {feedback && (
        <div
          style={{
            padding: '0.7rem 0.95rem',
            borderRadius: '8px',
            fontWeight: 700,
            fontSize: '0.84rem',
            background: feedback.type === 'success' ? '#ecfdf5' : '#fef2f2',
            color: feedback.type === 'success' ? '#065f46' : '#991b1b',
            border: `1px solid ${feedback.type === 'success' ? '#a7f3d0' : '#fecaca'}`
          }}
        >
          {feedback.text}
        </div>
      )}

      {/* Create / Edit Branch Form */}
      {formOpen && (
        <div
          className="card"
          style={{
            marginBottom: 0,
            padding: '1.1rem',
            border: '2px solid #93c5fd',
            background: '#ffffff'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
            <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 800, color: '#1e3a8a' }}>
              {form.id ? `✏️ تعديل بيانات الفرع: ${form.name}` : '➕ إضافة فرع جديد للمؤسسة'}
            </h4>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setFormOpen(false);
                setForm(EMPTY_FORM);
              }}
            >
              إلغاء
            </button>
          </div>

          <form onSubmit={handleSubmit}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.8rem' }}>
              <div>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: '4px' }}>
                  اسم الفرع / المحل <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <input
                  type="text"
                  className="form-input"
                  required
                  placeholder="مثال: فرع عمّان - الصويفية"
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: '4px' }}>
                  رمز الفرع (اختياري — يتولد تلقائياً)
                </label>
                <input
                  type="text"
                  className="form-input"
                  style={{ direction: 'ltr', textAlign: 'left' }}
                  placeholder="BR-002"
                  value={form.code}
                  onChange={(e) => setForm((p) => ({ ...p, code: e.target.value }))}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: '4px' }}>
                  اسم مدير / مسؤول الفرع
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="اختياري"
                  value={form.manager_name}
                  onChange={(e) => setForm((p) => ({ ...p, manager_name: e.target.value }))}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: '4px' }}>
                  رقم هاتف الفرع
                </label>
                <input
                  type="text"
                  className="form-input"
                  style={{ direction: 'ltr', textAlign: 'left' }}
                  placeholder="07xxxxxxxx"
                  value={form.phone}
                  onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: '4px' }}>
                  العنوان / الموقع
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="المدينة / الشارع / المجمع"
                  value={form.address}
                  onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.82rem', color: '#334155', marginBottom: '4px' }}>
                  ملاحظات
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="ملاحظات إضافية حول الفرع..."
                  value={form.notes}
                  onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.95rem', flexWrap: 'wrap', gap: '0.65rem' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.83rem', color: '#1e3a8a', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={form.is_default}
                  onChange={(e) => setForm((p) => ({ ...p, is_default: e.target.checked }))}
                />
                تعيين هذا الفرع كـ "الفرع الافتراضي (الرئيسي)"
              </label>

              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                  {saving ? '⏳ جاري الحفظ...' : form.id ? '💾 حفظ التعديلات' : '✅ إنشاء الفرع الآن'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Branches Table */}
      <div className="card" style={{ marginBottom: 0 }}>
        <div className="card-header mod-header-light">
          <span className="card-title">📋 قائمة الفروع المسجلة</span>
          <span className="mod-header-total-pill">{totalBranches} فرع</span>
        </div>
        <div className="table-responsive">
          <table className="custom-table" style={{ marginBottom: 0 }}>
            <thead>
              <tr>
                <th style={{ width: '90px', textAlign: 'center' }}>الرمز</th>
                <th style={{ textAlign: 'right' }}>اسم الفرع والبيانات</th>
                <th style={{ width: '130px', textAlign: 'center' }}>المدير / الهاتف</th>
                <th style={{ width: '210px', textAlign: 'center' }}>ملخص السجلات</th>
                <th style={{ width: '105px', textAlign: 'center' }}>الحالة</th>
                <th style={{ width: '295px', textAlign: 'center' }}>إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {loading && branches.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>
                    جاري تحميل قائمة الفروع...
                  </td>
                </tr>
              ) : branches.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>
                    لا توجد فروع مسجلة بعد.
                  </td>
                </tr>
              ) : (
                branches.map((b) => {
                  const isCurrent = Number(b.id) === Number(activeId);
                  const isBusy = busyBranchId === b.id;
                  return (
                    <tr
                      key={b.id}
                      style={{
                        background: isCurrent ? '#eff6ff' : !b.is_active ? '#f8fafc' : undefined,
                        opacity: b.is_active ? 1 : 0.78
                      }}
                    >
                      <td style={{ textAlign: 'center', fontWeight: 800, direction: 'ltr', color: '#1e3a8a' }}>
                        {b.code}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 800, color: '#0f172a', fontSize: '0.92rem' }}>{b.name}</span>
                          {b.is_default && (
                            <span
                              style={{
                                fontSize: '0.7rem',
                                fontWeight: 800,
                                background: '#fef3c7',
                                color: '#92400e',
                                border: '1px solid #fcd34d',
                                padding: '1px 7px',
                                borderRadius: '999px'
                              }}
                            >
                              ⭐ افتراضي
                            </span>
                          )}
                          {isCurrent && (
                            <span
                              style={{
                                fontSize: '0.7rem',
                                fontWeight: 800,
                                background: '#dbeafe',
                                color: '#1d4ed8',
                                border: '1px solid #93c5fd',
                                padding: '1px 7px',
                                borderRadius: '999px'
                              }}
                            >
                              📍 نشط حالياً
                            </span>
                          )}
                        </div>
                        {(b.address || b.notes) && (
                          <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '3px' }}>
                            {[b.address, b.notes].filter(Boolean).join(' • ')}
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'center', fontSize: '0.8rem', color: '#334155' }}>
                        <div style={{ fontWeight: 700 }}>{b.manager_name || '—'}</div>
                        <div style={{ direction: 'ltr', color: '#64748b', fontSize: '0.76rem' }}>{b.phone || ''}</div>
                      </td>
                      <td style={{ textAlign: 'center', fontSize: '0.76rem', color: '#475569' }}>
                        <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                          <span style={{ background: '#f1f5f9', padding: '2px 6px', borderRadius: '6px', fontWeight: 700 }}>
                            يوميات: {b.stats?.daily_sheets ?? 0}
                          </span>
                          <span style={{ background: '#f0fdfa', padding: '2px 6px', borderRadius: '6px', fontWeight: 700, color: '#0f766e' }}>
                            موظفون: {b.stats?.employees ?? 0}
                          </span>
                          <span style={{ background: '#eff6ff', padding: '2px 6px', borderRadius: '6px', fontWeight: 700, color: '#1d4ed8' }}>
                            بنوك: {b.stats?.banks ?? 0}
                          </span>
                        </div>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 9px',
                            borderRadius: '999px',
                            fontSize: '0.75rem',
                            fontWeight: 800,
                            background: b.is_active ? '#dcfce7' : '#fee2e2',
                            color: b.is_active ? '#166534' : '#991b1b'
                          }}
                        >
                          {b.is_active ? 'نشط' : 'معطّل'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <div style={{ display: 'flex', gap: '0.3rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                          {canSwitchBranch && b.is_active && !isCurrent && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              style={{ padding: '0.25rem 0.55rem', fontSize: '0.75rem' }}
                              disabled={isBusy}
                              onClick={() => switchActiveBranch(b.id)}
                            >
                              🔄 فتح
                            </button>
                          )}
                          {canManageBranches && (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ padding: '0.25rem 0.55rem', fontSize: '0.75rem' }}
                                disabled={isBusy}
                                onClick={() => openEditForm(b)}
                              >
                                ✏️ تعديل
                              </button>
                              {!b.is_default && b.is_active && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
                                  title="تعيين كفرع افتراضي"
                                  disabled={isBusy}
                                  onClick={() => handleSetDefault(b)}
                                >
                                  ⭐
                                </button>
                              )}
                              {!b.is_default && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  style={{
                                    padding: '0.25rem 0.55rem',
                                    fontSize: '0.75rem',
                                    color: b.is_active ? '#b45309' : '#047857',
                                    borderColor: b.is_active ? '#fcd34d' : '#6ee7b7'
                                  }}
                                  disabled={isBusy}
                                  onClick={() => handleToggleStatus(b)}
                                >
                                  {b.is_active ? '⏸️ تعطيل' : '▶️ تفعيل'}
                                </button>
                              )}
                            </>
                          )}
                          {canDeleteBranches && !b.is_default && (
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
                              disabled={isBusy}
                              onClick={() => handleDeleteBranch(b)}
                            >
                              🗑️
                            </button>
                          )}
                        </div>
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
  );
}
