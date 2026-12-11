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

export default function BranchSwitcherBar() {
  const [branches, setBranches] = useState<BranchRecord[]>(() => getBranchesList());
  const [activeId, setActiveId] = useState<number | null>(() => getActiveBranchId());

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

    window.addEventListener(BRANCH_LIST_UPDATED_EVENT, handleListUpdate);
    window.addEventListener(BRANCH_CHANGED_EVENT, handleBranchChanged);
    return () => {
      window.removeEventListener(BRANCH_LIST_UPDATED_EVENT, handleListUpdate);
      window.removeEventListener(BRANCH_CHANGED_EVENT, handleBranchChanged);
    };
  }, []);

  const activeBranches = branches.filter((b) => b.is_active);
  const currentBranch =
    activeBranches.find((b) => Number(b.id) === Number(activeId)) ||
    activeBranches[0] ||
    branches[0] ||
    null;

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

  return (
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
            minWidth: '190px',
            padding: '0 0.65rem',
            borderRadius: '8px',
            border: '1.5px solid #3b82f6',
            background: '#ffffff',
            color: '#0f172a',
            fontWeight: 800,
            fontSize: '0.86rem',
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

        {/* Quick switch pills when there are multiple active branches */}
        {activeBranches.length > 1 && activeBranches.length <= 6 && (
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
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
        {currentBranch && (
          <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569' }}>
            البيانات المعروضة خاصة بـ <strong style={{ color: '#1e3a8a' }}>{currentBranch.name}</strong> فقط
          </span>
        )}
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={openBranchesManager}
          style={{
            height: '29px',
            padding: '0 0.65rem',
            fontSize: '0.78rem',
            fontWeight: 800,
            background: '#ffffff',
            borderColor: '#93c5fd',
            color: '#1d4ed8'
          }}
        >
          ⚙️ إدارة الفروع ({branches.length})
        </button>
      </div>
    </div>
  );
}
