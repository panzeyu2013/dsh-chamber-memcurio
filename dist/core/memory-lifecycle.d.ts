import { type SupersededFact } from "./supersession.js";
import type { AdHocNoteRow, Index } from "./db.js";
import type { GenerationFileSnapshot } from "./generation.js";
export declare const INVALIDATED_AT = "memory_invalidated_at";
/** A revision points to the authoritative file/row. The ledger contains
 * no copy of the text and retains only the latest transition per note. */
export interface NoteRevision {
    id: string;
    revision: string;
    supersedes: string[];
    appliedAt: string;
    invalidatedAt?: string;
    invalidatedBy?: string[];
}
export declare function noteRevision(idx: Index, id: string): NoteRevision | undefined;
/** The file stays on disk for audit. Editing it after a forget must not
 * allow that note ID to re-enter Phase 2. A fresh remember gets a new ID. */
export declare function invalidatedNoteIds(idx: Index): Set<string>;
type Retired = Map<string, Set<string>>;
export declare function retiredLines(idx: Index): Retired;
export declare function purgeRetiredLines(idx: Index, filename: string): void;
/** Mask exact retired statements only within their original cited rollout.
 * A matching statement from an independent rollout remains evidence. */
export declare function projectEvidence(retired: Retired, rel: string, content: string): string;
/** Scope an explicit correction to the previous handbook's removed bullets.
 * Never infer a semantic link from a similar word, title or embedding. */
export declare function planRevisions(idx: Index, notes: readonly AdHocNoteRow[], previous: string, next: string, links: readonly SupersededFact[], withdrawn: readonly {
    source: string;
    value: string;
}[]): {
    project: (workspace: Record<string, GenerationFileSnapshot>) => void;
    commit: () => void;
};
export {};
