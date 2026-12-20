import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { MemoryDashboardButton } from "../client/ui/dashboard.js";
import { loadDashboard, type Dashboard } from "../client/ui/dashboard-client.js";
import { invalidateUiBootPayload, UI_BOOT_GLOBAL } from "../client/ui/wire.js";
import { zh, type UiKey } from "../client/ui/locales.js";
import { installDom, loadReact } from "./support/dom.js";

const env = installDom();
const { React, createRoot, act } = await loadReact();
const originalFetch = globalThis.fetch;
const globals = globalThis as Record<string, unknown>;
const boot = globals[UI_BOOT_GLOBAL];
const t = (key: UiKey, params?: Record<string, unknown>) =>
  zh[key].replace(/\{(\w+)\}/g, (_, name) => String(params?.[name]));
const chamber = "/api/i/demo";
const doc = (content: string, path = "MEMORY.md") =>
  ({ kind: "document", path, content, truncated: false, next: undefined } as const);
const path = `rollout_summaries/rollout-${"c".repeat(24)}.md`;
const at = "2026-12-10T00:00:00.000Z";

function board(sessionId: string, data: Dashboard["data"]): Dashboard {
  return {
    sessionId, workspace: `/fixtures/${sessionId}`, scope: "workspace", injectContext: false, at,
    recovering: false, readOnly: false, versions: { active: 12, pending: 2, disputed: 1 },
    oldestPendingAt: at, stage: { pending: 1, selected: 2, deleted: 0 },
    notes: { pending: 0, total: 0, deferred: 0, remembers: 0 }, injection: "recheck",
    capacity: { bytes: 1024, softBytes: 8192, hardBytes: 16384, overHard: false, overSoft: false },
    queue: { pending: 2, processing: 1, blocked: 1, dead: 0 },
    consolidation: { blocked: false, paused: false, attempts: 0, last: at, nextRetryAt: undefined, failed: undefined, lastErrorKind: undefined },
    data,
  };
}

let root: ReturnType<typeof createRoot>;
let calls: URLSearchParams[];
let serve: (params: URLSearchParams, signal: AbortSignal) => Promise<Response>;
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div><button id="elsewhere" type="button">Other</button>';
  root = createRoot(document.getElementById("root") as HTMLElement);
  calls = [];
  globals[UI_BOOT_GLOBAL] = { token: "native" };
  serve = async params => {
    const id = params.get("session") ?? "";
    const data = (): Dashboard["data"] => {
      switch (params.get("view")) {
        case "status": return { kind: "status", events: [{ id: 1, ts: at, action: "extract.done" }] };
        case "summary": return doc("Summary", "memory_summary.md");
        case "sources": return { kind: "sources", items: [{ path, title: "user-preferences", at, uses: 4 }], next: undefined };
        case "document": return doc("Original user evidence", path);
        case "search": return { kind: "search", hits: [{ rel: path, line: 7, content: "A match", preference: true, pending: undefined }],
          truncated: false, filtered: false };
        default: return doc(`# Title\n- <img src=x> **plain text**\n- ${path}`);
      }
    };
    return Response.json(board(id, data()));
  };
  globals.fetch = async (target: string, init: RequestInit) => {
    const url = new URL(target, "http://localhost/");
    expect(url.pathname).toBe("/memcurio/dashboard");
    expect(new Headers(init.headers).get("x-memcurio-token")).toBe("native");
    expect(url.searchParams.has("q") || url.searchParams.has("path")).toBe(false);
    const targetHeader = new Headers(init.headers).get("x-memcurio-target");
    if (targetHeader) url.searchParams.set(url.searchParams.get("view") === "search" ? "q" : "path", decodeURIComponent(targetHeader));
    calls.push(url.searchParams);
    return serve(url.searchParams, init.signal as AbortSignal);
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  invalidateUiBootPayload(chamber);
  globalThis.fetch = originalFetch;
  if (boot === undefined) delete globals[UI_BOOT_GLOBAL];
  else globals[UI_BOOT_GLOBAL] = boot;
});
afterAll(() => env.restore());

async function render(sessionId = "s1") {
  await act(async () => root.render(React.createElement(MemoryDashboardButton, { t, sessionId })));
}
function button(label: string) {
  const found = Array.from(document.querySelectorAll("button")).find(el =>
    el.getAttribute("aria-label") === label || el.textContent?.startsWith(label));
  if (!found) throw new Error(`missing button ${label}`);
  return found;
}
const click = (label: string) => act(async () => button(label).click());
const content = () => document.querySelector('[role="dialog"]')?.textContent ?? "";

test("a lazy, read-only panel navigates safe Markdown, sources and live status, then closes with Escape", async () => {
  await render();
  expect(calls).toHaveLength(0);
  await click(zh.boardTitle);
  expect(content()).toContain("/fixtures/s1");
  expect(content()).toContain(zh.boardDisputeNote);
  expect(content()).toContain("<img src=x>");
  expect(document.querySelector("img")).toBeNull();
  await click(zh.boardDetail);
  expect(document.querySelector("pre")?.textContent).toContain("# Title");
  await click(zh.boardSummary);
  expect(content()).toContain("Summary");
  await click(zh.boardSources);
  await click(zh.boardPreferences);
  expect(content()).toContain("Original user evidence");
  await click(zh.boardBack);
  expect(content()).toContain(zh.boardRecaps);
  await click(zh.boardAttention);
  expect(content()).toContain(zh.boardBlockedHint);
  expect(content()).toContain(zh.boardOff);
  expect(content()).toContain(zh.boardRecheck);
  expect(content()).toContain("extract.done");
  await click(zh.boardRefresh);
  expect(calls.at(-1)?.get("view")).toBe("status");
  expect(calls.every(params => params.get("session") === "s1")).toBe(true);
  await act(async () => { document.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape" })); });
  expect(content()).toBe("");
  expect(document.activeElement).toBe(button(zh.boardTitle));
});

test("search submits explicitly, opens the matching line and respects a subsequent access denial", async () => {
  await render();
  await click(zh.boardTitle);
  const input = document.querySelector("input") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(env.window.HTMLInputElement.prototype, "value")?.set?.call(input, "  明确 & 条件  ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(calls).toHaveLength(1);
  await click(zh.boardSearch);
  expect(calls.at(-1)?.get("q")).toBe("明确 & 条件");
  await click("A match");
  expect(calls.at(-1)?.get("start")).toBe("7");
  expect(calls.at(-1)?.get("path")).toBe(path);
  expect(content()).toContain("Original user evidence");
  serve = async () => Response.json({ error: "memory-disabled" }, { status: 404 });
  await click(zh.boardRefresh);
  expect(content()).toContain(zh.boardDisabled);
  expect(content()).not.toContain("Original user evidence");
  await act(async () => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  expect(content()).toBe("");
});

test("switching conversations aborts the old read and rejects a late response or another session's snapshot", async () => {
  let finish!: (res: Response) => void;
  let signal!: AbortSignal;
  serve = async (_, requestSignal) => {
    signal = requestSignal;
    return new Promise(resolve => { finish = resolve; });
  };
  await render();
  await click(zh.boardTitle);
  await render("s2");
  expect(signal.aborted).toBe(true);
  expect(content()).toBe("");
  serve = async () => Response.json(board("s1", doc("foreign")));
  await click(zh.boardTitle);
  await act(async () => finish(Response.json(board("s1", doc("late")))));
  expect(content()).toContain(zh.boardError);
  expect(content()).not.toMatch(/late|foreign/);
  await render("");
  await click(zh.boardTitle);
  expect(content()).toContain(zh.boardUnknown);
  expect(calls).toHaveLength(2);
});

test("hidden documents stop reading, refresh on return and unmount cleanly", async () => {
  await render();
  await click(zh.boardTitle);
  const hidden = async (value: boolean) => act(async () => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    await hidden(true);
    expect(calls).toHaveLength(1);
    await hidden(false);
    expect(calls).toHaveLength(2);
    await click(zh.boardClose);
    await hidden(false);
    expect(calls).toHaveLength(2);
  } finally { Reflect.deleteProperty(document, "hidden"); }
});

test("Chamber uses its own prefix and boot token, refreshing it once after a restart", async () => {
  let attempt = 0;
  const tokens: string[] = [];
  globals.fetch = async (url: string, init: RequestInit) => {
    if (url === chamber + "/") {
      attempt++;
      return new Response(`<script>globalThis["__MEMCURIO_UI__"] = {"token":"instance-${attempt}"}</script>`);
    }
    expect(url.startsWith(chamber + "/memcurio/dashboard?")).toBe(true);
    tokens.push(new Headers(init.headers).get("x-memcurio-token") ?? "");
    return attempt === 1 ? new Response(null, { status: 403 }) : Response.json(board("s1", doc("OK")));
  };
  const result = await loadDashboard("s1", chamber, { view: "handbook", start: 1 }, new AbortController().signal);
  expect(result.data).toMatchObject({ content: "OK" });
  expect(tokens).toEqual(["instance-1", "instance-2"]);
});
