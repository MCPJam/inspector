import { execFileSync } from "node:child_process";
import { win32 } from "node:path";

export function extractPackZip(
  file,
  into,
  {
    platform = process.platform,
    systemRoot = process.env.SystemRoot,
    run = execFileSync,
  } = {},
) {
  const args = ["-xf", file, "-C", into];
  const options = { stdio: "inherit" };
  if (platform === "win32") {
    // Git Bash can shadow Windows' ZIP-capable bsdtar with GNU tar, which
    // treats drive letters as remote hosts and cannot read ZIPs anyway.
    if (!systemRoot)
      throw new Error("SystemRoot is required to locate Windows tar.exe");
    run(win32.join(systemRoot, "System32", "tar.exe"), args, options);
    return;
  }
  try {
    run("tar", args, options);
  } catch {
    run("unzip", ["-q", file, "-d", into], options);
  }
}
