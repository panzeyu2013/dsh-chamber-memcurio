import { splitRawSections } from "./phase2-review.js";
import { canonical } from "./supersession.js";
import { createHash } from "node:crypto";
import { citationLineFilename, parseMemoryGroups } from "./capacity.js";
const retiredPrefix = "retired_lines:";
const revisionPrefix = "note_revision:";
export const INVALIDATED_AT = "memory_invalidated_at";
function fingerprint(content) {
    return createHash("sha256").update(content.trim()).digest("hex");
}
export function noteRevision(idx, id) {
    const json = idx.metaGet(revisionPrefix + id);
    return json ? JSON.parse(json) : undefined;
}
/** The file stays on disk for audit. Editing it after a forget must not
 * allow that note ID to re-enter Phase 2. A fresh remember gets a new ID. */
export function invalidatedNoteIds(idx) {
    const ids = new Set();
    const rows = idx.driver.all("SELECT key, value FROM meta WHERE key GLOB 'note_revision:*'");
    for (const { key, value } of rows) {
        const id = key.slice(revisionPrefix.length);
        try {
            const entry = JSON.parse(value);
            if (entry.id !== id || entry.invalidatedAt !== undefined)
                ids.add(id);
        }
        catch {
            // Isolate a corrupt ledger entry without reactivating its source.
            ids.add(id);
        }
    }
    return ids;
}
export function retiredLines(idx) {
    const rows = idx.driver.all("SELECT key, value FROM meta WHERE key GLOB 'retired_lines:*'");
    return new Map(rows.map((r) => [r.key.slice(retiredPrefix.length), new Set(JSON.parse(r.value))]));
}
export function purgeRetiredLines(idx, filename) {
    idx.metaDelete(retiredPrefix + filename);
}
/** Mask exact retired statements only within their original cited rollout.
 * A matching statement from an independent rollout remains evidence. */
export function projectEvidence(retired, rel, content) {
    if (!retired.size)
        return content;
    function mask(name, text) {
        const hidden = retired.get(name);
        return hidden ? text.split("\n").map((line) => hidden.has(fingerprint(canonical(line))) ? "[retired]" : line).join("\n") : text;
    }
    if (rel !== "raw_memories.md")
        return mask(rel.slice("rollout_summaries/".length), content);
    return splitRawSections(content).map(({ name, text }) => name ? mask(name, text) : text).join("");
}
/** Scope an explicit correction to the previous handbook's removed bullets.
 * Never infer a semantic link from a similar word, title or embedding. */
export function planRevisions(idx, notes, previous, next, links, withdrawn) {
    const retired = retiredLines(idx);
    const invalidating = notes.filter((n) => n.applied || n.kind !== "remember");
    const changed = new Set();
    const removed = new Set();
    function retire(name, fact) {
        const set = retired.get(name) ?? new Set();
        set.add(fingerprint(canonical(fact)));
        retired.set(name, set);
        changed.add(name);
    }
    for (const link of links) {
        // The exact, cited, newly approved version can resume an older value.
        // Only this source's digest is eligible, and only through a checked link.
        const resumed = fingerprint(canonical(link.current_fact));
        if (retired.get(link.current_file)?.delete(resumed))
            changed.add(link.current_file);
        retire(link.previous_file, link.previous_fact);
        if (link.previous_recap)
            retire(link.previous_file, link.previous_recap);
        if (link.previous_raw)
            retire(link.previous_file, link.previous_raw);
    }
    for (const { source, value } of withdrawn)
        retire(source, value);
    if (invalidating.length) {
        // Legacy ad-hoc notes have no rollout citation. Match them only when
        // the entire statement disappeared from the handbook.
        const kept = new Set(next.split("\n").map(canonical));
        for (const group of parseMemoryGroups(previous).groups) {
            for (const line of group.text.split("\n")) {
                if (!/^\s*[-*]\s+/.test(line) || citationLineFilename(line))
                    continue;
                const fact = canonical(line);
                if (!fact || kept.has(fact))
                    continue;
                removed.add(fact);
            }
        }
    }
    function project(workspace) {
        if (!changed.size)
            return;
        for (const rel of ["raw_memories.md", ...[...changed].map((name) => "rollout_summaries/" + name)]) {
            const file = workspace[rel];
            if (file?.present)
                workspace[rel] = { present: true, content: projectEvidence(retired, rel, file.content) };
        }
    }
    function commit() {
        const now = new Date().toISOString();
        const superseded = [];
        if (invalidating.length || links.length) {
            idx.metaSet(INVALIDATED_AT, now);
            for (const name of changed)
                idx.metaSet(retiredPrefix + name, JSON.stringify([...retired.get(name) ?? []]));
            for (const link of links) {
                idx.audit("consolidate.supersede", link.previous_file, link.current_file + " " + fingerprint(canonical(link.previous_fact)));
            }
        }
        if (invalidating.length) {
            for (const prior of idx.noteList()) {
                if (prior.kind !== "remember" || !prior.applied || !removed.has(canonical(prior.content.replaceAll("\n", " "))))
                    continue;
                const version = noteRevision(idx, prior.id);
                if (version?.invalidatedAt)
                    continue;
                const revision = fingerprint(prior.content);
                superseded.push(prior.id + "@" + revision);
                idx.driver.run("UPDATE memory_facts SET status='forgotten',ended_at=? WHERE source=? AND status='active'", [now, "note:" + prior.id]);
                const entry = {
                    id: prior.id, revision, appliedAt: version?.appliedAt ?? prior.createdAt,
                    supersedes: version?.supersedes ?? [], invalidatedAt: now,
                    invalidatedBy: invalidating.map((n) => n.id),
                };
                idx.metaSet(revisionPrefix + prior.id, JSON.stringify(entry));
            }
        }
        for (const note of notes) {
            const prior = idx.noteGet(note.id);
            const replaces = new Set(invalidating.includes(note) ? superseded : []);
            if (prior?.applied)
                replaces.add(note.id + "@" + fingerprint(prior.content));
            const entry = {
                id: note.id, revision: fingerprint(note.content), supersedes: [...replaces], appliedAt: now,
            };
            idx.metaSet(revisionPrefix + note.id, JSON.stringify(entry));
        }
    }
    return { project, commit };
}
