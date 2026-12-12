/**
 * Lockfile closure gate: the lockfile must resolve one DSH version matching
 * the newest sample in the compatibility matrix, and the Cordis ecosystem must move with it. An incremental
 * `bun install` on an old lockfile keeps the stale peer closure (cordis-plugin-
 * group/include and a nested cosmokit), while every unit test can still pass;
 * this check fails loudly instead.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SUPPORTED_HOSTS } from "../../scripts/compat-hosts.js";

const root = join(import.meta.dir, "..", "..");
const lock = readFileSync(join(root, "bun.lock"), "utf8");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  devDependencies?: Record<string, string>;
};

/** `@deepseek-ai/dsh-*` versions the manifest pins (the supported host line). */
function manifestDshVersions(): string[] {
  return [
    ...new Set(
      Object.entries(manifest.devDependencies ?? {})
        .filter(([name]) => name.startsWith("@deepseek-ai/dsh-"))
        .map(([, version]) => version),
    ),
  ].sort();
}

/** Every resolved version token of one package in the lockfile (all entries, not just the first). */
function versionsOf(pkg: string): string[] {
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...lock.matchAll(new RegExp(`"@deepseek-ai/${escaped}@([^"]+)"`, "g"))].map((match) => match[1] as string);
}

test("every dsh package in the lockfile is the manifest's supported host version", () => {
  const lockVersions = [...new Set([...lock.matchAll(/@deepseek-ai\/dsh-[a-z0-9-]+@([^"\s,]+)/g)].map((match) => match[1] as string))];
  expect(manifestDshVersions()).toEqual(SUPPORTED_HOSTS.slice(-1));
  expect(lockVersions.sort()).toEqual(manifestDshVersions());
});

test("the cordis ecosystem in the lockfile matches the supported host", () => {
  const expected: Record<string, string> = {
    cordis: "4.2.0-alpha.4",
    "cordis-plugin-loader": "1.2.0-alpha.4",
    "cordis-plugin-group": "1.2.0-alpha.4",
    "cordis-plugin-include": "1.2.0-alpha.4",
    "cordis-plugin-timer": "1.3.0-alpha.4",
  };
  for (const [pkg, version] of Object.entries(expected)) {
    expect([pkg, [...new Set(versionsOf(pkg))]]).toEqual([pkg, [version]]);
  }
  expect([...new Set(versionsOf("schemastery"))].sort()).toEqual(["3.19.0", "3.20.0-alpha.4"]);
  expect([...new Set(versionsOf("cosmokit"))].sort()).toEqual(["1.10.0-alpha.4", "1.9.0"]);
});
