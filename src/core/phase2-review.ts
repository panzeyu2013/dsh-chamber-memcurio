import { parseMemoryGroups } from "./capacity.js";
import type { Stage1OutputRow } from "./db.js";

/** Retained rows have already been reviewed. Bound the new rows by the
 * cost of reading every recap, independently of the size of raw_memories. */
export function reviewBatch(rows: Stage1OutputRow[], bytes: number): Stage1OutputRow[] {
  const pending = rows.filter(row => row.status === "pending");
  const oldest = (a: Stage1OutputRow,b: Stage1OutputRow) => a.generatedAt.localeCompare(b.generatedAt) ||
    a.sourceUpdatedAt.localeCompare(b.sourceUpdatedAt) || a.rolloutKey.localeCompare(b.rolloutKey);
  // Keep compact reviews independent. Old ordinary work gets the next slot
  // after a cooldown even under a continuous stream of preferences.
  const preference = pending.filter(r => r.rolloutSlug === "user-preferences").sort(oldest)[0];
  const aged = pending.filter(r => Date.parse(r.generatedAt) < Date.now() - 6 * 3600_000).sort(oldest)[0];
  if (preference && !aged) return rows.filter(r => r.status !== "pending" || r === preference);
  if (pending.length > 16 || aged) rows = [...rows].sort(oldest);
  let count = 0;
  return rows.filter((row) => {
    if (row.status !== "pending") return true;
    const cost = Buffer.byteLength(row.rolloutSummary || row.rawMemory) + 256;
    if (count > 0 && (cost > bytes || count >= 16)) return false;
    count++;
    bytes -= cost;
    return true;
  });
}

export interface PageReceipt { rel: string; start: number; end: number }

/** Match the complete renderer header, so a pasted filename in a body
 * cannot redirect a read receipt or change which facts get masked. */
export function splitRawSections(raw: string) {
  return raw.split(/(?=^## Rollout \x60[^\n]+\x60\nupdated_at: [^\n]+\nrollout_summary_file: )/m).map((text) => ({
    text,
    name: /^## Rollout [^\n]+\nupdated_at: [^\n]+\nrollout_summary_file: ([^\n]+)\n\n[\s\S]+/.exec(text)?.[1],
  }));
}

export function rawSections(raw: string) {
  const ranges = new Map<string, PageReceipt & { text: string }>();
  const seen = new Set<string>();
  let offset = 0;
  for (const { name, text } of splitRawSections(raw)) {
    const end = offset + Buffer.byteLength(text);
    if (name) {
      if (seen.has(name)) ranges.delete(name);
      else ranges.set(name, { rel: "raw_memories.md", start: offset, end, text });
      seen.add(name);
    }
    offset = end;
  }
  return ranges;
}

/** Only full pages delivered in earlier model turns count. Never credit
 * truncated tool responses, a past-EOF offset, or a concurrent finish. */
export class Phase2Review {
  private readonly previousGroups: Set<string>;
  private readonly pages = new Map<string, PageReceipt[]>();
  private readonly evidence = new Map<string, PageReceipt[]>();

  constructor(workspace: Record<string, string>, pending: readonly string[]) {
    this.previousGroups = new Set(parseMemoryGroups(workspace["MEMORY.md"] ?? "").groups.map((g) => g.text.trim()));
    const raw = workspace["raw_memories.md"] ?? "";
    const ranges = rawSections(raw);
    for (const name of pending) {
      const rel = "rollout_summaries/" + name;
      const end = Buffer.byteLength(workspace[rel] ?? "");
      const choices: PageReceipt[] = end ? [{ rel, start: 0, end }] : [];
      const range = ranges.get(name);
      if (range) choices.push(range);
      this.evidence.set(name, choices);
    }
  }

  record(page: PageReceipt): void {
    const pages = this.pages.get(page.rel) ?? [];
    pages.push(page);
    pages.sort((a, b) => a.start - b.start);
    this.pages.set(page.rel, pages);
  }

  covers(range: PageReceipt): boolean {
    let reached = range.start;
    for (const page of this.pages.get(range.rel) ?? []) {
      if (page.start > reached) break;
      reached = Math.max(reached, page.end);
      if (reached >= range.end) return true;
    }
    return false;
  }

  /** An unchanged citation is not evidence that a replacement was adopted. */
  finish(editedBook: string | undefined, skipped: unknown): string | undefined {
    const cited = new Set(parseMemoryGroups(editedBook ?? "").groups
      .filter((group) => !this.previousGroups.has(group.text.trim()))
      .flatMap((group) => group.citations));
    const skips = new Set(Array.isArray(skipped) ? skipped : []);
    for (const [name, choices] of this.evidence) {
      if (!choices.some((range) => this.covers(range))) {
        return "read the full recap or raw section before finishing: " + name;
      }
      if (cited.has(name) && skips.has(name)) return "a revised citation cannot also be skipped: " + name;
      if (!cited.has(name) && !skips.has(name)) {
        return "cite in the revised MEMORY.md or explicitly list in skipped_rollouts: " + name;
      }
    }
    return undefined;
  }
}
