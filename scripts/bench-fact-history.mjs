// Compare two shapes of version history with identical, constant-size files.
// Build dist first. Every measurement opens the real Node read path.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integrationSearch } from "../dist/api.js";
import { Index } from "../dist/core/db.js";
import { fingerprint } from "../dist/core/fact-identity.js";
import { renderMemoryContext } from "../dist/core/inject.js";
import { ensureLayout, indexDb } from "../dist/core/paths.js";
import { writeWorkspaceText } from "../dist/core/workspace.js";

async function median(run) {
  const samples = [];
  for (let i = 0; i < 12; i++) {
    const start = performance.now();
    await run();
    if (i >= 2) samples.push(performance.now() - start);
  }
  samples.sort((a,b) => a - b);
  return Number(((samples[4] + samples[5]) / 2).toFixed(3));
}

async function probe(shared) {
  const root = mkdtempSync(join(tmpdir(),"memcurio-versions-"));
  try {
    ensureLayout(root);
    writeWorkspaceText(root,"MEMORY.md","# Task Group: Ledger\n\n- Blueberry signal\n- rollout_summaries/test.md\n");
    writeWorkspaceText(root,"rollout_summaries/test.md","- Blueberry signal\n");
    writeWorkspaceText(root,"memory_summary.md","- Blueberry signal\n- obsolete0");
    const db = await Index.create(indexDb(root));
    try {
      const aliases = [];
      let count = 0;
      for (const versions of [0,500,5000,20000]) {
        db.withTransaction(() => {
          for (let i = count; i < versions; i++) {
            const source = shared ? "test.md" : `old-${i}.md`;
            const digest = fingerprint(`obsolete${i}`);
            db.driver.run(`INSERT INTO memory_facts(version_id,fact_id,source,revision,source_line,line_digest,
              scope_key,subject_key,property,status,effective_at,ended_at)
              VALUES (?,?,?,?,1,?,'scope','subject','format','superseded','start','end')`,
              [`version${i}`,"fact",source,String(i),digest]);
            if (shared) aliases.push(digest);
            else db.metaSet(`retired_lines:${source}`,JSON.stringify([digest]));
          }
          if (shared && aliases.length) db.metaSet("retired_lines:test.md",JSON.stringify(aliases));
        });
        count = versions;
        const injectMs = await median(() => {
          const context = renderMemoryContext(root);
          if (!context.includes("Blueberry") || context.includes("obsolete0") !== (versions === 0)) {
            throw new Error("Unexpected summary visibility");
          }
        });
        const searchMs = await median(async () => {
          const result = await integrationSearch(root,"Blueberry",5,{trackUsage:false});
          if (result.degraded || result.truncated || !result.hits.some(h => h.content.includes("Blueberry"))) {
            throw new Error("Live evidence missing");
          }
        });
        console.log(JSON.stringify({sources:shared ? "one" : "many",versions,injectMs,searchMs}));
      }
    } finally { db.close(); }
  } finally { rmSync(root,{recursive:true,force:true}); }
}

await probe(false);
await probe(true);
