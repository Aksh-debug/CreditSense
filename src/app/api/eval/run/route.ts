import { NextResponse } from "next/server";
import { z } from "zod";
import { runPipeline } from "@/lib/pipeline";
import { isEvalAuthorized } from "@/lib/eval-auth";

export const dynamic = "force-dynamic";

const documentSchema = z.object({
  type: z.enum(["BANK_STATEMENT", "PAYSLIP", "KYC_ID", "ITR", "OTHER"]),
  fileName: z.string().min(1),
  rawText: z.string().min(1),
});

const profileOverrideSchema = z.object({
  monthlyIncome: z.number().nullable().optional(),
  monthlyObligations: z.number().nullable().optional(),
  averageBankBalance: z.number().nullable().optional(),
  bouncedPayments: z.number().nullable().optional(),
  employmentType: z.string().nullable().optional(),
  creditScore: z.number().nullable().optional(),
  notes: z.string().optional(),
});

const evalRunSchema = z.object({
  application: z.object({
    applicantName: z.string().min(1),
    amountRequested: z.number().int().positive(),
    tenureMonths: z.number().int().positive().max(360),
    purpose: z.string().min(1),
  }),
  documents: z.array(documentSchema).optional().default([]),
  profileOverride: profileOverrideSchema.optional().nullable(),
});

export async function POST(req: Request) {
  // If EVAL_API_KEY is not set on the server, return 404 (route does not exist)
  if (!process.env.EVAL_API_KEY) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Constant-time authentication
  if (!isEvalAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = evalRunSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  // If no profileOverride is provided, documents are required for extraction
  if (!parsed.data.profileOverride && parsed.data.documents.length === 0) {
    return NextResponse.json(
      { error: "At least one document is required when profileOverride is omitted" },
      { status: 400 }
    );
  }

  try {
    const trace = await runPipeline({
      application: parsed.data.application,
      documents: parsed.data.documents,
      profileOverride: parsed.data.profileOverride,
    });

    return NextResponse.json(trace);
  } catch (err: unknown) {
    if (err instanceof Error) {
      console.error(`Pipeline run error: ${err.message}\n${err.stack}`);
    } else {
      console.error(`Pipeline run error: ${String(err)}`);
    }

    const isRateLimit =
      (typeof err === "object" &&
        err !== null &&
        "status" in err &&
        (err as { status: unknown }).status === 429) ||
      (err instanceof Error && err.message.includes("429"));

    if (isRateLimit) {
      let retryAfter: string | null = null;
      if (typeof err === "object" && err !== null && "headers" in err) {
        const headers = (err as { headers?: unknown }).headers;
        if (headers instanceof Headers) {
          retryAfter = headers.get("retry-after");
        } else if (headers && typeof headers === "object") {
          const val = (headers as Record<string, unknown>)["retry-after"];
          if (typeof val === "string" || typeof val === "number") {
            retryAfter = String(val);
          }
        }
      }
      if (!retryAfter && err instanceof Error) {
        const match = err.message.match(/try again in ([0-9.]+)s/i);
        if (match) {
          retryAfter = String(Math.ceil(parseFloat(match[1])));
        }
      }
      const responseHeaders: Record<string, string> = {};
      if (retryAfter) {
        responseHeaders["Retry-After"] = retryAfter;
      }
      const message =
        err instanceof Error ? err.message : "Rate limit exceeded";
      return NextResponse.json(
        { error: message },
        { status: 429, headers: responseHeaders }
      );
    }

    const message = err instanceof Error ? err.message : "Pipeline execution failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
