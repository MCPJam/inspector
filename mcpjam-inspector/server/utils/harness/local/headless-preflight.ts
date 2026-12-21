/**
 * Whether a headless run (`headless.ts`) can run a client's real agent on
 * this machine, asked before the run starts so a client that can't run is
 * refused before any iteration is paid for. The same checks the run's own
 * preparation makes (`prepareLocalHarnessRun`), in the order a person would
 * fix them, each with what to do in words a terminal user can act on.
 */
import { harnessDisplayName } from "../../../../shared/harness-model-support.js";
import { canonicalLocalHarnessUserId } from "./acting-user.js";
import { readLocalHarnessConsentState } from "./authorization.js";
import { getLocalMachineId } from "./grants.js";
import { localHarnessRolloutEnabled } from "./readiness.js";
import {
  assertUnattendedGit,
  localHarnessIdOf,
  localVenueMachineRefusal,
} from "./run-resources.js";
import { LOCAL_TARGET_LABELS } from "./venue-refusal.js";
import { localRuntime } from "./runtimes/index.js";
import { LOCAL_HARNESS_MANIFEST } from "./compatibility.js";
import { localHarnessManifestsForDevelopment } from "./availability.js";

export type HeadlessHarnessCheck =
  | { ok: true }
  | {
      ok: false;
      /** Why, for the report. */
      reason:
        | "unsupported-client"
        | "machine"
        | "root"
        | "git"
        | "not-set-up"
        | "not-rolled-out";
      message: string;
    };

export async function checkHeadlessLocalHarness(args: {
  harness: string;
  projectId: string;
  subject: string;
  email?: string;
}): Promise<HeadlessHarnessCheck> {
  const harnessId = localHarnessIdOf(args.harness);
  if (harnessId === null) {
    return {
      ok: false,
      reason: "unsupported-client",
      message: `${args.harness} doesn't run on a developer's machine; it runs only in MCPJam's cloud.`,
    };
  }
  const name = harnessDisplayName(harnessId);
  const machine = localVenueMachineRefusal(harnessId, "unattended");
  if (machine !== null) {
    const sandboxed =
      localHarnessManifestsForDevelopment(LOCAL_HARNESS_MANIFEST)[harnessId]
        ?.unattendedSandboxTargets ?? [];
    return {
      ok: false,
      reason: "machine",
      message:
        machine === "unattended-unverified" && sandboxed.length > 0
          ? `Evals with ${name} run locally only on ${sandboxed.map((target) => LOCAL_TARGET_LABELS[target]).join(" or ")}.`
          : machine === "turned-off"
            ? `Running clients locally is turned off on this machine (LOCAL_HARNESS_ENABLED=false).`
            : `${name} can't run on this machine's operating system or processor.`,
    };
  }
  // An unattended eval needs the CLI to skip its permission prompts.
  if (localRuntime(harnessId).unattendedAsRoot === false && process.getuid?.() === 0) {
    return {
      ok: false,
      reason: "root",
      message: `${name} won't run unattended as root. Run \`mcpjam test\` as a regular user.`,
    };
  }
  try {
    await assertUnattendedGit(harnessId);
  } catch (error) {
    return {
      ok: false,
      reason: "git",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  const consent = await readLocalHarnessConsentState(
    canonicalLocalHarnessUserId(args.subject),
    await getLocalMachineId(),
    args.projectId,
    harnessId,
  );
  if (!consent.authorization) {
    return {
      ok: false,
      reason: "not-set-up",
      message: consent.revoked
        ? `${name}'s access to this machine was revoked for this project. Set it up again in the MCPJam app's Playground with the account you're signed in with here.`
        : `${name} isn't set up on this machine for this project and account. Set it up in the MCPJam app's Playground (Add client), signed in as the account \`mcpjam test\` uses.`,
    };
  }
  if (!(await localHarnessRolloutEnabled(args.subject, args.email, harnessId))) {
    return {
      ok: false,
      reason: "not-rolled-out",
      message: `${name} isn't available to run locally for this account yet.`,
    };
  }
  return { ok: true };
}
