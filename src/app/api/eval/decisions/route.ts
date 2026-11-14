import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isEvalAuthorized } from "@/lib/eval-auth";

export const dynamic = "force-dynamic";

/**
 * Exports production underwriting human-agreement metrics and decision history.
 * Authenticated via x-api-key or Bearer token against EVAL_API_KEY.
 */
export async function GET(req: Request) {
  if (!isEvalAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized eval request" }, { status: 401 });
  }

  try {
    const decisions = await prisma.decision.findMany({
      include: {
        application: {
          include: {
            assessment: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const totalDecisions = decisions.length;
    const agreedCount = decisions.filter((d) => d.agreedWithAi).length;
    const disagreedCount = totalDecisions - agreedCount;
    const agreementRate = totalDecisions > 0 ? agreedCount / totalDecisions : 1.0;

    const formatted = decisions.map((d) => ({
      id: d.id,
      applicationId: d.applicationId,
      humanOutcome: d.outcome,
      aiRecommendation: d.application?.assessment?.recommendation || null,
      agreedWithAi: d.agreedWithAi,
      note: d.note,
      createdAt: d.createdAt.toISOString(),
    }));

    return NextResponse.json({
      totalDecisions,
      agreedCount,
      disagreedCount,
      agreementRate: Math.round(agreementRate * 10000) / 10000,
      decisions: formatted,
    });
  } catch (error) {
    return NextResponse.json(
      { error: "Failed to query decision history", details: String(error) },
      { status: 500 }
    );
  }
}
