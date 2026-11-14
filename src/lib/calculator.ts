/**
 * Deterministic financial calculations for reducing-balance EMI and FOIR.
 * Standard unsecured personal loan rate: 14.50% p.a.
 */

export const STANDARD_ANNUAL_INTEREST_RATE = 0.145;

/**
 * Calculates reducing-balance Equated Monthly Installment (EMI).
 * Formula: E = P * r * (1 + r)^n / ((1 + r)^n - 1)
 */
export function calculateEmi(
  amountRequested: number,
  tenureMonths: number,
  annualRate: number = STANDARD_ANNUAL_INTEREST_RATE
): number {
  if (amountRequested <= 0 || tenureMonths <= 0) return 0;

  const monthlyRate = annualRate / 12.0;
  const compounded = Math.pow(1.0 + monthlyRate, tenureMonths);
  const emi = (amountRequested * monthlyRate * compounded) / (compounded - 1.0);
  return Math.round(emi);
}

/**
 * Calculates Fixed Obligation to Income Ratio (FOIR) percentage.
 * Formula: FOIR = ((existingObligations + proposedEmi) / netMonthlyIncome) * 100
 */
export function calculateFoir(
  existingObligations: number | null,
  proposedEmi: number,
  netMonthlyIncome: number | null
): number | null {
  if (!netMonthlyIncome || netMonthlyIncome <= 0) {
    return null;
  }

  const obligations = existingObligations && existingObligations > 0 ? existingObligations : 0;
  const total = obligations + proposedEmi;
  const foir = (total / netMonthlyIncome) * 100.0;
  return Math.round(foir * 100) / 100;
}
