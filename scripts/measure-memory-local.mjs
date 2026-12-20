// Count real GGUF tokens without generating text. The extraction channel
// always skips, so the results measure checkpoint overhead, not model quality.
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureLayout } from "../dist/core/paths.js";
import { writeWorkspaceText } from "../dist/core/workspace.js";
import { MemcurioAdapter } from "../dist/engine.js";
import { searchToolPayload, integrationSearch } from "../dist/api.js";
import { renderMemoryContext, renderReadPathInstructions, renderHitBlock } from "../dist/core/inject.js";
import { estimateTokens } from "../dist/core/budget.js";
import { LlmExtractProvider } from "../dist/core/extract.js";

function stats(samples) {
  samples.sort((a, b) => a - b);
  const n = samples.length;
  return {
    n,
    avg: Number((samples.reduce((sum, value) => sum + value, 0) / n).toFixed(1)),
    median: samples[Math.floor(n / 2)],
    p95: samples[Math.ceil(n * 0.95) - 1],
    max: samples.at(-1),
  };
}

async function measureSearch(root, count, backend, k, queries) {
  const rows = [];
  for (const { query } of queries) {
    const result = await integrationSearch(root, query, k, { backend, trackUsage: false });
    if (result.degraded || result.truncated) throw new Error("Search measurement incomplete");
    if (!result.hits.length) continue;
    const preview = renderHitBlock(result.hits);
    rows.push({
      benchmark: Math.ceil(preview.length / 4),
      preview: count(preview),
      wire: count(searchToolPayload(result)),
      fullApi: count(JSON.stringify(result)),
      body: count(result.hits.map(hit => hit.content).join("\n")),
      hits: result.hits.length,
    });
  }
  if (!rows.length) throw new Error("Missing search evidence");
  const metrics = Object.fromEntries(Object.keys(rows[0]).map(key => [key, stats(rows.map(row => row[key]))]));
  console.log(JSON.stringify({ backend, k, metrics }));
}

async function measureCheckpoints(root, count) {
  const tokens = [];
  const extract = new LlmExtractProvider({
    name: "meter",
    async agent(system, messages, tools) {
      const body = count(messages[0].text);
      const header = count(system);
      const schema = count(JSON.stringify(tools));
      tokens.push({ body, header, schema, approx: body + header + schema });
      return { finish: "tool-calls", text: "", toolCalls: [{ id: "skip", name: "skip_extraction", arguments: "{}" }] };
    },
  });
  const worker = new MemcurioAdapter({ root, durableQueue: true, host: "dsh", extract });
  try {
    await worker.sessionCreated("chat", "/workspace/fixtures", "dsh");
    for (let i = 0; i < 20; i++) {
      for (const kind of ["user", "assistant"]) {
        await worker.messageSeen("chat", kind + i, { kind, text: kind + " " + i + " " + "live fact ".repeat(25) });
      }
      await worker.sessionIdle("chat");
      await worker.processPendingExtractions();
    }
    await worker.sessionEnded("chat");
    await worker.processPendingExtractions();
  } finally {
    worker.dispose();
  }
  console.log(JSON.stringify({ twentyTurns: {
    calls: tokens.length, first: tokens[0], last: tokens.at(-1),
    total: tokens.reduce((sum, x) => sum + x.approx, 0),
    body: tokens.reduce((sum, x) => sum + x.body, 0),
  } }));
}

const { MEMCURIO_LLAMA_MODULE, MEMCURIO_GGUF } = process.env;
if (!MEMCURIO_LLAMA_MODULE || !MEMCURIO_GGUF) throw new Error("Set MEMCURIO_LLAMA_MODULE and MEMCURIO_GGUF");
const { getLlama } = await import(MEMCURIO_LLAMA_MODULE);
const llama = await getLlama({ gpu: false, build: "never", maxThreads: 4 });
const root = mkdtempSync(join(tmpdir(), "memcurio-tokens-"));
try {
  const model = await llama.loadModel({ modelPath: MEMCURIO_GGUF });
  const count = text => model.tokenize(text).length;
  ensureLayout(root);
  const read = file => readFileSync(new URL("../evals/quality/v2/" + file, import.meta.url), "utf8");
  for (const file of JSON.parse(read("fixtures/workspace.json")).files) writeWorkspaceText(root, file.rel, file.content);
  const context = renderMemoryContext(root);
  console.log(JSON.stringify({
    model: model.fileInfo.metadata.general.name,
    static: { estimated: estimateTokens(context), count: count(context), guideTokens: count(renderReadPathInstructions()) },
  }));
  const queries = read("gold/retrieval-v2.jsonl").trim().split("\n").map(line => JSON.parse(line));
  for (const backend of ["lexical", "fts5"]) {
    for (const k of [5, 10]) await measureSearch(root, count, backend, k, queries);
  }
  await measureCheckpoints(root, count);
} finally {
  rmSync(root, { recursive: true, force: true });
  await llama.dispose();
}
