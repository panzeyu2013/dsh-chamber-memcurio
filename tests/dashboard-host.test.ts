import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { PreStepDecision } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { Index } from "../src/core/db.js";
import { indexDb } from "../src/core/paths.js";
import { redactSecrets } from "../src/core/sanitize.js";
import { writeWorkspaceText } from "../src/core/workspace.js";
import * as plugin from "../src/plugin/index.js";
import { UI_BOOT_GLOBAL } from "../src/plugin/ui-transport.js";
import type { Dashboard } from "../src/services/dashboard.js";
import { waitFor } from "./support/async.js";
import { createLiveSession, createTestHost, disposeTestHost } from "./support/host.js";
import { createTempRoots } from "./support/temp.js";

test("live DSH sessions keep their own workspace and summary latch on the dashboard", async () => {
  const temp = createTempRoots();
  const root = temp.root("board-host-");
  const { ctx, fibers } = await createTestHost();
  type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
  let handler: Handler | undefined;
  (ctx as unknown as { reflect: { provide(name: string, service: unknown): void } }).reflect.provide("webServer", {
    register(route: { handler: Handler }) {
      handler = route.handler;
      return () => { handler = undefined; };
    },
  });
  const server = createServer((req, res) => { if (handler) void handler(req, res); else res.writeHead(404).end(); });
  const detach: Array<() => void> = [];
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const create = async (name: string, directory: string) => {
      const cwd = join(root, directory);
      mkdirSync(cwd, { recursive: true });
      const live = await createLiveSession(ctx, name, { meta: { cwd } });
      detach.push(live.detach);
      return { session: live.session, cwd, directory, store: plugin.workspaceStoreRoot(root, cwd, "workspace") };
    };
    const a = await create("board-a", "alpha");
    const b = await create("board-b", "beta");
    const sibling = await create("board-c", "alpha");
    fibers.push(await ctx.plugin(plugin, { root, scope: "workspace", injectContext: true, provider: "test", model: "test" }));
    for (const { session } of [a, b, sibling]) await ctx.sessions.flush(session);
    await waitFor(() => !!handler);
    const rows: Array<{ name: string; value: { token: string; basePath: string } }> = [];
    (ctx as unknown as { emit(name: string, rows: unknown[]): void }).emit("webserver/index-inject", rows);
    const boot = rows.find(item => item.name === UI_BOOT_GLOBAL)?.value;
    if (!boot) throw new Error("missing instance boot payload");
    const read = async (session: string, view = "summary") => {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${boot.basePath}/dashboard?session=${session}&view=${view}`;
      const response = await fetch(url, { headers: { "x-memcurio-token": boot.token } });
      expect(response.status).toBe(200);
      return await response.json() as Dashboard;
    };
    // A random temp path can match the high-entropy secret filter. Use
    // stable markers so cross-workspace leaks are visible even in that case.
    for (const { store, directory } of [a, b]) {
      writeWorkspaceText(store, "MEMORY.md", `Handbook for ${directory}`);
      writeWorkspaceText(store, "memory_summary.md", `v1\n\n## User preferences\n\n- Rules for ${directory}\n`);
    }
    const before = await read(a.session.id);
    expect(before).toMatchObject({ scope: "workspace", workspace: redactSecrets(a.cwd).text, injectContext: true, injection: "absent" });
    expect(JSON.stringify(before.data)).toContain("Rules for alpha");
    expect(JSON.stringify(before)).not.toContain("Rules for beta");
    const second = await read(b.session.id);
    expect(second.workspace).toBe(redactSecrets(b.cwd).text);
    expect(JSON.stringify(second.data)).toContain("Rules for beta");
    expect(JSON.stringify(second)).not.toContain("Rules for alpha");
    expect((await read(sibling.session.id, "handbook")).data).toEqual((await read(a.session.id, "handbook")).data);
    expect(JSON.stringify((await read(sibling.session.id, "handbook")).data)).toContain("Handbook for alpha");
    const msg = createUserMessage({ content: [{ type: "text", text: "Hello" }], source: { kind: "user" } });
    const payload = { agent: { session: a.session, options: {} }, messages: [msg], turn: 1, step: 1,
      signal: new AbortController().signal } as never;
    const next = async (): Promise<PreStepDecision> => ({ kind: "enter", messages: [msg] });
    await ctx.waterfall({} as never, "agent/pre-step", payload, next);
    expect((await read(a.session.id)).injection).toBe("present");
    expect((await read(sibling.session.id)).injection).toBe("absent");
    const db = await Index.create(indexDb(a.store));
    try { db.metaSet("memory_invalidated_at", new Date().toISOString()); } finally { db.close(); }
    expect((await read(a.session.id)).injection).toBe("recheck");
    expect((await read(b.session.id)).injection).toBe("absent");
  } finally {
    for (const leave of detach) leave();
    await disposeTestHost(fibers);
    await new Promise<void>(resolve => server.close(() => resolve()));
    temp.cleanup();
  }
});
