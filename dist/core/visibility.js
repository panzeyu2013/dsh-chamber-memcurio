import { splitRawSections } from "./phase2-review.js";
import { readFactMasks } from "./facts.js";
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
    const { pending, rejected, unsupported } = readFactMasks(root);
    const orphaned = (text) => unsupported.size > 0 && unsupported.has(fingerprint(canonical(text)));
    function withdrawn(source, text) {
        const mask = rejected.get(source);
        const dispute = pending.get(source);
        if (!mask && !dispute)
            return false;
        const digest = fingerprint(canonical(text));
        return mask?.has("*") || mask?.has(digest) || dispute?.has(digest);
    }
    const needsMask = pending.size || rejected.size;
    const hasFlags = audit.size || /^\s*stale:/im.test(book);
    if (needsMask || hasFlags) {
        const { preamble, groups } = parseMemoryGroups(book);
        if (needsMask && preamble)
            preamble.split("\n").forEach((line, i) => {
                if (orphaned(line))
                    hidden.add(i + 1);
            });
        for (const group of groups) {
            const { stale, pinned } = parseBlockHeaderFlags(group);
            if (stale)
                group.text.split("\n").forEach((_, i) => {
                    (pinned ? archived : hidden).add(group.lineIndex + i + 1);
                });
            if (!needsMask)
                continue;
            for (const task of taskSections(group.text)) {
                const refs = task.citations.length ? task.citations : group.citations;
                task.body.split("\n").forEach((line, i) => {
                    if (/^\s*[-*]\s+/.test(line) && (refs.length ? refs.every(name => withdrawn(name, line)) : orphaned(line))) {
                        hidden.add(group.lineIndex + task.first + i);
                    }
                });
            }
        }
        book.split("\n").forEach((line, i) => {
            if (!/^\s*[-*]\s+/.test(line))
                return;
            const stale = audit.has(i + 1) || hidden.has(i + 1) || archived.has(i + 1);
            (stale ? staleText : currentText).add(canonical(line));
            const name = citationLineFilename(line);
            if (!name)
                return;
            (stale ? obsolete : live).add(name);
            if (archived.has(i + 1) && !audit.has(i + 1))
                pinnedFiles.add(name);
        });
        for (const text of currentText)
            staleText.delete(text);
    }
    else if (book.includes("rollout_summaries/")) {
        for (const line of book.split("\n")) {
            const name = citationLineFilename(line);
            if (name)
                live.add(name);
        }
    }
    const prefix = "rollout_summaries/";
    const uncitedRecap = (rel) => rel.startsWith(prefix) && !live.has(rel.slice(prefix.length));
    // Decide admissibility once, before formatting or ranking. Explicit
    // historical reads can never override an attributed withdrawal.
    function classify(rel, line, text) {
        if (rel === "MEMORY.md") {
            if (hidden.has(line))
                return "hidden";
            if (audit.has(line))
                return "audit";
            return archived.has(line) ? "history" : "live";
        }
        if (rel.startsWith(prefix)) {
            const name = rel.slice(prefix.length);
            if (withdrawn(name, text))
                return "hidden";
            // A shared recap can still support other tasks. Apply the old
            // task's status only to its exact, independently unsupported lines.
            if (obsolete.has(name) && (!live.has(name) || staleText.has(canonical(text)))) {
                return pinnedFiles.has(name) ? "history" : "hidden";
            }
        }
        if (rel === "memory_summary.md" && (pending.size || orphaned(text) || staleText.has(canonical(text))))
            return "hidden";
        return "live";
    }
    function filter(rel, content, start = 1, includeHistory = false) {
        if (!hidden.size && !archived.size && !audit.size && !pending.size && !rejected.size)
            return content;
        if (rel === "raw_memories.md" && start > 1 && (pending.size || rejected.size))
            return "";
        if (rel === "raw_memories.md") {
            return splitRawSections(content).map(({ name, text }) => text.split("\n").map(line => (name ? (obsolete.has(name) && !live.has(name)) || withdrawn(name, line) : orphaned(line)) || staleText.has(canonical(line)) ? "" : line).join("\n")).join("");
        }
        return content.split("\n").map((text, i) => {
            const state = classify(rel, start + i, text);
            if (state === "live")
                return text;
            if (state === "hidden" || !includeHistory || !text.trim())
                return "";
            return "[historical] " + text;
        }).join("\n");
    }
    return { classify, filter, uncitedRecap, disputed: pending.size > 0 };
}
