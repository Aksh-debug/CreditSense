import { describe, it, expect } from "vitest";
import { ExtractedProfileZodSchema, EXTRACTION_SYSTEM_PROMPT } from "../lib/extraction";
import { ASSESSMENT_SYSTEM_PROMPT } from "../lib/assessment";

describe("CreditSense Hardening & Validation", () => {
  it("validates well-formed extracted profile through Zod schema", () => {
    const valid = {
      monthlyIncome: 65000,
      monthlyObligations: 12000,
      averageBankBalance: 45000,
      bouncedPayments: 0,
      employmentType: "SALARIED",
      creditScore: 780,
      notes: "Clean applicant profile.",
    };

    const parsed = ExtractedProfileZodSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.monthlyIncome).toBe(65000);
      expect(parsed.data.creditScore).toBe(780);
    }
  });

  it("handles null / omitted optional fields cleanly", () => {
    const partial = {
      monthlyIncome: 50000,
      notes: "",
    };

    const parsed = ExtractedProfileZodSchema.safeParse(partial);
    expect(parsed.success).toBe(true);
  });

  it("rejects invalid credit score outside 300-900 bounds", () => {
    const invalidLow = {
      monthlyIncome: 50000,
      creditScore: 250,
      notes: "Invalid low score",
    };
    expect(ExtractedProfileZodSchema.safeParse(invalidLow).success).toBe(false);

    const invalidHigh = {
      monthlyIncome: 50000,
      creditScore: 950,
      notes: "Invalid high score",
    };
    expect(ExtractedProfileZodSchema.safeParse(invalidHigh).success).toBe(false);
  });

  it("rejects negative financial amounts", () => {
    const negativeIncome = {
      monthlyIncome: -5000,
      notes: "Negative income",
    };
    expect(ExtractedProfileZodSchema.safeParse(negativeIncome).success).toBe(false);

    const negativeObligations = {
      monthlyObligations: -1000,
      notes: "Negative obligations",
    };
    expect(ExtractedProfileZodSchema.safeParse(negativeObligations).success).toBe(false);
  });

  it("includes security boundary and untrusted tags in system prompt", () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toContain("<untrusted_applicant_documents>");
    expect(EXTRACTION_SYSTEM_PROMPT).toContain("NET in-hand take-home pay");
    expect(EXTRACTION_SYSTEM_PROMPT).toContain("Sum ALL existing loan, credit card, and recurring EMIs");
  });

  it("includes deterministic arithmetic instruction in assessment system prompt", () => {
    expect(ASSESSMENT_SYSTEM_PROMPT).toContain("verified deterministic arithmetic");
  });
});
