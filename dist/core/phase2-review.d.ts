import type { Stage1OutputRow } from "./db.js";
/** Retained rows have already been reviewed. Bound the new rows by the
 * cost of reading every recap, independently of the size of raw_memories. */
export declare function reviewBatch(rows: Stage1OutputRow[], bytes: number): Stage1OutputRow[];
export interface PageReceipt {
    rel: string;
    start: number;
    end: number;
}
/** Match the complete renderer header, so a pasted filename in a body
 * cannot redirect a read receipt or change which facts get masked. */
export declare function splitRawSections(raw: string): {
    text: string;
    name: string | undefined;
}[];
export declare function rawSections(raw: string): Map<string, PageReceipt & {
    text: string;
}>;
/** Only full pages delivered in earlier model turns count. Never credit
 * truncated tool responses, a past-EOF offset, or a concurrent finish. */
export declare class Phase2Review {
    private readonly previousGroups;
    private readonly pages;
    private readonly evidence;
    constructor(workspace: Record<string, string>, pending: readonly string[]);
    record(page: PageReceipt): void;
    covers(range: PageReceipt): boolean;
    /** An unchanged citation is not evidence that a replacement was adopted. */
    finish(editedBook: string | undefined, skipped: unknown): string | undefined;
}
