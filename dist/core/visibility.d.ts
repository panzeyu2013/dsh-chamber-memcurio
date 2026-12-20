/** Keep original line numbers. Retention pins never promote obsolete facts.
 * A citation shared with any live group is still valid evidence. */
export declare function memoryVisibility(root: string): {
    classify: (rel: string, line: number, text: string) => "live" | "history" | "audit" | "hidden";
    filter: (rel: string, content: string, start?: number, includeHistory?: boolean) => string;
    uncitedRecap: (rel: string) => boolean;
    disputed: boolean;
};
