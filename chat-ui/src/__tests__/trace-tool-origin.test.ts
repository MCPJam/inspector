import { describe, expect, it } from "vitest";
import { adaptTraceToUiMessages } from "../internal/trace-adapter";
import { traceToolOriginServerId } from "../internal/trace-tool-origin";

const stamped = (serverId: string) => ({ mcpjam: { serverId } });

function traceFor(serverId: string) {
  return {
    messages: [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "toolu_1",
            toolName: "create_view",
            input: {},
            providerOptions: stamped(serverId),
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "toolu_1",
            toolName: "create_view",
            output: { type: "json", value: { content: [] } },
            providerOptions: stamped(serverId),
          },
        ],
      },
    ],
  };
}

const toolPart = (result: ReturnType<typeof adaptTraceToUiMessages>) =>
  result.messages
    .flatMap((message) => message.parts)
    .find((part) => "toolCallId" in part) as
    { callProviderMetadata?: unknown; output?: unknown } | undefined;

describe("traceToolOriginServerId", () => {
  it("reads the call's stamped server, then the part's own, then the result's", () => {
    expect(
      traceToolOriginServerId(
        { providerOptions: stamped("a") },
        { serverId: "b" },
      ),
    ).toBe("a");
    expect(traceToolOriginServerId({ serverId: "c" })).toBe("c");
    expect(
      traceToolOriginServerId(
        { providerOptions: { other: {} } },
        { providerOptions: stamped("d") },
      ),
    ).toBe("d");
    expect(
      traceToolOriginServerId({ providerOptions: stamped("") }, undefined),
    ).toBeUndefined();
  });
});

describe("adaptTraceToUiMessages tool origin", () => {
  it("keeps the call's own server on the UI part", () => {
    expect(
      toolPart(adaptTraceToUiMessages({ trace: traceFor("excalidraw") }))
        ?.callProviderMetadata,
    ).toEqual(stamped("excalidraw"));
  });

  it("adds nothing to a call that names no server", () => {
    const trace = traceFor("x");
    for (const message of trace.messages)
      for (const part of message.content)
        delete (part as { providerOptions?: unknown }).providerOptions;
    expect(toolPart(adaptTraceToUiMessages({ trace }))).not.toHaveProperty(
      "callProviderMetadata",
    );
  });

  it("replays an App on the call's own server when no tool map names it", () => {
    const appMeta = {
      create_view: { ui: { resourceUri: "ui://widget/view.html" } },
    };
    const live = adaptTraceToUiMessages({
      trace: traceFor("excalidraw"),
      toolsMetadata: appMeta,
      connectedServerIds: ["excalidraw"],
    });
    expect(live.toolRenderOverrides["toolu_1"]).toBeUndefined();
    const offline = adaptTraceToUiMessages({
      trace: traceFor("excalidraw"),
      toolsMetadata: appMeta,
      connectedServerIds: [],
    });
    expect(offline.toolRenderOverrides["toolu_1"]?.toolMetadata).toEqual({});
  });
});
