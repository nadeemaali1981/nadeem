'use client';

import {
  ALL_ERP_PAGE_KEYS,
  ErpActionPermissions,
  ErpPageKey,
  ErpPermissions,
  ErpRoleKey
} from './authPermissions';

export interface ClientErpUser {
  id: number;
  username: string;
  full_name: string;
  role: ErpRoleKey;
  employee_id: number | null;
  employee_name?: string;
  employee_code?: string;
  is_active: boolean;
  permissions: ErpPermissions;
  notes: string;
  last_login_at: string | null;
  is_default_password?: boolean;
}

export const AUTH_CHANGED_EVENT = 'erp:auth-changed';
export const AUTH_EXPIRED_EVENT = 'erp:auth-expired';

let currentUserMemory: ClientErpUser | null = null;

export function getCurrentErpUser(): ClientErpUser | null {
  return currentUserMemory;
}

export function canAccessPage(pageKey: string, user: ClientErpUser | null = currentUserMemory): boolean {
  if (!user) return false;
  if (user.role === 'owner') return true;
  return Array.isArray(user.permissions?.pages) && user.permissions.pages.includes(pageKey as ErpPageKey);
}

export function canPerformAction(
  actionKey: keyof ErpActionPermissions,
  user: ClientErpUser | null = currentUserMemory
): boolean {
  if (!user) return false;
  if (user.role === 'owner') return true;
  return Boolean(user.permissions?.actions?.[actionKey]);
}

export function getFirstAllowedPage(user: ClientErpUser | null = currentUserMemory): ErpPageKey {
  if (!user || user.role === 'owner') return 'daily';
  const pages = Array.isArray(user.permissions?.pages) ? user.permissions.pages : [];
  for (const key of ALL_ERP_PAGE_KEYS) {
    if (pages.includes(key)) return key;
  }
  return 'daily';
}

export function applyAuthPermissionsToDom(user: ClientErpUser | null = currentUserMemory): void {
  if (typeof document === 'undefined') return;
  const body = document.body;
  if (!user) {
    body.classList.remove(
      'erp-no-delete',
      'erp-read-only',
      'erp-no-print',
      'erp-no-branch-switch',
      'erp-can-manage-users',
      'erp-is-owner'
    );
    return;
  }

  const isOwner = user.role === 'owner';
  const canEdit = isOwner || canPerformAction('can_create_edit', user);
  const canDelete = isOwner || canPerformAction('can_delete', user);
  const canPrint = isOwner || canPerformAction('can_view_reports_summary', user);
  const canSwitchBranches =
    isOwner ||
    (canPerformAction('can_switch_branches', user) &&
      (user.permissions?.all_branches !== false || (user.permissions?.allowed_branch_ids?.length || 0) > 1));
  const canManageUsers = isOwner || canPerformAction('can_manage_users', user);

  body.classList.toggle('erp-read-only', !canEdit);
  body.classList.toggle('erp-no-delete', !canDelete);
  body.classList.toggle('erp-no-print', !canPrint);
  body.classList.toggle('erp-no-branch-switch', !canSwitchBranches);
  body.classList.toggle('erp-can-manage-users', canManageUsers);
  body.classList.toggle('erp-is-owner', isOwner);

  // Filter top navigation tabs
  document.querySelectorAll('.nav-tab').forEach((el) => {
    const tabKey = (el as HTMLElement).dataset.tab || '';
    const allowed = canAccessPage(tabKey, user);
    (el as HTMLElement).style.display = allowed ? '' : 'none';
  });

  // Hide print button if user cannot export/print
  const btnPrint = document.getElementById('btnPrint');
  if (btnPrint) btnPrint.style.display = canPrint ? '' : 'none';

  // Hide manual save button if read-only
  const btnSave = document.getElementById('btnSaveManual');
  if (btnSave) btnSave.style.display = canEdit ? '' : 'none';

  // Hide Users & Permissions settings sub-tab if not authorized
  const usersSecBtn = document.querySelector('.settings-nav-btn[data-sec="sec_users_permissions"]') as HTMLElement | null;
  if (usersSecBtn) {
    usersSecBtn.style.display = canManageUsers ? '' : 'none';
  }

  // Hide consolidated all-branches toggles if restricted
  const hideAllScope =
    !isOwner &&
    (!canPerformAction('can_switch_branches', user) || user.permissions?.all_branches === false);
  document.querySelectorAll('.branch-scope-toggle').forEach((el) => {
    (el as HTMLElement).style.display = hideAllScope ? 'none' : '';
  });

  // Hide backup / historical re-seed controls in Settings if not authorized
  const backupCard = document.getElementById('settingsBackupCard');
  if (backupCard) backupCard.style.display = canPrint || isOwner ? '' : 'none';
  const backupBranchBtn = document.getElementById('btnBackupActiveBranch');
  if (backupBranchBtn) backupBranchBtn.style.display = canPrint ? 'inline-flex' : 'none';
  const backupAllBtn = document.getElementById('btnBackupAllBranches');
  if (backupAllBtn) backupAllBtn.style.display = canPrint && !hideAllScope ? 'inline-flex' : 'none';
  const reseedBox = document.getElementById('settingsReseedHistoricalBox');
  if (reseedBox) reseedBox.style.display = isOwner ? '' : 'none';

  // Hide read-only settings save buttons
  const saveCompBtn = document.getElementById('btnSaveCompanySettings');
  if (saveCompBtn) saveCompBtn.style.display = canEdit ? '' : 'none';
  const saveCashCustodyBtn = document.getElementById('btnSaveCashCustodyOpening');
  if (saveCashCustodyBtn) saveCashCustodyBtn.style.display = canEdit ? 'inline-flex' : 'none';
  const saveCashMoveBtn = document.getElementById('btnSaveCashMovement');
  if (saveCashMoveBtn) saveCashMoveBtn.style.display = canEdit ? 'inline-flex' : 'none';
}

export function setCurrentErpUser(user: ClientErpUser | null): void {
  currentUserMemory = user;
  if (typeof window !== 'undefined') {
    (window as any).__erpAuthUser = user;
    (window as any).__erpCanAccessPage = (pageKey: string) => canAccessPage(pageKey, currentUserMemory);
    (window as any).__erpCanPerformAction = (actionKey: keyof ErpActionPermissions) =>
      canPerformAction(actionKey, currentUserMemory);
    (window as any).__erpApplyAuthPermissionsToDom = () => applyAuthPermissionsToDom(currentUserMemory);
    applyAuthPermissionsToDom(user);
    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT, { detail: { user } }));
  }
}

export async function fetchCurrentSessionUser(): Promise<ClientErpUser | null> {
  try {
    const res = await fetch('/api/auth/me', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.authenticated && data?.user) {
      setCurrentErpUser(data.user);
      return data.user;
    }
  } catch {}
  setCurrentErpUser(null);
  return null;
}

export async function logoutErpUser(): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } catch {}
  setCurrentErpUser(null);
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}
