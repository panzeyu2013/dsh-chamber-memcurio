export declare function fingerprint(text: string): string;
export declare function anchors(text: string): {
    subject: string;
    property: string;
};
export declare function signalsRevision(text: string): boolean;
/** A marked correction with a known entity and attribute must be resolved
 * explicitly. Use this only as a guard; it is never a proof of replacement. */
export declare function correctionTarget(before: string, after: string): boolean;
export declare function incompatible(a: string, b: string, strict?: boolean): boolean;
export declare function taskSections(text: string): {
    body: string;
    first: number;
    last: number;
    citations: string[];
}[];
/** A task's explicit citations take precedence over the coarse group range.
 * Never guess a mapping for text outside a task or a legacy shared paragraph. */
export declare function removeUnsupported(book: string, removed: Set<string>, sources: Map<string, Set<string>>): string;
