import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiKeysRoute } from "../ApiKeysRoute";
import type { ApiKey } from "@/lib/apis/web/api-keys";

const state = vi.hoisted(() => ({
  keys: [] as ApiKey[],
  error: null as string | null,
  truncated: false,
  revoke: vi.fn(),
  create: vi.fn(),
  canMint: true,
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
}));
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    user: { id: "user-1", firstName: "Alex", lastName: "Rivera" },
    isLoading: false,
  }),
}));
vi.mock("@/lib/app-navigation", () => ({ useAppNavigate: () => vi.fn() }));
vi.mock("@/hooks/useOrganizations", () => ({
  useOrganizationQueries: () => ({
    sortedOrganizations: [{ _id: "org-a", name: "Acme" }],
    isLoading: false,
  }),
}));
vi.mock("@/hooks/useApiKeys", () => ({
  useApiKeys: () => ({
    ...state,
    loading: false,
    isCreating: false,
    isRevoking: false,
  }),
}));
vi.mock("@/hooks/useApiKeyMintEligibility", () => ({
  useApiKeyMintEligibility: () => ({
    mintAllowed: state.canMint,
    mintMinimumRole: "admin",
  }),
}));
const policyHook = vi.hoisted(() => ({ throws: null as Error | null }));
vi.mock("@/hooks/useOrgApiKeyPolicy", () => ({
  useOrgApiKeyPolicy: () => {
    if (policyHook.throws) throw policyHook.throws;
    return {
      policy: { mintMinimumRole: "member", updatedAt: null },
      isLoading: false,
      error: null,
      isSaving: false,
      setMintMinimumRole: vi.fn(),
    };
  },
}));
vi.mock("@/lib/error-reporting", () => ({ reportBoundaryError: vi.fn() }));
vi.mock("../SettingsPageShell", () => ({
  SettingsPageShell: ({ children }: any) => <main>{children}</main>,
}));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const DAY_MS = 24 * 60 * 60 * 1000;
const ORG = { _id: "org-a", name: "Acme" };

beforeEach(() => {
  policyHook.throws = null;
  state.error = null;
  state.truncated = false;
  state.revoke = vi.fn().mockResolvedValue(undefined);
  state.create.mockReset();
  state.canMint = true;
  state.keys = [
    {
      id: "key-a",
      name: "CI",
      organizationId: "org-a",
      obfuscated_value: "sk_…123",
      expires_at: new Date(Date.now() + 90 * DAY_MS).toISOString(),
      owner: { id: "user-1", name: "Alex", email: "alex@example.com" },
    },
  ];
});
describe("API key scope views", () => {
  it("shows organization scope and owner controls in personal settings", () => {
    render(<ApiKeysRoute />);
    const inventory = within(screen.getByRole("table", { name: "Your keys" }));
    expect(
      inventory.getByRole("columnheader", { name: "Organization" }),
    ).toBeInTheDocument();
    expect(inventory.getByRole("cell", { name: "Acme" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Revoke CI" }),
    ).toBeInTheDocument();
    // The org's key creation setting belongs to the org page only.
    expect(
      screen.queryByTestId("org-api-key-policy-card"),
    ).not.toBeInTheDocument();
  });
  it("shows user attribution and key controls for organization admins", () => {
    render(<ApiKeysRoute organization={ORG} isAdmin />);
    const inventory = within(
      screen.getByRole("table", { name: "Organization keys" }),
    );
    expect(
      inventory.getByRole("columnheader", { name: "Owner" }),
    ).toBeInTheDocument();
    expect(
      inventory.getByRole("columnheader", { name: "Expiry" }),
    ).toBeInTheDocument();
    expect(
      inventory.getByRole("cell", { name: "Alex · alex@example.com" }),
    ).toBeInTheDocument();
    expect(
      inventory.getByRole("cell", { name: "sk_…123" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Revoke CI" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Create API key" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("org-api-key-policy-card")).toBeInTheDocument();
  });
  it("still lists keys against a backend that has not shipped the key creation setting", () => {
    policyHook.throws = new Error(
      "[CONVEX Q(orgApiKeyPolicy:getOrgApiKeyPolicy)] Could not find public function for 'orgApiKeyPolicy:getOrgApiKeyPolicy'",
    );
    vi.spyOn(console, "debug").mockImplementation(() => {});
    render(<ApiKeysRoute organization={ORG} isAdmin />);

    expect(
      screen.queryByTestId("org-api-key-policy-card"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Alex · alex@example.com")).toBeInTheDocument();
  });
  it("does not present a failed fetch as an empty key list", () => {
    state.keys = [];
    state.error = "Only organization owners and admins can view API keys.";
    render(<ApiKeysRoute organization={ORG} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Only organization owners",
    );
    expect(screen.queryByText(/No API keys yet/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Create API key" }),
    ).not.toBeInTheDocument();
  });
});

describe("organization key creation", () => {
  it("reviews the draft before creating, preserves edits on Back, and reveals once", async () => {
    const user = userEvent.setup();
    const value = "example-one-time-value";
    state.create.mockResolvedValue({ ...state.keys[0], value });
    render(<ApiKeysRoute organization={ORG} isAdmin />);
    await user.click(screen.getByRole("button", { name: "Create API key" }));
    const form = within(
      screen.getByRole("dialog", { name: "Create an API key for Acme" }),
    );
    expect(form.queryByLabelText("Organization")).not.toBeInTheDocument();
    expect(form.getByLabelText("Expires after")).toHaveTextContent("90 days");
    await user.type(form.getByLabelText("Name"), "New key");
    await user.click(form.getByLabelText("Expires after"));
    await user.click(
      screen.getByRole("option", { name: "30 days", exact: true }),
    );
    await user.click(form.getByRole("button", { name: "Review key" }));
    expect(state.create).not.toHaveBeenCalled();

    const review = within(screen.getByRole("dialog", { name: "Review API key" }));
    expect(review.getByText("New key")).toBeInTheDocument();
    expect(review.getByText("Acme")).toBeInTheDocument();
    expect(review.getByText("Alex Rivera (you)")).toBeInTheDocument();
    expect(review.getByText("30 days")).toBeInTheDocument();
    expect(review.getByRole("button", { name: "Create key" })).toHaveFocus();
    await user.click(review.getByRole("button", { name: "Back" }));
    expect(form.getByLabelText("Name")).toHaveValue("New key");
    expect(form.getByLabelText("Name")).toHaveFocus();
    expect(form.getByLabelText("Expires after")).toHaveTextContent("30 days");
    await user.click(form.getByRole("button", { name: "Review key" }));
    await user.click(review.getByRole("button", { name: "Create key" }));

    expect(state.create).toHaveBeenCalledExactlyOnceWith({
      name: "New key",
      organizationId: ORG._id,
      expiresInDays: 30,
    });
    const reveal = await screen.findByRole("dialog", {
      name: "Copy your API key",
    });
    expect(within(reveal).getByText(value)).toBeInTheDocument();
    await user.click(
      within(reveal).getByRole("button", { name: "I've saved it" }),
    );
    expect(screen.queryByText(value)).not.toBeInTheDocument();
  });

  it("keeps the draft after failure and retries the same request", async () => {
    const user = userEvent.setup();
    state.create
      .mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce({
        ...state.keys[0],
        value: "example-one-time-value",
      });
    render(<ApiKeysRoute organization={ORG} isAdmin />);
    await user.click(screen.getByRole("button", { name: "Create API key" }));
    await user.type(screen.getByLabelText("Name"), "New key");
    await user.click(screen.getByRole("button", { name: "Review key" }));
    await user.click(screen.getByRole("button", { name: "Create key" }));
    const review = within(screen.getByRole("dialog", { name: "Review API key" }));
    expect(review.getByText("New key")).toBeInTheDocument();
    await user.click(review.getByRole("button", { name: /retry|try again/i }));
    expect(state.create.mock.calls).toEqual([
      [{ name: "New key", organizationId: ORG._id, expiresInDays: 90 }],
      [{ name: "New key", organizationId: ORG._id, expiresInDays: 90 }],
    ]);
    expect(
      await screen.findByRole("dialog", { name: "Copy your API key" }),
    ).toBeInTheDocument();
  });

  it("blocks review when the organization policy denies creation", async () => {
    state.canMint = false;
    const user = userEvent.setup();
    render(<ApiKeysRoute organization={ORG} isAdmin />);
    await user.click(screen.getByRole("button", { name: "Create API key" }));
    await user.type(screen.getByLabelText("Name"), "New key");
    expect(screen.getByRole("button", { name: "Review key" })).toBeDisabled();
    expect(state.create).not.toHaveBeenCalled();
  });
});

describe("organization key revoke", () => {
  it("names the owner and revokes the key once its name is typed", async () => {
    const user = userEvent.setup();
    render(<ApiKeysRoute organization={ORG} isAdmin />);

    await user.click(screen.getByRole("button", { name: "Revoke CI" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("It belongs to Alex");
    await user.type(screen.getByLabelText(/Type the key name/), "CI");
    await user.click(screen.getByRole("button", { name: "Revoke key" }));

    await waitFor(() => expect(state.revoke).toHaveBeenCalledWith("key-a"));
  });

  it("lists a key whose owner's account is gone, and can still revoke it by id", async () => {
    const user = userEvent.setup();
    state.keys = [
      {
        id: "api_key_orphaned",
        name: null,
        obfuscated_value: null,
        organizationId: "org-a",
        expires_at: null,
        owner: null,
      },
    ];
    render(<ApiKeysRoute organization={ORG} isAdmin />);

    expect(screen.getByText("Unnamed key")).toBeInTheDocument();
    expect(
      screen.getByText("Unknown user (account removed)"),
    ).toBeInTheDocument();
    expect(screen.getByText("api_key_orphaned")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Revoke api_key_orphaned" }),
    );
    await user.type(
      screen.getByLabelText(/Type the key name/),
      "api_key_orphaned",
    );
    await user.click(screen.getByRole("button", { name: "Revoke key" }));

    await waitFor(() =>
      expect(state.revoke).toHaveBeenCalledWith("api_key_orphaned"),
    );
  });

  it("warns when the organization has more keys than the page lists", () => {
    state.truncated = true;
    render(<ApiKeysRoute organization={ORG} isAdmin />);

    expect(screen.getByTestId("api-keys-truncated")).toHaveTextContent(
      "more API keys than this page can list",
    );
  });

  it("does not warn about truncation for a complete list", () => {
    render(<ApiKeysRoute organization={ORG} isAdmin />);

    expect(screen.queryByTestId("api-keys-truncated")).not.toBeInTheDocument();
  });
});

describe("key expiry", () => {
  it("shows when each key stops working, and flags keys that never do", () => {
    state.keys = [
      {
        id: "key-expired",
        name: "Old CI",
        obfuscated_value: "sk_…old",
        organizationId: "org-a",
        expires_at: new Date(Date.now() - DAY_MS).toISOString(),
      },
      {
        id: "key-soon",
        name: "Laptop",
        obfuscated_value: "sk_…lap",
        organizationId: "org-a",
        expires_at: new Date(Date.now() + 3 * DAY_MS).toISOString(),
      },
      {
        id: "key-legacy",
        name: "Legacy",
        obfuscated_value: "sk_…leg",
        organizationId: "org-a",
        expires_at: null,
      },
    ];
    render(<ApiKeysRoute />);

    const states = screen
      .getAllByTestId("api-key-expiry")
      .map((el) => [el.getAttribute("data-expiry-state"), el.textContent]);
    expect(states[0][0]).toBe("expired");
    expect(states[0][1]).toMatch(/^Expired /);
    expect(states[1]).toEqual(["expiring", "Expires in 3 days"]);
    expect(states[2]).toEqual(["none", "No expiry"]);
  });
});
