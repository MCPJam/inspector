import { afterEach, expect, it, vi } from "vitest";
import { extractToolCallsFromConversation } from "@/shared/eval-tool-call-projection";
import { logger } from "../../../utils/logger";
import { createInMemoryToolCallLedger } from "../tool-call-ledger";
import type { HeldRow } from "../hold-gate";
import { leaseReceipts, ledgerReceipts, receiptOf } from "../turn-receipts";
import {
  matchWebToolCalls,
  webTurnMessages,
  withTurnCalls,
} from "../web-client-trace";

const row = {
  id: "row-1",
  connectorId: "conn-orders",
  turnId: "turn",
  jsonrpcId: "1",
  toolName: "echo",
  toolUseId: "toolu_1",
  argsHash: "a".repeat(64),
  forwardedAt: "2026-01-01T00:00:00.000Z",
};
const page = {
  conversationId: "chat",
  url: "https://vendor.example",
  replyText: "Done",
  toolCalls: [],
};

afterEach(() => vi.restoreAllMocks());

it("reads a refused row with its reason, a policy denial's first", () => {
  const denial = { reason: "denyList", classification: "destructive" } as const;
  expect(
    receiptOf({ ...row, state: "refused", refusal: "policy_denied", denial }),
  ).toEqual({
    id: "row-1",
    connectorId: "conn-orders",
    toolName: "echo",
    toolUseId: "toolu_1",
    forwardedAt: row.forwardedAt,
    state: "refused",
    reason: "denyList",
    denial,
  });
  expect(
    receiptOf({ ...row, state: "refused", refusal: "no_hold" }),
  ).toMatchObject({
    state: "refused",
    reason: "no_hold",
  });
});

it("keeps a row's arguments, or says the ledger kept them as an upload", () => {
  const settledAt = "2026-01-01T00:00:01.000Z";
  expect(
    receiptOf({
      ...row,
      state: "result",
      settledAt,
      arguments: { message: "exact" },
    }),
  ).toMatchObject({
    state: "result",
    settledAt,
    arguments: { message: "exact" },
  });
  const uploaded = receiptOf({ ...row, state: "result", argsInBlob: true });
  expect(uploaded).toMatchObject({ argsInBlob: true });
  expect(uploaded).not.toHaveProperty("arguments");
});

it("reads a ledger it can't reach as unknown, and says why", async () => {
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  const rows: HeldRow[] = [{ ...row, state: "forwarded" }];
  expect(
    await leaseReceipts({ calls: async () => rows }).forTurn("turn"),
  ).toMatchObject([{ id: "row-1", state: "forwarded" }]);
  const unreadable = leaseReceipts({
    calls: async () => {
      throw new Error("INVALID_EVIDENCE_LEASE");
    },
  });
  expect(await unreadable.forTurn("turn")).toBeNull();
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining("ledger could not be read"),
    {
      message: "INVALID_EVIDENCE_LEASE",
    },
  );
});

it("reads a local turn's receipts from this process's ledger", async () => {
  const ledger = createInMemoryToolCallLedger();
  const entry = ledger.forwarded({ ...row, id: undefined, turnId: "turn" });
  ledger.settle(entry.id, { state: "result" });
  expect(await ledgerReceipts(ledger).forTurn("turn")).toMatchObject([
    { id: entry.id, state: "result", toolUseId: "toolu_1" },
  ]);
  expect(await ledgerReceipts(ledger).forTurn("other")).toEqual([]);
});

it("joins a receipt the backend keeps under its own id to the turn's call by tool use id", () => {
  const receipt = receiptOf({
    ...row,
    state: "result",
    arguments: { message: "exact" },
  });
  const calls = matchWebToolCalls({
    wire: [receipt],
    conversation: [{ toolName: "echo", toolUseId: "toolu_1" }],
    serverOfConnector: () => "orders",
  });
  const outcome = { isError: false, result: { content: [] }, at: 1 };
  const joined = withTurnCalls(calls, [
    // The endpoint's own id for the call, and the sink's redacted copy.
    {
      ledgerEntryId: "minted",
      toolName: "echo",
      toolUseId: "toolu_1",
      arguments: { message: "..." },
      at: 0,
      outcome,
      inexactArguments: true,
    },
  ]);
  expect(joined).toEqual([
    expect.objectContaining({
      match: "tool-use-id",
      state: "result",
      input: { message: "exact" },
      outcome,
    }),
  ]);
  expect(joined[0]).not.toHaveProperty("inexactArguments");
});

it("grades an uploaded call's arguments only when the turn's own channel has them exact", () => {
  const uploaded = receiptOf({ ...row, state: "result", argsInBlob: true });
  const graded = (turnCalls: Parameters<typeof withTurnCalls>[1]) => {
    const calls = withTurnCalls(
      matchWebToolCalls({
        wire: [uploaded],
        conversation: [{ toolName: "echo", toolUseId: "toolu_1" }],
        serverOfConnector: () => "orders",
      }),
      turnCalls,
    );
    return extractToolCallsFromConversation({
      messages: webTurnMessages(page, calls, "turn"),
    });
  };
  // Nothing here has them: counted as a call, its arguments never graded.
  expect(graded([])).toMatchObject([
    { toolName: "echo", inexactArguments: true },
  ]);
  // Forwarded by this process: the channel's arguments are the server's.
  const exact = {
    ledgerEntryId: "minted",
    toolName: "echo",
    toolUseId: "toolu_1",
    arguments: { file: "x" },
    at: 0,
  };
  const [call] = graded([exact]);
  expect(call).toMatchObject({ toolName: "echo", arguments: { file: "x" } });
  expect(call).not.toHaveProperty("inexactArguments");
});

it("never lets a call joined by tool use id take another call's own entry", () => {
  // A retry under one tool use id: the earlier row is the backend's, the later this process's.
  const backend = receiptOf({ ...row, id: "row-2", state: "result" });
  const local = receiptOf({
    ...row,
    id: "local-1",
    state: "result",
    forwardedAt: "2026-01-01T00:00:02.000Z",
  });
  const calls = matchWebToolCalls({
    wire: [local, backend],
    conversation: [],
    serverOfConnector: () => "orders",
  });
  const own = {
    ledgerEntryId: "local-1",
    toolName: "echo",
    toolUseId: "toolu_1",
    arguments: { n: 1 },
    at: 0,
  };
  const other = {
    ledgerEntryId: "minted-2",
    toolName: "echo",
    toolUseId: "toolu_1",
    arguments: { n: 2 },
    at: 1,
  };
  expect(withTurnCalls(calls, [own, other])).toMatchObject([
    { ledgerEntryId: "minted-2", input: { n: 2 } },
    { ledgerEntryId: "local-1", input: { n: 1 } },
  ]);
});
