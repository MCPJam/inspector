import { beforeEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";

const authFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session-token", () => ({ authFetch }));

import { evalReadFetch, isRouteUnavailable } from "../eval-read-client";

beforeEach(() => authFetch.mockReset());

it("leaves the sign-in to authFetch and passes the rest through", async () => {
  await checkProperty(
    async (draw) => {
      const named = draw.pick(["authorization", "Authorization"]);
      const other: Record<string, string> =
        draw.choice(1) === 0 ? {} : { "x-request-id": "r-1" };
      const headers = draw.pick([
        { ...other, [named]: "Bearer " },
        new Headers({ ...other, [named]: "Bearer " }),
        other,
        undefined,
      ]);
      await evalReadFetch("/api/v1/x", { method: "POST", headers });
      const [url, init] = authFetch.mock.lastCall!;
      expect([url, init.method]).toEqual(["/api/v1/x", "POST"]);
      expect([...init.headers]).toEqual(headers ? Object.entries(other) : []);
    },
    { everyCase: true, maxCases: 100 },
  );
});

it("tells a missing route from a missing run", async () => {
  await checkProperty(
    (draw) => {
      const status = draw.pick([400, 401, 403, 404, 405, 429, 500, 501, 503]);
      const code = draw.pick([
        ...["NOT_FOUND", "FORBIDDEN", "INTERNAL_ERROR"],
        ...["FEATURE_NOT_SUPPORTED", "NOT_IMPLEMENTED"],
      ]);
      const source = draw.pick(["envelope", "status", undefined] as const);
      draw.note(`${status} ${code} ${source}`);
      const neverShipped =
        [405, 501].includes(status) ||
        ["FEATURE_NOT_SUPPORTED", "NOT_IMPLEMENTED"].includes(code) ||
        // A router with no such path answers a 404 without a code of its own.
        (status === 404 && source === "status");
      if (isRouteUnavailable(status, code, source) !== neverShipped)
        return "only a route the server lacks is unavailable";
    },
    { everyCase: true, maxCases: 200 },
  );
});
