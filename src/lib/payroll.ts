export interface PayrollCalculationInput {
  salary?: number;
  dailyWorkingHours?: number;
  monthlyWorkingHours?: number | null;
  actualHours?: number;
  plusHours?: number;
  minusHours?: number;
  finalMinutes?: number;
  overtimeDaysOver9h?: number;
  overtimeHours?: number;
  overtimeMinutes?: number;
  holidayHours?: number;
  holidayMinutes?: number;
  remainingLeaveDays?: number;
  extraAllowance?: number;
  salesCommission?: number;
  socialSecurityStatus?: string;
  socialSecuritySalary?: number;
  advancesTotal?: number;
}

export interface PayrollCalculationResult {
  final_work_hours: number;
  month_hours_wage: number;
  month_minutes_wage: number;
  ministerial_overtime_diff: number;
  overtime_hours_amount: number;
  overtime_minutes_amount: number;
  holiday_hours_amount: number;
  holiday_minutes_amount: number;
  remaining_annual_leave_value: number;
  extra_allowance: number;
  sales_commission: number;
  deduction_social_security: number;
  deduction_advances: number;
  deduction_incomplete_hours: number;
  total_entitlements_before_commission: number;
  total_deductions: number;
  remaining_salary_before_commission: number;
  total_entitlements_with_commission: number;
  net_payable_with_commission: number;
}

export function calculatePayrollRates(
  basicSalary: number,
  dailyWorkingHours: number = 8,
  extraAllowance: number = 0
) {
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  const salary = Math.max(0, num(basicSalary));
  const extra = Math.max(0, num(extraAllowance));
  const dailyHours = Math.max(0, num(dailyWorkingHours) || 8);

  if (salary <= 0 || dailyHours <= 0) {
    return {
      basicSalary: salary,
      extraAllowance: extra,
      dailyHours,
      extraMultiplier: 0,
      dailyWage: 0,
      hourlyWage: 0,
      minuteWage: 0,
      overtimeHourly: 0,
      overtimeMinute: 0,
      ministerialDiff: 0,
      holidayHourly: 0,
      holidayMinute: 0,
      totalSalary: salary + extra
    };
  }

  const dailyWage = salary / 30;
  const hourlyWage = dailyHours >= 8 ? dailyWage / 8 : dailyWage / dailyHours;
  const minuteWage = hourlyWage / 60;
  const overtimeHourly = hourlyWage * 1.25;
  const overtimeMinute = overtimeHourly / 60;
  const holidayHourly = hourlyWage * 1.5;
  const holidayMinute = holidayHourly / 60;

  const extraMultiplier = dailyHours > 8 ? (dailyHours - 8) * 26 : 0;
  const ministerialDiff = extraMultiplier > 0 ? overtimeHourly * extraMultiplier : 0;
  const totalSalary = salary + ministerialDiff + extra;

  return {
    basicSalary: salary,
    extraAllowance: extra,
    dailyHours,
    extraMultiplier,
    dailyWage,
    hourlyWage,
    minuteWage,
    overtimeHourly,
    overtimeMinute,
    ministerialDiff,
    holidayHourly,
    holidayMinute,
    totalSalary
  };
}

export function calculateMonthlyPayroll(
  input: PayrollCalculationInput = {}
): PayrollCalculationResult {
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const round3 = (n: number) => Math.round(n * 1000) / 1000;
  const round4 = (n: number) => Math.round(n * 10000) / 10000;

  const salary = Math.max(0, num(input.salary));
  const dailyHours = Math.max(0, num(input.dailyWorkingHours) || 8);
  const plannedMonthlyHours =
    input.monthlyWorkingHours !== null &&
    input.monthlyWorkingHours !== undefined &&
    num(input.monthlyWorkingHours) > 0
      ? num(input.monthlyWorkingHours)
      : dailyHours * 30;

  const dayRate = salary / 30;
  const hourRate =
    dailyHours <= 0 ? 0 : dailyHours >= 8 ? dayRate / 8 : dayRate / dailyHours;
  const minuteRate = hourRate / 60;
  const overtimeHourRate = hourRate * 1.25;
  const overtimeMinuteRate = overtimeHourRate / 60;
  const holidayHourRate = hourRate * 1.5;
  const holidayMinuteRate = holidayHourRate / 60;

  const rawFinalHours = Math.max(
    0,
    num(input.actualHours) + num(input.plusHours) - num(input.minusHours)
  );
  const finalHours =
    rawFinalHours === 0 ? 0 : Math.min(plannedMonthlyHours, rawFinalHours);
  const minsFinal = finalHours === 0 ? 0 : Math.max(0, num(input.finalMinutes));

  const monthHoursWage =
    finalHours === 0
      ? 0
      : dailyHours > 8 && finalHours > 240
      ? 240 * hourRate
      : finalHours * hourRate;

  const monthMinutesWage = minsFinal * minuteRate;

  const ministerialOvertimeDiff =
    dailyHours > 8 && finalHours > 0
      ? finalHours >= plannedMonthlyHours
        ? (dailyHours - 8) * 26 * overtimeHourRate
        : Math.max(0, num(input.overtimeDaysOver9h)) * overtimeHourRate
      : 0;

  const overtimeHoursAmount = Math.max(0, num(input.overtimeHours)) * overtimeHourRate;
  const overtimeMinutesAmount = Math.max(0, num(input.overtimeMinutes)) * overtimeMinuteRate;
  const holidayHoursAmount = Math.max(0, num(input.holidayHours)) * holidayHourRate;
  const holidayMinutesAmount = Math.max(0, num(input.holidayMinutes)) * holidayMinuteRate;
  const remainingAnnualLeaveValue = Math.max(0, num(input.remainingLeaveDays)) * dayRate;
  const extraAllowance = finalHours === 0 ? 0 : Math.max(0, num(input.extraAllowance));
  const salesCommission = Math.max(0, num(input.salesCommission));

  const deductionSocialSecurity =
    String(input.socialSecurityStatus || '').trim() === 'مسجّل'
      ? Math.max(0, num(input.socialSecuritySalary)) * 0.075
      : 0;

  const deductionAdvances = Math.max(0, num(input.advancesTotal));

  const deductionIncompleteHours =
    dailyHours > 8 && finalHours > 0 && finalHours < plannedMonthlyHours
      ? Math.max(
          0,
          monthHoursWage +
            ministerialOvertimeDiff -
            (finalHours * hourRate + minsFinal * minuteRate)
        )
      : 0;

  const totalEntitlementsBeforeCommission =
    monthHoursWage +
    monthMinutesWage +
    ministerialOvertimeDiff +
    overtimeHoursAmount +
    overtimeMinutesAmount +
    holidayHoursAmount +
    holidayMinutesAmount +
    remainingAnnualLeaveValue +
    extraAllowance;

  const totalDeductions =
    deductionSocialSecurity + deductionAdvances + deductionIncompleteHours;

  const remainingSalaryBeforeCommission =
    totalEntitlementsBeforeCommission - totalDeductions;

  const totalEntitlementsWithCommission =
    totalEntitlementsBeforeCommission + salesCommission;

  const netPayableWithCommission =
    remainingSalaryBeforeCommission + salesCommission;

  return {
    final_work_hours: round4(finalHours),
    month_hours_wage: round3(monthHoursWage),
    month_minutes_wage: round3(monthMinutesWage),
    ministerial_overtime_diff: round3(ministerialOvertimeDiff),
    overtime_hours_amount: round3(overtimeHoursAmount),
    overtime_minutes_amount: round3(overtimeMinutesAmount),
    holiday_hours_amount: round3(holidayHoursAmount),
    holiday_minutes_amount: round3(holidayMinutesAmount),
    remaining_annual_leave_value: round3(remainingAnnualLeaveValue),
    extra_allowance: round3(extraAllowance),
    sales_commission: round3(salesCommission),
    deduction_social_security: round3(deductionSocialSecurity),
    deduction_advances: round3(deductionAdvances),
    deduction_incomplete_hours: round3(deductionIncompleteHours),
    total_entitlements_before_commission: round2(totalEntitlementsBeforeCommission),
    total_deductions: round3(totalDeductions),
    remaining_salary_before_commission: round2(remainingSalaryBeforeCommission),
    total_entitlements_with_commission: round2(totalEntitlementsWithCommission),
    net_payable_with_commission: round2(netPayableWithCommission)
  };
}

export function computeNextEmployeeNumberDetails(
  existingCodes: Array<string | number | null | undefined>,
  defaultCode: string = 'EMP-001'
): { next_employee_id: string; last_employee_id: string } {
  const normalizeDigits = (raw: string) =>
    raw
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

  const usedNormalized = new Set<string>();
  let bestNum = -1;
  let bestPrefix = '';
  let bestDigits = '';
  let bestRaw = '';

  for (const item of existingCodes || []) {
    const rawTrimmed = String(item ?? '').trim();
    const cleaned = normalizeDigits(rawTrimmed);
    if (!cleaned) continue;
    usedNormalized.add(cleaned.toLowerCase());
    const match = cleaned.match(/^(.*?)(\d+)$/);
    if (!match) continue;
    const numVal = Number(match[2]);
    if (!Number.isSafeInteger(numVal) || numVal < 0 || numVal >= Number.MAX_SAFE_INTEGER) continue;
    if (numVal > bestNum) {
      bestNum = numVal;
      bestPrefix = match[1];
      bestDigits = match[2];
      bestRaw = rawTrimmed;
    }
  }

  if (bestNum < 0) {
    let fallbackCandidate = defaultCode;
    const defMatch = normalizeDigits(defaultCode).match(/^(.*?)(\d+)$/);
    if (defMatch) {
      let defNum = Number(defMatch[2]);
      const defPrefix = defMatch[1];
      const defDigits = defMatch[2];
      const defPadded = defDigits.length > 1 && defDigits.startsWith('0');
      while (usedNormalized.has(fallbackCandidate.toLowerCase())) {
        defNum += 1;
        const formatted = defPadded ? String(defNum).padStart(defDigits.length, '0') : String(defNum);
        fallbackCandidate = `${defPrefix}${formatted}`;
      }
    }
    return { next_employee_id: fallbackCandidate, last_employee_id: '' };
  }

  let nextNum = bestNum + 1;
  const isZeroPadded = bestDigits.length > 1 && bestDigits.startsWith('0');
  const formatCode = (n: number) => {
    const nextDigits = isZeroPadded
      ? String(n).padStart(bestDigits.length, '0')
      : String(n);
    return `${bestPrefix}${nextDigits}`;
  };

  let candidate = formatCode(nextNum);
  while (usedNormalized.has(candidate.toLowerCase())) {
    nextNum += 1;
    candidate = formatCode(nextNum);
  }

  return {
    next_employee_id: candidate,
    last_employee_id: bestRaw
  };
}

export function computeNextEmployeeNumber(
  existingCodes: Array<string | number | null | undefined>,
  defaultCode: string = 'EMP-001'
): string {
  return computeNextEmployeeNumberDetails(existingCodes, defaultCode).next_employee_id;
}
