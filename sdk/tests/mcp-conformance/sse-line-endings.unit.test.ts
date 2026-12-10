import { describe, expect, it } from "vitest";
import {
  drainFrames,
  parseSseEvents,
} from "../../src/mcp-conformance/raw-capture.js";

const data = (frames: { data: string }[]) => frames.map((frame) => frame.data);

describe("SSE line endings", () => {
  it("parses CR-only, LF-only and CRLF frames alike", () => {
    for (const eol of ["\r", "\n", "\r\n"]) {
      const body = `event: message${eol}data: a${eol}${eol}data: b${eol}${eol}`;
      expect(data(parseSseEvents(body))).toEqual(["a", "b"]);
    }
  });

  it("yields a CR-only frame as soon as its blank line arrives", () => {
    const { frames, rest } = drainFrames("data: a\r\r");
    expect(data(frames)).toEqual(["a"]);
    expect(rest).toBe("");
  });

  it("joins a CRLF split across two chunks into one line break", () => {
    const first = drainFrames("data: a\r");
    expect(first.frames).toEqual([]);
    const second = drainFrames(`${first.rest}\ndata: b\r\n\r\n`);
    expect(data(second.frames)).toEqual(["a\nb"]);
  });
});
