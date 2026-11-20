import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import { isEvalAuthorized } from "@/lib/eval-auth";
import { computeConfigFingerprint, runPipeline } from "@/lib/pipeline";
import { embed, getEmbeddingCacheKey } from "@/lib/embeddings";
import * as extractionModule from "@/lib/extraction";
import * as ragModule from "@/lib/rag";
import * as assessmentModule from "@/lib/assessment";
import { POST as runHandler } from "@/app/api/eval/run/route";
import { GET as policyHandler } from "@/app/api/eval/policy/route";
import { prisma } from "@/lib/prisma";

describe("CreditSense Evaluation Seam & Pipeline", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("eval-auth", () => {
    it("returns false if EVAL_API_KEY is unset", () => {
      delete process.env.EVAL_API_KEY;
      const req = new Request("http://localhost:3000/api/eval/run", {
        headers: { "x-api-key": "secret" },
      });
      expect(isEvalAuthorized(req)).toBe(false);
    });

    it("returns false if header is missing or incorrect", () => {
      process.env.EVAL_API_KEY = "test-secret-123";
      const reqNoHeader = new Request("http://localhost:3000/api/eval/run");
      expect(isEvalAuthorized(reqNoHeader)).toBe(false);

      const reqWrongHeader = new Request("http://localhost:3000/api/eval/run", {
        headers: { "x-api-key": "wrong-secret" },
      });
      expect(isEvalAuthorized(reqWrongHeader)).toBe(false);
    });

    it("returns true with matching x-api-key or Bearer token using constant-time comparison", () => {
      process.env.EVAL_API_KEY = "test-secret-123";
      const reqApiKey = new Request("http://localhost:3000/api/eval/run", {
        headers: { "x-api-key": "test-secret-123" },
      });
      expect(isEvalAuthorized(reqApiKey)).toBe(true);

      const reqBearer = new Request("http://localhost:3000/api/eval/run", {
        headers: { authorization: "Bearer test-secret-123" },
      });
      expect(isEvalAuthorized(reqBearer)).toBe(true);
    });
  });

  describe("embedding cache", () => {
    it("generates deterministic sha256 cache keys", () => {
      const key1 = getEmbeddingCacheKey("sample text", "query", "embed-v4.0");
      const key2 = getEmbeddingCacheKey("sample text", "query", "embed-v4.0");
      const keyDifferent = getEmbeddingCacheKey("sample text", "document", "embed-v4.0");

      expect(key1).toBe(key2);
      expect(key1).not.toBe(keyDifferent);
      expect(key1).toHaveLength(64);
    });

    it("retrieves cached vector from disk without hitting the network", async () => {
      const cacheDir = path.resolve(process.cwd(), ".cache", "embeddings");
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }

      const text = "cached banking policy snippet";
      const key = getEmbeddingCacheKey(text, "query", "embed-v4.0");
      const fakeVec = new Array(1024).fill(0.42);

      fs.writeFileSync(path.join(cacheDir, `${key}.json`), JSON.stringify(fakeVec), "utf-8");

      // Even if COHERE_API_KEY is not set, cached embed() succeeds!
      delete process.env.COHERE_API_KEY;
      const res = await embed([text], "query");

      expect(res).toHaveLength(1);
      expect(res[0]).toEqual(fakeVec);
    });
  });

  describe("configFingerprint", () => {
    it("generates a stable 64-character hash of pipeline parameters", () => {
      const fp1 = computeConfigFingerprint();
      const fp2 = computeConfigFingerprint();
      expect(fp1).toBe(fp2);
      expect(fp1).toHaveLength(64);
    });
  });

  describe("runPipeline execution", () => {
    const mockApp = {
      applicantName: "Aarav Sharma",
      amountRequested: 500000,
      tenureMonths: 24,
      purpose: "Home renovation",
    };

    const mockExtracted: extractionModule.ExtractedFields = {
      monthlyIncome: 85000,
      monthlyObligations: 20000,
      averageBankBalance: 110000,
      bouncedPayments: 0,
      employmentType: "SALARIED",
      creditScore: 760,
      notes: "Clean profile",
    };

    const mockChunks = [
      {
        id: "chunk-1",
        title: "FOIR / debt-to-income ceiling",
        content: "FOIR ceiling is 50%",
        distance: 0.12,
      },
    ];

    const mockAssessment: assessmentModule.AssessmentResult = {
      recommendation: "APPROVE",
      confidence: 90,
      reasoning: "Applicant meets all income and credit criteria.",
      findings: [
        {
          label: "FOIR within limits",
          severity: "low",
          detail: "FOIR is ~30%",
          policyRef: "FOIR / debt-to-income ceiling",
        },
      ],
      citedPolicyIds: ["chunk-1"],
      retrievedChunks: mockChunks,
      modelUsed: "llama-3.3-70b-versatile",
      tokenUsage: {
        promptTokens: 250,
        completionTokens: 80,
        totalTokens: 330,
      },
    };

    it("orchestrates extraction → retrieval → assessment and returns full trace", async () => {
      const extractSpy = vi
        .spyOn(extractionModule, "extractProfile")
        .mockResolvedValue(mockExtracted);
      const retrieveSpy = vi
        .spyOn(ragModule, "retrievePolicy")
        .mockResolvedValue(mockChunks);
      const assessSpy = vi
        .spyOn(assessmentModule, "assess")
        .mockResolvedValue(mockAssessment);

      const trace = await runPipeline({
        application: mockApp,
        documents: [
          {
            type: "PAYSLIP",
            fileName: "payslip.txt",
            rawText: "Salary: 85000",
          },
        ],
      });

      expect(extractSpy).toHaveBeenCalledTimes(1);
      expect(retrieveSpy).toHaveBeenCalledTimes(1);
      expect(assessSpy).toHaveBeenCalledTimes(1);

      expect(trace.application).toEqual(mockApp);
      expect(trace.extracted).toEqual(mockExtracted);
      expect(trace.retrievedChunks).toEqual(mockChunks);
      expect(trace.recommendation).toBe("APPROVE");
      expect(trace.confidence).toBe(90);
      expect(trace.tokenUsage?.totalTokens).toBe(330);
      expect(trace.latencies.totalMs).toBeGreaterThanOrEqual(0);
      expect(trace.configFingerprint).toHaveLength(64);
    });

    it("respects profileOverride and isolates assessment without calling extractProfile", async () => {
      const extractSpy = vi.spyOn(extractionModule, "extractProfile");
      const retrieveSpy = vi
        .spyOn(ragModule, "retrievePolicy")
        .mockResolvedValue(mockChunks);
      const assessSpy = vi
        .spyOn(assessmentModule, "assess")
        .mockResolvedValue(mockAssessment);

      const override = {
        monthlyIncome: 120000,
        monthlyObligations: 15000,
        averageBankBalance: 200000,
        bouncedPayments: 0,
        employmentType: "SALARIED",
        creditScore: 800,
      };

      const trace = await runPipeline({
        application: mockApp,
        profileOverride: override,
      });

      expect(extractSpy).not.toHaveBeenCalled();
      expect(retrieveSpy).toHaveBeenCalledTimes(1);
      expect(assessSpy).toHaveBeenCalledTimes(1);

      expect(trace.extracted.monthlyIncome).toBe(120000);
      expect(trace.extracted.creditScore).toBe(800);
      expect(trace.latencies.extractionMs).toBe(0);
    });
    it("appends reasoning first then content when delta has both", async () => {
      const mockStream = (async function* () {
        yield {
          choices: [
            {
              delta: {
                reasoning: "Reasoning part. ",
                content: "Content part.",
                tool_calls: [
                  {
                    id: "call-1",
                    function: {
                      arguments: JSON.stringify({
                        recommendation: "APPROVE",
                        confidence: 90,
                        findings: [],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        };
      })();

      const { groq } = await import("@/lib/anthropic");
      vi.spyOn(groq.chat.completions, "create").mockResolvedValue(mockStream as any);

      const streamedText: string[] = [];
      const res = await assessmentModule.assess(
        {
          applicantName: "Test User",
          amountRequested: 100000,
          tenureMonths: 12,
          purpose: "Personal",
        },
        {
          monthlyIncome: 50000,
          monthlyObligations: 10000,
          averageBankBalance: 20000,
          bouncedPayments: 0,
          employmentType: "SALARIED",
          creditScore: 750,
          notes: "Good profile",
        },
        (t) => streamedText.push(t),
        []
      );

      expect(res.reasoning).toBe("Reasoning part. Content part.");
      expect(streamedText.join("")).toBe("Reasoning part. Content part.");
      expect(res.recommendation).toBe("APPROVE");
    });
  });

  describe("API Route Handlers", () => {
    beforeEach(() => {
      process.env.EVAL_API_KEY = "test-eval-key";
    });

    it("POST /api/eval/run returns 404 if EVAL_API_KEY is unset", async () => {
      delete process.env.EVAL_API_KEY;
      const req = new Request("http://localhost:3000/api/eval/run", {
        method: "POST",
        headers: { "x-api-key": "any-key", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const res = await runHandler(req);
      expect(res.status).toBe(404);
    });

    it("POST /api/eval/run returns 401 if key is incorrect", async () => {
      const req = new Request("http://localhost:3000/api/eval/run", {
        method: "POST",
        headers: { "x-api-key": "invalid-key", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const res = await runHandler(req);
      expect(res.status).toBe(401);
    });

    it("POST /api/eval/run returns 400 on invalid payload", async () => {
      const req = new Request("http://localhost:3000/api/eval/run", {
        method: "POST",
        headers: { "x-api-key": "test-eval-key", "Content-Type": "application/json" },
        body: JSON.stringify({ invalid: true }),
      });
      const res = await runHandler(req);
      expect(res.status).toBe(400);
    });

    it("POST /api/eval/run returns 429 and retry-after header when rate limited", async () => {
      process.env.EVAL_API_KEY = "test-eval-key";
      const rateLimitErr = Object.assign(new Error("Rate limit reached. Please try again in 5s."), {
        status: 429,
        headers: new Headers({ "retry-after": "5" }),
      });
      vi.spyOn(extractionModule, "extractProfile").mockRejectedValue(rateLimitErr);

      const req = new Request("http://localhost:3000/api/eval/run", {
        method: "POST",
        headers: { "x-api-key": "test-eval-key", "Content-Type": "application/json" },
        body: JSON.stringify({
          application: {
            applicantName: "Rate Limit Test",
            amountRequested: 100000,
            tenureMonths: 12,
            purpose: "Personal",
          },
          documents: [
            { type: "PAYSLIP", fileName: "pay.txt", rawText: "income 50000" },
          ],
        }),
      });
      const res = await runHandler(req);
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("5");
    });

    it("GET /api/eval/policy returns policy chunk ids and titles", async () => {
      vi.spyOn(prisma.policyChunk, "findMany").mockResolvedValue([
        { id: "chunk-1", title: "FOIR ceiling" } as any,
        { id: "chunk-2", title: "CIBIL minimum" } as any,
      ]);

      const req = new Request("http://localhost:3000/api/eval/policy", {
        headers: { "x-api-key": "test-eval-key" },
      });
      const res = await policyHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.chunks).toEqual([
        { id: "chunk-1", title: "FOIR ceiling" },
        { id: "chunk-2", title: "CIBIL minimum" },
      ]);
    });
  });
});
