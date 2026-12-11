'use client';
// @ts-nocheck
import React, { useEffect } from 'react';
import HeaderSection from './HeaderSection';
import DailyJournalSection from './DailyJournalSection';
import SalesModuleSection from './SalesModuleSection';
import FinancialModulesSection from './FinancialModulesSection';
import SoldItemsLedgerSection from './SoldItemsLedgerSection';
import ChecksSection from './ChecksSection';
import BanksSection from './BanksSection';
import SettingsSection from './SettingsSection';
import SystemCommandsSection from './SystemCommandsSection';
import ModalsSection from './ModalsSection';
import { mountImageCompressor } from '@/lib/imageCompressor';
import { mountModulesController } from '@/controllers/modulesController';
import { mountDailyController } from '@/controllers/dailyController';
import {
  BRANCH_CHANGED_EVENT,
  installBranchFetchInterceptor,
  loadBranchesFromServer
} from '@/lib/branchClient';

export default function ErpDashboard() {
  useEffect(() => {
    // 0. Install global multi-branch fetch interceptor BEFORE mounting controllers
    installBranchFetchInterceptor();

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
      } catch (e) {
        tbody.innerHTML = '<tr><td colspan="7" style="color:red; text-align:center;">خطأ في تحميل الحسابات</td></tr>';
      }
    };

    document.getElementById('btnRefreshAccounts')?.addEventListener('click', (window as any).loadAccountsTab);

    // 4. Listen for Branch Switches: reset open details/caches immediately & reload active view
    const handleBranchChanged = async () => {
      // Close any open modals
      document.querySelectorAll('.modal-overlay.active, .modal.active').forEach((m) => {
        m.classList.remove('active');
        (m as HTMLElement).style.display = 'none';
      });

      // Reset open detail subviews in modules controller (supplier detail, employee detail, caches)
      if (typeof (window as any).resetModuleBranchState === 'function') {
        (window as any).resetModuleBranchState();
      }
      if (typeof (window as any).resetDailyBranchState === 'function') {
        (window as any).resetDailyBranchState();
      }

      // Reload branch-scoped settings (expense definitions, custom sales field names, company/branch branding)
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

      // Determine currently active tab and reload its data
      const activeTabEl = document.querySelector('.nav-tab.active') as HTMLElement | null;
      const activeTab = activeTabEl?.dataset?.tab || 'daily';

      if (activeTab === 'daily') {
        if (typeof (window as any).reloadDailyJournalForBranch === 'function') {
          await (window as any).reloadDailyJournalForBranch();
        } else if (typeof (window as any).initDailyJournal === 'function') {
          await (window as any).initDailyJournal();
        }
      } else if (typeof (window as any).switchTab === 'function') {
        (window as any).switchTab(activeTab);
      }
    };

    window.addEventListener(BRANCH_CHANGED_EVENT, handleBranchChanged);

    // 5. Boot sequence: resolve active branch from server first, then hydrate settings & daily journal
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
      if (typeof (window as any).initDailyJournal === 'function') {
        (window as any).initDailyJournal();
      }
    })();

    return () => {
      window.removeEventListener(BRANCH_CHANGED_EVENT, handleBranchChanged);
    };
  }, []);

  return (
    <div className="erp-nextjs-root" style={{ display: 'contents' }}>
      <HeaderSection />
      <main className="main-content">
        <DailyJournalSection />
        <SalesModuleSection />
        <FinancialModulesSection />
        <ChecksSection />
        <SoldItemsLedgerSection />
        <BanksSection />
        <SettingsSection />
        <SystemCommandsSection />
      </main>
      <ModalsSection />
    </div>
  );
}
