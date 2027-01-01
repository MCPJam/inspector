import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { usePendingCreditTopups } from "../usePendingCreditTopups";

const mocks = vi.hoisted(() => ({
  convexAuth: vi.fn(),
  workOs: vi.fn(),
  query: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: mocks.convexAuth,
  useQuery: mocks.query,
}));
vi.mock("@workos-inc/authkit-react", () => ({ useAuth: mocks.workOs }));

const FIELDS = {
  id: "topup-1",
  stripeSessionId: "cs_1",
  pricePaidCents: 1500,
  displayCredits: "1,500",
  status: "pending",
  createdAt: 1,
  updatedAt: 2,
};

/** A row, whether it can be shown, and the field that spoils it when it can't. */
function drawRow(draw: Draw, at: number) {
  const status = draw.pick(["pending", "failed", "completed", undefined]);
  const row: Record<string, unknown> = { ...FIELDS, id: `topup-${at}`, status };
  const bad = draw.choice(3) === 0 && draw.pick(Object.keys(FIELDS));
  if (bad) row[bad] = draw.pick([undefined, null, { value: 1 }]);
  const known = status === "pending" || status === "failed";
  return { row: draw.choice(9) === 0 ? null : row, ok: known && !bad, status };
}

it("lists every readable pending or failed top-up, in order, and drops the rest", async () => {
  const report = await checkProperty(
    (draw) => {
      const auth = {
        convexLoading: draw.choice(5) === 0,
        workOsLoading: draw.choice(5) === 0,
        identity: draw.choice(5) > 0,
        user: draw.choice(5) > 0,
        organizationId: draw.pick(["org-1", "org-1", "org-1", null, undefined]),
      };
      const rows = Array.from({ length: draw.choice(4) }, (_, at) =>
        drawRow(draw, at),
      );
      const items = rows.map(({ row }) => row);
      const answer = draw.pick([
        items,
        items,
        { items },
        { items },
        undefined,
        null,
        { items: null },
      ]);
      mocks.convexAuth.mockReturnValue({
        isAuthenticated: auth.identity,
        isLoading: auth.convexLoading,
      });
      mocks.workOs.mockReturnValue({
        user: auth.user ? { id: "user-1" } : null,
        isLoading: auth.workOsLoading,
      });
      mocks.query.mockImplementation((_name, args) =>
        args === "skip" ? undefined : answer,
      );
      const { result, unmount } = renderHook(() =>
        usePendingCreditTopups(auth.organizationId),
      );
      const { topups, pending, failed, isLoading } = result.current;
      unmount();
      draw.note(JSON.stringify({ auth, answer, topups }));

      const settling = auth.convexLoading || auth.workOsLoading;
      const asks =
        !settling && auth.identity && auth.user && !!auth.organizationId;
      const sent = mocks.query.mock.lastCall?.[1];
      if (asks ? sent?.organizationId !== "org-1" : sent !== "skip") {
        return "asks only for a signed-in person with an organization";
      }
      if (isLoading !== (settling || (asks && answer === undefined))) {
        return "loads until the answer is in";
      }
      const readable =
        asks && (answer === items || (answer && answer.items === items));
      if (!readable)
        return topups !== undefined && "nothing to show without a list";
      const shown = rows.filter(({ row, ok }) => row && ok);
      draw.saw(shown.length < rows.length ? "dropped a row" : "kept every row");
      for (const [list, status] of [
        [topups, undefined],
        [pending, "pending"],
        [failed, "failed"],
      ] as const) {
        const wanted = shown.filter((one) => !status || one.status === status);
        if (
          JSON.stringify(list) !== JSON.stringify(wanted.map(({ row }) => row))
        ) {
          return `lists ${status ?? "all"}`;
        }
      }
    },
    { runs: 2_000, seed: 1 },
  );
  expect(report.saw["dropped a row"]).toBeGreaterThan(150);
  expect(report.saw["kept every row"]).toBeGreaterThan(50);
});
