import { afterEach, expect, it, vi } from "vitest";
import type { ServerWithName } from "@/state/app-types";
import {
  cancelAndRetrySignIn,
  registerSignInProject,
  resetSignInsForTests,
} from "../oauth/sign-in-claims";
import { connectAuthChallenge } from "../auth-challenge-connect";
import type { AuthChallengeCard } from "../auth-challenge-lifecycle";

vi.mock("@/lib/apis/web/context", () => ({
  tryResolveProjectServer: () => null,
}));

afterEach(() => {
  resetSignInsForTests();
  localStorage.clear();
});

// PP-447: the other tab's sign-in is canceled, and nothing starts here.
it.fails('starts the sign-in here after "Switch to this tab"', async () => {
  registerSignInProject(() => "p1");
  localStorage.setItem(
    "mcp-active-sign-ins",
    JSON.stringify([
      {
        claimId: "elsewhere",
        tabId: "other",
        projectId: "p1",
        serverId: null,
        serverName: "mail",
        phase: "browser",
        keepsConnection: true,
        state: "s1",
        startedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      },
    ]),
  );
  const onConnect = vi.fn(() => ({ ok: false, reason: "loading" }) as const);
  const card = {
    expiresAt: Date.now() + 60_000,
    surface: "chat",
    action: "prompt",
    signal: { source: "http_401" },
    onConnect,
  } as unknown as AuthChallengeCard;
  const server = { name: "mail" } as ServerWithName;

  const first = await connectAuthChallenge(card, server, { isTrusted: true });
  if (first.kind !== "waiting") throw new Error("the other tab holds it");
  cancelAndRetrySignIn("mail");

  await vi.waitFor(() => expect(onConnect).toHaveBeenCalled(), 200);
});
