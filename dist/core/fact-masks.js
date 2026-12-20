import { existsSync } from "node:fs";
import { indexDb } from "./paths.js";
import { openDbSync } from "./sqlite.js";
// Keep JSON as the compatible write format. Index the exact aliases that
// exist only in review/retirement receipts, including legacy paraphrases.
// Triggers also cover older writers, REPLACE (no implicit DELETE trigger),
// rollback and hard purge. No text is copied into the index.
function projection(table) {
    const meta = table === "meta";
    const key = (row) => meta ? `substr(${row}.key,length('retired_lines:')+1)` : `${row}.source`;
    const when = (row) => meta ? `${row}.key GLOB 'retired_lines:*'` : "1";
    const remove = (row) => `DELETE FROM fact_exclusions WHERE kind='${table}' AND source=${key(row)} AND ${when(row)};`;
    const column = meta ? "value" : "rejected";
    const entries = (row, from) => `INSERT INTO fact_exclusions(source,kind,line_digest)
    SELECT DISTINCT ${key(row)},'${table}',j.value FROM ${from}json_each(${row}.${column}) j WHERE ${when(row)};`;
    const replace = remove("NEW") + entries("NEW", "");
    return {
        triggers: `
      CREATE TRIGGER IF NOT EXISTS exclude_${table}_insert AFTER INSERT ON ${table} WHEN ${when("NEW")}
        BEGIN ${replace} END;
      CREATE TRIGGER IF NOT EXISTS exclude_${table}_update AFTER UPDATE ON ${table} WHEN ${when("OLD")} OR ${when("NEW")}
        BEGIN ${remove("OLD")} ${replace} END;
      CREATE TRIGGER IF NOT EXISTS exclude_${table}_delete AFTER DELETE ON ${table} WHEN ${when("OLD")}
        BEGIN ${remove("OLD")} END;`,
        rebuild: entries("r", `${table} r, `),
    };
}
const retired = projection("meta");
const reviews = projection("memory_reviews");
const MASK_SCHEMA = `
CREATE TABLE IF NOT EXISTS fact_exclusions(
  source TEXT NOT NULL, kind TEXT NOT NULL, line_digest TEXT NOT NULL,
  PRIMARY KEY(source,kind,line_digest)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_exclusion_digest ON fact_exclusions(line_digest,source);
CREATE INDEX IF NOT EXISTS idx_fact_closed_digest ON memory_facts(line_digest,source)
  WHERE status IN ('superseded','forgotten','rejected');
` + retired.triggers + reviews.triggers;
// A missing table or trigger invalidates the projection. Read the original
// receipts until a writer rebuilds it and reinstalls all six triggers.
export function exclusionsReady(db) {
    return db.get(`SELECT count(*) AS n FROM sqlite_master WHERE name IN (
    'fact_exclusions','idx_exclusion_digest','idx_fact_closed_digest',
    'exclude_meta_insert','exclude_meta_update','exclude_meta_delete',
    'exclude_memory_reviews_insert','exclude_memory_reviews_update','exclude_memory_reviews_delete')`)?.n === 9;
}
export function rebuildExclusions(db) {
    db.exec(MASK_SCHEMA);
    db.exec("DELETE FROM fact_exclusions;" + retired.rebuild + reviews.rebuild);
}
function add(target, source, digest) {
    const set = target.get(source) ?? new Set();
    set.add(digest);
    target.set(source, set);
}
function batches(keys, query) {
    const values = [...keys];
    for (let offset = 0; offset < values.length; offset += 400) {
        const batch = values.slice(offset, offset + 400);
        query(batch.map(() => "?").join(","), batch);
    }
}
const closed = `SELECT DISTINCT f.source,f.line_digest FROM memory_facts f
  WHERE f.status IN ('superseded','forgotten','rejected')
    AND NOT EXISTS (SELECT 1 FROM memory_facts a WHERE a.source=f.source
      AND a.status='active' AND a.line_digest=f.line_digest)`;
// A read-only process can open a v1 store before a writer migrates it.
function legacyMasks(db, rejected) {
    for (const r of db.all(closed))
        add(rejected, r.source, r.line_digest);
    for (const r of db.all("SELECT source,rejected FROM memory_reviews WHERE rejected<>'[]'")) {
        for (const digest of JSON.parse(r.rejected))
            add(rejected, r.source, digest);
    }
    for (const r of db.all("SELECT key,value FROM meta WHERE key GLOB 'retired_lines:*'")) {
        for (const digest of JSON.parse(r.value))
            add(rejected, r.key.slice("retired_lines:".length), digest);
    }
}
/** Read one SQLite snapshot. Match individual withdrawals by digest,
 * and whole-source rejections by name. Never enumerate a file's history.
 * A live copy can support the summary but cannot rehabilitate a withdrawn
 * source. Outstanding disputes still suppress the summary as a whole. */
export function readFactMasks(root, targets) {
    const path = indexDb(root);
    const pending = new Map();
    const rejected = new Map();
    const preferences = new Map();
    const unsupported = new Set();
    const masks = { pending, rejected, unsupported, preferences, hasWithdrawals: false };
    if (!existsSync(path))
        return masks;
    const db = openDbSync(path, true);
    try {
        db.run("BEGIN");
        // The operator's snapshot can preview a file-only store before its
        // first writable open. Never infer this state from a failed SQL query.
        if (!db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('meta','memory_facts') LIMIT 1"))
            return masks;
        const version = db.get("SELECT value FROM meta WHERE key='fact_ledger_version'")?.value;
        if (!version && !db.get("SELECT 1 FROM sqlite_master WHERE name='memory_facts'"))
            return masks;
        for (const r of db.all(`SELECT a.source,a.line_digest FROM memory_facts d
      JOIN memory_facts a ON a.version_id=d.replaces AND a.status='active' WHERE d.status='disputed'`)) {
            add(pending, r.source, r.line_digest);
        }
        const indexed = version === "2" && exclusionsReady(db);
        if (indexed) {
            masks.hasWithdrawals = !!db.get(`SELECT 1 WHERE EXISTS(SELECT 1 FROM fact_exclusions)
        OR EXISTS(SELECT 1 FROM memory_facts WHERE status IN ('superseded','forgotten','rejected'))`);
            if (masks.hasWithdrawals) {
                batches(targets.digests(), (slots, values) => {
                    const sql = `${closed} AND f.line_digest IN (${slots}) UNION ALL
            SELECT source,line_digest FROM fact_exclusions WHERE line_digest IN (${slots})`;
                    for (const r of db.all(sql, [...values, ...values]))
                        add(rejected, r.source, r.line_digest);
                });
                batches(targets.sources, (slots, values) => {
                    const sql = `SELECT source FROM fact_exclusions WHERE line_digest='*' AND source IN (${slots})`;
                    for (const r of db.all(sql, values))
                        add(rejected, r.source, "*");
                });
            }
        }
        else {
            legacyMasks(db, rejected);
            masks.hasWithdrawals = !!rejected.size;
        }
        for (const mask of [pending, rejected])
            for (const set of mask.values()) {
                for (const digest of set)
                    if (digest !== "*")
                        unsupported.add(digest);
            }
        batches(unsupported, (slots, values) => {
            const sql = "SELECT source,line_digest FROM memory_facts WHERE status='active' AND line_digest IN (" + slots + ")" +
                (indexed ? " AND NOT EXISTS (SELECT 1 FROM fact_exclusions e WHERE e.source=memory_facts.source AND e.line_digest='*')" : "");
            for (const { source, line_digest } of db.all(sql, values)) {
                const mask = rejected.get(source);
                if (!mask?.has("*") && !mask?.has(line_digest) && !pending.get(source)?.has(line_digest))
                    unsupported.delete(line_digest);
            }
        });
        if (targets.origins)
            batches(targets.sources, (slots, values) => {
                const sql = `SELECT a.source,a.line_digest FROM memory_facts a
        JOIN stage1_outputs s ON s.artifact_filename=a.source AND s.source_updated_at=a.revision
        WHERE a.status='active' AND s.status='selected' AND s.rollout_slug='user-preferences'
        AND EXISTS(SELECT 1 FROM fact_evidence e WHERE e.version_id=a.version_id AND e.role='user')
        AND a.source IN (${slots})`;
                for (const r of db.all(sql, values))
                    add(preferences, r.source, r.line_digest);
            });
        db.run("COMMIT");
    }
    finally {
        db.close();
    }
    return masks;
}
