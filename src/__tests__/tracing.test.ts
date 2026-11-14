import { describe, it, expect } from "vitest";
import {
  hashPii,
  maskApplicantName,
  maskDocumentText,
  createPipelineTrace,
  recordHumanAgreement,
} from "../lib/tracing";

describe("CreditSense Observability & PII Masking", () => {
  it("deterministically hashes PII strings", () => {
    const hash1 = hashPii("Rajesh Sharma");
    const hash2 = hashPii("Rajesh Sharma");
    const hash3 = hashPii("Sunita Patel");

    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hash3);
    expect(hash1.length).toBe(16);
  });

  it("masks applicant names with initials and deterministic hash", () => {
    const masked = maskApplicantName("Priya Sharma");
    expect(masked).toContain("P***");
    expect(masked).toContain("S***");
    expect(masked).not.toContain("Priya");
    expect(masked).not.toContain("Sharma");
    expect(masked).toContain("[");
  });

  it("masks raw document text into hash and length", () => {
    const masked = maskDocumentText(
      "payslip.pdf",
      "Confidential salary info: Rs. 150,000"
    );
    expect(masked.fileName).toBe("payslip.pdf");
    expect(masked.hash.length).toBe(16);
    expect(masked.length).toBe("Confidential salary info: Rs. 150,000".length);
    expect(JSON.stringify(masked)).not.toContain("Confidential salary info");
  });

  it("runs fail-safe tracer without throwing when Langfuse is unconfigured", async () => {
    const tracer = createPipelineTrace({
      applicantName: "Aarav Gupta",
      amountRequested: 500000,
      tenureMonths: 24,
      purpose: "Home Renovation",
      configFingerprint: "test-fp-1234",
    });

    expect(tracer.traceId).toBeDefined();

    const span1 = tracer.startSpan("extraction", { docCount: 1 });
    expect(span1.name).toBe("extraction");
    tracer.endSpan(span1, { monthlyIncome: 80000 });

    const span2 = tracer.startSpan("retrieval", { query: "test query" });
    tracer.endSpan(span2, { chunkCount: 4 });

    const span3 = tracer.startSpan("assessment", { model: "test-model" });
    tracer.endSpan(span3, { recommendation: "APPROVE" });

    // Finalize should not throw
    await expect(
      tracer.finalize(
        {
          recommendation: "APPROVE",
          confidence: 90,
          reasoning: "Good profile",
          findingsCount: 1,
          citedPolicyIds: ["PL-001"],
        },
        150
      )
    ).resolves.not.toThrow();
  });

  it("records human agreement without throwing when Langfuse is unconfigured", async () => {
    await expect(
      recordHumanAgreement({
        applicationId: "app-test-123",
        agreedWithAi: true,
        humanOutcome: "APPROVED",
        aiRecommendation: "APPROVE",
        note: "Verified payslip",
      })
    ).resolves.not.toThrow();
  });
});
