'use client';

export interface BranchStats {
  daily_sheets: number;
  employees: number;
  banks: number;
  checks: number;
  suppliers: number;
}

export interface BranchRecord {
  id: number;
  code: string;
  name: string;
  phone: string;
  address: string;
  manager_name: string;
  notes: string;
  is_default: boolean;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
  stats?: BranchStats;
}

export const ACTIVE_BRANCH_STORAGE_KEY = 'erp_active_branch_id_v1';
export const BRANCH_CHANGED_EVENT = 'erp:branch-changed';
export const BRANCH_LIST_UPDATED_EVENT = 'erp:branches-updated';
const BRANCH_BROADCAST_CHANNEL = 'erp_branch_sync_v1';

let activeBranchIdMemory: number | null = null;
let branchesListMemory: BranchRecord[] = [];
let fetchInterceptorInstalled = false;
let originalFetchRef: typeof window.fetch | null = null;
let broadcastChannelRef: BroadcastChannel | null = null;

function readSavedBranchId(): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_BRANCH_STORAGE_KEY);
    const parsed = parseInt(String(raw || ''), 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function resetBranchClientMemory(): void {
  activeBranchIdMemory = null;
  branchesListMemory = [];
}

export function syncBranchWithAuthUser(user: {
  role?: string;
  permissions?: { all_branches?: boolean; allowed_branch_ids?: number[] };
} | null): void {
  if (!user || user.role === 'owner') return;
  const perms = user.permissions;
  if (!perms || perms.all_branches !== false) return;
  const allowed = Array.isArray(perms.allowed_branch_ids)
    ? perms.allowed_branch_ids.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (allowed.length === 0) return;

  const currentId = getActiveBranchId();
  if (!currentId || !allowed.includes(Number(currentId))) {
    const nextId = allowed[0];
    activeBranchIdMemory = nextId;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(ACTIVE_BRANCH_STORAGE_KEY, String(nextId));
      } catch {}
    }
  }
}

export function getActiveBranchId(): number | null {
  if (activeBranchIdMemory && activeBranchIdMemory > 0) return activeBranchIdMemory;
  const saved = readSavedBranchId();
  if (saved) {
    activeBranchIdMemory = saved;
    return saved;
  }
  const def = branchesListMemory.find((b) => b.is_default && b.is_active) || branchesListMemory.find((b) => b.is_active) || branchesListMemory[0];
  if (def?.id) {
    activeBranchIdMemory = def.id;
    return def.id;
  }
  return null;
}

export function getBranchesList(): BranchRecord[] {
  return branchesListMemory.slice();
}

export function getActiveBranch(): BranchRecord | null {
  const id = getActiveBranchId();
  if (id) {
    const found = branchesListMemory.find((b) => Number(b.id) === Number(id));
    if (found) return found;
  }
  return branchesListMemory.find((b) => b.is_default) || branchesListMemory[0] || null;
}

export function branchStorageKey(baseKey: string, explicitBranchId?: number | null): string {
  const bid = explicitBranchId && explicitBranchId > 0 ? explicitBranchId : (getActiveBranchId() || 1);
  return `${baseKey}:branch:${bid}`;
}

export function getBranchLocalItem(baseKey: string, explicitBranchId?: number | null): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(branchStorageKey(baseKey, explicitBranchId));
  } catch {
    return null;
  }
}

export function setBranchLocalItem(baseKey: string, value: string, explicitBranchId?: number | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(branchStorageKey(baseKey, explicitBranchId), value);
  } catch {}
}

export function removeBranchLocalItem(baseKey: string, explicitBranchId?: number | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(branchStorageKey(baseKey, explicitBranchId));
  } catch {}
}

export function applyActiveBranchBranding(branch: BranchRecord | null): void {
  if (typeof document === 'undefined' || !branch) return;
  const branchName = String(branch.name || '').trim();
  if (!branchName) return;

  const headerNameEl = document.getElementById('headerCompanyName');
  if (headerNameEl) headerNameEl.textContent = branchName;

  const printTitleEl = document.getElementById('printCompanyTitle');
  if (printTitleEl) printTitleEl.textContent = branchName;

  document.title = `${branchName} — نظام دفتر اليومية والحسابات`;

  // Update QR Terminal link to include the active branch ID
  const terminalLink = document.getElementById('headerTerminalLink') as HTMLAnchorElement | null;
  if (terminalLink) {
    terminalLink.href = `/terminal?branch=${encodeURIComponent(String(branch.id))}`;
  }

  // Update Settings single-branch backup link & label
  const backupBranchBtn = document.getElementById('btnBackupActiveBranch') as HTMLAnchorElement | null;
  if (backupBranchBtn) {
    backupBranchBtn.href = `/api/backup?scope=branch&branchId=${encodeURIComponent(String(branch.id))}`;
  }
  const backupBranchNameEl = document.getElementById('backupActiveBranchLabel');
  if (backupBranchNameEl) {
    backupBranchNameEl.textContent = `${branchName} (${branch.code})`;
  }

  // Update active branch indicator in Settings general panel
  const activeBranchInfoEl = document.getElementById('settingsActiveBranchBadge');
  if (activeBranchInfoEl) {
    activeBranchInfoEl.textContent = `${branchName} — ${branch.code}`;
  }
}

export function installBranchFetchInterceptor(): void {
  if (typeof window === 'undefined' || fetchInterceptorInstalled) return;
  fetchInterceptorInstalled = true;
  originalFetchRef = window.fetch.bind(window);

  window.fetch = function patchedBranchFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const rawFetch = originalFetchRef || fetch;
    try {
      let urlStr = '';
      if (typeof input === 'string') {
        urlStr = input;
      } else if (input instanceof URL) {
        urlStr = input.toString();
      } else if (input && typeof (input as Request).url === 'string') {
        urlStr = (input as Request).url;
      }

      const isSameOriginApi =
        urlStr.startsWith('/api/') ||
        (typeof window !== 'undefined' && urlStr.startsWith(`${window.location.origin}/api/`));

      if (isSameOriginApi) {
        const activeId = getActiveBranchId();
        let nextInit: RequestInit | undefined = init;
        if (activeId && activeId > 0) {
          const hasExplicitQuery = /[?&](branchId|branch_id)=/i.test(urlStr);
          const headers = new Headers(
            init?.headers || (typeof input !== 'string' && !(input instanceof URL) ? (input as Request).headers : undefined)
          );
          if (!headers.has('X-Branch-Id') && !hasExplicitQuery) {
            headers.set('X-Branch-Id', String(activeId));
          }
          nextInit = { ...(init || {}), headers };
        }

        const isAuthEndpoint =
          urlStr.includes('/api/auth/login') ||
          urlStr.includes('/api/auth/change-password-on-login') ||
          urlStr.includes('/api/auth/me') ||
          urlStr.includes('/api/auth/public-info');
        const responsePromise = rawFetch(input, nextInit);
        if (!isAuthEndpoint) {
          responsePromise
            .then(async (res) => {
              if (res.status === 401) {
                const cloned = res.clone();
                const payload = await cloned.json().catch(() => null);
                if (payload?.auth_required) {
                  window.dispatchEvent(
                    new CustomEvent('erp:auth-expired', {
                      detail: { message: payload.error || 'انتهت جلسة الدخول — يرجى تسجيل الدخول مجدداً' }
                    })
                  );
                }
              } else if (res.status === 403) {
                const cloned = res.clone();
                const payload = await cloned.json().catch(() => null);
                if (payload?.forbidden && payload?.error && typeof (window as any).showToast === 'function') {
                  (window as any).showToast(payload.error);
                }
              }
            })
            .catch(() => {});
        }
        return responsePromise;
      }
    } catch {
      // Fallback safely to original fetch
    }
    return rawFetch(input, init);
  };

  // Expose helper globals for non-React legacy controllers
  (window as any).__erpBranchClient = {
    getActiveBranchId,
    getActiveBranch,
    getBranchesList,
    switchActiveBranch,
    loadBranchesFromServer,
    branchStorageKey,
    getBranchLocalItem,
    setBranchLocalItem,
    removeBranchLocalItem,
    BRANCH_CHANGED_EVENT,
    BRANCH_LIST_UPDATED_EVENT
  };

  // Cross-tab sync via BroadcastChannel
  try {
    if ('BroadcastChannel' in window && !broadcastChannelRef) {
      broadcastChannelRef = new BroadcastChannel(BRANCH_BROADCAST_CHANNEL);
      broadcastChannelRef.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg) return;
        if (msg.type === 'branches_updated') {
          loadBranchesFromServer(false);
        }
      };
    }
  } catch {}
}

export function setBranchesList(list: BranchRecord[]): void {
  branchesListMemory = Array.isArray(list) ? list : [];
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(BRANCH_LIST_UPDATED_EVENT, { detail: { branches: branchesListMemory } }));
  }
}

export async function loadBranchesFromServer(emitBranchChangeIfCorrected = false): Promise<BranchRecord[]> {
  installBranchFetchInterceptor();
  try {
    const res = await (originalFetchRef || fetch)('/api/branches', { cache: 'no-store' });
    const data = await res.json();
    const list: BranchRecord[] = Array.isArray(data?.branches) ? data.branches : [];
    branchesListMemory = list;

    const currentSavedId = getActiveBranchId();
    const matched = list.find((b) => Number(b.id) === Number(currentSavedId) && b.is_active);
    const fallback =
      list.find((b) => b.is_default && b.is_active) ||
      list.find((b) => b.is_active) ||
      list[0] ||
      null;

    const prevId = activeBranchIdMemory;
    const resolvedBranch = matched || fallback;

    if (resolvedBranch) {
      activeBranchIdMemory = Number(resolvedBranch.id);
      try {
        window.localStorage.setItem(ACTIVE_BRANCH_STORAGE_KEY, String(resolvedBranch.id));
      } catch {}
      applyActiveBranchBranding(resolvedBranch);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(BRANCH_LIST_UPDATED_EVENT, {
          detail: { branches: list, activeBranch: resolvedBranch }
        })
      );
      if (emitBranchChangeIfCorrected && prevId && resolvedBranch && prevId !== resolvedBranch.id) {
        window.dispatchEvent(
          new CustomEvent(BRANCH_CHANGED_EVENT, {
            detail: { branchId: resolvedBranch.id, branch: resolvedBranch, previousBranchId: prevId }
          })
        );
      }
    }

    return list;
  } catch (err) {
    console.error('Failed to load branches:', err);
    return branchesListMemory;
  }
}

export function notifyBranchesUpdated(): void {
  try {
    broadcastChannelRef?.postMessage({ type: 'branches_updated', at: Date.now() });
  } catch {}
}

export function switchActiveBranch(branchId: number, options: { silent?: boolean } = {}): BranchRecord | null {
  const numId = Number(branchId);
  const target = branchesListMemory.find((b) => Number(b.id) === numId);
  if (!target) return null;
  if (!target.is_active) {
    if (typeof (window as any).showToast === 'function') {
      (window as any).showToast('لا يمكن التبديل إلى فرع معطّل — قم بتفعيله أولاً من إدارة الفروع', 'error');
    }
    return null;
  }

  const prevId = activeBranchIdMemory;
  activeBranchIdMemory = numId;
  try {
    window.localStorage.setItem(ACTIVE_BRANCH_STORAGE_KEY, String(numId));
  } catch {}

  applyActiveBranchBranding(target);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(BRANCH_CHANGED_EVENT, {
        detail: { branchId: numId, branch: target, previousBranchId: prevId }
      })
    );
    window.dispatchEvent(
      new CustomEvent(BRANCH_LIST_UPDATED_EVENT, {
        detail: { branches: branchesListMemory, activeBranch: target }
      })
    );

    if (!options.silent && typeof (window as any).showToast === 'function') {
      (window as any).showToast(`🏢 تم التبديل إلى فرع: ${target.name}`, 'success');
    }
  }

  return target;
}
