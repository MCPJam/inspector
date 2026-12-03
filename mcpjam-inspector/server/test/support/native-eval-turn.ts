import { getFunctionName, type FunctionReference } from "convex/server";
import { vi } from "vitest";
import type { RunAssistantTurnOptions } from "../../utils/assistant-turn.js";
import { createEvalHarnessOwnerRef, evalHarnessCommitOwner } from "../../utils/harness/eval-harness-continuity.js";
import * as sessions from "../../utils/harness/harness-session-state.js";
import * as installation from "../../utils/harness/local/instance-key.js";

export async function runningEvalRow(ref: FunctionReference<"query"> | string) {
  const name = typeof ref === "string" ? ref : getFunctionName(ref);
  return name === "testSuites:getTestIteration"
    ? { status: "running", hostConfigId: "host-1" }
    : { status: "running" };
}

export function mockLocalEvalInstallation(machineId: string) {
  vi.spyOn(installation, "readLocalInstanceIdentity").mockResolvedValue({
    machineId,
    keyId: "qa-installation",
    publicKey: "qa-public-key",
  });
  vi.spyOn(installation, "signProxiedRequest").mockResolvedValue("qa-signature");
}

/** Stand in for a native engine and storage while exercising the real runner's commit boundary. */
export function mockEvalCheckpoints() {
  const versions = new Map<string, number>();
  vi.spyOn(sessions, "commitHarnessSessionState").mockImplementation(async (args) => {
    const iterationId = args.owner.evalIterationId;
    if (!iterationId || args.expectedStateVersion !== (versions.get(iterationId) ?? 0)) {
      return false;
    }
    versions.set(iterationId, args.expectedStateVersion + 1);
    return true;
  });
  return (options: RunAssistantTurnOptions) => {
    if (!options.harness) return {};
    const owner = createEvalHarnessOwnerRef({
      ...options,
      harnessId: options.harness,
      modelId:
        options.modelSelection?.modelId ??
        String(options.modelDefinition.id),
    });
    const scope = evalHarnessCommitOwner(owner);
    const version = versions.get(scope.evalIterationId) ?? 0;
    return {
      turnResult: { state: "finished", dispatch: "not-started" },
      harnessSessionCommit: {
        ...scope,
        harnessId: owner.harnessId,
        leaseId: `lease-${version}`,
        expectedStateVersion: version,
        harnessSessionId: `native-${scope.evalIterationId}`,
        resumeState: { type: "resume-session", data: { turn: version + 1 } },
        computerId: scope.evalSandboxRowId ?? `${scope.evalLocalMachineId}:${scope.evalLocalRuntimeId}`,
        runtimeFingerprint: "qa-runtime",
      },
    };
  };
}
