import type { ClientActionReceipt } from "@mcpjam/sdk/contract";

export type ClientActionSnapshot = {
  clientActions: ClientActionReceipt[];
  clientActionsOmitted?: number;
};

// Match ingestion's count budget and bound the UTF-8 wire payload before either
// transport. Later drains (e.g. App clicks) replace the same prompt's snapshot.
export function appendClientActions(
  previous: ClientActionSnapshot | undefined,
  actions: ClientActionReceipt[],
): ClientActionSnapshot {
  const ordered = [...(previous?.clientActions ?? []), ...actions].sort(
    (a, b) => a.order - b.order,
  );
  const clientActions: ClientActionReceipt[] = [];
  let bytes = 2; // []
  // Once a prefix was truncated, don't fill leftover bytes with newer,
  // smaller receipts. An earlier concurrent decision can still displace one.
  const lastOrder = previous?.clientActionsOmitted
    ? (previous.clientActions.at(-1)?.order ?? -1)
    : Infinity;
  for (const action of ordered) {
    if (action.order > lastOrder) break;
    if (clientActions.length === 256) break;
    bytes +=
      Buffer.byteLength(JSON.stringify(action)) +
      (clientActions.length ? 1 : 0);
    if (bytes > 128 * 1024) break;
    clientActions.push(action);
  }
  const omitted =
    (previous?.clientActionsOmitted ?? 0) +
    ordered.length -
    clientActions.length;
  return { clientActions, ...(omitted && { clientActionsOmitted: omitted }) };
}
