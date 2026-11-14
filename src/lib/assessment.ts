import { groq, MODEL } from "./anthropic";
import { retrievePolicy, type RetrievedChunk } from "./rag";
import type { ExtractedFields } from "./extraction";
import { calculateEmi, calculateFoir } from "./calculator";

export type Finding = {
  label: string;
  severity: "low" | "medium" | "high";
  detail: string;
  policyRef: string | null;
};

export type TokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type AssessmentResult = {
  recommendation: "APPROVE" | "REVIEW" | "DECLINE";
  confidence: number;
  reasoning: string;
  findings: Finding[];
  citedPolicyIds: string[];
  retrievedChunks: RetrievedChunk[];
  modelUsed: string;
  tokenUsage?: TokenUsage | null;
};

export const ASSESSMENT_SYSTEM_PROMPT =
  "You are CreditSense, a senior loan underwriter. Assess the application strictly " +
  "against the retrieved credit policy. First think step by step in prose: walk through " +
  "FOIR/DTI, income stability, banking conduct, and policy eligibility, citing policy by " +
  "its title when a rule drives a finding. Rely strictly on the verified deterministic " +
  "arithmetic provided for EMI and FOIR — do not attempt mental arithmetic. Be conservative — " +
  "flag REVIEW when data is missing rather than assuming. You never make the final decision; " +
  "you advise a human. When your reasoning is complete, call record_assessment with your conclusion.";

export const ASSESS_TOOL = {
  type: "function" as const,
  function: {
    name: "record_assessment",
    description:
      "Record the final underwriting assessment. The recommendation is advisory only — " +
      "a human credit manager makes the binding decision.",
    parameters: {
      type: "object",
      properties: {
        recommendation: { type: "string", enum: ["APPROVE", "REVIEW", "DECLINE"] },
        confidence: {
          type: "integer",
          description: "0-100 confidence in the recommendation.",
        },
        findings: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              severity: { type: "string", enum: ["low", "medium", "high"] },
              detail: { type: "string" },
              policyRef: {
                type: "string",
                description:
                  "Title of the policy chunk this finding relies on. Omit if none.",
              },
            },
            required: ["label", "severity", "detail"],
          },
        },
      },
      required: ["recommendation", "confidence", "findings"],
    },
  },
};

export function buildRetrievalQuery(
  app: {
    purpose: string;
    amountRequested: number;
    tenureMonths: number;
  },
  profile: ExtractedFields
): string {
  return (
    `${app.purpose} loan of ${app.amountRequested} over ${app.tenureMonths} months; ` +
    `income ${profile.monthlyIncome}, obligations ${profile.monthlyObligations}, ` +
    `credit score ${profile.creditScore}, bounced payments ${profile.bouncedPayments}`
  );
}

function buildContext(
  app: {
    applicantName: string;
    amountRequested: number;
    tenureMonths: number;
    purpose: string;
  },
  profile: ExtractedFields,
  policy: RetrievedChunk[]
) {
  const policyBlock = policy
    .map((p, i) => `[Policy ${i + 1}] ${p.title}\n${p.content}`)
    .join("\n\n");

  const proposedEmi = calculateEmi(app.amountRequested, app.tenureMonths);
  const calculatedFoir = calculateFoir(profile.monthlyObligations, proposedEmi, profile.monthlyIncome);

  return (
    `APPLICATION\n` +
    `Applicant: [Applicant File / Demographic Redacted]\n` +
    `Amount requested: ₹${app.amountRequested.toLocaleString("en-IN")}\n` +
    `Tenure: ${app.tenureMonths} months\n` +
    `Purpose: ${app.purpose}\n\n` +
    `VERIFIED FINANCIAL ARITHMETIC\n` +
    `- Proposed Loan EMI: ₹${proposedEmi.toLocaleString("en-IN")} / month (reducing-balance at standard 14.50% p.a.)\n` +
    `- Calculated FOIR: ${calculatedFoir !== null ? `${calculatedFoir}%` : "unknown (income missing)"}\n` +
    `Use these exact pre-calculated values for evaluating policy threshold compliance.\n\n` +
    `EXTRACTED FINANCIAL PROFILE\n` +
    `Monthly income: ${fmt(profile.monthlyIncome)}\n` +
    `Existing monthly obligations: ${fmt(profile.monthlyObligations)}\n` +
    `Average bank balance: ${fmt(profile.averageBankBalance)}\n` +
    `Bounced payments: ${profile.bouncedPayments ?? "unknown"}\n` +
    `Employment: ${profile.employmentType ?? "unknown"}\n` +
    `Credit score: ${profile.creditScore ?? "unknown"}\n\n` +
    `RELEVANT CREDIT POLICY (retrieved)\n${policyBlock}`
  );
}

function fmt(n: number | null) {
  return n == null ? "unknown" : `₹${n.toLocaleString("en-IN")}`;
}

export async function assess(
  app: {
    applicantName: string;
    amountRequested: number;
    tenureMonths: number;
    purpose: string;
  },
  profile: ExtractedFields,
  onText: (delta: string) => void,
  policyChunks?: RetrievedChunk[]
): Promise<AssessmentResult> {
  // 1. Retrieve relevant policy chunks via RAG if not passed in.
  const query = buildRetrievalQuery(app, profile);
  const policy = policyChunks ?? (await retrievePolicy(query, 4));

  const systemPrompt = ASSESSMENT_SYSTEM_PROMPT;
  const context = buildContext(app, profile, policy);

  // 2. Stream the reasoning narrative.
  // Groq supports streaming with tool-use. We stream text deltas and collect
  // the tool call arguments from the final chunks.
  const stream = await groq.chat.completions.create({
    model: MODEL,
    temperature: 0,
    max_tokens: 1500,
    stream: true,
    tools: [ASSESS_TOOL],
    // "auto" lets the model reason in prose first, then call the tool.
    tool_choice: "auto",
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: context },
    ],
  });

  let reasoning = "";
  let toolCallId = "";
  let toolArguments = "";
  let tokenUsage: TokenUsage | null = null;

  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta;
    if (delta) {
      // Stream text reasoning to the UI.
      if (delta.content) {
        reasoning += delta.content;
        onText(delta.content);
      }

      // Accumulate tool call arguments across chunks.
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          if (tc.id) toolCallId = tc.id;
          if (tc.function?.arguments) toolArguments += tc.function.arguments;
        }
      }
    }

    const chunkUsage = (chunk as unknown as { usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } }).usage;
    if (chunkUsage) {
      tokenUsage = {
        promptTokens: chunkUsage.prompt_tokens,
        completionTokens: chunkUsage.completion_tokens,
        totalTokens: chunkUsage.total_tokens,
      };
    }
  }

  // 3. If model didn't call the tool, force it with a follow-up call.
  if (!toolArguments) {
    const forced = await groq.chat.completions.create({
      model: MODEL,
      temperature: 0,
      max_tokens: 1024,
      tools: [ASSESS_TOOL],
      tool_choice: { type: "function", function: { name: "record_assessment" } },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: context },
        {
          role: "assistant",
          content: reasoning || "I have assessed the application.",
        },
        { role: "user", content: "Now call record_assessment with your conclusion." },
      ],
    });
    const forcedCall = forced.choices[0]?.message?.tool_calls?.[0] as { id: string; function: { arguments: string } } | undefined;
    toolArguments = forcedCall?.function?.arguments ?? "";
    toolCallId = forcedCall?.id ?? "";

    if (forced.usage) {
      tokenUsage = {
        promptTokens: forced.usage.prompt_tokens,
        completionTokens: forced.usage.completion_tokens,
        totalTokens: forced.usage.total_tokens,
      };
    }
  }

  if (!toolArguments) {
    throw new Error("Assessment model did not return a structured recommendation.");
  }

  let out: {
    recommendation: AssessmentResult["recommendation"];
    confidence: number;
    findings: Finding[];
  };
  try {
    out = JSON.parse(toolArguments);
  } catch {
    throw new Error("Failed to parse assessment tool arguments.");
  }

  // Suppress unused variable warning for toolCallId (kept for debugging).
  void toolCallId;

  // Filter cited policy IDs to only chunks genuinely cited in findings or reasoning
  const findingsPolicyRefs = (out.findings ?? [])
    .map((f) => f.policyRef?.toLowerCase().trim())
    .filter((ref): ref is string => Boolean(ref));

  const reasoningLower = reasoning.toLowerCase();

  const matchedChunks = policy.filter((p) => {
    const titleLower = p.title.toLowerCase();
    const idLower = p.id.toLowerCase();
    const refMatch = findingsPolicyRefs.some(
      (ref) => ref === titleLower || titleLower.includes(ref) || ref.includes(titleLower)
    );
    const reasoningMatch = reasoningLower.includes(titleLower) || reasoningLower.includes(idLower);
    return refMatch || reasoningMatch;
  });

  const citedPolicyIds =
    matchedChunks.length > 0 ? matchedChunks.map((p) => p.id) : policy.slice(0, 2).map((p) => p.id);

  return {
    recommendation: out.recommendation,
    confidence: Math.max(0, Math.min(100, out.confidence)),
    reasoning: reasoning.trim(),
    findings: out.findings ?? [],
    citedPolicyIds,
    retrievedChunks: policy,
    modelUsed: MODEL,
    tokenUsage,
  };
}
