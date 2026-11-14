import { describe, it, expect } from "vitest";
import { calculateEmi, calculateFoir, STANDARD_ANNUAL_INTEREST_RATE } from "../lib/calculator";

describe("Deterministic Underwriting Calculator", () => {
  it("uses standard interest rate of 14.50%", () => {
    expect(STANDARD_ANNUAL_INTEREST_RATE).toBe(0.145);
  });

  it("calculates reducing-balance EMI correctly for typical loan sizes", () => {
    // 500,000 for 36 months at 14.5% p.a.
    // Monthly rate = 0.145 / 12 = 0.012083333333333333
    // EMI = 500000 * 0.012083333333333333 * (1.0120833333333333^36) / ((1.0120833333333333^36) - 1)
    // EMI ~= 17,210
    const emi = calculateEmi(500000, 36);
    expect(emi).toBe(17210);
  });

  it("handles edge cases gracefully in EMI calculation", () => {
    expect(calculateEmi(0, 36)).toBe(0);
    expect(calculateEmi(-1000, 36)).toBe(0);
    expect(calculateEmi(100000, 0)).toBe(0);
  });

  it("calculates FOIR correctly", () => {
    // Net Income = 50,000; Existing obligations = 10,000; Proposed EMI = 15,000
    // Total obligations = 25,000 => FOIR = 50.0%
    const foir = calculateFoir(10000, 15000, 50000);
    expect(foir).toBe(50.0);
  });

  it("handles null or zero existing obligations", () => {
    const foir = calculateFoir(null, 15000, 50000);
    expect(foir).toBe(30.0);
  });

  it("returns null when income is absent or non-positive", () => {
    expect(calculateFoir(5000, 10000, null)).toBeNull();
    expect(calculateFoir(5000, 10000, 0)).toBeNull();
    expect(calculateFoir(5000, 10000, -100)).toBeNull();
  });
});
