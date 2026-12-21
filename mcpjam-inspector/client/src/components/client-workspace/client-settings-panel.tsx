import { useMemo } from "react";
import { NativeSettingsEditor } from "@/components/plugin-workspace/NativeSettingsEditor";
import { describePluginSettingsError } from "@/components/host-workspace/plugin-settings-errors";
import { NativeSettingsController } from "@/shared/plugin-settings-controller";
import {
  PluginSettingsError,
  PluginSettingsRequestError,
} from "@/shared/plugin-settings";
import type {
  ClientIntentInput,
  IntentReceipt,
  SessionView,
} from "@/shared/client-session/types";

/** The document the session holds for a server's open settings. */
function settingsDocument(view: SessionView, serverId: string): unknown {
  return view.apps.entries?.servers.find(
    (server) => server.serverId === serverId,
  )?.settings?.document;
}

/**
 * A server's open settings in the side panel, drawn from the document the
 * session holds. Refreshing and saving go through the session, which runs the
 * server's own settings tools; the editor then reads what the session holds.
 */
export function ClientSettingsPanel({
  serverId,
  title,
  view,
  send,
  latest,
}: {
  serverId: string;
  title: string;
  view: SessionView;
  send: (input: ClientIntentInput) => Promise<IntentReceipt>;
  /** The session's view once a dispatch settles, before the page redraws. */
  latest: () => SessionView;
}) {
  // A document the session replaced, as a save elsewhere does, starts a new
  // editor; one that only came in a new view keeps the person's edits.
  const document = JSON.stringify(settingsDocument(view, serverId) ?? null);
  const controller = useMemo(() => {
    const settle = async (intent: ClientIntentInput) => {
      const receipt = await send(intent);
      // A lost reply may have saved; any other refusal changed nothing.
      if (!receipt.ok)
        throw new PluginSettingsRequestError(
          "SETTINGS_UNAVAILABLE",
          receipt.reason === "lost",
        );
      return settingsDocument(latest(), serverId);
    };
    try {
      return new NativeSettingsController(JSON.parse(document), {
        read: () => settle({ kind: "settings", serverId }),
        update: async ({ set }) => {
          const saved = await settle({ kind: "settings", serverId, set });
          return {
            values:
              saved && typeof saved === "object" && "values" in saved
                ? saved.values
                : undefined,
          };
        },
      });
    } catch (error) {
      // The editor can't draw a document it can't read; the panel says why.
      if (error instanceof PluginSettingsError) return error;
      throw error;
    }
  }, [document, serverId, send, latest]);
  return (
    <section
      aria-label={title}
      data-client-part="settings"
      className="h-full min-h-0 space-y-4 overflow-auto p-4"
    >
      <h2 className="text-sm font-medium">{title}</h2>
      {controller instanceof PluginSettingsError ? (
        <div role="alert" className="space-y-2">
          <p>
            Couldn't show these settings. Close this tab and open Settings again
            to retry.
          </p>
          <p className="text-sm text-muted-foreground">
            {describePluginSettingsError(controller.code)}
          </p>
        </div>
      ) : (
        <NativeSettingsEditor controller={controller} />
      )}
    </section>
  );
}
