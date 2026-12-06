/**
 * An in-memory ACP agent for tests: the SDK's own agent-side app, connected
 * to the Inspector's client over in-memory streams. No process is started.
 */
import {
  agent as acpAgent,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AgentContext,
  type NewSessionRequest,
  type PermissionOption,
  type RequestPermissionResponse,
  type SessionUpdate,
  type StopReason,
  type Stream,
} from "@agentclientprotocol/sdk";

export interface FakeTurn {
  text: string;
  signal: AbortSignal;
  update: (update: SessionUpdate) => Promise<void>;
  requestPermission: (
    toolCallId: string,
    title: string,
    options: PermissionOption[],
  ) => Promise<RequestPermissionResponse>;
}

export interface FakeAgentState {
  newSessions: NewSessionRequest[];
  cancels: number;
}

export const ALLOW_DENY: PermissionOption[] = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];

/**
 * Serve a fake agent on `stream`. `onPrompt` scripts each turn; a turn that
 * waits on `signal` is ended by a `session/cancel`.
 */
export function serveFakeAgent(
  stream: Stream,
  onPrompt: (turn: FakeTurn) => Promise<StopReason>,
  options: { failNewSession?: string } = {},
): FakeAgentState {
  const state: FakeAgentState = { newSessions: [], cancels: 0 };
  let turnAbort: AbortController | null = null;
  const sessionId = "agent-session-1";

  const bindTurn = (client: AgentContext, text: string): FakeTurn => {
    turnAbort = new AbortController();
    return {
      text,
      signal: turnAbort.signal,
      update: (update) =>
        client.notify(methods.client.session.update, { sessionId, update }),
      requestPermission: (toolCallId, title, permissionOptions) =>
        client.request(methods.client.session.requestPermission, {
          sessionId,
          toolCall: { toolCallId, title },
          options: permissionOptions,
        }),
    };
  };

  acpAgent({ name: "fake-agent" })
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {},
    }))
    .onRequest(methods.agent.session.new, ({ params }) => {
      state.newSessions.push(params);
      if (options.failNewSession) throw new Error(options.failNewSession);
      return { sessionId };
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      const first = params.prompt[0];
      const text = first && first.type === "text" ? first.text : "";
      const stopReason = await onPrompt(bindTurn(client, text));
      return { stopReason };
    })
    .onNotification(methods.agent.session.cancel, () => {
      state.cancels += 1;
      turnAbort?.abort();
    })
    .connect(stream);
  return state;
}

/** A pair of message-level streams, one per side. */
export function inMemoryStreamPair(): { client: Stream; agent: Stream } {
  const toAgent = new TransformStream();
  const toClient = new TransformStream();
  return {
    client: { writable: toAgent.writable, readable: toClient.readable },
    agent: { writable: toClient.writable, readable: toAgent.readable },
  };
}

/**
 * Byte-level pipes shaped like a child's stdio, with the fake agent speaking
 * newline-delimited JSON on the far end.
 */
export function inMemoryStdio(): {
  stdin: WritableStream<Uint8Array>;
  stdout: ReadableStream<Uint8Array>;
  agentStream: Stream;
} {
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  return {
    stdin: clientToAgent.writable,
    stdout: agentToClient.readable,
    agentStream: ndJsonStream(agentToClient.writable, clientToAgent.readable),
  };
}

/** Resolves once `signal` aborts. */
export function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
