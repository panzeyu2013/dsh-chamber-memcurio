import type { Dashboard, DashboardQuery } from "../../src/services/dashboard.js";
import { fetchUiBootPayload, invalidateUiBootPayload, readBootConfig, resolveUiBasePath } from "./wire.js";

export type { Dashboard, DashboardQuery };
export type DashboardProblem = "boardOffline" | "boardDisabled" | "boardUnknown" | "boardError";

export class DashboardError extends Error {
  constructor(readonly problem: DashboardProblem) {
    super(problem);
  }
}

function validDashboard(value: unknown, sessionId: string): value is Dashboard {
  if (!value || typeof value !== "object") return false;
  const row = value as Dashboard;
  if (row.sessionId !== sessionId || typeof row.workspace !== "string" || typeof row.at !== "string" ||
      (row.scope !== "workspace" && row.scope !== "global") || typeof row.injectContext !== "boolean" ||
      typeof row.recovering !== "boolean" || typeof row.readOnly !== "boolean" ||
      !row.versions || !row.queue || !row.stage || !row.notes || !row.capacity || !row.consolidation ||
      ![row.versions, row.queue, row.stage, row.notes].every(group => typeof group === "object" &&
        Object.values(group).every(n => Number.isSafeInteger(n) && n >= 0)) ||
      ![row.capacity.bytes, row.capacity.softBytes, row.capacity.hardBytes, row.consolidation.attempts].every(Number.isFinite)) return false;
  const data = row.data;
  switch (data?.kind) {
    case "document": return typeof data.content === "string" && typeof data.path === "string";
    case "sources": return Array.isArray(data.items) && data.items.every(item =>
      typeof item?.path === "string" && typeof item.title === "string" && typeof item.at === "string" && Number.isFinite(item.uses));
    case "search": return Array.isArray(data.hits) && data.hits.every(hit =>
      typeof hit?.content === "string" && typeof hit.rel === "string" && Number.isSafeInteger(hit.line) && hit.line > 0);
    case "status": return Array.isArray(data.events) && data.events.every(event =>
      typeof event?.action === "string" && typeof event.ts === "string" && Number.isSafeInteger(event.id));
    case "unavailable": return true;
    default: return false;
  }
}

/** The renderer's session ID is authoritative, even in a split view. Chamber
 * entries must use the token from their own instance, never the shell's. */
export async function loadDashboard(
  sessionId: string, chamber: string | undefined, request: DashboardQuery, signal: AbortSignal,
): Promise<Dashboard> {
  if (!sessionId) throw new DashboardError("boardUnknown");
  const params = new URLSearchParams({ session: sessionId, view: request.view });
  if (request.view !== "search") params.set("start", String(request.start));
  // Queries and note filenames can both contain user text. Keep them out
  // of request URLs (including ordinary access logs and error messages).
  const target = request.view === "search" ? request.query : request.view === "document" ? request.path : undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const boot = chamber ? await fetchUiBootPayload(chamber) : readBootConfig();
    signal.throwIfAborted();
    if (!boot?.token) throw new DashboardError("boardOffline");
    const base = resolveUiBasePath(boot.basePath, chamber);
    const response = await fetch(`${base}/dashboard?${params}`, {
      signal, cache: "no-store", credentials: "same-origin", redirect: "error",
      headers: { accept: "application/json", "x-memcurio-token": boot.token,
        ...(target ? { "x-memcurio-target": encodeURIComponent(target) } : {}) },
    });
    if (response.status === 401 || response.status === 403) {
      if (!chamber) throw new DashboardError("boardOffline");
      invalidateUiBootPayload(chamber);
      continue;
    }
    if (response.status === 404) {
      const error = (await response.json().catch(() => null))?.error;
      if (error === "memory-disabled") throw new DashboardError("boardDisabled");
      if (error === "unknown-session") throw new DashboardError("boardUnknown");
      throw new DashboardError("boardOffline");
    }
    if (!response.ok) throw new DashboardError("boardError");
    const body: unknown = await response.json();
    if (!validDashboard(body, sessionId)) throw new DashboardError("boardError");
    return body;
  }
  throw new DashboardError("boardOffline");
}
