import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CreditRecovery } from "@mcpjam/sdk/contract";

const state = vi.hoisted(() => ({
  role: "owner" as "owner" | "admin" | "member",
  canManageBilling: true,
  autoReload: "not_configured" as string,
  navigate: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));
vi.mock("@/state/app-state-context", () => ({
  useOptionalSharedAppState: () => ({
    projects: { "project-1": { id: "project-1", organizationId: "org-1" } },
  }),
}));
vi.mock("@/state/app-types", () => ({
  findProjectByAnyId: (
    projects: Record<string, { organizationId: string }>,
    id: string,
  ) => projects[id],
}));
vi.mock("@/hooks/useOrganizations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useOrganizations")>()),
  useOrganizationQueries: () => ({
    isLoading: false,
    sortedOrganizations: [
      { _id: "org-1", name: "Acme", myRole: state.role, isCreator: false },
    ],
  }),
}));
vi.mock("@/hooks/useOrganizationBilling", () => ({
  useCanManageOrganizationBilling: () => state.canManageBilling,
}));
vi.mock("@/hooks/useAutoTopup", () => ({
  useAutoTopup: () => ({ view: { status: state.autoReload } }),
}));
vi.mock("@/hooks/use-upgrade-request-recipients", () => ({
  useUpgradeRequestRecipients: () => ({
    recipients: [{ email: "dana@acme.test", name: "Dana Ruiz" }],
    isLoading: false,
  }),
}));
vi.mock("@/hooks/useCreditTopup", () => ({
  useCreditTopupPresets: () => ({
    presets: [{ packageId: "credits_500" }],
    isLoading: false,
  }),
}));
vi.mock("@/lib/app-navigation", () => ({
  useAppNavigate: () => state.navigate,
  buildOrganizationPath: (id: string, section: string) =>
    `/organizations/${id}/${section}`,
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("../CreditTopupDialog", () => ({
  CreditTopupDialog: () => <div>credit-topup-dialog</div>,
}));
vi.mock("../AutoTopupDialogBody", () => ({
  AutoTopupDialogBody: () => <div>auto-reload-settings</div>,
}));

import { CreditRefusalNotice } from "../CreditRefusalNotice";

const recovery = (
  action: CreditRecovery["action"],
  extra: Partial<CreditRecovery> = {},
): CreditRecovery => ({
  version: 1,
  reason: "platform_fee_required",
  action,
  actor: "caller",
  ...extra,
});

function show(
  r: CreditRecovery | undefined,
  startedLine?: string,
  surface?: "setup" | "run",
) {
  return render(
    <CreditRefusalNotice
      projectId="project-1"
      refusal={r ? { recovery: r } : {}}
      startedLine={startedLine}
      surface={surface}
    />,
  );
}

/** The step buttons, without the card's own Show details and Copy. */
const buttons = () =>
  screen
    .queryAllByRole("button")
    .map((button) => button.textContent)
    .filter((text) => !/^(Copy|Show details|Hide details)$/.test(text ?? ""));

beforeEach(() => {
  state.role = "owner";
  state.canManageBilling = true;
  state.autoReload = "not_configured";
  state.navigate.mockReset();
});

describe("CreditRefusalNotice", () => {
  it.each(["owner", "admin"] as const)(
    "offers an %s Buy credits first and auto-reload beside it",
    async (role) => {
      state.role = role;
      const user = userEvent.setup();
      show(recovery("buy_credits"));
      expect(buttons()).toEqual(["Buy credits", "Turn on auto-reload"]);
      await user.click(screen.getByRole("button", { name: "Buy credits" }));
      expect(screen.getByText("credit-topup-dialog")).toBeInTheDocument();
      await user.click(
        screen.getByRole("button", { name: "Turn on auto-reload" }),
      );
      expect(screen.getByText("auto-reload-settings")).toBeInTheDocument();
    },
  );

  it("offers to manage auto-reload when it is already on", () => {
    state.autoReload = "enrolled";
    show(recovery("buy_credits"));
    expect(buttons()).toEqual(["Buy credits", "Manage auto-reload"]);
  });

  it("sends the owner of a Free org to Upgrade to Pro, not Buy credits", async () => {
    const user = userEvent.setup();
    show(recovery("upgrade_plan", { plan: "pro" }));
    expect(buttons()).toEqual(["Upgrade to Pro"]);
    await user.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    expect(state.navigate).toHaveBeenCalledWith("/organizations/org-1/plans");
  });

  it("has an admin who can't change the plan ask the owner to upgrade", () => {
    state.role = "admin";
    state.canManageBilling = false;
    show(recovery("upgrade_plan", { plan: "pro" }));
    expect(buttons()).toEqual([]);
    expect(
      screen.getByText(/Ask an owner or admin to upgrade to Pro/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Request/ })).toHaveAttribute(
      "href",
      expect.stringContaining("dana@acme.test"),
    );
  });

  it("has a member ask an owner or admin for credits", () => {
    state.role = "member";
    state.canManageBilling = false;
    show(recovery("buy_credits"));
    expect(buttons()).toEqual([]);
    expect(screen.getByRole("link", { name: /Request/ })).toHaveAttribute(
      "href",
      expect.stringContaining("dana@acme.test"),
    );
  });

  it("sends a locked wallet to support by email", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    show(recovery("contact_support"));
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Contact support" }));
    expect(open).toHaveBeenCalledWith("mailto:founders@mcpjam.com", "_self");
    open.mockRestore();
  });

  it("says how many runs started when only some were refused", () => {
    show(recovery("buy_credits"), "1 of 2 runs started.");
    expect(screen.getByText(/1 of 2 runs started\./)).toBeInTheDocument();
  });

  it("says what happened and offers no button without a recovery", () => {
    show(undefined);
    expect(
      screen.getByText(/Your organization's credits can't cover this run\./),
    ).toBeInTheDocument();
    expect(buttons()).toEqual([]);
  });

  it("says on the run page that the run didn't start", () => {
    show(recovery("buy_credits"), undefined, "run");
    expect(screen.getByText("This run didn't start")).toBeInTheDocument();
    expect(
      screen.getByText(
        /couldn't pay its platform fee\. Buy credits or turn on auto-reload, then run it again\./,
      ),
    ).toBeInTheDocument();
  });

  it("is a warning ErrorCard with no Show details", () => {
    show(recovery("buy_credits"));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("Show details")).not.toBeInTheDocument();
  });

  it.each(["owner", "member"] as const)(
    "never shows the code or offers a provider key to an %s",
    (role) => {
      state.role = role;
      const { container } = show(recovery("upgrade_plan", { plan: "pro" }));
      expect(container.textContent).not.toContain("PLATFORM_FEE_REQUIRED");
      expect(container.textContent).not.toMatch(/BYOK|add your (own )?key/i);
      expect(container.textContent).toContain(
        "Eval runs use MCPJam credits, even with your own API key.",
      );
    },
  );
});
