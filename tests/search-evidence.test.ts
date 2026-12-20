import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integrationRead, integrationSearch } from "../src/api.js";
import { addAdHocNote } from "../src/core/adhoc.js";
import { EVIDENCE_SELECTION, renderMemoryContext, renderReadPathInstructions } from "../src/core/inject.js";
import { ensureLayout } from "../src/core/paths.js";
import { searchMemory } from "../src/core/search.js";
import { exactTermCoverage, matchesReference, queryReferences } from "../src/core/search-evidence.js";
import { writeWorkspaceText } from "../src/core/workspace.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "evidence-"));
  ensureLayout(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("visible term counts distinguish versions and serve only as a tie breaker", () => {
  expect(exactTermCoverage("FIX-3 fix-3 application v1.2", "Fix-31 application v1.20")).toBe("1/3");
  expect(exactTermCoverage("界面 显示", "全新界面可以显示文字")).toBe("2/2");
  expect(exactTermCoverage("archive archive", "archive")).toBeUndefined();
  expect(exactTermCoverage("cache src/kernel.rs:12", "src/kernel.rs:122")).toBe("0/2");
  expect(renderReadPathInstructions()).toContain(EVIDENCE_SELECTION);
  expect(EVIDENCE_SELECTION).toContain("abstain");
});

test("whole references distinguish one-digit suffixes and ranges", () => {
  const refs = queryReferences("FIX-3 src/kernel.rs:12-20");
  expect(matchesReference("prefix FIX-31 kernel.rs:12-201", refs)).toBe(false);
  expect(matchesReference("checked fix-3", refs)).toBe(true);
  expect(matchesReference("checked src/kernel.rs:12-20", refs)).toBe(true);
  expect(matchesReference("kernel.rs:12", refs)).toBe(false);
});

for (const backend of ["lexical", "fts5"] as const) {
  describe(backend + " evidence ranking", () => {
    const search = async (query: string, limit = 10) => {
      const result = await searchMemory(root, query, limit, { backend, trackUsage: false });
      return result.hits.map((hit) => hit.content);
    };

    test("count only visible query matches without changing rank or locators", async () => {
      writeWorkspaceText(root, "MEMORY.md", "- VisibleTerm " + "Z".repeat(550) + " HiddenTerm");
      const query = "VisibleTerm HiddenTerm";
      const { hits } = await integrationSearch(root, query, 5, { backend, trackUsage: false });
      expect(hits[0]?.line).toBe(1);
      expect(hits[0]?.content).not.toContain("HiddenTerm");
      expect(hits[0]?.exactTerms).toBe("1/2");
      const single = await integrationSearch(root, "VisibleTerm", 5, { backend, trackUsage: false });
      expect(single.hits[0]).not.toHaveProperty("exactTerms");
    });

    test("the exact ticket answers a current query while historical lookup keeps the pinned original", async () => {
      const old = "- Rollover pagination rollover pagination was blocked";
      writeWorkspaceText(root, "MEMORY.md", [
        "# Task Group: old", "pinned: user", "stale: true", "", old,
        "# Task Group: release", "", "- FIX-31 unrelated", "- FIX-3 cursor support shipped",
      ].join("\n"));
      expect((await search("current rollover pagination FIX-3"))[0]).toContain("cursor support");
      expect((await search("current rollover pagination FIX-3")).some((line) => line.includes("blocked"))).toBe(false);
      expect(await search("historical rollover pagination FIX-3")).toContain("[historical] " + old);
      expect(await search("rollover pagination")).toContain("[historical] " + old);
      expect(await search("latest rollover")).toEqual([]);
    });

    test("audit-only sections stop at peer headings and preserve locators, shared facts and fenced examples", async () => {
      writeWorkspaceText(root, "MEMORY.md", [
        "# Task Group: cache", "## Withdrawn (audit only)", "- BlueHeron", "### Reason", "- BrownOwl",
        "- SharedFact", "## Live", "- GreenFinch", "- SharedFact", "~~~", "## Draft (audit only)", "~~~",
        "- FenceProof", "## 旧方案（仅供审计）", "- RetiredFinch", "# Task Group: other", "- PurpleFinch",
      ].join("\n"));
      writeWorkspaceText(root, "memory_summary.md", "- BlueHeron\n- SharedFact\n- RetiredFinch");
      expect(await search("BlueHeron BrownOwl RetiredFinch")).toEqual([]);
      expect(await search("FenceProof")).toEqual(["- FenceProof"]);
      const hits = (await searchMemory(root, "GreenFinch PurpleFinch RetiredFinch", 5, { backend, trackUsage: false })).hits;
      expect(hits.map((hit) => hit.line)).toEqual([8, 17]);
      expect(await search("PurpleFinch")).toEqual(["- PurpleFinch"]);
      const page = await integrationRead(root, { path: "MEMORY.md", lineOffset: 5, maxLines: 1 });
      expect(page.content).toBe("[historical] - BrownOwl");
      const context = renderMemoryContext(root);
      expect(context).toContain("SharedFact");
      expect(context).not.toContain("BlueHeron");
      expect(context).not.toContain("RetiredFinch");
    });

    test("a named passing result competes with an absence claim, unrelated or failed checks do not", async () => {
      const prior = "- nightly report no backup CLI yet";
      const passed = "- backup-cli.spec.js passed, snapshots available";
      const query = "nightly report no backup CLI";
      writeWorkspaceText(root, "MEMORY.md", [prior, "- backup-cli.spec.js did not pass", "- unrelated.test.ts passed", "- backup.test.ts passed"].join("\n"));
      expect((await search(query))[0]).toBe(prior);
      writeWorkspaceText(root, "MEMORY.md", [prior, passed].join("\n"));
      expect((await search(query))[0]).toBe(passed);
      expect(await search(query)).toContain(prior);
      expect((await search("historical " + query))[0]).toBe(prior);
      writeWorkspaceText(root, "MEMORY.md", [prior + " (verified)", passed].join("\n"));
      expect((await search(query))[0]).toContain("verified");
    });

    test("a question alone stays discoverable and pending answers never displace it", async () => {
      const question = "- Does AlpineOS support CedarDB?";
      const answer = "- CedarDB is available on AlpineOS";
      writeWorkspaceText(root, "MEMORY.md", question);
      await addAdHocNote(root, "- CedarDB is available", "remember");
      expect((await search(question))[0]).toBe(question);
      writeWorkspaceText(root, "MEMORY.md", question + "\n" + answer);
      expect((await search(question))[0]).toBe(answer);
      expect(await search("AlpineOS")).toContain(question);
    });

    test("version comparisons need a source, field and displaced version, including downgrades", async () => {
      const old = "- Atlas compiler 5.4.3 legacy pin";
      const current = "- Report said 5.4.3, actual compiler=4.0.1 (build.cfg:20)";
      const query = "Atlas compiler 5.4.3 legacy pin";
      writeWorkspaceText(root, "MEMORY.md", [old, current].join("\n"));
      expect((await search(query))[0]).toBe(old);
      expect((await search(query + " build.cfg:20"))[0]).toBe(current);
      expect(await search("previously " + query + " build.cfg:20")).toContain(old);
      writeWorkspaceText(root, "MEMORY.md", [old, current.replace("compiler=", "parser=")].join("\n"));
      expect(await search(query + " build.cfg:20")).toContain(old);
    });

    test("a scoped version correction preserves the same version in an unrelated package", async () => {
      const previous = "- pin @foo/bar dependencies 4.3.2";
      const independent = "- pin @foo/baz dependencies 4.3.2";
      const replacement = "- notes said 4.3.2, actual deps=4.3.3 (versions.ini:18)";
      writeWorkspaceText(root, "MEMORY.md", [previous, independent, replacement].join("\n"));
      const hits = await search("@foo/bar dependencies 4.3.2 versions.ini:18");
      expect(hits[0]).toBe(replacement);
      expect(hits.indexOf(independent)).toBeGreaterThan(0);
      expect(hits.indexOf(previous)).toBeGreaterThan(hits.indexOf(independent));
    });

    test("broad matches cannot fill the window when strong evidence exists, short lookups retain them", async () => {
      const broad = "- mango unrelated";
      writeWorkspaceText(root, "MEMORY.md", ["- ripen red mango overnight outside kitchen", broad].join("\n"));
      expect(await search("ripen red mango overnight outside kitchen")).not.toContain(broad);
      expect(await search("mango")).toContain(broad);
    });

    test("focused lookups keep half matches, literal references, pending notes and historical recall", async () => {
      const query = "orchard apples harvest early summer north";
      const half = "- orchard apples harvest elsewhere";
      const weak = "- orchard apples in another project";
      const pending = "apples ripen late";
      const reference = "- FIX-23 details";
      writeWorkspaceText(root, "MEMORY.md", ["- " + query, half, weak].join("\n"));
      await addAdHocNote(root, pending, "remember");
      const hits = await search(query);
      expect(hits).toContain(half);
      expect(hits).not.toContain(weak);
      expect(hits).toContain(pending);
      expect(await search("historical " + query)).toContain(weak);
      expect(await search("orchard apples")).toContain(weak);
      expect(await search(query + " missing")).toContain(weak);
      writeWorkspaceText(root, "MEMORY.md", ["- " + query + " FIX-23", reference].join("\n"));
      expect(await search(query + " FIX-23")).toContain(reference);
    });

    test("one CJK name or a tentative leading question cannot suppress a verified alternative", async () => {
      const alternate = "- 春季苹果";
      writeWorkspaceText(root, "MEMORY.md", "- 春季苹果采收作业手册\n" + alternate);
      expect(await search("春季苹果采收作业手册")).toContain(alternate);
      const verified = "- Riverstone confirmed";
      writeWorkspaceText(root, "MEMORY.md", "- nightly export progress Riverstone module?\n" + verified);
      expect(await search("nightly export progress Riverstone module")).toContain(verified);
    });

    test("term repetition cannot suppress a useful alternative or promote a weak historical match", async () => {
      const alternative = "- red mango";
      const archived = "- " + "red ".repeat(60) + "discontinued";
      const live = "- " + "mango ".repeat(60) + "red ripe summer";
      writeWorkspaceText(root, "MEMORY.md", [
        "# Task Group: archive", "stale: true", "pinned: user", "", archived,
        "# Task Group: today", "", live, alternative,
      ].join("\n"));
      const hits = await search("red mango ripe summer");
      expect(hits).toContain(live);
      expect(hits).toContain(alternative);
      expect(hits).not.toContain("[historical] " + archived);
      expect(await search("historical red mango ripe summer")).toContain("[historical] " + archived);
    });
  });
}
