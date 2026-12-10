import { describe, expect, it } from "vitest";
import { hostSnapshotFromStyle, runHostSnapshot } from "../host-snapshot";

describe("hostSnapshotFromStyle", () => {
  it("reads a web client's id as its vendor's chat", () => {
    expect(hostSnapshotFromStyle("web-claude")).toEqual({
      hostStyle: "claude",
    });
    expect(hostSnapshotFromStyle(" web-chatgpt ")).toEqual({
      hostStyle: "chatgpt",
    });
  });

  it("keeps rejecting unknown styles", () => {
    expect(hostSnapshotFromStyle("web-gemini")).toBeNull();
  });
});

describe("runHostSnapshot", () => {
  it("uses the client's style when it names a host", () => {
    expect(
      runHostSnapshot({ hostStyle: "codex", modelIds: ["claude-web/default"] }),
    ).toEqual({ hostStyle: "codex" });
  });

  it("gives a web client's run with no known style its vendor's chat", () => {
    expect(
      runHostSnapshot({
        hostStyle: undefined,
        modelIds: [undefined, "claude-web/default"],
      }),
    ).toEqual({ hostStyle: "claude" });
    expect(
      runHostSnapshot({
        hostStyle: "custom-host",
        modelIds: ["chatgpt-web/default"],
      }),
    ).toEqual({ hostStyle: "chatgpt" });
  });

  it("leaves a model client's run with no known style unavailable", () => {
    expect(
      runHostSnapshot({
        hostStyle: "unknown-host",
        modelIds: ["anthropic/claude-sonnet-4-5"],
      }),
    ).toBeNull();
    expect(runHostSnapshot({ hostStyle: null, modelIds: [] })).toBeNull();
  });
});
