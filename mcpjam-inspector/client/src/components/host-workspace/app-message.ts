import type {
  AuthFetch,
  TelemetrySink,
} from "@/components/client-workspace/client-page-services";
import type { AppMessageSender } from "@/lib/app-message-dispatch";
import type { ThreadAppScope } from "./thread-app-api";
import type { WidgetHost } from "@mcpjam/widget-react";
import {
  parsePluginMessage,
  pluginMessageSendMode,
  type PluginMessageIntent,
} from "@/shared/plugin-message";
import { logPluginExtensionIssue } from "@/lib/plugin-extension-logs";
import type { ThreadAppHandle } from "./thread-app-api";
import {
  observeExtensionOperation,
  type ExtensionOperationProfile,
} from "@/lib/extension-operation-health";

/** Host-supplied dispatch uses the normal composer/session gates, not a second session. */
export function withAppMessages(
  owned: WidgetHost,
  policy: WidgetHost,
  handle: ThreadAppHandle,
  port: {
    /** A function is read when the request arrives (global Apps follow the current chat). */
    threadId: string | (() => string);
    isLive: () => boolean;
    send: AppMessageSender;
    signal?: AbortSignal;
    /** Which client profile App messages are counted under. */
    profile?: ExtensionOperationProfile | (() => ExtensionOperationProfile);
    /** The page's sink, which counts them. */
    telemetry: TelemetrySink;
  },
): WidgetHost {
  const allowed = (
    args: Parameters<
      WidgetHost["resolvers"]["resolveEffectiveMcpAppsCapabilities"]
    >[0],
  ) =>
    !!handle.messageEnabled &&
    !!policy.resolvers.resolveEffectiveHostCapabilities(args).message &&
    policy.resolvers.resolveEffectiveMcpAppsCapabilities(args).message;
  return {
    ...owned,
    services: {
      ...owned.services,
      ...(handle.messageEnabled
        ? {
            sendMessage: async (value: unknown) => {
              if (!port.isLive()) throw new Error("This App is closed");
              const params = parsePluginMessage(value);
              const intent = {
                instanceToken: handle.instanceToken,
                operationId: crypto.randomUUID(),
                sourceThreadId:
                  typeof port.threadId === "function"
                    ? port.threadId()
                    : port.threadId,
                params,
              };
              const accepted = await observeExtensionOperation(
                {
                  operation: "app_message",
                  profile:
                    typeof port.profile === "function"
                      ? port.profile()
                      : port.profile,
                  applied: (result) =>
                    typeof result === "object" ? result.applied : undefined,
                  telemetry: port.telemetry,
                },
                () => port.send(intent, port.isLive, port.signal),
                (result) => result !== false,
              );
              if (!accepted && !pluginMessageSendMode(params).send) {
                logPluginExtensionIssue({
                  code: "app-draft-refused",
                  level: "warning",
                  message:
                    "An App's draft wasn't added to the composer. Retry the App's action once the chat is idle and editable, or remove App items if the composer is full.",
                  dedupeKey: "app-draft-refused",
                });
                throw new Error(
                  "The draft could not be added to the composer. Try again when the chat is ready.",
                );
              }
              if (!accepted)
                throw new Error("The App message could not be sent");
              return {};
            },
          }
        : {}),
    },
    resolvers: {
      ...owned.resolvers,
      resolveEffectiveHostCapabilities: (args) => ({
        ...owned.resolvers.resolveEffectiveHostCapabilities(args),
        ...(allowed(args)
          ? {
              experimental: {
                ...owned.resolvers.resolveEffectiveHostCapabilities(args)
                  .experimental,
                "openai/message": {},
              },
              message:
                policy.resolvers.resolveEffectiveHostCapabilities(args).message,
            }
          : {}),
      }),
      resolveEffectiveMcpAppsCapabilities: (args) => ({
        ...owned.resolvers.resolveEffectiveMcpAppsCapabilities(args),
        message: allowed(args),
      }),
    },
  };
}

/** Called by usePluginMessage.prepareNew, before resetting the source chat. */
export async function prepareNewAppMessage(
  authFetch: AuthFetch,
  scope: ThreadAppScope,
  serverId: string,
  intent: PluginMessageIntent,
  isCurrent: () => boolean,
): Promise<PluginMessageIntent | null> {
  if (!isCurrent()) return null;
  const response = await authFetch(
    "/api/web/apps/plugin-instances/message/prepare",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: scope.projectId,
        pluginWorkspace: scope.pluginWorkspace,
        hostId: scope.hostId,
        serverId,
        intent,
      }),
    },
  );
  if (!response.ok) throw new Error("The App message could not be prepared");
  const value = await response.json();
  if (!isCurrent()) return null;
  if (
    typeof value.preparationToken !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(value.preparationToken)
  )
    throw new Error("Invalid App message preparation");
  return { ...intent, preparationToken: value.preparationToken };
}
