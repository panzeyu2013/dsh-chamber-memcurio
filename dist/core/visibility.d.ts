/** Keep original line numbers. Retention pins never promote obsolete facts.
 * A citation shared with any live group is still valid evidence. */
export declare function memoryVisibility(root: string): {
    visible: (rel: string, line: number, text: string) => boolean;
    historical: (rel: string, line: number) => boolean;
    filter: (rel: string, content: string, start?: number) => string;
    disputed: boolean;
};
