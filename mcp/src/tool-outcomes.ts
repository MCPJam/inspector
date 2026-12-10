import { McpServer } from "@modelcontextprotocol/server";
import { GUEST_SESSION_UNAVAILABLE } from "./guestMint.js";

type Transport = Parameters<McpServer["connect"]>[0];
type Message = Parameters<Transport["send"]>[0];
type PlatformStatusClass = "auth" | "not_found" | "client" | "server" | "unknown";

function platformStatusClass(status: number): PlatformStatusClass {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status >= 400 && status < 500) return "client";
  if (status >= 500 && status < 600) return "server";
  return "unknown";
}

export type ToolCompletion = {
  tool_name: string;
  duration_ms: number;
} & ToolOutcome;

type ToolOutcome =
  | { outcome: "ok" | "abandoned" }
  | { outcome: "error"; error_category: "dispatch" | "guest_mint" | "validation" }
  | {
      outcome: "error";
      error_category: "platform_api";
      platform_status_class: PlatformStatusClass;
    };

function outcome(message: Message, statusClass?: PlatformStatusClass): ToolOutcome {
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
    if (error.code === GUEST_SESSION_UNAVAILABLE) {
      return { outcome: "error", error_category: "guest_mint" };
    }
    return {
      outcome: "error",
      error_category: "platform_api",
      platform_status_class: statusClass ?? "unknown",
    };
  }
  // The SDK converts schema failures into text-only tool errors. Only inspect
  // its fixed prefixes and never forward the validation message.
  const first = Array.isArray(message.result.content) ? message.result.content[0] : undefined;
  if (first?.type === "text" && typeof first.text === "string" &&
      (first.text.startsWith("Input validation error: Invalid arguments for tool ") ||
       first.text.startsWith("Invalid arguments for tool "))) {
    return {
      outcome: "error",
      error_category: "validation",
    };
  }
  return { outcome: "error", error_category: "dispatch" };
}

/**
 * Observe the terminal RPC response or abandonment on this transport.
 * Hosted HTTP uses a fresh server for every POST. A legacy cancellation POST
 * cannot correlate with a call on another transport. An observed close of the
 * original transport before a response still counts as abandonment.
 */
export class ToolOutcomeServer extends McpServer {
  readonly registeredTools = new Set<string>();
  private readonly calls = new Map<string | number, {
    name: string;
    started: number;
    statusClass?: PlatformStatusClass;
  }>();

  constructor(
    info: ConstructorParameters<typeof McpServer>[0],
    options: ConstructorParameters<typeof McpServer>[1],
    private readonly onCompletion: (event: ToolCompletion) => void
  ) {
    super(info, options);
  }

  recordPlatformStatus(id: string | number, status: number): void {
    const call = this.calls.get(id);
    if (call) call.statusClass = platformStatusClass(status);
  }

  override async connect(transport: Transport): Promise<void> {
    // Both HTTP transports start receiving only after connect resolves.
    await super.connect(transport);
    const calls = this.calls;
    const finish = (id: string | number, result: ToolOutcome) => {
      const call = calls.get(id);
      if (!call) return;
      calls.delete(id);
      try {
        this.onCompletion({
          ...result,
          tool_name: call.name,
          duration_ms: Math.round(performance.now() - call.started),
        });
      } catch {
        console.warn("[mcp] could not record tool outcome");
      }
    };
    const onClose = transport.onclose;
    transport.onclose = () => {
      for (const id of calls.keys()) finish(id, { outcome: "abandoned" });
      onClose?.();
    };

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
      } else if ("method" in message && message.method === "notifications/cancelled") {
        const id = message.params?.requestId;
        if (typeof id === "string" || typeof id === "number") {
          finish(id, { outcome: "abandoned" });
        }
      }
      onMessage?.(message, extra);
    };

    const send = transport.send.bind(transport);
    transport.send = (message, options) => {
      if (
        "id" in message &&
        message.id !== undefined &&
        !("method" in message) &&
        calls.has(message.id)
      ) {
        finish(message.id, outcome(message, calls.get(message.id)?.statusClass));
      }
      return send(message, options);
    };
  }
}
