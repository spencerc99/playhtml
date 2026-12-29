// ABOUTME: Times a local model on the same prompts the sketch table sends, one word at a time.
// ABOUTME: Usage: bun website/sketch/bench.ts <server url> <model name> <out.json>. Saves raw replies and never runs them.

import { writeFileSync } from "node:fs";
import { localModel, wordMessages } from "./model";
import phrases from "./phrases.json";

const [url = "http://localhost:8080", name = "", out = "sketch-bench.json"] =
  process.argv.slice(2);
const model = localModel(url, name);
const rows = [];
for (const [thing, phrase] of phrases) {
  try {
    const r = await model.ask(wordMessages(thing, phrase), {
      signal: AbortSignal.timeout(180_000),
    });
    const speed =
      r.tokens && r.firstMs ? (r.tokens - 1) / ((r.ms - r.firstMs) / 1000) : 0;
    rows.push({ thing, phrase, ...r, speed });
    console.log(
      `${(r.ms / 1000).toFixed(1)}s total, ${((r.firstMs ?? 0) / 1000).toFixed(2)}s to start, ${r.tokens} tokens at ${speed.toFixed(0)}/s  ${phrase}`,
    );
  } catch (e) {
    rows.push({ thing, phrase, error: String(e) });
    console.log(`failed: ${phrase}: ${e}`);
  }
  writeFileSync(out, JSON.stringify({ name, rows }, null, 2));
}
