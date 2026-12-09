import { McpServer } from "@modelcontextprotocol/server";
import { GUEST_SESSION_UNAVAILABLE } from "./guestMint.js";

type Transport = Parameters<McpServer["connect"]>[0];
type Message = Parameters<Transport["send"]>[0];

export type ToolCompletion = {
  tool_name: string;
  duration_ms: number;
} & ToolOutcome;

type ToolOutcome =
  | { outcome: "ok" }
  | {
      outcome: "error";
      error_category: "dispatch" | "guest_mint" | "platform_api";
    };

function outcome(message: Message): ToolOutcome {
  if ("error" in message) return { outcome: "error", error_category: "dispatch" };
  if (!("result" in message) || message.result.isError !== true) {
    return { outcome: "ok" };
  }
  const content = message.result.structuredContent;
  const error =
    typeof content === "object" && content !== null && "error" in content
      ? content.error
      : undefined;
  if (typeof error === "object" && error !== null && "code" in error) {
    return {
      outcome: "error",
      error_category:
        error.code === GUEST_SESSION_UNAVAILABLE ? "guest_mint" : "platform_api",
    };
  }
  return { outcome: "error", error_category: "dispatch" };
}

/** Observe the real terminal RPC response without parsing or cloning HTTP bodies. */
export class ToolOutcomeServer extends McpServer {
  readonly registeredTools = new Set<string>();

  constructor(
    info: ConstructorParameters<typeof McpServer>[0],
    options: ConstructorParameters<typeof McpServer>[1],
    private readonly onCompletion: (event: ToolCompletion) => void
  ) {
    super(info, options);
  }

  override async connect(transport: Transport): Promise<void> {
    // Both HTTP transports start receiving only after connect resolves.
    await super.connect(transport);
    const calls = new Map<string | number, { name: string; started: number }>();
    const onMessage = transport.onmessage;
    transport.onmessage = (message, extra) => {
      if (
        "id" in message &&
        "method" in message &&
        message.method === "tools/call"
      ) {
        const name = message.params?.name;
        if (typeof name === "string" && this.registeredTools.has(name)) {
          calls.set(message.id, { name, started: performance.now() });
        }
      }
      onMessage?.(message, extra);
    };

    const send = transport.send.bind(transport);
    transport.send = (message, options) => {
      if (
        "id" in message &&
        message.id !== undefined &&
        !("method" in message)
      ) {
        const call = calls.get(message.id);
        if (call) {
          calls.delete(message.id);
          this.onCompletion({
            ...outcome(message),
            tool_name: call.name,
            duration_ms: Math.round(performance.now() - call.started),
          });
        }
      }
      return send(message, options);
    };
  }
}
