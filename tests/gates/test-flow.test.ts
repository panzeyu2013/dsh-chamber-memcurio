import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { checkCoverage, productCoverage } from "../../scripts/test-coverage.js";
import { discoverTests, planTests, repo, verifyTestFiles } from "../../scripts/test-plan.js";
import { macTestVolume } from "../../scripts/test-volume.js";
import { openTestWorkspace } from "../../scripts/test-workspace.js";

describe("test command contract", () => {
  test("parallel is bounded by default and respects overrides and focused test selectors", () => {
    expect(planTests("parallel", [], {}).jobs).toBeLessThanOrEqual(8);
    const env = { DSH_TEST_JOBS: "3", DSH_TEST_STORAGE: "disk" };
    expect(planTests("parallel", [], env)).toMatchObject({ jobs: 3, storage: "disk" });
    const args = ["tests/budget.test.ts", "-t", "budget"];
    expect(planTests("parallel", ["--ram", "--jobs=2", ...args], env)).toMatchObject({
      forwarded: args, storage: "ram", jobs: 2,
    });
    expect(planTests("durability", [], { DSH_TEST_STORAGE: "ram" }).storage).toBe("disk");
  });

  test("shards are stable, disjoint and cover every test file", () => {
    const files = discoverTests();
    expect(files).toContain("tests/gates/test-flow.test.ts");
    const shards = [1, 2, 3, 4].map((n) => planTests("parallel", ["--shard", `${n}/4`]).files);
    expect(shards[0]).toEqual(planTests("serial", ["--shard=1/4"]).files);
    expect(shards.flat().sort()).toEqual(files);
    expect(planTests("coverage", []).files).toEqual(files);
    expect(planTests("tests", []).stages).toEqual(["parallel", "coverage"]);
  });

  test("bad flags cannot silently narrow the coverage or combined gates", () => {
    for (const flag of ["--jobs=0", "--jobs=1.5", "--shard=0/4", "--shard=3/2", "--shard=1/17", "--shard"]) {
      expect(() => planTests("parallel", [flag])).toThrow();
    }
    for (const mode of ["coverage", "tests", "full", "durability"]) {
      expect(() => planTests(mode, ["--shard=1/2"])).toThrow();
      expect(() => planTests(mode, ["tests/budget.test.ts"])).toThrow();
    }
    expect(() => planTests("parallel", [], { DSH_TEST_STORAGE: "invalid" })).toThrow();
  });

  test("JUnit must include a test from every scheduled file", () => {
    const xml = '<testcase name="one" file="tests/one.test.ts" time="0.012" />';
    expect(verifyTestFiles(xml + xml, ["tests/one.test.ts"])).toEqual({ "tests/one.test.ts": 24 });
    expect(() => verifyTestFiles(xml, ["tests/two.test.ts"])).toThrow("tests/two.test.ts");
    expect(() => verifyTestFiles(xml, [])).toThrow("empty manifest");
  });

  test("the runner propagates a Bun failure and still removes its workspace", () => {
    const result = Bun.spawnSync({
      cmd: [process.execPath, "scripts/run-tests.ts", "parallel", "--jobs=1", "./tests/nonexistent-flow-fixture.test.ts"],
      cwd: repo, stdout: "pipe", stderr: "pipe", timeout: 10_000,
    });
    const log = result.stderr.toString();
    expect(result.exitCode).toBe(1);
    expect(log).toContain("nonexistent-flow-fixture");
    const path = /\[tests\].* tmp=(.+)/.exec(log)?.[1];
    expect(path).toBeTruthy();
    expect(existsSync(path as string)).toBe(false);
  }, 15_000);
});

describe("test workspace", () => {
  const storage = process.env.DSH_TEST_STORAGE === "disk" ? "disk" : "auto";
  test("child processes share a private directory and cleanup never follows links", () => {
    const parent = openTestWorkspace(storage);
    try {
      const child = openTestWorkspace(storage, parent.env);
      const outside = join(parent.root, "keep");
      try {
        if (parent.ram) expect(child.root.startsWith(parent.root + sep)).toBe(true);
        expect(child.env.TMPDIR).toBe(child.root + sep);
        expect(child.env.TEMP).toBe(child.root);
        expect(child.env.TMP).toBe(child.root);
        expect(lstatSync(child.root).mode & 0o077).toBe(0);
        mkdirSync(outside);
        writeFileSync(join(outside, "data"), "untouched");
        const locked = join(child.root, "readonly");
        mkdirSync(locked);
        writeFileSync(join(locked, "data"), "remove");
        symlinkSync(outside, join(locked, "link"), "dir");
        chmodSync(locked, 0o500);
      } finally {
        child.close();
      }
      expect(existsSync(child.root)).toBe(false);
      expect(readFileSync(join(outside, "data"), "utf8")).toBe("untouched");
    } finally {
      parent.close();
    }
  });

  test("a changed ownership marker prevents recursive cleanup", () => {
    const workspace = openTestWorkspace(storage);
    const marker = join(workspace.root, ".memcurio-test-run");
    const token = readFileSync(marker, "utf8");
    try {
      writeFileSync(marker, "changed");
      expect(workspace.close).toThrow("changed owner");
      expect(existsSync(workspace.root)).toBe(true);
    } finally {
      writeFileSync(marker, token);
      workspace.close();
    }
  });

  test.skipIf(process.platform !== "linux")("an explicit RAM path must use tmpfs", () => {
    expect(() => openTestWorkspace("auto", { DSH_TEST_RAM_DIR: "/proc" })).toThrow("Expected tmpfs");
  });

  test("macOS refuses an unverified device before provisioning and detaches its image", () => {
    const commands: string[] = [];
    expect(() => macTestVolume("256", (_cmd, args, input) => {
      commands.push(args.join(" "));
      if (args[0] === "attach") return "<key>dev-entry</key><string>/dev/disk9</string>";
      return input ?? JSON.stringify({ DeviceNode: "/dev/disk9", VirtualOrPhysical: "Physical" });
    })).toThrow("identity");
    expect(commands.at(-1)).toBe("detach /dev/disk9");
    expect(commands.join(" ")).not.toContain("createContainer");
  });

  test("macOS verifies APFS, mounts without a Finder icon, and detaches only the new image", () => {
    const commands: string[] = [];
    let name = "";
    const volume = macTestVolume("256", (_cmd, args, input) => {
      commands.push(args.join(" "));
      if (input) return input;
      if (args[0] === "attach") return "<key>dev-entry</key><string>disk8</string>";
      if (args[1] === "addVolume") name = args[4] ?? "";
      if (args[1] === "list") return JSON.stringify({ Containers: [{ Volumes: [{ Name: name, DeviceIdentifier: "disk9s1" }] }] });
      if (args[2] === "disk9s1") return JSON.stringify({ MountPoint: `/Volumes/${name}`, FilesystemType: "apfs" });
      return JSON.stringify({
        DeviceNode: "/dev/disk8", WholeDisk: true, VirtualOrPhysical: "Virtual", BusProtocol: "Disk Image",
        TotalSize: 256 * 1024 ** 2, APFSContainerReference: "disk9",
      });
    });
    expect(volume.mount).toBe(`/Volumes/${name}`);
    expect(commands).toContain("mount nobrowse disk9s1");
    volume.close();
    expect(commands.at(-1)).toBe("detach /dev/disk8");
  });
});

describe("coverage accounting", () => {
  const summary = "All files | 95.10 | 96.50 |";
  const record = (file: string, hit: number) => `SF:${file}\nFNF:100\nFNH:${hit}\nLF:100\nLH:${hit}\nend_of_record\n`;
  const sources = [...new Bun.Glob("{src,client}/**/*.{ts,tsx}").scanSync({ cwd: repo })];
  const lcov = sources.map((file) => record(file, 95)).join("");

  test("product coverage counts hits and denominators, excluding tools and fixtures", () => {
    const report = lcov + record("scripts/runner.ts", 0) + record("tests/dummy.test.ts", 0);
    expect(productCoverage(report)).toEqual({ lines: 95, functions: 95 });
    expect(checkCoverage(summary, report)).toHaveLength(2);
    expect(() => checkCoverage(summary, report.replaceAll(":95\n", ":90\n"))).toThrow("product coverage");
    expect(() => checkCoverage("All files | 89 | 99", report)).toThrow("coverage gate");
  });

  test("a missing source module or malformed coverage report cannot pass", () => {
    const partial = record("src/api.ts", 100);
    expect(() => checkCoverage("", lcov)).toThrow("All files");
    expect(() => productCoverage("")).toThrow("Missing product");
    expect(() => productCoverage(partial)).toThrow("Uncovered product module");
    expect(() => productCoverage(partial + partial)).toThrow("Duplicate");
    expect(() => productCoverage(partial.replace("FNH:100", ""))).toThrow("Missing LCOV FNH");
    expect(() => productCoverage(record("src/api.ts", 101))).toThrow("Invalid LCOV");
  });
});
