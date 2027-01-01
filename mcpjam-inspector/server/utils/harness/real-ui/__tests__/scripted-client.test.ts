import { expect, it } from "vitest";
import { ScriptedClient } from "../../../../test/support/web-clients/scripted-client.js";

it("drives an opaque conversation through the shared steps", async () => {
  const client = new ScriptedClient("one");
  const result = await client.run();
  expect(client.steps).toEqual([
    "identity",
    "sign_in_check",
    "connector",
    "new_chat",
    "enable_connector",
    "send",
    "reply",
    "read_conversation",
  ]);
  expect(result.conversation).not.toHaveProperty("url");
  expect(client.observations).toEqual([
    {
      attemptId: "one",
      receiptId: "one:chat:1:receipt",
      conversationId: "one:chat:1",
    },
  ]);
  expect(client.recording).toBe(false);
});

it.each([{ target: "other" }, { generation: 2 }])(
  "fences changed identity %j",
  async (change) => {
    const client = new ScriptedClient("one");
    Object.assign(client.actual, change);
    await expect(client.run()).rejects.toMatchObject({
      failure: { step: "identity" },
    });
    expect(client.commands).toEqual([]);
    client.actual = { ...client.expected };
    await expect(
      client.run({
        beforeSend() {
          Object.assign(client.actual, change);
        },
      }),
    ).rejects.toThrow("Client identity changed");
    expect(client.commands).toEqual(["ensure", "open", "enable"]);
  },
);

it("resumes without dispatching twice after a lost acknowledgement", async () => {
  const client = new ScriptedClient("one");
  client.disconnectAfterDispatch = true;
  await expect(client.run()).rejects.toMatchObject({
    failure: { kind: "send_ambiguous" },
  });
  expect(client.recording).toBe(false);
  expect((await client.run()).resumed).toBe(true);
  expect(client.commands.filter((c) => c === "dispatch")).toHaveLength(1);
});

it("cancels only one of two progressing attempts", async () => {
  const a = new ScriptedClient("one"),
    b = new ScriptedClient("two");
  const stop = new AbortController();
  const barrier = Promise.withResolvers<void>();
  const first = a.run({
    signal: stop.signal,
    beforeSend: () => barrier.promise,
  });
  const second = b.run({
    beforeSend() {
      stop.abort();
      barrier.resolve();
    },
  });
  await expect(first).rejects.toThrow();
  expect((await second).conversation.conversationId).toBe("two:chat:1");
  expect(a.commands).toEqual(["ensure", "open", "enable"]);
  expect(a.recording || b.recording).toBe(false);
});

it("times out using only the attempt clock", async () => {
  const client = new ScriptedClient("one");
  client.replyReady = false;
  await expect(client.run()).rejects.toMatchObject({
    failure: { kind: "reply_timeout" },
  });
  expect(client.clock.now().getTime()).toBe(1000);
  expect(client.recording).toBe(false);
});
