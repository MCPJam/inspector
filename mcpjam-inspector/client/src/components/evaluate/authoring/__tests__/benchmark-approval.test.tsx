import type { PlatformBenchmarkPlan } from "@mcpjam/sdk/platform";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { BenchmarkApproval } from "../benchmark-approval";

const { review, decide, withdraw } = vi.hoisted(() => ({
  review: vi.fn(),
  decide: vi.fn(),
  withdraw: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQueries: () => ({ result: review() }),
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "evalRunStarts:withdrawBenchmarkApproval"
      ? withdraw
      : decide,
}));
beforeEach(() => {
  vi.clearAllMocks();
});

const reference = {
  projectId: "k5700000000000000000000000a",
  requestId: "saved",
};
const uri = "skill://orders/order-lookup/SKILL.md";
const routing = "skill://orders/order-lookup/routing.md";
const skill = {
  uri,
  manifestDigest: "a".repeat(64),
  metadataDigest: "b".repeat(64),
  files: [
    { uri, digest: "c".repeat(64), size: 120 },
    { uri: routing, digest: "d".repeat(64), size: 0 },
  ],
};
const scope = {
  version: 1,
  serverId: "orders-live",
  environmentId: "environment-1",
  accountRef: "server:orders-live",
  discovery: "complete",
  excludedUris: [],
  skills: [skill],
} satisfies NonNullable<PlatformBenchmarkPlan["skillScope"]>;

function open(overrides: Record<string, unknown> = {}) {
  review.mockReturnValue({
    ...reference,
    name: "Order lookup",
    planHash: "plan",
    inputHash: "inputs",
    limitMicros: 500_000,
    coveredCosts: ["benchmark"],
    allowedVariants: ["benchmark"],
    status: "pending",
    expiresAt: Date.now() + 60000,
    requiresNarrowing: false,
    cells: ["Find a delayed order", "Check a return window"].map((title) => ({
      title,
      journeyRevision: 3,
      environmentName: "Orders",
      environmentId: scope.environmentId,
      repetition: 1,
    })),
    ...overrides,
  });
  render(
    <MemoryRouter>
      <BenchmarkApproval {...reference} />
    </MemoryRouter>,
  );
  return userEvent.setup();
}

const approve = () => screen.getByRole("button", { name: "Approve Benchmark" });

it("names the reviewed account before deciding and never approves on open", () => {
  open({
    requiredMicros: 0, limitMicros: 0,
    cells: [{ testAccount: "Test account 1", journeyRevision: 1, environmentId: "env", repetition: 1, maximumMicros: 0 }],
  });
  expect(screen.getByText(/Run as Test account 1/)).toBeVisible();
  expect(approve()).toBeEnabled();
  expect(decide).not.toHaveBeenCalled();
});

it("does not offer approval for a paid disposable run", () => {
  open({ cells: [{ testAccount: "Test account 1", environmentId: "env", repetition: 1, maximumMicros: 1 }] });
  expect(screen.queryByText(/Run as Test account 1/)).toBeNull();
  expect(approve()).toBeDisabled();
});

it("reviews one shared listing by keyboard and approves only the saved request", async () => {
  const user = open({ skillScope: scope });
  expect(screen.getAllByText("Journey · revision 3")).toHaveLength(2);
  expect(screen.getByText("$0.50 USD across all included work")).toBeVisible();
  const skills = within(screen.getByRole("region", { name: "Journey skills" }));
  expect(skills.queryByRole("tab")).toBeNull();
  for (const text of [
    scope.serverId,
    scope.environmentId,
    scope.accountRef,
    uri,
    skill.manifestDigest.slice(0, 12),
    skill.metadataDigest.slice(0, 12),
  ])
    expect(skills.getByText(text)).toBeVisible();
  const details = skills.getByRole("button", {
    name: `File details for ${uri}`,
  });
  expect(details).toHaveAttribute("aria-expanded", "false");
  details.focus();
  await user.keyboard("{Enter}");
  expect(details).toHaveAttribute("aria-expanded", "true");
  for (const text of [
    skill.manifestDigest,
    skill.metadataDigest,
    routing,
    "120 bytes",
    "0 bytes",
    ...skill.files.map((file) => file.digest),
  ])
    expect(skills.getByText(text)).toBeVisible();
  await user.keyboard(" ");
  expect(details).toHaveAttribute("aria-expanded", "false");
  expect(decide).not.toHaveBeenCalled();
  await user.click(approve());
  expect(decide).toHaveBeenCalledWith({
    ...reference,
    approve: true,
    approveNarrowing: false,
  });
});

it.each([uri, routing])(
  "marks the entire skill excluded for %s",
  (excluded) => {
    const other = "skill://orders/unlisted/SKILL.md";
    open({ skillScope: { ...scope, excludedUris: [excluded, other] } });
    expect(screen.getByText("Excluded URIs")).toBeVisible();
    expect(screen.getByText(other)).toBeVisible();
    expect(screen.getByRole("listitem")).toHaveTextContent("Excluded");
    expect(approve()).toBeEnabled();
  },
);

it("distinguishes a complete empty listing from legacy requests", () => {
  open({ skillScope: { ...scope, skills: [] } });
  expect(screen.getByText("The server listed no skills.")).toBeVisible();
  expect(approve()).toBeEnabled();
});

it("leaves an older request without a skill review", () => {
  open();
  expect(screen.queryByRole("region", { name: "Journey skills" })).toBeNull();
  expect(approve()).toBeEnabled();
});

it("requires a new plan for an unsupported scope version", () => {
  open({ skillScope: { ...scope, version: 2 } });
  expect(
    screen.getByText(/Reload Inspector and request a new plan/),
  ).toBeVisible();
  expect(approve()).toBeDisabled();
});

it.each([
  { ...scope, discovery: "partial", skills: [] },
  { ...scope, discovery: "error", skills: [] },
  { ...scope, skills: [{ ...skill, files: [{ uri }] }] },
])(
  "blocks an unavailable listing but allows decline (discovery $discovery)",
  async (skillScope) => {
    const user = open({ skillScope });
    expect(screen.getByText(/orders-live.*request a new plan/)).toBeVisible();
    expect(screen.queryByText("The server listed no skills.")).toBeNull();
    expect(approve()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Decline" }));
    expect(decide).toHaveBeenCalledWith({
      ...reference,
      approve: false,
      approveNarrowing: false,
    });
  },
);

it("prevents approving a stale review", () => {
  open({ skillScope: scope, stale: true });
  expect(screen.getByText(/Request a new plan before running/)).toBeVisible();
  expect(approve()).toBeDisabled();
});

it("keeps withdrawal available after the reviewed inputs change", async () => {
  const user = open({ skillScope: scope, status: "stale", canWithdraw: true });
  expect(screen.getByText("Previously reviewed Journey skills")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Withdraw approval" }));
  expect(withdraw).toHaveBeenCalledWith(reference);
  expect(decide).not.toHaveBeenCalled();
});
