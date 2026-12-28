import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createOpenCode } from "@ai-sdk/harness-opencode";
import { WebSocketServer } from "ws";

const finish = {
  type: "finish",
  finishReason: { unified: "stop", raw: "stop" },
  totalUsage: { inputTokens: {}, outputTokens: {} },
};

for (const failed of [true, false]) {
  test(`OpenCode reattaches to a buffered ${failed ? "failed" : "finished"} turn`, {
    timeout: 5000,
  }, async (t) => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    t.after(() => {
      for (const client of server.clients) client.terminate();
      server.close();
    });
    await once(server, "listening");
    const { port } = server.address();
    const inbound = [];
    const dead = "OpenCode event stream ended before the turn settled.";
    server.on("connection", (ws) => {
      ws.send(JSON.stringify({ type: "bridge-hello" }));
      ws.on("message", (raw) => {
        const request = JSON.parse(raw);
        inbound.push(request.type);
        if (request.type !== "resume") return;
        if (failed) ws.send(JSON.stringify({ type: "error", error: dead, seq: 10 }));
        ws.send(JSON.stringify({ ...finish, seq: 11 }));
        ws.send(JSON.stringify({
          type: "debug-event", level: "info", subsystem: "test", message: "replayed",
        }));
      });
    });

    const replayed = Promise.withResolvers();
    const harness = createOpenCode({ provider: "anthropic", auth: {} });
    const session = await harness.doStart({
      sessionId: "terminal-replay",
      sessionWorkDir: "/workspace",
      continueFrom: {
        type: "resume-session",
        harnessId: "opencode",
        specificationVersion: "harness-v1",
        data: { bridge: { port, token: "test-only", lastSeenEventId: 9 } },
      },
      observability: { report: () => replayed.resolve() },
      sandboxSession: {
        getPortEndpoint: () => ({ url: `ws://127.0.0.1:${port}` }),
        run: () => ({ exitCode: 0, stdout: "/home/user", stderr: "" }),
        readTextFile: () => JSON.stringify({ version: 1, state: "complete", skills: [] }),
      },
    });
    // The diagnostic follows both terminal frames through the real channel.
    await replayed.promise;
    const seen = [];
    const control = await session.doContinueTurn({
      abortSignal: new AbortController().signal,
      skills: [],
      emit: (event) => seen.push(event.type),
    });
    if (failed) {
      await assert.rejects(control.done, (reason) => reason === dead);
      assert.deepEqual(seen, ["error"]);
    } else {
      await control.done;
      assert.deepEqual(seen, ["finish"]);
    }
    assert.deepEqual(inbound, ["resume"]);
    await session.doDetach();
  });
}

test("an API decision cannot start a replacement OpenCode turn after losing an unfinished bridge", async (t) => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  await once(server, "listening");
  const { port } = server.address();
  server.on("connection", (ws) => ws.close());
  const harness = createOpenCode({
    provider: "anthropic",
    auth: { MCPJAM_OPENCODE_API_APPROVAL: "1" },
  });
  let spawns = 0;
  await assert.rejects(harness.doStart({
    sessionId: "lost-approval",
    sessionWorkDir: "/workspace",
    continueFrom: {
      type: "resume-session",
      harnessId: "opencode",
      specificationVersion: "harness-v1",
      data: { bridge: { port, token: "test-only", lastSeenEventId: 9 } },
    },
    sandboxSession: {
      getPortEndpoint: () => ({ url: `ws://127.0.0.1:${port}` }),
      run: () => ({ exitCode: 0, stdout: "/home/user", stderr: "" }),
      readTextFile: () => JSON.stringify({ type: "tool-call", seq: 9 }),
      spawn: () => { spawns++; throw new Error("Unexpected replacement process"); },
    },
  }), /OpenCode process for this approval ended/);
  assert.equal(spawns, 0);
});
