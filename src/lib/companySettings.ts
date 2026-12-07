import { getAmmanYearNumber } from './ammanTime';

export interface CurrencyOption {
  code: string;
  label: string;
  nameAr: string;
  withBiAr: string;
  symbol: string;
}

export const CURRENCY_OPTIONS: CurrencyOption[] = [
  { code: 'JOD', label: 'دينار أردني (JOD)', nameAr: 'دينار أردني', withBiAr: 'بالدينار الأردني', symbol: 'د.أ' },
  { code: 'SAR', label: 'ريال سعودي (SAR)', nameAr: 'ريال سعودي', withBiAr: 'بالريال السعودي', symbol: 'ر.س' },
  { code: 'AED', label: 'درهم إماراتي (AED)', nameAr: 'درهم إماراتي', withBiAr: 'بالدرهم الإماراتي', symbol: 'د.إ' },
  { code: 'USD', label: 'دولار أمريكي (USD)', nameAr: 'دولار أمريكي', withBiAr: 'بالدولار الأمريكي', symbol: '$' },
  { code: 'KWD', label: 'دينار كويتي (KWD)', nameAr: 'دينار كويتي', withBiAr: 'بالدينار الكويتي', symbol: 'د.ك' },
  { code: 'QAR', label: 'ريال قطري (QAR)', nameAr: 'ريال قطري', withBiAr: 'بالريال القطري', symbol: 'ر.ق' },
  { code: 'BHD', label: 'دينار بحريني (BHD)', nameAr: 'دينار بحريني', withBiAr: 'بالدينار البحريني', symbol: 'د.ب' },
  { code: 'OMR', label: 'ريال عماني (OMR)', nameAr: 'ريال عماني', withBiAr: 'بالريال العماني', symbol: 'ر.ع' },
  { code: 'EGP', label: 'جنيه مصري (EGP)', nameAr: 'جنيه مصري', withBiAr: 'بالجنيه المصري', symbol: 'ج.م' },
  { code: 'ILS', label: 'شيكل (ILS)', nameAr: 'شيكل', withBiAr: 'بالشيكل', symbol: '₪' },
  { code: 'TRY', label: 'ليرة تركية (TRY)', nameAr: 'ليرة تركية', withBiAr: 'بالليرة التركية', symbol: '₺' },
  { code: 'EUR', label: 'يورو (EUR)', nameAr: 'يورو', withBiAr: 'باليورو', symbol: '€' }
];

export interface CompanySystemSettings {
  company_name: string;
  currency: string;
  currency_code: string;
  currency_symbol: string;
  currency_name_ar: string;
  currency_with_bi_ar: string;
  financial_year: number;
  updated_at?: string;
}

export const COMPANY_SETTINGS_LOCAL_KEY = 'erp_company_system_settings_v1';

export function resolveCurrencyMeta(rawCurrency?: string): CurrencyOption {
  const raw = String(rawCurrency || '').trim();
  if (!raw) return CURRENCY_OPTIONS[0];
  const upper = raw.toUpperCase();
  const matched = CURRENCY_OPTIONS.find(
    (opt) =>
      opt.label === raw ||
      opt.code === upper ||
      opt.symbol === raw ||
      opt.nameAr === raw ||
      raw.includes(`(${opt.code})`)
  );
  if (matched) return matched;
  // Custom currency entered as free text
  const codeMatch = raw.match(/\(([A-Za-z]{2,5})\)/);
  const cleanName = raw.replace(/\([A-Za-z]{2,5}\)/g, '').trim() || raw;
  return {
    code: codeMatch ? codeMatch[1].toUpperCase() : 'CUSTOM',
    label: raw,
    nameAr: cleanName,
    withBiAr: `بـ ${cleanName}`,
    symbol: codeMatch ? codeMatch[1].toUpperCase() : cleanName
  };
}

export function normalizeCompanySettings(input?: Partial<CompanySystemSettings> | null): CompanySystemSettings {
  const companyName = String(input?.company_name || '').trim() || 'نديم للحسابات';
  const curMeta = resolveCurrencyMeta(input?.currency || input?.currency_code || 'دينار أردني (JOD)');
  const currentYear = getAmmanYearNumber();

  return {
    company_name: companyName,
    currency: curMeta.label,
    currency_code: curMeta.code,
    currency_symbol: String(input?.currency_symbol || '').trim() || curMeta.symbol,
    currency_name_ar: curMeta.nameAr,
    currency_with_bi_ar: curMeta.withBiAr,
    financial_year: currentYear,
    updated_at: input?.updated_at
  };
}
