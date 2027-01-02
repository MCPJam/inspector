import { useCallback, useRef, useState } from "react";
import { jsonChildPath } from "@/components/ui/json-editor/json-tree-path";
import { JsonEditor } from "@/components/ui/json-editor";
import { WebApiError } from "@/lib/apis/web/base";
import { getClaudeInventory } from "@/lib/apis/web/chat-history-api";
import type { ClaudeInventory } from "@/shared/claude-inventory";
import type { LiveChatTraceRequestPayloadEntry } from "@/shared/live-chat-trace";

export interface ClaudeRawProps {
  scope: string;
  sessionId: string | null;
  turns: { turnId: string; inventory?: ClaudeInventory }[];
  entries: LiveChatTraceRequestPayloadEntry[];
  generatedPreview?: LiveChatTraceRequestPayloadEntry["payload"];
}

function describeInventory(inventory: ClaudeInventory) {
  return {
    observedAt:
      inventory.source === "local" ? "Local gateway" : "Backend proxy",
    ...(inventory.partial && { coverage: "Partial" }),
    attempts: inventory.attempts.map(({ id, entries, empty, partial }) => ({
      id,
      ...(partial && { coverage: "Partial" }),
      ...(empty
        ? { definitions: "Empty definitions" }
        : !entries.some(([kind]) => kind !== "reference") && !partial
          ? { definitions: "Not captured" }
          : {}),
      entries: entries.map(([kind, name]) => ({ [kind]: name })),
    })),
  };
}

const readError =
  "Couldn't load tool names. Collapse and reopen this turn to retry.";
type Saved = Map<string, ClaudeInventory | null | typeof readError>;

export function ClaudeRawTree(props: ClaudeRawProps) {
  // Neither expansion state nor reads survive an identity or access change.
  const key = JSON.stringify([
    props.scope,
    props.sessionId,
    props.turns.map((turn) => turn.turnId),
  ]);
  return <ScopedTree key={key} {...props} />;
}

function ScopedTree({
  turns,
  entries,
  generatedPreview,
  sessionId,
}: ClaudeRawProps) {
  const [saved, setSaved] = useState<Saved>(() => new Map());
  const mounted = useRef(false);
  const reads = useRef(new Map<string, AbortController>());
  const bindTree = useCallback((node: HTMLDivElement | null) => {
    mounted.current = !!node;
    if (node) return;
    for (const controller of reads.current.values()) controller.abort();
    reads.current.clear();
  }, []);

  function syncReads(paths: Set<string>) {
    if (!mounted.current || !sessionId) return;
    for (const { turnId, inventory } of turns) {
      const prior = reads.current.get(turnId);
      if (
        inventory ||
        paths.has("root") ||
        paths.has("root.turns") ||
        paths.has(jsonChildPath("root.turns", turnId))
      ) {
        if (!prior) continue;
        prior.abort();
        reads.current.delete(turnId);
        setSaved((prev) => {
          const next = new Map(prev);
          next.delete(turnId);
          return next;
        });
      } else if (!prior) {
        const controller = new AbortController();
        reads.current.set(turnId, controller);
        getClaudeInventory(sessionId, turnId, controller.signal).then(
          (result) => {
            if (!controller.signal.aborted)
              setSaved((prev) => new Map(prev).set(turnId, result));
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            if (error instanceof WebApiError && [401, 403].includes(error.status)) {
              // Access may have changed before the session subscription caught up.
              for (const read of reads.current.values()) read.abort();
              setSaved(new Map([...reads.current.keys()].map((id) => [id, null])));
              return;
            }
            setSaved((prev) => new Map(prev).set(turnId, readError));
          },
        );
      }
    }
  }

  const value = {
    turns: Object.fromEntries(
      turns.map(({ turnId, inventory }) => {
        const requests = entries.filter((entry) => entry.turnId === turnId);
        const evidence = inventory ?? saved.get(turnId);
        return [
          turnId,
          {
            toolNames:
              typeof evidence === "string"
                ? evidence
                : evidence
                  ? describeInventory(evidence)
                  : sessionId && evidence === undefined
                    ? "Loading…"
                    : "Not captured",
            ...(requests.length > 0 && { capturedRequests: requests }),
          },
        ];
      }),
    ),
    ...(!turns.length && { toolNames: "Not captured" }),
    ...(generatedPreview && { generatedPreview }),
  };

  return (
    <div ref={bindTree} className="min-h-0 flex-1" data-testid="trace-raw-view">
      <JsonEditor
        height="auto"
        value={value}
        viewOnly
        collapsible
        defaultExpandDepth={2}
        collapseStringsAfterLength={100}
        // JsonEditor notifies inside its state updater. Read after that render.
        onCollapseChange={(paths) => queueMicrotask(() => syncReads(paths))}
      />
    </div>
  );
}
