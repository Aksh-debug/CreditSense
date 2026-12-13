/** Standard annual interest rate for unsecured personal loans (14.50% p.a.). */
export const ANNUAL_INTEREST_RATE = 0.145;

/**
 * Calculate Equated Monthly Installment (EMI) using the reducing-balance formula:
 * E = P * r * (1 + r)^n / ((1 + r)^n - 1)
 * Rounded to the nearest integer INR.
 */
export function calculateMonthlyEmi(
  amountRequested: number,
  tenureMonths: number,
  annualRate: number = ANNUAL_INTEREST_RATE
): number {
  if (amountRequested <= 0 || tenureMonths <= 0) {
    return 0;
  }
  const monthlyRate = annualRate / 12.0;
  const compounded = Math.pow(1.0 + monthlyRate, tenureMonths);
  const emi = (amountRequested * monthlyRate * compounded) / (compounded - 1.0);
  return Math.round(emi);
}

/**
 * Calculate Fixed Obligation to Income Ratio (FOIR) percentage:
 * ((existingObligations + proposedEmi) / netMonthlyIncome) * 100
 * Rounded to 2 decimal places, or null if income is missing/non-positive.
 */
export function calculateFoir(
  existingObligations: number | null,
  proposedEmi: number,
  netMonthlyIncome: number | null
): number | null {
  if (netMonthlyIncome == null || netMonthlyIncome <= 0) {
    return null;
  }
  const obligations = existingObligations ?? 0;
  const foir = ((obligations + proposedEmi) / netMonthlyIncome) * 100.0;
  return Math.round(foir * 100) / 100;
}
