// Optional local inference for evaluation only. Use the installed DSH runtime,
// the production worker channel and native llama.cpp function calls.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import { Context } from "@deepseek-ai/cordis";
import LlmRuntime, { LlmAdapter, ToolCallId } from "@deepseek-ai/dsh-llm";
import { dshChannel } from "../dist/plugin/index.js";

function historyFor(system, messages) {
  const body = (m) => m.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
  const results = new Map(messages.filter((m) => m.role === "tool").map((m) => [m.toolCallId, m]));
  const history = [{ type: "system", text: system }];
  for (const message of messages) {
    if (message.role === "user") history.push({ type: "user", text: body(message) });
    if (message.role !== "assistant") continue;
    const response = [];
    for (const block of message.content) {
      if (block.type === "text") response.push(block.text);
      if (block.type !== "tool-call") continue;
      const result = results.get(block.id);
      if (!result) throw new Error("Missing DSH tool result for " + block.id);
      response.push({
        type: "functionCall", name: block.name, params: JSON.parse(block.arguments),
        result: body(result), startsNewChunk: response.length === 0,
      });
    }
    const prior = history.at(-1);
    if (prior.type === "model") prior.response.push(...response);
    else history.push({ type: "model", response });
  }
  return history;
}

export async function localDsh(log) {
  const modelPath = process.env.MEMCURIO_GGUF;
  if (!modelPath) throw new Error("Set MEMCURIO_GGUF to a local Qwen3 instruct GGUF");
  const { getLlama, LlamaChat, QwenChatWrapper, LlamaText, SpecialTokensText } = await import(process.env.MEMCURIO_LLAMA_MODULE || "node-llama-cpp");
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(modelPath)) digest.update(chunk);
  const ctx = new Context();
  const fiber = await ctx.plugin(LlmRuntime);
  const llama = await getLlama({ gpu: false, build: "never", maxThreads: 8 });
  try {
    const model = await llama.loadModel({ modelPath });
    const route = { provider: "local-gguf", model: model.fileInfo.metadata.general.name };
    const dsh = createRequire(import.meta.url)("@deepseek-ai/dsh-llm/package.json").version;
    log({ dsh, ...route, sha256: digest.digest("hex"), temperature: 0 });
    const context = await model.createContext({ contextSize: 16384, threads: 8 });
    const chatWrapper = new QwenChatWrapper({ thoughts: "modelInitiated" });
    // Accept indented Qwen call prefixes in the native decoder too. The
    // decoder still generates the name and arguments from the DSH schemas.
    chatWrapper.settings.functions.call.prefixAlternateMatches = [
      '\n{\n  "name": "', '\n{"name":"', '{"name": "', '\n{\n    "name": "',
    ].map((suffix) => LlamaText(new SpecialTokensText("<tool_call>"), suffix));
    const chat = new LlamaChat({ contextSequence: context.getSequence(), chatWrapper });
    let serial = 0;
    class GgufAdapter extends LlmAdapter {
      async *stream({ system, messages, tools, signal }) {
        const functions = Object.fromEntries(tools.map((tool) => [tool.name, { description: tool.description, params: tool.parameters }]));
        const history = historyFor(system, messages);
        const start = Date.now();
        const answer = await chat.generateResponse(history, {
          ...(tools.length ? { functions } : {}), temperature: 0, maxTokens: tools.length ? 1536 : 24, signal,
        });
        if (answer.metadata.stopReason === "maxTokens") throw new Error("Model response exceeded token budget");
        const calls = answer.functionCalls ?? [];
        const records = calls.map(({ functionName: name, params }) => ({
          type: "tool-call", id: ToolCallId("gguf-" + ++serial), name, arguments: JSON.stringify(params ?? {}),
        }));
        log({ elapsedMs: Date.now() - start, stop: answer.metadata.stopReason, offered: tools.map((t) => t.name), calls: records });
        let index = 0;
        if (answer.response) {
          yield { type: "block-start", index, blockType: "text" };
          yield { type: "text-delta", index, text: answer.response };
          yield { type: "block-end", index: index++, block: { type: "text", text: answer.response } };
        }
        for (const block of records) {
          yield { type: "block-start", index, blockType: "tool-call" };
          yield { type: "tool-call-delta", index, id: block.id, name: block.name, argumentsDelta: block.arguments };
          yield { type: "block-end", index: index++, block };
        }
        yield { type: "finish", reason: { kind: records.length ? "tool-calls" : "stop" } };
      }
    }
    ctx.llm.registerAdapter([route.provider], new GgufAdapter());
    const channel = dshChannel(ctx, () => route, () => undefined, 300000);
    return { channel, ctx, route, async dispose() { await fiber.dispose(); await llama.dispose(); } };
  } catch (error) {
    await fiber.dispose();
    await llama.dispose();
    throw error;
  }
}
