import { splitRawSections } from "./phase2-review.js";
import { readFactMasks } from "./fact-masks.js";
import { fingerprint, taskSections } from "./fact-identity.js";
import { canonical } from "./supersession.js";
import { citationLineFilename, parseBlockHeaderFlags, parseMemoryGroups } from "./capacity.js";
import { LENIENT_SCAN_BYTES, readLenientText } from "./lenient.js";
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
export function memoryVisibility(root, targets = [], origins = false) {
    const hidden = new Set();
    const archived = new Set();
    const pinnedFiles = new Set();
    const obsolete = new Set();
    const live = new Set();
    const staleText = new Set();
    const currentText = new Set();
    let book = "";
    try {
        // Every line reachable by readLenientLineWindow needs its original
        // group and audit boundaries, including pages past the strict file cap.
        book = readLenientText(root, "MEMORY.md", { fullBytes: LENIENT_SCAN_BYTES, prefixOnly: true }).text;
    }
    catch {
        // Other files stay readable when the handbook cannot be parsed.
    }
    const audit = auditLines(book);
    const prefix = "rollout_summaries/";
    const { preamble, groups, citedFilenames } = parseMemoryGroups(book);
    const sources = new Set(citedFilenames);
    for (const { rel, text } of targets) {
        if (rel.startsWith(prefix))
            sources.add(rel.slice(prefix.length));
        if (rel === "raw_memories.md") {
            for (const { name } of splitRawSections(text))
                if (name)
                    sources.add(name);
        }
    }
    // Compute only when the database has withdrawals. A source can have a
    // long revision history even if its visible recap is just one line.
    const digests = () => {
        const keys = new Set();
        const collect = (text) => {
            for (const line of text.split("\n"))
                if (line.trim())
                    keys.add(fingerprint(canonical(line)));
        };
        collect(book);
        for (const { rel, text } of targets) {
            if (rel === "memory_summary.md" || rel === "raw_memories.md" || rel.startsWith(prefix))
                collect(text);
        }
        return keys;
    };
    const { pending, rejected, unsupported, preferences, hasWithdrawals } = readFactMasks(root, { sources, digests, origins });
    const confirmed = new Map();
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
    if (needsMask || hasFlags || preferences.size) {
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
            if (!needsMask && !preferences.size)
                continue;
            for (const task of taskSections(group.text)) {
                const refs = task.citations.length ? task.citations : group.citations;
                task.body.split("\n").forEach((line, i) => {
                    if (!/^\s*[-*]\s+/.test(line))
                        return;
                    const number = group.lineIndex + task.first + i;
                    if (refs.length ? refs.every(name => withdrawn(name, line)) : orphaned(line)) {
                        hidden.add(number);
                    }
                    else if (preferences.size) {
                        const digest = fingerprint(canonical(line));
                        if (refs.some(name => preferences.get(name)?.has(digest) && !withdrawn(name, line)))
                            confirmed.set(number, line);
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
    const uncitedRecap = (rel) => rel.startsWith(prefix) && !live.has(rel.slice(prefix.length));
    function reviewedPreference(rel, line, text) {
        if (!preferences.size)
            return false;
        if (rel === "MEMORY.md")
            return confirmed.get(line) === text;
        return rel.startsWith(prefix) && !uncitedRecap(rel) &&
            preferences.get(rel.slice(prefix.length))?.has(fingerprint(canonical(text))) === true;
    }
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
        if (rel === "raw_memories.md" && start > 1 && (pending.size || hasWithdrawals || obsolete.size))
            return "";
        if (!hidden.size && !archived.size && !audit.size && !pending.size && !rejected.size)
            return content;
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
    return { classify, filter, uncitedRecap, reviewedPreference, disputed: pending.size > 0 };
}
