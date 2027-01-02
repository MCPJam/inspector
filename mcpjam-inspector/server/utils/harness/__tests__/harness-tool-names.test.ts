import { describe, expect, it } from "vitest";
import {
  findHarnessToolNameCollisions,
  HarnessToolNameCollisionError,
  gatewayToolNameTarget,
  identifyHarnessTool,
  registerHostToolNames,
} from "../harness-tool-names";
import { runtimeToolNameSegment } from "../mcp-config";

const BITS = [
  "cad.tray",
  "cad.library",
  "settings.read",
  "settings.update",
  "ping",
];

describe("user tool names", () => {
  it.each(["anthropic", "unknown"])("preserves Claude Code tools at and beyond the qualified limit with %s", (provider) => {
    const fit = "x".repeat(97);
    const tools = [fit, fit + "a", fit + "b"];
    const names = registerHostToolNames(
      tools.map((toolName) => ({ serverId: "shop", toolName, baseName: "mcp__shop__" + toolName })),
      { harness: "claude-code", provider },
    );
    expect(names.wireName("shop", fit)).toBe("mcp__shop__" + fit);
    expect(names.renames.map((r) => r.originalName)).toEqual(tools.slice(1));
    expect(names.renames[0].reasons).toEqual([
      "claude-code-qualified-length", "collision", "rule-claude-code",
    ]);
    for (const toolName of tools) {
      const wire = names.wireName("shop", toolName);
      expect(("mcp__harness-tools__" + wire).length).toBe(128);
      expect(names.registry.get(wire)).toEqual({ serverId: "shop", toolName });
    }
  });

  it.each(["codex", "copilot-cli"] as const)("keeps %s routing prefixes out of warnings", (harness) => {
    const toolName = "a".repeat(128);
    const baseName = "mcp__shop__" + toolName;
    const names = registerHostToolNames([{ serverId: "shop", toolName, baseName }], {
      harness, provider: "openai",
    });
    expect(names.wireName("shop", toolName)).toBe(baseName);
    expect(names.renames).toEqual([]);
  });

  it.each([
    ["claude-code", "anthropic"],
    ["codex", "openai"],
  ] as const)(
    "uses the API the %s harness speaks to a gateway",
    (harness, provider) => {
      const entries = [
        {
          serverId: "shop",
          toolName: "item.search",
          baseName: "mcp__shop__item.search",
        },
      ];
      const names = registerHostToolNames(
        entries,
        gatewayToolNameTarget(harness),
      );
      expect(names.renames[0].reasons).toContain("rule-" + provider);
      expect(names.registry.get("mcp__shop__item_search")).toEqual({
        serverId: "shop",
        toolName: "item.search",
      });
    },
  );

  it("applies the harness character rule separately from the model limit", () => {
    const entries = [{ serverId: "shop", toolName: "a.b", baseName: "mcp__shop__a.b" }];
    expect(registerHostToolNames(entries, { provider: "google" }).renames).toEqual([]);
    expect(registerHostToolNames(entries, { provider: "unknown" }).renames).toEqual([]);
    const projected = registerHostToolNames(entries, { harness: "claude-code" });
    expect(projected.renames).toEqual([
      { originalName: "a.b", modelName: "a_b", reasons: ["dots", "rule-claude-code"] },
    ]);
  });
});

describe("runtimeToolNameSegment", () => {
  it("replaces each character Claude Code rejects with an underscore", () => {
    expect(runtimeToolNameSegment("cad.tray")).toBe("cad_tray");
    expect(runtimeToolNameSegment("a b/c:d")).toBe("a_b_c_d");
    expect(runtimeToolNameSegment("keep-this_1")).toBe("keep-this_1");
  });
});

describe("findHarnessToolNameCollisions", () => {
  it("lets dotted names through when no two on a server merge", () => {
    expect(
      findHarnessToolNameCollisions("claude-code", new Map([["bits", BITS]])),
    ).toEqual([]);
  });

  it("reports tools on one server that Claude Code shows under one name", () => {
    const collisions = findHarnessToolNameCollisions(
      "claude-code",
      new Map([["shop", ["a_b", "a.b", "other"]]]),
    );
    expect(collisions).toEqual([
      { serverId: "shop", toolNames: ["a.b", "a_b"] },
    ]);
    expect(new HarnessToolNameCollisionError(collisions).message).toBe(
      "Claude Code can't run `a.b` and `a_b` in one turn because it gives them the same name. Rename one of them on its server, or run this client on MCPJam Harness.",
    );
  });

  it("names every group in one message", () => {
    expect(
      new HarnessToolNameCollisionError([
        { serverId: "shop", toolNames: ["a.b", "a:b", "a_b"] },
        { serverId: "docs", toolNames: ["x.y", "x_y"] },
      ]).message,
    ).toBe(
      "Claude Code can't run `a.b`, `a:b` and `a_b`, or `x.y` and `x_y` in one turn because it gives them the same name. Rename one of them on its server, or run this client on MCPJam Harness.",
    );
  });

  it("ignores the same names on different servers", () => {
    expect(
      findHarnessToolNameCollisions(
        "claude-code",
        new Map([
          ["one", ["a.b"]],
          ["two", ["a_b"]],
        ]),
      ),
    ).toEqual([]);
  });

  it("reports nothing for runtimes MCPJam names tools for", () => {
    const names = new Map([["shop", ["a_b", "a.b"]]]);
    expect(findHarnessToolNameCollisions("opencode", names)).toEqual([]);
    expect(findHarnessToolNameCollisions("codex", names)).toEqual([]);
  });
});

describe("registerHostToolNames", () => {
  it("registers valid names and maps each back to its server and tool", () => {
    const names = registerHostToolNames([
      {
        serverId: "bits",
        toolName: "cad.tray",
        baseName: "mcp__bits__cad.tray",
      },
      { serverId: "bits", toolName: "ping", baseName: "mcp__bits__ping" },
    ], { provider: "anthropic" });
    expect(names.wireName("bits", "cad.tray")).toBe("mcp__bits__cad_tray");
    expect(names.wireName("bits", "ping")).toBe("mcp__bits__ping");
    expect([...names.registry]).toEqual([
      ["mcp__bits__cad_tray", { serverId: "bits", toolName: "cad.tray" }],
      ["mcp__bits__ping", { serverId: "bits", toolName: "ping" }],
    ]);
  });

  it("keeps a colliding pair distinct with a suffix", () => {
    const names = registerHostToolNames([
      { serverId: "shop", toolName: "a.b", baseName: "mcp__shop__a.b" },
      { serverId: "shop", toolName: "a_b", baseName: "mcp__shop__a_b" },
    ], { provider: "anthropic" });
    const dotted = names.wireName("shop", "a.b");
    const underscored = names.wireName("shop", "a_b");
    expect(dotted).not.toBe(underscored);
    expect(names.registry.get(dotted)).toEqual({
      serverId: "shop",
      toolName: "a.b",
    });
    expect(names.registry.get(underscored)).toEqual({
      serverId: "shop",
      toolName: "a_b",
    });
  });

  it("truncates long names and still maps them back", () => {
    const toolName = `report.${"x".repeat(122)}`;
    const names = registerHostToolNames([
      { serverId: "bits", toolName, baseName: `mcp__bits__${toolName}` },
    ], { provider: "openai" });
    const wire = names.wireName("bits", toolName);
    expect(wire).toBe("mcp__bits__" + "report_" + "x".repeat(121));
    expect(names.registry.get(wire)).toEqual({ serverId: "bits", toolName });
  });

  it("throws for a tool it never registered", () => {
    const names = registerHostToolNames([]);
    expect(() => names.wireName("bits", "cad.tray")).toThrow(
      "No registered harness tool name for bits/cad.tray",
    );
  });
});

describe("identifyHarnessTool", () => {
  const serverToolNames = (serverId: string) =>
    serverId === "bits" ? BITS : [];
  const noRegistry = new Map();

  it("uses the registered identity before any parsed attribution", () => {
    const hostToolRegistry = new Map([
      ["mcp__bits__cad_tray", { serverId: "bits", toolName: "cad.tray" }],
    ]);
    expect(
      identifyHarnessTool({
        rawToolName: "mcp__bits__cad_tray",
        attributed: { serverId: "wrong", toolName: "cad_tray" },
        hostToolRegistry,
        serverToolNames,
      }),
    ).toEqual({ serverId: "bits", toolName: "cad.tray" });
  });

  it("uses the registered name Cursor wraps in the call's input", () => {
    const hostToolRegistry = new Map([
      ["mcp__shop__a_b", { serverId: "shop", toolName: "a_b" }],
      ["mcp__shop__a_b_2", { serverId: "shop", toolName: "a.b" }],
    ]);
    expect(
      identifyHarnessTool({
        rawToolName: "acp_tool_call",
        input: {
          providerIdentifier: "ai-sdk-harness-tools",
          toolName: "mcp__shop__a_b_2",
          args: {},
        },
        attributed: { serverId: "shop", toolName: "a_b_2" },
        hostToolRegistry,
        serverToolNames: () => ["a.b", "a_b"],
      }),
    ).toEqual({ serverId: "shop", toolName: "a.b" });
  });

  it("ignores a wrapped name from any other channel", () => {
    const hostToolRegistry = new Map([
      ["mcp__shop__a_b_2", { serverId: "shop", toolName: "a.b" }],
    ]);
    expect(
      identifyHarnessTool({
        rawToolName: "acp_tool_call",
        input: { providerIdentifier: "forged", toolName: "mcp__shop__a_b_2" },
        attributed: { toolName: "mcp__shop__a_b_2" },
        hostToolRegistry,
        serverToolNames: () => [],
      }),
    ).toEqual({ toolName: "mcp__shop__a_b_2" });
  });

  it("maps Claude Code's renamed tool back to the server's tool", () => {
    expect(
      identifyHarnessTool({
        rawToolName: "mcp__bits__cad_tray",
        attributed: { serverId: "bits", toolName: "cad_tray" },
        hostToolRegistry: noRegistry,
        serverToolNames,
      }),
    ).toEqual({ serverId: "bits", toolName: "cad.tray" });
  });

  it("keeps an exact match", () => {
    expect(
      identifyHarnessTool({
        rawToolName: "mcp__bits__ping",
        attributed: { serverId: "bits", toolName: "ping" },
        hostToolRegistry: noRegistry,
        serverToolNames,
      }),
    ).toEqual({ serverId: "bits", toolName: "ping" });
  });

  it("returns the attribution unchanged for an unknown or unattributed name", () => {
    for (const attributed of [
      { serverId: "bits", toolName: "nope" },
      { toolName: "Bash" },
    ]) {
      expect(
        identifyHarnessTool({
          rawToolName: "x",
          attributed,
          hostToolRegistry: noRegistry,
          serverToolNames,
        }),
      ).toEqual(attributed);
    }
  });

  it("returns the attribution unchanged when two tools rename to it", () => {
    expect(
      identifyHarnessTool({
        rawToolName: "mcp__shop__a_c",
        attributed: { serverId: "shop", toolName: "a_c" },
        hostToolRegistry: noRegistry,
        serverToolNames: () => ["a.c", "a:c"],
      }),
    ).toEqual({ serverId: "shop", toolName: "a_c" });
  });
});
