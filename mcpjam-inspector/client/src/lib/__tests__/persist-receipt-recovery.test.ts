import { expect, it, vi } from "vitest";
import { createStoppedTurnRecovery } from "../stopped-turn-persistence";
import { createPersistReceiptRecovery } from "../persist-receipt-recovery";
import type { PersistReceiptData } from "@/shared/persist-receipt";

it("shares only in-flight saves and allows another retry after a failed save", async () => {
  const receipt: PersistReceiptData = {
    outcome: "failed", failureKind: "http_error", chatSessionId: "chat", turnId: "turn",
    retryProjectId: "project", retryHandle: "ac7bb39a-9219-40ca-802d-583951fab542",
  };
  let resolve!: (response: Response) => void;
  const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const recover = createPersistReceiptRecovery(fetcher);
  const first = recover(receipt);
  expect(recover(receipt)).toBe(first);
  resolve(new Response(null, { status: 503 }));
  expect(await first).toEqual(receipt);
  const saved = { outcome: "saved", chatSessionId: "chat", turnId: "turn", version: 4 };
  fetcher.mockResolvedValueOnce(Response.json(saved));
  expect(await recover(receipt)).toEqual(saved);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("clears a stopped request on the first poll after receiving a skipped receipt", async () => {
  const scope = { subject: "actor", projectId: "project", chatSessionId: "chat" };
  const storage = { open: () => window.sessionStorage, failed: vi.fn() };
  const receipt = { outcome: "skipped", chatSessionId: "chat", turnId: "before-dispatch" };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(receipt));
  const { recover } = createStoppedTurnRecovery(fetcher, storage);

  expect(await recover(scope, receipt.turnId)).toEqual([receipt]);
  expect(await recover(scope)).toEqual([]);
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each(["failed", "conflict", "terminal HTTP", "expired"] as const)(
  "keeps a %s save notice for the originating chat after a switch and reload",
  async (result) => {
    vi.useFakeTimers();
    try {
      const scope = { subject: "actor", projectId: "project", chatSessionId: "origin" };
      const turnId = `turn-${result}`;
      const storage = { open: () => window.sessionStorage, failed: vi.fn() };
      let finish!: (response: Response) => void;
      const fetcher = vi.fn<typeof fetch>()
        .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
        .mockImplementation(async () => new Response(null, { status: 202 }));
      const otherChat = vi.fn(() => false);
      const page = createStoppedTurnRecovery(fetcher, storage, otherChat);
      const running = page.recover(scope, turnId);
      const receipt = { outcome: result, chatSessionId: scope.chatSessionId, turnId };
      finish(result === "terminal HTTP" ? new Response(null, { status: 403 }) :
        result === "expired" ? new Response(null, { status: 202 }) : Response.json(receipt));
      if (result === "expired") await vi.advanceTimersByTimeAsync(60_000);
      await running;
      expect(otherChat).toHaveBeenCalledExactlyOnceWith(scope, turnId);

      const afterReloadFetch = vi.fn<typeof fetch>();
      const notify = vi.fn(() => true);
      const reopened = createStoppedTurnRecovery(afterReloadFetch, storage, notify);
      await reopened.recover({ ...scope, chatSessionId: "another" });
      await reopened.recoverProject({ ...scope, subject: "different-member" });
      expect(notify).not.toHaveBeenCalled();
      await reopened.recover(scope);
      await reopened.recover(scope);
      expect(notify).toHaveBeenCalledExactlyOnceWith(scope, turnId);
      expect(afterReloadFetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("recovers only the stopped request in the same signed-in tab after a reload and brief network loss", async () => {
  vi.useFakeTimers();
  try {
    const scope = { subject: "actor", projectId: "project", chatSessionId: "chat" };
    const storage = { open: () => window.sessionStorage, failed: vi.fn() };
    let closeOldFetch!: (response: Response) => void;
    const oldFetch = vi.fn<typeof fetch>(() => new Promise((resolve) => { closeOldFetch = resolve; }));
    const firstPage = createStoppedTurnRecovery(oldFetch, storage);
    const oldRequest = firstPage.recover(scope, "original-request");
    expect(oldFetch).toHaveBeenCalledOnce();
    expect(window.sessionStorage.length).toBeGreaterThan(0);
    const receipt = { outcome: "saved", chatSessionId: "chat", turnId: "original-request", version: 4 };
    const unreadableReceipt = new Response(new ReadableStream({
      start(stream) {
        stream.error(new TypeError("Connection lost after headers"));
      },
    }));
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockRejectedValueOnce(new TypeError("Network disconnected"))
      .mockResolvedValueOnce(Response.json({ pending: true }, { status: 202 }))
      .mockResolvedValueOnce(unreadableReceipt)
      .mockResolvedValueOnce(Response.json(receipt));
    const newPage = createStoppedTurnRecovery(fetcher, storage);
    await newPage.recoverProject({ ...scope, subject: "different-member" });
    await newPage.recoverProject({ ...scope, projectId: "project-other" });
    expect(fetcher).not.toHaveBeenCalled();
    const resumedProject = newPage.recoverProject(scope);
    const resumed = newPage.recover(scope);
    await vi.advanceTimersByTimeAsync(250);
    expect(window.sessionStorage.length).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await resumed).toEqual([receipt]);
    await resumedProject;
    expect(fetcher).toHaveBeenCalledTimes(5);
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).toBe("/api/web/chat-persistence");
      expect(JSON.parse(String(init?.body))).toEqual({ projectId: "project", chatSessionId: "chat", turnId: "original-request" });
    }
    expect(await newPage.recover(scope)).toEqual([]);
    closeOldFetch(Response.json(receipt));
    await oldRequest;
  } finally {
    vi.useRealTimers();
  }
});
