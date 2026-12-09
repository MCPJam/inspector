import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { createOpenCode } from "@ai-sdk/harness-opencode";
import { requiredEvalNativeSessionId } from "../eval-harness-continuity.js";
import { buildBrokerDummyAuth, getHarnessAdapter } from "../registry.js";
import { harnessRecipeIdentity } from "../harness-bake.js";
import { inspectorLayerRecipe } from "../local/inspector-layer.js";
import { filterBridgeSuppliedEnv } from "../local/session-env.js";
import { OPENCODE_EVAL_BRIDGE, REQUIRED_OPENCODE_SESSION } from "../opencode-resume.js";

const nativeId = "session-owned-by-this-attempt";

function bridgeSource(recipe: { bootstrapDir: string; files: ReadonlyArray<{ path: string; content: string | Uint8Array }> } | null | undefined) {
  const bridge = recipe?.files.find(file => file.path === `${recipe.bootstrapDir}/bridge.mjs`);
  if (!bridge || typeof bridge.content !== "string") throw new Error("Missing OpenCode bridge.");
  return bridge.content;
}

async function hostedRecipe() {
  const adapter = getHarnessAdapter("opencode");
  if (adapter.mcpDelivery !== "mcpjam") throw new Error("OpenCode host tools are unavailable.");
  return adapter.createHarness({
    modelId: "anthropic/claude-sonnet-4-6",
    auth: buildBrokerDummyAuth("opencode", "https://broker.test"),
    permissionMode: "allow-reads",
    openCodeEval: { resumeSessionId: nativeId },
  }).getBootstrap?.({});
}

describe.each([
  { venue: "hosted", recipe: hostedRecipe },
  { venue: "local", recipe: () => inspectorLayerRecipe("opencode") },
])("$venue OpenCode Eval bridge", ({ recipe }) => {
  async function runtime(required?: string, evalBridge = required !== undefined) {
    const source = bridgeSource(await recipe());
    const begin = source.indexOf("async function ensureSession(");
    const end = source.indexOf("\nasync function runPrompt(", begin);
    expect(begin).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(begin);
    const get = vi.fn(async () => ({ data: { id: nativeId } }));
    const create = vi.fn(async () => ({ data: { id: "new-session" } }));
    const prompt = vi.fn();
    const ensureSession: (input: { client: object; start: { resumeSessionId?: string }; emit: () => void }) => Promise<string> =
      runInNewContext(`${source.slice(begin, end)}; ensureSession;`, {
        process: { env: { [REQUIRED_OPENCODE_SESSION]: required, [OPENCODE_EVAL_BRIDGE]: evalBridge ? "1" : "0" } }, runtime: {},
        legacySessionGet: get, legacySessionCreate: create, readSessionId: (data?: { id: string }) => data?.id,
      });
    return { get, create, prompt, send: async (resumeSessionId?: string) =>
      prompt(await ensureSession({ client: {}, start: { resumeSessionId }, emit: () => {} })) };
  }

  it("creates the first session and resumes a required follow-up by its exact native id", async () => {
    const first = await runtime();
    await first.send();
    expect(first.create).toHaveBeenCalledOnce();
    expect(first.prompt).toHaveBeenCalledWith("new-session");

    const next = await runtime(nativeId);
    await next.send(nativeId);
    expect(next.get).toHaveBeenCalledWith({ client: {}, sessionId: nativeId });
    expect(next.create).not.toHaveBeenCalled();
    expect(next.prompt).toHaveBeenCalledWith(nativeId);
  });

  it("checks each follow-up on the original live bridge before prompting", async () => {
    const warm = await runtime(undefined, true);
    await warm.send();
    await warm.send("new-session");
    await expect(warm.send("another-session")).rejects.toThrow();
    await expect(warm.send()).rejects.toThrow();
    expect(warm.prompt.mock.calls).toEqual([["new-session"], ["new-session"]]);
    expect(warm.create).toHaveBeenCalledOnce();
    expect(warm.get).not.toHaveBeenCalled();
  });

  it.each(["missing", "mismatch", "absent", "failure"] as const)(
    "refuses a %s session before creating a replacement or prompting", async (failure) => {
      const next = await runtime(nativeId);
      if (failure === "absent") next.get.mockResolvedValueOnce({ data: { id: "different-session" } });
      if (failure === "failure") next.get.mockRejectedValueOnce(new Error("lookup unavailable"));
      const id = failure === "missing" ? undefined : failure === "mismatch" ? "different-session" : nativeId;
      await expect(next.send(id)).rejects.toThrow();
      expect(next.create).not.toHaveBeenCalled();
      expect(next.prompt).not.toHaveBeenCalled();
    },
  );

  it("retains ordinary recovery when a follow-up has no required Eval identity", async () => {
    const chat = await runtime();
    chat.get.mockRejectedValueOnce(new Error("lookup unavailable"));
    await chat.send(nativeId);
    expect(chat.create).toHaveBeenCalledOnce();
    expect(chat.prompt).toHaveBeenCalledWith("new-session");
  });
});

it("the hosted recipe differs from the vendor bake and the local launcher admits the identity", async () => {
  const hosted = await hostedRecipe();
  const vendor = await createOpenCode().getBootstrap?.({});
  if (!hosted || !vendor) throw new Error("Missing OpenCode recipe.");
  expect(harnessRecipeIdentity(hosted)).not.toEqual(harnessRecipeIdentity(vendor));
  const env = { [OPENCODE_EVAL_BRIDGE]: "1", [REQUIRED_OPENCODE_SESSION]: nativeId };
  expect(filterBridgeSuppliedEnv(env, "opencode")).toEqual(env);
});

it.each([
  ["claude-code", "claudeSessionId"],
  ["copilot-cli", "threadId"],
  ["opencode", "openCodeSessionId"],
] as const)("requires the %s native id only on follow-ups", (harnessId, key) => {
  const snapshot = (data: Record<string, unknown>) => ({
    harnessSessionId: "outer-session", computerId: "box", resumeState: { harnessId, type: "resume-session", data },
  });
  expect(requiredEvalNativeSessionId(false, harnessId, null)).toBeUndefined();
  expect(() => requiredEvalNativeSessionId(true, harnessId, snapshot({ bridge: {} }))).toThrow("native harness checkpoint");
  expect(requiredEvalNativeSessionId(true, harnessId, snapshot({ [key]: nativeId }))).toBe(nativeId);
});
