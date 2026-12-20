import { splitRawSections } from "./phase2-review.js";
import { disputedFacts } from "./facts.js";
import { fingerprint, taskSections } from "./fact-identity.js";
import { canonical } from "./supersession.js";
import { citationLineFilename, parseBlockHeaderFlags, parseMemoryGroups } from "./capacity.js";
import { readLenientText } from "./lenient.js";
/** Explicit audit-only headings scope to their Markdown subtree. Ignore
 * examples inside fenced code and keep ordinary mentions searchable. */
function auditLines(book) {
    const audit = new Set();
    if (!/audit only|仅供审计/i.test(book))
        return audit;
    let depth = 0;
    let fence = "";
    book.split("\n").forEach((line, index) => {
        const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd());
        if (marker?.[1]) {
            if (!fence)
                fence = marker[1];
            else if (marker[1].startsWith(fence) && !marker[2]?.trim())
                fence = "";
        }
        const heading = fence ? null : /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line.trimEnd());
        if (heading?.[1] && heading[2]) {
            if (heading[1].length <= depth)
                depth = 0;
            if (!depth && /[(（](?:audit only|仅供审计)[)）]$/i.test(heading[2].trim()))
                depth = heading[1].length;
        }
        if (depth)
            audit.add(index + 1);
    });
    return audit;
}
/** Keep original line numbers. Retention pins never promote obsolete facts.
 * A citation shared with any live group is still valid evidence. */
export function memoryVisibility(root) {
    const hidden = new Set();
    const archived = new Set();
    const pinnedFiles = new Set();
    const obsolete = new Set();
    const live = new Set();
    const staleText = new Set();
    const currentText = new Set();
    let book = "";
    try {
        const read = readLenientText(root, "MEMORY.md");
        if (!read.truncated)
            book = read.text;
    }
    catch {
        // Other files stay readable when the handbook cannot be parsed.
    }
    const audit = auditLines(book);
    const { pending, rejected } = disputedFacts(root);
    function withdrawn(source, text) {
        const mask = rejected.get(source);
        const dispute = pending.get(source);
        if (!mask && !dispute)
            return false;
        const digest = fingerprint(canonical(text));
        return mask?.has("*") || mask?.has(digest) || dispute?.has(digest);
    }
    if (pending.size || rejected.size) {
        for (const group of parseMemoryGroups(book).groups) {
            for (const task of taskSections(group.text)) {
                const refs = task.citations.length ? task.citations : group.citations;
                task.body.split("\n").forEach((line, i) => {
                    if (/^\s*[-*]\s+/.test(line) && refs.length && refs.every(name => withdrawn(name, line))) {
                        hidden.add(group.lineIndex + task.first + i);
                    }
                });
            }
        }
    }
    if (audit.size || /^\s*stale:/im.test(book)) {
        for (const group of parseMemoryGroups(book).groups) {
            const { stale, pinned } = parseBlockHeaderFlags(group);
            if (stale)
                group.text.split("\n").forEach((_, i) => {
                    (pinned ? archived : hidden).add(group.lineIndex + i + 1);
                });
        }
        book.split("\n").forEach((line, i) => {
            if (!/^\s*[-*]\s+/.test(line))
                return;
            const stale = audit.has(i + 1) || hidden.has(i + 1) || archived.has(i + 1);
            (stale ? staleText : currentText).add(line.trim());
            const name = citationLineFilename(line);
            if (!name)
                return;
            (stale ? obsolete : live).add(name);
            if (archived.has(i + 1) && !audit.has(i + 1))
                pinnedFiles.add(name);
        });
        for (const name of live) {
            obsolete.delete(name);
            pinnedFiles.delete(name);
        }
        for (const text of currentText)
            staleText.delete(text);
    }
    function historical(rel, line) {
        if (rel === "MEMORY.md")
            return archived.has(line) || (audit.has(line) && !hidden.has(line));
        return rel.startsWith("rollout_summaries/") && pinnedFiles.has(rel.slice("rollout_summaries/".length));
    }
    function visible(rel, line, text) {
        if (pending.size && rel === "memory_summary.md")
            return false;
        if (rel.startsWith("rollout_summaries/") && withdrawn(rel.slice("rollout_summaries/".length), text))
            return false;
        if (rel === "MEMORY.md")
            return !hidden.has(line) && !audit.has(line);
        if (rel.startsWith("rollout_summaries/"))
            return historical(rel, line) || !obsolete.has(rel.slice("rollout_summaries/".length));
        if (rel === "memory_summary.md" || rel === "raw_memories.md")
            return !staleText.has(text.trim());
        return true;
    }
    function filter(rel, content, start = 1) {
        if (!hidden.size && !archived.size && !audit.size && !pending.size && !rejected.size)
            return content;
        if (rel === "raw_memories.md" && start > 1 && (pending.size || rejected.size))
            return "";
        if (rel === "raw_memories.md") {
            return splitRawSections(content).map(({ name, text }) => text.split("\n").map(line => (name && (obsolete.has(name) || withdrawn(name, line))) || staleText.has(line.trim()) ? "" : line).join("\n")).join("");
        }
        return content.split("\n").map((text, i) => {
            if (historical(rel, start + i) && text.trim())
                return "[historical] " + text;
            return visible(rel, start + i, text) ? text : "";
        }).join("\n");
    }
    return { visible, historical, filter, disputed: pending.size > 0 };
}
