import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import { DriverErrorCode } from "../../src/driver/errors.js";
import { RpcConnection } from "../../src/driver/rpc.js";
import { toWire } from "../../src/driver/wire.js";

/** A connection fed raw lines, with the lines it writes back collected. */
function rawPeer() {
  const input = new PassThrough();
  const output = new PassThrough();
  const connection = new RpcConnection(input, output);
  const replies: Array<Record<string, unknown>> = [];
  output.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n")) {
      if (line.trim())
        replies.push(JSON.parse(line) as Record<string, unknown>);
    }
  });
  const send = async (line: string) => {
    input.write(`${line}\n`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  return { connection, replies, send };
}

describe("RpcConnection", () => {
  it("answers a line that isn't JSON with a parse error", async () => {
    const { replies, send } = rawPeer();
    await send("{not json");
    expect(replies).toEqual([
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: DriverErrorCode.ParseError, message: "Invalid JSON." },
      },
    ]);
  });

  it("answers null and a request without jsonrpc as invalid, and keeps serving", async () => {
    const { connection, replies, send } = rawPeer();
    let calls = 0;
    connection.handle("ping", async () => {
      calls += 1;
      return "pong";
    });
    await send("null");
    await send(JSON.stringify({ id: 1, method: "ping" }));
    await send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }));
    expect(replies.map((reply) => reply.error ?? reply.result)).toEqual([
      {
        code: DriverErrorCode.InvalidRequest,
        message: "Not a JSON-RPC 2.0 message.",
      },
      {
        code: DriverErrorCode.InvalidRequest,
        message: "Not a JSON-RPC 2.0 message.",
      },
      "pong",
    ]);
    expect(replies[1]?.id).toBe(1);
    expect(calls).toBe(1);
  });

  it("rejects a reply with neither a result nor an error, or with error null", async () => {
    const { connection, send } = rawPeer();
    const first = connection.request("callback.invoke", {});
    const second = connection.request("callback.invoke", {});
    await send(JSON.stringify({ jsonrpc: "2.0", id: 1 }));
    await send(JSON.stringify({ jsonrpc: "2.0", id: 2, error: null }));
    await expect(first).rejects.toThrow(/neither a result nor an error/);
    await expect(second).rejects.toThrow(/neither a result nor an error/);
  });

  it("still settles well-formed replies", async () => {
    const { connection, send } = rawPeer();
    const ok = connection.request("callback.invoke", {});
    const failed = connection.request("callback.invoke", {});
    await send(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }));
    await send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        error: { code: -32012, message: "boom" },
      })
    );
    await expect(ok).resolves.toBeNull();
    await expect(failed).rejects.toThrow("boom");
  });
});

describe("toWire", () => {
  it("keeps a __proto__ key in tool output as an own key", () => {
    const output = JSON.parse(
      '{"__proto__": {"polluted": true}, "text": "hi"}'
    );
    expect(JSON.parse(JSON.stringify(toWire(output)))).toEqual(output);
  });
});
