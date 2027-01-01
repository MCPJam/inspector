import { describe, expect, it } from "vitest";
import {
  MCPJAM_TRACE_CONTEXT_EXTENSION_ID,
  resolveHostTraceContext,
} from "../src/host-config/trace-context-policy.js";
import {
  HOST_TEMPLATE_IDS,
  seedHostTemplate,
} from "../src/host-config/templates/index.js";
import { BUNDLED_HOST_COMPAT_CATALOG } from "../src/host-compat/catalog.generated.js";
import { getCatalogTemplate } from "../src/host-compat/catalog.js";

const withSetting = (entry: unknown, host: Record<string, unknown> = {}) => ({
  ...host,
  mcpProfile: {
    profileVersion: 1,
    extensions: { [MCPJAM_TRACE_CONTEXT_EXTENSION_ID]: entry },
  },
});

describe("resolveHostTraceContext", () => {
  it("sends with no host: MCPJam's own profile", () => {
    expect(resolveHostTraceContext(undefined)).toEqual({ toolCalls: true });
    expect(resolveHostTraceContext(null)).toEqual({ toolCalls: true });
  });

  it("sends only for an explicit { toolCalls: true }", () => {
    expect(resolveHostTraceContext(withSetting({ toolCalls: true }))).toEqual({
      toolCalls: true,
    });
    expect(resolveHostTraceContext(withSetting({ toolCalls: false }))).toEqual({
      toolCalls: false,
    });
  });

  it.each([
    ["no profile", {}],
    ["a profile with no extensions", { mcpProfile: { profileVersion: 1 } }],
    [
      "extensions without the setting",
      { mcpProfile: { extensions: { "com.mcpjam/events": {} } } },
    ],
  ])("sends nothing when the setting is absent: %s", (_label, host) => {
    expect(resolveHostTraceContext(host)).toEqual({ toolCalls: false });
  });

  it.each([
    ["an empty entry", {}],
    ["a string", "on"],
    ["true", true],
    ["an array", [{ toolCalls: true }]],
    ["a non-boolean", { toolCalls: "true" }],
    ["another key", { enabled: true }],
    ["an extra key", { toolCalls: true, tracestate: true }],
  ])("sends nothing for a malformed entry: %s", (_label, entry) => {
    expect(resolveHostTraceContext(withSetting(entry))).toEqual({
      toolCalls: false,
    });
  });

  it.each([
    ["a profile that is not an object", { mcpProfile: "x" }],
    ["extensions that are not an object", { mcpProfile: { extensions: [] } }],
    [
      "a profile with an exotic prototype",
      { mcpProfile: Object.create({ extensions: {} }) },
    ],
  ])("sends nothing for a malformed profile: %s", (_label, host) => {
    expect(resolveHostTraceContext(host)).toEqual({ toolCalls: false });
  });

  it.each([
    ["harness", { harness: "claude-code" }],
    ["agentLoop", { agentLoop: "codex" }],
  ])("a vendor %s never sends, whatever it saves", (_label, host) => {
    expect(
      resolveHostTraceContext(withSetting({ toolCalls: true }, host))
    ).toEqual({ toolCalls: false });
  });

  it.each([
    ["an empty agentLoop", { agentLoop: "", harness: "claude-code" }],
    ["a false agentLoop", { agentLoop: false, harness: "claude-code" }],
  ])(
    "a harness still never sends beside %s, which is not nullish",
    (_label, host) => {
      expect(
        resolveHostTraceContext(withSetting({ toolCalls: true }, host))
      ).toEqual({ toolCalls: false });
    }
  );

  it("a host with neither field honours its saved setting", () => {
    expect(
      resolveHostTraceContext(
        withSetting({ toolCalls: true }, { agentLoop: null, harness: null })
      )
    ).toEqual({ toolCalls: true });
  });

  it("follows the emulated product on the built-in templates", () => {
    const sends = HOST_TEMPLATE_IDS.filter(
      (id) => resolveHostTraceContext(seedHostTemplate(id)).toolCalls
    );
    expect(sends.sort()).toEqual(["goose", "mcpjam", "vscode"]);
  });
});

// A client seeded from the SDK and the same client from the backend catalog
// must send the same way, or which one a user picked would change the bytes.
describe("trace context setting parity between SDK templates and the catalog", () => {
  const shared = HOST_TEMPLATE_IDS.filter(
    (id) => getCatalogTemplate(BUNDLED_HOST_COMPAT_CATALOG, id) !== undefined
  );

  it("compares the three templates that send", () => {
    for (const id of ["mcpjam", "vscode", "goose"]) {
      expect(shared).toContain(id);
    }
  });

  it.each(shared)("%s saves the catalog's setting", (id) => {
    const catalog = getCatalogTemplate(BUNDLED_HOST_COMPAT_CATALOG, id);
    const read = (host: unknown) =>
      (host as { mcpProfile?: { extensions?: Record<string, unknown> } })
        .mcpProfile?.extensions?.[MCPJAM_TRACE_CONTEXT_EXTENSION_ID];
    expect(read(seedHostTemplate(id))).toEqual(read(catalog));
    expect(resolveHostTraceContext(seedHostTemplate(id))).toEqual(
      resolveHostTraceContext(catalog)
    );
  });
});
