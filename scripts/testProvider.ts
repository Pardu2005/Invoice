// Provider test script: runs a single Gemini extraction via the app's llmProvider
// and prints the complete result with time taken.
//
// Run from the project root:
//   npx tsx scripts/testProvider.ts "test-invoices/06_math_error_total.pdf"
//
// Needs .env.local with GEMINI_API_KEY and LLM_MODEL.

import crypto from "node:crypto";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { createGeminiProvider } from "../lib/llmProvider";
import { extractionSchema } from "../lib/checks";

const args = process.argv.slice(2);
if (args.length < 1) {
  console.error("Usage: npx tsx scripts/testProvider.ts \"test-invoices/06_math_error_total.pdf\"");
  process.exitCode = 1;
} else {
  const fileArg = args[0];

  // Detect MIME type from file extension
  const ext = require("path").extname(fileArg).toLowerCase();
  const mimeTypeMap: Record<string, string> = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
  };
  const mimeType = mimeTypeMap[ext];
  if (!mimeType) {
    console.error(`Unsupported file extension: ${ext}. Supported: .pdf, .png, .jpg, .jpeg, .webp`);
    process.exitCode = 1;
  } else {
    // Resolve file path and read bytes
    const path = require("path");
    const absPath = require("path").resolve(process.cwd(), fileArg);
    const fs = require("fs");
    if (!fs.existsSync(absPath)) {
      console.error(`File not found: ${absPath}`);
      process.exitCode = 1;
    } else {
      const fileBuf = fs.readFileSync(absPath);

      // Measure time
      const started = Date.now();

      // Call the provider extract
      const provider = createGeminiProvider();
      provider.extract({ bytes: fileBuf, mimeType, fileName: require("path").basename(fileArg) })
        .then((result) => {
          const took = ((Date.now() - started) / 1000).toFixed(1);
          console.log(`\nExtraction completed in ${took}s\n`);
          console.log(JSON.stringify(result, null, 2));
          process.exitCode = 0;
        })
        .catch((err: Error) => {
          console.error(`\nExtraction failed: ${err.message}\n`);
          process.exitCode = 1;
        });
    }
  }
}