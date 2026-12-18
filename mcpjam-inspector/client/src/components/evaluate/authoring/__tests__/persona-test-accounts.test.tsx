import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, expect, it, vi } from "vitest";
import {
  BenchmarkTestAccounts,
  JourneyTestAccounts,
  PersonaTestAccounts,
} from "../persona-test-accounts";
import type { EvalSuite } from "@/components/evals/types";

const mocks = vi.hoisted(() => ({
  flag: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/feature-flags", () => ({ useFeatureFlagEnabled: mocks.flag }));
vi.mock("@/hooks/use-soft-query", () => ({ useSoftQuery: mocks.read }));
vi.mock("convex/react", () => ({
  useMutation:
    (ref: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
      mocks.save(getFunctionName(ref), args),
}));
vi.mock(
  "@/components/project-environments/use-environment-label-context",
  () => ({
    useEnvironmentLabelContext: () => ({}),
  }),
);
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => [
    { environmentId: "sandbox", name: "Sandbox" },
    { environmentId: "other", name: "Other environment" },
  ],
}));
const suite: EvalSuite = {
  _id: "first",
  name: "Booking",
  projectId: "project",
  createdBy: "user",
  configRevision: "1",
  environment: { servers: [] },
  environmentIds: ["sandbox"],
  createdAt: 0,
  updatedAt: 0,
};
const scope = {
  projectId: "project",
  suiteId: suite._id,
  personaId: "person",
  environmentId: "sandbox",
};
const guest = { connectionId: "guest-id", label: "Guest" };
const member = { connectionId: "member-id", label: "Member" };
const traveler = { connectionId: "traveler-id", label: "Traveler" };
const server = {
  serverId: "hotels",
  serverName: "Hotels",
  status: "ready",
  selected: guest,
  choices: [guest, member, traveler],
};
const get = "testSuiteAccountSelections:getPersonaAccounts";
const set = "testSuiteAccountSelections:setPersonaAccount";
const persona = {
  personaRefId: "person",
  personaId: "leo-slug",
  name: "Leo",
  role: "Traveler",
  notes: "",
};
const profile = <PersonaTestAccounts projectId="project" personaId="person" />;
const review = <JourneyTestAccounts name="Leo" scope={scope} />;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.read.mockImplementation((name, args) =>
    name === "testSuites:getTestSuitesOverview"
      ? {
          data: [
            { suite },
            { suite: { ...suite, _id: "second", name: "Search" } },
            { suite: { ...suite, projectId: "outside", name: "Hidden" } },
          ],
        }
      : {
          data: {
            canEdit: true,
            servers: [
              args.suiteId === "second"
                ? { ...server, selected: traveler }
                : server,
            ],
          },
        },
  );
});

function controls() {
  const user = userEvent.setup();
  return {
    open: () =>
      user.click(screen.getByRole("button", { name: "Test accounts" })),
    choose: async (label: string, option: string) => {
      await user.click(screen.getByRole("combobox", { name: label }));
      expect(
        screen.queryByRole("option", { name: /Hidden|Other environment/ }),
      ).toBeNull();
      await user.click(screen.getByRole("option", { name: option }));
    },
    clear: () =>
      user.click(
        screen.getByRole("button", { name: "Clear account on Hotels" }),
      ),
  };
}

it("keeps one persona's selections separate across Benchmarks and saves references only", async () => {
  render(profile);
  const { open, choose, clear } = controls();
  expect(mocks.read).not.toHaveBeenCalled();
  await open();
  await choose("Benchmark", "Booking");
  expect(mocks.read).not.toHaveBeenCalledWith(get, expect.anything());
  await choose("Environment", "Sandbox");
  expect(mocks.read).toHaveBeenCalledWith(get, scope);
  expect(screen.getByText("Guest")).toBeVisible();
  await choose("Hotels: Run as", "Member");
  expect(mocks.save).toHaveBeenCalledWith(set, {
    ...scope,
    serverId: "hotels",
    connectionId: "member-id",
  });
  await choose("Benchmark", "Search");
  expect(screen.queryByText("Guest")).toBeNull();
  await choose("Environment", "Sandbox");
  expect(mocks.read).toHaveBeenLastCalledWith(get, {
    ...scope,
    suiteId: "second",
  });
  expect(screen.getByText("Traveler")).toBeVisible();
  expect(screen.queryByText("Member")).toBeNull();
  await clear();
  expect(mocks.save).toHaveBeenLastCalledWith(set, {
    ...scope,
    suiteId: "second",
    serverId: "hotels",
    connectionId: null,
  });
});

it("uses the pinned persona document ID and keeps the saved label after a rejected change", async () => {
  mocks.save.mockRejectedValue(new Error("private details"));
  render(
    <BenchmarkTestAccounts
      projectId="project"
      suite={suite}
      personas={[persona, persona]}
    />,
  );
  const { open, choose } = controls();
  await open();
  await choose("Persona", "Leo");
  await choose("Environment", "Sandbox");
  await choose("Hotels: Run as", "Member");
  expect(mocks.save).toHaveBeenCalledWith(set, {
    ...scope,
    serverId: "hotels",
    connectionId: "member-id",
  });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Couldn’t save the test account",
  );
  expect(screen.getByText("Guest")).toBeVisible();
  expect(screen.queryByText(/private details/)).toBeNull();
});

it.each(["unbound", "unavailable"])(
  "does not substitute a choice or expose a stale label when %s",
  async (status) => {
    mocks.read.mockReturnValue({
      data: { canEdit: true, servers: [{ ...server, status }] },
    });
    render(review);
    expect(screen.queryByText("Guest")).toBeNull();
    if (status === "unavailable")
      expect(screen.getByText(/Choose another test account/)).toBeVisible();
    expect(mocks.save).not.toHaveBeenCalled();
    await controls().choose("Hotels: Run as", "Member");
    expect(mocks.save).toHaveBeenCalledWith(set, {
      ...scope,
      serverId: "hotels",
      connectionId: "member-id",
    });
  },
);

it("keeps unavailable connections read only for launchers", () => {
  mocks.read.mockReturnValue({
    data: { canEdit: false, servers: [{ ...server, status: "unavailable" }] },
  });
  render(review);
  expect(screen.getByText(/Ask a project admin to reconnect it/)).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it("does not display raw query failures", () => {
  mocks.read.mockReturnValue({ error: new Error("private details") });
  render(review);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Couldn’t load test accounts",
  );
  expect(screen.queryByText(/private details/)).toBeNull();
});

it("does not request accounts when account selection is explicitly disabled", () => {
  mocks.flag.mockReturnValue(false);
  render(
    <>
      {profile}
      {review}
    </>,
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(mocks.read).not.toHaveBeenCalled();
});
