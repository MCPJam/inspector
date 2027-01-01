import { afterEach, describe, expect, it } from "vitest";
import {
  createFixtureHandler,
  type BuildFixtureServerOptions,
} from "./dual-era-fixture.js";
import {
  EVENTS_EXTENSION_ID,
  FIXTURE_EVENT_NAME,
  FixtureEventsHub,
} from "./dual-era-events.js";

/**
 * Each switch of the dual-era Events server, read off the raw HTTP answer: the
 * one thing it breaks, next to the same request on a URL without it.
 */
describe("dual-era fixture Events switches", () => {
  let hub: FixtureEventsHub | undefined;

  afterEach(() => {
    hub?.close();
    hub = undefined;
  });

  function serve() {
    hub = new FixtureEventsHub({ autoEmitMs: 0, heartbeatMs: 50 });
    const options: BuildFixtureServerOptions = { events: hub };
    const handler = createFixtureHandler(options);
    let id = 0;
    const send = (
      query: string,
      method: string,
      params: Record<string, unknown>,
      signal?: AbortSignal
    ) =>
      handler.fetch(
        new Request(`http://127.0.0.1/mcp${query}`, {
          method: "POST",
          ...(signal ? { signal } : {}),
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": method,
            ...(typeof params.name === "string"
              ? { "mcp-name": params.name }
              : {}),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: ++id,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {
                  name: "switch-test",
                  version: "1.0.0",
                },
                "io.modelcontextprotocol/clientCapabilities": {
                  extensions: { [EVENTS_EXTENSION_ID]: {} },
                },
              },
            },
          }),
        })
      );
    const ask = async (
      query: string,
      method: string,
      params: Record<string, unknown> = {}
    ) => (await (await send(query, method, params)).json()) as Answer;
    /** Everything a stream writes in `ms`, comments included. */
    const read = async (query: string, ms: number, params = {}) => {
      const controller = new AbortController();
      const response = await send(
        query,
        "events/stream",
        { ...target, cursor: null, ...params },
        controller.signal
      );
      const timer = setTimeout(() => controller.abort(), ms);
      let text = "";
      const decoder = new TextDecoder();
      const reader = response.body!.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        clearTimeout(timer);
      }
      const messages = text
        .split("\n")
        .filter((line) => line.startsWith("data: {"))
        .map((line) => JSON.parse(line.slice("data: ".length)) as Message);
      return { text, messages };
    };
    return { hub, ask, read };
  }

  interface Answer {
    result?: Record<string, unknown> & {
      events?: Array<{ payloadSchema?: { properties: object } }>;
    };
    error?: { code: number };
  }
  interface Message {
    method?: string;
    params?: Record<string, unknown>;
  }
  const target = { name: FIXTURE_EVENT_NAME, arguments: {} };
  const kinds = (messages: Message[]) => [
    ...new Set(messages.map(({ method }) => method?.split("/").at(-1))),
  ];
  const fields = (answer: Answer) =>
    Object.keys(answer.result?.events?.[0]?.payloadSchema?.properties ?? {});

  it("eventsSchema adds an optional field while a stream is open", async () => {
    const { ask, read } = serve();
    expect(fields(await ask("", "events/list"))).toEqual(["note", "sequence"]);
    for (const [query, ends] of [
      ["?eventsSchema=add-field", false],
      ["?eventsSchema=add-field-terminate", true],
    ] as const) {
      expect(fields(await ask(query, "events/list"))).toHaveLength(2);
      const { messages } = await read(query, 900);
      expect(kinds(messages).includes("terminated")).toBe(ends);
      expect(fields(await ask(query, "events/list"))).toEqual([
        "note",
        "sequence",
        "added1",
      ]);
    }
  });

  it("eventsStream silences the heartbeat, or sends it as a comment", async () => {
    const { read } = serve();
    const [plain, silent, comments] = await Promise.all([
      read("", 400),
      read("?eventsStream=no-heartbeat", 400),
      read("?eventsStream=comment-heartbeat", 400),
    ]);
    expect(kinds(plain.messages)).toEqual(["active", "heartbeat"]);
    expect(plain.text).not.toContain(": keepalive");
    expect(kinds(silent.messages)).toEqual(["active"]);
    expect(silent.text).not.toContain(": keepalive");
    expect(kinds(comments.messages)).toEqual(["active"]);
    expect(comments.text).toContain(": keepalive");
  });

  it("eventsCursor changes only a poll that has no cursor", async () => {
    const { hub, ask } = serve();
    for (const [query, absent] of [
      ["", { events: 0 }],
      ["?eventsCursor=absent-replays", { events: 1 }],
      ["?eventsCursor=absent-rejected", { code: -32602 }],
    ] as const) {
      await ask(query, "events/poll", { ...target, cursor: null });
      hub
        .for(
          query.slice(1),
          query ? { eventsCursor: query.split("=")[1] as "absent-replays" } : {}
        )
        .emit();
      const fromNull = await ask(query, "events/poll", {
        ...target,
        cursor: null,
      });
      expect(fromNull.result?.events).toEqual([]);
      const without = await ask(query, "events/poll", target);
      expect(
        without.error
          ? { code: without.error.code }
          : { events: without.result?.events?.length }
      ).toEqual(absent);
    }
  });

  it("eventsReplay keeps the two newest events, and says so or not", async () => {
    const { hub, ask, read } = serve();
    for (const [query, replayed, poll, active] of [
      ["", 3, false, false],
      ["?eventsReplay=capped", 2, true, true],
      ["?eventsReplay=capped-silent", 2, false, undefined],
    ] as const) {
      const start = await ask(query, "events/poll", {
        ...target,
        cursor: null,
      });
      const state = hub.for(
        query.slice(1),
        query ? { eventsReplay: query.split("=")[1] as "capped" } : {}
      );
      for (const note of ["a", "b", "c"]) state.emit({ note });
      const cursor = start.result?.cursor;
      const page = await ask(query, "events/poll", { ...target, cursor });
      expect(page.result?.events).toHaveLength(replayed);
      expect(page.result?.truncated).toBe(poll);
      const { messages } = await read(query, 150, { cursor });
      expect(
        messages.filter(({ method }) => method?.endsWith("/event"))
      ).toHaveLength(replayed);
      expect(messages[0]?.params?.truncated).toBe(active);
    }
  });

  it("eventsReplay=none sends null cursors and never replays", async () => {
    const { hub, ask, read } = serve();
    const query = "?eventsReplay=none";
    const start = await ask(query, "events/poll", { ...target, cursor: null });
    expect(start.result?.cursor).toBeNull();
    hub.for(query.slice(1), { eventsReplay: "none" }).emit();
    for (const cursor of [{}, { cursor: null }, { cursor: "fx:0" }]) {
      const page = await ask(query, "events/poll", { ...target, ...cursor });
      expect(page.result).toMatchObject({ events: [], cursor: null });
    }
    const { messages } = await read(query, 150, { cursor: null });
    expect(kinds(messages)).toContain("active");
    expect(kinds(messages)).not.toContain("event");
    for (const { params } of messages) expect(params?.cursor).toBeNull();
  });
});
