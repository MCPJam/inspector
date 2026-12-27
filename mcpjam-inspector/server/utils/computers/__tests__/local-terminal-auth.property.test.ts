import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  consumeLocalNonce,
  issueLocalNonce,
  LOCAL_TERMINAL_NONCE_TTL_MS,
  outstandingLocalTerminalNonceCount,
  resetLocalTerminalNoncesForTests,
  type LocalNonceKind,
} from "../local-terminal-auth.js";

/**
 * A browser can't send a sign-in header when it opens a socket, so it sends a
 * one-time pass instead. Each pass opens one socket, of the kind it was made
 * for, within a minute.
 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  resetLocalTerminalNoncesForTests();
});

it("opens one door, once, in time, and says for whom", async () => {
  const kinds: LocalNonceKind[] = [
    "terminal",
    "browser-frames",
    "webmcp-frames",
  ];
  const report = await checkProperty(
    (draw) => {
      resetLocalTerminalNoncesForTests();
      const issued: {
        nonce: string;
        kind: LocalNonceKind;
        projectId: string;
        consentFingerprint: string;
        until: number;
        spent: boolean;
      }[] = [];
      for (let left = draw.choice(10); left >= 0; left--) {
        const step = draw.pick([
          "issue",
          "issue",
          "consume",
          "consume",
          "wait",
          "guess",
        ] as const);
        const now = Date.now();
        if (step === "issue") {
          const made = {
            kind: draw.pick(kinds),
            projectId: draw.pick(["p1", "p2"]),
            consentFingerprint: draw.pick(["f1", "f2"]),
          };
          const { nonce, expiresAtMs } = issueLocalNonce(made);
          if (expiresAtMs !== now + LOCAL_TERMINAL_NONCE_TTL_MS)
            return "it says until when";
          if (!/^[\w-]{43}$/.test(nonce))
            return "a nonce fits a WebSocket header";
          if (issued.some((other) => other.nonce === nonce))
            return "each is new";
          issued.push({ nonce, ...made, until: expiresAtMs, spent: false });
        } else if (step === "wait") {
          vi.setSystemTime(
            now + draw.pick([1, 30_000, LOCAL_TERMINAL_NONCE_TTL_MS]),
          );
        } else if (step === "guess") {
          const real = issued.at(-1)?.nonce ?? "";
          const guess = draw.pick([
            "",
            undefined,
            null,
            "x",
            real.slice(1),
            `${real}A`,
          ]);
          if (consumeLocalNonce(draw.pick(kinds), guess))
            return "a guess opens nothing";
        } else if (issued.length > 0) {
          const entry = draw.pick(issued);
          const kind = draw.pick([entry.kind, ...kinds]);
          const opened = consumeLocalNonce(kind, entry.nonce);
          const good = !entry.spent && entry.until > now && entry.kind === kind;
          draw.note(`${entry.kind} at ${kind}: ${JSON.stringify(opened)}`);
          if (!entry.spent && entry.until > now && entry.kind !== kind)
            draw.saw("wrong door");
          if (entry.spent) draw.saw("twice");
          if (entry.until === now) draw.saw("just too late");
          // Trying the wrong door spends it too.
          entry.spent = true;
          const { projectId, consentFingerprint } = entry;
          const expected = good ? { projectId, consentFingerprint } : null;
          if (JSON.stringify(opened) !== JSON.stringify(expected)) {
            return "only its own door, once, in time";
          }
        }
        const open = issued.filter(
          (entry) => !entry.spent && entry.until > Date.now(),
        );
        if (outstandingLocalTerminalNonceCount() !== open.length)
          return "the rest still open";
      }
    },
    { runs: 5_000, seed: 6 },
  );
  for (const seen of ["wrong door", "twice", "just too late"]) {
    expect(report.saw[seen], seen).toBeGreaterThan(200);
  }
});
