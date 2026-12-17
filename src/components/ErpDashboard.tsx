'use client';
// @ts-nocheck
import React, { useEffect, useState } from 'react';
import HeaderSection from './HeaderSection';
import DailyJournalSection from './DailyJournalSection';
import PosSection from './pos/PosSection';
import SalesModuleSection from './SalesModuleSection';
import FinancialModulesSection from './FinancialModulesSection';
import SoldItemsLedgerSection from './SoldItemsLedgerSection';
import GoodsCostSection from './GoodsCostSection';
import ChecksSection from './ChecksSection';
import BanksSection from './BanksSection';
import SettingsSection from './SettingsSection';
import SystemCommandsSection from './SystemCommandsSection';
import ModalsSection from './ModalsSection';
import AuthLoginScreen from './AuthLoginScreen';
import { mountImageCompressor } from '@/lib/imageCompressor';
import { mountModulesController } from '@/controllers/modulesController';
import { mountDailyController } from '@/controllers/dailyController';
import {
  BRANCH_CHANGED_EVENT,
  installBranchFetchInterceptor,
  loadBranchesFromServer,
  resetBranchClientMemory,
  syncBranchWithAuthUser
} from '@/lib/branchClient';
import {
  applyAuthPermissionsToDom,
  AUTH_CHANGED_EVENT,
  AUTH_EXPIRED_EVENT,
  canAccessPage,
  ClientErpUser,
  fetchCurrentSessionUser,
  getFirstAllowedPage,
  setCurrentErpUser
} from '@/lib/authClient';

function ErpWorkspaceShell({ user }: { user: ClientErpUser }) {
  useEffect(() => {
    // 0. Sync stored active branch with this user's allowed branches BEFORE installing interceptor / mounting controllers
    syncBranchWithAuthUser(user);
    installBranchFetchInterceptor();

    // 0.5 Apply role/page/action permissions to DOM BEFORE controllers boot
    applyAuthPermissionsToDom(user);
    if (!canAccessPage('daily', user)) {
      const dailyEl = document.getElementById('tabDailyView');
      if (dailyEl) dailyEl.style.display = 'none';
    }

    // 1. Mount TypeScript ERP Controllers & Smart WebP Image Compression Engine
    mountImageCompressor();
    mountModulesController();
    mountDailyController();

    // 2. Bind Navigation Tab Switching
    const tabs = document.querySelectorAll('.nav-tab');
    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        const target = (tab as HTMLElement).dataset.tab;
        if (typeof (window as any).switchTab === 'function') {
          (window as any).switchTab(target);
        }
      });
    });

    // 3. Bind Accounts Tab Loader
    (window as any).loadAccountsTab = async function () {
      const tbody = document.getElementById('accountsTableBody');
      if (!tbody) return;
      try {
        const res = await fetch('/api/accounts');
        const data = await res.json();
        tbody.innerHTML = '';
        const typeNames: Record<string, string> = {
          asset: 'أصول',
          liability: 'خصوم / التزامات',
          equity: 'حقوق ملكية',
          revenue: 'إيرادات',
          expense: 'مصروفات'
        };
        if (Array.isArray(data)) {
          data.forEach((acc: any) => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
              <td style="font-weight:700;">${acc.code}</td>
              <td style="font-weight:600;">${acc.name}</td>
              <td>${typeNames[acc.type] || acc.type}</td>
              <td><span class="badge">${acc.nature === 'debit' ? 'مدين' : 'دائن'}</span></td>
              <td style="text-align:left; direction:ltr;">${(acc.total_debit || 0).toFixed(2)}</td>
              <td style="text-align:left; direction:ltr;">${(acc.total_credit || 0).toFixed(2)}</td>
              <td style="text-align:left; direction:ltr; font-weight:700; color:#1e3a8a;">${(acc.current_balance || 0).toFixed(2)}</td>
            `;
            tbody.appendChild(tr);
          });
        }
      } catch (e) {
        tbody.innerHTML = '<tr><td colspan="7" style="color:red; text-align:center;">خطأ في تحميل الحسابات</td></tr>';
      }
    };

    document.getElementById('btnRefreshAccounts')?.addEventListener('click', (window as any).loadAccountsTab);

    // 4. Listen for Branch Switches: reset open details/caches immediately & reload active view
    const handleBranchChanged = async () => {
      document.querySelectorAll('.modal-overlay.active, .modal.active').forEach((m) => {
        m.classList.remove('active');
        (m as HTMLElement).style.display = 'none';
      });

      if (typeof (window as any).resetModuleBranchState === 'function') {
        (window as any).resetModuleBranchState();
      }
      if (typeof (window as any).resetDailyBranchState === 'function') {
        (window as any).resetDailyBranchState();
      }

      if (typeof (window as any).loadCompanySystemSettings === 'function') {
        await (window as any).loadCompanySystemSettings(true);
      }
      if (typeof (window as any).syncExpenseDefinitionsFromServer === 'function') {
        await (window as any).syncExpenseDefinitionsFromServer();
      }
      if (typeof (window as any).loadCustomSalesFieldNamesFromServer === 'function') {
        await (window as any).loadCustomSalesFieldNamesFromServer();
      } else if (typeof (window as any).applyCustomFieldNames === 'function') {
        (window as any).applyCustomFieldNames();
      }

      const activeTabEl = document.querySelector('.nav-tab.active') as HTMLElement | null;
      const activeTab = activeTabEl?.dataset?.tab || getFirstAllowedPage(user);

      if (activeTab === 'daily' && canAccessPage('daily', user)) {
        if (typeof (window as any).reloadDailyJournalForBranch === 'function') {
          await (window as any).reloadDailyJournalForBranch();
        } else if (typeof (window as any).initDailyJournal === 'function') {
          await (window as any).initDailyJournal();
        }
      } else if (typeof (window as any).switchTab === 'function') {
        (window as any).switchTab(canAccessPage(activeTab, user) ? activeTab : getFirstAllowedPage(user));
      }
      applyAuthPermissionsToDom(user);
    };

    window.addEventListener(BRANCH_CHANGED_EVENT, handleBranchChanged);

    // 5. Boot sequence: resolve active branch from server first, then hydrate settings & first allowed tab
    (async () => {
      await loadBranchesFromServer(false);
      if (typeof (window as any).loadCompanySystemSettings === 'function') {
        await (window as any).loadCompanySystemSettings(true);
      }
      if (typeof (window as any).loadCustomSalesFieldNamesFromServer === 'function') {
        await (window as any).loadCustomSalesFieldNamesFromServer();
      } else if (typeof (window as any).applyCustomFieldNames === 'function') {
        (window as any).applyCustomFieldNames();
      }

      const firstTab = getFirstAllowedPage(user);
      if (firstTab === 'daily') {
        if (typeof (window as any).initDailyJournal === 'function') {
          await (window as any).initDailyJournal();
        }
      } else if (typeof (window as any).switchTab === 'function') {
        (window as any).switchTab(firstTab);
      }
      applyAuthPermissionsToDom(user);
    })();

    return () => {
      window.removeEventListener(BRANCH_CHANGED_EVENT, handleBranchChanged);
      (window as any).__dailyJournalMounted = false;
    };
  }, [user.id]);

  useEffect(() => {
    applyAuthPermissionsToDom(user);
  }, [user]);

  return (
    <div className="erp-nextjs-root" style={{ display: 'contents' }}>
      <HeaderSection />
      <main className="main-content">
        <DailyJournalSection />
        <PosSection />
        <SalesModuleSection />
        <FinancialModulesSection />
        <ChecksSection />
        <SoldItemsLedgerSection />
        <GoodsCostSection />
        <BanksSection />
        <SettingsSection />
        <SystemCommandsSection />
      </main>
      <ModalsSection />
    </div>
  );
}

export default function ErpDashboard() {
  const [authStatus, setAuthStatus] = useState<'checking' | 'unauthenticated' | 'authenticated'>('checking');
  const [currentUser, setCurrentUser] = useState<ClientErpUser | null>(null);
  const [expiredReason, setExpiredReason] = useState('');

  useEffect(() => {
    let mounted = true;
    fetchCurrentSessionUser().then((u) => {
      if (!mounted) return;
      if (u) {
        setCurrentUser(u);
        setAuthStatus('authenticated');
      } else {
        setCurrentUser(null);
        setAuthStatus('unauthenticated');
      }
    });

    const handleExpired = (ev: Event) => {
      const msg = (ev as CustomEvent)?.detail?.message || 'انتهت جلسة الدخول — يرجى تسجيل الدخول مجدداً';
      resetBranchClientMemory();
      setCurrentErpUser(null);
      setCurrentUser(null);
      setExpiredReason(msg);
      setAuthStatus('unauthenticated');
    };

    const handleAuthChanged = (ev: Event) => {
      const nextUser = (ev as CustomEvent)?.detail?.user as ClientErpUser | null | undefined;
      if (nextUser) {
        syncBranchWithAuthUser(nextUser);
        setCurrentUser(nextUser);
      }
    };

    window.addEventListener(AUTH_EXPIRED_EVENT, handleExpired);
    window.addEventListener(AUTH_CHANGED_EVENT, handleAuthChanged);
    return () => {
      mounted = false;
      window.removeEventListener(AUTH_EXPIRED_EVENT, handleExpired);
      window.removeEventListener(AUTH_CHANGED_EVENT, handleAuthChanged);
    };
  }, []);

  if (authStatus === 'checking') {
    return (
      <div
        dir="rtl"
        style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '0.85rem',
          background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
          color: '#ffffff'
        }}
      >
        <div style={{ fontSize: '2.2rem' }}>🔐</div>
        <div style={{ fontSize: '1.05rem', fontWeight: 800 }}>جاري التحقق من جلسة الدخول والصلاحيات...</div>
      </div>
    );
  }

  if (authStatus !== 'authenticated' || !currentUser) {
    return (
      <AuthLoginScreen
        expiredReason={expiredReason}
        onSuccess={(u) => {
          setExpiredReason('');
          setCurrentUser(u);
          setAuthStatus('authenticated');
        }}
      />
    );
  }

  return <ErpWorkspaceShell key={currentUser.id} user={currentUser} />;
}
