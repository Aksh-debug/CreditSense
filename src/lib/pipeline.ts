import crypto from "crypto";
import { MODEL } from "./anthropic";
import { COHERE_MODEL } from "./embeddings";
import {
  extractProfile,
  type ExtractedFields,
  EXTRACTION_SYSTEM_PROMPT,
  EXTRACTION_TOOL,
} from "./extraction";
import { retrievePolicy, type RetrievedChunk } from "./rag";
import {
  assess,
  buildRetrievalQuery,
  type Finding,
  type TokenUsage,
  ASSESSMENT_SYSTEM_PROMPT,
  ASSESS_TOOL,
} from "./assessment";
import { createPipelineTrace, maskDocumentText } from "./tracing";

export type PipelineInput = {
  application: {
    applicantName: string;
    amountRequested: number;
    tenureMonths: number;
    purpose: string;
  };
  documents?: {
    type: string;
    fileName: string;
    rawText: string;
  }[];
  profileOverride?: Partial<ExtractedFields> | null;
};

export type PipelineTrace = {
  traceId?: string;
  application: {
    applicantName: string;
    amountRequested: number;
    tenureMonths: number;
    purpose: string;
  };
  extracted: ExtractedFields;
  retrievalQuery: string;
  retrievedChunks: {
    id: string;
    title: string;
    content: string;
    distance: number;
  }[];
  reasoning: string;
  recommendation: "APPROVE" | "REVIEW" | "DECLINE";
  confidence: number;
  findings: Finding[];
  citedPolicyIds: string[];
  modelUsed: string;
  latencies: {
    extractionMs: number;
    retrievalMs: number;
    assessmentMs: number;
    totalMs: number;
  };
  tokenUsage: TokenUsage | null;
  configFingerprint: string;
};

/**
 * Computes a deterministic SHA-256 fingerprint representing the pipeline configuration:
 * the models, system prompts, tool schemas, and top-k retrieval depth.
 */
export function computeConfigFingerprint(): string {
  const payload = {
    model: MODEL,
    cohereModel: COHERE_MODEL,
    extractionSystemPrompt: EXTRACTION_SYSTEM_PROMPT,
    extractionTool: EXTRACTION_TOOL,
    assessmentSystemPrompt: ASSESSMENT_SYSTEM_PROMPT,
    assessmentTool: ASSESS_TOOL,
    retrievalTopK: 10,
    temperature: 0,
    seed: 42,
  };
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Runs the end-to-end loan evaluation pipeline statelessly and collects
 * intermediate traces for evaluation in CreditBench.
 */
export async function runPipeline(input: PipelineInput): Promise<PipelineTrace> {
  const totalStart = Date.now();
  const configFingerprint = computeConfigFingerprint();

  // Initialize fail-safe Langfuse tracer with PII protection
  const tracer = createPipelineTrace({
    applicantName: input.application.applicantName,
    amountRequested: input.application.amountRequested,
    tenureMonths: input.application.tenureMonths,
    purpose: input.application.purpose,
    configFingerprint,
  });

  let extracted: ExtractedFields;
  let extractionMs = 0;

  // 1. Extraction (or use profileOverride if provided for isolated testing)
  const extractSpan = tracer.startSpan("extraction", {
    documentsCount: input.documents?.length || 0,
    maskedDocuments: input.documents?.map((d) =>
      maskDocumentText(d.fileName, d.rawText)
    ),
    isOverride: Boolean(input.profileOverride),
  });

  if (input.profileOverride) {
    extracted = {
      monthlyIncome: input.profileOverride.monthlyIncome ?? null,
      monthlyObligations: input.profileOverride.monthlyObligations ?? null,
      averageBankBalance: input.profileOverride.averageBankBalance ?? null,
      bouncedPayments: input.profileOverride.bouncedPayments ?? null,
      employmentType: input.profileOverride.employmentType ?? null,
      creditScore: input.profileOverride.creditScore ?? null,
      notes: input.profileOverride.notes ?? "",
    };
    extractionMs = 0;
  } else {
    const extractStart = Date.now();
    extracted = await extractProfile(
      input.documents ?? [],
      input.application.applicantName
    );
    extractionMs = Date.now() - extractStart;
  }
  tracer.endSpan(extractSpan, extracted, { extractionMs });

  // 2. Policy Retrieval (RAG) — added fix: retrieval depth 4 -> 10
  const query = buildRetrievalQuery(input.application, extracted);
  const retrievalSpan = tracer.startSpan("retrieval", { query });
  const retrievalStart = Date.now();
  const retrievedChunks: RetrievedChunk[] = await retrievePolicy(query, 10);
  const retrievalMs = Date.now() - retrievalStart;
  tracer.endSpan(
    retrievalSpan,
    {
      count: retrievedChunks.length,
      chunks: retrievedChunks.map((c) => ({ id: c.id, title: c.title })),
    },
    { retrievalMs }
  );

  // 3. Assessment
  const assessSpan = tracer.startSpan("assessment", {
    application: {
      amountRequested: input.application.amountRequested,
      tenureMonths: input.application.tenureMonths,
      purpose: input.application.purpose,
    },
    extracted,
  });
  const assessStart = Date.now();
  const assessment = await assess(
    input.application,
    extracted,
    () => {},
    retrievedChunks
  );
  const assessmentMs = Date.now() - assessStart;
  const totalMs = Date.now() - totalStart;

  tracer.endSpan(
    assessSpan,
    {
      recommendation: assessment.recommendation,
      confidence: assessment.confidence,
      findingsCount: assessment.findings.length,
      modelUsed: assessment.modelUsed,
    },
    { assessmentMs }
  );

  await tracer.finalize(
    {
      recommendation: assessment.recommendation,
      confidence: assessment.confidence,
      reasoning: assessment.reasoning,
      findingsCount: assessment.findings.length,
      citedPolicyIds: assessment.citedPolicyIds,
      tokenUsage: assessment.tokenUsage,
    },
    totalMs
  );

  return {
    traceId: tracer.traceId,
    application: input.application,
    extracted,
    retrievalQuery: query,
    retrievedChunks,
    reasoning: assessment.reasoning,
    recommendation: assessment.recommendation,
    confidence: assessment.confidence,
    findings: assessment.findings,
    citedPolicyIds: assessment.citedPolicyIds,
    modelUsed: assessment.modelUsed,
    latencies: {
      extractionMs,
      retrievalMs,
      assessmentMs,
      totalMs,
    },
    tokenUsage: assessment.tokenUsage ?? null,
    configFingerprint,
  };
}
