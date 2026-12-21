/**
 * Applies the Inspector's patch to the agent harness packages the engine
 * runs, as the Inspector's own postinstall does. The build copies the patch
 * into `dist`; in the repository before a build there is none, and the build
 * applies it.
 */
import { existsSync } from "node:fs";

const patch = new URL("./dist/patch-harness-approvals.mjs", import.meta.url);
if (existsSync(patch)) {
  const { installApprovalPatch } = await import(patch.href);
  installApprovalPatch();
}
