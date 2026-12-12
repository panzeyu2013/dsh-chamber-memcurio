import { Context } from "@deepseek-ai/cordis";
import type { Fiber } from "@deepseek-ai/cordis";
import type { ToolCallId } from "@deepseek-ai/dsh-llm";
import LlmRuntime from "@deepseek-ai/dsh-llm";
import { SessionId, type SessionHeaderMeta } from "@deepseek-ai/dsh-session";
import type { SessionDataCreateOptions } from "@deepseek-ai/dsh-session-data";
import PersistedSessionData from "@deepseek-ai/dsh-session-data-persisted";
import SessionStore from "@deepseek-ai/dsh-session-store";
import SessionProjection from "@deepseek-ai/dsh-session-projection";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import type { ToolExecutionResult } from "@deepseek-ai/dsh-tools";
import ToolRuntime from "@deepseek-ai/dsh-tools";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";

/** The data services every memcurio test composition needs. */
export interface TestHost {
  readonly ctx: Context;
  readonly fibers: Fiber[];
}

export async function createTestHost(): Promise<TestHost> {
  const ctx = new Context();
  const fibers: Fiber[] = [
    await ctx.plugin(PersistedSessionData),
    await ctx.plugin(SessionStore),
    await ctx.plugin(SessionProjection),
    await ctx.plugin(SystemPrompt),
    await ctx.plugin(ToolRuntime),
    await ctx.plugin(LlmRuntime),
    await ctx.plugin(NativeToolRegistry),
  ];
  return { ctx, fibers };
}

type SessionOptions = { meta: SessionHeaderMeta } & Pick<SessionDataCreateOptions, "seed">;

export async function prepareSession(ctx: Context, id: string, { meta, seed }: SessionOptions) {
  const data = await ctx.sessionData.create(SessionId(id), meta, { seed });
  const session = ctx.sessions.prepare(data, { mode: "create" });
  await data.flush();
  return session;
}

export async function createLiveSession(ctx: Context, id: string, options: SessionOptions) {
  const session = await prepareSession(ctx, id, options);
  const detach = ctx.sessions.enter(session);
  ctx.sessions.announce(session);
  return { session, detach };
}

/** Dispose a host in reverse mount order, exactly like the plugin fibers. */
export async function disposeTestHost(fibers: Fiber[]): Promise<void> {
  for (const fiber of fibers.reverse()) await fiber.dispose();
}

export interface ExecuteOneInput {
  /** Provider-issued call id; tests choose stable ids for assertions. */
  callId: ToolCallId;
  name: string;
  /** Structured arguments; the batch wire form carries them as raw JSON. */
  arguments: unknown;
  signal?: AbortSignal;
  /** Owning agent, needed for scoped tools such as `memory_cite`. */
  agent?: unknown;
}

/**
 * Execute one tool call through the batch API and unwrap its result.
 *
 * `ctx.tools.execute` now takes `{ calls, signal, agent? }` and returns
 * `{ results: [{ callId, result }] }`; tests that predate the batch API pass a
 * single call and read the outcome directly. Keeping that shape in one helper
 * means each call site states one call and one outcome, and any future batch
 * change stays local to this function.
 */
export async function executeOne(ctx: Context, input: ExecuteOneInput): Promise<ToolExecutionResult> {
  const wireArguments = JSON.stringify(input.arguments);
  if (wireArguments === undefined) {
    // JSON.stringify returns undefined for undefined/functions/symbols; the
    // batch API requires the raw JSON string the model produced.
    throw new Error(`tool arguments for ${input.name} are not JSON-serializable`);
  }
  const batch = await ctx.tools.execute({
    calls: [
      {
        type: "tool-call",
        id: input.callId,
        name: input.name,
        arguments: wireArguments,
      },
    ],
    signal: input.signal ?? new AbortController().signal,
    ...(input.agent === undefined ? {} : { agent: input.agent as never }),
  });
  const first = batch.results[0];
  if (first === undefined) {
    throw new Error(`tool executor returned no result for ${input.name}`);
  }
  if (first.callId !== input.callId) {
    throw new Error(`tool executor returned ${first.callId} for call ${input.callId}`);
  }
  return first.result;
}
