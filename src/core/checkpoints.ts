import { createHash } from "node:crypto";
import type { ExtractionJobRow, Index } from "./db.js";
import type { ExtractProvider, RolloutSnapshot } from "./extract.js";

// No copy of the model response or user text. The queue owns retention and purge.
export const RECEIPT_SCHEMA = `
CREATE TABLE IF NOT EXISTS extraction_receipts(
  job_id TEXT PRIMARY KEY,
  identity TEXT NOT NULL,
  staged_at TEXT,
  depth INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS extraction_receipts_cleanup AFTER DELETE ON extraction_jobs
BEGIN DELETE FROM extraction_receipts WHERE job_id=OLD.job_id; END;
`;

interface Receipt { identity: string; staged_at: string | null; snapshot_json: string; depth: number }
export function previousReceipt(idx: Index, job: ExtractionJobRow) {
  return idx.driver.get<Receipt>(`SELECT r.*,j.snapshot_json FROM extraction_jobs j
    JOIN extraction_receipts r USING(job_id)
    WHERE j.host=? AND j.session_id=? AND j.provider=? AND j.source_event='idle'
    AND j.status='completed' AND j.created_at<=?
    ORDER BY j.created_at DESC,j.rowid DESC LIMIT 1`, [job.host, job.sessionId, job.provider, job.createdAt]);
}

export function checkpointIdentity(p: ExtractProvider, s: RolloutSnapshot) {
  return createHash("sha256").update(JSON.stringify([p.name,p.cacheIdentity,s.host,s.sessionId,s.workdir,s.startedAt])).digest("hex");
}

/** Only the last successful checkpoint in this same session epoch qualifies.
 * Keep the durable full snapshot for replay. After a verified no-op prefix,
 * send a rolling overlap and the new tail, with a full refresh every 8 calls.
 * Never replace a saved stage with a delta or infer a prefix after compaction. */
export function checkpointInput(p: ExtractProvider, s: RolloutSnapshot, prior?: Receipt) {
  const full = { input: s, depth: 0, reused: false, stagedAt: null as string | null };
  if (!prior || prior.identity !== checkpointIdentity(p,s)) return full;
  let prev: RolloutSnapshot;
  try { prev = JSON.parse(prior.snapshot_json) as RolloutSnapshot; } catch { return full; }
  const evidence = s.evidence;
  if (!evidence || !prev?.evidence || prev.endedAt > s.endedAt || prev.summary !== s.summary ||
      JSON.stringify([prev.tools,prev.files]) !== JSON.stringify([s.tools,s.files])) return full;
  if (s.sourceEvent === "session_end" && prev.messages === s.messages &&
      JSON.stringify(prev.evidence) === JSON.stringify(evidence)) {
    return { ...full, reused: true, stagedAt: prior.staged_at };
  }
  const length = prev.evidence.items?.length;
  if (!p.cacheIdentity || s.sourceEvent !== "idle" || prior.staged_at || prior.depth >= 7 ||
      !length || length < 6 || length >= evidence.items.length ||
      evidence.truncated || evidence.redacted || evidence.injectionDetected ||
      prev.evidence.truncated || prev.evidence.redacted || prev.evidence.injectionDetected ||
      JSON.stringify(prev.evidence.items) !== JSON.stringify(evidence.items.slice(0,length))) return full;
  const items = evidence.items.slice(length - 4);
  // This is a bounded context window; original complete items retain their provenance.
  const contentHash = createHash("sha256").update(JSON.stringify({schemaVersion:1,items})).digest("hex");
  return { ...full, depth: prior.depth + 1, input: { ...s, evidence: { ...evidence, items, contentHash } } };
}
