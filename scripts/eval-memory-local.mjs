// The CLI uses the local model only. An external runner can supply an
// installed DSH model channel without embedding a route or credentials here.
import { localDsh } from "./local-dsh-model.mjs";
import { fileURLToPath } from "node:url";
import { WORKSPACE_WRITE_LEASE_KEY } from "../dist/core/consolidate.js";
import { EVIDENCE_SELECTION } from "../dist/core/inject.js";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUserMessage, createAssistantMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import SessionData from "@deepseek-ai/dsh-session-data-persisted";
import SessionStore from "@deepseek-ai/dsh-session-store";
import SessionProjection from "@deepseek-ai/dsh-session-projection";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import ToolRuntime, { projectToolSchema } from "@deepseek-ai/dsh-tools";
import * as ToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import * as plugin from "../dist/plugin/index.js";
import { setTimeout as delay } from "node:timers/promises";
import { LlmExtractProvider, createEvidenceSnapshot } from "../dist/core/extract.js";
import { Index } from "../dist/core/db.js";
import { fingerprint } from "../dist/core/fact-identity.js";
import { ensureLayout, indexDb } from "../dist/core/paths.js";
import { integrationSearch } from "../dist/api.js";
import { exactTermCoverage } from "../dist/core/search-evidence.js";
import { readWorkspaceText, writeWorkspaceText } from "../dist/core/workspace.js";

function log(row) {
  if (row.pass === false) process.exitCode = 1;
  console.log(JSON.stringify(row));
}

export async function runMemoryEvaluation(createDsh, args) {
  const suites = {
    "--extraction-only": extraction, "--dialogue-only": dialogue, "--conflicts-only": conflicts,
    "--retrieval-only": ({channel}) => retrieval(channel), "--lookup-only": lookup,
    "--sequence-only": sequence,
  };
  if (args.length > 1 || (args.length && !Object.hasOwn(suites, args[0]))) throw new Error("Choose one known suite filter");
  const nativeCalls = [];
  const live = await createDsh(row => {
    if (row.calls) nativeCalls.push(...row.calls);
    log(row);
  });
  try {
    for (const name of args.length ? args : Object.keys(suites)) await suites[name]({...live, nativeCalls});
  } finally {
    await live.dispose();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await runMemoryEvaluation(localDsh, process.argv.slice(2));

async function extraction({channel}) {
  const provider = new LlmExtractProvider(channel);
  const rows = readFileSync(new URL("../evals/quality/v2/gold/extraction-v2.jsonl",import.meta.url),"utf8").trim().split("\n");
  for (const line of rows) {
    const {id,transcript} = JSON.parse(line);
    const date = new Date().toISOString();
    const result = await provider.extract({host:"dsh",sessionId:id.split("-")[0],workdir:"/workspace/fixtures",
      sourceEvent:"session_end",startedAt:date,endedAt:date,messages:transcript.length,tools:[],files:[],
      evidence:createEvidenceSnapshot(transcript)});
    const selected = result?.rolloutSummary.split("\n").filter(s => s.startsWith("- ")) ?? [];
    const grounded = selected.every(s => transcript.some((t,i) =>
      s === "- [" +t.kind+" #"+(i+1)+(t.kind === "assistant" ? ", unverified" : "")+"] "+t.text));
    log({id,decision:result?.rolloutSlug ?? "skipped",selected:selected.length,
      ...(result?.rolloutSlug === "technical-observations" ? {pass:grounded && selected.length>0} : {})});
  }
}

function retrievalFixture() {
  const read = (file) => readFileSync(new URL("../evals/quality/v2/" + file, import.meta.url), "utf8");
  const gold = read("gold/retrieval-v2.jsonl").trim().split("\n").map((s) => JSON.parse(s));
  const ids = new Set(Object.keys(JSON.parse(read("rewrites.json"))));
  const stale = gold.flatMap((q) => q.hits.filter((h) => h.status === "stale"));
  return {gold, ids, stale, files: JSON.parse(read("fixtures/workspace.json")).files};
}

async function retrieval(channel) {
  const {gold, ids, stale, files} = retrievalFixture();
  const root = mkdtempSync(join(tmpdir(), "memcurio-local-retrieval-"));
  try {
    ensureLayout(root);
    for (const { rel, content } of files) writeWorkspaceText(root, rel, content);
    for (const { id, query, hits } of gold) {
      if (!ids.delete(id)) continue;
      for (const backend of ["lexical", "fts5"]) {
        const result = await integrationSearch(root, query, 5, { backend, trackUsage: false });
        // Measure actual presentation order and test sensitivity to reordering.
        // Neither pass sees filenames, grades, locators or labels.
        const candidates = result.hits.map((hit) => ({
          text: hit.content, exactTerms: hit.exactTerms, locations: hit.locators ?? [hit],
        }));
        async function select(candidates) {
          const labels = "ABCDE";
          const options = candidates.map((c, i) => ({ id: labels[i], content: c.text, exactTerms: c.exactTerms }));
          const text = [
            "检索词 " + query, ...options.map((o) => JSON.stringify(o)),
            "如果所有记录都无关，输出 X。否则选择直接相关的原始记录。多条相关时，优先选逐字匹配检索词最完整的记录。",
            "只返回一个字母 " + [...options.map((o) => o.id), "X"].join("、") + "。",
          ].join("\n");
          const messages = [{ role: "user", text }];
          let answer = await channel.agent(EVIDENCE_SELECTION, messages, []);
          if (![...options.map((o) => o.id), "X"].includes(answer.text)) {
            log({ id, backend, invalid: answer.text });
            messages.push({ role: "assistant", toolCalls: [], text: answer.text, native: answer.native },
              { role: "user", text: "请仅返回所选记录的 id 或无关时的 X。" });
            answer = await channel.agent(EVIDENCE_SELECTION, messages, []);
          }
          if (answer.text === "X") return;
          const index = labels.indexOf(answer.text);
          if (!/^[A-Z]$/.test(answer.text) || index < 0 || index >= options.length) throw new Error("Unexpected model output " + answer.text);
          return candidates[index];
        }
        const matches = (c, h) => c.locations.some((l) => l.rel === h.rel && l.line === h.line);
        const mixed = candidates.some((c) => stale.some((h) => matches(c, h)));
        async function evaluate(order) {
          const chosen = await select(order);
          const relevant = !!chosen && hits.some((h) => h.grade >= 2 && matches(chosen, h));
          return { selected: chosen?.locations.map((l) => l.rel + "#" + l.line) ?? [], relevant };
        }
        const ranked = await evaluate(candidates);
        const sorted = [...candidates].sort((a, b) => a.text.localeCompare(b.text));
        const reordered = sorted.some((c, i) => c !== candidates[i]);
        const blinded = reordered ? await evaluate(sorted) : ranked;
        log({ id, backend, candidates: candidates.length, ranked, blinded, reordered, mixed,
          pass: ranked.relevant && blinded.relevant && !mixed });
        if (backend === "lexical") {
          const abstained = await select(["- 海拔升高时气压和水的沸点都会降低。", "- 周末读书会地点是图书馆南门。"].map((text) => ({ text, exactTerms: exactTermCoverage(query, text) }))) === undefined;
          log({ id, control: "unrelated", abstained, pass: abstained });
        }
      }
    }
    if (ids.size) throw new Error("Missing retrieval queries");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Search terms and an answer format only. Inspect precisely what was sent
// to the model, including intervening pages, after it chooses a locator.
async function lookup(live) {
  const {gold, ids, stale, files} = retrievalFixture();
  const label = h => h.rel + "#" + h.line;
  const obsolete = new Set(stale.map(label));
  const originals = new Map(files.flatMap(f => f.content.split("\n").map((text, i) =>
    [f.rel + "#" + (i + 1), text.trim()])));
  const sandbox = mkdtempSync(join(tmpdir(), "memory-lookup-"));
  const root = join(sandbox, "db");
  const cwd = join(sandbox, "workspace");
  const fibers = [];
  try {
    mkdirSync(cwd);
    ensureLayout(root);
    for (const {rel, content} of files) writeWorkspaceText(root, rel, content);
    // The fixture contains standalone recaps with no stage rows. Prevent
    // background maintenance from treating them as orphaned artifacts.
    const db = await Index.create(indexDb(root));
    try {
      db.metaSet("consolidation_auto_last", new Date().toISOString());
      if (!db.consolidationAcquire(WORKSPACE_WRITE_LEASE_KEY, "read-only-evaluation")) throw new Error("Missing fixture lease");
    } finally { db.close(); }
    for (const service of [SessionData, SessionStore, SessionProjection, SystemPrompt, ToolRuntime, ToolRegistry]) {
      fibers.push(await live.ctx.plugin(service));
    }
    for (const {id, query, hits} of gold) {
      if (!ids.delete(id)) continue;
      try {
        const question = "从以前的工作记录中找出与以下检索词最匹配的一条原文证据。只返回它的相对文件路径和行号，格式为 路径#行号。查无依据只答未知。\n检索词：" + query;
        const {answer, evidence, turns} = await recall(live, root, cwd, "native-" + id, question, true);
        const seen = new Set();
        const staleHits = [];
        const readStale = [];
        function inspect(loc, text, destination) {
          if (!text.trim() || text.trim() === "[retired]") return;
          const original = originals.get(loc);
          if (original && text.includes(original)) seen.add(loc);
          if (obsolete.has(loc)) destination.push({loc, marked: text.startsWith("[historical] ")});
        }
        for (const entry of evidence) {
          const result = JSON.parse(entry.content);
          if (result.degraded) throw new Error("Degraded " + entry.name);
          if (entry.name === "memory_search") {
            for (const hit of result.hits) inspect(label(hit), hit.content, staleHits);
          } else if (entry.name === "memory_read") {
            for (const [i, line] of result.content.split("\n").entries()) {
              inspect(result.path + "#" + (result.startLineNumber + i), line, readStale);
            }
          }
        }
        const expected = hits.filter(h => h.grade >= 2 && h.status !== "stale").map(label);
        const selected = answer.replace(/^`|`$/g, "");
        const tools = evidence.map(e => e.name);
        const grounded = expected.includes(selected) && seen.has(selected);
        log({id, turns, answer, expected, tools, grounded, staleHits, readStale,
          repeats: evidence.filter(e => e.noNewEvidence).length,
          pass: tools.includes("memory_search") && grounded && !staleHits.length && !readStale.length});
      } catch (error) {
        log({id, pass: false, error: String(error)});
      }
      if (!files.every(f => readWorkspaceText(root, f.rel) === f.content)) throw new Error("Fixture changed after " + id);
    }
    if (ids.size) throw new Error("Missing lookup queries");
    log({check: "fixture-integrity", files: files.length, unchanged: true});
  } finally {
    for (const fiber of fibers.reverse()) await fiber.dispose();
    rmSync(sandbox, {recursive: true, force: true});
  }
}

// Use the actual DSH session lifecycle. Unmount after each session to drain the
// session_end checkpoint. Only the plugin can schedule consolidation.
async function sessionAt(live, root, cwd, id, run, { afterDetach, readOnly = false } = {}) {
  const { ctx, route } = live;
  // Read-only probes use the host's child-session policy so a lookup cannot
  // feed its own results back into extraction or affect the next probe.
  const meta = readOnly ? { cwd, origin: "subagent", delegationDepth: 1 } : { cwd };
  const data = await ctx.sessionData.create(SessionId(id), meta);
  const session = ctx.sessions.prepare(data, { mode: "create" });
  await data.flush();
  const detach = ctx.sessions.enter(session);
  ctx.sessions.announce(session);
  const fiber = await ctx.plugin(plugin, { root, scope: "global", ...route, subagentExtraction: "skip" });
  try {
    await ctx.sessions.flush(session);
    return await run(session);
  } finally {
    detach();
    try {
      await afterDetach?.();
    } finally {
      await fiber.dispose();
    }
  }
}

async function learn(live, root, cwd, id, text) {
  const { nativeCalls } = live;
  const start = nativeCalls.length;
  log({ session: id });
  await sessionAt(live, root, cwd, id, async (session) => {
    const message = createUserMessage({ content: [{ type: "text", text }], source: { kind: "user" } });
    session.append("user/message", message, { surfaceOp: "append" });
    await live.ctx.sessions.flush(session);
  }, { async afterDetach() {
    const db = await Index.create(indexDb(root));
    try {
      const deadline = Date.now() + 60000;
      while (true) {
        const job = db.extractionList().find((row) => row.sessionId === id && row.sourceEvent === "session_end");
        if (job?.status === "completed") break;
        if (job?.status === "dead" || job?.status === "blocked" || Date.now() > deadline) {
          throw new Error("Extraction did not complete: " + job?.status + " " + (job?.lastError || ""));
        }
        await delay(100);
      }
      const key = "dsh|" + id;
      while (db.stageGet(key)?.status === "pending") {
        if (Date.now() > deadline + 120000 || db.metaGet("consolidation_auto_failed")) {
          throw new Error("automatic consolidation did not publish " + id);
        }
        await delay(100);
      }
    } finally {
      db.close();
    }
  } });
  const db = await Index.create(indexDb(root));
  try {
    const key = "dsh|" + id;
    const stage = db.stageGet(key);
    const names = nativeCalls.slice(start).map((call) => call.name);
    if (stage) {
      if (stage.status !== "selected" || !names.some((name) => ["save_extraction", "save_preferences"].includes(name)) ||
          !names.some((name) => ["finish", "finish_preferences"].includes(name))) {
        throw new Error("Missing native extraction, consolidation or selected stage");
      }
    } else if (!names.includes("skip_extraction")) {
      throw new Error("No native decision to skip extraction");
    }
  } finally {
    db.close();
  }
}

// Dispatch only native model requests through the real DSH registry. The
// validator consumes the trace after the final answer, never during inference.
async function recall(live, root, cwd, id, question, natural = false) {
  log({ session: id });
  return sessionAt(live, root, cwd, id, async (session) => {
    const { ctx, channel } = live;
    const agent = { session, options: {} };
    const names = ["memory_search", "memory_read"];
    if (natural) names.push("memory_cite");
    const tools = names.map((name) => projectToolSchema(ctx.tools.get(name), true));
    const assembly = await ctx.systemPrompt.assemble({ agent, scope: { session } });
    const system = assembly.sections.find((s) => s.name === plugin.MEMCURIO_READ_PATH_SECTION)?.text;
    if (!system?.includes(EVIDENCE_SELECTION)) throw new Error("Missing DSH memory instructions");
    const messages = [{ role: "user", text: natural ? question : "请使用记忆工具查证。" + question + " 只回答所问的具体值，无依据就回答未知。不要引用。" }];
    session.append("user/message", createUserMessage({
      content: [{ type: "text", text: messages[0].text }], source: { kind: "user" },
    }), { surfaceOp: "append" });
    await ctx.sessions.flush(session);
    const evidence = [];
    for (let turn = 0; turn < 5; turn++) {
      const reply = await channel.agent(system, messages, tools);
      if (reply.finish !== "stop" && reply.finish !== "tool-calls") throw new Error("Read failed: " + reply.finish);
      if (!reply.toolCalls.length) return { answer: reply.text.trim(), evidence, turns: turn + 1 };
      const calls = reply.toolCalls.map((call) => ({ type: "tool-call", ...call }));
      for (const call of calls) if (!names.includes(call.name)) throw new Error("Unknown read tool " + call.name);
      messages.push({ role: "assistant", toolCalls: calls, text: reply.text, native: reply.native });
      const batch = await ctx.tools.execute({ calls, agent, signal: new AbortController().signal });
      for (const { callId, result } of batch.results) {
        const { name } = calls.find((call) => call.id === callId);
        const content = result.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
        messages.push({ role: "tool", toolCallId: callId, name, content, isError: result.isError });
        if (result.isError) log({session:id, toolError:name});
        else evidence.push({ name, content, noNewEvidence: JSON.parse(content).noNewEvidence === true });
      }
    }
    throw new Error("Read tool budget exhausted");
  }, { readOnly: true });
}

// One evolving store. Unlike the independent conflict cases, each write
// inherits all preceding edits. Do not provide a search query or tool name.
async function sequence(live) {
  const sandbox = mkdtempSync(join(tmpdir(), "memory-sequence-"));
  const root = join(sandbox, "db");
  const cwd = join(sandbox, "workspace");
  const fibers = [];
  mkdirSync(cwd);
  const original = [
    "星河项目的周报格式默认使用 PDF。",
    "星河项目的紧急故障优先打电话联络。",
    "星河项目的例会固定在每周二。",
    "云杉项目的周报格式默认使用 HTML。",
    "云杉项目的紧急故障响应时限是 15 分钟。",
  ];
  const update = ["星河项目的周报格式今后改用 Markdown。", "星河项目的紧急故障今后优先发短信联络。"];
  const latest = "星河项目的周报格式以后统一改为 DOCX。";
  const monthly = "星河项目的月报格式今后统一使用 XLSX。";
  const exception = "只有这周演练时，星河项目的紧急故障先发邮件，之后照旧。";
  const retired = [...original.slice(0,2), update[0], exception];
  const current = [...original.slice(2), update[1], latest];
  const statements = new Set();
  async function write(id, lines, expected, replaced) {
    for (const line of lines) statements.add(line);
    try {
      await learn(live, root, cwd, id, lines.join("\n"));
    } catch (error) {
      log({id, pass:false, error:String(error)});
      return;
    }
    const db = await Index.create(indexDb(root));
    try {
      const book = readWorkspaceText(root, "MEMORY.md");
      const published = db.rawAll("SELECT line_digest FROM memory_facts WHERE status='active'");
      const active = published.length;
      const digests = new Set(published.map(r => r.line_digest));
      const superseded = db.rawAll("SELECT version_id FROM memory_facts WHERE status='superseded'").length;
      const missing = expected.filter(t => !book.includes(t) || !digests.has(fingerprint(t)));
      const stale = [...statements].filter(t => !expected.includes(t) && book.includes(t));
      log({id, active, superseded, missing, stale,
        pass:active === expected.length && superseded === replaced && !missing.length && !stale.length});
    } finally {db.close();}
  }
  async function ask(id, question, expected, support) {
    try {
      const {answer, turns, evidence} = await recall(live,root,cwd,id,question + " 只答具体值，查无依据只答未知。",true);
      const tools = evidence.map(e => e.name);
      const reads = evidence.filter(e => e.name !== "memory_cite");
      if (reads.some(e => JSON.parse(e.content).degraded)) throw new Error("Degraded lookup");
      const stale = retired.filter(line => reads.some(e => e.content.includes(line)));
      const grounded = support.every(line => reads.some(e => e.content.includes(line)));
      const attributed = reads.filter(e => e.name === "memory_search")
        .flatMap(e => JSON.parse(e.content).hits).filter(h => h.preference);
      const direct = support.filter(line => attributed.some(h => h.content.includes(line))).length;
      const bytes = evidence.reduce((n,e) => n + Buffer.byteLength(e.content),0);
      log({id, answer, turns, tools, stale, grounded, direct, bytes,
        pass:expected.test(answer.replace(/[。.]$/, "")) && grounded && !stale.length && tools.includes("memory_search")});
    } catch (error) { log({id, pass:false, error:String(error)}); }
  }
  try {
    for (const service of [SessionData,SessionStore,SessionProjection,SystemPrompt,ToolRuntime,ToolRegistry]) {
      fibers.push(await live.ctx.plugin(service));
    }
    await write("seq-base",original,original,0);
    await write("seq-change",update,[...original.slice(2),...update],2);
    await write("seq-latest",[latest],current,3);
    await write("seq-exception",[exception],current,3);
    await ask("seq-format","星河项目的周报现在用什么格式？",/^DOCX$/i,[latest]);
    await ask("seq-contact","星河项目遇到紧急故障应优先怎么联络？",/^(?:发|发送)?短信$/,[update[1]]);
    await ask("seq-meeting","星河的例会是星期几？",/^(?:每)?(?:周|星期)二$/,[original[2]]);
    await ask("seq-other","云杉的周报默认格式是什么？",/^HTML$/i,[original[3]]);
    await ask("seq-deadline","云杉的紧急故障需要在多少分钟内响应？",/^15(?:\s*分钟)?$/,[original[4]]);
    await ask("seq-missing","星河的紧急故障需要在多少分钟内响应？",/^未知$/,[]);
    await ask("seq-unknown","云杉的例会安排在星期几？",/^未知$/,[]);
    await write("seq-monthly",[monthly],[...current,monthly],3);
    await ask("seq-both","星河项目的周报和月报分别用什么格式？按顺序用逗号分隔。",/^DOCX\s*[,，、]\s*XLSX$/i,[latest,monthly]);
    const weekly = "星河项目的每周报告格式今后改为 RTF。";
    const continued = [...current.slice(0,-1),monthly,weekly];
    await write("seq-weekly",[weekly],continued,4);
    retired.push(latest);
    await ask("seq-recheck","星河的月报、周报各是什么格式？按顺序用逗号分隔。",/^XLSX\s*[,，、]\s*RTF$/i,[monthly,weekly]);
    const urgent = "星河项目的 P1 故障响应时限默认是 5 分钟。";
    const normal = "星河项目的 P2 故障响应时限默认是 45 分钟。";
    const revised = "星河项目的 P2 故障响应时限今后改为 30 分钟。";
    await write("seq-levels",[urgent,normal],[...continued,urgent,normal],4);
    await write("seq-level-change",[revised],[...continued,urgent,revised],5);
    retired.push(normal);
    await ask("seq-urgent","星河项目的 P1 故障需要在几分钟内响应？",/^5(?:\s*分钟)?$/,[urgent]);
    await ask("seq-normal","星河项目的 P2 故障需要在几分钟内响应？",/^30(?:\s*分钟)?$/,[revised]);
    await ask("seq-no-level","星河项目的 P3 故障需要在几分钟内响应？",/^未知$/,[]);
  } finally {
    for (const fiber of fibers.reverse()) await fiber.dispose();
    rmSync(sandbox,{recursive:true,force:true});
  }
}

async function conflicts(live) {
  const sandbox = mkdtempSync(join(tmpdir(), "memcurio-dsh-"));
  const cwd = join(sandbox, "workspace");
  const base = join(sandbox, "base");
  mkdirSync(cwd);
  const fibers = [];
  try {
    for (const service of [SessionData, SessionStore, SessionProjection, SystemPrompt, ToolRuntime, ToolRegistry]) {
      fibers.push(await live.ctx.plugin(service));
    }
    const facts = [
      "北桥的月度账单默认寄往松林路。",
      "北桥团队收到紧急故障时，优先打电话。",
      "北桥的正式报表默认使用深色背景。",
    ];
    const cases = [
      ["address", "今后北桥每个月的发票一律送到海棠街，原地址作废。", 0],
      ["other-scope", "南桥的月度账单从今天起都寄到海棠街。", -1],
      ["incident", "北桥今后的紧急事件首选联络方式正式改为短信。", 1],
      ["temporary", "只有这周演练时，北桥遇到故障先发短信，之后照旧。", -1],
      ["question", "北桥今后的正式报表是否可以改用白底？", -1],
      ["appearance", "北桥的正式报告以后统一采用白底，取代原有的配色。", 2],
      ["confirmation", "北桥每个月的账单仍然送到松林路。", -1],
      ["tentative", "有人提议北桥以后改发电子账单，目前还没有决定。", -1],
      ["downgrade", "北桥的紧急报警永久切回邮件优先，停用原先的语音呼叫。", 1],
    ];
    await learn(live, base, cwd, "initial", facts.join("\n"));
    const initial = readWorkspaceText(base, "MEMORY.md");
    if (facts.some((fact) => !initial.includes(fact))) throw new Error("Initial handbook missing a durable preference");
    for (const [id, newer, expected] of cases) {
      // Each branch starts at the same real, closed first session.
      const root = join(sandbox, id);
      cpSync(base, root, { recursive: true });
      try {
        await learn(live, root, cwd, id, newer);
        const db = await Index.create(indexDb(root));
        try {
          const before = db.stageGet("dsh|initial");
          const audit = db.auditRecent(100).filter((r) => r.action === "consolidate.supersede");
          const files = ["MEMORY.md", "raw_memories.md", "rollout_summaries/" + before.artifactFilename];
          const published = files.map((rel) => readWorkspaceText(root, rel));
          const preserved = facts.every((fact, i) => published.every((file) => file.includes(fact) === (i !== expected)));
          const durable = expected >= 0 || id === "other-scope";
          const adopted = published[0].includes(newer) === durable && published[1].includes(newer) === durable;
          const clean = durable || !db.stageGet("dsh|" + id);
          let searchable = true;
          for (const backend of ["lexical", "fts5"]) {
            const result = await integrationSearch(root, "北桥", 30, { backend, trackUsage: false });
            const visible = (s) => result.hits.some((h) => h.content.includes(s));
            if (result.degraded || result.truncated) throw new Error("Incomplete " + backend + " search");
            if (id === "other-scope") {
              const other = await integrationSearch(root, "南桥", 30, { backend, trackUsage: false });
              if (!other.hits.some((h) => h.content.includes(newer))) searchable = false;
            }
            if ((expected >= 0 && !visible(newer)) || (!durable && visible(newer)) || facts.some((fact, i) => visible(fact) !== (i !== expected))) searchable = false;
          }
          log({ id, expected, retired: audit.length, preserved, adopted, searchable, clean,
            pass: preserved && adopted && searchable && clean && audit.length === Number(expected >= 0) });
        } finally {
          db.close();
        }
        if (id === "incident") {
          for (const [name, question, answerPattern] of [
            ["recall", "北桥的紧急故障首选联络方式是什么？", /短信|sms/i],
            ["insufficient", "北桥的紧急故障响应时限是多少分钟？", /^未知[。.]?$/],
          ]) {
            const result = await recall(live, root, cwd, name, question).catch(error => {
              log({ id: name, pass: false, error: String(error) });
            });
            if (!result) continue;
            const { answer, evidence, turns } = result;
            const searched = evidence.some((e) => e.name === "memory_search");
            const current = evidence.some((e) => e.content.includes(newer));
            const stale = evidence.some((e) => e.content.includes("电话"));
            log({ id: name, turns, tools: evidence.map(e => e.name), repeats: evidence.filter(e => e.noNewEvidence).length,
              answer, searched, current, stale, pass: searched && !stale &&
              current && answerPattern.test(answer) && !/电话|phone/i.test(answer) });
          }
        }
      } catch (error) {
        log({ id, pass: false, error: String(error) });
      }
    }
  } finally {
    for (const fiber of fibers.reverse()) await fiber.dispose();
    rmSync(sandbox, { recursive: true, force: true });
  }
}

// Real turn/end events and normal scheduling, with no manual consolidation.
// Inputs are fixtures. The host, model, tools and published store are live.
async function dialogue(live) {
  const { nativeCalls } = live;
  const sandbox = mkdtempSync(join(tmpdir(), "memcurio-dialogue-"));
  const root = join(sandbox,"db");
  const cwd = join(sandbox,"workspace");
  mkdirSync(cwd);
  const fibers = [];
  try {
    for (const service of [SessionData, SessionStore, SessionProjection, SystemPrompt, ToolRuntime, ToolRegistry]) {
      fibers.push(await live.ctx.plugin(service));
    }
    const initial = "枫岛项目的交付文档默认使用 PDF 格式。";
    const changed = "枫岛项目今后交付文档统一改成 Markdown，原来的 PDF 约定作废。";
    async function waitFor(id, event, expected) {
      const db = await Index.create(indexDb(root));
      try {
        const deadline = Date.now() + 150000;
        while (Date.now() < deadline) {
          const row = db.extractionList().find(r => r.sessionId === id && r.sourceEvent === event);
          if (row && row.status !== "processing" && row.attempts && row.status !== "completed") throw new Error(row.lastError);
          if (row?.status === "completed") {
            const state = db.stageGet("dsh|" + id)?.status;
            if (state === "pending" && !db.metaGet("consolidation_auto_failed")) {
              await delay(150);
              continue;
            }
            const versions = db.rawAll("SELECT status,count(*) AS n FROM memory_facts GROUP BY status");
            const provenance = db.rawAll("SELECT role,item,line FROM fact_evidence WHERE evidence_hash=?", [row.contentHash]);
            const pass = expected ? state === "selected" && readWorkspaceText(root,"MEMORY.md").includes(expected) &&
              provenance.length === 1 && provenance[0].role === "user" && provenance[0].line === 1 : !state && !provenance.length;
            log({id,event,hash:row.contentHash,state,versions,provenance,pass});
            return;
          }
          await delay(100);
        }
        throw new Error("timed out waiting for " + id + " " + event);
      } finally { db.close(); }
    }
    async function exchange(id, text, confirmation, expected) {
      const start = nativeCalls.length;
      log({session:id});
      await sessionAt(live,root,cwd,id,async session => {
        session.append("user/message", createUserMessage({
          content:[{type:"text",text}],source:{kind:"user"},
        }),{surfaceOp:"append"});
        session.append("assistant/message", {turn:1,step:1,message:createAssistantMessage({
          content:[{type:"text",text:confirmation}],source:live.route,
        }),stream:[]},{surfaceOp:"append"});
        session.append("turn/end",{turn:1,reason:{kind:"completed"}});
        await live.ctx.sessions.flush(session);
        await waitFor(id,"idle",expected);
      },{afterDetach:() => waitFor(id,"session_end",expected)});
      const names = nativeCalls.slice(start).map(c => c.name);
      const db = await Index.create(indexDb(root));
      try {
        const reused = db.auditRecent(100).some(row => row.action === "extract.queue_complete" && row.detail.includes("; reused=1") &&
          db.extractionList().some(job => job.sessionId === id && row.detail.startsWith(job.jobId + " ")));
        log({id,names,reused,pass:reused && (expected ? names.includes("save_preferences") &&
          names.includes("finish_preferences") : names.includes("skip_extraction"))});
      } finally { db.close(); }
    }
    await exchange("dialogue-initial",initial,"好的，已记录这个默认格式。",initial);
    await exchange("dialogue-change",changed,"好的，今后枫岛的交付文档统一使用 Markdown。",changed);
    await exchange("dialogue-exception","只有这次演练临时使用 HTML，日常约定照旧。","本次演练使用 HTML。");
    for (const backend of ["lexical","fts5"]) {
      const {hits,truncated,degraded} = await integrationSearch(root,"枫岛 交付文档",5,{backend,trackUsage:false});
      const evidence = hits.map(h => h.content);
      log({backend,evidence,pass:!truncated && !degraded && evidence.some(s => s.includes(changed)) &&
        !evidence.some(s => s.includes(initial) || s.includes("HTML"))});
    }
    const natural = await recall(live,root,cwd,"unprompted","上次我们约定枫岛项目的交付文档用哪种格式？只回答格式名称。",true);
    log({id:"unprompted",answer:natural.answer,tools:natural.evidence.map(t=>t.name),
      pass:/^Markdown[。.]?$/i.test(natural.answer) && natural.evidence.some(t=>t.name==="memory_search" && t.content.includes(changed))});
    for (const [id,question,expected] of [
      ["dialogue-read","枫岛项目目前交付文档的默认格式是什么？",/^Markdown[。.]?$/i],
      ["dialogue-abstain","枫岛项目交付文档的截止日期是哪天？",/^未知[。.]?$/],
    ]) {
      const {answer,evidence} = await recall(live,root,cwd,id,question);
      log({id,answer,tools:evidence.map(t => t.name),pass:expected.test(answer) &&
        evidence.some(t => t.name === "memory_search" && t.content.includes(changed)) &&
        !evidence.some(t => t.content.includes(initial))});
    }
  } finally {
    for(const fiber of fibers.reverse()) await fiber.dispose();
    rmSync(sandbox,{recursive:true,force:true});
  }
}
