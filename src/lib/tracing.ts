import crypto from "crypto";
import { Langfuse } from "langfuse";
import type { ExtractedFields } from "./extraction";
import type { RetrievedChunk } from "./rag";
import type { AssessmentResult, TokenUsage } from "./assessment";

// Enable Langfuse only when valid API keys are configured in environment.
const isLangfuseConfigured = Boolean(
  process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY
);

export const langfuse = isLangfuseConfigured
  ? new Langfuse({
      publicKey: process.env.LANGFUSE_PUBLIC_KEY,
      secretKey: process.env.LANGFUSE_SECRET_KEY,
      baseUrl: process.env.LANGFUSE_BASEURL || "https://cloud.langfuse.com",
      flushAt: 1,
    })
  : null;

/**
 * Deterministically hashes a sensitive PII string using SHA-256.
 */
export function hashPii(value: string): string {
  if (!value) return "";
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/**
 * Masks applicant name while preserving auditability via deterministic hash.
 * Example: "Rajesh Sharma" -> "R*** S*** [a7f23c9...]"
 */
export function maskApplicantName(name: string): string {
  if (!name) return "Anonymous";
  const parts = name.trim().split(/\s+/);
  const maskedParts = parts.map((p) => (p.length > 0 ? `${p[0]}***` : ""));
  return `${maskedParts.join(" ")} [${hashPii(name)}]`;
}

/**
 * Masks raw document contents by recording content hash and byte length,
 * preventing customer document text leaks into telemetry.
 */
export function maskDocumentText(
  fileName: string,
  rawText: string
): { fileName: string; hash: string; length: number } {
  return {
    fileName,
    hash: hashPii(rawText || ""),
    length: rawText ? rawText.length : 0,
  };
}

export type SpanTracer = {
  spanId: string;
  name: string;
  startTime: number;
  rawSpan?: any;
};

export type PipelineTracer = {
  traceId: string;
  startSpan: (
    name: "extraction" | "retrieval" | "assessment",
    input: unknown
  ) => SpanTracer;
  endSpan: (
    span: SpanTracer,
    output: unknown,
    metadata?: Record<string, unknown>
  ) => void;
  finalize: (
    result: {
      recommendation: string;
      confidence: number;
      reasoning: string;
      findingsCount: number;
      citedPolicyIds: string[];
      tokenUsage?: TokenUsage | null;
    },
    latencyMs: number
  ) => Promise<void>;
};

/**
 * Creates a fail-safe pipeline trace. Tracing errors are caught and logged;
 * tracing failures will NEVER throw or break the user's loan application.
 */
export function createPipelineTrace(params: {
  traceId?: string;
  applicationId?: string;
  applicantName: string;
  amountRequested: number;
  tenureMonths: number;
  purpose: string;
  configFingerprint: string;
}): PipelineTracer {
  const traceId = params.traceId || crypto.randomUUID();
  let rawTrace: any = null;

  try {
    if (langfuse) {
      rawTrace = langfuse.trace({
        id: traceId,
        name: "credit_underwriting_pipeline",
        sessionId: params.applicationId,
        metadata: {
          applicationId: params.applicationId,
          applicantMasked: maskApplicantName(params.applicantName),
          applicantHash: hashPii(params.applicantName),
          amountRequested: params.amountRequested,
          tenureMonths: params.tenureMonths,
          purpose: params.purpose,
          configFingerprint: params.configFingerprint,
        },
        input: {
          amountRequested: params.amountRequested,
          tenureMonths: params.tenureMonths,
          purpose: params.purpose,
        },
      });
    }
  } catch (err) {
    console.warn("[Langfuse Warning] Failed to initialize trace:", err);
  }

  return {
    traceId,
    startSpan(name, input) {
      const startTime = Date.now();
      let rawSpan: any = null;
      try {
        if (rawTrace) {
          rawSpan = rawTrace.span({
            name,
            input,
            startTime: new Date(startTime),
          });
        }
      } catch (err) {
        console.warn(`[Langfuse Warning] Failed to start span ${name}:`, err);
      }
      return { spanId: crypto.randomUUID(), name, startTime, rawSpan };
    },

    endSpan(span, output, metadata) {
      try {
        if (span.rawSpan) {
          span.rawSpan.end({
            output,
            metadata: {
              ...(metadata || {}),
              latencyMs: Date.now() - span.startTime,
            },
            endTime: new Date(),
          });
        }
      } catch (err) {
        console.warn(`[Langfuse Warning] Failed to end span ${span.name}:`, err);
      }
    },

    async finalize(result, latencyMs) {
      try {
        if (rawTrace) {
          rawTrace.update({
            output: {
              recommendation: result.recommendation,
              confidence: result.confidence,
              reasoning: result.reasoning,
              findingsCount: result.findingsCount,
              citedPolicyIds: result.citedPolicyIds,
            },
            metadata: {
              totalLatencyMs: latencyMs,
              tokens: result.tokenUsage,
            },
          });
          if (langfuse) {
            await langfuse.flushAsync();
          }
        }
      } catch (err) {
        console.warn("[Langfuse Warning] Failed to finalize trace:", err);
      }
    },
  };
}

/**
 * Records human underwriting decision agreement or override in Langfuse.
 * Fail-safe: will never throw.
 */
export async function recordHumanAgreement(params: {
  applicationId: string;
  traceId?: string;
  agreedWithAi: boolean;
  humanOutcome: string;
  aiRecommendation?: string;
  note?: string;
}): Promise<void> {
  try {
    if (!langfuse) return;
    const traceId = params.traceId || params.applicationId;
    await langfuse.score({
      traceId,
      name: "human_agreement",
      value: params.agreedWithAi ? 1.0 : 0.0,
      comment: params.note || `Human marked ${params.humanOutcome} (AI: ${params.aiRecommendation})`,
    });
    await langfuse.flushAsync();
  } catch (err) {
    console.warn("[Langfuse Warning] Failed to record human agreement score:", err);
  }
}
