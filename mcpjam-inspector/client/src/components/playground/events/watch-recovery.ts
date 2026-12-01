import type { EventsFeedGap } from "@/components/events/use-events-feed";
import type { PlaygroundEventBinding } from "./PlaygroundEventsProvider";

interface ReadyResult {
  readyServerNames: string[];
  missingServerNames: string[];
  reauthServerNames: string[];
}

/**
 * What a saved event connection's row can't say, worked out on each render:
 * the local app isn't running its subscription (the app restarted, or the
 * connection was made on another computer), or the inbox has a gap past its
 * position. Once the connection moves past a gap, the notice goes.
 */
export function watchNotice(
  binding: PlaygroundEventBinding,
  context: {
    hosted: boolean;
    /** The local runtime's subscription ids, once its stream has sent them. */
    localSubscriptions: ReadonlySet<string> | null;
    gaps: readonly EventsFeedGap[];
  },
): string | undefined {
  if (!binding.saved || !binding.enabled) return undefined;
  if (
    !context.hosted &&
    context.localSubscriptions &&
    !context.localSubscriptions.has(binding.subscriptionId)
  )
    return "Connect the event again. This local app isn't running this event connection.";
  if (context.gaps.some((gap) => gap.toSeq > binding.afterSeq))
    return "Some events expired before the Playground received them.";
  return undefined;
}

/** Each binding with its notice, or the one `watchNotice` works out. */
export function withWatchNotices(
  bindings: readonly PlaygroundEventBinding[],
  context: Parameters<typeof watchNotice>[1],
): PlaygroundEventBinding[] {
  return bindings.map((binding) => {
    const notice = binding.notice ?? watchNotice(binding, context);
    return notice === binding.notice ? binding : { ...binding, notice };
  });
}

/**
 * Hosted only: reconnects, once per conversation and server, the server of
 * each saved connection that a reload left disconnected, never with a sign-in
 * popup. A local reload re-syncs from the local process, where a manual
 * connect could also ask to approve a stdio command, so it isn't attempted
 * there. A result reaches only the connections it was asked for, and only
 * while their conversation is still the open one.
 */
export function reconnectWatched(options: {
  hosted: boolean;
  conversationId: string | undefined;
  bindings: readonly PlaygroundEventBinding[];
  servers: Record<string, { connectionStatus?: string } | undefined>;
  /** Servers already tried, as `${conversationId}:${server}`. */
  tried: Set<string>;
  ensure: ((names: string[]) => Promise<ReadyResult>) | undefined;
  /** The conversation open when a result arrives. */
  openConversation: () => string | undefined;
  notice: (id: string, notice: string) => void;
}): void {
  const { conversationId, ensure } = options;
  if (!options.hosted || !ensure || !conversationId) return;
  const targets = options.bindings.filter((binding) => {
    if (!binding.saved || !binding.enabled) return false;
    const status = options.servers[binding.serverName]?.connectionStatus;
    return (
      status !== "connected" &&
      status !== "connecting" &&
      status !== "oauth-flow" &&
      !options.tried.has(`${conversationId}:${binding.serverName}`)
    );
  });
  if (targets.length === 0) return;
  const names = [
    ...new Set(targets.map((binding) => binding.serverName)),
  ].sort();
  for (const name of names) options.tried.add(`${conversationId}:${name}`);
  const apply = (message: (name: string) => string | null) => {
    if (options.openConversation() !== conversationId) return;
    for (const binding of targets) {
      const text = message(binding.serverName);
      if (text) options.notice(binding.id, text);
    }
  };
  void ensure(names)
    .then((result) =>
      apply((name) =>
        result.readyServerNames.includes(name)
          ? null
          : result.reauthServerNames.includes(name)
            ? `Sign in to ${name} again to run its events.`
            : result.missingServerNames.includes(name)
              ? `${name} isn't in this project anymore. Connect the event to another server.`
              : `Couldn't connect ${name}. Connect it to run its events.`,
      ),
    )
    .catch((error: unknown) =>
      apply((name) =>
        error instanceof Error
          ? error.message
          : `Couldn't connect ${name}. Connect it to run its events.`,
      ),
    );
}
