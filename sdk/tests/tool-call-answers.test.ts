import { describe, expect, it } from "vitest";
import { ToolCallAnswers } from "../src/mcp-client-manager/tool-call-answers.js";

function observer() {
  let now = 0;
  const answers = new ToolCallAnswers(() => now);
  const send = (message: unknown, serverId = "s") =>
    answers.observe({ direction: "send", serverId, message });
  const receive = (message: unknown, serverId = "s") =>
    answers.observe({ direction: "receive", serverId, message });
  return { answers, send, receive, at: (ms: number) => (now = ms) };
}

const call = (id: number | string, name: string) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: {} },
});
const error = (id: number | string, code: number) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message: "no" },
});
const result = (id: number | string) => ({
  jsonrpc: "2.0",
  id,
  result: { content: [] },
});

describe("ToolCallAnswers", () => {
  it("records error codes of any method, and a tool's request and result", () => {
    const { answers, send, receive, at } = observer();
    at(10);
    send(call(1, "echo"));
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    receive(error(2, -32602));
    receive(result(1));
    expect(answers.since("s", "echo", 10)).toEqual({
      errorCodes: new Set([-32602]),
      toolRequestSent: true,
      toolResultArrived: true,
    });
    // Before the window, and for another tool or server, nothing.
    expect(answers.since("s", "echo", 11).toolRequestSent).toBe(false);
    expect(answers.since("s", "other", 10).toolResultArrived).toBe(false);
    expect(answers.since("t", "echo", 0).errorCodes.size).toBe(0);
  });

  it("counts an error a reconnect's initialize got during the call", () => {
    const { answers, send, receive, at } = observer();
    at(1);
    send(call(1, "echo"));
    send({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} });
    receive(error(0, -32602));
    expect(answers.since("s", "echo", 1).errorCodes.has(-32602)).toBe(true);
  });

  it("forgets a tool call whose id another method reuses", () => {
    const { answers, send, receive } = observer();
    send(call(7, "echo"));
    send({ jsonrpc: "2.0", id: 7, method: "resources/read" });
    receive(result(7));
    expect(answers.since("s", "echo", 0).toolResultArrived).toBe(false);
  });

  it("ignores the server's own requests and the client's answers to them", () => {
    const { answers, send, receive } = observer();
    send(call(1, "echo"));
    receive({
      jsonrpc: "2.0",
      id: 1,
      method: "elicitation/create",
      params: {},
    });
    send({ jsonrpc: "2.0", id: 1, result: { action: "accept" } });
    expect(answers.since("s", "echo", 0).toolResultArrived).toBe(false);
    receive(result(1));
    expect(answers.since("s", "echo", 0).toolResultArrived).toBe(true);
  });

  it("keeps a long call's own answer among many other frames", () => {
    const { answers, send, receive, at } = observer();
    at(100);
    send(call("long", "slow"));
    receive(error("long", 404));
    for (let i = 0; i < 20_000; i += 1) {
      at(200 + i);
      send(call(i, `tool-${i % 50}`));
      receive(result(i));
    }
    expect(answers.since("s", "slow", 100).errorCodes.has(404)).toBe(true);
  });

  it("bounds what it keeps by distinct codes and tool names", () => {
    const { answers, send, receive } = observer();
    for (let i = 0; i < 3_000; i += 1) {
      send(call(i, `tool-${i}`));
      receive(error(i, -40_000 - i));
    }
    const wire = answers.since("s", "tool-2999", 0);
    expect(wire.errorCodes.size).toBe(1_024);
    expect(wire.errorCodes.has(-42_999)).toBe(true);
    expect(wire.errorCodes.has(-40_000)).toBe(false);
    expect(answers.since("s", "tool-0", 0).toolRequestSent).toBe(false);
  });

  it("matches by time: another call's error in the window counts (the limit)", () => {
    const { answers, send, receive, at } = observer();
    at(5);
    send(call(1, "a"));
    send(call(2, "b"));
    receive(error(2, -32602));
    expect(answers.since("s", "a", 5).errorCodes.has(-32602)).toBe(true);
  });

  it("never throws on a frame it cannot read", () => {
    const { answers } = observer();
    const hostile = {
      get id() {
        throw new Error("boom");
      },
    };
    expect(() =>
      answers.observe({ direction: "receive", serverId: "s", message: hostile })
    ).not.toThrow();
    expect(() =>
      answers.observe({
        direction: "send",
        serverId: "s",
        message: [call(1, "x")],
      })
    ).not.toThrow();
  });
});
