// Embeddings via Cohere (free Trial API key — 1,000 calls/month).
// Embed v4 returns 1024-dim vectors by default, which matches the
// vector(1024) column in prisma/schema.prisma — no schema change needed.
//
// Get a free key: https://dashboard.cohere.com/api-keys
// Add to .env:  COHERE_API_KEY=...

import fs from "fs";
import path from "path";
import crypto from "crypto";

const COHERE_URL = "https://api.cohere.com/v2/embed";
export const COHERE_MODEL = process.env.COHERE_MODEL ?? "embed-v4.0";

const CACHE_DIR = path.resolve(process.cwd(), ".cache", "embeddings");

export function getEmbeddingCacheKey(
  text: string,
  inputType: "query" | "document",
  model: string = COHERE_MODEL
): string {
  return crypto
    .createHash("sha256")
    .update(`${model}:${inputType}:${text}`)
    .digest("hex");
}

function readCachedEmbedding(key: string): number[] | null {
  try {
    const filePath = path.join(CACHE_DIR, `${key}.json`);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf-8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as number[];
      }
    }
  } catch {
    // If cache read fails, ignore and fetch fresh
  }
  return null;
}

function writeCachedEmbedding(key: string, vec: number[]): void {
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
    const filePath = path.join(CACHE_DIR, `${key}.json`);
    fs.writeFileSync(filePath, JSON.stringify(vec), "utf-8");
  } catch {
    // Non-fatal if cache write fails
  }
}

export async function embed(
  texts: string[],
  inputType: "query" | "document"
): Promise<number[][]> {
  if (texts.length === 0) return [];

  // Check disk cache first to preserve Cohere rate limit & quota
  const results: (number[] | null)[] = new Array(texts.length).fill(null);
  const missingIndices: number[] = [];
  const missingTexts: string[] = [];

  for (let i = 0; i < texts.length; i++) {
    const key = getEmbeddingCacheKey(texts[i], inputType, COHERE_MODEL);
    const cached = readCachedEmbedding(key);
    if (cached) {
      results[i] = cached;
    } else {
      missingIndices.push(i);
      missingTexts.push(texts[i]);
    }
  }

  // If all embeddings were found in cache, return immediately
  if (missingTexts.length === 0) {
    return results as number[][];
  }

  if (!process.env.COHERE_API_KEY) {
    throw new Error("COHERE_API_KEY is not set — cannot embed text for RAG.");
  }

  // Cohere distinguishes query vs document embeddings for better retrieval.
  const cohereInputType =
    inputType === "query" ? "search_query" : "search_document";

  const res = await fetch(COHERE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.COHERE_API_KEY}`,
    },
    body: JSON.stringify({
      model: COHERE_MODEL,
      texts: missingTexts, // Cohere uses "texts" (plural array), not "input"
      input_type: cohereInputType,
      embedding_types: ["float"],
      output_dimension: 1024, // match the pgvector column
    }),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Cohere embeddings failed (${res.status}): ${detail}`);
  }

  const data = (await res.json()) as {
    embeddings: { float: number[][] };
  };

  const freshVectors = data.embeddings.float;
  for (let m = 0; m < missingIndices.length; m++) {
    const originalIndex = missingIndices[m];
    const vec = freshVectors[m];
    results[originalIndex] = vec;

    const key = getEmbeddingCacheKey(missingTexts[m], inputType, COHERE_MODEL);
    writeCachedEmbedding(key, vec);
  }

  return results as number[][];
}

export async function embedOne(
  text: string,
  inputType: "query" | "document"
): Promise<number[]> {
  const [v] = await embed([text], inputType);
  return v;
}

// pgvector wants a string literal like '[0.1,0.2,...]'.
export function toVectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}
