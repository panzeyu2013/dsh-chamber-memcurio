import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./test-plan.js";

type Score = { functions: number; lines: number };
const allFloor = { functions: 90, lines: 93 };
const productFloor = { functions: 92, lines: 94 };

function enforce(label: string, score: Score, floor: Score) {
  const summary = `${label}: functions ${score.functions.toFixed(2)}% (min ${floor.functions}%), lines ${score.lines.toFixed(2)}% (min ${floor.lines}%)`;
  if (score.functions < floor.functions || score.lines < floor.lines) throw new Error(`Below coverage floor — ${summary}`);
  return summary;
}

function executable(file: string) {
  const transpiler = new Bun.Transpiler({ loader: file.endsWith(".tsx") ? "tsx" : "ts" });
  return transpiler.transformSync(readFileSync(join(repo, file), "utf8")).trim() !== "";
}

export function productCoverage(lcov: string): Score {
  const seen = new Set<string>();
  let functions = 0;
  let functionsHit = 0;
  let lines = 0;
  let linesHit = 0;
  for (const record of lcov.split("end_of_record")) {
    const file = /^SF:(.+)$/m.exec(record)?.[1]?.replaceAll("\\", "/");
    if (!file || !/^(src|client)\//.test(file)) continue;
    if (seen.has(file)) throw new Error(`Duplicate LCOV record for ${file}`);
    seen.add(file);
    const fields = new Map([...record.matchAll(/^(FNF|FNH|LF|LH):(\d+)$/gm)].map((m) => [m[1], Number(m[2])]));
    const count = (name: string) => {
      const value = fields.get(name);
      if (value === undefined) throw new Error(`Missing LCOV ${name} for ${file}`);
      return value;
    };
    if (count("FNH") > count("FNF") || count("LH") > count("LF")) throw new Error(`Invalid LCOV totals for ${file}`);
    functions += count("FNF");
    functionsHit += count("FNH");
    lines += count("LF");
    linesHit += count("LH");
  }
  if (!functions || !lines) throw new Error("Missing product coverage");
  const sources = new Bun.Glob("{src,client}/**/*.{ts,tsx}").scanSync({ cwd: repo });
  for (const path of sources) {
    const file = path.replaceAll("\\", "/");
    if (!seen.has(file) && !file.endsWith(".d.ts") && executable(file)) {
      throw new Error(`Uncovered product module: ${file}`);
    }
  }
  return { functions: 100 * functionsHit / functions, lines: 100 * linesHit / lines };
}

export function checkCoverage(output: string, lcov: string): string[] {
  const clean = output.replaceAll(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
  const summary = /^All files\s*\|\s*(\d+(?:\.\d+)?)\s*\|\s*(\d+(?:\.\d+)?)/m.exec(clean);
  if (!summary) throw new Error("Missing All files coverage row");
  return [
    enforce("coverage gate", { functions: Number(summary[1]), lines: Number(summary[2]) }, allFloor),
    enforce("product coverage (src + client)", productCoverage(lcov), productFloor),
  ];
}
