import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import type { Storage } from "./test-workspace.js";

export const repo = resolve(import.meta.dir, "..");
const durable = [
  "api-degraded", "generation", "migration-v12", "purge", "recovery-crash", "security-ledger",
  "sqlite", "sqlite-open-busy", "store-lifecycle", "transaction",
].map((name) => `tests/${name}.test.ts`);

const modes = {
  parallel: ["parallel"],
  serial: ["serial"],
  shared: ["shared"],
  disk: ["parallel"],
  durability: ["durability"],
  coverage: ["coverage"],
  smoke: ["smoke"],
  static: ["verify:workflows", "typecheck", "lint"],
  tests: ["parallel", "coverage"],
  full: [
    "verify:workflows", "typecheck", "lint", "build", "parallel", "coverage", "pack", "smoke",
    "eval:lexical", "eval:retrieval", "eval:collect", "eval:retrieval:v2",
  ],
} as const;

export type Stage = (typeof modes)[keyof typeof modes][number];

export function discoverTests(): string[] {
  const glob = new Bun.Glob("**/*{.test,.spec,_test,_spec}.{js,jsx,mjs,cjs,ts,tsx,mts,cts}");
  const files = [...glob.scanSync({ cwd: repo, onlyFiles: true })]
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !file.split("/").includes("node_modules"));
  if (!files.length) throw new Error("No test files discovered");
  return files.sort();
}

function splitShard(raw: string, files: string[]) {
  const parts = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw);
  const index = Number(parts?.[1]);
  const total = Number(parts?.[2]);
  if (!parts || index > total || total > 16) throw new Error("Expected --shard i/n with 1 <= i <= n <= 16");
  return files.filter((file) => createHash("sha256").update(file).digest().readUInt32BE(0) % total + 1 === index);
}

export function planTests(mode: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  if (!Object.hasOwn(modes, mode)) throw new Error(`Unknown test mode: ${mode}`);
  const stages = modes[mode as keyof typeof modes];
  let jobs = env.DSH_TEST_JOBS ?? String(Math.min(8, availableParallelism()));
  let storage = env.DSH_TEST_STORAGE ?? "auto";
  let list = false;
  let profile = false;
  let shard: string | undefined;
  const forwarded: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--") continue;
    if (arg === "--list") list = true;
    else if (arg === "--profile") profile = true;
    else if (arg === "--disk") storage = "disk";
    else if (arg === "--ram") storage = "ram";
    else if (arg === "--jobs") jobs = args[++i] ?? "";
    else if (arg.startsWith("--jobs=") || arg.startsWith("--parallel=")) jobs = arg.split("=").slice(1).join("=");
    else if (arg === "--shard") shard = args[++i] ?? "";
    else if (arg.startsWith("--shard=")) shard = arg.slice(8);
    else forwarded.push(arg);
  }
  if (mode === "disk" || mode === "durability") storage = "disk";
  if (storage !== "ram" && storage !== "auto" && storage !== "disk") throw new Error("DSH_TEST_STORAGE must be auto, ram or disk");
  if (!/^[1-9]\d*$/.test(jobs) || !Number.isSafeInteger(Number(jobs))) throw new Error("--jobs/DSH_TEST_JOBS must be a positive integer");
  if (forwarded.length && (!["parallel", "serial", "shared", "disk"].includes(mode) || list || shard !== undefined)) {
    throw new Error("Pass Bun test filters to a single test mode without --list or --shard");
  }
  if (shard !== undefined && !["parallel", "serial", "disk"].includes(mode)) {
    throw new Error("Sharding is supported only for parallel, serial and disk tests");
  }
  let files = mode === "static" || mode === "smoke" ? [] : discoverTests();
  if (mode === "durability") {
    for (const name of durable) if (!files.includes(name)) throw new Error(`Missing durability test: ${name}`);
    files = durable;
  }
  if (shard !== undefined) {
    files = splitShard(shard, files);
    if (files.length === 0) throw new Error(`No tests in shard ${shard}`);
  }
  const parallel = stages.some((stage) => stage === "parallel" || stage === "durability");
  return { stages, files, storage: storage as Storage, jobs: parallel ? Number(jobs) : 1, profile, list, forwarded };
}

export function verifyTestFiles(xml: string, expected: readonly string[]) {
  const totals = new Map<string, number>();
  for (const [tag] of xml.matchAll(/<testcase\b[^>]*>/g)) {
    const file = /\bfile="([^"]+)"/.exec(tag)?.[1]?.replaceAll("\\", "/");
    if (!file) continue;
    const seconds = Number(/\btime="([\d.]+)"/.exec(tag)?.[1] ?? 0);
    totals.set(file, (totals.get(file) ?? 0) + seconds);
  }
  const missing = expected.filter((name) => !totals.has(name));
  if (!expected.length || missing.length) throw new Error(`No reported tests for: ${missing.join(", ") || "empty manifest"}`);
  return Object.fromEntries([...totals].sort((a, b) => b[1] - a[1]).map(([name, seconds]) => [name, Math.round(1000 * seconds)]));
}
