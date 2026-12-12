/**
 * Render-level regression net for the memory visibility components (G5/G6):
 * the header indicator with its injection popover, and one memory tool row.
 * Runs against jsdom with the real react-dom, so a createElement-level bug
 * (wrong prop, stale seat, broken toggle) fails here instead of in the GUI.
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";

import type { MemorySettingsFaceLike, MemorySettingsHook, MemoryToolBlockLike } from "../client/ui/contracts.js";
import { extractGuideSection, guideDetailOf, MemcurioGuideRow } from "../client/ui/guide-row.js";
import { apply } from "../client/entry.js";
import { UI_BOOT_GLOBAL } from "../client/ui/wire.js";
import { renderReadPathInstructions } from "../src/core/inject.js";
import type { MemoryHook } from "../client/ui/injection-indicator.js";
import { MemoryInjectionIndicator } from "../client/ui/injection-indicator.js";
import { createMemoryUiStore } from "../client/ui/model.js";
import { MEMORY_TOOL_NAMES, MemoryToolRow } from "../client/ui/tool-rows.js";
import type { UiSnapshot } from "../client/ui/wire.js";

import { eventCalls, waitFor } from "./support/async.js";
import { installDom, loadReact } from "./support/dom.js";

/* ------------------------------------------------------------------ DOM --- */

const testDom = installDom();
const win = testDom.window;
const { React, createRoot, act } = await loadReact();

afterEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
});
afterAll(() => {
  testDom.restore();
});

const t = (key: string, params?: Record<string, unknown>): string =>
  params === undefined ? key : `${key}:${JSON.stringify(params)}`;

/** The LIVE guide section and the facts the engine attaches to the row: both
 *  derive from the real renderer, so this fixture cannot go stale when the
 *  system-prompt guide changes (contract-only section: decision boundary,
 *  staleness, conditional memory_cite, explicit-ask write gate, user
 *  precedence; retrieval mechanics live in the tool descriptions). */
const GUIDE_TEXT = extractGuideSection(renderReadPathInstructions()) ?? "";
const GUIDE_FACTS = guideDetailOf(GUIDE_TEXT);

const SETTINGS: MemorySettingsFaceLike = { status: "ready", writable: true, value: { injectContext: true } };

/** Observable settings seat, as the renderer binds it from `hooks.settings`. */
function settingsHook(face: MemorySettingsFaceLike): MemorySettingsHook {
  return (selector) => selector(face);
}

const SNAPSHOT: UiSnapshot = {
  at: "2026-09-14T00:00:00.000Z",
  store: { id: "w1", root: "/tmp/store", isolated: false },
  injection: {
    staticSummary: "[memcurio] summary",
  },
  receipts: [
    { seq: 1, time: "2026-09-14T00:00:01.000Z", action: "adhoc.note", object: "dsh|s1", detail: "note saved", writePath: true, id: "r1" },
  ],
  settings: { injectBudgetTokens: 1500 },
};

function mount(): { container: HTMLElement; root: ReturnType<typeof createRoot> } {
  const container = document.getElementById("root");
  if (!container) throw new Error("no root container");
  return { container, root: createRoot(container) };
}

describe("system-prompt guide row", () => {
  test("renders the guide disclosure and expands the injected text", async () => {
    // The registered memory-tool set (guide-row.ts GUIDE_TOOL_NAMES).
    expect(GUIDE_FACTS.tools).toBe(7);
    const { container, root } = mount();
    await act(async () => {
      root.render(
        React.createElement(MemcurioGuideRow, {
          t,
          node: { data: { chars: GUIDE_FACTS.chars, tools: GUIDE_FACTS.tools, text: GUIDE_TEXT } },
        }),
      );
    });
    // Collapsed: the mark and the SHORT title only - the measured facts open
    // the body, so the closed row carries no numbers at all.
    expect(container.textContent).toBe("guideRowTitle");
    expect(container.textContent).not.toContain("guideRowDetail");
    expect(container.querySelector("[data-memcurio-guide-detail]")).toBeNull();
    expect(container.querySelector("[data-memcurio-guide-body]")).toBeNull();

    const button = container.querySelector("button");
    if (!button) throw new Error("no guide row button");
    await act(async () => {
      button.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    });
    // The body OPENS with the measured facts, then the injected guide text.
    const body = container.querySelector("[data-memcurio-guide-body]");
    expect(body).not.toBeNull();
    expect(body?.textContent?.startsWith(t("guideRowDetail", { chars: GUIDE_FACTS.chars, tools: GUIDE_FACTS.tools }))).toBe(true);
    // The guide now carries the tool-CALL rules only; the tool bodies belong
    // to their schemas, and the old inventory sentence is gone.
    expect(body?.textContent).toContain("call memory_cite once at the end");
    expect(body?.textContent).toContain("Relying on the injected summary alone needs no citation");
    expect(body?.textContent).toContain("Update memory ONLY when the user explicitly asks");
    expect(body?.textContent).toContain("never overrides an explicit user instruction about memory use");
    expect(body?.textContent).not.toContain("Reach it only through the memcurio tools");

    await act(async () => {
      root.unmount();
    });
  });

  test("renders nothing without a payload", async () => {
    const { container, root } = mount();
    await act(async () => {
      root.render(React.createElement(MemcurioGuideRow, { t, node: {} }));
    });
    expect(container.textContent).toBe("");
    await act(async () => {
      root.unmount();
    });
  });
});

// RESERVED status surface: docs/ui.md (v1.7 product instruction, 2026-09-16)
// records client/ui/injection-indicator.ts as deliberately UNREGISTERED in
// client/entry.ts — the switch/config live in the Settings panel and the
// header carries no memcurio surface. These tests prove the COMPONENT (the
// future M0/M1 workbench seat); they do not imply a shipped header entry.
describe("memory indicator (reserved, deliberately unregistered)", () => {
  test("opens the injection preview on click", async () => {
    const store = createMemoryUiStore();
    store.applySnapshot(SNAPSHOT);
    // The transport owns realtime; model a healthy stream so the entry shows
    // its active (not degraded) state.
    store.setRealtime("push");
    const useMemory: MemoryHook = (selector) => selector(store.getSnapshot());
    const { container, root } = mount();
    await act(async () => {
      root.render(
        React.createElement(MemoryInjectionIndicator, {
          t,
          useMemory,
          useSettings: settingsHook(SETTINGS),
          markSeen: () => store.markSeen(),
        }),
      );
    });
    expect(container.querySelector("button")?.getAttribute("data-state")).toBe("active");
    // A preview exists; the marker is a dot, never a hit count.
    expect(container.querySelector(".memcurio-indicator-count")?.textContent).toBe("•");

    const button = container.querySelector("button");
    if (!button) throw new Error("no indicator button");
    await act(async () => {
      button.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    });
    expect(container.textContent).toContain("panelInjection");
    expect(container.textContent).toContain("[memcurio] summary");

    await act(async () => {
      root.unmount();
    });
  });

  test("renders injection off as its own read-only state (the switch lives in Settings)", async () => {
    const store = createMemoryUiStore();
    store.setRealtime("push");
    const useMemory: MemoryHook = (selector) => selector(store.getSnapshot());
    const off: MemorySettingsFaceLike = { status: "ready", writable: true, value: { injectContext: false } };
    const { container, root } = mount();
    await act(async () => {
      root.render(
        React.createElement(MemoryInjectionIndicator, {
          t,
          useMemory,
          useSettings: settingsHook(off),
          markSeen: () => undefined,
        }),
      );
    });
    // Off is its own glyph state, never a healthy idle one.
    expect(container.querySelector(".memcurio-indicator")?.getAttribute("data-state")).toBe("disabled");
    const button = container.querySelector(".memcurio-indicator");
    await act(async () => {
      button?.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    });
    expect(container.textContent).toContain("panelInjectionOff");
    // The header is status-only: no switch, no write path.
    expect(container.querySelector(".memcurio-switch")).toBeNull();
    await act(async () => {
      root.unmount();
    });
  });

  test("keeps the preview as labelled history while injection is off", async () => {
    const store = createMemoryUiStore();
    store.applySnapshot(SNAPSHOT);
    // The first snapshot seeds the receipt baseline; the second one adds a
    // write, which raises the unread count the off state must hide.
    store.applySnapshot({
      ...SNAPSHOT,
      receipts: [
        { seq: 2, time: "2026-09-14T00:00:02.000Z", action: "adhoc.note", object: "dsh|s1", detail: "second note", writePath: true, id: "r2" },
        ...SNAPSHOT.receipts,
      ],
    });
    store.setRealtime("push");
    expect(store.getSnapshot().unread).toBe(1);
    const useMemory: MemoryHook = (selector) => selector(store.getSnapshot());
    let seen = 0;
    const off: MemorySettingsFaceLike = { status: "ready", writable: true, value: { injectContext: false } };
    const { container, root } = mount();
    await act(async () => {
      root.render(
        React.createElement(MemoryInjectionIndicator, {
          t,
          useMemory,
          useSettings: settingsHook(off),
          markSeen: () => {
            seen += 1;
          },
        }),
      );
    });
    expect(container.querySelector(".memcurio-indicator")?.getAttribute("data-state")).toBe("disabled");
    // Off hides both the hit count and the unread dot.
    expect(container.querySelector(".memcurio-indicator-count")).toBeNull();
    expect(container.querySelector(".memcurio-indicator-unread")).toBeNull();
    const button = container.querySelector(".memcurio-indicator");
    await act(async () => {
      button?.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    });
    expect(container.textContent).toContain("panelInjectionPaused");
    expect(seen).toBe(0);
    await act(async () => {
      root.unmount();
    });
  });
});

describe("memory tool row", () => {
  test("renders the tool name and argument summary, then expands the body", async () => {
    const { container, root } = mount();
    await act(async () => {
      root.render(
        React.createElement(MemoryToolRow, {
          t,
          toolName: "memory_remember",
          block: { argsRaw: JSON.stringify({ content: "note body" }) },
        }),
      );
    });
    expect(container.textContent).toContain("memory_remember");
    expect(container.textContent).toContain("note body");

    const head = container.querySelector(".memcurio-tool-head");
    if (!head) throw new Error("no tool head");
    await act(async () => {
      head.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    });
    expect(container.textContent).toContain("toolArguments");
    expect(container.textContent).toContain('"content"');

    await act(async () => {
      root.unmount();
    });
  });

  test("every state leads with the book mark, never a status dot", async () => {
    // The row's own mark is memcurio's book in running, ok, error and
    // interrupted settlements; the terminal state only colours it.
    const BOOK = "M5 6a3 3 0 0 1 3-3h11v18";
    const cases: readonly (readonly [string, MemoryToolBlockLike])[] = [
      ["running", { argsRaw: JSON.stringify({ query: "deployment" }) }],
      [
        "ok",
        {
          kind: "tool-result",
          isError: false,
          call: { argsRaw: JSON.stringify({ query: "deployment" }) },
          content: [{ type: "text", text: "[memcurio] a.md:3 hit" }],
        },
      ],
      [
        "error",
        {
          kind: "tool-result",
          isError: true,
          error: { name: "Error", code: "boom" },
          content: [{ type: "text", text: "tool exploded" }],
        },
      ],
      ["stopped", { kind: "tool-result", isError: true, error: { code: "interrupted" } }],
    ];
    for (const [state, block] of cases) {
      const { container, root } = mount();
      await act(async () => {
        root.render(React.createElement(MemoryToolRow, { t, toolName: "memory_search", block }));
      });
      const path = container.querySelector(".memcurio-tool-leading-state svg path")?.getAttribute("d") ?? "";
      expect(`${state}: book=${path.startsWith(BOOK)}`).toBe(`${state}: book=true`);
      expect(`${state}: dots=${container.querySelectorAll(".memcurio-tool-leading .memcurio-dot").length}`).toBe(
        `${state}: dots=0`,
      );
      expect(container.querySelector(".memcurio-tool-head")?.getAttribute("data-state")).toBe(state);
      await act(async () => {
        root.unmount();
      });
    }
  });
});
/* ------------------------------------- 3. entry session-switch rebind --- */

function mountEntry(options: { session?: "missing" | "throw" | "broken"; status?: number; token?: boolean } = {}) {
  const globals = globalThis as unknown as Record<string, unknown>;
  const originalFetch = globalThis.fetch;
  const originalBoot = globals[UI_BOOT_GLOBAL];
  const calls: string[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const streams: Array<ReadableStreamDefaultController<Uint8Array>> = [];
  let snapshot: UiSnapshot = { ...SNAPSHOT, receipts: [] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (options.status) return new Response(null, { status: options.status });
    if (url.includes("/snapshot")) return Response.json({ seq: calls.length, snapshot });
    signals.push(init?.signal ?? undefined);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { streams.push(controller); },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  if (options.token === false) delete globals[UI_BOOT_GLOBAL];
  else globals[UI_BOOT_GLOBAL] = { basePath: "/memcurio", token: "secret" };

  let current: string | undefined = "s1";
  const listeners = new Set<() => void>();
  const disposers: Array<() => void> = [];
  const tools = new Set<string>();
  const ctx = {
    effect(callback: () => (() => void) | undefined) {
      const dispose = callback();
      if (dispose) disposers.push(dispose);
      return () => undefined;
    },
    locale: { register: () => () => undefined, bind: () => (key: string) => key },
    configForms: {
      get: () => ({
        getSnapshot: () => ({ status: "unavailable", writable: false }),
        subscribe: () => () => undefined,
      }),
    },
    slots: {
      inject: (_key: string, callback: () => () => void) => callback(),
      register(spec: { name: string; key?: string }) {
        const key = spec.key;
        if (spec.name === "tool.call.toolview" && key) tools.add(key);
        return () => { if (key) tools.delete(key); };
      },
    },
    get uiSession() {
      if (options.session === "throw") throw new Error("session unavailable");
      if (options.session === "missing") return {};
      return {
        adapter: {
          current: {
            getSnapshot() {
              if (options.session === "broken") throw new Error("session unbound");
              return { key: current };
            },
            subscribe(listener: () => void) {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
          },
        },
      };
    },
  };
  const close = () => {
    try {
      for (const dispose of disposers.splice(0).reverse()) dispose();
      for (const controller of streams) {
        try { controller.close(); } catch { /* reader already cancelled */ }
      }
    } finally {
      globalThis.fetch = originalFetch;
      if (originalBoot === undefined) delete globals[UI_BOOT_GLOBAL];
      else globals[UI_BOOT_GLOBAL] = originalBoot;
    }
  };
  try {
    apply(ctx as never);
  } catch (error) {
    close();
    throw error;
  }
  return {
    calls, signals, listeners, tools, close,
    select(key: string | undefined) {
      current = key;
      for (const listener of listeners) listener();
    },
    snapshot(value: UiSnapshot) { snapshot = value; },
    send(index: number, seq: number, deltas: unknown[]) {
      const stream = streams[index];
      if (!stream) throw new Error("Stream not connected");
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ seq, deltas })}\n\n`));
    },
  };
}

describe("entry transport and lifetime", () => {
  test("switching sessions rebinds once and discards late events from the old stream", async () => {
    const entry = mountEntry();
    try {
      await waitFor(() => eventCalls(entry.calls).length === 1);
      expect(eventCalls(entry.calls)[0]).toContain("session=s1");
      entry.select("s1");
      entry.select("s2");
      await waitFor(() => eventCalls(entry.calls).length === 2);
      expect(eventCalls(entry.calls)[1]).toContain("session=s2");
      expect(entry.calls).toHaveLength(4);
      expect(entry.signals[0]?.aborted).toBe(true);
      entry.send(0, 8, [{ kind: "receipt", time: 2, action: "adhoc.note", detail: "old" }]);
      entry.send(1, 1, [{ kind: "inject-updated", staticText: "new", sessionId: "s2", duplicate: false }]);
      await waitFor(() => document.body.textContent?.includes("toastInjectedStatic") === true);
      expect(document.body.textContent).not.toContain("toastNote");
    } finally {
      entry.close();
    }
    expect(entry.signals[1]?.aborted).toBe(true);
    expect(entry.listeners.size).toBe(0);
    expect(document.querySelector(".memcurio-toasts")).toBeNull();
  });

  test("live injection, duplicate and reconnect snapshot produce one toast per change", async () => {
    const entry = mountEntry();
    try {
      await waitFor(() => eventCalls(entry.calls).length === 1);
      expect(document.querySelector(".memcurio-toast")).toBeNull();
      entry.snapshot(SNAPSHOT);
      const injection = { kind: "inject-updated", staticText: "note", sessionId: "s1", duplicate: false };
      entry.send(0, 2, [injection, injection, { kind: "snapshot-ready", sessionId: "s1" }]);
      await waitFor(() => document.querySelectorAll(".memcurio-toast").length === 2);
      expect(entry.calls.filter((url) => url.includes("/snapshot"))).toHaveLength(2);
      expect([...document.querySelectorAll(".memcurio-toast-text")].map((node) => node.textContent))
        .toEqual(["toastInjectedStatic", "toastNote"]);
    } finally {
      entry.close();
    }
  });

  test("a cached page without a boot token still registers and disposes every tool row", () => {
    const entry = mountEntry({ token: false });
    try {
      expect([...entry.tools]).toEqual([...MEMORY_TOOL_NAMES]);
      entry.select("s2");
      expect(entry.calls).toEqual([]);
    } finally {
      entry.close();
    }
    expect(entry.tools.size).toBe(0);
  });

  for (const session of ["missing", "throw", "broken"] as const) {
    test(`session adapter ${session} falls back to a sessionless stream`, async () => {
      const entry = mountEntry({ session });
      try {
        await waitFor(() => eventCalls(entry.calls).length === 1);
        expect(entry.calls.every((url) => !url.includes("session="))).toBe(true);
      } finally {
        entry.close();
      }
    });
  }

  test("host refusals during a switch log once and leave no retry after teardown", async () => {
    const debug = spyOn(console, "debug").mockImplementation(() => {});
    try {
      const entry = mountEntry({ status: 401 });
      try {
        await waitFor(() => debug.mock.calls.length === 1);
        entry.select("s2");
        await Bun.sleep(0);
        expect(entry.calls).toHaveLength(2);
        expect(eventCalls(entry.calls)).toHaveLength(0);
        expect(debug).toHaveBeenCalledTimes(1);
      } finally {
        entry.close();
      }
    } finally {
      debug.mockRestore();
    }
  });
});
