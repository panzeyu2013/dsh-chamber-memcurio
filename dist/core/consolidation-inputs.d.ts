import type { AdHocNoteRow, Index } from "./db.js";
/** Usage influences retention, but reading an active row does not revise it. */
export declare function stageRevision(idx: Index): string;
/** Never enumerate archived note bodies into a model view. Newly arriving
 * notes are independent work. Check only the supplied revisions at commit. */
export declare function publishedInputs(root: string): Record<string, string>;
export declare function workspaceRevision(root: string, files?: Record<string, string>): string;
export declare function candidateInputs(published: Record<string, string>, artifacts: Record<string, string>, notes: readonly AdHocNoteRow[]): Record<string, string>;
/** Applies to every note the model could read, including unreported ones. */
export declare function notesCurrent(root: string, idx: Index, notes: readonly AdHocNoteRow[]): boolean;
export declare function settleNotes(idx: Index, notes: readonly AdHocNoteRow[]): void;
