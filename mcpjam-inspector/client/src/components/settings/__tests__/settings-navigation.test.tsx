import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const convex = vi.hoisted(() => ({
  answer: undefined as unknown,
  reads: [] as Array<{ name: string; args: unknown }>,
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQueries: (queries: Record<string, { query: never; args: unknown }>) => {
      return Object.fromEntries(
        Object.entries(queries).map(([key, { query, args }]) => {
          convex.reads.push({ name: getFunctionName(query), args });
          return [key, convex.answer];
        }),
      );
    },
  };
});
// The availability probe's own reads are out of scope here.
vi.mock("@/hooks/useGithubChecksSettings", () => ({
  useGithubChecksAvailability: () => undefined,
}));
vi.mock("@/hooks/useDiscordAgentEnabled", () => ({
  useDiscordAgentEnabled: () => false,
}));
vi.mock("@/hooks/useTraceDestinationsEnabled", () => ({
  useTraceDestinationsEnabled: () => false,
}));
vi.mock("@/hooks/useIntegrationsTabEnabled", () => ({
  useIntegrationsTabEnabled: () => false,
}));
vi.mock("@/hooks/useOrgTraceDestinations", () => ({
  useTraceDestinationsAvailability: () => undefined,
}));

import { SettingsNavigation } from "../SettingsNavigation";

function renderNavigation(enabled = true) {
  const navigation = (
    <SettingsNavigation
      enabled={enabled}
      context={{
        organizationId: "org_acme",
        authenticated: true,
        remoteProject: false,
      }}
      organizations={[{ _id: "org_acme", name: "Acme" }]}
      projects={[]}
      defaultHub="home"
    />
  );
  const router = createMemoryRouter([{ path: "*", element: navigation }], {
    initialEntries: ["/organizations/org_acme/members"],
  });
  render(<RouterProvider router={router} />);
}

describe("SettingsNavigation's join request count", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    convex.answer = undefined;
    convex.reads = [];
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => consoleError.mockRestore());

  it("asks for the open organization's count and draws it on Members & sharing", async () => {
    convex.answer = 1;
    renderNavigation();
    expect(
      await screen.findByRole("button", {
        name: "Members & sharing 1 join request",
      }),
    ).toBeInTheDocument();
    expect(convex.reads).toContainEqual({
      name: "workHome:pendingRequestCount",
      args: { organizationId: "org_acme" },
    });
  });

  it("draws no count while settings are closed, and asks nothing", () => {
    convex.answer = 1;
    renderNavigation(false);
    expect(convex.reads).toEqual([]);
  });

  it("keeps the rail when the count query fails", async () => {
    convex.answer = new Error("pendingRequestCount failed");
    renderNavigation();
    expect(
      await screen.findByRole("button", { name: "Members & sharing" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/join request/)).toBeNull();
  });

  it("keeps the rail and shows no count when the count read fails", async () => {
    convex.answer = new Error("Could not find public function");
    renderNavigation();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Members & sharing" }),
      ).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "General" })).toBeInTheDocument();
    expect(screen.queryByText(/join request/)).toBeNull();
  });
});
