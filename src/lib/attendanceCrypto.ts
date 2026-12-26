import crypto from 'node:crypto';

let persistentDbHmacSecret = '';

export function setPersistentAttendanceHmacSecret(secret: string): void {
  const clean = String(secret || '').trim();
  if (clean.length >= 16) {
    persistentDbHmacSecret = clean;
  }
}

function getLegacyEnvHmacSecrets(): string[] {
  const list: string[] = [];
  const rawDbUrl = String(process.env.DATABASE_URL || '').trim();
  if (rawDbUrl) {
    list.push(crypto.createHash('sha256').update(`nadeem-qr-hmac-v2::${rawDbUrl}`).digest('hex'));
    const sanitized = rawDbUrl.replace(/:\[([^\]]+)\]@/, ':$1@');
    if (sanitized !== rawDbUrl) {
      list.push(crypto.createHash('sha256').update(`nadeem-qr-hmac-v2::${sanitized}`).digest('hex'));
    }
  }
  const supaUrl = String(process.env.SUPABASE_URL || '').trim();
  if (supaUrl) {
    list.push(crypto.createHash('sha256').update(`nadeem-qr-hmac-v2::${supaUrl}`).digest('hex'));
  }
  list.push(
    crypto.createHash('sha256').update('nadeem-qr-hmac-v2::nadeem-erp-default-attendance-secret').digest('hex')
  );
  return list;
}

function getHmacSecret(): string {
  if (process.env.ATTENDANCE_HMAC_SECRET && process.env.ATTENDANCE_HMAC_SECRET.trim().length >= 16) {
    return process.env.ATTENDANCE_HMAC_SECRET.trim();
  }
  if (process.env.QR_HMAC_SECRET && process.env.QR_HMAC_SECRET.trim().length >= 16) {
    return process.env.QR_HMAC_SECRET.trim();
  }
  if (persistentDbHmacSecret && persistentDbHmacSecret.length >= 16) {
    return persistentDbHmacSecret;
  }
  const seed = process.env.DATABASE_URL || process.env.SUPABASE_URL || 'nadeem-erp-default-attendance-secret';
  return crypto.createHash('sha256').update(`nadeem-qr-hmac-v2::${seed}`).digest('hex');
}

function getCandidateHmacSecrets(): string[] {
  const set = new Set<string>();
  const primary = getHmacSecret();
  if (primary) set.add(primary);
  if (persistentDbHmacSecret && persistentDbHmacSecret.length >= 16) {
    set.add(persistentDbHmacSecret);
  }
  if (process.env.ATTENDANCE_HMAC_SECRET && process.env.ATTENDANCE_HMAC_SECRET.trim().length >= 16) {
    set.add(process.env.ATTENDANCE_HMAC_SECRET.trim());
  }
  if (process.env.QR_HMAC_SECRET && process.env.QR_HMAC_SECRET.trim().length >= 16) {
    set.add(process.env.QR_HMAC_SECRET.trim());
  }
  for (const legacy of getLegacyEnvHmacSecrets()) {
    if (legacy) set.add(legacy);
  }
  return Array.from(set);
}

function toBase64Url(input: string | Buffer): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): string {
  let str = input.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4 !== 0) str += '=';
  return Buffer.from(str, 'base64').toString('utf8');
}

function hmacSignWith(data: string, secret: string): string {
  return toBase64Url(crypto.createHmac('sha256', secret).update(data).digest());
}

function hmacSign(data: string): string {
  return hmacSignWith(data, getHmacSecret());
}

function hmacVerifyAny(data: string, signature: string): boolean {
  const candidates = getCandidateHmacSecrets();
  for (const secret of candidates) {
    const expected = hmacSignWith(data, secret);
    if (safeEqual(signature, expected)) return true;
  }
  return false;
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ------------------------------------------------------------------
// 1. Dynamic Branch-Isolated QR Token: SHOP2_<base64url(payload)>.<signature>
// ------------------------------------------------------------------
export interface QrPayload {
  ts: number;     // timestamp in milliseconds
  nonce: string;  // cryptographically random nonce
  did: string;    // authorized terminal deviceId
  bid?: number;   // branchId (cryptographically bound to prevent cross-branch reuse)
}

function buildQrSigningMaterial(payloadB64: string, branchId?: number | null, branchSalt?: string): string {
  const bid = Number(branchId || 0);
  if (bid > 0) {
    const salt = String(branchSalt || '').trim();
    return salt ? `SHOP2:B${bid}:${salt}:${payloadB64}` : `SHOP2:B${bid}:${payloadB64}`;
  }
  return `SHOP2:${payloadB64}`;
}

export function signQrToken(
  deviceId: string,
  nowMs: number = Date.now(),
  branchId?: number | null,
  branchSalt?: string
): { token: string; ts: number; nonce: string } {
  const nonce = crypto.randomBytes(10).toString('hex');
  const bid = Number(branchId || 0);
  const payload: QrPayload = {
    ts: nowMs,
    nonce,
    did: deviceId,
    ...(bid > 0 ? { bid } : {})
  };
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const signature = hmacSign(buildQrSigningMaterial(payloadB64, bid > 0 ? bid : null, branchSalt));
  return {
    token: `SHOP2_${payloadB64}.${signature}`,
    ts: nowMs,
    nonce
  };
}

export interface VerifyQrResult {
  valid: boolean;
  expired?: boolean;
  branchMismatch?: boolean;
  qrBranchId?: number;
  ts?: number;
  nonce?: string;
  deviceId?: string;
  ageMs?: number;
  error?: string;
}

export function extractQrTokenString(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('SHOP2_')) return trimmed;
  // Support direct phone-camera URLs like https://domain/q?b=1&t=SHOP2_... or /employee/attendance?qr=SHOP2_...
  try {
    if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
      const parsed = new URL(trimmed, 'http://localhost');
      const fromParam = parsed.searchParams.get('t') || parsed.searchParams.get('qr') || parsed.searchParams.get('token') || '';
      if (fromParam.trim().startsWith('SHOP2_')) return fromParam.trim();
    }
  } catch {}
  const match = trimmed.match(/SHOP2_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
  return match ? match[0] : trimmed;
}

export function extractQrBranchHint(rawInput: string): number | null {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;
  try {
    if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
      const parsed = new URL(trimmed, 'http://localhost');
      const bParam = Number(parsed.searchParams.get('b') || parsed.searchParams.get('branch') || 0);
      if (bParam > 0) return bParam;
    }
  } catch {}
  const token = extractQrTokenString(trimmed);
  if (token.startsWith('SHOP2_')) {
    const body = token.slice('SHOP2_'.length);
    const dotIdx = body.indexOf('.');
    if (dotIdx > 0) {
      try {
        const parsed = JSON.parse(fromBase64Url(body.slice(0, dotIdx)));
        const bid = Number(parsed?.bid || 0);
        if (bid > 0) return bid;
      } catch {}
    }
  }
  return null;
}

export function verifyQrToken(
  rawToken: string,
  ttlSeconds: number = 22,
  expectedBranchId?: number | null,
  expectedBranchSalt?: string
): VerifyQrResult {
  const token = extractQrTokenString(rawToken);
  if (!token.startsWith('SHOP2_')) {
    return { valid: false, error: 'صيغة رمز QR غير صالحة — يجب مسح الرمز المباشر من شاشة المحل' };
  }

  const body = token.slice('SHOP2_'.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx === body.length - 1) {
    return { valid: false, error: 'رمز QR تالف أو غير مكتمل' };
  }

  const payloadB64 = body.slice(0, dotIdx);
  const signature = body.slice(dotIdx + 1);

  let payload: QrPayload;
  try {
    payload = JSON.parse(fromBase64Url(payloadB64));
  } catch {
    return { valid: false, error: 'تعذر قراءة بيانات رمز QR' };
  }

  if (typeof payload.ts !== 'number' || !payload.nonce || typeof payload.nonce !== 'string') {
    return { valid: false, error: 'بيانات رمز QR ناقصة أو غير صالحة' };
  }

  const payloadBranchId = Number(payload.bid || 0);
  const expBid = Number(expectedBranchId || 0);

  if (expBid > 0 && payloadBranchId > 0 && payloadBranchId !== expBid) {
    return {
      valid: false,
      branchMismatch: true,
      qrBranchId: payloadBranchId,
      deviceId: payload.did || '',
      error: '⛔ رمز QR هذا خاص بشاشة فرع آخر غير الفرع التابع له الموظف!'
    };
  }

  // Verify signature strictly with branch-scoped material when bid is present (fallback to legacy only for pre-upgrade tokens without bid)
  let sigOk = false;
  if (payloadBranchId > 0) {
    const salt = String(expectedBranchSalt || '').trim();
    if (salt && hmacVerifyAny(buildQrSigningMaterial(payloadB64, payloadBranchId, salt), signature)) {
      sigOk = true;
    } else if (!salt && hmacVerifyAny(buildQrSigningMaterial(payloadB64, payloadBranchId), signature)) {
      sigOk = true;
    }
  } else {
    sigOk = hmacVerifyAny(`SHOP2:${payloadB64}`, signature);
  }

  if (!sigOk) {
    return {
      valid: false,
      qrBranchId: payloadBranchId > 0 ? payloadBranchId : undefined,
      error: 'فشل التحقق التشفيري من رمز QR (توقيع غير صالح أو يخص فرعاً آخر)'
    };
  }

  const clampedTtl = Math.min(25, Math.max(15, Number(ttlSeconds) || 22));
  const ageMs = Date.now() - payload.ts;

  if (ageMs < -5000) {
    return { valid: false, error: 'توقيت رمز QR غير متطابق مع الخادم' };
  }

  if (ageMs > clampedTtl * 1000) {
    return {
      valid: false,
      expired: true,
      qrBranchId: payloadBranchId > 0 ? payloadBranchId : undefined,
      ageMs,
      error: `انتهت صلاحية رمز QR (${Math.round(ageMs / 1000)} ثانية) — يرجى مسح الرمز المتجدد مباشرة من شاشة المحل`
    };
  }

  return {
    valid: true,
    qrBranchId: payloadBranchId > 0 ? payloadBranchId : undefined,
    ts: payload.ts,
    nonce: payload.nonce,
    deviceId: payload.did || '',
    ageMs
  };
}

// ------------------------------------------------------------------
// 2. Device Session Token (HMAC-SHA256, Branch-Scoped)
// ------------------------------------------------------------------
export function signDeviceSessionToken(deviceId: string, branchId?: number | null): string {
  const bid = Number(branchId || 0);
  const payload: Record<string, any> = {
    deviceId,
    iat: Date.now()
  };
  if (bid > 0) payload.bid = bid;
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const sig = hmacSign(bid > 0 ? `DEV1:B${bid}:${payloadB64}` : `DEV1:${payloadB64}`);
  return `DEV1_${payloadB64}.${sig}`;
}

export function verifyDeviceSessionToken(rawToken: string): {
  valid: boolean;
  deviceId?: string;
  branchId?: number;
  iat?: number;
  error?: string;
} {
  const token = String(rawToken || '').trim();
  if (!token.startsWith('DEV1_')) {
    return { valid: false, error: 'جلسة الجهاز غير صالحة' };
  }
  const body = token.slice('DEV1_'.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx === body.length - 1) {
    return { valid: false, error: 'رمز جلسة الجهاز غير مكتمل' };
  }
  const payloadB64 = body.slice(0, dotIdx);
  const sig = body.slice(dotIdx + 1);
  let parsed: any;
  try {
    parsed = JSON.parse(fromBase64Url(payloadB64));
  } catch {
    return { valid: false, error: 'بيانات جلسة الجهاز غير صالحة' };
  }
  const bid = Number(parsed?.bid || 0);
  const validSig =
    (bid > 0 && hmacVerifyAny(`DEV1:B${bid}:${payloadB64}`, sig)) ||
    (bid === 0 && hmacVerifyAny(`DEV1:${payloadB64}`, sig));
  if (!validSig) {
    return { valid: false, error: 'توقيع جلسة الجهاز غير صالح' };
  }
  if (!parsed?.deviceId) return { valid: false, error: 'معرّف الجهاز مفقود' };
  return {
    valid: true,
    deviceId: String(parsed.deviceId),
    branchId: bid > 0 ? bid : undefined,
    iat: Number(parsed.iat || 0)
  };
}

// ------------------------------------------------------------------
// 3. Employee Session / Personal Link Token (HMAC-SHA256, Branch-Scoped)
// ------------------------------------------------------------------
export function signEmployeeSessionToken(
  employeeId: number,
  version: number = 1,
  deviceId: string = '',
  branchId?: number | null
): string {
  const bid = Number(branchId || 0);
  const payload: Record<string, any> = {
    employeeId: Number(employeeId),
    v: Math.max(1, Number(version) || 1),
    iat: Date.now()
  };
  if (bid > 0) {
    payload.bid = bid;
  }
  if (deviceId && String(deviceId).trim()) {
    payload.did = String(deviceId).trim();
  }
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const sig = hmacSign(bid > 0 ? `EMP1:B${bid}:${payloadB64}` : `EMP1:${payloadB64}`);
  return `EMP1_${payloadB64}.${sig}`;
}

export function extractEmployeeLinkTokenString(rawInput: string): string {
  let cleaned = String(rawInput || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
    .trim();
  if (!cleaned) return '';
  try {
    if (/%[0-9A-Fa-f]{2}/.test(cleaned)) {
      cleaned = decodeURIComponent(cleaned).trim();
    }
  } catch {}
  try {
    if (/^https?:\/\//i.test(cleaned) || cleaned.startsWith('/')) {
      const parsed = new URL(cleaned, 'http://localhost');
      const fromParam = parsed.searchParams.get('link') || parsed.searchParams.get('token') || '';
      if (fromParam.trim()) cleaned = fromParam.trim();
    }
  } catch {}
  const match = cleaned.match(/EMP1_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
  return match ? match[0] : cleaned;
}

export function verifyEmployeeSessionToken(rawToken: string): {
  valid: boolean;
  employeeId?: number;
  branchId?: number;
  version?: number;
  deviceId?: string;
  error?: string;
} {
  const token = extractEmployeeLinkTokenString(rawToken);
  if (!token.startsWith('EMP1_')) return { valid: false, error: 'جلسة الموظف غير صالحة' };
  const body = token.slice('EMP1_'.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx === body.length - 1) return { valid: false, error: 'رمز جلسة الموظف تالف' };
  const payloadB64 = body.slice(0, dotIdx);
  const sig = body.slice(dotIdx + 1);
  let parsed: any;
  try {
    parsed = JSON.parse(fromBase64Url(payloadB64));
  } catch {
    return { valid: false, error: 'بيانات جلسة الموظف غير صالحة' };
  }
  const bid = Number(parsed?.bid || 0);
  const validSig =
    (bid > 0 && hmacVerifyAny(`EMP1:B${bid}:${payloadB64}`, sig)) ||
    (bid === 0 && hmacVerifyAny(`EMP1:${payloadB64}`, sig));
  if (!validSig) return { valid: false, error: 'توقيع جلسة الموظف غير صالح' };

  const empId = Number(parsed?.employeeId);
  if (!empId || Number.isNaN(empId)) return { valid: false, error: 'معرّف الموظف مفقود' };
  const version = Math.max(1, Number(parsed?.v || 1) || 1);
  const deviceId = typeof parsed?.did === 'string' ? parsed.did.trim() : '';
  return {
    valid: true,
    employeeId: empId,
    branchId: bid > 0 ? bid : undefined,
    version,
    deviceId
  };
}

export function generateEmployeeDeviceId(): string {
  return `EMPDEV-${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
}

// ------------------------------------------------------------------
// 4. PIN Verification & User-Agent Parsing
// ------------------------------------------------------------------
function normalizePinDigits(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export function safeVerifyPin(inputPin: string, expectedPin: string): boolean {
  const a = normalizePinDigits(inputPin);
  const b = normalizePinDigits(expectedPin);
  if (!a || !b) return false;
  return safeEqual(a, b);
}

export function generateDeviceId(branchId?: number | null): string {
  const bid = Number(branchId || 0);
  const prefix = bid > 0 ? `TRM-B${bid}` : 'TRM';
  return `${prefix}-${crypto.randomUUID().slice(0, 8).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

export function parseUserAgentDetails(ua: string): {
  browser: string;
  os: string;
  deviceType: string;
  summary: string;
} {
  const s = String(ua || '');
  let browser = 'متصفح غير معروف';
  if (/Edg\/(\d+)/i.test(s)) browser = `Microsoft Edge ${s.match(/Edg\/(\d+)/i)?.[1] || ''}`.trim();
  else if (/OPR\/(\d+)/i.test(s)) browser = `Opera ${s.match(/OPR\/(\d+)/i)?.[1] || ''}`.trim();
  else if (/Chrome\/(\d+)/i.test(s) && !/Chromium/i.test(s)) browser = `Google Chrome ${s.match(/Chrome\/(\d+)/i)?.[1] || ''}`.trim();
  else if (/Firefox\/(\d+)/i.test(s)) browser = `Mozilla Firefox ${s.match(/Firefox\/(\d+)/i)?.[1] || ''}`.trim();
  else if (/Safari\/(\d+)/i.test(s) && /Version\/(\d+)/i.test(s)) browser = `Safari ${s.match(/Version\/(\d+)/i)?.[1] || ''}`.trim();

  let os = 'نظام غير معروف';
  if (/Windows NT 10/i.test(s)) os = 'Windows 10/11';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/iPad/i.test(s)) os = 'iPadOS';
  else if (/iPhone/i.test(s)) os = 'iOS (iPhone)';
  else if (/Android (\d+(?:\.\d+)?)/i.test(s)) os = `Android ${s.match(/Android (\d+(?:\.\d+)?)/i)?.[1] || ''}`.trim();
  else if (/Android/i.test(s)) os = 'Android';
  else if (/Mac OS X/i.test(s)) os = 'macOS';
  else if (/Linux/i.test(s)) os = 'Linux';

  let deviceType = 'كمبيوتر';
  if (/iPad|Tablet/i.test(s)) deviceType = 'جهاز لوحي (Tablet)';
  else if (/Mobile|iPhone|Android/i.test(s)) deviceType = 'هاتف ذكي';

  return {
    browser,
    os,
    deviceType,
    summary: `${deviceType} • ${browser} على ${os}`
  };
}
