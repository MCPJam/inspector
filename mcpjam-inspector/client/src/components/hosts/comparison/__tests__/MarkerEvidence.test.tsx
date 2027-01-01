import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { TooltipProvider } from "@mcpjam/design-system/tooltip";
import { MarkerEvidence } from "../MarkerEvidence";
import { markerCatalog, markerResult, markerSeries } from "../marker-evidence";

const client = { hostId: "fixture", hostName: "Fixture" };
const run = markerSeries.parse({
  hostId: client.hostId,
  version: "1.0",
  model: "Test model",
  mode: "direct",
  receipts: Array.from({ length: 10 }, (_, i) => ({
    trialId: `00000000-1111-4444-8888-00000000000${i}`,
    issuedAt: "2026-12-13T12:00:00.000Z",
    matched: i === 0 ? ["content", "structuredContent"] : ["content"],
  })),
});

it("rejects incomplete, repeated and uncontrolled evidence", () => {
  expect(markerCatalog.safeParse([run, { ...run, mode: "code" }]).success).toBe(
    false,
  );
  const receipts = run.receipts;
  const first = receipts[0];
  for (const invalid of [
    receipts.slice(1),
    [...receipts.slice(1), receipts[1]],
    ...[[], ["unknown"], ["content", "content"]].map((matched) => [
      { ...first, matched },
      ...receipts.slice(1),
    ]),
  ]) {
    expect(markerSeries.safeParse({ ...run, receipts: invalid }).success).toBe(
      false,
    );
  }
});

it("keeps mixed observations distinct from zero matches", () => {
  expect(markerResult(run, "content")).toBe(
    "Observed in 10 of 10 controlled trials",
  );
  expect(markerResult(run, "structuredContent")).toBe(
    "Observed in 1 of 10 controlled trials",
  );
  expect(markerResult(run, "_meta")).toBe(
    "Not observed across 10 controlled trials",
  );
});

it("exposes evidence on focus for the selected client only", async () => {
  const view = (hostId: string) => (
    <TooltipProvider>
      <MarkerEvidence selected={[{ ...client, hostId }]} series={[run]} />
    </TooltipProvider>
  );
  const { rerender } = render(view("other"));
  expect(screen.queryByText("Model visibility")).toBeNull();
  rerender(view(client.hostId));
  expect(
    screen.getByText(/Fixture 1.0 · Test model · direct mode/),
  ).toBeTruthy();
  fireEvent.focus(screen.getByRole("button", { name: /Not observed/ }));
  expect((await screen.findByRole("tooltip")).textContent).toContain(
    "content, structuredContent",
  );
});
