import type { ExtractionJobRow, Index } from "./db.js";
import type { ExtractProvider, RolloutSnapshot } from "./extract.js";
export declare const RECEIPT_SCHEMA = "\nCREATE TABLE IF NOT EXISTS extraction_receipts(\n  job_id TEXT PRIMARY KEY,\n  identity TEXT NOT NULL,\n  staged_at TEXT,\n  depth INTEGER NOT NULL\n);\nCREATE TRIGGER IF NOT EXISTS extraction_receipts_cleanup AFTER DELETE ON extraction_jobs\nBEGIN DELETE FROM extraction_receipts WHERE job_id=OLD.job_id; END;\n";
interface Receipt {
    identity: string;
    staged_at: string | null;
    snapshot_json: string;
    depth: number;
}
export declare function previousReceipt(idx: Index, job: ExtractionJobRow): Receipt | undefined;
export declare function checkpointIdentity(p: ExtractProvider, s: RolloutSnapshot): string;
/** Only the last successful checkpoint in this same session epoch qualifies.
 * Keep the durable full snapshot for replay. After a verified no-op prefix,
 * send a rolling overlap and the new tail, with a full refresh every 8 calls.
 * Never replace a saved stage with a delta or infer a prefix after compaction. */
export declare function checkpointInput(p: ExtractProvider, s: RolloutSnapshot, prior?: Receipt): {
    input: RolloutSnapshot;
    depth: number;
    reused: boolean;
    stagedAt: string | null;
};
export {};
