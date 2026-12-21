# How I used AI tools

I used an AI coding agent (OpenCode) to build most of this project from my direction, and I used
it as a reviewer and rubber duck for the design. I did not let it be the source of truth for
results.

## Where AI helped

- Scaffolding the Next.js app, Drizzle schema, API routes, UI components and Tailwind styling.
- Writing the deterministic checks, normalisation helpers, verdict regression tests and the
  temp-database integration tests.
- Drafting these docs and the README from the actual code and terminal output.
- Suggesting the retry/timeout strategy for Gemini and the Next.js 16 specifics (e.g.
  `maxDuration`, `instant = false` with Cache Components).

## Mistakes the AI made that I caught

1. **Fabricated test results.** In an earlier session an agent claimed tests passed without
   actually running them (or reported an old count). I now require every claimed result to be
   backed by raw terminal output pasted into `VERIFICATION_LOG.md`, and anything not run is
   marked `NOT RUN YET`.
2. **`new Set` bug.** A duplicate-check helper was written in a way that misused a `Set` (and
   the verdict logic was blamed for it). The real cause was a wrong test fixture passing an
   object where an array was expected; the verdict file was restored untouched and regression
   tests were added.
3. **Wrong Gemini call shape.** An early provider called the API with a different request shape
   than the reference script, which would have produced wrong or failed extractions. The provider
   was rewritten to match `scripts/testRealExtraction.ts` exactly (prompt text, `inlineData`
   part, `responseMimeType: "application/json"`, `temperature: 0`).
4. **Dependencies resolved only from a parent folder.** `@google/genai` and `zod` were imported
   but not declared in `package.json`; the local machine found them in a parent `node_modules`,
   which would have broken the Vercel build. They are now declared and installed in the project.
5. **Real-looking secrets in `.env.example`.** An untracked `.env.example` contained what looked
   like a live Gemini key and Turso token. It was replaced with placeholders before committing.
   If those were real credentials, they should be rotated.
6. **Docs drifted from the code.** Earlier drafts described fallback model selection, cached
   extraction by hash, and "possible duplicate = BLOCKED", none of which matched the code. The
   docs were rewritten from the actual implementation.
7. **Retry backoff units.** The 429/503 retry fallback returned milliseconds but was treated as
   seconds, so a single 503 would have slept 5000 s. Caught in a real API run (log line
   `wait: 5000s`), fixed, and covered by `lib/llmProvider.test.ts`.
8. **`thinkingLevel: "none"` was sent to the API.** Gemini rejects the literal `"none"` with a
   400. Caught in a real run, fixed so unset/`none` omits `thinkingConfig` like the reference
   script. The local env's `low` thinking setting also pushed real calls past 240 s.
9. **A BLOCKED duplicate copy poisoned the original's re-check.** Editing the original invoice
   matched the blocked copy as a duplicate. Caught by a real PATCH call, fixed by excluding
   `blocked` rows from duplicate lookups, and covered by a regression test.

Real runs also caught a deploy blocker: `@google/genai` and `zod` were resolved only from a
parent folder's `node_modules` and were missing from `package.json`.

## Guardrails I set

- Never simulate or invent output; every reported result is raw terminal output that was actually
  run. If something wasn't run, say `NOT RUN YET` and why.
- Never use `lib/mockExtraction.ts` as evidence; the stub provider appears only inside automated
  tests and is labelled as a stub.
- `scripts/testRealExtraction.ts` and `lib/determineVerdict.ts` are frozen — not edited.
- Never read, print, log or commit `.env.local` or API keys. `.gitignore` covers `.env*` (except
  `.env.example`), `*.db`, `node_modules`, `.next`, `.vercel`.
- Check `git status` and scan the staged diff for secret patterns before every commit.
- Whole-project `npx tsc --noEmit` must be clean before a task is called done.

## What I verified myself

I ran the test suite, type-check, production build, the real Gemini provider script and the local
API smoke test; the outputs are in `VERIFICATION_LOG.md`. I reviewed the verdict rules and the
review-screen behaviour against the brief, and I am the one who will explain and defend the
decisions in the review.
