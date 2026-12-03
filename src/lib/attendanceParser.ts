// @ts-nocheck
import * as XLSX from 'xlsx';
import * as zlib from 'zlib';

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

  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getUTCFullYear()}-${pad2(val.getUTCMonth() + 1)}-${pad2(val.getUTCDate())}`;
  }

  // Excel serial date (e.g. 46023 = 2026-01-01)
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

  if (/^\d{5}(\.\d+)?$/.test(raw)) {
    const num = parseFloat(raw);
    if (num > 30000 && num < 80000) {
      return parseFlexibleDate(num, defaultYear);
    }
  }

  // ISO YYYY-MM-DD or YYYY/MM/DD anywhere in string
  const isoMatch = raw.match(/(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    if (isValidYmd(y, m, d)) return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  const dmyMatch = raw.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (dmyMatch) {
    const a = parseInt(dmyMatch[1], 10);
    const b = parseInt(dmyMatch[2], 10);
    let y = parseInt(dmyMatch[3], 10);
    if (y < 100) y += 2000;
    let d = a;
    let m = b;
    if (m > 12 && d <= 12) {
      d = b;
      m = a;
    }
    if (isValidYmd(y, m, d)) return `${y}-${pad2(m)}-${pad2(d)}`;
  }

  // Named month like "03-Dec-2026", "25 Aug 2026", "15 كانون الثاني 2026"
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

export function extractAllTimesFromValue(val: any): string[] {
  if (val === null || val === undefined || val === '') return [];

  // Excel fractional time or datetime serial
  if (typeof val === 'number' && !isNaN(val) && val > 0) {
    const frac = val >= 1 ? (val - Math.floor(val)) : val;
    if (frac === 0 && val >= 1) return [];
    const totalMinutes = Math.round(frac * 24 * 60) % (24 * 60);
    const hh = Math.floor(totalMinutes / 60);
    const mm = totalMinutes % 60;
    return [`${pad2(hh)}:${pad2(mm)}`];
  }

  if (val instanceof Date && !isNaN(val.getTime())) {
    return [`${pad2(val.getUTCHours())}:${pad2(val.getUTCMinutes())}`];
  }

  const raw = toWesternDigits(String(val)).trim();
  if (!raw || raw === '-' || raw === '—') return [];

  if (/^0\.\d+$/.test(raw)) {
    return extractAllTimesFromValue(parseFloat(raw));
  }

  // Strip date prefixes like "2026-01-05" or "05/01/2026" before extracting times so dots in dates aren't mistaken for HH.MM
  const cleaned = raw
    .replace(/\b\d{4}[\/\-.]\d{1,2}[\/\-.]\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/g, ' ');

  const results: string[] = [];
  const re = /(\d{1,2})\s*:\s*(\d{2})(?:\s*:\s*\d{2})?\s*(am|pm|a\.m\.|p\.m\.|ص|صباحا|صباحاً|م|مساء|مساءً)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    let hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    const mer = (m[3] || '').toLowerCase();
    if (mm < 0 || mm > 59 || hh < 0 || hh > 24) continue;
    const isPM = mer === 'pm' || mer === 'p.m.' || mer === 'م' || mer.startsWith('مساء');
    const isAM = mer === 'am' || mer === 'a.m.' || mer === 'ص' || mer.startsWith('صباح');
    if (isPM && hh < 12) hh += 12;
    if (isAM && hh === 12) hh = 0;
    if (hh === 24) hh = 0;
    if (hh >= 0 && hh <= 23) {
      results.push(`${pad2(hh)}:${pad2(mm)}`);
    }
  }
  return results;
}

export function parseFlexibleTime(val: any): string {
  const times = extractAllTimesFromValue(val);
  return times.length > 0 ? times[0] : '';
}

export function parseFlexibleHours(val: any): number {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number' && !isNaN(val)) {
    if (val <= 0) return 0;
    return Math.max(0, Math.round(val * 100) / 100);
  }
  const raw = toWesternDigits(String(val)).trim();
  if (!raw || raw === '-' || raw === '—') return 0;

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
  if (n.includes('غياب') || n.includes('غائب') || n === 'absent') return 'غياب';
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

// ============================================================================
// فك تشفير النصوص العربية (UTF-8 / UTF-16LE / Windows-1256) وقراءة جداول HTML و Word (.docx)
// ============================================================================
function decodeTextBufferSmart(buf: Buffer): string {
  if (!buf || buf.length === 0) return '';
  // UTF-16LE BOM
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  // UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  const utf8Text = buf.toString('utf8');
  // إذا احتوى على رموز استبدال (\uFFFD) فالملف غالباً بترميز Windows-1256 العربي
  if (utf8Text.includes('\uFFFD')) {
    try {
      return new TextDecoder('windows-1256').decode(buf);
    } catch {
      return utf8Text;
    }
  }
  return utf8Text;
}

function decodeXmlEntities(str: string): string {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&nbsp;/gi, ' ');
}

function extractEntryFromZip(zipBuffer: Buffer, targetFileName: string): Buffer | null {
  // قراءة سجل Central Directory من ملف ZIP (للملفات بصيغة .docx)
  let eocdOffset = -1;
  const minPos = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minPos; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return null;

  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;
  const cdEnd = Math.min(zipBuffer.length, cdOffset + cdSize);

  while (pos + 46 <= cdEnd) {
    if (zipBuffer.readUInt32LE(pos) !== 0x02014b50) break;
    const compression = zipBuffer.readUInt16LE(pos + 10);
    const compressedSize = zipBuffer.readUInt32LE(pos + 20);
    const nameLen = zipBuffer.readUInt16LE(pos + 28);
    const extraLen = zipBuffer.readUInt16LE(pos + 30);
    const commentLen = zipBuffer.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(pos + 42);
    const entryName = zipBuffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');

    if (entryName.toLowerCase() === targetFileName.toLowerCase()) {
      if (localHeaderOffset + 30 > zipBuffer.length) return null;
      const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compressedData = zipBuffer.subarray(dataStart, dataStart + compressedSize);
      if (compression === 0) return compressedData;
      if (compression === 8) return zlib.inflateRawSync(compressedData);
      return null;
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function extractMatricesFromDocx(fileBuffer: Buffer): Array<{ name: string; matrix: any[][] }> {
  const xmlBuf = extractEntryFromZip(fileBuffer, 'word/document.xml');
  if (!xmlBuf) {
    throw new Error('تعذر قراءة محتوى ملف Word (.docx).');
  }
  const xml = xmlBuf.toString('utf8');
  const tables: Array<{ name: string; matrix: any[][] }> = [];
  const tblMatches = xml.match(/<w:tbl\b[\s\S]*?<\/w:tbl>/g) || [];

  tblMatches.forEach((tblXml, tblIdx) => {
    const matrix: any[][] = [];
    const trMatches = tblXml.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) || [];
    trMatches.forEach(trXml => {
      const row: string[] = [];
      const tcMatches = trXml.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || [];
      tcMatches.forEach(tcXml => {
        const spanMatch = tcXml.match(/<w:gridSpan\s+w:val="(\d+)"/);
        const span = spanMatch ? Math.max(1, parseInt(spanMatch[1], 10)) : 1;
        const pMatches = tcXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [tcXml];
        const cellLines = pMatches.map(p => {
          const texts = [...p.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(m => decodeXmlEntities(m[1]));
          return texts.join('').trim();
        }).filter(Boolean);
        const cellText = cellLines.join(' ').trim();
        row.push(cellText);
        for (let s = 1; s < span; s++) row.push('');
      });
      if (row.length > 0) matrix.push(row);
    });
    if (matrix.length > 0) {
      tables.push({ name: `Word Table ${tblIdx + 1}`, matrix });
    }
  });

  return tables;
}

function extractMatricesFromHtml(htmlText: string): Array<{ name: string; matrix: any[][] }> {
  const tables: Array<{ name: string; matrix: any[][] }> = [];
  const tblMatches = htmlText.match(/<table\b[\s\S]*?<\/table>/gi) || [];

  tblMatches.forEach((tblHtml, idx) => {
    const matrix: any[][] = [];
    const trMatches = tblHtml.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    trMatches.forEach(trHtml => {
      const row: string[] = [];
      const cellMatches = trHtml.match(/<t[hd]\b[\s\S]*?<\/t[hd]>/gi) || [];
      cellMatches.forEach(cellHtml => {
        const colspanMatch = cellHtml.match(/colspan\s*=\s*["']?(\d+)/i);
        const span = colspanMatch ? Math.max(1, parseInt(colspanMatch[1], 10)) : 1;
        const text = decodeXmlEntities(
          cellHtml
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        );
        row.push(text);
        for (let s = 1; s < span; s++) row.push('');
      });
      if (row.length > 0) matrix.push(row);
    });
    if (matrix.length > 0) {
      tables.push({ name: `HTML Table ${idx + 1}`, matrix });
    }
  });
  return tables;
}

type ColKey =
  | 'employee_name'
  | 'employee_code'
  | 'work_date'
  | 'date_time'
  | 'punches'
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

  const maxScan = Math.min(rows.length, 25);
  for (let r = 0; r < maxScan; r++) {
    const row1 = Array.isArray(rows[r]) ? rows[r] : [];
    const row2 = Array.isArray(rows[r + 1]) ? rows[r + 1] : [];
    const maxCols = Math.max(row1.length, row2.length);
    if (maxCols < 2) continue;

    const row1Norms = row1.map(c => normalizeArabicHeader(String(c ?? '')));
    const row2Norms = row2.map(c => normalizeArabicHeader(String(c ?? '')));
    const hasSubHeader = row2Norms.some(t =>
      t.includes('وقت المغادره') ||
      t.includes('وقت الوصول') ||
      t.includes('وقت العوده') ||
      t.includes('break out') ||
      t.includes('break in') ||
      (row1Norms.some(h => h.includes('مغادرات')) && (t === 'من' || t === 'الي' || t === 'خروج' || t === 'دخول'))
    );

    const map: Partial<Record<ColKey, number>> = {};
    const assign = (key: ColKey, colIdx: number) => {
      if (map[key] === undefined) map[key] = colIdx;
    };

    for (let c = 0; c < maxCols; c++) {
      const h1 = row1Norms[c] || '';
      const h2 = hasSubHeader ? (row2Norms[c] || '') : '';
      const combined = `${h1} ${h2}`.trim();
      if (!combined) continue;

      if (
        combined.includes('اسم الموظف') ||
        combined === 'الموظف' ||
        combined === 'الاسم' ||
        combined === 'name' ||
        combined.includes('employee name')
      ) {
        assign('employee_name', c);
      } else if (
        combined.includes('الرقم الوظيفي') ||
        combined.includes('رقم الموظف') ||
        combined.includes('ac no') ||
        combined.includes('emp id') ||
        combined.includes('user id') ||
        combined === 'id'
      ) {
        assign('employee_code', c);
      } else if (
        combined.includes('وقت المغادره') ||
        combined.includes('break out') ||
        combined.includes('خروج مؤقت') ||
        (h1.includes('مغادرات') && (h2 === 'من' || h2 === 'خروج'))
      ) {
        assign('break_out', c);
      } else if (
        combined.includes('وقت الوصول') ||
        combined.includes('وقت العوده') ||
        combined.includes('break in') ||
        combined.includes('عوده') ||
        (h1.includes('مغادرات') && (h2 === 'الي' || h2 === 'دخول'))
      ) {
        assign('break_in', c);
      } else if (
        combined.includes('التاريخ والوقت') ||
        combined.includes('تاريخ ووقت') ||
        combined.includes('date time') ||
        combined.includes('datetime') ||
        combined.includes('وقت البصمه')
      ) {
        assign('date_time', c);
      } else if (
        combined.includes('البصمات') ||
        combined.includes('الحركات') ||
        combined.includes('punches') ||
        combined.includes('clockings') ||
        combined === 'time' ||
        combined === 'الاوقات'
      ) {
        assign('punches', c);
      } else if (combined.includes('تاريخ') || combined.includes('date')) {
        map.work_date = c;
      } else if (combined.includes('اليوم') && map.work_date === undefined) {
        assign('work_date', c);
      } else if (
        combined.includes('تسجيل دخول') ||
        combined.includes('تسجيل الدخول') ||
        combined.includes('وقت الدخول') ||
        combined.includes('وقت الحضور') ||
        combined.includes('اول بصمه') ||
        combined.includes('check in') ||
        combined.includes('clock in') ||
        combined.includes('c in') ||
        combined.includes('on duty') ||
        combined === 'دخول' ||
        combined === 'حضور' ||
        combined === 'الحضور' ||
        combined === 'in'
      ) {
        assign('check_in', c);
      } else if (
        combined.includes('تسجيل خروج') ||
        combined.includes('تسجيل الخروج') ||
        combined.includes('تسجيل مغادره') ||
        combined.includes('وقت الخروج') ||
        combined.includes('وقت الانصراف') ||
        combined.includes('اخر بصمه') ||
        combined.includes('check out') ||
        combined.includes('clock out') ||
        combined.includes('c out') ||
        combined.includes('off duty') ||
        combined === 'خروج' ||
        combined === 'الخروج' ||
        combined === 'انصراف' ||
        combined === 'الانصراف' ||
        combined === 'out'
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
        combined.includes('صافي الساعات') ||
        combined.includes('final hours') ||
        combined.includes('net hours') ||
        combined.includes('total hours')
      ) {
        assign('final_work_hours', c);
      } else if (combined.includes('عدد ساعات العمل') || combined.includes('ساعات العمل') || combined.includes('work hours') || combined.includes('work time')) {
        assign('work_hours', c);
      } else if (combined.includes('الاجازات') || combined.includes('اجازه') || combined.includes('leave') || combined.includes('حاله اليوم') || combined.includes('status')) {
        assign('leave_status', c);
      } else if (combined.includes('ملاحظات') || combined.includes('ملاحظه') || combined.includes('notes') || combined.includes('remarks')) {
        assign('notes', c);
      }
    }

    const score = Object.keys(map).length;
    if (score > best.score && (map.work_date !== undefined || map.date_time !== undefined || score >= 3)) {
      best = {
        headerRowEnd: hasSubHeader ? r + 1 : r,
        colMap: map,
        score
      };
    }
  }

  return best;
}

function sortTimesAsc(times: string[]): string[] {
  return [...times].sort((a, b) => a.localeCompare(b));
}

function mergeTwoAttendanceRows(existing: ParsedAttendanceRow, incoming: ParsedAttendanceRow): ParsedAttendanceRow {
  // دمج البصمات/السجلات لنفس التاريخ بدلاً من استبدال السطر السابق (مفيد جداً لتقارير أجهزة البصمة)
  const timesPool: string[] = [];
  [existing.check_in, existing.break_out, existing.break_in, existing.check_out,
    incoming.check_in, incoming.break_out, incoming.break_in, incoming.check_out]
    .forEach(t => {
      if (t && !timesPool.includes(t)) timesPool.push(t);
    });

  let checkIn = existing.check_in || incoming.check_in;
  let checkOut = incoming.check_out || existing.check_out;
  let breakOut = existing.break_out || incoming.break_out;
  let breakIn = existing.break_in || incoming.break_in;

  if (timesPool.length >= 2 && (!existing.check_out || !incoming.check_out || !incoming.check_in)) {
    const sorted = sortTimesAsc(timesPool);
    checkIn = sorted[0];
    checkOut = sorted[sorted.length - 1];
    if (sorted.length >= 4) {
      breakOut = sorted[1];
      breakIn = sorted[2];
    } else if (sorted.length === 3 && !breakOut) {
      breakOut = sorted[1];
    }
  }

  let workHours = incoming.work_hours || existing.work_hours || 0;
  if (checkIn && checkOut) {
    const calcW = diffHours(checkIn, checkOut);
    if (calcW !== null && calcW > 0) workHours = calcW;
  }
  let firstLeaveHours = incoming.first_leave_hours || existing.first_leave_hours || 0;
  if (breakOut && breakIn) {
    const calcFL = diffHours(breakOut, breakIn);
    if (calcFL !== null && calcFL > 0) firstLeaveHours = calcFL;
  }
  const secondLeaveHours = Math.max(existing.second_leave_hours || 0, incoming.second_leave_hours || 0);
  let finalWorkHours = workHours > 0
    ? Math.max(0, Math.round((workHours - firstLeaveHours - secondLeaveHours) * 100) / 100)
    : (incoming.final_work_hours || existing.final_work_hours || 0);

  let officialHoliday = incoming.official_holiday || existing.official_holiday || '';
  let holidayHours = incoming.holiday_hours || existing.holiday_hours || 0;
  if (checkIn) {
    const joHol = getJordanOfficialHolidayServer(existing.work_date);
    if (joHol) officialHoliday = joHol;
    if (officialHoliday && finalWorkHours > 0) holidayHours = finalWorkHours;
  }

  const leaveStatus = incoming.leave_status || existing.leave_status || '';
  const notes = [existing.notes, incoming.notes].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(' | ');

  return {
    work_date: existing.work_date,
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
  };
}

export function parseAttendanceWorkbook(
  fileBuffer: Buffer,
  fileName: string = '',
  options: { employeeName?: string; employeeCode?: string; defaultYear?: number } = {}
): { rows: ParsedAttendanceRow[]; sheetName: string; detectedColumns: string[]; previewHeaders?: string[] } {
  const lowerName = String(fileName || '').toLowerCase();
  let candidateTables: Array<{ name: string; matrix: any[][] }> = [];

  // 1. ملفات Word (.docx)
  if (lowerName.endsWith('.docx')) {
    candidateTables = extractMatricesFromDocx(fileBuffer);
  } else {
    // 2. فحص إن كان الملف HTML (أو .xls بصيغة HTML من أجهزة البصمة)
    const headPreview = fileBuffer.subarray(0, Math.min(fileBuffer.length, 512)).toString('utf8').trim().toLowerCase();
    const isHtmlContent = lowerName.endsWith('.html') || lowerName.endsWith('.htm') ||
      headPreview.startsWith('<html') || headPreview.startsWith('<!doctype') || headPreview.includes('<table');

    if (isHtmlContent) {
      const htmlText = decodeTextBufferSmart(fileBuffer);
      candidateTables = extractMatricesFromHtml(htmlText);
    }

    // 3. ملفات Excel / CSV / TSV / ODS عبر XLSX
    if (candidateTables.length === 0) {
      let workbook: XLSX.WorkBook;
      if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt')) {
        const text = decodeTextBufferSmart(fileBuffer);
        workbook = XLSX.read(text, { type: 'string', raw: true });
      } else {
        workbook = XLSX.read(fileBuffer, { type: 'buffer', raw: true });
      }
      const sheetNames = Array.isArray(workbook.SheetNames) ? workbook.SheetNames : [];
      for (const sName of sheetNames) {
        const sheet = workbook.Sheets[sName];
        if (!sheet) continue;
        const matrix: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
        if (Array.isArray(matrix) && matrix.length > 0) {
          candidateTables.push({ name: sName, matrix });
        }
      }
    }
  }

  if (candidateTables.length === 0) {
    throw new Error('الملف المرفق لا يحتوي على أي جداول صالحة للقراءة.');
  }

  // اختيار أفضل جدول/ورقة عمل (تطابق اسم/رقم الموظف أو أعلى تطابق للعواميد)
  const normEmpName = normalizeArabicHeader(options.employeeName || '');
  const normEmpCode = normalizeArabicHeader(options.employeeCode || '');

  let chosenSheetName = candidateTables[0].name;
  let chosenMatrix: any[][] = candidateTables[0].matrix;
  let chosenDetection = { headerRowEnd: -1, colMap: {} as Partial<Record<ColKey, number>>, score: -1 };

  for (const tbl of candidateTables) {
    const det = detectColumnsFromHeaderRows(tbl.matrix);
    const normSheet = normalizeArabicHeader(tbl.name);
    const nameBoost =
      (normEmpName && normSheet.includes(normEmpName)) ||
      (normEmpCode && normSheet.includes(normEmpCode))
        ? 50
        : 0;
    const effectiveScore = det.score + nameBoost;
    if (effectiveScore > chosenDetection.score) {
      chosenSheetName = tbl.name;
      chosenMatrix = tbl.matrix;
      chosenDetection = { ...det, score: effectiveScore };
    }
  }

  const colMap = { ...chosenDetection.colMap };
  let dataStartRow = chosenDetection.headerRowEnd + 1;

  // في حال لم تُكتشف الترويسة نصياً، نبحث تلقائياً عن عمود التاريخ وأعمدة الأوقات أو نطبق الترتيب القياسي
  if (Object.keys(colMap).length < 2) {
    let bestDateCol = -1;
    let bestDateHits = 0;
    const maxCheckRows = Math.min(chosenMatrix.length, 40);
    const maxCols = chosenMatrix.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0);
    for (let c = 0; c < maxCols; c++) {
      let hits = 0;
      for (let r = 0; r < maxCheckRows; r++) {
        if (parseFlexibleDate(chosenMatrix[r]?.[c])) hits++;
      }
      if (hits > bestDateHits) {
        bestDateHits = hits;
        bestDateCol = c;
      }
    }
    if (bestDateCol >= 0 && maxCols >= 10) {
      colMap.work_date = bestDateCol;
      colMap.check_in = bestDateCol + 1;
      colMap.break_out = bestDateCol + 2;
      colMap.break_in = bestDateCol + 3;
      colMap.check_out = bestDateCol + 4;
      colMap.official_holiday = bestDateCol + 5;
      colMap.leave_status = bestDateCol + 6;
      colMap.holiday_hours = bestDateCol + 7;
      colMap.work_hours = bestDateCol + 8;
      colMap.first_leave_hours = bestDateCol + 9;
      colMap.second_leave_hours = bestDateCol + 10;
      colMap.final_work_hours = bestDateCol + 11;
      colMap.notes = bestDateCol + 12;
      dataStartRow = 0;
    } else if (bestDateCol >= 0) {
      colMap.work_date = bestDateCol;
      // البحث عن أعمدة تحتوي على أوقات
      const timeCols: number[] = [];
      for (let c = 0; c < maxCols; c++) {
        if (c === bestDateCol) continue;
        let tHits = 0;
        for (let r = 0; r < maxCheckRows; r++) {
          if (extractAllTimesFromValue(chosenMatrix[r]?.[c]).length > 0) tHits++;
        }
        if (tHits >= 2) timeCols.push(c);
      }
      if (timeCols.length >= 1) colMap.check_in = timeCols[0];
      if (timeCols.length >= 2) colMap.check_out = timeCols[timeCols.length - 1];
      if (timeCols.length >= 4) {
        colMap.break_out = timeCols[1];
        colMap.break_in = timeCols[2];
      }
      dataStartRow = 0;
    }
  }

  // فلترة السطور الخاصة بالموظف إن كان الملف يضم عدة موظفين في نفس الورقة
  const hasEmpFilterCol = colMap.employee_name !== undefined || colMap.employee_code !== undefined;
  let shouldFilterByEmployee = false;
  if (hasEmpFilterCol && (normEmpName || normEmpCode)) {
    for (let r = dataStartRow; r < chosenMatrix.length; r++) {
      const line = chosenMatrix[r] || [];
      const rowEmpName = colMap.employee_name !== undefined ? normalizeArabicHeader(String(line[colMap.employee_name] ?? '')) : '';
      const rowEmpCode = colMap.employee_code !== undefined ? normalizeArabicHeader(String(line[colMap.employee_code] ?? '')) : '';
      const nameMatches = Boolean(normEmpName && rowEmpName && (rowEmpName === normEmpName || rowEmpName.includes(normEmpName) || normEmpName.includes(rowEmpName)));
      const codeMatches = Boolean(normEmpCode && rowEmpCode && (rowEmpCode === normEmpCode || rowEmpCode.includes(normEmpCode)));
      if (nameMatches || codeMatches) {
        shouldFilterByEmployee = true;
        break;
      }
    }
  }

  const defaultYear = options.defaultYear || new Date().getFullYear();
  const byDate = new Map<string, ParsedAttendanceRow>();

  for (let r = dataStartRow; r < chosenMatrix.length; r++) {
    const line = Array.isArray(chosenMatrix[r]) ? chosenMatrix[r] : [];
    if (line.every(cell => String(cell ?? '').trim() === '')) continue;

    // تخطي سطور المجاميع والإجمالي
    const lineJoinedNorm = normalizeArabicHeader(line.slice(0, 5).join(' '));
    if (
      lineJoinedNorm.includes('الاجمالي') ||
      lineJoinedNorm.includes('المجموع') ||
      lineJoinedNorm.includes('total')
    ) {
      continue;
    }

    if (shouldFilterByEmployee) {
      const rowEmpName = colMap.employee_name !== undefined ? normalizeArabicHeader(String(line[colMap.employee_name] ?? '')) : '';
      const rowEmpCode = colMap.employee_code !== undefined ? normalizeArabicHeader(String(line[colMap.employee_code] ?? '')) : '';
      const nameMatches = Boolean(normEmpName && rowEmpName && (rowEmpName === normEmpName || rowEmpName.includes(normEmpName) || normEmpName.includes(rowEmpName)));
      const codeMatches = Boolean(normEmpCode && rowEmpCode && (rowEmpCode === normEmpCode || rowEmpCode.includes(normEmpCode)));
      if (!nameMatches && !codeMatches) continue;
    }

    const getCell = (k: ColKey) => (colMap[k] !== undefined ? line[colMap[k]!] : '');

    // استخراج التاريخ (من عمود التاريخ أو عمود التاريخ والوقت أو العمود المجاور)
    let workDate = parseFlexibleDate(getCell('work_date'), defaultYear);
    if (!workDate && colMap.date_time !== undefined) {
      workDate = parseFlexibleDate(getCell('date_time'), defaultYear);
    }
    if (!workDate && colMap.work_date !== undefined) {
      const nextParsed = parseFlexibleDate(line[colMap.work_date + 1], defaultYear);
      if (nextParsed) workDate = nextParsed;
    }
    if (!workDate) continue;

    let checkIn = parseFlexibleTime(getCell('check_in'));
    let breakOut = parseFlexibleTime(getCell('break_out'));
    let breakIn = parseFlexibleTime(getCell('break_in'));
    let checkOut = parseFlexibleTime(getCell('check_out'));

    // دعم عمود "التاريخ والوقت" أو عمود "البصمات" الذي يحتوي على أكثر من وقت في نفس الخلية
    const extraTimes: string[] = [];
    if (colMap.date_time !== undefined) {
      extraTimes.push(...extractAllTimesFromValue(getCell('date_time')));
    }
    if (colMap.punches !== undefined) {
      extraTimes.push(...extractAllTimesFromValue(getCell('punches')));
    }
    if (colMap.check_in !== undefined) {
      const inTimes = extractAllTimesFromValue(getCell('check_in'));
      if (inTimes.length > 1) extraTimes.push(...inTimes);
    }
    if (extraTimes.length > 0 && !checkIn && !checkOut) {
      const sorted = sortTimesAsc(Array.from(new Set(extraTimes)));
      checkIn = sorted[0];
      if (sorted.length >= 2) checkOut = sorted[sorted.length - 1];
      if (sorted.length >= 4 && !breakOut && !breakIn) {
        breakOut = sorted[1];
        breakIn = sorted[2];
      }
    } else if (extraTimes.length >= 2 && checkIn && !checkOut) {
      const sorted = sortTimesAsc(Array.from(new Set([checkIn, ...extraTimes])));
      checkIn = sorted[0];
      checkOut = sorted[sorted.length - 1];
    }

    let officialHoliday = normalizeHolidayText(getCell('official_holiday'));
    const leaveStatus = normalizeLeaveStatus(getCell('leave_status'));
    let holidayHours = parseFlexibleHours(getCell('holiday_hours'));
    let workHours = parseFlexibleHours(getCell('work_hours'));
    let firstLeaveHours = parseFlexibleHours(getCell('first_leave_hours'));
    const secondLeaveHours = parseFlexibleHours(getCell('second_leave_hours'));
    let finalWorkHours = parseFlexibleHours(getCell('final_work_hours'));
    const notes = String(getCell('notes') ?? '').trim();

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

    if (checkIn) {
      const joHol = getJordanOfficialHolidayServer(workDate);
      if (joHol) officialHoliday = joHol;
      if (officialHoliday && holidayHours === 0 && finalWorkHours > 0) {
        holidayHours = finalWorkHours;
      }
    } else if (officialHoliday) {
      const joHol = getJordanOfficialHolidayServer(workDate);
      if (joHol && officialHoliday === joHol) {
        officialHoliday = '';
        holidayHours = 0;
      }
    }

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

    const parsedRow: ParsedAttendanceRow = {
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
    };

    const existing = byDate.get(workDate);
    if (existing) {
      byDate.set(workDate, mergeTwoAttendanceRows(existing, parsedRow));
    } else {
      byDate.set(workDate, parsedRow);
    }
  }

  const sorted = Array.from(byDate.values()).sort((a, b) => a.work_date.localeCompare(b.work_date));
  const previewHeaders = (chosenMatrix[Math.max(0, chosenDetection.headerRowEnd)] || [])
    .map(v => String(v ?? '').trim())
    .filter(Boolean)
    .slice(0, 12);

  return {
    rows: sorted,
    sheetName: chosenSheetName,
    detectedColumns: Object.keys(colMap),
    previewHeaders
  };
}
