TASK 3a AI USAGE

This task created lib/processInvoice.ts and lib/processInvoice.test.ts using AI-assisted development.

The processInvoice function was implemented following the existing codebase patterns:
- Drizzle ORM with libSQL for database operations
- Zod schema validation via extractionSchema from lib/checks.ts
- Google GenAI SDK for Gemini provider integration
- Deterministic checks from lib/checks.ts
- SHA-256 hashing via Node.js crypto module

No external API calls were made during development. All logic is pure TypeScript/Node.js.

The 50 existing Vitest tests continue to pass without regression.