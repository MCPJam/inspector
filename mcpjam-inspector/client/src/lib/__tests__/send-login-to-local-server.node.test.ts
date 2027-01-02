import { expect, it, vi } from "vitest";

const { authFetch, config } = vi.hoisted(() => ({
  authFetch: vi.fn(),
  config: { HOSTED_MODE: false },
}));
vi.mock("@/lib/session-token", () => ({ authFetch }));
vi.mock("@/lib/config", () => config);

import { sendLoginToLocalServer } from "../send-login-to-local-server";

it("gives the local server each login, and survives one that is down", async () => {
  authFetch.mockRejectedValueOnce(new TypeError("fetch failed"));
  await sendLoginToLocalServer("first");
  await sendLoginToLocalServer("second");
  expect(authFetch.mock.calls).toEqual(
    ["first", "second"].map((token) => [
      "/api/mcp/events/subscriptions",
      { headers: { Authorization: `Bearer ${token}` } },
    ]),
  );
});

it("sends nothing from the hosted app", async () => {
  config.HOSTED_MODE = true;
  await sendLoginToLocalServer("first");
  expect(authFetch).not.toHaveBeenCalled();
});
