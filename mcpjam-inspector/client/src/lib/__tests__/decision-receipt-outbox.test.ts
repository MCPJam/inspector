import { describe, expect, it, vi } from "vitest";
import type { ClientActionReceipt } from "@mcpjam/sdk/contract";
import { createDecisionReceiptOutbox, createTurnOutbox } from "../decision-receipt-outbox";

const receipt = (order: number): ClientActionReceipt => ({
  id: `12345678-1234-4234-a234-00000000000${order}`, order, actor: "person", surface: "client",
  kind: "approval", outcome: "approved", startedAt: order, elapsedMs: 1,
});

describe("decision receipt outbox", () => {
  it("keeps receipts until their turn is saved, then writes each once", async () => {
    const write = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ observations: 0 });
    const outbox = createDecisionReceiptOutbox({ write });
    outbox.add("chat", 0, receipt(1));
    outbox.add("chat", 0, receipt(2));
    await outbox.flush();
    expect(outbox.pending("chat")).toBe(2);
    await outbox.flush();
    expect(outbox.pending("chat")).toBe(0);
    expect(write).toHaveBeenLastCalledWith({ chatSessionId: "chat", promptIndex: 0, clientActions: [receipt(1), receipt(2)] });
    await outbox.flush();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("writes a receipt added during a write on the next pass, without a second caller waiting twice", async () => {
    let release: (value: unknown) => void = () => undefined;
    const write = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
      .mockResolvedValue({});
    const outbox = createDecisionReceiptOutbox({ write });
    outbox.add("chat", 0, receipt(1));
    const first = outbox.flush();
    outbox.add("chat", 0, receipt(2));
    const second = outbox.flush();
    release({});
    await Promise.all([first, second]);
    expect(write.mock.calls.map(([args]) => args.clientActions)).toEqual([[receipt(1)], [receipt(2)]]);
    expect(outbox.pending("chat")).toBe(0);
  });

  it("drops a batch the backend refuses, or one whose turn is never saved", async () => {
    const onDropped = vi.fn();
    const write = vi.fn(async ({ promptIndex }: { promptIndex: number }) => {
      if (promptIndex === 0) throw new Error("Invalid client action sequence");
      return null;
    });
    const outbox = createDecisionReceiptOutbox({ write, maxAttempts: 2, onDropped });
    outbox.add("chat", 0, receipt(1));
    outbox.add("chat", 1, receipt(2));
    await outbox.flush();
    await outbox.flush();
    expect(onDropped.mock.calls.map(([reason]) => reason)).toEqual([
      "Invalid client action sequence", "the turn was not saved",
    ]);
    expect(outbox.pending("chat")).toBe(0);
    expect(outbox.lost("chat")).toBe(2);
    expect(outbox.lost("other-chat")).toBe(0);
  });

  it("splits a turn's items across writes at the per-write cap", async () => {
    const write = vi.fn(async (_chat: string, _prompt: number, items: number[]) => ({ steps: items.length }));
    const outbox = createTurnOutbox<number>({ write, maxPerWrite: 120 });
    for (let step = 0; step < 250; step++) outbox.add("chat", 3, step);
    await outbox.flush();
    expect(write.mock.calls.map(([, promptIndex, items]) => [promptIndex, items.length, items[0]])).toEqual([
      [3, 120, 0], [3, 120, 120], [3, 10, 240],
    ]);
    expect(outbox.pending("chat")).toBe(0);
  });
});
