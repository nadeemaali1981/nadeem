// @ts-nocheck
import * as XLSX from 'xlsx';

export interface ParsedAttendanceRow {
  work_date: string;
  check_in: string;
  break_out: string;
  break_in: string;
  check_out: string;
  official_holiday: string;
  leave_status: string;
  holiday_hours: number;
  work_hours: number;
  first_leave_hours: number;
  second_leave_hours: number;
  final_work_hours: number;
  notes: string;
}

const JORDAN_DECLARED_HIJRI_HOLIDAYS: Record<string, string> = {
  // 2025
  '2025-03-31': 'أول أيام عيد الفطر',
  '2025-04-01': 'ثاني أيام عيد الفطر',
  '2025-04-02': 'ثالث أيام عيد الفطر',
  '2025-06-06': 'أول أيام عيد الأضحى',
  '2025-06-07': 'ثاني أيام عيد الأضحى',
  '2025-06-08': 'ثالث أيام عيد الأضحى',
  '2025-06-09': 'رابع أيام عيد الأضحى',
  '2025-06-26': 'رأس السنة الهجرية',
  '2025-09-04': 'المولد النبوي الشريف',
  // 2026
  '2026-03-20': 'أول أيام عيد الفطر',
  '2026-03-21': 'ثاني أيام عيد الفطر',
  '2026-03-22': 'ثالث أيام عيد الفطر',
  '2026-05-27': 'أول أيام عيد الأضحى',
  '2026-05-28': 'ثاني أيام عيد الأضحى',
  '2026-05-29': 'ثالث أيام عيد الأضحى',
  '2026-05-30': 'رابع أيام عيد الأضحى',
  '2026-06-16': 'رأس السنة الهجرية',
  '2026-08-25': 'المولد النبوي الشريف',
  // 2027
  '2027-03-09': 'أول أيام عيد الفطر',
  '2027-03-10': 'ثاني أيام عيد الفطر',
  '2027-03-11': 'ثالث أيام عيد الفطر',
  '2027-05-16': 'أول أيام عيد الأضحى',
  '2027-05-17': 'ثاني أيام عيد الأضحى',
  '2027-05-18': 'ثالث أيام عيد الأضحى',
  '2027-05-19': 'رابع أيام عيد الأضحى',
  '2027-06-06': 'رأس السنة الهجرية',
  '2027-08-14': 'المولد النبوي الشريف'
};

export function getJordanOfficialHolidayServer(isoDate: string): string {
  const s = String(isoDate || '').trim();
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';

  const year = parseInt(match[1], 10);
  const mmdd = `${match[2]}-${match[3]}`;

  if (mmdd === '01-01') return 'رأس السنة الميلادية';
  if (mmdd === '05-01') return 'عيد العمال العالمي';
  if (mmdd === '05-25') return 'عيد الاستقلال';
  if (mmdd === '12-25') return 'عيد الميلاد المجيد';

  if (JORDAN_DECLARED_HIJRI_HOLIDAYS[s]) return JORDAN_DECLARED_HIJRI_HOLIDAYS[s];
  if (year >= 2025 && year <= 2027) return '';

  try {
    const utcDate = new Date(Date.UTC(year, parseInt(match[2], 10) - 1, parseInt(match[3], 10), 12, 0, 0));
    const parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
      month: 'numeric',
      day: 'numeric',
      timeZone: 'UTC'
    }).formatToParts(utcDate);
    const hMonth = parseInt(parts.find(p => p.type === 'month')?.value || '0', 10);
    const hDay = parseInt(parts.find(p => p.type === 'day')?.value || '0', 10);

    if (hMonth === 1 && hDay === 1) return 'رأس السنة الهجرية';
    if (hMonth === 3 && hDay === 12) return 'المولد النبوي الشريف';
    if (hMonth === 10 && hDay === 1) return 'أول أيام عيد الفطر';
    if (hMonth === 10 && hDay === 2) return 'ثاني أيام عيد الفطر';
    if (hMonth === 10 && hDay === 3) return 'ثالث أيام عيد الفطر';
    if (hMonth === 12 && hDay === 10) return 'أول أيام عيد الأضحى';
    if (hMonth === 12 && hDay === 11) return 'ثاني أيام عيد الأضحى';
    if (hMonth === 12 && hDay === 12) return 'ثالث أيام عيد الأضحى';
    if (hMonth === 12 && hDay === 13) return 'رابع أيام عيد الأضحى';
  } catch (e) {
    // ignore
  }
  return '';
}

function toWesternDigits(str: string): string {
  return String(str || '')
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

function normalizeArabicHeader(str: string): string {
  return toWesternDigits(String(str || ''))
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1, january: 1, 'كانون الثاني': 1, 'يناير': 1,
  feb: 2, february: 2, 'شباط': 2, 'فبراير': 2,
  mar: 3, march: 3, 'اذار': 3, 'مارس': 3,
  apr: 4, april: 4, 'نيسان': 4, 'ابريل': 4,
  may: 5, 'ايار': 5, 'مايو': 5,
  jun: 6, june: 6, 'حزيران': 6, 'يونيو': 6,
  jul: 7, july: 7, 'تموز': 7, 'يوليو': 7,
  aug: 8, august: 8, 'اب': 8, 'اغسطس': 8,
  sep: 9, sept: 9, september: 9, 'ايلول': 9, 'سبتمبر': 9,
  oct: 10, october: 10, 'تشرين الاول': 10, 'اكتوبر': 10,
  nov: 11, november: 11, 'تشرين الثاني': 11, 'نوفمبر': 11,
  dec: 12, december: 12, 'كانون الاول': 12, 'ديسمبر': 12
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseFlexibleDate(val: any, defaultYear?: number): string {
  if (val === null || val === undefined || val === '') return '';

  // 1. Date object
  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getUTCFullYear()}-${pad2(val.getUTCMonth() + 1)}-${pad2(val.getUTCDate())}`;
  }

  // 2. Excel numeric serial date (e.g. 46023 = 2026-01-01)
  if (typeof val === 'number' && val > 30000 && val < 80000) {
    const wholeDays = Math.floor(val);
    const ms = Date.UTC(1899, 11, 30) + wholeDays * 86400000;
    const dt = new Date(ms);
    if (!isNaN(dt.getTime())) {
      return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    }
  }

  const raw = toWesternDigits(String(val)).trim();
  if (!raw) return '';

  // Numeric string representing Excel serial
  if (/^\d{5}(\.\d+)?$/.test(raw)) {
    const num = parseFloat(raw);
    if (num > 30000 && num < 80000) {
      return parseFlexibleDate(num, defaultYear);
    }
  }

  // 3. ISO YYYY-MM-DD or YYYY/MM/DD anywhere in string (handles "الخميس 2026-01-01")
  const isoMatch = raw.match(/(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    if (isValidYmd(y, m, d)) return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  // 4. DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY (standard in Jordan/Arabic sheets)
  const dmyMatch = raw.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (dmyMatch) {
    let a = parseInt(dmyMatch[1], 10);
    let b = parseInt(dmyMatch[2], 10);
    let y = parseInt(dmyMatch[3], 10);
    if (y < 100) y += 2000;
    // Prefer DD/MM/YYYY unless b > 12 (then MM/DD/YYYY)
    let d = a;
    let m = b;
    if (m > 12 && d <= 12) {
      d = b;
      m = a;
    }
    if (isValidYmd(y, m, d)) return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  // 5. Named month like "03-Dec-2026", "25 Aug 2026", "15 كانون الثاني 2026"
  const norm = normalizeArabicHeader(raw);
  for (const [mName, mNum] of Object.entries(MONTH_NAME_MAP)) {
    const escaped = mName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(`(\\d{1,2})\\s+${escaped}(?:\\s+(\\d{2,4}))?`);
    const re2 = new RegExp(`${escaped}\\s+(\\d{1,2})(?:\\s+(\\d{2,4}))?`);
    const hit = norm.match(re1) || norm.match(re2);
    if (hit) {
      const d = parseInt(hit[1], 10);
      let y = hit[2] ? parseInt(hit[2], 10) : (defaultYear || new Date().getFullYear());
      if (y < 100) y += 2000;
      if (isValidYmd(y, mNum, d)) return `${y}-${pad2(mNum)}-${pad2(d)}`;
    }
  }

  return '';
}

export function parseFlexibleTime(val: any): string {
  if (val === null || val === undefined || val === '') return '';

  // 1. Excel fractional time (0 <= frac < 1) or datetime serial
  if (typeof val === 'number' && !isNaN(val) && val >= 0) {
    if (val === 0) return '';
    const frac = val >= 1 ? (val - Math.floor(val)) : val;
    if (frac === 0 && val >= 1) return '';
    const totalMinutes = Math.round(frac * 24 * 60) % (24 * 60);
    const hh = Math.floor(totalMinutes / 60);
    const mm = totalMinutes % 60;
    return `${pad2(hh)}:${pad2(mm)}`;
  }

  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${pad2(val.getUTCHours())}:${pad2(val.getUTCMinutes())}`;
  }

  const raw = toWesternDigits(String(val)).trim();
  if (!raw || raw === '-' || raw === '—') return '';

  // Numeric decimal string representing Excel time fraction (e.g. "0.375")
  if (/^0\.\d+$/.test(raw)) {
    return parseFlexibleTime(parseFloat(raw));
  }

  // Time pattern HH:MM(:SS)? with optional AM/PM or Arabic ص/م
  const m = raw.match(/(\d{1,2})\s*[:.]\s*(\d{2})(?:\s*[:.]\s*\d{2})?\s*(am|pm|a\.m\.|p\.m\.|ص|صباحا|صباحاً|م|مساء|مساءً)?/i);
  if (m) {
    let hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    const mer = (m[3] || '').toLowerCase();
    if (mm < 0 || mm > 59 || hh < 0 || hh > 24) return '';

    const isPM = mer === 'pm' || mer === 'p.m.' || mer === 'م' || mer.startsWith('مساء');
    const isAM = mer === 'am' || mer === 'a.m.' || mer === 'ص' || mer.startsWith('صباح');
    if (isPM && hh < 12) hh += 12;
    if (isAM && hh === 12) hh = 0;
    if (hh === 24) hh = 0;
    if (hh >= 0 && hh <= 23) {
      return `${pad2(hh)}:${pad2(mm)}`;
    }
  }

  return '';
}

export function parseFlexibleHours(val: any): number {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number' && !isNaN(val)) {
    if (val <= 0) return 0;
    // Note: Excel duration cell formatted as HH:MM is stored as fraction of 24h (e.g. 8:30 = 0.35416)
    // Only treat tiny fractions <= 1 if clearly fractional? No — a valid number like 0.5 could be 30 mins (0.5h).
    // Leave numeric values as hours directly, rounded to 2 decimals.
    return Math.max(0, Math.round(val * 100) / 100);
  }
  const raw = toWesternDigits(String(val)).trim();
  if (!raw || raw === '-' || raw === '—') return 0;

  // Duration format "08:30" or "1:15"
  const hm = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (hm) {
    const h = parseInt(hm[1], 10);
    const m = parseInt(hm[2], 10);
    const s = hm[3] ? parseInt(hm[3], 10) : 0;
    return Math.max(0, Math.round((h + m / 60 + s / 3600) * 100) / 100);
  }

  const numMatch = raw.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  if (numMatch) {
    const n = parseFloat(numMatch[0]);
    if (!isNaN(n) && n > 0) return Math.round(n * 100) / 100;
  }
  return 0;
}

function diffHours(startTime: string, endTime: string): number | null {
  const sm = String(startTime || '').match(/^(\d{1,2}):(\d{2})$/);
  const em = String(endTime || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!sm || !em) return null;
  const sMin = parseInt(sm[1], 10) * 60 + parseInt(sm[2], 10);
  let eMin = parseInt(em[1], 10) * 60 + parseInt(em[2], 10);
  if (eMin < sMin) eMin += 24 * 60;
  return Math.round(((eMin - sMin) / 60) * 100) / 100;
}

function normalizeLeaveStatus(rawVal: any): string {
  const s = String(rawVal || '').trim();
  if (!s || s === '-' || s === '—' || s === '0') return '';
  const n = normalizeArabicHeader(s);
  if (n.includes('سنوي')) return 'إجازة سنوية';
  if (n.includes('مرض')) return 'إجازة مرضية';
  if (n.includes('بدون راتب') || n.includes('غير مدفوع')) return 'إجازة بدون راتب';
  if (n.includes('غياب') || n.includes('غائب')) return 'غياب';
  if (n.includes('اجازه') || n.includes('leave')) return 'إجازة سنوية';
  return s;
}

function normalizeHolidayText(rawVal: any): string {
  const s = String(rawVal || '').trim();
  if (!s || s === '-' || s === '—' || s === '0' || s === 'لا') return '';
  const n = normalizeArabicHeader(s);
  if (n.includes('عرفه') || n.includes('عرفات')) return '';
  if (n === 'نعم' || n === 'yes' || n === 'عطله رسميه') return 'عطلة رسمية أخرى';
  return s;
}

type ColKey =
  | 'work_date'
  | 'check_in'
  | 'break_out'
  | 'break_in'
  | 'check_out'
  | 'official_holiday'
  | 'leave_status'
  | 'holiday_hours'
  | 'work_hours'
  | 'first_leave_hours'
  | 'second_leave_hours'
  | 'final_work_hours'
  | 'notes';

function detectColumnsFromHeaderRows(rows: any[][]): { headerRowEnd: number; colMap: Partial<Record<ColKey, number>>; score: number } {
  let best: { headerRowEnd: number; colMap: Partial<Record<ColKey, number>>; score: number } = {
    headerRowEnd: -1,
    colMap: {},
    score: 0
  };

  const maxScan = Math.min(rows.length, 18);
  for (let r = 0; r < maxScan; r++) {
    const row1 = Array.isArray(rows[r]) ? rows[r] : [];
    const row2 = Array.isArray(rows[r + 1]) ? rows[r + 1] : [];
    const maxCols = Math.max(row1.length, row2.length);
    if (maxCols < 2) continue;

    // Check whether row2 looks like a sub-header row (e.g., وقت المغادرة / وقت الوصول)
    const row2Norms = row2.map(c => normalizeArabicHeader(String(c ?? '')));
    const hasSubHeader = row2Norms.some(t =>
      t.includes('وقت المغادره') ||
      t.includes('وقت الوصول') ||
      t.includes('break out') ||
      t.includes('break in')
    );

    const map: Partial<Record<ColKey, number>> = {};
    const assign = (key: ColKey, colIdx: number) => {
      if (map[key] === undefined) map[key] = colIdx;
    };

    for (let c = 0; c < maxCols; c++) {
      const h1 = normalizeArabicHeader(String(row1[c] ?? ''));
      const h2 = hasSubHeader ? normalizeArabicHeader(String(row2[c] ?? '')) : '';
      const combined = `${h1} ${h2}`.trim();
      if (!combined) continue;

      if (combined.includes('وقت المغادره') || combined.includes('break out') || combined.includes('خروج مؤقت')) {
        assign('break_out', c);
      } else if (combined.includes('وقت الوصول') || combined.includes('وقت العوده') || combined.includes('break in') || combined.includes('عوده')) {
        assign('break_in', c);
      } else if (combined.includes('تاريخ') || combined.includes('date')) {
        map.work_date = c; // prefer explicit date column over standalone weekday column
      } else if (combined.includes('اليوم') && map.work_date === undefined) {
        assign('work_date', c);
      } else if (
        combined.includes('تسجيل دخول') ||
        combined.includes('تسجيل الدخول') ||
        combined.includes('وقت الدخول') ||
        combined.includes('وقت الحضور') ||
        combined.includes('check in') ||
        combined.includes('clock in') ||
        combined === 'دخول' ||
        combined === 'حضور'
      ) {
        assign('check_in', c);
      } else if (
        combined.includes('تسجيل خروج') ||
        combined.includes('تسجيل الخروج') ||
        combined.includes('تسجيل مغادره') ||
        combined.includes('وقت الخروج') ||
        combined.includes('وقت الانصراف') ||
        combined.includes('check out') ||
        combined.includes('clock out') ||
        combined === 'خروج' ||
        combined === 'انصراف'
      ) {
        assign('check_out', c);
      } else if (combined.includes('ساعات العطل') || combined.includes('ساعات العطله') || combined.includes('holiday hours')) {
        assign('holiday_hours', c);
      } else if (combined.includes('العطل الرسميه') || combined.includes('عطله رسميه') || combined.includes('holiday')) {
        assign('official_holiday', c);
      } else if (combined.includes('المغادره الاولي') || combined.includes('مغادره اولي') || combined.includes('first leave')) {
        assign('first_leave_hours', c);
      } else if (combined.includes('المغادره الثانيه') || combined.includes('مغادره ثانيه') || combined.includes('second leave')) {
        assign('second_leave_hours', c);
      } else if (
        combined.includes('اجمالي ساعات العمل') ||
        combined.includes('ساعات العمل النهائيه') ||
        combined.includes('النهائيه') ||
        combined.includes('final hours') ||
        combined.includes('net hours')
      ) {
        assign('final_work_hours', c);
      } else if (combined.includes('عدد ساعات العمل') || combined.includes('ساعات العمل') || combined.includes('work hours')) {
        assign('work_hours', c);
      } else if (combined.includes('الاجازات') || combined.includes('اجازه') || combined.includes('leave')) {
        assign('leave_status', c);
      } else if (combined.includes('ملاحظات') || combined.includes('ملاحظه') || combined.includes('notes') || combined.includes('remarks')) {
        assign('notes', c);
      }
    }

    const score = Object.keys(map).length;
    if (score > best.score && (map.work_date !== undefined || score >= 3)) {
      best = {
        headerRowEnd: hasSubHeader ? r + 1 : r,
        colMap: map,
        score
      };
    }
  }

  return best;
}

export function parseAttendanceWorkbook(
  fileBuffer: Buffer,
  fileName: string = '',
  options: { employeeName?: string; employeeCode?: string; defaultYear?: number } = {}
): { rows: ParsedAttendanceRow[]; sheetName: string; detectedColumns: string[] } {
  let workbook: XLSX.WorkBook;
  const lowerName = String(fileName || '').toLowerCase();

  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt')) {
    const text = fileBuffer.toString('utf8').replace(/^\uFEFF/, '');
    workbook = XLSX.read(text, { type: 'string', raw: true });
  } else {
    workbook = XLSX.read(fileBuffer, { type: 'buffer', raw: true });
  }

  const sheetNames = Array.isArray(workbook.SheetNames) ? workbook.SheetNames : [];
  if (sheetNames.length === 0) {
    throw new Error('الملف المرفق لا يحتوي على أي جداول صالحة.');
  }

  // اختيار أفضل ورقة عمل (مطابقة اسم الموظف أو أعلى تطابق للعواميد)
  const normEmpName = normalizeArabicHeader(options.employeeName || '');
  const normEmpCode = normalizeArabicHeader(options.employeeCode || '');

  let chosenSheetName = sheetNames[0];
  let chosenMatrix: any[][] = [];
  let chosenDetection = { headerRowEnd: -1, colMap: {} as Partial<Record<ColKey, number>>, score: -1 };

  for (const sName of sheetNames) {
    const sheet = workbook.Sheets[sName];
    if (!sheet) continue;
    const matrix: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
    if (!Array.isArray(matrix) || matrix.length === 0) continue;

    const det = detectColumnsFromHeaderRows(matrix);
    const normSheet = normalizeArabicHeader(sName);
    const nameBoost =
      (normEmpName && normSheet.includes(normEmpName)) ||
      (normEmpCode && normSheet.includes(normEmpCode))
        ? 50
        : 0;
    const effectiveScore = det.score + nameBoost;
    const bestEffectiveScore = chosenDetection.score;

    if (effectiveScore > bestEffectiveScore) {
      chosenSheetName = sName;
      chosenMatrix = matrix;
      chosenDetection = { ...det, score: effectiveScore };
    }
  }

  const colMap = chosenDetection.colMap;
  let dataStartRow = chosenDetection.headerRowEnd + 1;

  // في حال كان الجدول بدون ترويسة مطابقة نصياً ولكن يتبع نفس ترتيب الأعمدة الـ 13 القياسية
  if (Object.keys(colMap).length < 2) {
    colMap.work_date = 0;
    colMap.check_in = 1;
    colMap.break_out = 2;
    colMap.break_in = 3;
    colMap.check_out = 4;
    colMap.official_holiday = 5;
    colMap.leave_status = 6;
    colMap.holiday_hours = 7;
    colMap.work_hours = 8;
    colMap.first_leave_hours = 9;
    colMap.second_leave_hours = 10;
    colMap.final_work_hours = 11;
    colMap.notes = 12;
    dataStartRow = 0;
  }

  const defaultYear = options.defaultYear || new Date().getFullYear();
  const parsedRows: ParsedAttendanceRow[] = [];

  for (let r = dataStartRow; r < chosenMatrix.length; r++) {
    const line = Array.isArray(chosenMatrix[r]) ? chosenMatrix[r] : [];
    if (line.every(cell => String(cell ?? '').trim() === '')) continue;

    // تخطي سطور المجاميع والإجمالي
    const lineJoinedNorm = normalizeArabicHeader(line.slice(0, 4).join(' '));
    if (
      lineJoinedNorm.includes('الاجمالي') ||
      lineJoinedNorm.includes('المجموع') ||
      lineJoinedNorm.includes('total')
    ) {
      continue;
    }

    const getCell = (k: ColKey) => (colMap[k] !== undefined ? line[colMap[k]!] : '');

    let workDate = parseFlexibleDate(getCell('work_date'), defaultYear);
    // إذا كان التاريخ في العمود المجاور (مثلاً عمود "اليوم" يليه عمود "التاريخ")
    if (!workDate && colMap.work_date !== undefined) {
      const nextColVal = line[colMap.work_date + 1];
      const nextParsed = parseFlexibleDate(nextColVal, defaultYear);
      if (nextParsed) workDate = nextParsed;
    }
    if (!workDate) continue;

    const checkIn = parseFlexibleTime(getCell('check_in'));
    const breakOut = parseFlexibleTime(getCell('break_out'));
    const breakIn = parseFlexibleTime(getCell('break_in'));
    const checkOut = parseFlexibleTime(getCell('check_out'));
    let officialHoliday = normalizeHolidayText(getCell('official_holiday'));
    const leaveStatus = normalizeLeaveStatus(getCell('leave_status'));
    let holidayHours = parseFlexibleHours(getCell('holiday_hours'));
    let workHours = parseFlexibleHours(getCell('work_hours'));
    let firstLeaveHours = parseFlexibleHours(getCell('first_leave_hours'));
    const secondLeaveHours = parseFlexibleHours(getCell('second_leave_hours'));
    let finalWorkHours = parseFlexibleHours(getCell('final_work_hours'));
    const notes = String(getCell('notes') ?? '').trim();

    // احتسابات تلقائية عند غياب القيم المحسوبة في الملف
    if (workHours === 0 && checkIn && checkOut) {
      const calcW = diffHours(checkIn, checkOut);
      if (calcW !== null) workHours = calcW;
    }
    if (firstLeaveHours === 0 && breakOut && breakIn) {
      const calcFL = diffHours(breakOut, breakIn);
      if (calcFL !== null) firstLeaveHours = calcFL;
    }
    if (finalWorkHours === 0 && workHours > 0) {
      finalWorkHours = Math.max(0, Math.round((workHours - firstLeaveHours - secondLeaveHours) * 100) / 100);
    }

    // تطبيق العطل الرسمية الأردنية تلقائياً إذا قام الموظف بتسجيل دخول
    if (checkIn) {
      const joHol = getJordanOfficialHolidayServer(workDate);
      if (joHol) {
        officialHoliday = joHol;
      }
      if (officialHoliday && holidayHours === 0 && finalWorkHours > 0) {
        holidayHours = finalWorkHours;
      }
    } else if (officialHoliday) {
      // إذا لم يسجّل دخولاً وكانت المناسبة عطلة تلقائية، نتركها فارغة إلا إن أضافها المستخدم صراحة
      const joHol = getJordanOfficialHolidayServer(workDate);
      if (joHol && officialHoliday === joHol) {
        officialHoliday = '';
        holidayHours = 0;
      }
    }

    // تجاهل الأيام الفارغة تماماً في الملف (بدون دخول أو خروج أو إجازة أو ساعات أو ملاحظات)
    const hasMeaningfulData = Boolean(
      checkIn ||
      checkOut ||
      breakOut ||
      breakIn ||
      officialHoliday ||
      leaveStatus ||
      holidayHours > 0 ||
      workHours > 0 ||
      firstLeaveHours > 0 ||
      secondLeaveHours > 0 ||
      finalWorkHours > 0 ||
      notes
    );
    if (!hasMeaningfulData) continue;

    parsedRows.push({
      work_date: workDate,
      check_in: checkIn,
      break_out: breakOut,
      break_in: breakIn,
      check_out: checkOut,
      official_holiday: officialHoliday,
      leave_status: leaveStatus,
      holiday_hours: holidayHours,
      work_hours: workHours,
      first_leave_hours: firstLeaveHours,
      second_leave_hours: secondLeaveHours,
      final_work_hours: finalWorkHours,
      notes
    });
  }

  // إزالة تكرار نفس التاريخ مع الاحتفاظ بآخر/أغنى صف وترتيب من الأقدم إلى الأحدث
  const dedup = new Map<string, ParsedAttendanceRow>();
  parsedRows.forEach(row => dedup.set(row.work_date, row));
  const sorted = Array.from(dedup.values()).sort((a, b) => a.work_date.localeCompare(b.work_date));

  return {
    rows: sorted,
    sheetName: chosenSheetName,
    detectedColumns: Object.keys(colMap)
  };
}
