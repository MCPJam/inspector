import { describe, expect, it } from "vitest";
import { gradePromptAudioMime } from "../../src/mcp-conformance/checks/prompt-audio-mime.js";

describe("prompt audio MIME grading", () => {
  it("passes when a successful prompt read contains valid audio", () => {
    expect(
      gradePromptAudioMime([
        {
          promptName: "hello-prompt",
          read: "succeeded",
          audio: [{ messageIndex: 1, mime: "valid" }],
        },
      ]),
    ).toEqual({ status: "passed", audioBlockCount: 1 });
  });

  it.each(["missing", "invalid"] as const)(
    "fails for a confirmed %s MIME even when strict validation rejected the result",
    (mime) => {
      expect(
        gradePromptAudioMime([
          {
            promptName: "hello-prompt",
            read: "rejected",
            audio: [{ messageIndex: 2, mime }],
          },
        ]),
      ).toEqual({
        status: "failed",
        invalidAudio: [{ promptName: "hello-prompt", messageIndex: 2, mime }],
      });
    },
  );

  it("fails if a successful prompt read contains both valid and invalid audio", () => {
    expect(
      gradePromptAudioMime([
        {
          promptName: "hello-prompt",
          read: "succeeded",
          audio: [
            { messageIndex: 0, mime: "valid" },
            { messageIndex: 3, mime: "invalid" },
          ],
        },
      ]),
    ).toEqual({
      status: "failed",
      invalidAudio: [
        { promptName: "hello-prompt", messageIndex: 3, mime: "invalid" },
      ],
    });
  });

  it("skips only when a successful prompt read contains no audio", () => {
    expect(
      gradePromptAudioMime([
        { promptName: "hello-prompt", read: "succeeded", audio: [] },
      ]),
    ).toEqual({ status: "not-applicable" });
    expect(gradePromptAudioMime([])).toEqual({ status: "could-not-run" });
  });

  it("does not skip or pass when a prompt is unreadable without evidence of bad MIME", () => {
    expect(
      gradePromptAudioMime([
        { promptName: "first", read: "succeeded", audio: [] },
        {
          promptName: "second",
          read: "rejected",
          audio: [{ messageIndex: 0, mime: "valid" }],
        },
      ]),
    ).toEqual({ status: "could-not-run" });
  });
});
