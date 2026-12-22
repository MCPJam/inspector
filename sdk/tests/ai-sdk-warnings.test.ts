import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isUnactionableAiSdkWarning,
  resetSdkAiSdkWarningState,
  routeAiSdkWarnings,
  withFilteredAiSdkWarnings,
  type AiSdkWarningLog,
} from "../src/ai-sdk-warnings.js";
import { HostRunner } from "../src/HostRunner.js";
import { releaseMcpjamModelLeases } from "../src/mcpjam-model-lease.js";
import { judgeScorer } from "../src/scorers/judge-scorer.js";

const PROXY_BASE = "https://proxy.example.com/web/harness/model-proxy/anthropic";

function anthropicOkResponse(model: string, text = "ok"): Response {
  return Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  });
}

function stubAnthropicFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.endsWith("/model-leases")) {
        return Response.json({
          lease: "lease_1",
          protocol: "anthropic",
          proxyBaseUrl: PROXY_BASE,
          expiresAt: Date.now() + 30 * 60_000,
          runId: "run_1",
        });
      }
      if (url.endsWith("/model-leases/revoke")) {
        return Response.json({ ok: true, revoked: 1 });
      }
      if (url.startsWith(PROXY_BASE)) {
        return anthropicOkResponse("anthropic/claude-haiku-4.5");
      }
      if (new URL(url).hostname === "api.anthropic.com") {
        return anthropicOkResponse("claude-unknown-9-9");
      }
      return new Response("unexpected", { status: 500 });
    })
  );
}

describe("AI SDK warning filtering", () => {
  const holder = globalThis as { AI_SDK_LOG_WARNINGS?: unknown };
  let previousGlobal: unknown;

  beforeEach(() => {
    previousGlobal = holder.AI_SDK_LOG_WARNINGS;
    holder.AI_SDK_LOG_WARNINGS = undefined;
    resetSdkAiSdkWarningState();
  });

  afterEach(async () => {
    await releaseMcpjamModelLeases();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    holder.AI_SDK_LOG_WARNINGS = previousGlobal;
    resetSdkAiSdkWarningState();
  });

  it("drops unactionable warnings and keeps actionable ones", () => {
    expect(
      isUnactionableAiSdkWarning({
        type: "compatibility",
        feature: "specificationVersion",
      })
    ).toBe(true);
    expect(
      isUnactionableAiSdkWarning({
        type: "compatibility",
        feature: "maxOutputTokens",
        details:
          'The model "anthropic/claude-haiku-4.5" is unknown. The max output tokens have been limited to 128000. Set maxOutputTokens explicitly to override this limit.',
      })
    ).toBe(true);
    expect(
      isUnactionableAiSdkWarning({
        type: "unsupported",
        feature: "temperature",
        details: "temperature is not supported",
      })
    ).toBe(false);
    expect(
      isUnactionableAiSdkWarning(
        {
          type: "unsupported",
          feature: "temperature",
          details: "temperature is not supported",
        },
        { fileSetsTemperature: false }
      )
    ).toBe(true);
  });

  it("prints nothing for mcpjam/* hosted Anthropic runs across multiple calls", async () => {
    stubAnthropicFetch();
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const emitWarningSpy = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => {});

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "sk_test_dummy",
      mcpjamProject: "p_test",
      baseUrls: { mcpjam: "https://platform.example.com" },
    });

    const r1 = await runner.withOptions({}).run("first");
    const r2 = await runner.withOptions({}).run("second");
    const r3 = await runner.withOptions({}).run("third");

    expect(r1.text).toBe("ok");
    expect(r2.text).toBe("ok");
    expect(r3.text).toBe("ok");
    expect(stderrSpy).not.toHaveBeenCalled();
    expect(emitWarningSpy).not.toHaveBeenCalled();
    expect(holder.AI_SDK_LOG_WARNINGS).toBeUndefined();
  });

  it("prints nothing for BYOK unknown Anthropic model ids across multiple calls", async () => {
    stubAnthropicFetch();
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const emitWarningSpy = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => {});

    const runner = new HostRunner({
      tools: {},
      model: "anthropic/claude-unknown-9-9",
      apiKey: "sk-ant-test",
    });

    const r1 = await runner.withOptions({}).run("first");
    const r2 = await runner.withOptions({}).run("second");

    expect(r1.text).toBe("ok");
    expect(r2.text).toBe("ok");
    expect(stderrSpy).not.toHaveBeenCalled();
    expect(emitWarningSpy).not.toHaveBeenCalled();
    expect(holder.AI_SDK_LOG_WARNINGS).toBeUndefined();
  });

  it("drops the unknown-model warning for judgeScorer and deduplicates any other warning", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          id: "msg_judge",
          type: "message",
          role: "assistant",
          model: "claude-unknown-9-9",
          content: [
            {
              type: "text",
              text: JSON.stringify({ score: 0.9, reason: "looks good" }),
            },
          ],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 10 },
        })
      )
    );
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const emitWarningSpy = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => {});

    const scorer = judgeScorer({
      id: "quality",
      model: "anthropic/claude-unknown-9-9",
      apiKey: "sk-ant-test",
      rubric: ["Answers clearly"],
    });

    const ctx = {
      version: 1 as const,
      scenario: { title: "smoke" },
      transcript: { toolCalls: [], toolErrors: [] },
      trace: { messages: [{ role: "user" as const, content: "hi" }] },
    };

    const first = await scorer.score(ctx);
    const second = await scorer.score(ctx);

    expect(first.kind).toBe("scored");
    expect(second.kind).toBe("scored");
    expect(
      written.some((line) =>
        line.includes("is unknown. The max output tokens have been limited to")
      )
    ).toBe(false);
    // Any other AI SDK warning (such as generateObject's deprecation notice)
    // is emitted at most once across repeated judge calls.
    expect(new Set(written).size).toBe(written.length);
    expect(emitWarningSpy).not.toHaveBeenCalled();
    expect(holder.AI_SDK_LOG_WARNINGS).toBeUndefined();
  });

  it("prints an actionable warning once across concurrent runs and restores global afterward", async () => {
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });

    const emitActionable = () => {
      const logger = holder.AI_SDK_LOG_WARNINGS as
        | ((log: AiSdkWarningLog) => void)
        | undefined;
      expect(typeof logger).toBe("function");
      logger?.({
        provider: "anthropic.messages",
        model: "claude-unknown-9-9",
        warnings: [
          {
            type: "unsupported",
            feature: "temperature",
            details: "temperature is not supported and will be ignored",
          },
          {
            type: "compatibility",
            feature: "specificationVersion",
          },
        ],
      });
    };

    await Promise.all([
      withFilteredAiSdkWarnings(async () => {
        emitActionable();
        await new Promise((r) => setTimeout(r, 20));
        emitActionable();
      }),
      withFilteredAiSdkWarnings(async () => {
        await new Promise((r) => setTimeout(r, 5));
        emitActionable();
      }),
      withFilteredAiSdkWarnings(async () => {
        await new Promise((r) => setTimeout(r, 10));
        emitActionable();
      }),
    ]);

    expect(written).toHaveLength(1);
    expect(written[0]).toContain("temperature");
    expect(holder.AI_SDK_LOG_WARNINGS).toBeUndefined();
  });

  it("leaves a developer-set AI_SDK_LOG_WARNINGS function untouched", async () => {
    stubAnthropicFetch();
    const received: AiSdkWarningLog[] = [];
    const customHandler = (log: AiSdkWarningLog) => {
      received.push(log);
    };
    holder.AI_SDK_LOG_WARNINGS = customHandler;

    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "sk_test_dummy",
      mcpjamProject: "p_test",
      baseUrls: { mcpjam: "https://platform.example.com" },
    });

    await runner.run("ping");

    expect(holder.AI_SDK_LOG_WARNINGS).toBe(customHandler);
    expect(received.length).toBeGreaterThan(0);
    expect(stderrSpy).not.toHaveBeenCalled();
  });

  it("leaves AI_SDK_LOG_WARNINGS = false untouched", async () => {
    stubAnthropicFetch();
    holder.AI_SDK_LOG_WARNINGS = false;

    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "sk_test_dummy",
      mcpjamProject: "p_test",
      baseUrls: { mcpjam: "https://platform.example.com" },
    });

    await runner.run("ping");

    expect(holder.AI_SDK_LOG_WARNINGS).toBe(false);
    expect(stderrSpy).not.toHaveBeenCalled();
  });

  it("does not clobber a handler installed mid-run when restoring", async () => {
    const midRunHandler = vi.fn();
    await withFilteredAiSdkWarnings(async () => {
      expect(typeof holder.AI_SDK_LOG_WARNINGS).toBe("function");
      holder.AI_SDK_LOG_WARNINGS = midRunHandler;
    });
    expect(holder.AI_SDK_LOG_WARNINGS).toBe(midRunHandler);
  });

  it("does not clobber an active CLI routeAiSdkWarnings handler", async () => {
    const cliLines: string[] = [];
    const restoreCli = routeAiSdkWarnings({
      quiet: false,
      fileSetsTemperature: false,
      write: (line) => cliLines.push(line),
    });
    const cliHandler = holder.AI_SDK_LOG_WARNINGS;

    try {
      await withFilteredAiSdkWarnings(async () => {
        expect(holder.AI_SDK_LOG_WARNINGS).toBe(cliHandler);
        (cliHandler as (log: AiSdkWarningLog) => void)({
          provider: "anthropic.messages",
          model: "anthropic/claude-haiku-4.5",
          warnings: [
            { type: "unsupported", feature: "temperature" },
            { type: "other", message: "actionable notice" },
          ],
        });
      });
      expect(holder.AI_SDK_LOG_WARNINGS).toBe(cliHandler);
      expect(cliLines).toHaveLength(1);
      expect(cliLines[0]).toContain("actionable notice");
    } finally {
      restoreCli();
    }
    expect(holder.AI_SDK_LOG_WARNINGS).toBeUndefined();
  });
});
