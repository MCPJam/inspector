import userEvent from "@testing-library/user-event";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  plan: "free",
  pricingVersion: "v2",
  user: "viewer",
  fail: false,
  projectsMissing: false,
  canManageBilling: true as boolean | undefined,
  canUpgradePlan: undefined as boolean | undefined,
  authLoading: false,
  billingMissing: false,
  organizationId: "org",
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: state.authLoading }),
  useQuery: (name: string) => {
    if (state.fail) throw new Error("Raw internal error");
    return name === "users:getCurrentUser"
      ? { _id: state.user }
      : name === "projects:getMyProjects"
      ? state.projectsMissing
        ? []
        : [{ _id: "project", organizationId: state.organizationId }]
      : state.billingMissing
      ? undefined
      : {
          effectivePlan: state.plan,
          pricingVersion: state.pricingVersion,
          canManageBilling: state.canManageBilling,
          canUpgradePlan: state.canUpgradePlan,
        };
  },
}));
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
import {
  SharedSettingsGate,
  sharedSettingsAccess,
} from "../SharedSettingsGate";
beforeEach(() => {
  state.fail = false;
  state.projectsMissing = false;
  state.plan = "free";
  state.pricingVersion = "v2";
  state.user = "viewer";
  state.canManageBilling = true;
  state.canUpgradePlan = undefined;
  state.authLoading = false;
  state.billingMissing = false;
  state.organizationId = "org";
});
vi.mock("@/lib/error-reporting", () => ({ reportBoundaryError: vi.fn() }));
const { openUpgradePage } = vi.hoisted(() => ({ openUpgradePage: vi.fn() }));
vi.mock("@/components/billing/upgrade/open-upgrade-page", () => ({
  openUpgradePage,
}));
describe("shared settings access", () => {
  it("shows a safe retry prompt on query errors", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    state.fail = true;
    render(
      <SharedSettingsGate
        projectId="project"
        creatorId="creator"
        resource="study"
      >
        <button>Save</button>
      </SharedSettingsGate>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "couldn’t check your access",
    );
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Raw internal error")).not.toBeInTheDocument();
    spy.mockRestore();
  });
  it("does not spin forever for an inaccessible project", () => {
    state.projectsMissing = true;
    render(
      <SharedSettingsGate
        projectId="project"
        creatorId="creator"
        resource="study"
      >
        <button>Save</button>
      </SharedSettingsGate>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("couldn’t verify");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
  it("leaves local settings available without a Convex query", () => {
    state.fail = true;
    render(
      <SharedSettingsGate projectId={null} creatorId={null} resource="study">
        <button>Save</button>
      </SharedSettingsGate>,
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it.each(["eval suite", "user-testing study", "swarm settings"])(
    "preserves legacy Free collaborator access to %s",
    (resource) => {
      state.pricingVersion = "v1";
      render(
        <SharedSettingsGate
          projectId="project"
          creatorId="creator"
          resource={resource}
        >
          <button disabled>Role-restricted save</button>
        </SharedSettingsGate>,
      );
      expect(
        screen.getByRole("button", { name: "Role-restricted save" }),
      ).toBeDisabled();
      expect(
        screen.queryByRole("link", { name: "Upgrade to Team" }),
      ).not.toBeInTheDocument();
    },
  );

  it.each(["free", "pro"])("offers Team plans to billing owners on %s", (plan) => {
    state.plan = plan;
    render(
      <SharedSettingsGate
        projectId="project"
        creatorId="creator"
        resource="eval suite"
      >
        <button>Save settings</button>
      </SharedSettingsGate>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "These settings are read-only on your plan",
    );
    expect(
      screen.getByText("Upgrade to Team to edit a teammate’s eval suite."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Next: see what Team includes and pay"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Project edit permissions still apply. Also included in Enterprise.",
      ),
    ).toBeInTheDocument();
    screen.getByRole("button", { name: "Upgrade to Team" }).click();
    expect(openUpgradePage).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\/upgrade\?plan=team&source=shared_settings&org=org&return=/,
      ),
    );
    expect(
      screen.getByRole("button", { name: "Save settings" }),
    ).toBeDisabled();
  });
  it.each(["free", "pro"])(
    "directs non-billing collaborators to their organization owner on %s",
    (plan) => {
      state.plan = plan;
      state.canManageBilling = false;
      render(
        <SharedSettingsGate
          projectId="project"
          creatorId="creator"
          resource="eval suite"
        >
          <button>Save settings</button>
        </SharedSettingsGate>,
      );
      expect(
        screen.getByText("Ask your organization owner to upgrade to Team."),
      ).toBeInTheDocument();
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      expect(
        screen.queryByText("Next: see what Team includes and pay"),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Save settings" }),
      ).toBeDisabled();
    },
  );
  it("offers Team plans to admins who can upgrade but not manage billing", () => {
    state.canManageBilling = false;
    state.canUpgradePlan = true;
    render(
      <SharedSettingsGate
        projectId="project"
        creatorId="creator"
        resource="eval suite"
      >
        <button>Save settings</button>
      </SharedSettingsGate>,
    );
    expect(
      screen.getByRole("link", { name: "Review Team upgrade" }),
    ).toHaveAttribute("href", "/organizations/org/plans");
  });
  it("falls back to owner guidance when billing permission is missing", () => {
    state.canManageBilling = undefined;
    render(
      <SharedSettingsGate
        projectId="project"
        creatorId="creator"
        resource="study"
      >
        <button>Save settings</button>
      </SharedSettingsGate>,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(
      screen.getByText("Ask your organization owner to upgrade to Team."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
  });
  it.each(["team", "enterprise"])(
    "retains existing editing UI on %s",
    (plan) => {
      state.plan = plan;
      render(
        <SharedSettingsGate
          projectId="project"
          creatorId="creator"
          resource="study"
        >
          <button disabled>Role-restricted save</button>
        </SharedSettingsGate>,
      );
      expect(screen.getByRole("button")).toBeDisabled();
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    },
  );
  it("allows creators even on Free", () => {
    expect(
      sharedSettingsAccess("owner", "owner", { effectivePlan: "free" }),
    ).toBe("allowed");
  });
  it.each(["eval suite", "study", "swarm settings"])(
    "names the blocked resource: %s",
    (resource) => {
      render(
        <SharedSettingsGate
          projectId="project"
          creatorId="creator"
          resource={resource}
        >
          <button>Save</button>
        </SharedSettingsGate>,
      );
      expect(
        screen.getByText(`Upgrade to Team to edit a teammate’s ${resource}.`),
      ).toBeInTheDocument();
    },
  );
  it.each(["authLoading", "billingMissing"] as const)(
    "does not show upgrade copy or editable settings while %s",
    (key) => {
      state[key] = true;
      render(
        <SharedSettingsGate
          projectId="project"
          creatorId="creator"
          resource="eval suite"
        >
          <button>Save</button>
        </SharedSettingsGate>,
      );
      expect(screen.getByRole("status")).toHaveTextContent("Checking access…");
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      expect(screen.queryByText(/Upgrade to Team/)).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Save" }),
      ).not.toBeInTheDocument();
    },
  );
  it("encodes the organization in the upgrade link", () => {
    state.organizationId = "org/with spaces";
    render(
      <SharedSettingsGate
        projectId="project"
        creatorId="creator"
        resource="eval suite"
      >
        <button>Save</button>
      </SharedSettingsGate>,
    );
    screen.getByRole("button", { name: "Upgrade to Team" }).click();
    expect(openUpgradePage).toHaveBeenCalledWith(
      expect.stringContaining("&org=org%2Fwith+spaces&"),
    );
  });
  it("does not show an upsell while access is unresolved", () => {
    expect(sharedSettingsAccess(undefined, "owner", undefined)).toBe("loading");
    expect(sharedSettingsAccess("viewer", undefined, undefined)).toBe(
      "unavailable",
    );
  });
});

it.each(["suite", "journey", "scenario"])(
  "keeps %s saves disabled until the resource org upgrades",
  async (resource) => {
    const save = vi.fn();
    const user = userEvent.setup();
    const editor = () => (
      <SharedSettingsGate
        projectId="project"
        creatorId="creator"
        resource={resource}
      >
        <button onClick={save}>Save</button>
      </SharedSettingsGate>
    );
    const { rerender } = render(editor());
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).not.toHaveBeenCalled();
    state.plan = "pro";
    rerender(editor());
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    state.plan = "team";
    rerender(editor());
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenCalledTimes(1);
    state.plan = "free";
    rerender(editor());
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  },
);
