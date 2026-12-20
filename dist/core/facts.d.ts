import type { Index, Stage1OutputRow, AdHocNoteRow } from "./db.js";
import type { EvidenceSnapshot } from "./extract.js";
import type { GenerationFileSnapshot } from "./generation.js";
import { type SupersededFact } from "./supersession.js";
import { type DbDriver } from "./sqlite.js";
export declare const FACT_SCHEMA = "\nCREATE TABLE IF NOT EXISTS memory_facts(\n  version_id TEXT PRIMARY KEY, fact_id TEXT NOT NULL, source TEXT NOT NULL,\n  revision TEXT NOT NULL, source_line INTEGER NOT NULL, line_digest TEXT NOT NULL,\n  scope_key TEXT NOT NULL, subject_key TEXT NOT NULL, property TEXT NOT NULL,\n  status TEXT NOT NULL CHECK(status IN ('pending','active','disputed','superseded','rejected','forgotten','expired')),\n  replaces TEXT, effective_at TEXT NOT NULL, ended_at TEXT\n);\nCREATE INDEX IF NOT EXISTS idx_fact_source ON memory_facts(source,status,line_digest);\nCREATE INDEX IF NOT EXISTS idx_fact_current ON memory_facts(status,scope_key,subject_key,property);\nCREATE INDEX IF NOT EXISTS idx_fact_identity ON memory_facts(fact_id,status);\nCREATE INDEX IF NOT EXISTS idx_fact_closed ON memory_facts(source,line_digest)\n  WHERE status IN ('superseded','forgotten','rejected');\nCREATE INDEX IF NOT EXISTS idx_fact_support ON memory_facts(line_digest,source) WHERE status='active';\nCREATE TABLE IF NOT EXISTS fact_evidence(\n  version_id TEXT NOT NULL, evidence_hash TEXT NOT NULL,\n  item INTEGER NOT NULL, line INTEGER NOT NULL, role TEXT NOT NULL,\n  PRIMARY KEY(version_id,evidence_hash,item,line)\n);\nCREATE TRIGGER IF NOT EXISTS fact_evidence_cleanup AFTER DELETE ON memory_facts\nBEGIN DELETE FROM fact_evidence WHERE version_id=OLD.version_id; END;\nCREATE TABLE IF NOT EXISTS memory_reviews(\n  source TEXT PRIMARY KEY, revision TEXT NOT NULL, rejected TEXT NOT NULL\n);\nCREATE INDEX IF NOT EXISTS idx_review_rejected ON memory_reviews(source) WHERE rejected<>'[]';\n";
type Source = Pick<Stage1OutputRow, "artifactFilename" | "rawMemory" | "rolloutSummary" | "sourceUpdatedAt">;
type Masks = Map<string, Set<string>>;
export type PublishedPreferences = Record<string, {
    revision: string;
    digests: string[];
}>;
export declare function publishedPreferences(idx: Index, pending: string[]): PublishedPreferences;
/** A typed checkpoint can contain just the latest turn. Preserve earlier
 * accepted lines with verified per-source support for the comparison. */
export declare function carryPreferences(idx: Index, key: string, row: Omit<Source, "artifactFilename">): {
    rolloutSummary: string;
    rawMemory: string;
} | undefined;
export declare function stageFacts(db: DbDriver, row: Source, rebind?: boolean): void;
/** Reference original evidence by 1-based item and line in the durable,
 * sanitized checkpoint. Keep duplicates as separate support. A carried line
 * with no new utterance inherits support through its prior version. */
export declare function attachEvidence(idx: Index, key: string, evidence?: EvidenceSnapshot): void;
/** Reconsider a previously superseded preference only inside a newer private
 * review of its own source. This never removes a forget tombstone. */
export declare function allowReconsideration(idx: Index, retired: Masks, rows: Stage1OutputRow[]): void;
/** Only attributed, published versions are eligible for restoration of a
 * review decision. A new checkpoint of the same file gets a fresh review. */
export declare function reviewMasks(idx: Index): Masks;
export declare function maskReview(masks: Masks, rel: string, content: string): string;
/** Existing v12 stores have source revisions, audit receipts and the last
 * published book. Restore only exact support or an explicit skip for that
 * same revision. A legacy paraphrase is not evidence of a rejection. */
export declare function backfillFacts(idx: Index, root: string): void;
export declare function planFacts(idx: Index, pending: string[], skipped: string[], links: SupersededFact[], before: string, after: string, notes: AdHocNoteRow[]): {
    project: (workspace: Record<string, GenerationFileSnapshot>) => void;
    commit: () => void;
};
/** A session that already received a static summary must recheck facts when
 * a correction arrives or a generation invalidates the old snapshot. */
export declare function factEpoch(root: string): string;
/** Read one consistent view of source masks and unsupported exact copies.
 * A newly approved value can support the summary again, but it cannot
 * rehabilitate an old source. Disputed summaries are withheld as a whole. */
export declare function readFactMasks(root: string): {
    pending: Masks;
    rejected: Masks;
    unsupported: Set<string>;
};
export {};
