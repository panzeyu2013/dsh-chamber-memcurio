import type { PublishedPreferences } from "./facts.js";
import { type Phase2Review } from "./phase2-review.js";
/** The model owns the semantic decision. Only exact, attributed lines may
 * be retired. Distinct paraphrases require distinct supporting quotations. */
export interface SupersededFact {
    previous_file: string;
    previous_fact: string;
    previous_recap?: string;
    previous_raw?: string;
    current_file: string;
    current_fact: string;
}
export declare const supersededFactsSchema: {
    type: string;
    maxItems: number;
    description: string;
    items: {
        type: string;
        properties: {
            previous_file: {
                type: string;
            };
            previous_fact: {
                type: string;
                description: string;
            };
            previous_recap: {
                type: string;
                description: string;
            };
            previous_raw: {
                type: string;
                description: string;
            };
            current_file: {
                type: string;
            };
            current_fact: {
                type: string;
                description: string;
            };
        };
        required: string[];
        additionalProperties: boolean;
    };
};
export declare function canonical(line: string): string;
export declare function durableAssertion(value: unknown): value is string;
interface ReviewInput {
    workspace: Record<string, string>;
    sourceTimes?: Record<string, string>;
    priorPreferences?: PublishedPreferences;
    pendingRollouts?: string[];
}
/** Check twice: in the native tool (so the model can retry) and against the
 * actual validated edits and unredacted inputs before publishing. */
export declare function checkSupersessions(proposed: unknown, input: ReviewInput, next: string, skipped: unknown, review?: Phase2Review): SupersededFact[] | string;
export {};
