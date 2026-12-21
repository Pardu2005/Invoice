// Copies the pdf.js worker into public/ so the review screen can render PDF
// pages on a canvas without depending on a CDN. Runs automatically after
// `npm install` (postinstall).
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "pdfjs-dist", "build", "pdf.worker.min.mjs");
const toDir = join(root, "public");
mkdirSync(toDir, { recursive: true });
copyFileSync(from, join(toDir, "pdf.worker.min.mjs"));
console.log("Copied pdf.worker.min.mjs to public/");
