import type { HarnessV1 } from "@ai-sdk/harness";
import { preserveLifecycleDataField } from "../lifecycle-data-field.js";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { z } from "zod";
import { withBridgeToken } from "@ai-sdk/harness/utils";
import type { HarnessMcpJson } from "../mcp-config.js";
import { logHarnessAuthDiagnostic } from "../harness-auth-diagnostic.js";
const response = z.object({
  type: z.literal("mcpjam-mcp-refreshed"),
  id: z.string(),
  ok: z.boolean(),
});
const diagnosticReason = z.enum([
  "none",
  "refresh-unavailable",
  "configuration-rejected",
  "refresh-failed",
]);

/** A side socket never sends start/resume and therefore never owns the stream. */
export async function refreshForwardingBridge(args: {
  endpoint: { url: string; headers?: Readonly<Record<string, string>> };
  token: string;
  servers: HarnessMcpJson["mcpServers"];
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<void> {
  try {
    args.signal?.throwIfAborted();
  } catch (error) {
    logHarnessAuthDiagnostic({
      event: "refresh",
      requestStage: "forwarding-refresh",
      denialReason: "refresh-cancelled",
      refreshOutcome: "cancelled",
    });
    throw error;
  }
  const endpoint = withBridgeToken({
    endpoint: args.endpoint,
    token: args.token,
  });
  const id = randomUUID();
  const payload = JSON.stringify({
    type: "mcpjam-refresh-mcp",
    id,
    servers: args.servers,
  });
  if (Buffer.byteLength(payload) > 1024 * 1024)
    throw new Error("Forwarding configuration exceeds the refresh limit.");
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(endpoint.url, { headers: endpoint.headers });
    let settled = false;
    let sent = false;
    const finish = (
      error?: Error,
      runtimeReason?:
        "refresh-unavailable" | "configuration-rejected" | "refresh-failed",
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      args.signal?.removeEventListener("abort", abort);
      socket.terminate();
      const message = error?.message;
      const refreshOutcome = !error
        ? "acknowledged"
        : message?.includes("refused")
          ? "refused"
          : message?.includes("did not confirm")
            ? "timeout"
            : message?.includes("connection failed")
              ? "connection-failed"
              : message?.includes("closed before")
                ? "closed"
                : message?.includes("invalid forwarding refresh response")
                  ? "invalid-response"
                  : message?.includes("cancelled")
                    ? "cancelled"
                    : "failed";
      logHarnessAuthDiagnostic({
        event: "refresh",
        requestStage: "forwarding-refresh",
        denialReason: runtimeReason
          ? runtimeReason === "configuration-rejected"
            ? "refresh-configuration-rejected"
            : runtimeReason === "refresh-unavailable"
              ? "refresh-unavailable"
              : "refresh-reconnect-failed"
          : refreshOutcome === "acknowledged"
            ? "none"
            : `refresh-${refreshOutcome}`,
        refreshOutcome,
      });
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(new Error("Forwarding refresh was cancelled."));
    const timer = setTimeout(
      () =>
        finish(
          new Error("The runtime did not confirm the forwarding refresh."),
        ),
      args.timeoutMs ?? 45_000,
    );
    args.signal?.addEventListener("abort", abort, { once: true });
    socket.once("error", () =>
      finish(new Error("Forwarding refresh connection failed.")),
    );
    socket.once("close", () =>
      finish(
        new Error(
          "The runtime closed before confirming the forwarding refresh.",
        ),
      ),
    );
    socket.on("message", (data) => {
      let value: unknown;
      try {
        value = JSON.parse(data.toString());
      } catch {
        finish(
          new Error(
            "The runtime returned an invalid forwarding refresh response.",
          ),
        );
        return;
      }
      if (
        !sent &&
        value &&
        typeof value === "object" &&
        "type" in value &&
        value.type === "bridge-hello"
      ) {
        sent = true;
        socket.send(payload);
        return;
      }
      if (!sent) return;
      const ack = response.safeParse(value);
      if (!ack.success || ack.data.id !== id) return;
      const reason =
        value && typeof value === "object" && "reason" in value
          ? diagnosticReason.safeParse(value.reason)
          : undefined;
      const runtimeReason = reason?.success ? reason.data : undefined;
      finish(
        ack.data.ok
          ? undefined
          : new Error("The runtime refused the forwarding refresh."),
        ack.data.ok || runtimeReason === "none" ? undefined : runtimeReason,
      );
    });
  });
}

const bridgeState = z.object({
  data: z.object({
    bridge: z.object({
      port: z.number().int().positive(),
      token: z.string().min(1),
    }),
    mcpjamForwardingPolicy: z.string().min(1),
  }),
});

function withPolicyStamp(
  schema: NonNullable<HarnessV1["lifecycleStateSchema"]>,
) {
  return preserveLifecycleDataField(
    schema,
    "mcpjamForwardingPolicy",
    z.string().min(1),
  );
}

function withoutRespawn<T extends object>(sandbox: T): T {
  return new Proxy(sandbox, {
    get(target, property) {
      if (property === "spawn")
        return () => {
          throw new Error(
            "The paused harness process is unavailable. Start a new turn.",
          );
        };
      const value = Reflect.get(target, property);
      if (property === "restricted" && typeof value === "function")
        return () => withoutRespawn(value.call(target));
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function withForwardingResume<T extends HarnessV1>(
  harness: T,
  servers: HarnessMcpJson["mcpServers"],
  policyDigest: string,
  patchBootstrap?: (source: string) => string,
): T {
  const lifecycleStateSchema = harness.lifecycleStateSchema
    ? withPolicyStamp(harness.lifecycleStateSchema)
    : undefined;
  return new Proxy(harness, {
    get(target, key) {
      if (key === "lifecycleStateSchema") return lifecycleStateSchema;
      if (key === "getBootstrap" && target.getBootstrap && patchBootstrap)
        return async (...args: Parameters<NonNullable<T["getBootstrap"]>>) => {
          const bootstrap = await target.getBootstrap!(...args);
          return {
            ...bootstrap,
            files: bootstrap.files.map((file) =>
              file.path.endsWith("/bridge.mjs") ||
              file.path.endsWith("/warm-bridge.mjs")
                ? {
                    ...file,
                    content: patchBootstrap(file.content),
                  }
                : file,
            ),
          };
        };
      if (key === "doStart")
        return async (options: Parameters<T["doStart"]>[0]) => {
          if (options.continueFrom) {
            logHarnessAuthDiagnostic({
              event: "refresh",
              requestStage: "forwarding-refresh",
              denialReason: "none",
              refreshOutcome: "started",
            });
            let state: z.infer<typeof bridgeState>;
            try {
              state = bridgeState.parse(options.continueFrom);
            } catch (error) {
              logHarnessAuthDiagnostic({
                event: "refresh",
                requestStage: "forwarding-refresh",
                denialReason: "refresh-invalid-state",
                refreshOutcome: "refused",
              });
              throw error;
            }
            const {
              data: { bridge, mcpjamForwardingPolicy },
            } = state;
            if (mcpjamForwardingPolicy !== policyDigest) {
              logHarnessAuthDiagnostic({
                event: "refresh",
                requestStage: "forwarding-refresh",
                denialReason: "refresh-policy-mismatch",
                refreshOutcome: "refused",
              });
              throw new Error("The pending turn's tool policy has changed.");
            }
            if (!("getPortEndpoint" in options.sandboxSession)) {
              logHarnessAuthDiagnostic({
                event: "refresh",
                requestStage: "forwarding-refresh",
                denialReason: "refresh-endpoint-unavailable",
                refreshOutcome: "refused",
              });
              throw new Error("Forwarding refresh needs a bridge endpoint.");
            }
            let endpoint: Parameters<
              typeof refreshForwardingBridge
            >[0]["endpoint"];
            try {
              endpoint = await options.sandboxSession.getPortEndpoint({
                port: bridge.port,
                protocol: "ws",
              });
            } catch (error) {
              logHarnessAuthDiagnostic({
                event: "refresh",
                requestStage: "forwarding-refresh",
                denialReason: "refresh-endpoint-unavailable",
                refreshOutcome: "refused",
              });
              throw error;
            }
            await refreshForwardingBridge({
              endpoint,
              token: bridge.token,
              servers,
              signal: options.abortSignal,
            });
            // A lost paused bridge must never cause the adapter to rerun its turn.
            const sandboxSession = withoutRespawn(options.sandboxSession);
            return target.doStart({ ...options, sandboxSession });
          }
          logHarnessAuthDiagnostic({
            event: "refresh",
            requestStage: "forwarding-refresh",
            denialReason: "refresh-not-requested",
            refreshOutcome: "not-requested",
          });
          return target.doStart(options);
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
