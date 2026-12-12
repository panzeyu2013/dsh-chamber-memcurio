import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { macTestVolume } from "./test-volume.js";

export type Storage = "auto" | "ram" | "disk";
const TMPFS = 0x01021994;
const MARKER = ".memcurio-test-run";

function inheritedParent(env: NodeJS.ProcessEnv): string | undefined {
  const { DSH_TEST_RAM_ROOT: root, DSH_TEST_RAM_TOKEN: token, TMPDIR: tmp } = env;
  if (!root || !token || !tmp) return;
  const dir = resolve(tmp);
  if (dir !== root && !dir.startsWith(root + sep)) return;
  for (const marker of [MARKER, ".chamber-test-run"]) {
    try {
      if (readFileSync(join(root, marker), "utf8") === token) return dir;
    } catch { /* Another supervisor may have created this root. */ }
  }
}

function scratch(parent: string, ram: boolean, env: NodeJS.ProcessEnv) {
  const root = mkdtempSync(join(parent, "memcurio-"));
  const owner = lstatSync(root);
  const token = randomBytes(16).toString("hex");
  const marker = join(root, MARKER);
  try {
    writeFileSync(marker, token, { flag: "wx", mode: 0o600 });
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  const childEnv = {
    ...env,
    TMPDIR: root + sep,
    TMP: root,
    TEMP: root,
    NODE_COMPILE_CACHE: join(root, "node-compile-cache"),
    DSH_TEST_STORAGE: ram ? "ram" : "disk",
    DSH_TEST_RAM_ROOT: ram ? root : undefined,
    DSH_TEST_RAM_TOKEN: ram ? token : undefined,
  };
  const close = () => {
    // Never follow symlinks or delete a root replaced by a test.
    const current = lstatSync(root);
    if (!current.isDirectory() || current.dev !== owner.dev || current.ino !== owner.ino || readFileSync(marker, "utf8") !== token) {
      throw new Error(`Test workspace changed owner: ${root}`);
    }
    function unlock(path: string) {
      const stat = lstatSync(path);
      if (!stat.isDirectory() || stat.dev !== owner.dev || stat.uid !== owner.uid) throw new Error(`Unexpected directory: ${path}`);
      if ((stat.mode & 0o700) !== 0o700) chmodSync(path, 0o700);
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) unlock(join(path, entry.name));
      }
    }
    unlock(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
  return { root, env: childEnv, ram, close };
}

export function openTestWorkspace(mode: Storage, env: NodeJS.ProcessEnv = process.env) {
  if (mode === "disk") {
    const temp = tmpdir();
    const useSystem = !inheritedParent(env) && !(process.platform === "linux" && statfsSync(temp).type === TMPFS);
    const parent = useSystem ? temp : resolve(import.meta.dir, "..", ".scratch");
    if (!useSystem) {
      mkdirSync(parent, { recursive: true });
      if (process.platform === "linux" && statfsSync(parent).type === TMPFS) throw new Error("Disk tests require a non-tmpfs directory");
    }
    return scratch(parent, false, env);
  }
  const inherited = inheritedParent(env);
  if (inherited) return scratch(inherited, true, env);
  if (process.platform === "darwin") {
    const volume = macTestVolume(env.DSH_TEST_RAM_MIB);
    try {
      const child = scratch(volume.mount, true, env);
      return {
        ...child,
        close() {
          try { child.close(); } finally { volume.close(); }
        },
      };
    } catch (error) {
      volume.close();
      throw error;
    }
  }
  try {
    if (process.platform !== "linux") throw new Error(`No RAM volume provider for ${process.platform}`);
    const parent = resolve(env.DSH_TEST_RAM_DIR ?? "/dev/shm");
    if (statfsSync(parent).type !== TMPFS) throw new Error(`Expected tmpfs at ${parent}`);
    return scratch(parent, true, env);
  } catch (error) {
    if (mode === "ram" || env.DSH_TEST_RAM_DIR) throw error;
    console.warn(`[tests] RAM storage unavailable (${String(error)}). Using the system temp directory.`);
    return scratch(tmpdir(), false, env);
  }
}
