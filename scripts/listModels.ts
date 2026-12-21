import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";

dotenv.config({ path: ".env.local" });

async function run() {
  const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
  const pager = await client.models.list();
  for await (const m of pager) {
    const actions: string[] = (m as any).supportedActions ?? [];
    if (actions.includes("generateContent")) console.log(m.name);
  }
}

run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});