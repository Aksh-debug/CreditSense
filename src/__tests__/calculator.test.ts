import { describe, it, expect } from "vitest";
import { ANNUAL_INTEREST_RATE, calculateFoir, calculateMonthlyEmi } from "@/lib/calculator";

describe("Deterministic EMI & FOIR calculator", () => {
  it("computes reducing-balance EMI at 14.50% p.a.", () => {
    // 400,000 over 36 months at 14.50% p.a. -> 13,768
    expect(ANNUAL_INTEREST_RATE).toBe(0.145);
    expect(calculateMonthlyEmi(400_000, 36)).toBe(13768);
    expect(calculateMonthlyEmi(0, 36)).toBe(0);
    expect(calculateMonthlyEmi(400_000, 0)).toBe(0);
  });

  it("computes FOIR percentage rounded to 2 decimal places", () => {
    expect(calculateFoir(15_000, 13_768, 85_000)).toBe(33.84);
    expect(calculateFoir(null, 13_768, 85_000)).toBe(16.2);
    expect(calculateFoir(15_000, 13_768, null)).toBeNull();
    expect(calculateFoir(15_000, 13_768, 0)).toBeNull();
  });
});
