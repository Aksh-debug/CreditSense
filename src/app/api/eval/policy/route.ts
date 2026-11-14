import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isEvalAuthorized } from "@/lib/eval-auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // If EVAL_API_KEY is not set on the server, return 404
  if (!process.env.EVAL_API_KEY) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Constant-time authentication
  if (!isEvalAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const chunks = await prisma.policyChunk.findMany({
      select: {
        id: true,
        title: true,
      },
      orderBy: {
        createdAt: "asc",
      },
    });

    return NextResponse.json({ chunks });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load policy chunks";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
