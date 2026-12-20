import type { PublishedPreferences } from "./facts.js";
import { incompatible, fingerprint } from "./fact-identity.js";
import { citationLineFilename, parseBlockHeaderFlags, parseMemoryGroups, type MemoryGroup } from "./capacity.js";
import { rawSections, type Phase2Review } from "./phase2-review.js";

/** The model owns the semantic decision. Only exact, attributed lines may
 * be retired. Distinct paraphrases require distinct supporting quotations. */
export interface SupersededFact {
  previous_file: string;
  previous_fact: string;
  previous_recap?: string;
  previous_raw?: string;
  current_file: string;
  current_fact: string;
}

export const supersededFactsSchema = {
  type: "array",
  maxItems: 16,
  description: "Explicit cross-session corrections only. Use filenames without directories. Quote entire single lines.",
  items: {
    type: "object",
    properties: {
      previous_file: { type: "string" },
      previous_fact: { type: "string", description: "Removed MEMORY.md bullet." },
      previous_recap: { type: "string", description: "Old recap line if worded differently." },
      previous_raw: { type: "string", description: "Old raw line if worded differently." },
      current_file: { type: "string" },
      current_fact: { type: "string", description: "New recap assertion copied into a replacement bullet." },
    },
    required: ["previous_file", "previous_fact", "current_file", "current_fact"],
    additionalProperties: false,
  },
};

export function canonical(line: string): string {
  return line.trim().replace(/^[-*]\s+/, "").replace(/^\[ad-hoc note\]\s*/i, "").trim();
}

function assertion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 4096 && !/[\r\n]/.test(value) &&
    !!canonical(value) && !/^(?:#|\[retired\]|rollout_summaries\/|(?:task_group|updated_at|rollout_summary_file):)|[?？]$/i.test(canonical(value));
}

// A semantic guess is insufficient to override an explicit exception,
// open question or proposal, even when the model copied it verbatim.
const PROVISIONAL = /[?？]|是否|能否|暂时|临时|仅限|仅此|这一次|这次|只有这|仅在|演练|试用|试行|待定|提议|考虑|尚未|未决定|照旧|仍然|\b(?:temporary|temporarily|trial|proposal|proposed|pending|tentative|suggest(?:ed)?|undecided|unchanged|for now|this (?:week|time|month)|only (?:today|during)|might|maybe|should we|what if)\b/i;

export function durableAssertion(value: unknown): value is string {
  return assertion(value) && !PROVISIONAL.test(value);
}

function hasBullet(group: MemoryGroup, fact: string): boolean {
  return group.text.split("\n").some((line) => /^\s*[-*]\s+/.test(line) && !citationLineFilename(line) && canonical(line) === fact);
}

function scope(group: MemoryGroup): string {
  return group.text.split("\n\n", 1)[0]?.split("\n").filter((l) => /^(scope|applies_to):/i.test(l.trim())).join("\n") ?? "";
}

interface ReviewInput {
  workspace: Record<string, string>;
  sourceTimes?: Record<string, string>;
  priorPreferences?: PublishedPreferences;
  pendingRollouts?: string[];
}

/** Check twice: in the native tool (so the model can retry) and against the
 * actual validated edits and unredacted inputs before publishing. */
export function checkSupersessions(
  proposed: unknown, input: ReviewInput, next: string, skipped: unknown, review?: Phase2Review,
): SupersededFact[] | string {
  if (proposed === undefined) return [];
  if (!Array.isArray(proposed) || proposed.length > supersededFactsSchema.maxItems) return "expected at most 16 superseded_facts";
  if (!proposed.length) return [];
  const previous = input.workspace["MEMORY.md"] ?? "";
  const before = parseMemoryGroups(previous).groups;
  const after = parseMemoryGroups(next).groups;
  const kept = new Set(next.split("\n").map(canonical));
  const raw = rawSections(input.workspace["raw_memories.md"] ?? "");
  const skips = new Set(Array.isArray(skipped) ? skipped : []);
  const read = (rel: string) => !review || review.covers({ rel, start: 0, end: Buffer.byteLength(input.workspace[rel] ?? "") });
  const seen = new Set<string>();
  for (const link of proposed) {
    if (!link || typeof link !== "object" ||
      !Object.keys(link).every((key) => Object.hasOwn(supersededFactsSchema.items.properties, key))) return "invalid superseded_facts entry";
    const { previous_file: old, current_file: current, previous_fact, current_fact,
      previous_recap = previous_fact, previous_raw } = link;
    const checkpoint = old === current && typeof old === "string" ? input.priorPreferences?.[old] : undefined;
    if (typeof old !== "string" || typeof current !== "string" || !input.pendingRollouts?.includes(current) ||
      (input.pendingRollouts.includes(old) && !checkpoint) || skips.has(current) ||
      !(Date.parse(checkpoint?.revision ?? input.sourceTimes?.[old] ?? "") < Date.parse(input.sourceTimes?.[current] ?? ""))) {
      return "need a previously adopted source and a strictly newer, adopted pending source";
    }
    const oldRel = "rollout_summaries/" + old;
    const newRel = "rollout_summaries/" + current;
    if (!read("MEMORY.md") || !read(oldRel) || !read(newRel)) return "read the previous handbook and both full recaps before superseding";
    if (![previous_fact, previous_recap, current_fact].every(assertion) ||
      (previous_raw !== undefined && !assertion(previous_raw))) return "quote single factual lines for superseded_facts";
    const prior = canonical(previous_fact);
    const updated = canonical(current_fact);
    if (checkpoint && (!checkpoint.digests.includes(fingerprint(prior)) || canonical(previous_recap) !== prior ||
        !input.workspace["rollout_summaries/"+current]?.startsWith("## User preferences\n"))) return "unverified prior checkpoint";
    if (incompatible(prior, updated, input.workspace[oldRel]?.startsWith("## User preferences\n"))) return "different subject or property; retain independent rules";
    if (PROVISIONAL.test(updated)) return "replacement must be a settled durable assertion";
    const matches = (text: string | undefined, fact: string) => text?.split("\n").some((line) => canonical(line) === fact);
    if (!matches(input.workspace[oldRel], canonical(previous_recap)) || !matches(input.workspace[newRel], updated)) {
      return "quote old and new recap lines verbatim";
    }
    const section = raw.get(old);
    if (previous_raw !== undefined && (!section || (review && !review.covers(section)) || !matches(section.text, canonical(previous_raw)))) {
      return "read and quote the old raw section verbatim";
    }
    if ([prior, canonical(previous_recap), canonical(previous_raw ?? previous_fact)].some((line) => kept.has(line)) ||
      seen.has(old + "\n" + prior)) return "superseded line still present or multiply replaced";
    seen.add(old + "\n" + prior);
    const sources = before.filter((group) => group.citations.includes(old));
    const source = sources[0];
    if (sources.length !== 1 || !source || !hasBullet(source, prior) ||
      parseBlockHeaderFlags(source).pinned || parseBlockHeaderFlags(source).stale) {
      return "need one live, unpinned group citing the old source and containing the removed fact";
    }
    const targets = after.filter((group) => group.header === source.header);
    const target = targets[0];
    if (targets.length !== 1 || !target || scope(source) !== scope(target) || parseBlockHeaderFlags(target).stale ||
      !target.citations.includes(current) || !hasBullet(target, updated) || hasBullet(source, updated)) {
      return "add the new assertion and its citation in the same task group and scope";
    }
  }
  return proposed;
}
