/** Offline store-size probe. Every run owns a fresh, disposable directory. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { planConsolidation } from "../src/core/consolidate.js";
import { Index } from "../src/core/db.js";
import { snapshotWorkspace } from "../src/core/file-snapshot.js";
import { ensureLayout, indexDb } from "../src/core/paths.js";
import { searchMemory } from "../src/core/search.js";
import { writeRolloutSummary } from "../src/core/workspace.js";

async function measure<T>(run: () => T | Promise<T>): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await run();
  return { ms: Math.round(performance.now() - start), value };
}

async function probe(count: number) {
  const root = mkdtempSync(join(tmpdir(), "memcurio-size-"));
  ensureLayout(root);
  const idx = await Index.create(indexDb(root));
  try {
    const generated = new Date().toISOString();
    const lines = Array.from({ length: 48 }, (_, i) =>
      "Step " + i + " verified the workspace, updated the manifest and recorded the test result.").join("\n");
    idx.withTransaction(() => {
      for (let i = 0; i < count; i++) {
        idx.stageUpsert({
          rolloutKey: "probe|" + i, rolloutSlug: "probe-" + i,
          rawMemory: "task_group: probe\n\n### Task 1\n\n- reusable fact " + i,
          rolloutSummary: "Marker" + i + "end\n" + lines, sourceUpdatedAt: generated,
        });
      }
      idx.stageMarkSelected(idx.stageList().map((r) => r.rolloutKey));
    });
    let bytes = 0;
    for (const row of idx.stageList()) {
      bytes += Buffer.byteLength(row.rolloutSummary);
      writeRolloutSummary(root, row.artifactFilename, row.rolloutSummary + "\n");
    }
    const snapshot = await measure(() => Object.keys(snapshotWorkspace(root)).length);
    const plan = await measure(() => planConsolidation(root));
    const rss = process.memoryUsage().rss;
    const timings = [];
    for (const backend of ["lexical", "fts5"] as const) {
      const times = [];
      let truncated = 0;
      let found = 0;
      for (let i = 0; i <= 10; i++) {
        const query = "Marker" + Math.floor(i * (count - 1) / 10) + "end";
        const timing = await measure(() => searchMemory(root, query, 5, { backend, trackUsage: false }));
        if (timing.value.truncated) truncated++;
        if (timing.value.hits.some((hit) => hit.content.includes(query))) found++;
        times.push(timing.ms);
      }
      const coldMs = times.shift();
      times.sort((a, b) => a - b);
      timings.push({ backend, coldMs, medianMs: times[4], maxMs: times[9], found, truncated });
    }
    const churn = [];
    const target = idx.stageList()[0];
    if (!target) throw new Error("missing benchmark corpus");
    for (let change = 0; change < 3; change++) {
      const query = "NewVersion" + change + "end";
      writeRolloutSummary(root, target.artifactFilename, target.rolloutSummary + "\n" + query + "\n");
      for (const backend of ["lexical", "fts5"] as const) {
        const timing = await measure(() => searchMemory(root, query, 5, { backend, trackUsage: false }));
        const found = timing.value.hits.some(hit => hit.content.includes(query));
        churn.push({ backend, ms: timing.ms, found, truncated: !!timing.value.truncated });
      }
    }
    console.log(JSON.stringify({
      churn,
      count, bytes, snapshotMs: snapshot.ms, planMs: plan.ms, selected: plan.value.selected.length,
      timings, rssDeltaMiB: Math.round((process.memoryUsage().rss - rss) / 1048576),
      fallbacks: idx.auditRecent(100).filter((row) => row.action === "search.backend_fallback").length,
    }));
  } finally {
    idx.close();
    rmSync(root, { recursive: true, force: true });
  }
}

for (const size of process.argv.includes("--large") ? [1000, 1000, 1000, 2500] : [100, 1000]) await probe(size);
