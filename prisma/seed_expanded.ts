import "dotenv/config";
import fs from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";
import { embed, toVectorLiteral } from "../src/lib/embeddings";

const prisma = new PrismaClient();

type PolicyItem = {
  clause_id: string;
  title: string;
  content: string;
  category: string;
  applicable_product: string;
  is_distractor: boolean;
};

async function main() {
  console.log("Seeding expanded 50-clause policy corpus into CreditSense...");

  const explicitPath = process.env.POLICY_FILE_PATH;
  const policyCandidates = [
    explicitPath,
    path.resolve(__dirname, "../../CreditBenchV1/data/policy/unsecured_credit_policy.json"),
    path.resolve(__dirname, "../../creditbench/data/policy/unsecured_credit_policy.json"),
    path.resolve(process.cwd(), "../CreditBenchV1/data/policy/unsecured_credit_policy.json"),
    path.resolve(process.cwd(), "../creditbench/data/policy/unsecured_credit_policy.json"),
  ].filter(Boolean) as string[];

  const targetPath = policyCandidates.find((p) => fs.existsSync(p));
  if (!targetPath) {
    throw new Error(`Policy file not found in candidates: ${policyCandidates.join(", ")}`);
  }

  const raw = fs.readFileSync(targetPath, "utf-8");
  const policyItems: PolicyItem[] = JSON.parse(raw);
  console.log(`Loaded ${policyItems.length} policy clauses.`);

  const hasEmbeddings = !!process.env.COHERE_API_KEY;
  if (!hasEmbeddings) {
    console.warn(
      "  ⚠ COHERE_API_KEY not set — policy chunks will be stored without embeddings."
    );
  }

  // Clear existing policy chunks
  await prisma.policyChunk.deleteMany();

  const createdChunks: { id: string }[] = [];
  const textsToEmbed: string[] = [];

  for (const item of policyItems) {
    const chunkTitle = `[${item.clause_id}] ${item.title}`;
    const chunk = await prisma.policyChunk.create({
      data: {
        title: chunkTitle,
        content: item.content,
      },
      select: { id: true },
    });
    createdChunks.push(chunk);
    textsToEmbed.push(`${chunkTitle}\n\n${item.content}`);
  }

  if (hasEmbeddings && textsToEmbed.length > 0) {
    console.log(`Computing embeddings for ${textsToEmbed.length} clauses in batches...`);
    const batchSize = 25;
    for (let i = 0; i < textsToEmbed.length; i += batchSize) {
      const sliceTexts = textsToEmbed.slice(i, i + batchSize);
      const vectors = await embed(sliceTexts, "document");
      for (let j = 0; j < sliceTexts.length; j++) {
        const chunk = createdChunks[i + j];
        const vec = vectors[j];
        await prisma.$executeRawUnsafe(
          `UPDATE "PolicyChunk" SET embedding = $1::vector WHERE id = $2`,
          toVectorLiteral(vec),
          chunk.id
        );
      }
    }
  }

  console.log(`Successfully seeded ${policyItems.length} policy chunks.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
