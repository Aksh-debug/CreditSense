import { NextResponse } from "next/server";
import { extractProfile, type ExtractedFields } from "@/lib/extraction";
import { retrievePolicy } from "@/lib/rag";
import { assess } from "@/lib/assessment";
import { MODEL } from "@/lib/anthropic";

export const dynamic = "force-dynamic";

function isAuthorized(req: Request): boolean {
  const expectedKey = process.env.EVAL_API_KEY || process.env.CREDITBENCH_API_KEY;
  if (!expectedKey) return false;

  const apiKey =
    req.headers.get("x-api-key") ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  return apiKey === expectedKey;
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    status: "ok",
    service: "CreditSense",
    model: MODEL,
    retrievalTopK: 4,
    timestamp: new Date().toISOString(),
  });
}

export async function POST(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const action = body.action || "run";
    const startTime = Date.now();

    if (action === "extract") {
      const documents = body.documents || [];
      const extracted = await extractProfile(documents);
      return NextResponse.json({
        action,
        extracted,
        latencyMs: Date.now() - startTime,
      });
    }

    if (action === "retrieve") {
      const query = body.query || "";
      const k = typeof body.k === "number" ? body.k : 4;
      const chunks = await retrievePolicy(query, k);
      return NextResponse.json({
        action,
        query,
        chunks,
        latencyMs: Date.now() - startTime,
      });
    }

    if (action === "assess") {
      const { application, profile } = body;
      if (!application || !profile) {
        return NextResponse.json(
          { error: "Missing application or profile payload" },
          { status: 400 }
        );
      }
      const assessment = await assess(application, profile, () => {});
      return NextResponse.json({
        action,
        assessment,
        latencyMs: Date.now() - startTime,
      });
    }

    if (action === "run") {
      const { applicantName, amountRequested, tenureMonths, purpose, documents } = body;
      const app = {
        applicantName: applicantName || "Anonymous",
        amountRequested: Number(amountRequested) || 0,
        tenureMonths: Number(tenureMonths) || 0,
        purpose: purpose || "Personal loan",
      };

      const docs = documents || [];
      const extracted = await extractProfile(docs);

      const query =
        `${app.purpose} loan of ${app.amountRequested} over ${app.tenureMonths} months; ` +
        `income ${extracted.monthlyIncome}, obligations ${extracted.monthlyObligations}, ` +
        `credit score ${extracted.creditScore}, bounced payments ${extracted.bouncedPayments}`;

      const retrievedChunks = await retrievePolicy(query, 4);
      const assessment = await assess(app, extracted, () => {});

      return NextResponse.json({
        action: "run",
        application: app,
        extracted,
        retrievedChunks,
        assessment,
        latencyMs: Date.now() - startTime,
      });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Evaluation handler error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
