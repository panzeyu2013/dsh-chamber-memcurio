export declare function queryReferences(query: string): Set<string>;
export declare function matchesReference(text: string, refs: ReadonlySet<string>): boolean;
interface Evidence {
    text: string;
    score: number;
    archived: boolean;
    pending: boolean;
    referenced: boolean;
    matchedTerms: number;
    distinctScore: number;
}
/** Inferences affect only ranking for this query. A historical lookup can
 * still retrieve the original report and no inference mutates the store. */
export declare function rankEvidence<T extends Evidence>(groups: Iterable<T>, query: string, terms: readonly string[], words: readonly string[]): T[];
export {};
