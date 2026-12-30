import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { bearer, authFetch } = vi.hoisted(() => ({
  bearer: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("@/lib/apis/web/context", () => ({ currentSessionBearer: bearer }));
vi.mock("@/lib/session-token", () => ({ authFetch }));

import { keepLocalLoginFresh } from "../keep-local-login-fresh";

const CHECK_MS = 5_000;
const sent = () =>
  authFetch.mock.calls.map(([, init]) => init.headers.Authorization);

beforeEach(() => {
  vi.useFakeTimers();
  bearer.mockReset();
  authFetch.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  keepLocalLoginFresh("one", false);
  keepLocalLoginFresh("two", false);
  vi.useRealTimers();
});

it("sends each new login once, until nothing needs it", async () => {
  bearer.mockResolvedValue("first");
  keepLocalLoginFresh("one", true);
  keepLocalLoginFresh("two", true);
  await vi.advanceTimersByTimeAsync(3 * CHECK_MS);
  expect(sent()).toEqual(["Bearer first"]);

  bearer.mockResolvedValue("second");
  keepLocalLoginFresh("one", false);
  await vi.advanceTimersByTimeAsync(CHECK_MS);
  expect(sent()).toEqual(["Bearer first", "Bearer second"]);

  keepLocalLoginFresh("two", false);
  bearer.mockResolvedValue("third");
  await vi.advanceTimersByTimeAsync(3 * CHECK_MS);
  expect(sent()).toHaveLength(2);
});

it("tries again when the local server missed it, and sends nothing for a guest", async () => {
  bearer.mockResolvedValue(null);
  keepLocalLoginFresh("one", true);
  await vi.advanceTimersByTimeAsync(2 * CHECK_MS);
  expect(authFetch).not.toHaveBeenCalled();

  bearer.mockResolvedValue("fourth");
  authFetch.mockRejectedValueOnce(new TypeError("fetch failed"));
  authFetch.mockResolvedValueOnce({ ok: false });
  await vi.advanceTimersByTimeAsync(4 * CHECK_MS);
  expect(sent()).toEqual(Array(3).fill("Bearer fourth"));
});
