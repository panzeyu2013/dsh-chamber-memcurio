import type { ConsolidateInput } from "./consolidate.js";
import type { ToolSpec } from "./channel.js";
import type { RolloutSnapshot } from "./extract.js";
import { type SupersededFact } from "./supersession.js";
export declare const NATIVE_CALL_REMINDER = "Plain text has no effect. Invoke exactly one function using the tool calling interface. Supply both name and arguments, using {} for a function with no parameters. Do not print its name as text.";
export declare const SAVE_PREFERENCES: ToolSpec;
export declare const PREFERENCE_EXTRACTION: string;
/** Only direct, intact user statements qualify for verbatim extraction. Never
 * select a fragment from a truncated message or quote tool output as a rule. */
export declare function preferenceLines(snapshot: RolloutSnapshot): string[] | undefined;
/** In a dialogue, expose only original, self-contained user statements as
 * selectable references. Replies, pasted snippets and tool output never
 * receive line numbers. Keep the full technical path for non-preferences. */
export declare function dialoguePreferences(snapshot: RolloutSnapshot): string[] | undefined;
export declare function eligiblePreferences(lines: readonly string[]): number[];
export declare function preferenceFields(args: unknown, lines: readonly string[], cwd: string): {
    rollout_slug: string;
    rollout_summary: string;
    raw_memory: string;
} | undefined;
export interface PreferencePlan {
    book: string;
    skipped: string[];
    links: SupersededFact[];
}
/** A bounded alternative to retyping a handbook and several random file IDs.
 * Only accept a lossless reconstruction from the actual cited sources. Any
 * other edit of the managed group or incomplete source takes the full writer path. */
export declare function preferenceReview(input: ConsolidateInput, diff: string): {
    tools: ToolSpec[];
    system: string;
    question: string;
    pages: {
        rel: string;
        start: number;
        end: number;
    }[];
    apply: (actions: unknown) => PreferencePlan | string;
    preview: (plan: PreferencePlan) => string;
} | undefined;
