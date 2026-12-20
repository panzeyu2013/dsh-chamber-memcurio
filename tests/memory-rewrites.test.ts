import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integrationRead, integrationSearch } from "../src/api.js";
import { ensureLayout } from "../src/core/paths.js";
import { writeWorkspaceText } from "../src/core/workspace.js";

const read = (file: string) => readFileSync(new URL("../evals/quality/v2/" + file, import.meta.url), "utf8");
type Locator = { rel: string; line: number };
type Label = Locator & { grade: number; status: string };
const key = (h: Locator) => h.rel + "#" + h.line;
const gold: { id: string; query: string; hits: Label[] }[] = read("gold/retrieval-v2.jsonl").trim().split("\n").map(line => JSON.parse(line));
const stale = new Set(gold.flatMap(row => row.hits.filter(h => h.status === "stale").map(key)));
const rewrites: Record<string, string[]> = JSON.parse(read("rewrites.json"));
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "memory-rewrites-"));
  ensureLayout(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

for (const backend of ["lexical", "fts5"] as const) {
  test(backend + " preserves the target without known stale locators across DSH search rewrites", async () => {
    expect(Object.keys(rewrites)).toHaveLength(9);
    expect(new Set(Object.values(rewrites).flat()).size).toBeGreaterThanOrEqual(28);
    for (const { rel, content } of JSON.parse(read("fixtures/workspace.json")).files) writeWorkspaceText(root, rel, content);
    const failures = [];
    for (const [id, variants] of Object.entries(rewrites)) {
      const row = gold.find(r => r.id === id);
      if (!row) throw new Error("Missing gold " + id);
      const target = new Set(row.hits.filter(h => h.grade >= 2 && h.status !== "stale").map(key));
      for (const query of [row.query, ...variants]) {
        const result = await integrationSearch(root, query, 10, { backend, trackUsage: false });
        expect(result.degraded || result.truncated).toBeFalsy();
        const locations = result.hits.map(h => (h.locators ?? [h]).map(key));
        const found = locations.slice(0, 5).flat().some(loc => target.has(loc));
        const obsolete = locations.flat().filter(loc => stale.has(loc));
        if (!found || obsolete.length) failures.push({ id, query, found, obsolete });
      }
    }
    expect(failures).toEqual([]);
  });

  test(backend + " keeps complementary recaps, references, explicit history and short queries", async () => {
    const primary = "- Cedar payroll cache migration cutover";
    const fragment = "- Cedar payroll cache was unstable";
    const extra = "- Cedar payroll cache rollback guide";
    const ref = "- Cedar payroll BUG-12";
    const path = "rollout_summaries/sprint.md";
    writeWorkspaceText(root, "MEMORY.md", primary);
    writeWorkspaceText(root, path, [fragment, extra, ref].join("\n"));
    const search = async (q: string) => (await integrationSearch(root, q, 10, {backend, trackUsage:false})).hits.map(h => h.content);
    const query = "Cedar payroll cache migration cutover";
    expect(await search(query)).not.toContain(fragment);
    expect(await search(query + " rollback")).toContain(extra);
    expect(await search(query + " BUG-12")).toContain(ref);
    expect(await search("historical " + query)).toContain(fragment);
    expect(await search("Cedar payroll")).toContain(fragment);
    expect(await search("unstable")).toContain(fragment);
    writeWorkspaceText(root, "MEMORY.md", ["# Task Group: live", "", primary, "- " + path].join("\n"));
    expect(await search(query)).toContain(fragment);
  });

  test(backend + " an answer cue inside a weak question is not independent confirmation", async () => {
    const question = "- Does Cedar support compression?";
    const result = "- Cedar supports encryption";
    const query = "Cedar payroll migration rollout";
    writeWorkspaceText(root, "MEMORY.md", "- Cedar payroll migration rollout");
    writeWorkspaceText(root, "rollout_summaries/draft.md", question + "\n" + result);
    const find = async (q: string) => (await integrationSearch(root,q,10,{backend,trackUsage:false})).hits.map(h => h.content);
    expect(await find(query)).not.toContain(question);
    expect(await find(query)).toContain(result);
    expect(await find("Cedar")).toContain(question);
    expect(await find(query + " compression")).toContain(question);
    expect(await find("historical " + query)).toContain(question);
  });

  test(backend + " a shared recap keeps live facts without promoting a neighboring pinned one", async () => {
    const path = "rollout_summaries/shared.md";
    writeWorkspaceText(root, path, "* OldPin\n- NewFact\n- AlwaysUseful");
    writeWorkspaceText(root, "MEMORY.md", [
      "# Task Group: legacy", "stale: true", "pinned: user", "", "- OldPin", "- AlwaysUseful", "- " + path,
      "# Task Group: active", "", "- NewFact", "- AlwaysUseful", "- " + path,
    ].join("\n"));
    const search = (q: string) => integrationSearch(root, q, 10, {backend, trackUsage:false});
    expect((await search("current OldPin")).hits).toHaveLength(0);
    expect((await search("historical OldPin")).hits.some(h => h.rel === path && h.content.startsWith("[historical]"))).toBe(true);
    expect((await integrationRead(root, { path })).content).toBe("\n- NewFact\n- AlwaysUseful");
    expect((await integrationRead(root, { path, includeHistory:true })).content).toBe("[historical] * OldPin\n- NewFact\n- AlwaysUseful");
  });
}

test("ordinary reads hide neighboring historical evidence and preserve line numbers and pagination", async () => {
  const path = "MEMORY.md";
  writeWorkspaceText(root, path, [
    "# Task Group: today", "- Still true", "# Task Group: before", "stale: true", "pinned: user", "", "- Was true",
    "# Task Group: other", "- Independent",
  ].join("\n"));
  const read = (includeHistory: boolean) => integrationRead(root, {path, lineOffset: 2, maxLines: 7, includeHistory});
  const window = await read(false);
  expect(window.content).not.toContain("Was true");
  expect(window.content.split("\n")).toHaveLength(7);
  expect(window.nextLineOffset).toBe(9);
  expect((await read(true)).content).toContain("[historical] - Was true");
  expect((await integrationRead(root, { path })).content).not.toContain("Was true");
  expect((await integrationRead(root, { path, lineOffset: window.nextLineOffset })).content).toBe("- Independent");
});
