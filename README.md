# CreditSense — AI Loan Underwriting Copilot

An underwriting workbench for credit managers. Upload an applicant's documents → an LLM **extracts** a structured financial profile → a RAG-grounded **assessment** checks the lender's credit policy with deterministic EMI/FOIR calculations and produces a recommendation with reasoning and findings → a **human approves or declines** (the AI never auto-decides). Every step is **audit-logged**.

Evaluated end-to-end with [**CreditBench**](https://github.com/Aksh-debug/CreditBench).

---

## Architecture

```text
   Browser  ───►  Next.js 14 App Router (RSC + client workbench)
                  /login  /dashboard  /applications/[id]
                        │
        ┌───────────────┼────────────────────────────┐
        ▼               ▼                            ▼
  NextAuth (JWT)  /api/.../extract             /api/.../assess
  RBAC roles      Groq openai/gpt-oss-120b     RAG (pgvector, k=10)
                  Zod + 1 retry                + EMI/FOIR calculator
                  name redaction               + streamed SSE reasoning
                        │                            │
                        └──────────────┬─────────────┘
                                       ▼
                        PostgreSQL + pgvector
                        users · applications · documents
                        extracted_profile · policy_chunks(vector(1024))
                        assessments · decisions · audit_log
```

- **LLM**: Groq `openai/gpt-oss-120b` via the OpenAI-compatible SDK (`src/lib/anthropic.ts`). *(Migrated after Groq retired `llama-3.3-70b-versatile` on 16 Aug 2026.)*
- **Embeddings**: Cohere `embed-v4.0` (1024 dimensions) with on-disk caching in `.cache/embeddings/` (`src/lib/embeddings.ts`).
- **Pipeline state machine**: `DRAFT → EXTRACTED → ASSESSED → APPROVED | DECLINED`.

---

## Tech Stack

| Layer | Choice |
| :--- | :--- |
| Framework | Next.js 14 App Router + TypeScript |
| Database | PostgreSQL + `pgvector` (cosine similarity `<=>`) |
| ORM | Prisma (`@prisma/client`) |
| Auth | NextAuth (JWT credentials, RBAC: `CREDIT_MANAGER`, `RCU`, `ADMIN`) |
| LLM | Groq `openai/gpt-oss-120b` |
| Embeddings | Cohere `embed-v4.0` (1024 dims) |
| Validation | Zod (`ExtractedFieldsSchema`) |
| Testing | Vitest (`npm test`) |
| Observability | Optional Langfuse tracing (`src/lib/tracing.ts`, PII masked) |

---

## Pipeline & `v2` Fixes

1. **Deterministic EMI & FOIR Calculator (`src/lib/calculator.ts`)**: Pre-computes reducing-balance EMI and FOIR at `14.50%` p.a. and injects them directly into the assessment context.
2. **Determinism (`temperature: 0, seed: 42`)**: Applied to both extraction (`src/lib/extraction.ts`) and assessment streaming/fallback calls (`src/lib/assessment.ts`).
3. **Applicant Name Redaction**: Replaces the applicant's name with `[Applicant]` in both document text (before extraction) and the assessment application block.
4. **Zod-Validated Extraction**: Validates `record_profile` output for types, non-negative numbers, `employmentType` enum, and `creditScore` in `300–900`. On failure, retries once with validation error feedback; throws on a second failure.
5. **Citation Filtering**: `citedPolicyIds` includes only retrieved policy chunks actually referenced in `findings` or `reasoning` (returns `[]` if none match; no fallback to all retrieved chunks).
6. **Enriched RAG Query & Retrieval Depth `4 -> 10`**: Adds `employmentType`, `averageBankBalance`, and income multiple to the retrieval query and retrieves the top `10` clauses (`src/lib/pipeline.ts`, `src/lib/assessment.ts`).
7. **Prompt-Injection Delimiters**: Wraps document text and untrusted applicant fields in `<UNTRUSTED_DOCUMENT>` / `<UNTRUSTED_INPUT>` tags with hardened system-prompt instructions.
8. **Policy Corpus Consistency**: Expanded 53-clause policy corpus seeded from CreditBench (`npm run db:seed:expanded`), with `POL-FOIR-002` aligned to `POL-DISC-001`.

---

## Evaluation API Endpoints (`/api/eval/*`)

Authenticated via `EVAL_API_KEY` using `x-api-key` or `Authorization: Bearer <key>` (constant-time comparison in `src/lib/eval-auth.ts`):

- `POST /api/eval/run` — Runs the stateless underwriting pipeline (`runPipeline`) for an application, documents, and optional `profileOverride`, returning extracted profile, retrieved chunks, reasoning, recommendation, findings, citations, latencies, token usage, and `configFingerprint`. Returns HTTP `429` with `Retry-After` when Groq rate-limits.
- `GET /api/eval/policy` — Lists indexed policy chunks (`id`, `title`, `content`).
- `GET /api/eval/decisions` — Returns recorded human underwriting decisions and `agreedWithAi` signals.

---

## Setup

**Prerequisites**: Node 18+, PostgreSQL with `pgvector`, a Groq API key, and a Cohere API key.

```bash
# 1. Start PostgreSQL with pgvector (Docker)
docker run -d --name creditsense-db -p 5432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=creditsense \
  pgvector/pgvector:pg16

# 2. Configure environment
cp .env.example .env
# Fill in DATABASE_URL, NEXTAUTH_SECRET, GROQ_API_KEY, COHERE_API_KEY, EVAL_API_KEY

# 3. Install dependencies
npm install

# 4. Push schema & seed policy corpus
npm run db:push
npm run db:seed:expanded

# 5. Build, test, and run
npm test
npm run build
npm run dev      # http://localhost:3000
```

**Demo logins** (password `password123`):
`priya@creditsense.app` (Credit Manager) · `rahul@creditsense.app` (RCU) · `admin@creditsense.app` (Admin)

---

## Evaluation & Branches

CreditSense is evaluated by [**CreditBench**](https://github.com/Aksh-debug/CreditBench). Key branches and tags:

- `baseline` (tagged `v1-baseline` at `fba8c32`) — Pre-fix baseline evaluated in `v1-baseline`.
- `v2-emi-only` (`4b3e47b`) — Ablation branch with only the deterministic EMI/FOIR calculator.
- `v2` — Full `v2` fixes (merged into `main`).

---

## Limitations

- Documents are plain text (`Document.rawText`), not PDF/OCR ingestion.
- Prompt-injection delimiters reduce risk but do not eliminate all field-tampering attacks.
- `computeConfigFingerprint()` hashes model IDs, prompts, tool schemas, and `retrievalTopK`, and does not capture code-only changes.
