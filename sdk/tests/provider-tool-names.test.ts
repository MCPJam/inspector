import { describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import {
  createToolNameAliases,
  renameToolNamesInMessages,
  withProviderSafeToolNames,
} from "../src/provider-tool-names.js";

type CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0];

const fn = (name: string) => ({
  type: "function" as const,
  name,
  inputSchema: { type: "object" as const, properties: {} },
});

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

describe("createToolNameAliases", () => {
  const openAI = (names: string[]) =>
    createToolNameAliases(names, { provider: "openai" });

  it.each([
    ["google", "cart.add:now", "cart.add:now"],
    ["google", "_a.1-b:", "_a.1-b:"],
    ["google", "srv123::read_me", "srv123__read_me"],
    ["google", "a:b:c", "a_b_c"],
    ["google", "-cart", "_cart"],
    ["google", ".cart", "_cart"],
    ["google", ":cart", "_cart"],
    ["google", "1cart", "_cart"],
    ["openai", "1cart", "1cart"],
    ["local", "srv123::read_me", "srv123::read_me"],
    ["google", "cart.add/read", "cart.add_read"],
    ["anthropic", "cart.add", "cart_add"],
    ["deepseek", "cart.add", "cart_add"],
    ["bedrock", "cart.add", "cart_add"],
    ["mistral", "cart.add", "cart_add"],
    ["mistral", "cart/read:all", "cart_read_all"],
    ["mistral", "1_A-b", "1_A-b"],
    ["azure", "cart.add", "cart_add"],
    ["openrouter", "cart.add", "cart.add"],
    ["local", "cart.add", "cart.add"],
    [undefined, "cart.add", "cart.add"],
  ] as const)(
    "respects the %s rules for %s",
    (provider, original, expected) => {
      const aliases = createToolNameAliases([original], { provider });
      expect(aliases.toWire(original)).toBe(expected);
      expect(aliases.fromWire(expected)).toBe(original);
      expect(Boolean(aliases.renameFor(original))).toBe(expected !== original);
    }
  );

  it.each([
    ["anthropic", 128],
    ["google", 128],
    ["deepseek", 128],
    ["openai", 128],
    ["bedrock", 64],
    ["mistral", 64],
    ["azure", 64],
  ] as const)(
    "honors %s's own limit and reserves collision suffixes",
    (provider, limit) => {
      const valid = "x".repeat(limit);
      const long = valid + "x";
      const aliases = createToolNameAliases([long, valid], { provider });
      expect(aliases.toWire(valid)).toBe(valid);
      expect(aliases.toWire(long)).toBe(valid.slice(2) + "_2");
      expect(aliases.renameFor(long)?.reasons).toContain("length-" + limit);
    }
  );

  it.each([
    ["anthropic/claude-haiku-4.5", "anthropic"],
    ["openai/gpt-4.1-nano", "openai"],
    ["google/gemini-3.1-flash-lite", "google"],
    ["deepseek/deepseek-chat:free", "deepseek"],
    ["mistralai/mistral-small", "mistral"],
  ])("applies the same rules through OpenRouter for %s", (id, provider) => {
    const names = [
      "cart.add",
      "cart_add",
      "cart:read",
      "a::b",
      "1cart",
      "x".repeat(65),
      "x".repeat(128),
      "x".repeat(129),
    ];
    const direct = createToolNameAliases(names, { provider });
    for (const modelId of [id, "openrouter/" + id]) {
      const routed = createToolNameAliases(names, {
        provider: "openrouter",
        modelId,
      });
      for (const name of names) {
        expect(routed.renameFor(name)).toEqual(direct.renameFor(name));
        expect(routed.fromWire(routed.toWire(name))).toBe(name);
      }
    }
  });

  it.each([
    ["openrouter", "openrouter/auto"],
    ["openrouter", "unknown/model"],
    ["openrouter", "anthropic/"],
    ["custom", "anthropic/claude-haiku-4.5"],
  ])("does not guess a rule for %s with %s", (provider, modelId) => {
    const aliases = createToolNameAliases(["cart.add"], { provider, modelId });
    expect(aliases.renameFor("cart.add")).toBeUndefined();
  });

  it.each(["openai", "anthropic"])(
    "uses %s rules only for a matching custom API",
    (provider) => {
      const names = ["item.search", "item_search", "a:b", "x".repeat(129)];
      const builtin = createToolNameAliases(names, { provider });
      const custom = createToolNameAliases(names, {
        provider: "custom:proxy",
        protocol: provider + "-compatible",
        modelId: "unknown",
      });
      for (const name of names) {
        expect(custom.renameFor(name)).toEqual(builtin.renameFor(name));
        expect(custom.fromWire(custom.toWire(name))).toBe(name);
      }
      expect(custom.toWire("item.search")).toBe("item_search_2");
    }
  );

  it("keeps unknown protocols and built-in rules independent", () => {
    const names = ["item.search"];
    for (const target of [
      {
        provider: "custom:proxy",
        protocol: "other",
        modelId: "anthropic/claude",
      },
      { provider: "google", protocol: "anthropic-compatible" },
    ]) {
      expect(createToolNameAliases(names, target).toWire(names[0])).toBe(
        names[0]
      );
    }
  });

  it("preserves valid Gemini names and resolves collisions after repair", () => {
    const aliases = createToolNameAliases(
      ["1cart", "_cart", "a:b:c", "a_b_c", "a:b"],
      { provider: "google" }
    );
    expect(aliases.renameFor("1cart")).toEqual({
      originalName: "1cart",
      modelName: "_cart_2",
      reasons: ["google-first-character", "collision", "rule-google"],
    });
    expect(aliases.renameFor("a:b:c")?.reasons).toEqual([
      "google-multiple-colons",
      "collision",
      "rule-google",
    ]);
    expect(aliases.fromWire("a_b_c_2")).toBe("a:b:c");
    expect(aliases.renameFor("a:b")).toBeUndefined();
    expect(aliases.toWire("srv123::read_me")).toBe("srv123__read_me");
  });

  it("attributes harness character and provider length limits independently", () => {
    const long = "a".repeat(129);
    const dotted = "cart." + long;
    const aliases = createToolNameAliases([long, dotted], {
      provider: "google",
      harness: "claude-code",
    });
    expect(aliases.renameFor(long)?.reasons).toEqual([
      "length-128",
      "rule-google",
    ]);
    expect(aliases.renameFor(dotted)?.reasons).toEqual([
      "dots",
      "length-128",
      "rule-claude-code",
      "rule-google",
    ]);
  });

  it("does not apply a guessed limit to unknown providers", () => {
    const name = "cart." + "x".repeat(200);
    expect(createToolNameAliases([name]).toWire(name)).toBe(name);
  });

  it("keeps safe names and aliases the rest without collisions", () => {
    const aliases = openAI(["cart_add", "cart.add", "cart/add"]);
    expect(aliases.toWire("cart_add")).toBe("cart_add");
    expect(aliases.toWire("cart.add")).toBe("cart_add_2");
    expect(aliases.toWire("cart/add")).toBe("cart_add_3");
    expect(aliases.fromWire("cart_add_2")).toBe("cart.add");
    expect(aliases.fromWire("cart_add_3")).toBe("cart/add");
    expect(aliases.fromWire("cart_add")).toBe("cart_add");
  });

  it("assigns the same aliases whatever order the tools arrive in", () => {
    const a = openAI(["x.y", "x/y"]);
    const b = openAI(["x/y", "x.y"]);
    expect(a.toWire("x.y")).toBe(b.toWire("x.y"));
    expect(a.toWire("x/y")).toBe(b.toWire("x/y"));
  });

  it("keeps OpenAI aliases within 128 characters when they need a suffix", () => {
    const valid = "a".repeat(128);
    const original = valid + ".b";
    const aliases = openAI([valid, original]);
    const alias = aliases.toWire(original);
    expect(alias).toBe("a".repeat(126) + "_2");
    expect(aliases.fromWire(alias)).toBe(original);
  });

  it("sanitizes a name outside the tool set, such as an old call in history", () => {
    expect(openAI([]).toWire("gone.tool")).toBe("gone_tool");
  });
});

describe("renameToolNamesInMessages", () => {
  it("returns the same array when nothing is renamed", () => {
    const messages = [
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "1", toolName: "ok" }],
      },
    ];
    expect(renameToolNamesInMessages(messages, (n) => n)).toBe(messages);
  });
});

describe("withProviderSafeToolNames", () => {
  const prompt: CallOptions["prompt"] = [
    { role: "user", content: [{ type: "text", text: "add it" }] },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "c1",
          toolName: "cart.add",
          input: {},
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c1",
          toolName: "cart.add",
          output: { type: "text", value: "added" },
        },
      ],
    },
  ];

  it("sends aliases to the provider and restores the names in its reply", async () => {
    let sent: CallOptions | undefined;
    const inner = new MockLanguageModelV4({
      doGenerate: async (options) => {
        sent = options;
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "c2",
              toolName: "cart_add_2",
              input: "{}",
            },
          ],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage,
          warnings: [],
        };
      },
    });

    const result = await withProviderSafeToolNames(
      inner,
      undefined,
      undefined,
      { provider: "openai" }
    ).doGenerate({
      prompt,
      tools: [fn("cart.add"), fn("cart_add")],
      toolChoice: { type: "tool", toolName: "cart.add" },
    });

    expect(sent?.tools?.map((tool) => tool.name)).toEqual([
      "cart_add_2",
      "cart_add",
    ]);
    expect(sent?.toolChoice).toEqual({ type: "tool", toolName: "cart_add_2" });
    expect(JSON.stringify(sent?.prompt)).not.toContain("cart.add");
    expect(result.content).toEqual([
      expect.objectContaining({ type: "tool-call", toolName: "cart.add" }),
    ]);
  });

  it("restores a hidden custom tool when every visible name is safe", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [
          {
            type: "tool-call",
            toolCallId: "c2",
            toolName: "cart_add_2",
            input: "{}",
          },
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage,
        warnings: [],
      }),
    });
    const result = await withProviderSafeToolNames(
      model,
      undefined,
      undefined,
      {
        provider: "custom",
        protocol: "openai-compatible",
        reservedToolNames: ["cart.add"],
      }
    ).doGenerate({ prompt: [], tools: [fn("cart_add")] });
    expect(result.content).toMatchObject([{ toolName: "cart.add" }]);
  });

  it("keeps a past custom tool distinct from a live tool with the same sanitized name", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt: history }) => {
        expect(history.slice(1).map(({ content }) => content)).toEqual([
          [expect.objectContaining({ toolName: "cart_add_2" })],
          [expect.objectContaining({ toolName: "cart_add_2" })],
        ]);
        return {
          content: [],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        };
      },
    });
    await withProviderSafeToolNames(model, undefined, undefined, {
      provider: "custom",
      protocol: "anthropic-compatible",
    }).doGenerate({ prompt, tools: [fn("cart_add")] });
  });

  it.each([
    { provider: "openai" },
    { provider: "custom", protocol: "openai-compatible" },
    { provider: "custom", protocol: "anthropic-compatible" },
  ])(
    "restores names in streamed tool parts for $provider $protocol",
    async (target) => {
      const inner = new MockLanguageModelV4({
        doStream: async ({ tools, prompt: history }) => {
          expect(tools?.map((t) => t.name)).toEqual(["cart_add"]);
          expect(JSON.stringify(history)).not.toContain("cart.add");
          return {
            stream: convertArrayToReadableStream([
              { type: "tool-input-start", id: "c2", toolName: "cart_add" },
              { type: "tool-input-end", id: "c2" },
              {
                type: "tool-call",
                toolCallId: "c2",
                toolName: "cart_add",
                input: "{}",
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: undefined },
                usage,
              },
            ]),
          };
        },
      });

      const { stream } = await withProviderSafeToolNames(
        inner,
        undefined,
        undefined,
        target
      ).doStream({
        prompt,
        tools: [fn("cart.add")],
      });
      const names: string[] = [];
      const reader = stream.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        if ("toolName" in r.value) names.push(r.value.toolName);
      }

      expect(names).toEqual(["cart.add", "cart.add"]);
    }
  );

  it("records only advertised aliases even when the model calls nothing", async () => {
    const onRenames = vi.fn();
    const long = "x".repeat(129);
    const inner = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: "done" }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      }),
    });
    const shown = [
      "cart.add",
      "cart/add",
      "x".repeat(65),
      "y".repeat(128),
      long,
      "app_c8237b33",
    ];
    await withProviderSafeToolNames(inner, () => shown, onRenames, {
      provider: "openai",
    }).doGenerate({
      prompt: [],
      tools: [...shown, "cart_add", "hidden.tool"].map(fn),
    });
    expect(onRenames).toHaveBeenCalledExactlyOnceWith([
      {
        originalName: "cart.add",
        modelName: "cart_add_2",
        reasons: ["dots", "collision", "rule-openai"],
      },
      {
        originalName: "cart/add",
        modelName: "cart_add_3",
        reasons: ["slashes", "collision", "rule-openai"],
      },
      {
        originalName: long,
        modelName: long.slice(0, 128),
        reasons: ["length-128", "rule-openai"],
      },
    ]);
  });

  it("surfaces an unknown provider rejection without renaming or retrying", async () => {
    const onRenames = vi.fn();
    const reject = vi.fn(async (params: CallOptions) => {
      expect(params.tools?.[0].name).toBe("cart.add");
      throw new Error("Name rejected");
    });
    const model = new MockLanguageModelV4({ doGenerate: reject });
    await expect(
      withProviderSafeToolNames(model, undefined, onRenames, {
        provider: "custom",
      }).doGenerate({ prompt: [], tools: [fn("cart.add")] })
    ).rejects.toThrow("Name rejected");
    expect(reject).toHaveBeenCalledOnce();
    expect(onRenames).not.toHaveBeenCalled();
  });

  it("passes a call whose names are all safe through untouched", async () => {
    let sent: CallOptions | undefined;
    const inner = new MockLanguageModelV4({
      doGenerate: async (options) => {
        sent = options;
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "c1",
              toolName: "x_2",
              input: "{}",
            },
          ],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage,
          warnings: [],
        };
      },
    });
    const params: CallOptions = {
      prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [fn("x"), fn("x_2")],
    };

    const onRenames = vi.fn();
    const result = await withProviderSafeToolNames(
      inner,
      undefined,
      onRenames
    ).doGenerate(params);
    expect(onRenames).not.toHaveBeenCalled();

    expect(sent).toBe(params);
    expect(result.content).toEqual([
      expect.objectContaining({ toolName: "x_2" }),
    ]);
  });
});
