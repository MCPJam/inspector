import type { RecorderProps } from "@/components/chat-v2/thread/recorder-types";
import type { TranscriptThreadProps } from "@/components/chat-v2/thread/transcript-thread";
import {
  CLIENT_SURFACES,
  type ClientSurfaceId,
  type PlaygroundTool,
} from "@/shared/client-surfaces";
import type { PlaygroundToolViews } from "./tool-views";

/**
 * What a reviewing or authoring surface adds to the conversation, carried on
 * the handle so those surfaces need no other way into the client page. Each
 * is off until the surface sets it.
 */
export interface ConversationDecorators {
  /** Replays: attributes on each message's wrapper, such as its trace span. */
  readonly messageWrapper?: TranscriptThreadProps["getMessageWrapperProps"];
  /** Replays: the messages revealed from a trace step, and the one to show. */
  readonly highlighter?: Pick<
    TranscriptThreadProps,
    "focusMessageId" | "highlightedMessageIds" | "navigationKey"
  >;
  /** The Record pane: where the conversation's Apps report recorded steps. */
  readonly recorder?: RecorderProps;
}

/**
 * Not exported, so no other module can write this key: an object that has
 * it came from `createPlaygroundTools`.
 */
const issuedByFactory: unique symbol = Symbol("PlaygroundToolsHandle");

/**
 * The client page's one way to Playground tools, passed as `devtools`. It
 * carries the tool set the registry gives its surface, and a surface that
 * gets none can't get a handle.
 */
export interface PlaygroundToolsHandle {
  readonly [issuedByFactory]: true;
  readonly surface: ClientSurfaceId;
  /** The surface's tools, in registry order. */
  readonly tools: readonly PlaygroundTool[];
  readonly decorators: ConversationDecorators;
  has(tool: PlaygroundTool): boolean;
  /**
   * What draws `tool`, or undefined where this surface doesn't show it or
   * its mount site passed no view for it.
   */
  view<T extends keyof PlaygroundToolViews>(
    tool: T,
  ): PlaygroundToolViews[T] | undefined;
}

/**
 * The handle for `surface`, with the tool set `CLIENT_SURFACES` declares for
 * it, drawn from the `views` its mount site imports, so loading the handle
 * loads no tool. Throws for a surface with no tools: where an agent, tester
 * or study guest acts, the client page appears alone.
 */
export function createPlaygroundTools(
  surface: ClientSurfaceId,
  views: Partial<PlaygroundToolViews>,
  decorators: ConversationDecorators = {},
): PlaygroundToolsHandle {
  const tools = CLIENT_SURFACES[surface].playgroundTools;
  if (tools.length === 0) {
    throw new Error(
      `The ${surface} surface shows no Playground tools, so its client page takes no devtools.`,
    );
  }
  return Object.freeze({
    [issuedByFactory]: true as const,
    surface,
    tools,
    decorators,
    has: (tool: PlaygroundTool) => tools.includes(tool),
    view: <T extends keyof PlaygroundToolViews>(tool: T) =>
      tools.includes(tool) ? views[tool] : undefined,
  });
}
