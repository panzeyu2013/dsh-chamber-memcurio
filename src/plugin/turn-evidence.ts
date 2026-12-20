import { createHash } from "node:crypto";
import type { IntegrationReadResult, IntegrationSearchResult } from "../api.js";

// Only a hint about what has already been shown. Never cache results, skip
// retrieval, limit tool calls, or treat a repeated passage as proof of absence.
const MAX_LINES = 256;

export class TurnEvidence {
  private readonly seen = new Map<string, boolean>();
  private empty = false;

  private repeated(rel: string, line: number, content: string, preference?: boolean): boolean {
    const digest = createHash("sha256").update(JSON.stringify([rel, line, content])).digest("hex");
    const prior = this.seen.get(digest);
    if (prior !== undefined && (preference === undefined || prior === preference)) return true;
    if (prior !== undefined || this.seen.size < MAX_LINES) this.seen.set(digest, preference ?? false);
    return false;
  }

  search(result: IntegrationSearchResult) {
    if (result.degraded || result.truncated || result.blocked || result.disputed ||
        result.hits.some(h => h.pending)) return result;
    let repeated = result.hits.length > 0 || this.empty;
    this.empty = result.hits.length === 0;
    for (const hit of result.hits) {
      if (!this.repeated(hit.rel, hit.line, hit.content, !!hit.preference)) repeated = false;
    }
    return repeated ? { ...result, noNewEvidence: true } : result;
  }

  read(result: IntegrationReadResult) {
    if (result.degraded || result.truncated || result.blocked || !result.content.trim()) return result;
    const lines = result.content.split("\n");
    if (lines.length > MAX_LINES) return result;
    let repeated = true;
    for (const [i, text] of lines.entries()) {
      if (text.trim() && !this.repeated(result.path, result.startLineNumber + i, text)) repeated = false;
    }
    return repeated ? { ...result, noNewEvidence: true } : result;
  }
}
