export const TERMINAL_BROADCAST_CHANNEL = 'nadeem_terminal_revocation_v1';
export const TERMINAL_STORAGE_EVENT_KEY = 'nadeem_terminal_revocation_event';
export const TERMINAL_SESSION_TOKEN_KEY = 'nadeem_terminal_session_token';
export const TERMINAL_DEVICE_ID_KEY = 'nadeem_terminal_device_id';
export const TERMINAL_DEVICE_NAME_KEY = 'nadeem_terminal_device_name';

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
