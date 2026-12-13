export const AMMAN_TIMEZONE = 'Asia/Amman';

function getAmmanParts(date: Date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: AMMAN_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return {
    year: map.year || String(date.getFullYear()),
    month: map.month || '01',
    day: map.day || '01',
    hour: map.hour === '24' ? '00' : (map.hour || '00'),
    minute: map.minute || '00',
    second: map.second || '00'
  };
}

export function getAmmanYearNumber(date: Date = new Date()): number {
  const p = getAmmanParts(date);
  const parsed = parseInt(p.year, 10);
  return Number.isFinite(parsed) && parsed >= 2000 ? parsed : date.getFullYear();
}

export function getAmmanDateString(date: Date = new Date()): string {
  const p = getAmmanParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

export function getAmmanMonthString(date: Date = new Date()): string {
  const p = getAmmanParts(date);
  return `${p.year}-${p.month}`;
}

export function getAmmanTimeString(date: Date = new Date()): string {
  const p = getAmmanParts(date);
  return `${p.hour}:${p.minute}:${p.second}`;
}

export function getAmmanShortTime(date: Date = new Date()): string {
  const p = getAmmanParts(date);
  return `${p.hour}:${p.minute}`;
}

export function getAmmanMinutesFromMidnight(date: Date = new Date()): number {
  const p = getAmmanParts(date);
  return parseInt(p.hour, 10) * 60 + parseInt(p.minute, 10);
}

export function parseTimeToMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const match = String(hhmm).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function normalizeArrivalHHMM(hhmm: string | null | undefined): string {
  const mins = parseTimeToMinutes(hhmm);
  if (mins === null) return '';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getSuggestedArrivalTimes(
  arrival1?: string | null,
  arrival2?: string | null
): string[] {
  const result: string[] = [];
  for (const raw of [arrival1, arrival2]) {
    const norm = normalizeArrivalHHMM(raw);
    if (norm && !result.includes(norm)) {
      result.push(norm);
    }
  }
  return result.length > 0 ? result : ['09:00'];
}

/**
 * Picks whichever suggested arrival time (arrival1 or arrival2) is closest
 * to the employee's actual check-in time.
 * On an exact midpoint tie, prefers the arrival time that is >= check-in so
 * the employee is not falsely marked as late.
 */
export function resolveClosestScheduledArrival(
  checkInTime: string | number | null | undefined,
  arrival1?: string | null,
  arrival2?: string | null
): string {
  const candidates = getSuggestedArrivalTimes(arrival1, arrival2)
    .map((time) => ({ time, mins: parseTimeToMinutes(time)! }))
    .filter((c) => c.mins !== null);

  if (candidates.length === 0) return '09:00';
  if (candidates.length === 1) return candidates[0].time;

  const checkInMins =
    typeof checkInTime === 'number' && Number.isFinite(checkInTime)
      ? Math.round(checkInTime)
      : parseTimeToMinutes(typeof checkInTime === 'string' ? checkInTime : '');

  if (checkInMins === null) return candidates[0].time;

  let best = candidates[0];
  let bestDist = Math.abs(checkInMins - best.mins);
  for (let i = 1; i < candidates.length; i++) {
    const cand = candidates[i];
    const dist = Math.abs(checkInMins - cand.mins);
    if (dist < bestDist || (dist === bestDist && cand.mins >= checkInMins && best.mins < checkInMins)) {
      best = cand;
      bestDist = dist;
    }
  }
  return best.time;
}

export function isSuggestedOrDefaultArrival(
  candidate: string | null | undefined,
  arrival1?: string | null,
  arrival2?: string | null,
  extraKnownArrivals: Array<string | null | undefined> = []
): boolean {
  const norm = normalizeArrivalHHMM(candidate);
  if (!norm) return true;
  if (norm === '09:00') return true;
  const known = new Set<string>([
    ...getSuggestedArrivalTimes(arrival1, arrival2),
    ...extraKnownArrivals.map((v) => normalizeArrivalHHMM(v)).filter(Boolean)
  ]);
  return known.has(norm);
}

export function getAmmanDayNameAr(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('ar-JO', {
    timeZone: AMMAN_TIMEZONE,
    weekday: 'long'
  }).format(date);
}

export function formatAmmanFullDateAr(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('ar-JO', {
    timeZone: AMMAN_TIMEZONE,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }).format(date);
}

export function formatAmmanTime12Ar(input: string | Date | null | undefined): string {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-JO', {
    timeZone: AMMAN_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).format(d);
}

export function formatAmmanShortTime12Ar(input: string | Date | null | undefined): string {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-JO', {
    timeZone: AMMAN_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(d);
}

export function formatAmmanDateTimeAr(input: string | Date | null | undefined): string {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-JO', {
    timeZone: AMMAN_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(d);
}

export function formatSecondsHMS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatSecondsHoursMinutesAr(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (hours === 0 && minutes === 0) {
    return `${safe} ث`;
  }
  if (hours === 0) return `${minutes} د`;
  if (minutes === 0) return `${hours} س`;
  return `${hours} س ${minutes} د`;
}
