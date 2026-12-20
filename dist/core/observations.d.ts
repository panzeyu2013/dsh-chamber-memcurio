import type { ToolSpec } from "./channel.js";
import type { RolloutSnapshot } from "./extract.js";
/** Short technical exchanges can be quoted without regenerating two documents.
 * Assistant reports are leads to recheck, never verified user instructions. */
export declare function observationReview(snapshot: RolloutSnapshot): {
    tool: ToolSpec;
    system: string;
    quotes: {
        id: number;
        role: import("./extract.js").EvidenceKind;
        text: string;
    }[];
    fields: (args: unknown) => {
        rollout_slug: string;
        rollout_summary: string;
        raw_memory: string;
    } | undefined;
} | undefined;
