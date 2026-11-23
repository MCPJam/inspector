import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationMember } from "@/hooks/useOrganizations";
import type { WorkDomainSettingsAnswer } from "@/hooks/useWorkDomainSettings";

const convex = vi.hoisted(() => ({
  settings: undefined as WorkDomainSettingsAnswer | null | undefined,
  reads: [] as Array<{ name: string; args: unknown }>,
  update: undefined as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    // Soft reads; a skipped one sends no request at all.
    useQueries: (queries: Record<string, { query: never; args: unknown }>) =>
      Object.fromEntries(
        Object.entries(queries).map(([key, { query, args }]) => {
          convex.reads.push({ name: getFunctionName(query), args });
          return [key, convex.settings];
        }),
      ),
    useMutation: () => convex.update,
  };
});

import {
  OwnerPaysNote,
  WorkDomainSection,
  WorkDomainSettings,
} from "../WorkDomainSettings";

const SETTINGS: WorkDomainSettingsAnswer = {
  organizationId: "org_acme",
  domain: "acme.com",
  discoverable: true,
  joinWithoutApproval: false,
  revision: 3,
  canEdit: true,
  ownerName: "Sam Ortiz",
};

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const findSwitch = () =>
  screen.getByRole("switch", { name: "Let coworkers find Acme (Work)" });
const joinSwitch = () =>
  screen.getByRole("switch", { name: "Join without approval" });
const button = (name: string) => screen.getByRole("button", { name });

function renderSettings(overrides: Partial<WorkDomainSettingsAnswer> = {}) {
  const save = vi.fn(() => Promise.resolve());
  const view = render(
    <WorkDomainSettings
      organizationName="Acme"
      settings={{ ...SETTINGS, ...overrides }}
      save={save}
    />,
  );
  return { save, ...view };
}

describe("WorkDomainSettings", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => consoleError.mockRestore());

  it("lets the owner change both switches, with Save off until something differs", () => {
    renderSettings();
    const section = screen.getByRole("region", { name: "Email domain" });
    expect(section).toHaveAttribute("id", "setting-email-domain");
    expect(
      screen.getByText(
        "Choose how people with a verified acme.com email find and join Acme (Work).",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Domain")).toBeInTheDocument();
    expect(screen.getByText("acme.com").tagName).toBe("CODE");
    expect(findSwitch()).toBeChecked();
    expect(findSwitch()).toBeEnabled();
    expect(findSwitch()).toHaveAccessibleDescription(
      "People with a verified acme.com email see Acme (Work) at signup and on Home. Turn it off to hide Acme (Work); current members keep access.",
    );
    expect(joinSwitch()).not.toBeChecked();
    expect(joinSwitch()).toHaveAccessibleDescription(
      "People with a verified acme.com email join right away instead of waiting for an owner or admin to approve them.",
    );
    expect(button("Save changes")).toBeDisabled();
    expect(
      screen.getByText(
        "Paid seats still need the owner to approve payment, even when people join without approval.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Only the owner/)).toBeNull();
  });

  it("shows admins the values read-only, with the owner's name", () => {
    renderSettings({ canEdit: false, joinWithoutApproval: true });
    expect(findSwitch()).toBeDisabled();
    expect(findSwitch()).toBeChecked();
    expect(joinSwitch()).toBeDisabled();
    expect(joinSwitch()).toBeChecked();
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByText("Only the owner, Sam Ortiz, can change these."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Paid seats still need the owner to approve payment, even when people join without approval.",
      ),
    ).toBeInTheDocument();
  });

  it("names no one when the server has no owner name", () => {
    renderSettings({ canEdit: false, ownerName: null });
    expect(
      screen.getByText("Only the owner can change these."),
    ).toBeInTheDocument();
  });

  it("turning both switches back to the server's values disables Save", () => {
    renderSettings();
    fireEvent.click(joinSwitch());
    expect(joinSwitch()).toBeChecked();
    expect(button("Save changes")).toBeEnabled();
    fireEvent.click(joinSwitch());
    expect(button("Save changes")).toBeDisabled();
  });

  it("saves both values once, locks the form while saving, then says it saved", async () => {
    const { save } = renderSettings();
    const pending = deferred();
    save.mockReturnValue(pending.promise);

    fireEvent.click(joinSwitch());
    fireEvent.click(button("Save changes"));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      discoverable: true,
      joinWithoutApproval: true,
    });
    expect(button("Saving…")).toBeDisabled();
    expect(findSwitch()).toBeDisabled();
    expect(joinSwitch()).toBeDisabled();

    await act(async () => pending.resolve());
    expect(screen.getByRole("status")).toHaveTextContent(
      "Email domain settings saved.",
    );
    expect(button("Save changes")).toBeDisabled();

    fireEvent.click(findSwitch());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the draft when saving fails and offers Try again", async () => {
    const { save } = renderSettings();
    save.mockRejectedValueOnce(new Error("DOMAIN_SETTINGS_STALE"));

    fireEvent.click(joinSwitch());
    await act(async () => fireEvent.click(button("Save changes")));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't save email domain settings. Your changes are kept here.",
    );
    expect(joinSwitch()).toBeChecked();
    expect(button("Try again")).toBeEnabled();
    expect(consoleError).toHaveBeenCalled();

    await act(async () => fireEvent.click(button("Try again")));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({
      discoverable: true,
      joinWithoutApproval: true,
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
});

describe("WorkDomainSection", () => {
  beforeEach(() => {
    convex.settings = undefined;
    convex.reads = [];
    convex.update = vi.fn(() => Promise.resolve({ revision: 4 }));
  });

  const renderSection = (enabled = true) =>
    render(
      <WorkDomainSection
        organizationId="org_acme"
        organizationName="Acme"
        enabled={enabled}
      />,
    );

  it("skips the query for members and guests", () => {
    convex.settings = SETTINGS;
    const { container } = renderSection(false);
    expect(convex.reads).toEqual([]);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing while loading or when the server answers null", () => {
    const { container, rerender } = renderSection();
    expect(convex.reads).toEqual([
      {
        name: "workOrganizations:getDomainSettings",
        args: { organizationId: "org_acme" },
      },
    ]);
    expect(container).toBeEmptyDOMElement();
    convex.settings = null;
    rerender(
      <WorkDomainSection
        organizationId="org_acme"
        organizationName="Acme"
        enabled
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("sends the draft with the latest revision the query has seen", async () => {
    convex.settings = SETTINGS;
    convex.update.mockRejectedValueOnce(new Error("DOMAIN_SETTINGS_STALE"));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const { rerender } = renderSection();

    fireEvent.click(joinSwitch());
    await act(async () => fireEvent.click(button("Save changes")));
    expect(convex.update).toHaveBeenCalledWith({
      organizationId: "org_acme",
      discoverable: true,
      joinWithoutApproval: true,
      revision: 3,
    });

    // Someone else saved meanwhile; the query now carries revision 5.
    convex.settings = { ...SETTINGS, revision: 5 };
    rerender(
      <WorkDomainSection
        organizationId="org_acme"
        organizationName="Acme"
        enabled
      />,
    );
    await act(async () => fireEvent.click(button("Try again")));
    expect(convex.update).toHaveBeenLastCalledWith({
      organizationId: "org_acme",
      discoverable: true,
      joinWithoutApproval: true,
      revision: 5,
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Email domain settings saved.",
    );
    consoleError.mockRestore();
  });
});

describe("OwnerPaysNote", () => {
  const member = (
    email: string,
    role: "owner" | "admin",
    name: string | null,
  ): OrganizationMember => ({
    _id: `member_${email}`,
    organizationId: "org_acme",
    email,
    role,
    isOwner: role === "owner",
    addedBy: "user_sam",
    addedAt: 1,
    user: name ? { name, email, imageUrl: "" } : null,
  });

  it("names the owner, else their email", () => {
    const { rerender } = render(
      <OwnerPaysNote
        members={[
          member("riley@acme.com", "admin", "Riley Gomez"),
          member("sam@acme.com", "owner", "Sam Ortiz"),
        ]}
      />,
    );
    expect(
      screen.getByText(
        "Owners and admins approve requests. Sam Ortiz, the owner, pays for the seat.",
      ),
    ).toBeInTheDocument();
    rerender(<OwnerPaysNote members={[member("sam@acme.com", "owner", "")]} />);
    expect(
      screen.getByText(
        "Owners and admins approve requests. sam@acme.com, the owner, pays for the seat.",
      ),
    ).toBeInTheDocument();
  });
});
