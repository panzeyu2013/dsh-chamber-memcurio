import { createHash } from "node:crypto";
// Only a hint about what has already been shown. Never cache results, skip
// retrieval, limit tool calls, or treat a repeated passage as proof of absence.
const MAX_LINES = 256;
export class TurnEvidence {
    seen = new Set();
    searched = false;
    repeated(rel, line, content) {
        const digest = createHash("sha256").update(JSON.stringify([rel, line, content])).digest("hex");
        if (this.seen.has(digest))
            return true;
        if (this.seen.size < MAX_LINES)
            this.seen.add(digest);
        return false;
    }
    search(result) {
        if (result.degraded || result.truncated || result.blocked || result.disputed ||
            result.hits.some(h => h.pending))
            return result;
        let repeated = this.searched;
        this.searched = true;
        for (const hit of result.hits) {
            if (!this.repeated(hit.rel, hit.line, hit.content))
                repeated = false;
        }
        return repeated ? { ...result, noNewEvidence: true } : result;
    }
    read(result) {
        if (result.degraded || result.truncated || result.blocked || !result.content.trim())
            return result;
        const lines = result.content.split("\n");
        if (lines.length > MAX_LINES)
            return result;
        let repeated = true;
        for (const [i, text] of lines.entries()) {
            if (text.trim() && !this.repeated(result.path, result.startLineNumber + i, text))
                repeated = false;
        }
        return repeated ? { ...result, noNewEvidence: true } : result;
    }
}
