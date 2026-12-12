import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join, relative } from "node:path";
import { checkCoverage } from "./test-coverage.js";
import { planTests, repo, type Stage, verifyTestFiles } from "./test-plan.js";
import { openTestWorkspace } from "./test-workspace.js";

const bun = process.execPath;
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type Signal = (typeof signals)[number];
type Plan = ReturnType<typeof planTests>;

function command(stage: Stage, plan: Plan, reports: string): string[] {
  if (stage === "smoke") return ["node", "scripts/smoke-node-sqlite.mjs"];
  if (stage === "pack") return [bun, "scripts/pack-check.ts"];
  if (stage === "eval:collect") return [bun, "run", stage, "verify"];
  if (!["parallel", "serial", "shared", "durability", "coverage"].includes(stage)) return [bun, "run", stage];
  const args = [bun, "test"];
  if (stage === "parallel" || stage === "durability") args.push(`--parallel=${plan.jobs}`);
  else if (stage !== "shared") args.push("--isolate");
  if (stage === "coverage") {
    args.push("--coverage", "--coverage-reporter=text", "--coverage-reporter=lcov", `--coverage-dir=${reports}`);
  }
  if (!plan.forwarded.length || plan.profile) {
    args.push("--reporter=junit", `--reporter-outfile=${join(reports, `${stage}.xml`)}`);
  }
  return [...args, ...(plan.forwarded.length ? plan.forwarded : plan.files.map((file) => `./${file}`))];
}

async function run(plan: Plan): Promise<number> {
  if (plan.list) {
    console.log(`[tests] ${plan.stages.join(" → ")} (${plan.files.length} files, jobs=${plan.jobs}, storage=${plan.storage})`);
    for (const file of plan.files) console.log(file);
    return 0;
  }
  let interrupted: Signal | undefined;
  let stop: ((signal: Signal) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = signals.map((signal) => {
    const listener = () => {
      if (interrupted) return;
      interrupted = signal;
      stop?.(signal);
    };
    process.on(signal, listener);
    return () => process.off(signal, listener);
  });
  const timings: Record<string, number> = {};
  const testTimeMs: Record<string, Record<string, number>> = {};
  let workspace: ReturnType<typeof openTestWorkspace> | undefined;
  try {
    workspace = openTestWorkspace(plan.storage);
    const reports = plan.profile ? profileDirectory() : workspace.root;
    const storage = workspace.ram ? "ram" : plan.storage === "disk" ? "disk" : "system";
    console.error(`[tests] storage=${storage} jobs=${plan.jobs} tmp=${workspace.root}`);
    if (plan.profile) console.error(`[tests] reports=${relative(repo, reports)}`);
    for (const stage of plan.stages) {
      const [program, ...args] = command(stage, plan, reports);
      const env: NodeJS.ProcessEnv = { ...workspace.env };
      if (stage === "durability") env.DSH_TEST_REALTIME = "1";
      const start = performance.now();
      const group = process.platform !== "win32";
      const child = spawn(program as string, args, {
        env, cwd: repo, detached: group, stdio: stage === "coverage" ? ["ignore", "pipe", "pipe"] : "inherit",
      });
      const terminate = (signal: NodeJS.Signals) => {
        if (!child.pid) return;
        try {
          if (group) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      };
      stop = (signal) => {
        terminate(signal);
        timer = setTimeout(() => terminate("SIGKILL"), 2_000);
      };
      let output = "";
      for (const stream of [child.stdout, child.stderr]) {
        stream?.setEncoding("utf8");
        stream?.on("data", (data: string) => {
          output += data;
          process.stderr.write(data);
        });
      }
      const code = await new Promise<number>((resolveExit, reject) => {
        child.once("error", reject);
        child.once("close", (status, signal) => resolveExit(status ?? (signal ? 128 + constants.signals[signal] : 1)));
      });
      stop = undefined;
      timings[stage] = Math.round(performance.now() - start);
      console.error(`[tests] ${stage} ${timings[stage]} ms`);
      if (!interrupted && code === 0 && args[0] === "test" && !plan.forwarded.length) {
        const xml = readFileSync(join(reports, `${stage}.xml`), "utf8");
        testTimeMs[stage] = verifyTestFiles(xml, plan.files);
        if (plan.profile) {
          const slow = Object.entries(testTimeMs[stage]).slice(0, 5).map(([name, ms]) => `${name} ${ms}ms`);
          console.error(`[tests] ${stage} slowest by summed test time · ${slow.join(", ")}`);
        }
      }
      if (plan.profile) {
        writeFileSync(join(reports, "timings.json"), JSON.stringify({ storage, jobs: plan.jobs, timings, testTimeMs }, null, 2));
      }
      if (interrupted) return 128 + constants.signals[interrupted];
      if (code !== 0) return code;
      if (stage === "coverage") {
        for (const summary of checkCoverage(output, readFileSync(join(reports, "lcov.info"), "utf8"))) console.log(summary);
      }
    }
    return 0;
  } finally {
    if (timer) clearTimeout(timer);
    try {
      workspace?.close();
    } finally {
      for (const remove of listeners) remove();
    }
  }
}

function profileDirectory(): string {
  const parent = join(repo, ".scratch", "test-profiles");
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, "run-"));
}

export async function runTests(mode: string, args: string[]): Promise<void> {
  try {
    process.exitCode = await run(planTests(mode, args));
  } catch (error) {
    console.error("[tests]", error);
    process.exitCode = 1;
  }
}

if (import.meta.main) await runTests(process.argv[2] ?? "parallel", process.argv.slice(3));
