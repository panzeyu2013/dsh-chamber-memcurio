import { readWorkspaceText } from "./workspace.js";
import { existsSync } from "node:fs";
import { anchors, fingerprint, taskSections } from "./fact-identity.js";
import { citationLineFilename, parseMemoryGroups } from "./capacity.js";
import { canonical } from "./supersession.js";
import { indexDb } from "./paths.js";
import { openDbSync } from "./sqlite.js";
import { splitRawSections } from "./phase2-review.js";
// Additive to v12. No unredacted copy: values are resolved by (source, revision,
// line_digest). A successful review and the generation pointer commit together.
export const FACT_SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_facts(
  version_id TEXT PRIMARY KEY, fact_id TEXT NOT NULL, source TEXT NOT NULL,
  revision TEXT NOT NULL, source_line INTEGER NOT NULL, line_digest TEXT NOT NULL,
  scope_key TEXT NOT NULL, subject_key TEXT NOT NULL, property TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','active','disputed','superseded','rejected','forgotten','expired')),
  replaces TEXT, effective_at TEXT NOT NULL, ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_fact_source ON memory_facts(source,status,line_digest);
CREATE INDEX IF NOT EXISTS idx_fact_current ON memory_facts(status,scope_key,subject_key,property);
CREATE INDEX IF NOT EXISTS idx_fact_identity ON memory_facts(fact_id,status);
CREATE INDEX IF NOT EXISTS idx_fact_closed ON memory_facts(source,line_digest)
  WHERE status IN ('superseded','forgotten','rejected');
CREATE INDEX IF NOT EXISTS idx_fact_support ON memory_facts(line_digest,source) WHERE status='active';
CREATE TABLE IF NOT EXISTS fact_evidence(
  version_id TEXT NOT NULL, evidence_hash TEXT NOT NULL,
  item INTEGER NOT NULL, line INTEGER NOT NULL, role TEXT NOT NULL,
  PRIMARY KEY(version_id,evidence_hash,item,line)
);
CREATE TRIGGER IF NOT EXISTS fact_evidence_cleanup AFTER DELETE ON memory_facts
BEGIN DELETE FROM fact_evidence WHERE version_id=OLD.version_id; END;
CREATE TABLE IF NOT EXISTS memory_reviews(
  source TEXT PRIMARY KEY, revision TEXT NOT NULL, rejected TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_review_rejected ON memory_reviews(source) WHERE rejected<>'[]';
`;
const prefix = "rollout_summaries/";
function assertions(text) {
    return text.split("\n").flatMap((line, i) => /^\s*[-*]\s+\S/.test(line) && !citationLineFilename(line)
        ? [{ value: canonical(line), line: i + 1 }] : []);
}
function identity(value, scope) {
    const { subject, property } = anchors(value);
    return { scope: fingerprint(scope), subject: subject ? fingerprint(subject) : "", property };
}
function insert(db, source, revision, scope, value, line, status, prior) {
    const key = identity(value, scope);
    const digest = fingerprint(value);
    const version = fingerprint(JSON.stringify([source, revision, digest]));
    const id = prior?.fact_id ?? fingerprint(JSON.stringify([scope, digest, source, revision]));
    db.run(`INSERT INTO memory_facts(version_id,fact_id,source,revision,source_line,line_digest,
      scope_key,subject_key,property,status,replaces,effective_at,ended_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)
    ON CONFLICT(version_id) DO UPDATE SET status=excluded.status,ended_at=NULL,
      fact_id=CASE WHEN excluded.replaces IS NULL THEN memory_facts.fact_id ELSE excluded.fact_id END,
      replaces=excluded.replaces, source_line=excluded.source_line`, [version, id, source, revision, line, digest, key.scope, key.subject, key.property, status,
        prior?.version_id === version ? null : prior?.version_id ?? null, revision]);
}
function sourceScope(row) {
    return row.rawMemory.match(/^cwd: ([^\n]+)$/m)?.[1] ?? row.rawMemory.match(/^task_group: ([^\n]+)$/m)?.[1] ?? "";
}
export function publishedPreferences(idx, pending) {
    const byFile = {};
    for (const source of pending) {
        for (const { revision, line_digest } of idx.driver.all("SELECT revision,line_digest FROM memory_facts WHERE source=? AND status='active' ORDER BY source_line", [source])) {
            byFile[source] ??= { revision, digests: [] };
            byFile[source].digests.push(line_digest);
        }
    }
    return byFile;
}
/** A typed checkpoint can contain just the latest turn. Preserve earlier
 * accepted lines with verified per-source support for the comparison. */
export function carryPreferences(idx, key, row) {
    if (!row.rolloutSummary.startsWith("## User preferences\n"))
        return;
    const prior = idx.stageGet(key);
    if (!prior?.rolloutSummary.startsWith("## User preferences\n") || prior.status === "deleted" ||
        prior.sourceUpdatedAt >= row.sourceUpdatedAt || sourceScope(prior) !== sourceScope(row))
        return;
    const active = publishedPreferences(idx, [prior.artifactFilename])[prior.artifactFilename];
    if (!active)
        return;
    const incoming = new Set(assertions(row.rolloutSummary).map(f => f.value));
    const retain = assertions(prior.rolloutSummary).filter(f => active.digests.includes(fingerprint(f.value)));
    const combined = new Set([...retain.map(f => f.value), ...incoming]);
    if (!retain.length || combined.size > 8 || !row.rawMemory.includes("\nPreference signals:\n"))
        return;
    const body = [...combined].map(value => "- " + value).join("\n");
    const before = [...incoming].map(value => "- " + value).join("\n");
    if (!row.rawMemory.trimEnd().endsWith(before) || row.rolloutSummary.trimEnd() !== "## User preferences\n\n" + before)
        return;
    return { rolloutSummary: "## User preferences\n\n" + body, rawMemory: row.rawMemory.trimEnd().slice(0, -before.length) + body };
}
export function stageFacts(db, row, rebind = false) {
    const source = row.artifactFilename;
    if (!rebind)
        db.run("DELETE FROM memory_facts WHERE source=? AND status IN ('pending','disputed')", [source]);
    const scope = sourceScope(row);
    for (const { value, line } of assertions(row.rolloutSummary)) {
        if (db.get("SELECT 1 AS found FROM memory_facts WHERE source=? AND status='active' AND line_digest=?", [source, fingerprint(value)]))
            continue;
        const key = identity(value, scope);
        const match = row.rolloutSummary.startsWith("## User preferences\n") && key.subject && key.property &&
            /作废|取代|今后|以后|改用|改成|改为|废止|切回|不再|替换|\b(?:instead|replace|now|no longer|from now on)\b/i.test(value)
            ? db.all(`SELECT version_id,fact_id,source,line_digest FROM memory_facts
        WHERE status='active' AND scope_key=? AND subject_key=? AND property=? AND line_digest<>? AND effective_at<? LIMIT 2`, [key.scope, key.subject, key.property, fingerprint(value), row.sourceUpdatedAt]) : [];
        const prior = match.length === 1 ? match[0] : undefined;
        insert(db, source, row.sourceUpdatedAt, scope, value, line, prior ? "disputed" : "pending", prior);
    }
}
/** Reference original evidence by 1-based item and line in the durable,
 * sanitized checkpoint. Keep duplicates as separate support. A carried line
 * with no new utterance inherits support through its prior version. */
export function attachEvidence(idx, key, evidence) {
    if (!evidence?.items.length)
        return;
    const source = idx.stageGet(key);
    if (!source || !["user-preferences", "technical-observations"].includes(source.rolloutSlug))
        return;
    const refs = new Map(idx.driver.all(`SELECT version_id,line_digest FROM memory_facts
    WHERE source=? AND revision=? AND status IN ('pending','disputed')`, [source.artifactFilename, source.sourceUpdatedAt])
        .map(ref => [ref.line_digest, ref.version_id]));
    const technical = source.rolloutSlug === "technical-observations";
    for (const [i, item] of evidence.items.entries()) {
        if (!item.text || item.incomplete || (!technical && item.kind !== "user"))
            continue;
        for (const [n, line] of item.text.split("\n").entries()) {
            const label = technical ? "[" + item.kind + " #" + (i + 1) + (item.kind === "assistant" ? ", unverified" : "") + "] " : "";
            const version = refs.get(fingerprint(label + line.trim()));
            if (version)
                idx.driver.run("INSERT OR IGNORE INTO fact_evidence VALUES(?,?,?,?,?)", [version, evidence.contentHash, i + 1, n + 1, item.kind]);
        }
    }
}
/** Reconsider a previously superseded preference only inside a newer private
 * review of its own source. This never removes a forget tombstone. */
export function allowReconsideration(idx, retired, rows) {
    for (const row of rows) {
        const hidden = retired.get(row.artifactFilename);
        if (!hidden || row.status !== "pending" || row.rolloutSlug !== "user-preferences")
            continue;
        for (const { value } of assertions(row.rolloutSummary)) {
            const digest = fingerprint(value);
            if (!hidden.has(digest))
                continue;
            const last = idx.driver.get(`SELECT status FROM memory_facts WHERE source=? AND line_digest=?
        AND status IN ('superseded','forgotten') AND revision<? ORDER BY revision DESC LIMIT 1`, [row.artifactFilename, digest, row.sourceUpdatedAt]);
            if (last?.status === "superseded")
                hidden.delete(digest);
        }
    }
}
/** Only attributed, published versions are eligible for restoration of a
 * review decision. A new checkpoint of the same file gets a fresh review. */
export function reviewMasks(idx) {
    const result = new Map();
    const rows = idx.driver.all(`SELECT r.source,r.rejected FROM memory_reviews r
    JOIN stage1_outputs s ON s.artifact_filename=r.source AND s.source_updated_at=r.revision
    WHERE s.status='selected' AND r.rejected<>'[]'`);
    for (const row of rows)
        result.set(row.source, new Set(JSON.parse(row.rejected)));
    return result;
}
export function maskReview(masks, rel, content) {
    if (!masks.size)
        return content;
    const mask = (source, body) => {
        const rejected = masks.get(source);
        if (!rejected)
            return body;
        if (rejected.has("*"))
            return "[retired]\n";
        return body.split("\n").map(line => rejected.has(fingerprint(canonical(line))) ? "[retired]" : line).join("\n");
    };
    if (rel !== "raw_memories.md")
        return mask(rel.slice(prefix.length), content);
    return splitRawSections(content).map(({ name, text }) => {
        if (!name || !masks.has(name))
            return text;
        const offset = text.indexOf("\n\n") + 2;
        return text.slice(0, offset) + mask(name, text.slice(offset)).trimEnd() + (text.match(/\n+$/)?.[0] ?? "");
    }).join("");
}
function bookFacts(book) {
    const bySource = new Map();
    for (const group of parseMemoryGroups(book).groups) {
        for (const task of taskSections(group.text)) {
            for (const name of task.citations.length ? task.citations : group.citations) {
                const facts = bySource.get(name) ?? new Set();
                for (const { value } of assertions(task.body))
                    facts.add(value);
                bySource.set(name, facts);
            }
        }
    }
    return bySource;
}
/** Existing v12 stores have source revisions, audit receipts and the last
 * published book. Restore only exact support or an explicit skip for that
 * same revision. A legacy paraphrase is not evidence of a rejection. */
export function backfillFacts(idx, root) {
    const marker = "fact_ledger_version";
    if (idx.metaGet(marker))
        return;
    idx.withTransaction(() => {
        if (idx.metaGet(marker))
            return;
        const rows = idx.stageList();
        const decisions = new Map();
        if (rows.length) {
            for (const row of idx.driver.all("SELECT ns,detail FROM audit WHERE action='consolidate.review' ORDER BY rowid"))
                decisions.set(row.ns, row.detail);
        }
        let book = "";
        if (rows.some(row => row.status === "selected")) {
            try {
                book = readWorkspaceText(root, "MEMORY.md");
            }
            catch { /* Retain unverified legacy sources. */ }
        }
        const supported = bookFacts(book);
        for (const row of rows) {
            if (row.status !== "selected")
                continue;
            const name = row.artifactFilename;
            const decision = decisions.get(name);
            const skipped = decision === "skip " + row.sourceUpdatedAt && !supported.has(name);
            const exact = supported.get(name);
            const partial = exact && decision === "adopt " + row.sourceUpdatedAt && row.rolloutSummary.startsWith("## User preferences\n") &&
                assertions(row.rolloutSummary).some(f => exact.has(f.value));
            const denied = new Set(skipped ? ["*"] : []);
            const retired = new Set(JSON.parse(idx.metaGet("retired_lines:" + name) ?? "[]"));
            for (const { value, line } of assertions(row.rolloutSummary)) {
                const digest = fingerprint(value);
                const removed = retired.has(digest);
                if (!skipped && !removed && !exact?.has(value) && !partial)
                    continue;
                const omit = skipped || !exact?.has(value);
                if (omit && !removed && !skipped)
                    denied.add(digest);
                insert(idx.driver, name, row.sourceUpdatedAt, sourceScope(row), value, line, removed ? "superseded" : omit ? "rejected" : "active");
            }
            if (denied.size)
                idx.driver.run("INSERT OR IGNORE INTO memory_reviews VALUES(?,?,?)", [name, row.sourceUpdatedAt, JSON.stringify([...denied])]);
        }
        for (const row of rows)
            if (row.status === "pending")
                stageFacts(idx.driver, row);
        idx.metaSet(marker, "1");
    });
}
export function planFacts(idx, pending, skipped, links, before, after, notes) {
    const previous = bookFacts(before);
    const accepted = bookFacts(after);
    const rejected = new Map();
    const sources = [];
    for (const name of pending) {
        const row = idx.stageByArtifactFilename(name);
        if (!row)
            throw new Error("missing source for reviewed facts");
        sources.push(row);
        const disputed = idx.driver.all(`SELECT a.source,a.line_digest AS prior,d.line_digest AS candidate
      FROM memory_facts d JOIN memory_facts a ON a.version_id=d.replaces AND a.status='active'
      WHERE d.source=? AND d.revision=? AND d.status='disputed'`, [name, row.sourceUpdatedAt]);
        for (const conflict of disputed) {
            if (!links.some(l => l.current_file === name && l.previous_file === conflict.source &&
                fingerprint(canonical(l.previous_recap ?? l.previous_fact)) === conflict.prior &&
                fingerprint(canonical(l.current_fact)) === conflict.candidate)) {
                throw new Error("unresolved conflicting preference requires an explicit supersession");
            }
        }
        if (skipped.includes(name) && !accepted.has(name)) {
            rejected.set(name, new Set(["*"]));
        }
        else if (row.rolloutSummary.startsWith("## User preferences\n") || row.rolloutSlug === "technical-observations") {
            const omitted = assertions(row.rolloutSummary).filter(f => !accepted.get(name)?.has(f.value));
            if (omitted.length)
                rejected.set(name, new Set(omitted.map(f => fingerprint(f.value))));
        }
    }
    function project(workspace) {
        if (!rejected.size)
            return;
        for (const rel of ["raw_memories.md", ...Array.from(rejected.keys(), n => prefix + n)]) {
            const file = workspace[rel];
            if (file?.present)
                workspace[rel] = { present: true, content: maskReview(rejected, rel, file.content) };
        }
    }
    function commit() {
        const db = idx.driver;
        const ended = new Date().toISOString();
        const old = (source, text) => db.get("SELECT version_id,fact_id,source,line_digest FROM memory_facts WHERE source=? AND status='active' AND line_digest=?", [source, fingerprint(canonical(text))]);
        const predecessors = new Map();
        for (const link of links) {
            const prior = old(link.previous_file, link.previous_recap ?? link.previous_fact) ?? old(link.previous_file, link.previous_fact);
            if (prior) {
                db.run("UPDATE memory_facts SET status='superseded',ended_at=? WHERE fact_id=? AND status='active'", [ended, prior.fact_id]);
                predecessors.set(link.current_file + "\n" + canonical(link.current_fact), prior);
            }
        }
        if (notes.some(n => n.applied || n.kind !== "remember")) {
            for (const [name, values] of previous)
                for (const value of values) {
                    if (!accepted.get(name)?.has(value))
                        db.run("UPDATE memory_facts SET status='forgotten',ended_at=? WHERE source=? AND line_digest=? AND status='active'", [ended, name, fingerprint(value)]);
                }
        }
        for (const note of notes) {
            const source = "note:" + note.id;
            const prior = db.get("SELECT version_id,fact_id,source,line_digest FROM memory_facts WHERE source=? AND status='active'", [source]);
            db.run("UPDATE memory_facts SET status='superseded',ended_at=? WHERE source=? AND status='active'", [ended, source]);
            if (note.kind === "remember")
                insert(db, source, ended, "notes", note.content, 1, "active", prior);
        }
        for (const row of sources) {
            const name = row.artifactFilename;
            const mask = rejected.get(name) ?? new Set();
            const retained = new Map();
            for (const { value } of assertions(row.rolloutSummary)) {
                const ref = old(name, value);
                if (ref)
                    retained.set(value, ref);
            }
            db.run("UPDATE memory_facts SET status='expired',ended_at=? WHERE source=? AND status IN ('active','pending','disputed')", [ended, name]);
            for (const { value, line } of assertions(row.rolloutSummary)) {
                const denied = mask.has("*") || mask.has(fingerprint(value));
                if (!denied && !accepted.get(name)?.has(value))
                    continue;
                insert(db, name, row.sourceUpdatedAt, sourceScope(row), value, line, denied ? "rejected" : "active", predecessors.get(name + "\n" + value) ?? retained.get(value));
            }
            db.run("INSERT OR REPLACE INTO memory_reviews(source,revision,rejected) VALUES (?,?,?)", [name, row.sourceUpdatedAt, JSON.stringify([...mask])]);
        }
        // A second correction can arrive before the first is published. Rebind
        // its temporary quarantine to the now-current assertion in this commit.
        if (sources.some(row => row.rolloutSummary.startsWith("## User preferences\n"))) {
            const waiting = db.all(`SELECT artifact_filename AS artifactFilename,raw_memory AS rawMemory,
        rollout_summary AS rolloutSummary,source_updated_at AS sourceUpdatedAt FROM stage1_outputs
        WHERE status='pending' AND rollout_slug='user-preferences'`);
            for (const row of waiting)
                if (!pending.includes(row.artifactFilename))
                    stageFacts(db, row, true);
        }
    }
    return { project, commit };
}
/** A session that already received a static summary must recheck facts when
 * a correction arrives or a generation invalidates the old snapshot. */
export function factEpoch(root) {
    if (!existsSync(indexDb(root)))
        return "";
    let db;
    try {
        db = openDbSync(indexDb(root), true);
        const row = db.get(`SELECT
      coalesce((SELECT value FROM meta WHERE key='memory_invalidated_at'),'') ||
      coalesce((SELECT group_concat(version_id) FROM memory_facts WHERE status='disputed'),'') AS stamp`);
        return row?.stamp ?? "";
    }
    catch {
        return "unavailable";
    }
    finally {
        db?.close();
    }
}
/** Read one consistent view of source masks and unsupported exact copies.
 * A newly approved value can support the summary again, but it cannot
 * rehabilitate an old source. Disputed summaries are withheld as a whole. */
export function readFactMasks(root) {
    const path = indexDb(root);
    const pending = new Map();
    const rejected = new Map();
    const unsupported = new Set();
    const masks = { pending, rejected, unsupported };
    if (!existsSync(path))
        return masks;
    function add(target, source, digest) {
        const set = target.get(source) ?? new Set();
        set.add(digest);
        target.set(source, set);
        if (digest !== "*")
            unsupported.add(digest);
    }
    let db;
    try {
        db = openDbSync(path, true);
        db.run("BEGIN");
        for (const r of db.all(`SELECT a.source,a.line_digest FROM memory_facts d
      JOIN memory_facts a ON a.version_id=d.replaces AND a.status='active' WHERE d.status='disputed'`)) {
            add(pending, r.source, r.line_digest);
        }
        // A whole-source rejection stores only "*" in memory_reviews. Keep
        // its exact digests too, including after a new checkpoint of that file.
        // Expired candidates can be paraphrases accepted by a free-form writer.
        // Expiry alone is not an explicit withdrawal.
        for (const r of db.all(`SELECT DISTINCT f.source,f.line_digest FROM memory_facts f
      WHERE f.status IN ('superseded','forgotten','rejected')
      AND NOT EXISTS (SELECT 1 FROM memory_facts a WHERE a.source=f.source
        AND a.status='active' AND a.line_digest=f.line_digest)`)) {
            add(rejected, r.source, r.line_digest);
        }
        for (const r of db.all("SELECT source,rejected FROM memory_reviews WHERE rejected<>'[]'")) {
            for (const digest of JSON.parse(r.rejected))
                add(rejected, r.source, digest);
        }
        for (const r of db.all("SELECT key,value FROM meta WHERE key GLOB 'retired_lines:*'")) {
            const source = r.key.slice("retired_lines:".length);
            for (const digest of JSON.parse(r.value))
                add(rejected, source, digest);
        }
        // Probe only affected digests. One withdrawal should not require loading
        // every active fact in a mature store. Stay below SQLite parameter limits.
        const digests = [...unsupported];
        for (let offset = 0; offset < digests.length; offset += 512) {
            const batch = digests.slice(offset, offset + 512);
            const sql = `SELECT source,line_digest FROM memory_facts
        WHERE status='active' AND line_digest IN (${batch.map(() => "?").join(",")})`;
            for (const { source, line_digest } of db.all(sql, batch)) {
                const mask = rejected.get(source);
                if (!mask?.has("*") && !mask?.has(line_digest) && !pending.get(source)?.has(line_digest)) {
                    unsupported.delete(line_digest);
                }
            }
        }
        db.run("COMMIT");
    }
    catch (error) {
        if (!String(error).includes("no such table"))
            throw error;
    }
    finally {
        db?.close();
    }
    return masks;
}
