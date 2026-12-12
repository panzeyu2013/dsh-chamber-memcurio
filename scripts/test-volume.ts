import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { totalmem } from "node:os";

type Run = (command: string, args: string[], input?: string) => string;

const execute: Run = (command, args, input) => {
  const options = { input, encoding: "utf8" as const, detached: true };
  const result = spawnSync(command, args, options);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
};

export function macTestVolume(size = "256", run: Run = execute) {
  const bytes = Number(size) * 1024 ** 2;
  if (!/^[1-9]\d*$/.test(size) || !Number.isSafeInteger(bytes) || bytes >= totalmem()) {
    throw new Error("DSH_TEST_RAM_MIB must be a positive integer below physical memory in MiB");
  }
  const name = `MC${randomBytes(5).toString("hex")}`;
  const mount = `/Volumes/${name}`;
  const hdiutil = "/usr/bin/hdiutil";
  const diskutil = "/usr/sbin/diskutil";
  function plist<T>(...args: string[]): T {
    const xml = run(diskutil, args);
    return JSON.parse(run("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], xml));
  }
  const attached = run(hdiutil, ["attach", "-nomount", "-plist", `ram://${bytes / 512}`]);
  const whole = [...attached.matchAll(/<key>dev-entry<\/key>\s*<string>(?:\/dev\/)?(disk\d+)<\/string>/g)];
  if (whole.length !== 1) throw new Error("Cannot identify attached test RAM disk");
  const device = `/dev/${whole[0]?.[1]}`;
  const close = () => run(hdiutil, ["detach", device]);
  try {
    // Only create an APFS container on the verified virtual device we just attached.
    const info = plist<Record<string, unknown>>("info", "-plist", device);
    if (info.DeviceNode !== device || info.WholeDisk !== true || info.VirtualOrPhysical !== "Virtual"
      || info.BusProtocol !== "Disk Image" || info.TotalSize !== bytes) {
      throw new Error(`Unexpected test RAM disk identity: ${device}`);
    }
    run(diskutil, ["apfs", "createContainer", device]);
    const { APFSContainerReference: container } = plist<{ APFSContainerReference: string }>("info", "-plist", device);
    if (!/^disk\d+$/.test(container)) throw new Error("Missing test APFS container");
    run(diskutil, ["apfs", "addVolume", container, "APFS", name, "-nomount"]);
    type Volume = { Name: string; DeviceIdentifier: string };
    const tree = plist<{ Containers: { Volumes: Volume[] }[] }>("apfs", "list", "-plist", container);
    const volume = tree.Containers[0]?.Volumes.find((v) => v.Name === name)?.DeviceIdentifier;
    if (!volume || !/^disk\d+s\d+$/.test(volume)) throw new Error("Missing test APFS volume");
    run(diskutil, ["mount", "nobrowse", volume]);
    const mounted = plist<Record<string, unknown>>("info", "-plist", volume);
    if (mounted.MountPoint !== mount || mounted.FilesystemType !== "apfs") throw new Error("Unexpected test APFS mount");
    return { mount, close };
  } catch (error) {
    close();
    throw error;
  }
}
