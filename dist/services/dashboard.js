import { safeNoteText } from "../core/adhoc.js";
import { Index } from "../core/db.js";
import { indexDb } from "../core/paths.js";
import { readMemory } from "../core/read.js";
import { searchMemory } from "../core/search.js";
import { redactSecrets } from "../core/sanitize.js";
import { probeStoreAccess, statusFromIndex } from "./memory.js";
import { isWritePathAction } from "./write-path.js";
const RECAP = /^rollout_summaries\/rollout-[a-f0-9]{24}\.md$/;
const NOTE = /^extensions\/ad_hoc\/notes\/[a-zA-Z0-9_-]+\.md$/;
const PAGE = 24;
export function dashboardQuery(params, encodedTarget) {
    const view = params.get("view") ?? "handbook";
    const start = Number(params.get("start") ?? "1");
    if (!Number.isSafeInteger(start) || start < 1 || start > 10_000_000)
        return;
    if (params.has("q") || params.has("path") || params.getAll("view").length > 1 || params.getAll("start").length > 1)
        return;
    let target = "";
    if (encodedTarget !== undefined) {
        if (typeof encodedTarget !== "string" || encodedTarget.length > 2048)
            return;
        try {
            target = decodeURIComponent(encodedTarget);
        }
        catch {
            return;
        }
    }
    if (view === "search") {
        const query = target.trim();
        return query.length >= 2 && query.length <= 160 ? { view, query } : undefined;
    }
    if (view === "document") {
        if (RECAP.test(target) || NOTE.test(target))
            return { view, path: target, start };
        return;
    }
    if (encodedTarget !== undefined)
        return;
    if (view === "handbook" || view === "summary" || view === "sources" || view === "notes" || view === "status") {
        return { view, start };
    }
}
function visibleSource(index, path) {
    if (NOTE.test(path)) {
        return !!index.driver.get("SELECT 1 FROM ad_hoc_notes WHERE kind='remember' AND applied=0 AND revoked_at IS NULL AND filename=?", [path.slice("extensions/ad_hoc/notes/".length)]);
    }
    return RECAP.test(path) && !!index.driver.get("SELECT 1 FROM stage1_outputs WHERE status='selected' AND artifact_filename=?", [path.slice("rollout_summaries/".length)]);
}
async function page(root, index, request, backend) {
    if (request.view === "status") {
        // Activity is metadata only. Audit details can contain withdrawn content.
        const events = index.rawAll("SELECT rowid AS id,ts,action FROM audit WHERE action IS NOT NULL ORDER BY rowid DESC LIMIT 120").filter(row => isWritePathAction(row.action) || /failed|blocked|exhausted/.test(row.action)).slice(0, 12);
        return { kind: "status", events };
    }
    if (request.view === "search") {
        const result = await searchMemory(root, request.query, 21, { backend, index, trackUsage: false });
        if (result.degraded)
            return { kind: "unavailable" };
        const hits = result.hits
            .filter(hit => hit.rel === "MEMORY.md" || hit.rel === "memory_summary.md" || visibleSource(index, hit.rel))
            .map(({ rel, line, content, preference, pending }) => ({
            rel, line, content: content.length > 500 ? content.slice(0, 500) + "…" : content, preference, pending,
        }));
        return { kind: "search", hits: hits.slice(0, 20), filtered: result.blocked > 0,
            truncated: !!result.truncated || result.hits.length > 20 };
    }
    if (request.view === "sources" || request.view === "notes") {
        const notes = request.view === "notes";
        const rows = index.rawAll(notes
            ? `SELECT 'extensions/ad_hoc/notes/' || filename AS path,filename AS title,created_at AS at,0 AS uses
        FROM ad_hoc_notes WHERE kind='remember' AND applied=0 AND revoked_at IS NULL
        ORDER BY created_at DESC,filename LIMIT ? OFFSET ?`
            : `SELECT 'rollout_summaries/' || artifact_filename AS path,rollout_slug AS title,
          source_updated_at AS at,usage_count AS uses FROM stage1_outputs WHERE status='selected'
        ORDER BY source_updated_at DESC,artifact_filename LIMIT ? OFFSET ?`, [PAGE + 1, request.start - 1]);
        const items = rows.slice(0, PAGE).filter(row => (notes ? NOTE : RECAP).test(row.path)).flatMap(row => {
            const title = notes ? safeNoteText(root, row.title) : redactSecrets(row.title).text;
            return title ? [{ ...row, title: title.length > 80 ? title.slice(0, 80) + "…" : title }] : [];
        });
        return { kind: "sources", items, next: rows.length > PAGE ? request.start + PAGE : undefined };
    }
    const path = request.view === "document" ? request.path :
        request.view === "handbook" ? "MEMORY.md" : "memory_summary.md";
    if (request.view === "document" && !visibleSource(index, path)) {
        return { kind: "unavailable" };
    }
    try {
        // readMemory checks the file chain, active note eligibility, withdrawals,
        // recovery and injection safety. Browsing must not influence retention.
        const result = await readMemory(root, {
            path, lineOffset: request.start, maxLines: 140, maxTokens: 6000, includeHistory: false, trackUsage: false,
        });
        if (result.blocked || result.degraded)
            return { kind: "unavailable" };
        const next = result.nextLineOffset;
        return { kind: "document", path, content: result.content,
            next: next && next > request.start ? next : undefined, truncated: result.truncated };
    }
    catch (error) {
        if (request.view !== "document" && error instanceof Error && error.message.startsWith("memory path not found:")) {
            return { kind: "document", path, content: "", next: undefined, truncated: false };
        }
        return { kind: "unavailable" };
    }
}
/** A bounded, session-bound alternative to the multi-store workbench dump.
 * Never send storage roots, candidate text, job payloads, or raw audit details. */
export async function buildDashboard(root, context, request, backend = "lexical") {
    const access = probeStoreAccess(root);
    if (access.degraded || !access.readable)
        throw new Error("Memory store unavailable");
    const index = await Index.create(indexDb(root));
    try {
        const { status, automatic } = statusFromIndex(root, access, index);
        const { bytes, softBytes, hardBytes, overSoft, overHard } = status.capacity;
        const recovering = status.recovery.degraded;
        const data = recovering && request.view !== "status" ? { kind: "unavailable" } : await page(root, index, request, backend);
        const remembers = index.driver.get("SELECT count(*) AS n FROM ad_hoc_notes WHERE kind='remember' AND applied=0 AND revoked_at IS NULL")?.n ?? 0;
        return {
            ...context, workspace: redactSecrets(context.workspace).text, at: new Date().toISOString(),
            recovering, readOnly: access.readOnly, capacity: { bytes, softBytes, hardBytes, overSoft, overHard },
            versions: status.facts?.versions ?? {}, oldestPendingAt: status.facts?.oldestPendingAt ?? null,
            stage: status.stage1, notes: { ...status.notes, remembers }, queue: status.extraction,
            consolidation: { ...automatic, blocked: status.consolidation.blocked },
            data,
        };
    }
    finally {
        index.close();
    }
}
