import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { bearer, authFetch } = vi.hoisted(() => ({
  bearer: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("@/lib/apis/web/context", () => ({ currentSessionBearer: bearer }));
vi.mock("@/lib/session-token", () => ({ authFetch }));

import { keepLocalLoginFresh, onLoginRenewed } from "../keep-local-login-fresh";

const sent = () =>
  authFetch.mock.calls.map(([, init]) => init.headers.Authorization);

beforeEach(() => {
  bearer.mockReset().mockResolvedValue("first");
  authFetch.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  keepLocalLoginFresh("one", false);
  keepLocalLoginFresh("two", false);
});

it("sends the login at the start and at each renewal, until nothing needs it", async () => {
  onLoginRenewed("before");
  expect(authFetch).not.toHaveBeenCalled();

  keepLocalLoginFresh("one", true);
  keepLocalLoginFresh("two", true);
  await bearer.mock.results[0]!.value;
  expect(sent()).toEqual(["Bearer first"]);

  keepLocalLoginFresh("one", false);
  onLoginRenewed("second");
  expect(sent()).toEqual(["Bearer first", "Bearer second"]);

  keepLocalLoginFresh("two", false);
  onLoginRenewed("third");
  expect(sent()).toHaveLength(2);
});

it("sends nothing for a guest, and survives a local server that is down", async () => {
  bearer.mockResolvedValue(null);
  keepLocalLoginFresh("one", true);
  await bearer.mock.results[0]!.value;
  expect(authFetch).not.toHaveBeenCalled();

  authFetch.mockRejectedValueOnce(new TypeError("fetch failed"));
  onLoginRenewed("second");
  onLoginRenewed("third");
  expect(sent()).toEqual(["Bearer second", "Bearer third"]);
});
