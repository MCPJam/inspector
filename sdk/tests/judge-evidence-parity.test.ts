import { it, expect } from "vitest";
import {
  prepareJudgeRequest,
  omitUnsupportedJudgeArtifacts,
  type JudgeIterationInput,
} from "../src/contract/goal-completion.js";
import { sha256Hex } from "../src/contract/canonical.js";

const limits = {
  contextWindowTokens: 100000,
  outputTokens: 1000,
  supportedModalities: ["image"] as const,
  artifactInputTokens: 500,
  maxRequestBytes: 6500,
};
const big = "START" + '界🙂<"'.repeat(4000) + "END";
function input(...values: Record<string, unknown>[]): JudgeIterationInput {
  return {
    caseKey: "case",
    gradingKey: "key",
    query: "task",
    title: "Task",
    evidence: {
      version: 1,
      trace: {
        messages: [
          { role: "user", content: "keep me" },
          {
            role: "tool",
            content: values.map((value, i) => ({
              type: "tool-result",
              toolName: "read",
              toolCallId: String(i),
              ...value,
            })),
          },
        ],
      },
    },
  };
}

it("cuts identical fields together on Unicode boundaries and accounts for the marker", () => {
  const source = input({
    output: { type: "text", value: big },
    result: { type: "text", value: big },
  });
  const before = JSON.stringify(source);
  const { input: sent, request } = prepareJudgeRequest(source, limits, 0.7);
  const { output, result } = JSON.parse(JSON.stringify(sent.evidence.trace))
    .messages[1].content[0];
  expect(output).toEqual(result);
  expect(output.type).toBe("text");
  expect(output.value).toMatch(/^START.*bytes removed.*END$/);
  expect(output.value.isWellFormed()).toBe(true);
  const marker = /\[… (\d+) bytes removed …\]/.exec(output.value);
  expect(Number(marker?.[1])).toBe(
    Buffer.byteLength(big) -
      Buffer.byteLength(output.value.replace(marker?.[0], ""))
  );
  expect(request.manifest.changes).toEqual([
    {
      item: "messages[1].content[0].output+result",
      action: "shortened",
      reason: "context_limit",
      originalBytes: Buffer.byteLength(big),
      sentBytes: Buffer.byteLength(output.value),
      keepPerEnd: 234,
    },
  ]);
  expect(request.manifest.toolResultCount).toBe(1);
  expect(request.manifest.inputBytes).toBeLessThanOrEqual(
    limits.maxRequestBytes
  );
  expect(JSON.stringify(source)).toBe(before);
  expect(prepareJudgeRequest(source, limits, 0.7)).toEqual({
    input: sent,
    request,
  });
  expect(sha256Hex(JSON.stringify(sent.evidence))).toBe(
    "18755edd3ca822f983616b94e3cead9c23f35fcab313b9c80b5b7616e3fef954"
  );
  expect(sha256Hex(JSON.stringify(request))).toBe(
    "0922a7471da5d6039962f7e78229e7e6796d4f25de45b311ec948d18446bcde5"
  );
});
it("keeps distinct values, largest first with stable ties", () => {
  const source = input(
    { output: "A" + big + "X", result: "B" + big + "Y" },
    { output: "longer" + big + "Z" }
  );
  const { request } = prepareJudgeRequest(source, limits, 0.7);
  expect(request.manifest.toolResultCount).toBe(2);
  expect(request.manifest.changes?.map((c) => c.item)).toEqual([
    "messages[1].content[1].output",
    "messages[1].content[0].output",
    "messages[1].content[0].result",
  ]);
  for (const edge of [
    "ASTART",
    "ENDX",
    "BSTART",
    "ENDY",
    "longerSTART",
    "ENDZ",
  ])
    expect(request.prompt).toContain(edge);
});
it.each(["output", "result"])("protects both fields on %s errors", (key) => {
  const source = input({
    output: big,
    result: big,
    [key]: { isError: true, text: big },
  });
  const before = JSON.stringify(source);
  expect(() => prepareJudgeRequest(source, limits, 0.7)).toThrow(
    expect.objectContaining({ code: "judge_context_limit" })
  );
  expect(JSON.stringify(source)).toBe(before);
});
it("never trims arguments, errors or arbitrary nested results", () => {
  for (const part of [
    { input: big },
    { output: { type: "error-json", value: big } },
    { metadata: { result: big } },
  ]) {
    expect(() => prepareJudgeRequest(input(part), limits, 0.7)).toThrow(
      expect.objectContaining({ code: "judge_context_limit" })
    );
  }
});
it("leaves small evidence unchanged and hashes only sent bytes", () => {
  const source = input({ output: "small" });
  expect(prepareJudgeRequest(source, limits, 0.7).input.evidence).toBe(
    source.evidence
  );
  const hash = (value: string) =>
    sha256Hex(
      JSON.stringify(
        prepareJudgeRequest(input({ output: value }), limits, 0.7).input
          .evidence
      )
    );
  expect(hash(big)).toBe(hash(big.slice(0, 12005) + "山" + big.slice(12006)));
  expect(hash(big)).not.toBe(hash("OTHER" + big.slice(5)));
});
it("drops only known HTML and unsupported video, not unrelated text or screenshots", () => {
  const source = input({ output: "<html>keep</html>" });
  source.evidence.trace.widgetSnapshots = [{ widgetHtmlBlobId: "h" }];
  source.evidence.trace.widgetRenderObservations = [
    { screenshotBlobId: "shot" },
  ];
  source.evidence.trace.resolvedArtifactText = {
    h: big,
    other: "<html>other</html>",
  };
  source.evidence.artifacts = [
    {
      sourceId: "shot",
      modality: "image",
      mediaType: "image/png",
      data: "AQID",
    },
    {
      sourceId: "video",
      modality: "video",
      mediaType: "video/webm",
      data: "AQI=",
    },
  ];
  const filtered = omitUnsupportedJudgeArtifacts(source, limits);
  const { request, input: sent } = prepareJudgeRequest(
    filtered.input,
    limits,
    0.7
  );
  expect(sent.evidence.trace.resolvedArtifactText).toEqual({
    other: "<html>other</html>",
  });
  expect(request.prompt).toContain("keep");
  expect(request.manifest).toMatchObject({
    screenshotCount: 1,
    changes: [
      { reason: "unsupported_media", originalBytes: 2, sentBytes: 0 },
      {
        reason: "widget_html",
        originalBytes: Buffer.byteLength(big),
        sentBytes: 0,
      },
    ],
  });
});
it.each(["text", "content"])("counts and fits direct %s on a result", (key) => {
  const large = "a".repeat(420000);
  expect(
    prepareJudgeRequest(input({ [key]: "small" }), limits, 0.7).request.manifest
      .toolResultCount
  ).toBe(1);
  const { request } = prepareJudgeRequest(input({ [key]: large }), limits, 0.7);
  expect(request.manifest.changes).toMatchObject([{ originalBytes: 420000 }]);
  expect(request.manifest.toolResultCount).toBe(1);
  expect(() =>
    prepareJudgeRequest(input({ [key]: large, isError: true }), limits, 0.7)
  ).toThrow(/remaining evidence/);
});
function widgetOutput(
  value: string,
  part: Record<string, unknown> = { output: { type: "text", value: big } }
) {
  const source = input(part);
  source.evidence.trace.widgetSnapshots = [
    { toolCallId: "0", toolOutputBlobId: "out" },
  ];
  source.evidence.trace.resolvedArtifactText = { out: value };
  return source;
}
it.each([big, JSON.stringify({ type: "text", value: big }), "different" + big])(
  "fits widget output beside a wrapped message result %#",
  (value) => {
    const source = widgetOutput(value);
    const before = JSON.stringify(source);
    const { request } = prepareJudgeRequest(source, limits, 0.7);
    expect(request.manifest.toolResultCount).toBe(1);
    expect(request.prompt).toContain("bytes removed");
    if (value.startsWith("different"))
      expect(request.prompt).toContain("different");
    expect(JSON.stringify(source)).toBe(before);
  }
);
it("protects widget output aliases and all fields on failed calls", () => {
  const alias = widgetOutput(big);
  alias.evidence.trace.widgetSnapshots = [
    { toolCallId: "0", toolOutputBlobId: "out" },
    { toolInputBlobId: "out" },
  ];
  const other = widgetOutput(big);
  other.evidence.trace.recordedContext = {
    turnTraces: [{ evidenceBlobId: "out" }],
  };
  for (const source of [
    alias,
    other,
    widgetOutput(big, { output: big, isError: true }),
    widgetOutput(JSON.stringify({ isError: true, content: big })),
    widgetOutput(big, { input: "no result" }),
  ])
    expect(() => prepareJudgeRequest(source, limits, 0.7)).toThrow(
      /remaining evidence/
    );
});
it("shortens direct text blocks without dropping adjacent evidence", () => {
  const source = input({
    content: [
      { type: "text", text: big },
      { type: "image", data: "kept-data" },
    ],
  });
  const { request } = prepareJudgeRequest(source, limits, 0.7);
  expect(request.manifest.toolResultCount).toBe(1);
  expect(request.prompt).toContain("kept-data");
  expect(request.prompt).toContain("bytes removed");
});

function uploaded(value: string) {
  const source = input({
    output: { type: "text", value },
    result: "distinct",
    toolCallId: "lookup",
  });
  const trace = source.evidence.trace;
  trace.recordedContext = { turnTraces: [{ evidenceBlobId: "sdk" }] };
  trace.resolvedArtifactText = {
    sdk: JSON.stringify({
      messages: trace.messages,
      raw: { keep: "keep metadata" },
    }),
  };
  return source;
}
it.each([88000, 148000])(
  "cuts the matching SDK envelope copy of a %i byte result",
  (size) => {
    const value = "HEAD" + "x".repeat(size - 8) + "TAIL";
    const source = uploaded(value);
    const original = JSON.stringify(source);
    const { request, input: sent } = prepareJudgeRequest(
      source,
      { ...limits, maxRequestBytes: 150000, contextWindowTokens: 128000 },
      0.7
    );
    expect(JSON.stringify(request)).not.toContain(value);
    expect(request.manifest.toolResultCount).toBe(1);
    expect(request.manifest.changes).toHaveLength(1);
    const trace = JSON.parse(JSON.stringify(sent.evidence.trace));
    const sdk = JSON.parse(trace.resolvedArtifactText.sdk);
    expect(sdk.messages).toEqual(trace.messages);
    expect(sdk.messages[1].content[0].output.value).toMatch(
      /^HEAD.*bytes removed.*TAIL$/
    );
    expect(sdk.messages[1].content[0].result).toBe("distinct");
    expect(sdk.raw).toEqual({ keep: "keep metadata" });
    expect(JSON.stringify(source)).toBe(original);
  }
);
it("does not cut mismatched, errored, or input-aliased SDK payloads", () => {
  for (const variant of ["different", "error", "input"]) {
    const source = uploaded(big);
    const trace = source.evidence.trace;
    if (variant === "input")
      trace.widgetSnapshots = [{ toolInputBlobId: "sdk" }];
    else {
      const sdk = JSON.parse(JSON.stringify({ messages: trace.messages }));
      const part = sdk.messages[1].content[0];
      if (variant === "error") part.isError = true;
      else part.output.value = "other" + big;
      trace.resolvedArtifactText = { sdk: JSON.stringify(sdk) };
    }
    expect(() => prepareJudgeRequest(source, limits, 0.7)).toThrow(
      /remaining evidence/
    );
  }
});

it("still grades when small duplicate fields cost more to cut than they save", () => {
  const text = "a".repeat(65);
  const small = Array.from({ length: 20 }, () => ({
    output: text,
    result: text,
    response: text,
  }));
  const baseline = prepareJudgeRequest(
    input({ output: "x".repeat(400) }, ...small),
    { ...limits, maxRequestBytes: 20000 },
    0.7
  );
  const { request } = prepareJudgeRequest(
    input({ output: big }, ...small),
    { ...limits, maxRequestBytes: baseline.request.manifest.inputBytes },
    0.7
  );
  expect(request.manifest.changes).toHaveLength(1);
});

it("matches repeated SDK text blocks by position without editing their siblings", () => {
  const block = { type: "text", text: "x".repeat(2500) };
  const source = input({ content: [block, block] });
  const trace = source.evidence.trace;
  trace.recordedContext = { turnTraces: [{ evidenceBlobId: "sdk" }] };
  trace.resolvedArtifactText = {
    sdk: JSON.stringify({ messages: trace.messages }),
  };
  const full = prepareJudgeRequest(
    source,
    { ...limits, maxRequestBytes: 25000 },
    0.7
  );
  const fitted = prepareJudgeRequest(
    source,
    { ...limits, maxRequestBytes: full.request.manifest.inputBytes - 1000 },
    0.7
  );
  const sent = JSON.parse(JSON.stringify(fitted.input.evidence.trace));
  expect(fitted.request.manifest.changes).toHaveLength(1);
  expect(JSON.parse(sent.resolvedArtifactText.sdk).messages).toEqual(
    sent.messages
  );
  expect(sent.messages[1].content[0].content[1]).toEqual(block);
});

it.each(["sdk", "escaped"])(
  "measures the serialized savings of short %s results",
  (kind) => {
    const text = "<".repeat(64);
    const source =
      kind === "sdk"
        ? uploaded("a".repeat(180))
        : input({ output: text, result: text });
    const full = prepareJudgeRequest(source, limits, 0.7);
    const { request } = prepareJudgeRequest(
      source,
      { ...limits, maxRequestBytes: full.request.manifest.inputBytes - 40 },
      0.7
    );
    expect(request.manifest.changes).toHaveLength(1);
    expect(request.manifest.changes?.[0].originalBytes).toBe(
      kind === "sdk" ? 180 : 64
    );
  }
);
it("attributes retained screenshots to individual widgets outside the prompt", () => {
  const source = input({ output: "ok" });
  source.evidence.trace.widgetSnapshots = ["a", "b", "c"].map((toolCallId) => ({
    toolCallId,
    widgetHtmlBlobId: toolCallId,
  }));
  source.evidence.trace.resolvedArtifactText = { a: "<a>", b: "<b>", c: "<c>" };
  source.evidence.trace.widgetRenderObservations = [
    { toolCallId: "a", screenshotBlobId: "one" },
    { toolCallId: "b", screenshotBlobId: "not-sent" },
  ];
  source.evidence.trace.browserInteractionSteps = [
    { toolCallId: "c", screenshotBlobId: "two" },
  ];
  source.evidence.artifacts = ["one", "two"].map((sourceId) => ({
    sourceId,
    modality: "image" as const,
    mediaType: "image/png",
    data: "AQID",
  }));
  const { request, input: sent } = prepareJudgeRequest(source, limits, 0.7);
  expect(request.manifest.changes?.map((c) => c.usedScreenshots)).toEqual([
    true,
    false,
    true,
  ]);
  expect(request.prompt).not.toContain("usedScreenshots");
  expect(JSON.stringify(sent.evidence)).not.toContain("usedScreenshots");
});
