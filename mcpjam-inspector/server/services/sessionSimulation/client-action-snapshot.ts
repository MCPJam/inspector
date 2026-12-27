import type { ClientActionReceipt } from "@mcpjam/sdk/contract";

export type ClientActionSnapshot = {
  clientActions: ClientActionReceipt[];
  clientActionsOmitted?: number;
};

// Match ingestion's count budget and bound the UTF-8 wire payload before either
// transport. Later drains (e.g. App clicks) replace the same prompt's snapshot.
export class TurnClientActions {
  private firstOmittedOrder = Infinity;
  private total = 0;
  snapshot?: ClientActionSnapshot;

  append(actions: ClientActionReceipt[]): ClientActionSnapshot {
    this.total += actions.length;
    const ordered = [...(this.snapshot?.clientActions ?? []), ...actions].sort(
      (a, b) => a.order - b.order,
    );
    const clientActions: ClientActionReceipt[] = [];
    let bytes = 2; // []
    for (const action of ordered) {
      // A concurrent answer may finish before an earlier one. Never skip a
      // truncated record just because a later, smaller one fits.
      if (action.order >= this.firstOmittedOrder) break;
      bytes +=
        Buffer.byteLength(JSON.stringify(action)) +
        (clientActions.length ? 1 : 0);
      if (clientActions.length === 256 || bytes > 128 * 1024) {
        this.firstOmittedOrder = action.order;
        break;
      }
      clientActions.push(action);
    }
    const omitted = this.total - clientActions.length;
    this.snapshot = {
      clientActions,
      ...(omitted && { clientActionsOmitted: omitted }),
    };
    return this.snapshot;
  }
}
