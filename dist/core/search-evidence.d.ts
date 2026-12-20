export declare function queryReferences(query: string): Set<string>;
export declare function matchesReference(text: string, refs: ReadonlySet<string>): boolean;
interface Evidence {
    text: string;
    primary: {
        rel: string;
    };
    score: number;
    archived: boolean;
    uncitedRecap: boolean;
    pending: boolean;
    referenced: boolean;
    matches: ReadonlyMap<string, number>;
    distinctScore: number;
}
/** Inferences affect only ranking for this query. A historical lookup can
 * still retrieve the original report and no inference mutates the store. */
export declare function rankEvidence<T extends Evidence>(groups: Iterable<T>, query: string, terms: readonly string[], words: readonly string[]): T[];
/** Lexical tie-breaker for the model, calculated on the visible excerpt.
 * Keep compound identifiers intact. CJK phrases can occur without spaces.
 * This is not a confidence score and never excludes a semantic alternative. */
export declare function exactTermCoverage(query: string, excerpt: string): string | undefined;
export {};
