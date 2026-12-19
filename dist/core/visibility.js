import { parseBlockHeaderFlags, parseMemoryGroups } from "./capacity.js";
import { readLenientText } from "./lenient.js";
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
    if (/^\s*stale:/im.test(book)) {
        for (const group of parseMemoryGroups(book).groups) {
            const { stale, pinned } = parseBlockHeaderFlags(group);
            for (const name of group.citations)
                (stale ? obsolete : live).add(name);
            if (pinned && stale)
                for (const name of group.citations)
                    pinnedFiles.add(name);
            const lines = group.text.split("\n");
            lines.forEach((line, i) => {
                if (stale)
                    (pinned ? archived : hidden).add(group.lineIndex + i + 1);
                if (/^\s*[-*]\s+/.test(line))
                    (stale ? staleText : currentText).add(line.trim());
            });
        }
        for (const name of live) {
            obsolete.delete(name);
            pinnedFiles.delete(name);
        }
        for (const text of currentText)
            staleText.delete(text);
    }
    function historical(rel, line) {
        if (rel === "MEMORY.md")
            return archived.has(line);
        return rel.startsWith("rollout_summaries/") && pinnedFiles.has(rel.slice("rollout_summaries/".length));
    }
    function visible(rel, line, text) {
        if (rel === "MEMORY.md")
            return !hidden.has(line);
        if (rel.startsWith("rollout_summaries/"))
            return historical(rel, line) || !obsolete.has(rel.slice("rollout_summaries/".length));
        if (rel === "memory_summary.md" || rel === "raw_memories.md")
            return !staleText.has(text.trim());
        return true;
    }
    function filter(rel, content, start = 1) {
        if (!hidden.size && !archived.size)
            return content;
        let staleSection = false;
        return content.split("\n").map((text, i) => {
            if (rel === "raw_memories.md" && text.startsWith("rollout_summary_file: ")) {
                staleSection = obsolete.has(text.slice("rollout_summary_file: ".length).trim());
            }
            if (rel === "raw_memories.md" && text.startsWith("## Rollout "))
                staleSection = false;
            if (historical(rel, start + i) && text.trim())
                return "[historical] " + text;
            return !staleSection && visible(rel, start + i, text) ? text : "";
        }).join("\n");
    }
    return { visible, historical, filter };
}
