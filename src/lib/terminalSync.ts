export const TERMINAL_BROADCAST_CHANNEL = 'nadeem_terminal_revocation_v1';
export const TERMINAL_STORAGE_EVENT_KEY = 'nadeem_terminal_revocation_event';
export const ATTENDANCE_BROADCAST_CHANNEL = 'nadeem_attendance_updated_v1';
export const ATTENDANCE_STORAGE_EVENT_KEY = 'nadeem_attendance_updated_event';
export const COMPANY_SETTINGS_BROADCAST_CHANNEL = 'nadeem_company_settings_updated_v1';
export const COMPANY_SETTINGS_STORAGE_EVENT_KEY = 'nadeem_company_settings_updated_event';
export const TERMINAL_SESSION_TOKEN_KEY = 'nadeem_terminal_session_token';
export const TERMINAL_DEVICE_ID_KEY = 'nadeem_terminal_device_id';
export const TERMINAL_DEVICE_NAME_KEY = 'nadeem_terminal_device_name';

export function getBranchTerminalStorageKeys(branchId: number | string) {
  const cleanId = String(branchId || '').trim();
  if (!cleanId) {
    return {
      sessionTokenKey: TERMINAL_SESSION_TOKEN_KEY,
      deviceIdKey: TERMINAL_DEVICE_ID_KEY,
      deviceNameKey: TERMINAL_DEVICE_NAME_KEY
    };
  }
  return {
    sessionTokenKey: `${TERMINAL_SESSION_TOKEN_KEY}:branch:${cleanId}`,
    deviceIdKey: `${TERMINAL_DEVICE_ID_KEY}:branch:${cleanId}`,
    deviceNameKey: `${TERMINAL_DEVICE_NAME_KEY}:branch:${cleanId}`
  };
}

export interface TerminalRevocationPayload {
  type: 'REVOKED' | 'DELETED' | 'REVOKE_ALL';
  deviceId?: string;
  reason?: string;
  timestamp: number;
}

export function broadcastTerminalRevocation(payload: Omit<TerminalRevocationPayload, 'timestamp'>) {
  if (typeof window === 'undefined') return;
  const fullPayload: TerminalRevocationPayload = {
    ...payload,
    timestamp: Date.now()
  };

  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel(TERMINAL_BROADCAST_CHANNEL);
      ch.postMessage(fullPayload);
      ch.close();
    }
  } catch {
    // Ignore if BroadcastChannel is unavailable
  }

  try {
    localStorage.setItem(TERMINAL_STORAGE_EVENT_KEY, JSON.stringify(fullPayload));
  } catch {
    // Ignore storage quota errors
  }
}

export function broadcastAttendanceUpdated(employeeId: number, action: string) {
  if (typeof window === 'undefined') return;
  const payload = { employeeId, action, timestamp: Date.now() };
  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel(ATTENDANCE_BROADCAST_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {}
  try {
    localStorage.setItem(ATTENDANCE_STORAGE_EVENT_KEY, JSON.stringify(payload));
  } catch {}
}

export function broadcastCompanySettingsUpdated(settings: Record<string, any>) {
  if (typeof window === 'undefined') return;
  const payload = { settings, timestamp: Date.now() };
  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel(COMPANY_SETTINGS_BROADCAST_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {}
  try {
    localStorage.setItem(COMPANY_SETTINGS_STORAGE_EVENT_KEY, JSON.stringify(payload));
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent('company-settings-updated', { detail: settings }));
  } catch {}
}
