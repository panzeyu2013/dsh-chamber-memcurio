import type { IntegrationReadResult, IntegrationSearchResult } from "../api.js";
export declare class TurnEvidence {
    private readonly seen;
    private searched;
    private repeated;
    search(result: IntegrationSearchResult): IntegrationSearchResult | {
        noNewEvidence: boolean;
        hits: Array<import("../core/search.js").MemoryHit & {
            exactTerms?: string;
        }>;
        blocked: number;
        disputed?: boolean;
        truncated?: boolean;
        degraded?: boolean;
        reason?: string;
    };
    read(result: IntegrationReadResult): IntegrationReadResult | {
        noNewEvidence: boolean;
        path: string;
        startLineNumber: number;
        content: string;
        truncated: boolean;
        nextLineOffset?: number;
        blocked?: boolean;
        degraded?: boolean;
        scanCapped?: boolean;
        reason?: string;
    };
}
