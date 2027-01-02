import { harnessToolApprovalRefusalReason } from "../harness-tool-approval";
import { harnessToolOrigin } from "@/shared/tool-origin";
import { qualifiedForwardingRuntime } from "../forwarding/runtime-contract.js";
import { describe, expect, it, vi } from "vitest";
import { resolveAgentLoop } from "../agent-loop-dispatch";
import { APP_HARNESS_IDS, RUNNABLE_HARNESS_IDS } from "@mcpjam/sdk/host-config/internal";
import { HARNESS_MCP_DELIVERY } from "@/shared/harness-mcp-delivery";
import { createCursor } from "@ai-sdk/harness-cursor";
vi.mock("@ai-sdk/harness-cursor", async (original) => {
  const actual = await original<typeof import("@ai-sdk/harness-cursor")>();
  return { ...actual, createCursor: vi.fn(actual.createCursor) };
});
import { createClaudeCode } from "@ai-sdk/harness-claude-code";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { HARNESS_PINNED_VERSIONS } from "@/shared/harness-model-support";
import { harnessOrgUpstreamProfile } from "@/shared/harness-gateway-model";
import { PINNED_CODEX_VERSION } from "../codex-appserver/bridge/app-server-protocol";
import {
  buildBrokerDummyAuth,
  getHarnessAdapter,
  supportsDurableApiApprovals,
  supportsDurableManagedToolResults,
  harnessUsesExternalAccount,
  isHarnessId,
  patchClaudeCodeHarnessBootstrap,
  registeredHarnessIds,
} from "../registry";

vi.mock("../claude-code-bootstrap.js", async (original) => {
  const actual = await original<typeof import("../claude-code-bootstrap.js")>();
  return { ...actual, createClaudeCodeHarness: vi.fn(actual.createClaudeCodeHarness) };
});
import { createClaudeCodeHarness } from "../claude-code-bootstrap.js";
import {
  claudeCodeBridgeHasTypedErrors,
  createHostedClaudeCodeHarness,
} from "../claude-code-typed-errors.js";
vi.mock("../codex-appserver/index.js", async (original) => {
  const actual = await original<typeof import("../codex-appserver/index.js")>();
  return { ...actual, createCodexAppServer: vi.fn(actual.createCodexAppServer) };
});
import { createCodexAppServer } from "../codex-appserver/index.js";

/** The settings the Claude Code adapter last built its harness with. */
const lastClaudeCodeSettings = () =>
  vi.mocked(createClaudeCodeHarness).mock.lastCall?.[0];
import { LOCAL_UNATTENDED_SANDBOX_POLICY } from "../codex-appserver/shared/sandbox-policy.js";

describe("harness registry", () => {
  it("requires host tools for durable Codex MCP approvals", () => {
    const adapter = getHarnessAdapter("codex");
    const required = { adapter, requireToolApproval: true, hasSelectedMcpServers: true };
    expect(harnessToolApprovalRefusalReason({ ...required, mcpClient: "mcpjam" })).toBeUndefined();
    expect(harnessToolApprovalRefusalReason({ ...required, mcpClient: "harness" })).toMatch(/cannot wait for approval/);
  });

  it("admits only the tested client pins after a public API worker restart", () => {
    const allowed = RUNNABLE_HARNESS_IDS.filter(id => supportsDurableApiApprovals(getHarnessAdapter(id)));
    expect(allowed.toSorted()).toEqual(["claude-code", "codex", "copilot-cli", "opencode"]);
    for (const id of allowed) {
      const adapter = getHarnessAdapter(id);
      expect(supportsDurableApiApprovals({ ...adapter, pinnedRuntimeVersion: "unqualified" })).toBe(false);
    }
  });

  it("admits durable form results only on host tools with a qualified pending-result pin", () => {
    const qualified = RUNNABLE_HARNESS_IDS.filter((id) =>
      supportsDurableManagedToolResults(getHarnessAdapter(id), "host-tools"),
    );
    expect(qualified.toSorted()).toEqual(["codex", "opencode"]);
    for (const id of qualified) {
      const adapter = getHarnessAdapter(id);
      expect(supportsDurableManagedToolResults(adapter, "mcp-endpoint")).toBe(false);
      expect(supportsDurableManagedToolResults({ ...adapter, pinnedRuntimeVersion: "unqualified" }, "host-tools")).toBe(false);
    }
  });

  it("authenticates the registered Cursor adapter through its restricted sandbox", async () => {
    const spawn = vi.fn(async () => ({} as never));
    const real = await vi.importActual<typeof import("@ai-sdk/harness-cursor")>("@ai-sdk/harness-cursor");
    vi.mocked(createCursor).mockReturnValueOnce({
      getBootstrap: real.createCursor().getBootstrap,
      specificationVersion: "harness-v1", harnessId: "cursor", builtinTools: {},
      doStart: async (options) => {
        const sandbox = options.sandboxSession;
        const restricted = "restricted" in sandbox ? sandbox.restricted() : sandbox;
        await restricted.spawn({ command: "bridge", env: { AI_SDK_ACP_BRIDGE_CONFIGURATION: "{}" } });
        return {} as never;
      },
    } as ReturnType<typeof createCursor>);
    const harness = getHarnessAdapter("cursor").createHarness({ auth: { CURSOR_API_KEY: "" }, mcpJson: { mcpServers: {} } });
    await harness.doStart({ sessionId: "cursor-auth", sessionWorkDir: "/workspace", sandboxSession: { restricted: () => ({ spawn }) } as never });
    expect(spawn).toHaveBeenCalledWith({ command: "bridge", env: { AI_SDK_ACP_BRIDGE_CONFIGURATION: JSON.stringify({ authentication: { methodId: "cursor_login" } }) } });
  });

  it("keeps the Cursor CLI on its installed login instead of a framework placeholder", async () => {
    getHarnessAdapter("cursor").createHarness({ auth: { CURSOR_API_KEY: "" }, mcpJson: { mcpServers: {} } });
    const settings = vi.mocked(createCursor).mock.lastCall?.[0];
    expect(settings?.auth).toEqual({ CURSOR_API_KEY: "" });
    expect(await settings?.credentialForwarding?.({ credential: "framework-placeholder", environmentVariableName: "CURSOR_API_KEY" })).toBe("");
  });

  it("returns the claude-code adapter", () => {
    expect(getHarnessAdapter("claude-code").id).toBe("claude-code");
  });

  it("returns the codex adapter", () => {
    const a = getHarnessAdapter("codex");
    expect(a.id).toBe("codex");
    expect(a.displayName).toBe("Codex");
    // Codex defaults to host-executed tools; qualified forwarding is selected
    // per run. MCPJam's gate stays the authority, with no native plugin install.
    // It pauses for tool approval on
    // the app-server adapter — and skills ARE delivered (INS-8), under its own
    // root.
    expect(a.transport).toBe("app-server");
    expect(a.mcpDelivery).toBe("mcpjam");
    expect(a.supportsSkills).toBe(true);
    expect(a.skills.writeFolder).toBe(".agents/skills");
    expect(a.supportsPluginBundles).toBe(false);
    expect(a.supportsNativeToolApproval).toBe(true);
    expect(a.requiresComputer).toBe(true);
    expect(a.fileChangeToolName).toBeUndefined();
    expect(a.promptImageInput).toBe(true);
  });

  it("Codex, Claude Code, and Cursor advertise native prompt images", () => {
    const nativeImageHarnesses = new Set(["codex", "claude-code", "cursor"]);
    for (const id of registeredHarnessIds()) {
      expect(getHarnessAdapter(id).promptImageInput).toBe(
        nativeImageHarnesses.has(id),
      );
    }
  });

  it("every adapter that advertises a capability carries its strategy", () => {
    // The repo convention: advertising a capability means implementing it.
    // `runHarnessTurn` throws on a violation at turn time; this catches it in
    // CI, for every registered adapter, before a turn is ever attempted.
    for (const id of registeredHarnessIds()) {
      const adapter = getHarnessAdapter(id);
      // The MCP delivery arms are mutually exclusive BY TYPE (each native
      // MECHANISM requires its own hook; the host-executed arm forbids them
      // all), so this asserts the runtime shape matches the declared mode — the
      // check the compiler makes for real adapters, made again for a
      // hand-edited one.
      if (adapter.mcpDelivery === "harness") {
        if (adapter.mcpNativeDelivery === "sandbox-files") {
          // Writes runtime config into the box before the process starts.
          expect(adapter.deliverMcpServers).toBeTypeOf("function");
        } else if (adapter.mcpNativeDelivery === "web-connector") {
          // The vendor's app holds a connector to the forwarding endpoint:
          // nothing is written and nothing is constructed.
          expect(adapter.webAccount).toBeDefined();
          expect(adapter.deliverMcpServers).toBeUndefined();
          expect(() => adapter.createHarness({ modelId: "m", auth: {} })).toThrow(
            /runs in a browser/,
          );
        } else {
          // The servers are a CONSTRUCTOR setting instead, so there must be
          // nothing to write — a `session-config` adapter that also carried a
          // sandbox write would deliver its servers twice.
          expect(adapter.mcpNativeDelivery).toBe("session-config");
          expect(adapter.deliverMcpServers).toBeUndefined();
        }
      } else {
        expect(adapter.mcpDelivery).toBe("mcpjam");
        expect(adapter.mcpNativeDelivery).toBeUndefined();
        expect(adapter.deliverMcpServers).toBeUndefined();
      }
      // Model access is a required declaration, and an external-account adapter
      // must NAME the credential it needs — otherwise the turn runner would
      // start it with no auth and the failure would surface from inside the box.
      expect(["broker", "external-account"]).toContain(adapter.modelAccess);
      if (adapter.webAccount) {
        // A web account is a browser profile, never a key in the env.
        expect(adapter.modelAccess).toBe("external-account");
        expect(adapter.externalAccountCredentialEnv).toBeUndefined();
      } else if (adapter.modelAccess === "external-account") {
        expect(adapter.externalAccountCredentialEnv?.length).toBeGreaterThan(0);
      } else {
        expect(adapter.externalAccountCredentialEnv).toBeUndefined();
      }
      if (adapter.supportsPluginBundles) {
        expect(adapter.deliverPluginBundles).toBeTypeOf("function");
      }
      // A runtime takes skills only where its headless mode loads them: on
      // its own, or once MCPJam's bridge switches them on, as Copilot CLI's
      // does (`copilot-cli-skills.test.ts`). Turning another runtime on with
      // its bridge still off would deliver folders nobody reads.
      if (
        adapter.supportsSkills &&
        adapter.skills.headlessLoading !== "native"
      ) {
        expect(adapter.id).toBe("copilot-cli");
      }
      // The writer cleans what a runtime reads and writes where its adapter
      // does, so both must be relative to the box's home. A web client has no
      // box, so it names no folder at all.
      if (adapter.mcpNativeDelivery === "web-connector") {
        expect(adapter.supportsSkills).toBe(false);
        expect(adapter.skills.readFolders).toEqual([]);
        expect(adapter.skills.acceptsName("any-skill")).toBe(false);
        continue;
      }
      for (const folder of [
        adapter.skills.writeFolder,
        ...adapter.skills.readFolders,
      ]) {
        expect(folder.startsWith("/")).toBe(false);
      }
      expect(adapter.skills.readFolders).toContain(adapter.skills.writeFolder);
    }
  });

  it("no adapter claims native plugin-bundle installation yet (INS-8)", () => {
    // Codex exposes no plugin-install hook and cannot surface a plugin's MCP
    // tools to the model at all (openai/codex#19425); Claude Code delivers a
    // plugin's COMPONENTS, not a plugin unit. Neither is a bundle install, so
    // neither flag may be on. Flipping one without a parity test is exactly the
    // failure this asserts against.
    for (const id of registeredHarnessIds()) {
      expect(getHarnessAdapter(id).supportsPluginBundles).toBe(false);
    }
  });

  it("maps Gateway Anthropic model ids to Claude Code selectable models", () => {
    const { toNativeModel } = getHarnessAdapter("claude-code");
    expect(toNativeModel?.("anthropic/claude-haiku-4.5")).toBe("haiku");
    expect(toNativeModel?.("anthropic/claude-opus-4.7")).toBe(
      "claude-opus-4-7",
    );
    expect(toNativeModel?.("anthropic/claude-opus-4-6")).toBe(
      "claude-opus-4-6",
    );
    expect(toNativeModel?.("anthropic/claude-sonnet-4.6")).toBe(
      "claude-sonnet-4-6",
    );
    expect(toNativeModel?.("anthropic/claude-sonnet-5")).toBe(
      "claude-sonnet-5",
    );
    // Dated/pinned snapshot suffix (the exact shape Claude Code's own alias
    // resolution can produce on the wire — see the bridge's modelOverrides
    // keys) must still resolve to the haiku alias, not fall through to
    // undefined (which would silently drop the model pin).
    expect(toNativeModel?.("anthropic/claude-haiku-4-5-20251001")).toBe(
      "haiku",
    );
    expect(toNativeModel?.("anthropic/claude-sonnet-4-5-20250929")).toBe(
      "claude-sonnet-4-5",
    );
    // Major-only dated snapshot (no minor version between major and date):
    // the optional minor group's greedy digit match must not swallow the
    // date as if it were a minor version.
    expect(toNativeModel?.("anthropic/claude-opus-4-20250929")).toBe(
      "claude-opus-4",
    );
    // A bare substring match must NOT route a non-Anthropic/malformed id to
    // Claude Code's haiku alias (the regex-gated shortcut, not a loose
    // .includes check).
    expect(toNativeModel?.("openai/my-haiku-experiment")).toBeUndefined();
    expect(toNativeModel?.("openai/gpt-5")).toBeUndefined();
  });

  it("maps Codex models via an allowlist", () => {
    const { toNativeModel } = getHarnessAdapter("codex");
    expect(toNativeModel?.("openai/gpt-5-nano")).toBe("gpt-5-nano");
    expect(toNativeModel?.("openai/gpt-5.5")).toBe("gpt-5.5");
    expect(toNativeModel?.("openai/gpt-6-astra")).toBe("gpt-6-astra");
    expect(toNativeModel?.("openai/gpt-6-astral")).toBeUndefined();
    // Not a blanket strip: unlisted OpenAI ids return undefined (Codex default).
    expect(toNativeModel?.("openai/o1")).toBeUndefined();
    // Non-OpenAI ids never map.
    expect(toNativeModel?.("anthropic/claude-haiku-4.5")).toBeUndefined();
  });

  // The per-protocol gateway base-URL normalizers were removed with the
  // raw-key credential path (COMP-23) — the broker's proxyBaseUrl arrives
  // already protocol-correct from the backend.

  it("supportsModel reads the evidence table: Claude Code runs its families, Codex only gpt-5", () => {
    const cc = getHarnessAdapter("claude-code");
    const codex = getHarnessAdapter("codex");
    expect(cc.supportsModel("anthropic/claude-haiku-4.5")).toBe(true);
    expect(cc.supportsModel("anthropic/claude-sonnet-4.5")).toBe(true);
    // Claude Code only runs Anthropic models; it used to accept anything and
    // let the CLI silently run its own default instead.
    expect(cc.supportsModel("openai/gpt-5-nano")).toBe(false);
    expect(cc.modelSupport("openai/gpt-5.6-luna").status).toBe("unsupported");
    // An Anthropic model outside haiku/sonnet/opus has no verified native id:
    // unknown, which only Playground chat may run.
    expect(cc.modelSupport("anthropic/claude-fable-5")).toMatchObject({
      status: "unknown",
      reason: `This model has not been verified for the Claude Code client (${HARNESS_PINNED_VERSIONS["claude-code"]}). Choose a verified model or another client.`,
    });
    expect(cc.supportsModel("anthropic/claude-fable-5")).toBe(false);
    expect(
      cc.supportsModel("anthropic/claude-fable-5", { allowUnknown: true }),
    ).toBe(true);
    expect(codex.supportsModel("openai/gpt-5-nano")).toBe(true);
    // MCPJam-provided but not Codex-mappable ⇒ unsupported (rejected in preflight).
    expect(codex.supportsModel("anthropic/claude-haiku-4.5")).toBe(false);
    expect(codex.supportsModel("openai/o1")).toBe(false);
  });

  // GPT-5.6 is unverified on this pinned runtime. Only Playground's explicit
  // allowUnknown path may try it; eval and swarm admission stay closed.
  it.each([
    ["openai/gpt-5.6-terra"],
    ["openai/gpt-5.6-sol"],
    ["openai/gpt-5.6-luna"],
    // The bare line id, and case-insensitively.
    ["openai/gpt-5.6"],
    ["openai/GPT-5.6-Terra"],
  ])("keeps %s unverified on the pinned runtime", (modelId) => {
    const codex = getHarnessAdapter("codex");
    expect(codex.supportsModel(modelId)).toBe(false);
    expect(codex.supportsModel(modelId, { allowUnknown: true })).toBe(true);
    expect(codex.modelSupport(modelId).status).toBe("unknown");
    expect(codex.toNativeModel?.(modelId)).toBe(
      modelId.slice("openai/".length),
    );
  });

  it.each([
    ["openai/gpt-5"],
    ["openai/gpt-5-chat"],
    ["openai/gpt-5-codex"],
    ["openai/gpt-5-mini"],
    ["openai/gpt-5-nano"],
    ["openai/gpt-5-pro"],
    ["openai/gpt-5.1-codex"],
    ["openai/gpt-5.1-codex-max"],
    ["openai/gpt-5.1-codex-mini"],
    ["openai/gpt-5.1-instant"],
    ["openai/gpt-5.1-thinking"],
    ["openai/gpt-5.2"],
    ["openai/gpt-5.2-chat"],
    ["openai/gpt-5.2-codex"],
    ["openai/gpt-5.2-pro"],
    ["openai/gpt-5.3-chat"],
    ["openai/gpt-5.3-codex"],
    ["openai/gpt-5.4"],
    ["openai/gpt-5.4-mini"],
    ["openai/gpt-5.4-nano"],
    ["openai/gpt-5.4-pro"],
    ["openai/gpt-5.5"],
    ["openai/gpt-5.5-pro"],
  ])("keeps admitting %s, which the pinned CLI does equip", (modelId) => {
    const codex = getHarnessAdapter("codex");
    expect(codex.supportsModel(modelId)).toBe(true);
    expect(codex.toNativeModel?.(modelId)).toBe(
      modelId.slice("openai/".length),
    );
  });

  it("does not let a tool-less LINE swallow a longer numeric line", () => {
    // `gpt-5.60` starts with the string "gpt-5.6" but is a different line, so
    // the separator guard has to keep it admitted. A plain startsWith would
    // silently refuse an entire future family.
    const codex = getHarnessAdapter("codex");
    expect(codex.supportsModel("openai/gpt-5.60")).toBe(true);
    expect(codex.supportsModel("openai/gpt-5.61-mini")).toBe(true);
  });

  it("the installed bridge overrides an unverified Anthropic id to its own Gateway id", async () => {
    // Playground chat may run an `unknown` Anthropic id with a warning. The
    // CLI gets the model's own slug (`toClaudeCodeModel`), and the patched
    // bridge must map that slug to the provider-qualified Gateway id — if it
    // omitted the override the wire id would not be the model asked for.
    const harness = patchClaudeCodeHarnessBootstrap(
      createClaudeCode({
        auth: {
          AI_GATEWAY_API_KEY: "test",
          AI_GATEWAY_BASE_URL: "https://ai-gateway.vercel.sh/v1",
        },
      }) as any,
    );
    const bootstrap = await harness.getBootstrap?.();
    const content =
      bootstrap?.files.find((file) => file.path.endsWith("/bridge.mjs"))
        ?.content ?? "";
    const start = content.indexOf("function gatewayModelOverrideSettingsFor(");
    expect(start).toBeGreaterThanOrEqual(0);
    const endMarker = "return { modelOverrides: overrides };";
    const end = content.indexOf(endMarker, start);
    const closing = content.indexOf("}", end + endMarker.length);
    const source = content.slice(start, closing + 1);
    const overridesFor = new Function(
      `${source}; return gatewayModelOverrideSettingsFor;`,
    )() as (model: unknown) => { modelOverrides: Record<string, string> } | undefined;

    expect(overridesFor("claude-fable-5")).toEqual({
      modelOverrides: { "claude-fable-5": "anthropic/claude-fable-5" },
    });
    // Unchanged for the verified families…
    expect(overridesFor("claude-sonnet-4-5")).toEqual({
      modelOverrides: { "claude-sonnet-4-5": "anthropic/claude-sonnet-4.5" },
    });
    // …and still nothing for a non-Anthropic or malformed id.
    expect(overridesFor("gpt-5")).toBeUndefined();
    expect(overridesFor("claude-$(id)")).toBeUndefined();
    // On the organization's own Anthropic key there is no Gateway: the turn's
    // env (delivered on the bridge `start` message) switches the overrides
    // off, and the CLI's native id goes on the wire.
    const withEnv = overridesFor as (
      model: unknown,
      env?: Record<string, string>,
    ) => unknown;
    expect(
      withEnv("claude-sonnet-4-5", {
        MCPJAM_HARNESS_UPSTREAM_PROFILE: "anthropic-native",
      }),
    ).toBeUndefined();
    // Nor on its gateway, whose names are its own.
    expect(
      withEnv("haiku", {
        MCPJAM_HARNESS_UPSTREAM_PROFILE: "org-gateway",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-4-5",
      }),
    ).toBeUndefined();
    expect(
      withEnv("haiku", { MCPJAM_HARNESS_UPSTREAM_PROFILE: "gateway" }),
    ).toEqual({
      modelOverrides: expect.objectContaining({
        haiku: "anthropic/claude-haiku-4.5",
      }),
    });
    expect(withEnv("haiku", { ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5" })).toEqual({
      modelOverrides: expect.objectContaining({
        haiku: "anthropic/claude-haiku-5.5",
        "claude-haiku-5-5": "anthropic/claude-haiku-5.5",
      }),
    });
    // The query reads the profile from `start.env`, never the bridge process.
    expect(content).toContain(
      "gatewayModelOverrideSettingsFor(start.model, start.env)",
    );
  });

  it("the HOSTED bridge carries TYPED terminal errors for provider failures", async () => {
    // A provider 429/5xx the CLI saw must reach the host as structured fields,
    // not a sentence. The pinned bridge must take the patch — a version bump
    // that moves an anchor leaves the bridge untyped at runtime (safe) but
    // fails HERE, loudly.
    const harness = createHostedClaudeCodeHarness({
      auth: {
        AI_GATEWAY_API_KEY: "test",
        AI_GATEWAY_BASE_URL: "https://ai-gateway.vercel.sh/v1",
      },
    });
    const bootstrap = await harness.getBootstrap?.();
    const content =
      bootstrap?.files.find((file) => file.path.endsWith("/bridge.mjs"))
        ?.content ?? "";
    expect(claudeCodeBridgeHasTypedErrors(content)).toBe(true);
    // ...AND the background drain: Group D leaves every typed-errors anchor
    // in place, so the hosted bridge carries both.
    expect(content).toContain("function mcpjamBackgroundDrainReducer(");
    // The SHARED bootstrap — a local runtime pack input — is untouched.
    const sharedBootstrap = await createClaudeCodeHarness().getBootstrap?.();
    const sharedBridge =
      sharedBootstrap?.files.find((file) => file.path.endsWith("/bridge.mjs"))
        ?.content ?? "";
    expect(claudeCodeBridgeHasTypedErrors(sharedBridge)).toBe(false);
    expect(content).toContain(
      "error: mcpjamTypedTerminalError(normalized, streamEventState)",
    );
    // Observation runs for api_retry AND for every other message.
    expect(
      content.split("mcpjamObserveModelCall(state, msg);").length - 1,
    ).toBe(2);
    // Still a valid ES module after every patch group.
    const checkDir = mkdtempSync(join(tmpdir(), "cc-bridge-"));
    const checkFile = join(checkDir, "bridge.mjs");
    writeFileSync(checkFile, content);
    expect(() =>
      execFileSync(process.execPath, ["--check", checkFile], { stdio: "pipe" }),
    ).not.toThrow();

    const start = content.indexOf("var MCPJAM_CC_TYPED_ERROR_CATEGORIES");
    const end = content.indexOf(
      "\n}\n",
      content.indexOf("function mcpjamTypedTerminalError("),
    );
    const helpers = new Function(
      `${content.slice(start, end + 3)}; return { mcpjamObserveModelCall, mcpjamTypedTerminalError };`,
    )() as {
      mcpjamObserveModelCall: (state: object, msg: object) => void;
      mcpjamTypedTerminalError: (message: string, state: object) => unknown;
    };

    // A retried 529 that never recovered → typed, with the upstream status.
    const state: Record<string, unknown> = {};
    helpers.mcpjamObserveModelCall(state, {
      type: "system",
      subtype: "api_retry",
      error_status: 529,
      error: "server_error",
    });
    expect(
      helpers.mcpjamTypedTerminalError("API Error: overloaded", state),
    ).toEqual({
      name: "HarnessProviderError",
      message: "API Error: overloaded",
      source: "model",
      code: "claude_code_server_error",
      httpStatus: 529,
    });

    // A retry that RECOVERED (a later successful assistant message) must not
    // label a later, unrelated failure.
    helpers.mcpjamObserveModelCall(state, { type: "assistant", message: {} });
    expect(helpers.mcpjamTypedTerminalError("max turns", state)).toBe(
      "max turns",
    );

    // The SDK's typed assistant category alone is enough.
    helpers.mcpjamObserveModelCall(state, {
      type: "assistant",
      error: "rate_limit",
    });
    expect(
      helpers.mcpjamTypedTerminalError("rate limited", state),
    ).toMatchObject({ code: "claude_code_rate_limit" });

    // A sub-agent's messages never drive the parent turn's evidence.
    const fresh: Record<string, unknown> = {};
    helpers.mcpjamObserveModelCall(fresh, {
      type: "assistant",
      error: "rate_limit",
      parent_tool_use_id: "toolu_1",
    });
    expect(helpers.mcpjamTypedTerminalError("x", fresh)).toBe("x");

    // An unknown category without a status stays untyped (no prose guessing).
    helpers.mcpjamObserveModelCall(fresh, {
      type: "assistant",
      error: "invalid_request",
    });
    expect(helpers.mcpjamTypedTerminalError("bad request", fresh)).toBe(
      "bad request",
    );
  });

  it("claude-code maps an unverified Anthropic id to itself, never to the CLI default", () => {
    // Playground chat may run an `unknown` pair with a warning; passing no
    // model would silently run the CLI's default under this model's name.
    const { toNativeModel } = getHarnessAdapter("claude-code");
    expect(toNativeModel?.("anthropic/claude-fable-5")).toBe("claude-fable-5");
  });

  it("every adapter reports the shared pinned runtime version", () => {
    for (const id of registeredHarnessIds()) {
      expect(getHarnessAdapter(id).pinnedRuntimeVersion).toBe(
        HARNESS_PINNED_VERSIONS[id] ?? undefined,
      );
    }
  });

  it("HARNESS_PINNED_VERSIONS matches the CLIs the installed adapters pin", () => {
    // The evidence table is keyed by these versions, so a package bump that
    // leaves them behind would evaluate the table at the wrong CLI.
    const require = createRequire(import.meta.url);
    const bridgePkg = (adapter: string) =>
      JSON.parse(
        readFileSync(
          join(
            dirname(require.resolve(`${adapter}/package.json`)),
            "dist/bridge/package.json",
          ),
          "utf8",
        ),
      ) as { dependencies: Record<string, string> };
    expect(
      bridgePkg("@ai-sdk/harness-claude-code").dependencies[
        "@anthropic-ai/claude-code"
      ],
    ).toBe(HARNESS_PINNED_VERSIONS["claude-code"]);
    // Codex's app-server bootstrap pins its CLI itself.
    expect(PINNED_CODEX_VERSION).toBe(HARNESS_PINNED_VERSIONS.codex);
    expect(
      bridgePkg("@ai-sdk/harness-opencode").dependencies["opencode-ai"],
    ).toBe(HARNESS_PINNED_VERSIONS.opencode);
  });

  it("patches the Claude Code bridge bootstrap compatibility gaps", async () => {
    // The fixture quotes the CURRENT installed bridge's anchor sites VERBATIM
    // (from @ai-sdk/harness-claude-code dist/bridge/index.mjs on the 1.0.x
    // stable line): every needle the patcher matches must appear here exactly
    // as it does in the real bundle, or this test passes while the real patch
    // throws. The installed-package test below is the drift alarm; this one
    // pins WHAT the patch does to a bridge shaped like today's.
    const harness = patchClaudeCodeHarnessBootstrap({
      getBootstrap: async () => ({
        harnessId: "claude-code",
        bootstrapDir: "/tmp/harness/claude-code",
        files: [
          {
            path: "/tmp/harness/claude-code/bridge.mjs",
            content: `const HOST_TOOL_PREFIX = "mcp__harness-tools__";
function createEmitStreamEvent({
  state,
  emit,
  emitTerminalError
}) {
  let streamStarted = false;
  return (msg) => {
    const type = msg.type;
    if (msg.parent_tool_use_id != null) {
      emit({
        type: "raw",
        rawValue: msg
      });
      return;
    }
    if (type === "stream_event") {
      handleStreamEvent({
        event: msg.event,
        message: msg,
        state,
        send: emit,
        toCommonName
      });
      return;
    }
    const messageContent = msg.message?.content;
    if (type === "assistant" && Array.isArray(messageContent)) {
      const usage = toUsageRecord(msg.message?.usage);
      const toolUseIds = [];
      let opensStep = false;
      for (const block of messageContent) if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        opensStep = true;
        emit({ type: "tool-call" });
      }
      if (opensStep) {
        state.stepOpen = true;
      }
      return;
    }
    if (type === "user" && Array.isArray(messageContent)) {
      return;
    }
  };
}
function createPermissionOptions(input) {
  return {
    canUseTool: async (toolName, toolInput, options) => {
      const approvalId = options.toolUseID;
      input.approvalRequestedToolUseIds.add(approvalId);
      const decisionPromise = input.turn.requestToolApproval(approvalId);
      const decision = await decisionPromise.finally(() => input.clearWaitingOnHostInput(approvalId));
      return decision;
    }
  };
}
async function drive() {
  const permissionOptions = createPermissionOptions({
    start,
    turn,
    emit
  });
  const q = claudeSdk.query({
    prompt: queryInput.input,
    options: {
      ...start.model ? { model: start.model } : {},
      ...start.maxTurns !== void 0 ? { maxTurns: start.maxTurns } : {},
      hooks: {
        PreToolUse: []
      },
      ...permissionOptions,
      mcpServers,
      cwd: workdir,
      abortSignal: abortCtl.signal
    }
  });
  gracefulAbort = () => {};
  const options = { onStart: runTurn, };
}
const toUserMessage = (options) => ({
  type: "user",
  message: {
    role: "user",
    content: typeof options.content === "string" ? [{ type: "text", text: options.content }] : options.content
  },
  parent_tool_use_id: null,
  uuid: options.messageId
});
function emitUserToolResults(msg) {
    if (type === "system" && msg.subtype === "task_updated" && msg.patch?.status === "failed" && typeof msg.patch.error === "string") {
      emitTerminalError(msg.patch.error);
      return;
    }
}
async function runBridge(options) {
  const handleInbound = async (msg, ws) => {
    switch (msg.type) {
      case "abort":
        turnAbort?.abort();
        return;
      case "resume":
        activeSocket = ws;
        replay(ws, msg.lastSeenEventId);
        return;
    }
  };
  wss.on("connection", (ws, req) => {
    ws.on("close", () => {
      if (activeSocket === ws) activeSocket = void 0;
    });
  });
}
async function runTurn(start, turn) {
  const onHostAbort = () => {
    if (gracefulAbort) gracefulAbort();
    else abortCtl.abort();
  };
  const streamEventState = createClaudeStreamEventState();
  const queryInput = createQueryInput({
    initialUserMessage: start.prompt,
    userMessages: turn.experimental_userMessages,
    abortSignal: abortCtl.signal
  });
  const skillsOption = toClaudeSkillsOption(start.skills);
  const questionPreToolUseHook = createQuestionPreToolUseHook({
    turn
  });
  const emitTerminalError = (message) => {
    const normalized = message?.trim();
    if (!normalized || emittedTerminalError || emittedTerminalFinish) return;
    streamEventState.observedTerminalError = normalized;
  };
  try {
    for await (const msg of q) {
      emitStreamEvent(msg);
      if (type === "result") {
        if (msg.subtype === "success") {
          if (typeof msg.total_cost_usd === "number") {
            totalCostUsd = msg.total_cost_usd;
          }
          if (!queryInput.answersSentMessage(msg)) continue;
          queryInput.observeResult();
          if (!queryInput.hasActiveUserMessages()) {
            queryInput.close();
            break;
          }
        }
        continue;
      }
      if (queryInput.hasObservedResult && !queryInput.hasActiveUserMessages()) {
        queryInput.close();
        break;
      }
    }
  } catch (err) {
    if (!turn.abortSignal.aborted && !(abortCtl.signal.aborted && emittedTerminalError)) turn.emitError({
      error: err,
      message: "claude-code turn failed"
    });
    return;
  } finally {
    gracefulAbort = void 0;
  }
  if (emittedTerminalError) return;
  emittedTerminalFinish = true;
}
function createQueryInput({ initialUserMessage, userMessages, abortSignal }) {
  const initialMessageId = randomUUID();
  return {
    next() {
      return {
              value: toUserMessage({
                  content: initialUserMessage,
                  messageId: initialMessageId
                }),
              done: false
      };
    }
  };
}
function addUsage(total, usage) {
  if (total == null) return usage;
  return { ...total, ...usage };
}
`,
          },
        ],
        commands: [],
      }),
    } as any);

    const bootstrap = await harness.getBootstrap?.();
    const bridge = bootstrap?.files.find((file) =>
      file.path.endsWith("/bridge.mjs"),
    );
    // The adapter sets `parent_tool_use_id: null` on outbound user messages
    // ITSELF since the stable line; the patcher no longer injects it, it
    // VERIFIES the string is still present (a future adapter dropping it would
    // silently stop filtering sub-agent streams, so the patcher throws).
    expect(bridge?.content).toContain("parent_tool_use_id: null");
    expect(bridge?.content).toContain("emitAssistantTextFallback");
    expect(bridge?.content).toContain("streamedAssistantText = true");
    expect(bridge?.content).toContain("emitAssistantTextFallback(block.text)");
    expect(bridge?.content).toContain("emitAssistantTextFallback(msg.result)");
    // The result fallback lives INSIDE createEmitStreamEvent now (stable's
    // turn loop routes the terminal `result` message through it), gated on the
    // success subtype so an error result never masquerades as assistant text.
    expect(bridge?.content).toContain(
      'type === "result" && msg.subtype === "success"',
    );
    // Fallback text must open a step (mirroring the adapter's own
    // structured-output path) or the emitted parts are dropped, and its ids
    // are namespaced so they can never collide with adapter-generated ids.
    expect(bridge?.content).toContain("state.stepOpen = true;");
    expect(bridge?.content).toContain("mcpjam-fallback-");
    expect(bridge?.content).toContain("gatewayModelOverrideSettingsFor");
    expect(bridge?.content).toContain("modelOverrides");
    expect(bridge?.content).toContain("mcpServers,\n      strictMcpConfig: true,\n      cwd: workdir,");
    expect(bridge?.content).toContain("anthropic/claude-");
    expect(bridge?.content).toContain("claude-haiku-4-5-20251001");
    // The overrides MERGE over `permissionOptions.settings` (the adapter's own
    // settings, spread last into the query options): injecting a bare
    // `settings` key earlier in the literal would be silently clobbered.
    expect(bridge?.content).toContain(
      "...(permissionOptions.settings ?? {})",
    );
    // Fallback dedup only suppresses an EXACT repeat of the immediately prior
    // fallback (e.g. msg.result echoing the last text block) — never a full
    // history Set, which would drop legitimate non-adjacent repeats, and
    // never a "first-emission-only" flag, which would silently swallow a
    // distinct trailing msg.result (the real final answer) after any earlier
    // fallback fired.
    expect(bridge?.content).toContain("let lastEmittedFallbackText");
    expect(bridge?.content).toContain("normalized === lastEmittedFallbackText");
    expect(bridge?.content).not.toContain("emittedAssistantTextFallbacks");
    // Gateway compat for output_config.effort moved OUT of the bridge patch:
    // stable's createClaudeCode takes a first-class `env`, so the registry
    // passes CLAUDE_CODE_EFFORT_LEVEL as configuration (see createHarness)
    // instead of rewriting bridge source. The patched bridge must NOT carry
    // the old `??=` write — reintroducing it would shadow the configured env.
    expect(bridge?.content).not.toContain("CLAUDE_CODE_EFFORT_LEVEL");
    // Group D, the background drain: one decision replaces both `break`s,
    // the prompt carries the uuid stale results are judged against, cost is
    // the latest cumulative figure, and Group B's dedup resets per result.
    expect(bridge?.content).toContain("function mcpjamBackgroundDrainReducer(");
    expect(bridge?.content).toContain(
      "if (!mcpjamAnswer.keepReading && !queryInput.hasActiveUserMessages()) {",
    );
    expect(bridge?.content).toContain("!mcpjamDrainStep.keepReading");
    expect(bridge?.content).toContain(
      "if (mcpjamDrainStep.ignoreResult || mcpjamDrainStep.skip) continue;",
    );
    // The server suspends a turn by detaching from the bridge, and resumes it
    // by reattaching: both reach the drain, which pauses on the first.
    expect(bridge?.content).toContain(
      "activeSocket = ws;\n        mcpjamHostPresence.onAttach?.();",
    );
    expect(bridge?.content).toContain(
      "activeSocket = void 0;\n        mcpjamHostPresence.onDetach?.();",
    );
    expect(bridge?.content).toContain(
      "initialMessageIdOption ?? randomUUID()",
    );
    expect(bridge?.content).toContain("totalCostUsd = msg.total_cost_usd;");
    expect(bridge?.content).not.toContain("(totalCostUsd ?? 0) +");
    expect(bridge?.content).toContain(
      'if (type === "user" && Array.isArray(messageContent)) {',
    );
    expect(bridge?.content).toContain("streamedAssistantText = false;");
    // Approvals go through the vendor's own gate: a background agent's
    // request is denied there, and a main-thread wait is tracked.
    expect(bridge?.content).not.toContain("permissionOptions.canUseTool = async");
    expect(bridge?.content).toContain(
      "const mcpjamDenial = await input.mcpjamDenyBackgroundApproval?.(toolName, options);",
    );
    expect(bridge?.content).toContain(
      "mcpjamRequestToolApproval: (approvalId) => mcpjamDrainController.trackApproval(turn.requestToolApproval(approvalId)),",
    );
    // A terminal error is downgraded only once the drain is engaged.
    expect(bridge?.content).toContain(
      "if (mcpjamDrainState.drainStartedAt !== void 0) {",
    );
    // The abort listener never reads an uninitialized controller.
    const content = bridge?.content ?? "";
    expect(content.indexOf("let mcpjamDrainController;")).toBeGreaterThan(-1);
    expect(content.indexOf("let mcpjamDrainController;")).toBeLessThan(
      content.indexOf("const onHostAbort = () => {"),
    );
  });

  it("throws loudly if the adapter stops setting parent_tool_use_id itself", async () => {
    // The retired injection patch became an assertion: a bridge without the
    // string means the sub-agent guard (and the adapter's own user-message
    // stamping) changed shape, and shipping it unverified would let a
    // sub-agent's stream merge into the parent transcript.
    const harness = patchClaudeCodeHarnessBootstrap({
      getBootstrap: async () => ({
        harnessId: "claude-code",
        bootstrapDir: "/tmp/harness/claude-code",
        files: [
          {
            path: "/tmp/harness/claude-code/bridge.mjs",
            // Already-patched markers so the group patches are skipped and
            // only the verification runs — isolating the assertion under test.
            content: `emitAssistantTextFallback; gatewayModelOverrideSettingsFor; mcpjamBackgroundDrainReducer; mcpjamForwardSubagentStep;`,
          },
        ],
        commands: [],
      }),
    } as any);

    await expect(harness.getBootstrap?.()).rejects.toThrow(
      "Unable to verify Claude Code bridge bootstrap: user-message shape changed",
    );
  });

  it("patches the installed Claude Code bridge bootstrap", async () => {
    const harness = patchClaudeCodeHarnessBootstrap(
      createClaudeCode({
        // Stable's environment auth arm (the canary `gateway` object is gone).
        auth: {
          AI_GATEWAY_API_KEY: "test",
          AI_GATEWAY_BASE_URL: "https://ai-gateway.vercel.sh/v1",
        },
      }) as any,
    );

    const bootstrap = await harness.getBootstrap?.();
    const bridge = bootstrap?.files.find((file) =>
      file.path.endsWith("/bridge.mjs"),
    );
    // The adapter's own user-message stamping (verified, no longer injected).
    expect(bridge?.content).toContain("parent_tool_use_id: null");
    expect(bridge?.content).toContain("emitAssistantTextFallback");
    expect(bridge?.content).toContain(
      'type === "result" && msg.subtype === "success"',
    );
    expect(bridge?.content).toContain("mcpjam-fallback-");
    expect(bridge?.content).toContain("gatewayModelOverrideSettingsFor");
    expect(bridge?.content).toContain("modelOverrides");
    expect(bridge?.content).toContain("mcpServers,\n      strictMcpConfig: true,\n      cwd: workdir,");
    expect(bridge?.content).toContain("claude-haiku-4-5-20251001");
    expect(bridge?.content).toContain(
      "...(permissionOptions.settings ?? {})",
    );
    // The effort-level compat knob is createClaudeCode `env` configuration
    // now, not a bridge-source rewrite (the installed bridge has no reference
    // at all, so a reappearing one means the patch regressed to the old form).
    expect(bridge?.content).not.toContain("CLAUDE_CODE_EFFORT_LEVEL");
    // Group D took on the INSTALLED bridge, every anchor exactly once.
    expect(bridge?.content.match(/function mcpjamBackgroundDrainReducer\(/g)).toHaveLength(1);
    expect(bridge?.content.match(/mcpjamDrainController\.observe\(msg\)/g)).toHaveLength(1);
    expect(bridge?.content.match(/mcpjamDrainController\.answer\(\)/g)).toHaveLength(1);
    // Group E: a subagent's steps are forwarded inside the guard, once.
    expect(
      bridge?.content.match(/mcpjamForwardSubagentStep\(state, emit, msg\);/g),
    ).toHaveLength(1);
  });

  it("refuses to half-patch a turn loop whose shape moved", async () => {
    const original = patchClaudeCodeHarnessBootstrap(createClaudeCode({
      auth: { AI_GATEWAY_API_KEY: "test", AI_GATEWAY_BASE_URL: "https://ai-gateway.vercel.sh/v1" },
    }) as any);
    const vendor = (await createClaudeCode({
      auth: { AI_GATEWAY_API_KEY: "test", AI_GATEWAY_BASE_URL: "https://ai-gateway.vercel.sh/v1" },
    }).getBootstrap!())!;
    const moved = patchClaudeCodeHarnessBootstrap({
      ...original,
      getBootstrap: async () => ({
        ...vendor,
        files: vendor.files.map((file) => ({
          ...file,
          content: file.content.replaceAll("\t", "  ").replace(
            "      emitStreamEvent(msg);\n      if (type === \"result\") {",
            "      emitStreamEvent(msg);\n\n      if (type === \"result\") {",
          ),
        })),
      }),
    });
    await expect(moved.getBootstrap?.()).rejects.toThrow("turn loop shape changed");
  });

  it("enforces strict MCP config on previously patched bridges and remains idempotent", async () => {
    const original = patchClaudeCodeHarnessBootstrap(createClaudeCode({
      auth: { AI_GATEWAY_API_KEY: "test", AI_GATEWAY_BASE_URL: "https://ai-gateway.vercel.sh/v1" },
    }) as any);
    const bootstrap = (await original.getBootstrap?.())!;
    const legacy = {
      ...bootstrap,
      files: bootstrap.files.map((file) => ({
        ...file,
        content: file.content.replace("      strictMcpConfig: true,\n", ""),
      })),
    };
    for (const recipe of [legacy, bootstrap]) {
      const patched = patchClaudeCodeHarnessBootstrap({
        ...original,
        getBootstrap: async () => recipe,
      });
      const result = await patched.getBootstrap?.();
      const bridge = result?.files.find((file) => file.path.endsWith("/bridge.mjs"));
      expect(bridge?.content.match(/strictMcpConfig: true/g)).toHaveLength(1);
      // Group D is idempotent on its marker: a re-patched recipe keeps ONE drain.
      expect(bridge?.content.match(/function mcpjamBackgroundDrainReducer\(/g)).toHaveLength(1);
    }
    const malformed = patchClaudeCodeHarnessBootstrap({
      ...original,
      getBootstrap: async () => ({
        ...legacy,
        files: legacy.files.map((file) => ({
          ...file,
          content: file.content.replace("      mcpServers,\n      cwd: workdir,", "      cwd: workdir,"),
        })),
      }),
    });
    await expect(malformed.getBootstrap?.()).rejects.toThrow("MCP query options shape changed");
  });

  it("writes an .npmrc that lets the bootstrap's pnpm run build scripts", async () => {
    const harness = patchClaudeCodeHarnessBootstrap(
      createClaudeCode({
        auth: {
          AI_GATEWAY_API_KEY: "test",
          AI_GATEWAY_BASE_URL: "https://ai-gateway.vercel.sh/v1",
        },
      }) as any,
    );

    const bootstrap = await harness.getBootstrap?.();
    const npmrc = bootstrap?.files.find((file) =>
      file.path.endsWith("/.npmrc"),
    );
    const workspaces = bootstrap?.files.filter((file) =>
      file.path.endsWith("/pnpm-workspace.yaml"),
    );

    // Without this, pnpm skips `@anthropic-ai/claude-code`'s postinstall and
    // the CLI never exists — the bootstrap dies before a single turn.
    //
    // TWO layers, one file each, and neither is redundant: the stable adapter
    // ships its OWN `pnpm-workspace.yaml` pinning the build by exact version
    // (`allowBuilds`, the pnpm 11 spelling), and our `.npmrc` carries the
    // pnpm 10 spelling — the computer template installs pnpm UNPINNED, so a
    // not-yet-rebuilt box still resolves pnpm 10, which reads none of its
    // settings from `pnpm-workspace.yaml`.
    expect(npmrc?.path).toBe(`${bootstrap?.bootstrapDir}/.npmrc`);
    expect(npmrc?.content).toContain("dangerously-allow-all-builds=true");
    // Exactly ONE pnpm-workspace.yaml, and it is the ADAPTER's allow-list —
    // ours is only a fallback for an adapter that ships none, and appending a
    // second entry for the same path would write the file twice with
    // conflicting content.
    expect(workspaces).toHaveLength(1);
    expect(workspaces?.[0]?.path).toBe(
      `${bootstrap?.bootstrapDir}/pnpm-workspace.yaml`,
    );
    expect(workspaces?.[0]?.content).toContain("allowBuilds:");
    expect(workspaces?.[0]?.content).toMatch(
      /'@anthropic-ai\/claude-code(?:@[\d.]+)?': true/,
    );
    expect(workspaces?.[0]?.content).not.toContain("dangerouslyAllowAllBuilds");

    // The second, load-bearing layer for pnpm 10: even if the allow-list
    // setting is renamed again, a skipped build must stay a WARNING so the
    // install step exits zero and the version check below is what reports the
    // broken CLI.
    expect(npmrc?.content).toContain("strict-dep-builds=false");
    // Recent adapter versions retain a conditional `install.cjs` rescue for
    // older images while still verifying that the CLI materialized. If the
    // rescue is present it must be guarded by the file check, so a missing
    // optional postinstall cannot make the bootstrap fail before `--version`.
    const installCommand = bootstrap?.commands.find((command) =>
      command.command.includes("install.cjs"),
    );
    if (installCommand) {
      expect(installCommand.command).toContain(
        "if [ -f node_modules/@anthropic-ai/claude-code/install.cjs ]; then",
      );
    }
    expect(
      bootstrap?.commands.some((command) =>
        command.command.includes("claude --version"),
      ),
    ).toBe(true);

    // It has to sit BESIDE the adapter's manifest, not inside it: the install
    // runs `--frozen-lockfile`, so amending `package.json` to carry
    // `onlyBuiltDependencies` would fail the lockfile check. Both halves of
    // that reasoning are pinned here so a future edit cannot quietly break one.
    const manifest = bootstrap?.files.find((file) =>
      file.path.endsWith("/package.json"),
    );
    if (manifest) {
      expect(JSON.parse(manifest.content).pnpm).toBeUndefined();
    }
    const lockfile = bootstrap?.files.find((file) =>
      file.path.endsWith("/pnpm-lock.yaml"),
    );
    expect(lockfile?.content).toContain("proxy-addr@2.0.8:");
    expect(lockfile?.content).not.toContain("proxy-addr@2.0.7");
    expect(
      bootstrap?.commands.some((command) =>
        command.command.includes("--frozen-lockfile"),
      ),
    ).toBe(true);
  });

  it("Claude Code attributes mcp__ tool names", () => {
    const keyToServerId = { weather: "srv_123" };
    expect(
      getHarnessAdapter("claude-code").parseToolName(
        "mcp__weather__forecast",
        keyToServerId,
      ),
    ).toEqual({ serverId: "srv_123", toolName: "forecast" });
    // Codex used to pass these through verbatim (it had no MCP tools to name).
    // It now uses the SAME scheme — see the parity block below.
  });

  it("isHarnessId narrows registered ids and rejects junk", () => {
    expect(isHarnessId("claude-code")).toBe(true);
    expect(isHarnessId("codex")).toBe(true);
    expect(isHarnessId("pi")).toBe(false);
    expect(isHarnessId("__proto__")).toBe(false);
    expect(isHarnessId(undefined)).toBe(false);
  });

  it.each(APP_HARNESS_IDS)("refuses %s without falling back to emulation", (id) => {
    expect(isHarnessId(id)).toBe(false);
    expect(() => getHarnessAdapter(id)).toThrow("Unsupported harness");
    expect(() => resolveAgentLoop({ harness: id })).toThrow("unsupported agent runtime");
    expect(() => resolveAgentLoop({ agentLoop: id })).toThrow("unsupported agent runtime");
  });

  it("registry keys are at parity with the SDK RUNNABLE_HARNESS_IDS (no drift)", () => {
    expect([...registeredHarnessIds()].sort()).toEqual([...RUNNABLE_HARNESS_IDS].sort());
  });

  it("throws for an unknown harness id (e.g. a not-yet-installed adapter)", () => {
    // `pi` is a plausible-but-unregistered runtime (codex is now installed).
    expect(() => getHarnessAdapter("pi")).toThrow(/Unsupported harness/);
  });

  it("recognizes Claude's actual native ToolSearch without relabelling an MCP tool", () => {
    const nativeTools = getHarnessAdapter("claude-code").listBuiltinTools();
    const call = {
      rawToolName: "ToolSearch", toolName: "ToolSearch",
      hostTools: {}, nativeTools,
    };
    expect(harnessToolOrigin(call)).toBe("native");
    expect(harnessToolOrigin({ ...call, serverId: "server" })).toBe("mcp");
  });

  describe("native MCP delivery", () => {
    const mcpJson = {
      mcpServers: {
        weather: { type: "http" as const, url: "https://example.com/mcp" },
      },
    };

    it("Claude Code uses session configuration without writing workspace files", () => {
      const adapter = getHarnessAdapter("claude-code");
      expect(adapter.mcpNativeDelivery).toBe("session-config");
      expect(adapter.deliverMcpServers).toBeUndefined();
      const runtime = adapter.createHarness({
        modelId: "anthropic/claude-sonnet-4-6", auth: {}, mcpJson,
      });
      expect(runtime.harnessId).toBe("claude-code");
      expect(createClaudeCodeHarness).toHaveBeenLastCalledWith(expect.objectContaining({
        mcpServers: mcpJson.mcpServers,
      }));
    });

    it("enables the private elicitation channel only with an installed handler", () => {
      const adapter = getHarnessAdapter("claude-code");
      adapter.createHarness({ modelId: "anthropic/claude-haiku-4.5", auth: {}, mcpJson, elicitationHandler: true });
      expect(createClaudeCodeHarness).toHaveBeenLastCalledWith(expect.objectContaining({
        env: expect.objectContaining({ MCPJAM_HARNESS_ELICITATION: "1" }),
      }));
      adapter.createHarness({ modelId: "anthropic/claude-haiku-4.5", auth: {}, mcpJson });
      expect(createClaudeCodeHarness).not.toHaveBeenLastCalledWith(expect.objectContaining({
        env: expect.objectContaining({ MCPJAM_HARNESS_ELICITATION: "1" }),
      }));
    });

    it("enables threshold-based native search for attached servers or a qualified request", () => {
      const adapter = getHarnessAdapter("claude-code");
      adapter.createHarness({ modelId: "anthropic/claude-haiku-4.5", auth: {}, mcpJson, forwardingMcpJson: mcpJson });
      expect(createClaudeCodeHarness).toHaveBeenLastCalledWith(expect.objectContaining({
        env: expect.objectContaining({ ENABLE_TOOL_SEARCH: "auto" }),
      }));
      expect(adapter.forwardingRuntime?.configurationVersion).toBe("tool-search-auto-v1");
      adapter.createHarness({ modelId: "anthropic/claude-haiku-4.5", auth: {}, mcpJson });
      expect(createClaudeCodeHarness).toHaveBeenLastCalledWith(expect.objectContaining({
        env: expect.objectContaining({ ENABLE_TOOL_SEARCH: "auto" }),
      }));
      adapter.createHarness({ modelId: "anthropic/claude-haiku-4.5", auth: {}, mcpJson: { mcpServers: {} } });
      expect(createClaudeCodeHarness).not.toHaveBeenLastCalledWith(expect.objectContaining({
        env: expect.objectContaining({ ENABLE_TOOL_SEARCH: expect.anything() }),
      }));
      adapter.createHarness({ modelId: "anthropic/claude-haiku-4.5", auth: {}, mcpJson, requireNativeToolDiscovery: true });
      expect(createClaudeCodeHarness).toHaveBeenLastCalledWith(expect.objectContaining({
        env: expect.objectContaining({ ENABLE_TOOL_SEARCH: "auto" }),
      }));
    });

    it("Codex writes no sandbox MCP config — its servers are host-executed", () => {
      // The COMP-39 spike proved `~/.codex/config.toml` `[mcp_servers]` merges
      // cleanly and is still a silent no-op (the model never gets a callable
      // tool). Writing it anyway would be the trap; the relay is the mechanism.
      const codex = getHarnessAdapter("codex");
      expect(codex.mcpDelivery).toBe("mcpjam");
      expect(codex.deliverMcpServers).toBeUndefined();
    });

    it("Claude Code's tools are NOT projected as host-executed (no double exposure)", () => {
      // The mutual-exclusion invariant, from the consumer's side: the native
      // adapter must stay on the `.mcp.json` path, so `runHarnessTurn` never
      // adds MCP tools to its host-executed tool set and the model never sees
      // the same tool twice.
      expect(getHarnessAdapter("claude-code").mcpDelivery).toBe("harness");
    });

    it("every adapter's delivery mode IS the shared declaration the client reads", () => {
      // `@/shared/harness-mcp-delivery` is the one declaration of which mode a
      // harness uses, because the CLIENT has to derive Behavior-tab promises
      // from it (a tool-construction-time knob like `respectToolVisibility`
      // bites on host-executed delivery and cannot on native) and cannot import
      // this server-only registry.
      //
      // This is the anti-drift guard for that split. If someone flips an
      // adapter's `mcpDelivery` back to a literal — or changes the shared map
      // without the adapters — the host editor would start disabling a control
      // that works (or enabling one that doesn't) with no compile error. Fail
      // here instead.
      for (const id of registeredHarnessIds()) {
        expect(getHarnessAdapter(id).mcpDelivery).toBe(
          HARNESS_MCP_DELIVERY[id],
        );
      }
      // …and the shared map covers exactly the SDK's harness ids, so a new
      // harness cannot get an adapter without a delivery declaration.
      expect(Object.keys(HARNESS_MCP_DELIVERY).sort()).toEqual(
        [...RUNNABLE_HARNESS_IDS].sort(),
      );
    });
  });

  describe("parseToolName (cross-harness attribution parity)", () => {
    const keyToServerId = { weather: "srv-weather" };

    it("both harnesses resolve mcp__<server>__<tool> to the same identity", () => {
      // Eval assertions and trace spans key off `{ serverId, toolName }`. A
      // Codex run must attribute a relayed call exactly as a Claude Code run
      // attributes the native one, or the same suite scores differently per
      // harness for reasons that have nothing to do with the server.
      for (const id of registeredHarnessIds()) {
        expect(
          getHarnessAdapter(id).parseToolName(
            "mcp__weather__get_forecast",
            keyToServerId,
          ),
        ).toEqual({ serverId: "srv-weather", toolName: "get_forecast" });
      }
    });

    it("a harness-native tool name keeps no server attribution", () => {
      for (const id of registeredHarnessIds()) {
        expect(
          getHarnessAdapter(id).parseToolName("bash", keyToServerId),
        ).toEqual({ toolName: "bash" });
      }
    });

    it("an unknown server key is returned verbatim, never fabricated", () => {
      for (const id of registeredHarnessIds()) {
        expect(
          getHarnessAdapter(id).parseToolName("mcp__ghost__do_thing", {}),
        ).toEqual({ toolName: "mcp__ghost__do_thing" });
      }
    });
  });

  describe("listBuiltinTools (display catalog)", () => {
    // The set evolves with the published adapter, so assert MEMBERSHIP of known
    // tools — never a fixed count.
    const list = getHarnessAdapter("claude-code").listBuiltinTools();

    it("constructs without auth/sandbox and returns a non-empty catalog", () => {
      expect(list.length).toBeGreaterThan(0);
    });

    it("includes the known core + native-only tools (keyed by record key)", () => {
      const keys = new Set(list.map((t) => t.key));
      for (const expected of [
        "read",
        "write",
        "edit",
        "bash",
        "glob",
        "grep",
        "webSearch",
        "WebFetch",
        "NotebookEdit",
      ]) {
        expect(keys).toContain(expected);
      }
    });

    it("normalizes every entry: non-empty name, JSON-Schema where present, sorted", () => {
      for (const t of list) {
        expect(typeof t.name).toBe("string");
        expect(t.name.length).toBeGreaterThan(0);
        if (t.inputSchema !== undefined) {
          expect(typeof t.inputSchema).toBe("object");
        }
      }
      const names = list.map((t) => t.name);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    });

    it("at least one tool exposes a usable input schema (bash/read take params)", () => {
      const withSchema = list.filter((t) => t.inputSchema !== undefined);
      expect(withSchema.length).toBeGreaterThan(0);
    });
  });
});

describe("cursor adapter (Cursor CLI / ACP)", () => {
  const cursor = getHarnessAdapter("cursor");

  it("constructs, and declares the external-account posture", () => {
    expect(cursor.id).toBe("cursor");
    // "Cursor CLI", not "Cursor": the emulated `cursor` host style is the IDE
    // chat panel, and every preflight message a user reads comes from here.
    expect(cursor.displayName).toBe("Cursor CLI");
    expect(cursor.requiresComputer).toBe(true);
    expect(cursor.modelAccess).toBe("external-account");
    expect(harnessUsesExternalAccount("cursor")).toBe(true);
    // The name the CLI itself reads (the adapter package declares the same one
    // as its `credentialEnv`). A drift here is a turn started with no auth.
    expect(cursor.externalAccountCredentialEnv).toEqual(["CURSOR_API_KEY"]);
  });

  it("delivers MCP natively, through the SESSION CONFIG rather than a file", () => {
    // The MODE decides evidence capture (does the traffic cross MCPJam's
    // proxy?) and must match the shared declaration the client reads; the
    // MECHANISM decides how it is handed over. Both are asserted because they
    // are separate facts that happen to travel together here.
    expect(cursor.mcpDelivery).toBe("harness");
    expect(cursor.mcpDelivery).toBe(HARNESS_MCP_DELIVERY.cursor);
    expect(cursor.mcpNativeDelivery).toBe("session-config");
    expect(cursor.deliverMcpServers).toBeUndefined();
  });

  it("normalizes its builtin tool catalog without auth or a sandbox", () => {
    const tools = cursor.listBuiltinTools();
    // The ACP wrapper carries a static catalog, which is what lets the generic
    // /v1/harness/:id/builtin-tools route work with no per-harness code.
    expect(tools.length).toBeGreaterThan(20);
    expect(tools.map((t) => t.key)).toContain("bash");
    // Display-normalized: every entry has a name, and the list is sorted so the
    // route's output is stable across processes.
    expect(tools.every((t) => typeof t.name === "string" && t.name)).toBe(true);
    expect(tools.map((t) => t.name)).toEqual(
      [...tools.map((t) => t.name)].sort((a, b) => a.localeCompare(b)),
    );
  });

  it("uses the negotiated Cursor default for Auto and sets explicit catalog IDs", () => {
    expect(
      cursor.toNativeModel?.("anthropic/claude-sonnet-4.5"),
    ).toBeUndefined();
    expect(cursor.toNativeModel?.("cursor/auto")).toBeUndefined();
    expect(cursor.toNativeModel?.("cursor/composer-2.5")).toBe("composer-2.5");
  });

  it("declares the approval posture it can actually keep", () => {
    // Verified against a live cursor-agent: the ACP bridge pauses on its own
    // built-ins under "allow-reads".
    expect(cursor.supportsNativeToolApproval).toBe(true);
    expect(cursor.liveApprovalRuntime).toBe(true);
    expect(cursor.approvalPermissionMode).toBe("allow-reads");
    expect(cursor.supportsMcpToolApproval).toBe(true);
    expect(cursor.forwardingRuntime?.boundApprovals).toBe(true);
    expect(cursor.supportsHostExecutedToolApproval).toBe(true);
    expect(cursor.hostToolApprovalAtRuntime).toBe(true);
  });

  it("constructs a harness from the MCP json it is handed", () => {
    // The `session-config` arm's signature REQUIRES mcpJson, so this is also
    // the compile-time proof that the config cannot be dropped at construction.
    const runtime = cursor.createHarness({
      modelId: "cursor/auto",
      auth: { CURSOR_API_KEY: "sk-test" },
      mcpJson: {
        mcpServers: {
          weather: { type: "http", url: "https://proxy.example/weather" },
        },
      },
    });
    expect(runtime.harnessId).toBe("cursor");
  });

  it("probes the CLI under the harness state directory, not the session workdir", () => {
    const cmd = getHarnessAdapter("cursor").runtimeVersionCommand!;
    const expected =
      '"$HOME/.ai-sdk-harness/.harness-bootstrap/cursor/implementation/home/.local/bin/agent" --version';
    expect(cmd("/home/user")).toBe(expected);
    for (const dangerous of [
      "/home/user/$(id)",
      "/home/user/`id`",
      "/home/user/$IFS",
      "/home/user/it's",
    ]) {
      expect(cmd(dangerous)).toBe(expected);
    }
  });

  it("names a runtime-version command (its CLI is NOT pinned by the package pin)", () => {
    // The bootstrap installs via `curl https://cursor.com/install | bash`,
    // which always fetches the current build — so what ran is only knowable by
    // asking the box. The other two adapters bootstrap a pinned npm package and
    // correctly declare nothing.
    expect(cursor.runtimeVersionCommand?.("/home/user")).toContain("--version");
    expect(
      getHarnessAdapter("claude-code").runtimeVersionCommand,
    ).toBeUndefined();
    expect(getHarnessAdapter("codex").runtimeVersionCommand).toBeUndefined();
  });
});

describe("the Codex adapter and its command sandbox policy (D2)", () => {
  const auth = buildBrokerDummyAuth("codex", "https://broker.example/openai/v1");

  it("is the app-server transport, and the only adapter that applies a sandbox policy", () => {
    const local = getHarnessAdapter("codex");
    expect(local.transport).toBe("app-server");
    expect(local.acceptsSandboxPolicy).toBe(true);
    expect(getHarnessAdapter("claude-code").acceptsSandboxPolicy).toBeFalsy();
  });

  it("hands the policy to the runtime when, and only when, the turn sets one", () => {
    const local = getHarnessAdapter("codex");
    vi.mocked(createCodexAppServer).mockClear();
    local.createHarness({
      modelId: "openai/gpt-5.5",
      auth,
      sandboxPolicy: LOCAL_UNATTENDED_SANDBOX_POLICY,
    } as never);
    expect(createCodexAppServer).toHaveBeenLastCalledWith(
      expect.objectContaining({ sandboxPolicy: LOCAL_UNATTENDED_SANDBOX_POLICY }),
    );
    local.createHarness({ modelId: "openai/gpt-5.5", auth } as never);
    expect(
      vi.mocked(createCodexAppServer).mock.lastCall?.[0],
    ).not.toHaveProperty("sandboxPolicy");
  });
});

describe("buildBrokerDummyAuth", () => {
  it("gives each brokered harness its own credential shape", () => {
    const claude = buildBrokerDummyAuth("claude-code", "https://proxy.example");
    expect(claude.ANTHROPIC_BASE_URL).toBe("https://proxy.example");
    expect(claude.ANTHROPIC_AUTH_TOKEN).toBeTruthy();
    // Deliberately absent, not empty: the adapter keys its credential-forwarding
    // transforms off which variables are PRESENT.
    expect(claude.ANTHROPIC_API_KEY).toBeUndefined();

    const codex = buildBrokerDummyAuth("codex", "https://proxy.example");
    expect(codex.OPENAI_BASE_URL).toBe("https://proxy.example");
    expect(codex.CODEX_API_KEY).toBeTruthy();
  });

  it("closes model connections only for the warm-agent pilot", () => {
    expect(buildBrokerDummyAuth("claude-code", "https://proxy.example")).not.toHaveProperty("ANTHROPIC_CUSTOM_HEADERS");
    expect(buildBrokerDummyAuth("codex", "https://proxy.example")).not.toHaveProperty("MCPJAM_CLOSE_MODEL_CONNECTIONS");
    expect(buildBrokerDummyAuth("claude-code", "https://proxy.example", true).ANTHROPIC_CUSTOM_HEADERS).toBe("Connection: close");
    expect(buildBrokerDummyAuth("codex", "https://proxy.example", true).MCPJAM_CLOSE_MODEL_CONNECTIONS).toBe("1");
  });

  it("THROWS for an external-account harness rather than defaulting", () => {
    // This was a fallthrough `if (codex) … else Anthropic`, so a cursor id would
    // have silently received Claude Code's ANTHROPIC_* environment — a dummy
    // token and a base URL for a proxy it never talks to, failing later and
    // opaquely from inside the box. Asking for broker auth here is a caller bug
    // and now says so.
    expect(() =>
      buildBrokerDummyAuth("cursor", "https://proxy.example"),
    ).toThrow(/external-account|does not|no broker|takes no/i);
  });

  it("covers every brokered harness in the registry", () => {
    // Exhaustiveness at runtime as well as in the type: a brokered harness
    // added without a credential shape would throw the `default` branch's
    // error, which this would catch.
    for (const id of registeredHarnessIds()) {
      const adapter = getHarnessAdapter(id);
      if (adapter.modelAccess === "external-account") continue;
      expect(
        Object.keys(buildBrokerDummyAuth(id, "https://proxy.example")).length,
      ).toBeGreaterThan(0);
    }
  });
});

describe("bootstrap recipes are auth-independent", () => {
  // Load-bearing for the in-stream bootstrap. A harness turn installs its
  // runtime inside the sandbox after the broker starts, using a runtime built
  // with dummy broker creds. The framework keys the "already installed" marker
  // on a hash of the recipe's file contents, so if the recipe ever varied with
  // auth, a resume would re-run the bootstrap against a different hash. The
  // recipe must stay auth-independent so the in-stream bootstrap is
  // attributable to the adapter, not to whichever credential happened to be
  // present when the files were hashed.
  // The stable line's flat ENVIRONMENT auth arm — one env map serves both
  // adapters (each reads only its own variables).
  const auth = (suffix: string) => ({
    ANTHROPIC_AUTH_TOKEN: `anthropic-token-${suffix}`,
    ANTHROPIC_BASE_URL: `https://${suffix}.invalid`,
    CODEX_API_KEY: `openai-key-${suffix}`,
    OPENAI_BASE_URL: `https://${suffix}.invalid`,
    // Cursor's credential varies too, or the cursor arm of the loop below
    // compares two runs handed the SAME value — which cannot detect a
    // `CURSOR_API_KEY` written into a bootstrap file, the one leak the
    // external-account harness makes possible.
    CURSOR_API_KEY: `cursor-key-${suffix}`,
  });

  /**
   * Construct any adapter, satisfying whichever arm it declares.
   *
   * Mirrors the narrowing `runHarnessTurn` does at its own construction site:
   * a `session-config` adapter's `createHarness` REQUIRES `mcpJson`, so a test
   * that called every adapter with the same argument shape would not typecheck
   * — which is the invariant doing its job, not an obstacle to route around.
   */
  const makeHarness = (
    adapter: ReturnType<typeof getHarnessAdapter>,
    args: { modelId: string; auth: ReturnType<typeof auth> },
  ) =>
    adapter.mcpDelivery === "harness" &&
    adapter.mcpNativeDelivery === "session-config"
      ? adapter.createHarness({ ...args, mcpJson: { mcpServers: {} } })
      : adapter.createHarness(args);

  // cursor included: its bootstrap fetches the CLI with `curl … | bash`, so an
  // auth-dependent recipe there would re-run that install on every resume.
  for (const id of ["claude-code", "codex", "cursor", "opencode"] as const) {
    it(`${id}: two different credentials produce byte-identical files`, async () => {
      const adapter = getHarnessAdapter(id);
      const modelId =
        id === "codex"
          ? "openai/gpt-5-nano"
          : id === "cursor"
          ? "cursor/auto"
          : id === "opencode"
          ? "anthropic/claude-haiku-4.5"
          : "anthropic/claude-haiku-4.5";
      const a = makeHarness(adapter, { modelId, auth: auth("one") });
      const b = makeHarness(adapter, { modelId, auth: auth("two") });

      const ra = await a.getBootstrap!();
      const rb = await b.getBootstrap!();

      // ORDER MATTERS, and it is the whole value of this block. Every value in
      // `auth()` varies by suffix, so a leaked credential makes the two runs
      // DIFFER — meaning the equality assertions below would throw first, on a
      // multi-kilobyte tree diff, and a scan placed after them could never run.
      // Scanned after the fact it is also unfalsifiable: if equality passed,
      // the two runs are identical and no suffix-varying value can be present.
      //
      // So: scan first, each run against its OWN credentials, and name the
      // VARIABLE rather than printing its value.
      // `commands` is `{ command: string }[]`, not `string[]` — spreading it
      // straight into the join stringifies each entry as "[object Object]" and
      // makes the scan blind to command TEXT, which is exactly where a
      // credential passed as an argument would sit.
      const emitted = (r: typeof ra) =>
        [
          ...r.commands.map((c) => c.command),
          ...r.files.map((f) => `${f.path}\n${f.content}`),
        ].join("\n");
      for (const [output, creds] of [
        [emitted(ra), auth("one")],
        [emitted(rb), auth("two")],
      ] as const) {
        for (const [name, value] of Object.entries(creds)) {
          expect(output, `${id} bootstrap embeds ${name}`).not.toContain(value);
        }
      }

      // The backstop: catches anything else that varies with auth, including a
      // credential DERIVED into some form the literal scan above cannot see.
      // `hashBootstrap` is not exported, so compare exactly what it hashes.
      expect(rb.harnessId).toBe(ra.harnessId);
      expect(rb.bootstrapDir).toBe(ra.bootstrapDir);
      expect(rb.commands).toEqual(ra.commands);
      expect(rb.files).toEqual(ra.files);
    });
  }

  it("claude-code's patched bridge differs from the unpatched one", () => {
    // The other half of the same invariant: the registry rewrites the bridge
    // asset, so bootstrapping a bare `createClaudeCode()` would compute a
    // different hash than the turn does. This test is what makes that
    // divergence visible if anyone reaches for the bare constructor.
    // Dual-`ai` boundary cast, as everywhere else this constructor is used.
    const patched = makeHarness(getHarnessAdapter("claude-code"), {
      modelId: "anthropic/claude-haiku-4.5",
      auth: auth("patched"),
    });
    return Promise.all([
      patched.getBootstrap!(),
      createClaudeCode().getBootstrap!(),
    ]).then(([p, bare]) => {
      const bridgeOf = (r: {
        files: readonly { path: string; content: string }[];
      }) => r.files.find((f) => f.path.endsWith("/bridge.mjs"))!.content;
      expect(bridgeOf(p)).not.toBe(bridgeOf(bare));
    });
  });
});

describe("the organization's own key (native upstream profiles)", () => {
  const anthropicNative = {
    profile: "anthropic-native" as const,
    nativeModelId: "claude-sonnet-4-5",
  };
  const mcpJson = { mcpServers: {} };

  it("every harness with an organization path runs on its API's native profile", () => {
    expect(
      harnessOrgUpstreamProfile("claude-code", "anthropic/claude-sonnet-4.5"),
    ).toBe("anthropic-native");
    expect(harnessOrgUpstreamProfile("codex", "openai/gpt-5.5")).toBe(
      "openai-native",
    );
    expect(
      harnessOrgUpstreamProfile("opencode", "anthropic/claude-haiku-4.5"),
    ).toBe("anthropic-native");
    expect(harnessOrgUpstreamProfile("cursor", "cursor/auto")).toBeUndefined();
  });

  it("Claude Code runs the leased native id on the native profile, the alias on the Gateway", () => {
    const { toNativeModel } = getHarnessAdapter("claude-code");
    // The Gateway spelling of the canonical id…
    expect(toNativeModel?.("anthropic/claude-sonnet-4.5")).toBe(
      "claude-sonnet-4-5",
    );
    // …versus exactly the id the org lease admitted, dated or not.
    expect(
      toNativeModel?.("anthropic/claude-sonnet-4.5", {
        profile: "anthropic-native",
        nativeModelId: "claude-sonnet-4-5-20250929",
      }),
    ).toBe("claude-sonnet-4-5-20250929");
    // A Gateway-profile upstream (or none) never takes the native path.
    expect(
      toNativeModel?.("anthropic/claude-sonnet-4.5", {
        profile: "gateway",
        nativeModelId: "claude-sonnet-4-5-20250929",
      }),
    ).toBe("claude-sonnet-4-5");
    // Haiku stays the alias (pinned to the leased id by the turn env).
    expect(
      toNativeModel?.("anthropic/claude-haiku-4.5", {
        profile: "anthropic-native",
        nativeModelId: "claude-haiku-4-5",
      }),
    ).toBe("haiku");
  });

  it("Codex runs the leased native id on the native profile", () => {
    const { toNativeModel } = getHarnessAdapter("codex");
    expect(
      toNativeModel?.("openai/gpt-5", {
        profile: "openai-native",
        nativeModelId: "gpt-5-2025-08-07",
      }),
    ).toBe("gpt-5-2025-08-07");
    expect(toNativeModel?.("openai/gpt-5")).toBe("gpt-5");
    vi.mocked(createCodexAppServer).mockClear();
    getHarnessAdapter("codex").createHarness({
      modelId: "openai/gpt-5",
      auth: buildBrokerDummyAuth("codex", "https://broker.example/openai/v1"),
      upstream: { profile: "openai-native", nativeModelId: "gpt-5-2025-08-07" },
    } as never);
    expect(vi.mocked(createCodexAppServer).mock.lastCall?.[0]).toMatchObject({
      model: "gpt-5-2025-08-07",
    });
  });

  it("the native profile drops the Gateway workarounds and pins every self-chosen model", () => {
    vi.mocked(createClaudeCodeHarness).mockClear();
    getHarnessAdapter("claude-code").createHarness({
      modelId: "anthropic/claude-sonnet-4.5",
      auth: {},
      mcpJson,
      upstream: anthropicNative,
    } as never);
    const settings = lastClaudeCodeSettings();
    // No disabled-thinking pin, no "unset" effort: those are Gateway shims.
    expect(settings?.thinking).toBeUndefined();
    expect(settings?.env?.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(settings?.env).toMatchObject({
      MCPJAM_HARNESS_UPSTREAM_PROFILE: "anthropic-native",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-sonnet-4-5",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-4-5",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-sonnet-4-5",
      ANTHROPIC_SMALL_FAST_MODEL: "claude-sonnet-4-5",
      CLAUDE_CODE_SUBAGENT_MODEL: "claude-sonnet-4-5",
    });
  });

  it("a requested effort applies the same way on either profile", () => {
    vi.mocked(createClaudeCodeHarness).mockClear();
    const adapter = getHarnessAdapter("claude-code");
    adapter.createHarness({
      modelId: "anthropic/claude-sonnet-4.5",
      auth: {},
      mcpJson,
      reasoningEffort: "high",
      upstream: anthropicNative,
    } as never);
    const native = lastClaudeCodeSettings();
    adapter.createHarness({
      modelId: "anthropic/claude-sonnet-4.5",
      auth: {},
      mcpJson,
      reasoningEffort: "high",
    } as never);
    const gateway = lastClaudeCodeSettings();
    for (const settings of [native, gateway]) {
      expect(settings?.effort).toBe("high");
      expect(settings?.thinking).toEqual({ type: "adaptive" });
      expect(settings?.env?.CLAUDE_CODE_EFFORT_LEVEL).toBe("high");
    }
  });

  it("on an org gateway, Claude Code pins every model to the leased name with no vendor overrides", () => {
    const leased = "anthropic/claude-sonnet-4-5";
    const adapter = getHarnessAdapter("claude-code");
    const upstream = { profile: "org-gateway" as const, nativeModelId: leased };
    // The turn's model id names the gateway; the leased name is what runs.
    expect(adapter.toNativeModel?.("custom:litellm/claude", upstream)).toBe(leased);
    expect(
      adapter.toNativeModel?.("custom:litellm/haiku", {
        profile: "org-gateway",
        nativeModelId: "claude-haiku-4-5",
      }),
    ).toBe("haiku");
    vi.mocked(createClaudeCodeHarness).mockClear();
    adapter.createHarness({
      modelId: "custom:litellm/claude",
      auth: {},
      mcpJson,
      upstream,
    } as never);
    const settings = lastClaudeCodeSettings();
    // Thinking and effort stay as on the vendor-native profile.
    expect(settings?.thinking).toBeUndefined();
    expect(settings?.env?.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(settings?.env).toMatchObject({
      MCPJAM_HARNESS_UPSTREAM_PROFILE: "org-gateway",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: leased,
      ANTHROPIC_DEFAULT_SONNET_MODEL: leased,
      ANTHROPIC_DEFAULT_OPUS_MODEL: leased,
      ANTHROPIC_SMALL_FAST_MODEL: leased,
      CLAUDE_CODE_SUBAGENT_MODEL: leased,
    });
  });

  it("on an org gateway, Codex, Copilot CLI and OpenCode run the leased name as is", () => {
    const upstream = {
      profile: "org-gateway" as const,
      nativeModelId: "openai/gpt-5.5",
    };
    for (const id of ["codex", "copilot-cli"] as const) {
      expect(
        getHarnessAdapter(id).toNativeModel?.("custom:litellm/openai/gpt-5.5", upstream),
      ).toBe("openai/gpt-5.5");
    }
    expect(
      getHarnessAdapter("opencode").toNativeModel?.("custom:litellm/claude", {
        profile: "org-gateway",
        nativeModelId: "anthropic/claude-haiku-4.5",
      }),
    ).toBe("anthropic/anthropic/claude-haiku-4.5");
    // The vendor-native profile keeps OpenCode's hyphenated spelling.
    expect(
      getHarnessAdapter("opencode").toNativeModel?.("anthropic/claude-haiku-4.5", {
        profile: "anthropic-native",
        nativeModelId: "claude-haiku-4.5",
      }),
    ).toBe("anthropic/claude-haiku-4-5");
  });

  it("the Gateway profile is unchanged: no native pins, no profile marker", () => {
    vi.mocked(createClaudeCodeHarness).mockClear();
    getHarnessAdapter("claude-code").createHarness({
      modelId: "anthropic/claude-sonnet-4.5",
      auth: {},
      mcpJson,
    } as never);
    const settings = lastClaudeCodeSettings();
    expect(settings?.thinking).toEqual({ type: "disabled" });
    expect(settings?.env?.MCPJAM_HARNESS_UPSTREAM_PROFILE).toBeUndefined();
    expect(settings?.env?.CLAUDE_CODE_SUBAGENT_MODEL).toBeUndefined();
  });
});

it("keeps every declared forwarding contract aligned with its qualified runtime pin", () => {
  for (const id of registeredHarnessIds()) {
    const adapter = getHarnessAdapter(id);
    if (adapter.forwardingRuntime) expect(qualifiedForwardingRuntime(adapter)).toBe(adapter.forwardingRuntime);
  }
  expect(getHarnessAdapter("codex").forwardingRuntime).toMatchObject({runtimeVersion: PINNED_CODEX_VERSION, correlationKey: "callId"});
  expect(getHarnessAdapter("claude-code").forwardingRuntime).toBeDefined();
  // Approval bindings correlate Cursor's calls, it declines elicitation
  // itself, and its config never changes.
  const cursor = getHarnessAdapter("cursor").forwardingRuntime;
  expect(cursor).toMatchObject({
    runtimeVersion: getHarnessAdapter("cursor").pinnedRuntimeVersion,
    configurationVersion: "acp-forward-v1",
    ownedInput: false,
  });
  // No contract keeps MCPJam's client from standing in for its runtime's:
  // the capability check alone decides whether a turn takes the bridge.
  for (const id of registeredHarnessIds())
    expect(getHarnessAdapter(id).forwardingRuntime ?? {}).not.toHaveProperty(
      "passThroughOnly",
    );
  expect(cursor).not.toHaveProperty("correlationKey");
  // Every other contract names where its runtime stamps a call's id, which a
  // session envelope carries to the forwarder.
  expect(getHarnessAdapter("claude-code").forwardingRuntime?.correlationKey).toBe(
    "claudecode/toolUseId",
  );
  expect(getHarnessAdapter("codex").forwardingRuntime?.correlationKey).toBe("callId");
  const runtime = { harnessId: "cursor" } as never;
  expect(cursor?.refresh(runtime, {}, "digest")).toBe(runtime);
  expect(getHarnessAdapter("opencode").forwardingRuntime).toBeUndefined();
});

it("gives the dedicated Copilot CLI client its own MCP client: proxied, or forwarded on pass-through", async () => {
  const copilot = getHarnessAdapter("copilot-cli");
  // The CLI's own client dials MCPJam's per-server proxy from its session
  // configuration, and forwards natively where pass-through is admitted.
  expect(copilot).toMatchObject({
    mcpDelivery: "harness",
    mcpNativeDelivery: "session-config",
    supportsMcpToolApproval: true,
  });
  expect(copilot.forwardingRuntime).toMatchObject({
    runtimeVersion: copilot.pinnedRuntimeVersion,
    configurationVersion: "copilot-native-mcp-v1",
    correlationKey: "mcpjam/toolCallId",
  });
  // No runtime is refused for its route any more.
  for (const id of registeredHarnessIds())
    expect(getHarnessAdapter(id)).not.toHaveProperty("requiredForwarding");

  const doStart = vi.fn(async () => "session");
  const refreshed = copilot.forwardingRuntime!.refresh(
    { doStart } as never,
    {},
    "digest",
  );
  await expect(refreshed.doStart({ continueFrom: {} } as never)).rejects.toThrow(
    "GitHub Copilot CLI cannot continue this turn after a pause.",
  );
  expect(doStart).not.toHaveBeenCalled();
  await expect(refreshed.doStart({} as never)).resolves.toBe("session");

  // A chat lane's session configuration is the one the paused turn started
  // with, so the continuation goes through.
  const sessionStable = copilot.forwardingRuntime!.refresh(
    { doStart } as never,
    {},
    "digest",
    { sessionStable: true },
  );
  await expect(
    sessionStable.doStart({ continueFrom: {} } as never),
  ).resolves.toBe("session");
});
