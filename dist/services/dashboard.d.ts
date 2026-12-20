export type DashboardQuery = {
    view: "handbook" | "summary" | "notes" | "sources" | "status";
    start: number;
} | {
    view: "document";
    start: number;
    path: string;
} | {
    view: "search";
    query: string;
};
export interface DashboardContext {
    sessionId: string;
    workspace: string;
    scope: "workspace" | "global";
    injectContext: boolean;
    /** A live context-window signal. An ended session has no such reading. */
    injection?: "present" | "recheck" | "absent";
}
export declare function dashboardQuery(params: URLSearchParams, encodedTarget?: string | string[]): DashboardQuery | undefined;
/** A bounded, session-bound alternative to the multi-store workbench dump.
 * Never send storage roots, candidate text, job payloads, or raw audit details. */
export declare function buildDashboard(root: string, context: DashboardContext, request: DashboardQuery, backend?: "lexical" | "fts5"): Promise<{
    workspace: string;
    at: string;
    recovering: boolean;
    readOnly: boolean;
    capacity: {
        bytes: number;
        softBytes: number;
        hardBytes: number;
        overSoft: boolean;
        overHard: boolean;
    };
    versions: Record<string, number>;
    oldestPendingAt: string | null;
    stage: {
        pending: number;
        selected: number;
        deleted: number;
    };
    notes: {
        remembers: number;
        total: number;
        pending: number;
        deferred: number;
    };
    queue: {
        pending: number;
        processing: number;
        blocked: number;
        dead: number;
    };
    consolidation: {
        blocked: boolean;
        last: string | undefined;
        failed: string | undefined;
        attempts: number;
        nextRetryAt: string | undefined;
        lastErrorKind: string | undefined;
        paused: boolean;
    };
    data: {
        kind: "status";
        events: {
            id: number;
            ts: string;
            action: string;
        }[];
        hits?: undefined;
        filtered?: undefined;
        truncated?: undefined;
        items?: undefined;
        next?: undefined;
        path?: undefined;
        content?: undefined;
    } | {
        kind: "unavailable";
        events?: undefined;
        hits?: undefined;
        filtered?: undefined;
        truncated?: undefined;
        items?: undefined;
        next?: undefined;
        path?: undefined;
        content?: undefined;
    } | {
        kind: "search";
        hits: {
            rel: string;
            line: number;
            content: string;
            preference: true | undefined;
            pending: boolean | undefined;
        }[];
        filtered: boolean;
        truncated: boolean;
        events?: undefined;
        items?: undefined;
        next?: undefined;
        path?: undefined;
        content?: undefined;
    } | {
        kind: "sources";
        items: {
            title: string;
            path: string;
            at: string;
            uses: number;
        }[];
        next: number | undefined;
        events?: undefined;
        hits?: undefined;
        filtered?: undefined;
        truncated?: undefined;
        path?: undefined;
        content?: undefined;
    } | {
        kind: "document";
        path: string;
        content: string;
        next: number | undefined;
        truncated: boolean;
        events?: undefined;
        hits?: undefined;
        filtered?: undefined;
        items?: undefined;
    };
    sessionId: string;
    scope: "workspace" | "global";
    injectContext: boolean;
    /** A live context-window signal. An ended session has no such reading. */
    injection?: "present" | "recheck" | "absent";
}>;
export type Dashboard = Awaited<ReturnType<typeof buildDashboard>>;
