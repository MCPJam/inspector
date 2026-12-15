import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import * as instanceKey from "../../../utils/harness/local/instance-key.js";
import type { LocalHarnessExecutionTarget } from "../../../utils/harness/local/targets.js";
import { admitNativeEvalIteration } from "../native-iteration-admission.js";

afterEach(() => vi.restoreAllMocks());

const owner = { iterationId: "iteration", executionAttemptId: "attempt" };
const localTarget: LocalHarnessExecutionTarget = {
  kind: "local-native", machineId: "machine", runtimeId: "runtime",
  workspaceGrantId: "workspace", harnessId: "claude-code",
  permissionProfile: "read-only", policyVersion: "version",
};

it("reads the legacy quick run's materialized configuration from the admitted row", async () => {
  const convexClient = new ConvexHttpClient("https://eval.test");
  const query = vi.spyOn(convexClient, "query").mockResolvedValue({ hostConfigId: "override" });
  await expect(admitNativeEvalIteration({ ...owner, convexClient })).resolves.toBe("override");
  const [ref, args] = query.mock.calls[0]!;
  expect(getFunctionName(ref)).toBe("testSuites:getTestIteration");
  expect(args).toEqual({ iterationId: "iteration" });
});

it("binds this local installation to the attempt before the client starts", async () => {
  const convexClient = new ConvexHttpClient("https://eval.test");
  const mutate = vi.spyOn(convexClient, "mutation").mockResolvedValue(null);
  vi.spyOn(instanceKey, "readLocalInstanceIdentity").mockResolvedValue({
    machineId: "machine", keyId: "key", publicKey: "public",
  });
  const sign = vi.spyOn(instanceKey, "signProxiedRequest").mockResolvedValue("fixture-proof");
  await expect(admitNativeEvalIteration({ ...owner, convexClient, localTarget, hostConfigId: "override" }))
    .resolves.toBe("override");
  const [ref, args] = mutate.mock.calls[0]!;
  expect(getFunctionName(ref)).toBe("harnessLocalInstance:bindEvalTarget");
  expect(args).toEqual({
    ...owner, machineId: "machine", runtimeId: "runtime", workspaceGrantId: "workspace",
    keyId: "key", proof: "fixture-proof",
  });
  expect(sign).toHaveBeenCalledWith({
    method: "POST", path: "/eval/harness/local-target", nonce: expect.any(String),
    jti: JSON.stringify(["iteration", "attempt", "machine", "runtime", "workspace", "key"]),
  });
});

it("stops admission when readiness refers to a different installation", async () => {
  const convexClient = new ConvexHttpClient("https://eval.test");
  const mutate = vi.spyOn(convexClient, "mutation");
  vi.spyOn(instanceKey, "readLocalInstanceIdentity").mockResolvedValue({
    machineId: "different", keyId: "key", publicKey: "public",
  });
  await expect(admitNativeEvalIteration({ ...owner, convexClient, localTarget, hostConfigId: "override" }))
    .rejects.toThrow("local computer is unavailable");
  expect(mutate).not.toHaveBeenCalled();
});
