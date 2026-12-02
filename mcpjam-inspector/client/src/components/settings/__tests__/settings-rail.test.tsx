import { useState, type ComponentProps } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  useNavigate,
} from "react-router";
import { describe, expect, it, vi } from "vitest";
import { SettingsRail } from "../SettingsRail";
import {
  SettingsDraftProvider,
  useSettingsDraft,
} from "../SettingsDraftProvider";

const projectA = "projectaaaaaaaaa";
function Draft({ pending = false }: { pending?: boolean }) {
  const [value, setValue] = useState("");
  useSettingsDraft(!!value, () => setValue(""), pending);
  return (
    <input
      aria-label="Draft"
      value={value}
      onChange={(e) => setValue(e.target.value)}
    />
  );
}
type RailOrganization = ComponentProps<typeof SettingsRail>["organizations"];
const teams: RailOrganization = [
  { _id: "org-a", name: "Team A" },
  { _id: "org-b", name: "Team B" },
];
function Harness({
  pending = false,
  organizations = teams,
}: {
  pending?: boolean;
  organizations?: RailOrganization;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <SettingsDraftProvider>
      <SettingsRail
        enabled={!location.pathname.endsWith("/sessions")}
        context={{
          organizationId: "org-a",
          projectId: projectA,
          authenticated: true,
          remoteProject: true,
          // A flagged-in reader: the Integrations tab has its own beta gate,
          // and this suite is about the rail, not about that gate.
          features: { integrations: true },
        }}
        organizations={organizations}
        projects={[
          { id: projectA, name: "Project A", organizationId: "org-a" },
          {
            id: "projectbbbbbbbbb",
            name: "Project B",
            organizationId: "org-b",
          },
        ]}
        defaultHub="home"
      />
      <main id="settings-content" tabIndex={-1}>
        <Draft pending={pending} />
        <div id="setting-slack">Slack content</div>
      </main>
      <button onClick={() => navigate("/settings")}>Open settings</button>
      <output aria-label="Location">
        {location.pathname + location.search}
      </output>
    </SettingsDraftProvider>
  );
}
function setup(
  path = "/settings",
  pending = false,
  organizations?: RailOrganization,
) {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: <Harness pending={pending} organizations={organizations} />,
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}
describe("full-screen settings navigation", () => {
  it("opens Support from the app footer and marks it current", async () => {
    setup();
    const footer = screen.getByRole("navigation", { name: "App information" });
    fireEvent.click(within(footer).getByRole("button", { name: "Support" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/settings/support",
      ),
    );
    expect(
      within(footer).getByRole("button", { name: "Support" }),
    ).toHaveAttribute("aria-current", "page");
  });
  it("keeps About in the app footer and available through search", async () => {
    setup("/settings/about");
    const footer = screen.getByRole("navigation", { name: "App information" });
    expect(
      within(footer).getByRole("button", { name: "About MCPJam" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(
        screen.getByRole("navigation", { name: "Settings sections" }),
      ).queryByRole("button", { name: "About MCPJam" }),
    ).not.toBeInTheDocument();
    await userEvent.type(
      screen.getByRole("combobox", { name: "Search settings" }),
      "version",
    );
    expect(
      screen.getByRole("option", { name: /About MCPJam/ }),
    ).toBeInTheDocument();
  });

  it("groups destinations and filters projects to the selected organization", () => {
    setup();
    expect(
      screen.getByRole("heading", { name: "Personal" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "AI providers" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Usage & billing" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Project B" }),
    ).not.toBeInTheDocument();
  });
  it("searches aliases with keyboard controls, preserves query state and focuses the section", async () => {
    const user = userEvent.setup();
    setup("/settings?checkout=ok");
    await waitFor(() =>
      expect(document.activeElement?.id).toBe("settings-content"),
    );
    const search = screen.getByRole("combobox", { name: "Search settings" });
    await user.type(search, "channels");
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/settings/integrations?checkout=ok&setting=slack",
      ),
    );
    await waitFor(() =>
      expect(document.activeElement?.id).toBe("setting-slack"),
    );
    await user.type(search, "unfindable");
    expect(screen.getByText("No settings found.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
  });
  it("Back keeps the last app location across multiple settings destinations", async () => {
    const user = userEvent.setup();
    setup(`/p/${projectA}/sessions?session=123`);
    await user.click(screen.getByRole("button", { name: "Open settings" }));
    await user.click(screen.getByRole("button", { name: "About MCPJam" }));
    await user.click(screen.getByRole("button", { name: "Back to app" }));
    expect(screen.getByLabelText("Location")).toHaveTextContent(
      `/p/${projectA}/sessions?session=123`,
    );
  });
  it("cancel preserves draft and organization; confirm discards on context change", async () => {
    setup("/organizations/org-a/models");
    fireEvent.change(screen.getByLabelText("Draft"), {
      target: { value: "edited" },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await userEvent.click(screen.getByRole("button", { name: "Organization" }));
    await userEvent.click(
      screen.getByRole("menuitemradio", { name: /Team B/i }),
    );
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(screen.getByLabelText("Location")).toHaveTextContent(
      "/organizations/org-a/models",
    );
    expect(screen.getByLabelText("Draft")).toHaveValue("edited");
    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Organization" }));
    await userEvent.click(
      screen.getByRole("menuitemradio", { name: /Team B/i }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/organizations/org-b/models",
      ),
    );
    expect(screen.getByLabelText("Draft")).toHaveValue("");
    confirm.mockRestore();
  });
  it("guards query-only navigation and waits for pending saves", async () => {
    const router = setup("/settings", true);
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    await router.navigate("/settings?setting=theme");
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(screen.getByLabelText("Location").textContent).toBe("/settings");
    alert.mockRestore();
  });
  it("keeps navigation visible with Profile first and no menu toggle", async () => {
    setup();
    expect(
      screen.queryByRole("button", { name: "Open settings menu" }),
    ).not.toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(nav.querySelector("button")).toHaveTextContent("Profile");
    expect(screen.getByRole("button", { name: "Profile" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await userEvent.click(screen.getByRole("button", { name: "About MCPJam" }));
    expect(nav).toBeInTheDocument();
  });
  it("names organizations with their kind in the picker", async () => {
    setup("/organizations/org-a/models", false, [
      { _id: "org-a", name: "Acme", kind: "work" },
      { _id: "org-b", name: "Alex's Org", kind: "personal" },
      { _id: "org-c", name: "Nimbus" },
    ]);
    const picker = screen.getByRole("button", { name: "Organization" });
    expect(picker).toHaveTextContent("Acme (Work)");
    await userEvent.click(picker);
    expect(
      screen.getAllByRole("menuitemradio").map((option) => option.textContent),
    ).toEqual(["AAcme (Work)", "AAlex's Org (Personal)", "NNimbus"]);
  });
});
describe("the join request count", () => {
  function renderRail(counts?: Partial<Record<string, number>>) {
    const rail = (
      <SettingsRail
        enabled
        context={{
          organizationId: "org-a",
          authenticated: true,
          remoteProject: false,
        }}
        organizations={[{ _id: "org-a", name: "Team A" }]}
        projects={[]}
        defaultHub="home"
        counts={counts}
      />
    );
    const router = createMemoryRouter([{ path: "*", element: rail }], {
      initialEntries: ["/organizations/org-a/members"],
    });
    render(<RouterProvider router={router} />);
  }
  it("draws the count at the end of the Members & sharing row", () => {
    renderRail({ "org-members": 2 });
    const row = screen.getByRole("button", {
      name: "Members & sharing 2 join requests",
    });
    expect(row).toHaveAttribute("aria-current", "page");
    expect(within(row).getByText("2")).toHaveAttribute("aria-hidden", "true");
  });
  it("names a single request in the singular", () => {
    renderRail({ "org-members": 1 });
    expect(
      screen.getByRole("button", { name: "Members & sharing 1 join request" }),
    ).toBeInTheDocument();
  });
  it("draws nothing for 0 or a missing count", () => {
    renderRail({ "org-members": 0 });
    expect(
      screen.getByRole("button", { name: "Members & sharing" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/join request/)).toBeNull();
  });
  it("caps the drawn count at 99+", () => {
    renderRail({ "org-members": 120 });
    const row = screen.getByRole("button", {
      name: "Members & sharing 120 join requests",
    });
    expect(within(row).getByText("99+")).toBeInTheDocument();
  });
});
