import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  ConnectionAccountsList,
  ConnectionAccountsSection,
} from "../ConnectionAccountsSection";
import {
  WEB_ACCOUNT_LIMIT,
  WEB_ACCOUNT_TERMS,
} from "@/components/web-clients/WebAccountsSettings";
import {
  MAX_ACCOUNT_ROWS_PER_SERVER,
  MAX_LIVE_ACCOUNTS_PER_SERVER,
  type OAuthConnection,
} from "@/shared/oauth-connections";
const mocks = vi.hoisted(() => ({
  hook: vi.fn(),
  update: vi.fn(),
  sharing: vi.fn(),
  setSharing: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/hooks/useProjects", () => ({
  useProjectMembers: () => ({
    activeMembers: [
      { _id: "1", user: { name: "Avery" }, hasAccess: true },
      { _id: "2", email: "sam@example.com", hasAccess: true },
      { _id: "3", email: "removed@example.com", hasAccess: false },
    ],
  }),
}));
vi.mock("@/hooks/use-hosted-oauth-connections", () => ({
  useHostedOAuthConnections: mocks.hook,
}));
vi.mock("@/lib/apis/web/oauth-connections", () => ({
  updateOAuthConnection: mocks.update,
}));
vi.mock("@/hooks/use-sign-in-sharing", () => ({
  useSignInSharing: mocks.sharing,
}));

// Radix menus read pointer capture, which jsdom does not implement.
const installPointerCaptureMocks = () => {
  for (const name of [
    "hasPointerCapture",
    "setPointerCapture",
    "releasePointerCapture",
  ])
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      value: vi.fn(() => false),
    });
};

const rows = [
  {
    connectionId: "a",
    isDefault: true,
    profile: { id: "opaque-a", email: "same@example.com" },
  },
  {
    connectionId: "b",
    isDefault: false,
    label: "Side",
    profile: { id: "opaque-b", email: "same@example.com" },
  },
];
const mount = (props = {}) =>
  render(
    <ConnectionAccountsSection
      projectId="p"
      serverId="s"
      enabled
      onAuthenticate={vi.fn()}
      onSwitch={vi.fn()}
      {...props}
    />,
  );

describe("ConnectionAccountsSection", () => {
  beforeEach(() => {
    installPointerCaptureMocks();
    vi.clearAllMocks();
    mocks.hook.mockReturnValue({
      connections: rows,
      shared: false,
      loaded: true,
    });
    mocks.sharing.mockReturnValue({
      isAdmin: false,
      setSharing: mocks.setSharing,
    });
  });
  afterEach(cleanup);

  it("names a renamed account by its new name, with the server's email under it", () => {
    mount();
    // The unnamed account is its email; the renamed one is "Side", and its
    // caption still says which login it is, so the two never read the same.
    expect(screen.getAllByText("same@example.com")).toHaveLength(2);
    expect(screen.getByText("Default")).toBeTruthy();
    expect(screen.getByText("Side")).toBeTruthy();
    expect(screen.queryByText("opaque-a")).toBeNull();
  });

  it("keeps each unnamed account's number when the default moves (PUR-111)", () => {
    const unnamed = (defaultId: string) => [
      { connectionId: "a", accountNumber: 1, isDefault: defaultId === "a" },
      { connectionId: "b", accountNumber: 2, isDefault: defaultId === "b" },
    ];
    const names = () =>
      screen
        .getAllByRole("button", { name: /^Manage / })
        .map((button) => button.getAttribute("aria-label"));
    mocks.hook.mockReturnValue({
      connections: unnamed("a"),
      shared: false,
      loaded: true,
    });
    const { unmount } = mount();
    expect(names()).toEqual(["Manage Account 1: Default", "Manage Account 2"]);
    unmount();

    mocks.hook.mockReturnValue({
      connections: unnamed("b"),
      shared: false,
      loaded: true,
    });
    mount();
    expect(names()).toEqual(["Manage Account 2: Default", "Manage Account 1"]);
  });

  it("names accounts by their stored numbers after one is removed", () => {
    mocks.hook.mockReturnValue({
      connections: [
        { connectionId: "b", accountNumber: 2, isDefault: true },
        { connectionId: "c", accountNumber: 3, isDefault: false },
      ],
      shared: false,
      loaded: true,
    });
    mount();
    expect(screen.getByText("Account 2")).toBeTruthy();
    expect(screen.getByText("Account 3")).toBeTruthy();
    expect(screen.queryByText("Account 1")).toBeNull();
  });

  it("distinguishes two accounts that share an email", () => {
    mocks.hook.mockReturnValue({
      connections: [
        {
          connectionId: "a",
          isDefault: true,
          profile: { id: "x", email: "same@example.com", name: "Acme Corp" },
        },
        {
          connectionId: "b",
          isDefault: false,
          profile: { id: "y", email: "same@example.com", name: "Side Project" },
        },
      ],
      shared: false,
      loaded: true,
    });
    mount();
    // The address cannot tell them apart, so the caption has to.
    expect(screen.getAllByText("same@example.com")).toHaveLength(2);
    expect(screen.getByText("Acme Corp · Default")).toBeTruthy();
    expect(screen.getByText("Side Project")).toBeTruthy();
  });

  it("captions a stale account as needing reconnection, keeping its name", () => {
    mocks.hook.mockReturnValue({
      connections: [{ ...rows[1], needsReauth: true, label: "Side" }],
      shared: false,
      loaded: true,
    });
    mount();
    expect(screen.getByText("Side")).toBeTruthy();
    expect(screen.getByText("Needs reconnect")).toBeTruthy();
    expect(screen.queryByText("same@example.com")).toBeNull();
  });

  it("captions a shared or uploaded account with its token's expiry, or says it is unknown", () => {
    const now = Date.now();
    mocks.hook.mockReturnValue({
      connections: [
        {
          connectionId: "jwt",
          isDefault: true,
          label: "test-automation-1",
          hostedOnly: true,
          expiresAt: now + 3_600_000,
        },
        {
          connectionId: "opaque",
          isDefault: false,
          label: "test-automation-2",
          hostedOnly: true,
        },
        {
          connectionId: "old",
          isDefault: false,
          label: "test-automation-3",
          hostedOnly: true,
          expiresAt: now - 60_000,
        },
        // A person's own sign-in renews itself, so no expiry is shown.
        { connectionId: "mine", isDefault: false, label: "Mine" },
      ],
      shared: true,
      loaded: true,
    });
    mount();
    expect(screen.getByText(/^Default · Expires /)).toBeTruthy();
    expect(screen.getByText("Expiry unknown")).toBeTruthy();
    expect(screen.getByText(/^Expired /)).toBeTruthy();
    expect(screen.getAllByText(/Expir/)).toHaveLength(3);
  });

  it("renames from the menu rather than a permanently open field", async () => {
    const user = userEvent.setup();
    mocks.update.mockResolvedValue(undefined);
    mount();
    const label = "Name for Side: same@example.com";
    expect(screen.queryByLabelText(label)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Manage Side: same@example.com" }),
    );
    // `findBy` on BOTH hops. Radix mounts the menu content in a portal a tick
    // after the trigger click, and mounts the rename field a tick after the
    // menu closes and returns focus — so either synchronous query can lose the
    // race on a loaded CI runner while passing every time locally.
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByLabelText(label);
    await user.clear(input);
    await user.type(input, "Personal");
    await user.tab();
    expect(mocks.update).toHaveBeenCalledWith(
      "p",
      "s",
      "b",
      "label",
      "Personal",
    );
  });

  it("offers the default switch only on an account that is not already it", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(
      screen.getByRole("button", { name: "Manage Side: same@example.com" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "Set as default" }),
    ).toBeTruthy();
    cleanup();
    mocks.hook.mockReturnValue({
      connections: [rows[0]],
      shared: false,
      loaded: true,
    });
    mount();
    await user.click(
      screen.getByRole("button", { name: "Manage same@example.com: Default" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Set as default" }),
    ).toBeNull();
  });

  it("starts an explicit add flow", async () => {
    const user = userEvent.setup();
    const auth = vi.fn();
    mount({ onAuthenticate: auth });
    await user.click(
      screen.getByRole("button", { name: /Connect another account/ }),
    );
    expect(auth).toHaveBeenCalledWith({ kind: "add" });
  });

  it("keeps the accounts and holds a second add while one is signing in", async () => {
    const auth = vi.fn();
    mount({ onAuthenticate: auth, signInPending: true });
    expect(screen.getAllByText("same@example.com").length).toBeGreaterThan(0);
    const add = screen.getByRole("button", { name: /Connect another account/ });
    expect(add).toBeDisabled();
    await userEvent.setup().click(add);
    expect(auth).not.toHaveBeenCalled();
  });

  describe("the account limit", () => {
    const accounts = (count: number, needsReauth = false) =>
      Array.from({ length: count }, (_, i) => ({
        connectionId: `${needsReauth ? "stale" : "live"}-${i}`,
        isDefault: i === 0 && !needsReauth,
        label: `${needsReauth ? "Stale" : "Live"} ${i}`,
        ...(needsReauth ? { needsReauth: true } : {}),
      }));
    const addButton = () =>
      screen.getByRole("button", {
        name: /Connect another account/,
      }) as HTMLButtonElement;
    const liveFull =
      "A server holds up to 16 connected accounts, not counting ones that need reconnecting. Remove a connected account to connect another.";
    const rowsFull =
      "A server holds up to 32 accounts, counting ones that need reconnecting. Remove one to connect another.";
    const show = (connections: ReturnType<typeof accounts>) => {
      mocks.hook.mockReturnValue({ connections, shared: false, loaded: true });
      return mount();
    };
    const noNote = () => {
      expect(screen.queryByText(liveFull)).toBeNull();
      expect(screen.queryByText(rowsFull)).toBeNull();
    };

    it("counts only live accounts toward the live limit", () => {
      show([
        ...accounts(MAX_LIVE_ACCOUNTS_PER_SERVER - 1),
        ...accounts(3, true),
      ]);
      expect(addButton().disabled).toBe(false);
      noNote();
    });

    it("says why adding is off at the live limit", () => {
      show(accounts(MAX_LIVE_ACCOUNTS_PER_SERVER));
      expect(addButton().disabled).toBe(true);
      expect(addButton()).toHaveAccessibleDescription(liveFull);
    });

    // Removing the one that needs reconnecting would leave the live limit hit.
    it("asks for a connected account at the live limit, even beside one that needs reconnecting", () => {
      show([...accounts(MAX_LIVE_ACCOUNTS_PER_SERVER), ...accounts(1, true)]);
      expect(addButton().disabled).toBe(true);
      expect(addButton()).toHaveAccessibleDescription(liveFull);
    });

    it("stops at the row limit even below the live limit", () => {
      show([
        ...accounts(1),
        ...accounts(MAX_ACCOUNT_ROWS_PER_SERVER - 1, true),
      ]);
      expect(addButton().disabled).toBe(true);
      expect(addButton()).toHaveAccessibleDescription(rowsFull);
    });

    it("leaves web accounts' list at its own limit, with no server note", () => {
      render(
        <ConnectionAccountsList
          connections={accounts(WEB_ACCOUNT_LIMIT.live)}
          shared
          isAdmin
          terms={WEB_ACCOUNT_TERMS}
          limit={WEB_ACCOUNT_LIMIT}
          onAuthenticate={vi.fn()}
          onUpdate={vi.fn()}
        />,
      );
      expect(addButton().disabled).toBe(true);
      noNote();
    });
  });

  it("reconnects an account that needs it in place, by its own id", async () => {
    const user = userEvent.setup();
    const auth = vi.fn();
    mocks.hook.mockReturnValue({
      connections: [rows[0], { ...rows[1], needsReauth: true }],
      shared: false,
      loaded: true,
    });
    mount({ onAuthenticate: auth });
    await user.click(screen.getByRole("button", { name: "Manage Side" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Reconnect" }),
    );
    expect(auth).toHaveBeenCalledWith({ kind: "replace", credentialId: "b" });
  });

  describe("on a server shared with the project", () => {
    const project = [
      { connectionId: "p1", isDefault: true, label: "test-automation-1" },
      {
        connectionId: "p2",
        isDefault: false,
        label: "test-automation-2",
        needsReauth: true,
      },
    ];
    beforeEach(() => {
      mocks.hook.mockReturnValue({
        connections: project,
        shared: true,
        loaded: true,
      });
    });

    it("shows a member the project accounts read-only", () => {
      mount();
      expect(screen.getByText("Project accounts")).toBeTruthy();
      expect(
        screen.getByText(/^Shared with the project\. Your hosted runs can act/),
      ).toBeTruthy();
      // Named by what the admin called them: they carry no profile.
      expect(screen.getByText("test-automation-1")).toBeTruthy();
      expect(screen.getByText("Needs reconnect")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Manage / })).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Connect another account/ }),
      ).toBeNull();
    });

    it("retains management on old project lists without changing the entire server", async () => {
      const user = userEvent.setup();
      const auth = vi.fn();
      mocks.sharing.mockReturnValue({ isAdmin: true });
      mount({ onAuthenticate: auth });
      expect(screen.queryByRole("switch")).toBeNull();
      await user.click(
        screen.getByRole("button", { name: /Connect another account/ }),
      );
      expect(auth).toHaveBeenLastCalledWith({ kind: "add" });
      await user.click(
        screen.getByRole("button", { name: "Manage test-automation-2" }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "Reconnect" }),
      );
      expect(auth).toHaveBeenLastCalledWith({
        kind: "replace",
        credentialId: "p2",
      });
    });

    it.each([
      [
        true,
        /^Shared with the project\. Your runs, including your local app's/,
      ],
      [false, /ask a project admin to turn on Allow local runs\.$/],
    ])(
      "shows a member no switch, and whether local runs are allowed (%s)",
      (localDeliveryAllowed, copy) => {
        mocks.hook.mockReturnValue({
          connections: project,
          shared: true,
          loaded: true,
          localDeliveryAllowed,
        });
        mocks.sharing.mockReturnValue({
          isAdmin: false,
          setSharing: mocks.setSharing,
        });
        mount();
        expect(screen.getByText(copy)).toBeTruthy();
        expect(screen.queryByRole("switch")).toBeNull();
      },
    );

    it.each([
      [
        true,
        "No project accounts yet. Connect one so members' runs can use it.",
      ],
      [false, "No project accounts yet. Ask a project admin to connect one."],
    ])("says what to do when there are none (admin: %s)", (isAdmin, copy) => {
      mocks.hook.mockReturnValue({
        connections: [],
        shared: true,
        loaded: true,
      });
      mocks.sharing.mockReturnValue({
        isAdmin,
        setSharing: mocks.setSharing,
      });
      mount();
      expect(screen.getByText(copy)).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Connect an account" }) !== null,
      ).toBe(isAdmin);
    });
  });

  describe("sharing individual sign-ins", () => {
    const personal: OAuthConnection = {
      connectionId: "a",
      label: "Work",
      access: "personal",
      canShare: true,
      isDefault: true,
    };
    const support: OAuthConnection = {
      connectionId: "b",
      label: "Support",
      access: "sharedByYou",
      isDefault: false,
    };

    function show(connections: OAuthConnection[], isAdmin = true) {
      const onSwitch = vi.fn();
      mocks.hook.mockReturnValue({ connections, shared: true, loaded: true });
      mocks.setSharing.mockResolvedValue(undefined);
      mocks.sharing.mockReturnValue({ isAdmin, setSharing: mocks.setSharing });
      mount({ onSwitch });
      return onSwitch;
    }

    it("labels each sign-in and only shares the selected one after confirmation", async () => {
      const user = userEvent.setup();
      const onSwitch = show([personal, support]);
      expect(screen.getByText("Personal")).toBeTruthy();
      const trigger = screen.getByRole("button", {
        name: /Support, Shared by you, 2 members/,
      });
      await user.click(trigger);
      // Portals outside the dialog are blocked by its scroll lock.
      expect(trigger.parentElement).toContainElement(screen.getByText("Avery"));
      expect(screen.getByText("sam@example.com")).toBeTruthy();
      expect(screen.queryByText("removed@example.com")).toBeNull();
      await user.keyboard("{Escape}");
      expect(screen.getByText("Hosted only")).toBeTruthy();
      expect(screen.queryByRole("switch")).toBeNull();
      await user.click(
        screen.getByRole("button", { name: /Manage Work, Personal/ }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "Share with project" }),
      );
      expect(await screen.findByRole("alertdialog")).toHaveTextContent(
        "Share Work with this project?",
      );
      expect(mocks.setSharing).not.toHaveBeenCalled();
      await user.click(
        screen.getByRole("button", { name: "Share with project" }),
      );
      expect(mocks.setSharing).toHaveBeenCalledWith("a", "share");
      expect(mocks.setSharing).toHaveBeenCalledOnce();
      expect(onSwitch).not.toHaveBeenCalled();
    });

    it.each([
      ["Stop sharing", false, "unshare"],
      ["Allow local runs", false, "allowLocal"],
      ["Stop local runs", true, "denyLocal"],
    ] as const)(
      "scopes %s to Support",
      async (action, localDeliveryAllowed, operation) => {
        const user = userEvent.setup();
        show([personal, { ...support, localDeliveryAllowed }]);
        await user.click(
          screen.getByRole("button", { name: /Manage Support/ }),
        );
        await user.click(await screen.findByRole("menuitem", { name: action }));
        expect(await screen.findByRole("alertdialog")).toHaveTextContent(
          "Support",
        );
        await user.click(screen.getByRole("button", { name: action }));
        expect(mocks.setSharing).toHaveBeenCalledWith("b", operation);
        expect(mocks.update).not.toHaveBeenCalled();
      },
    );

    it.each([true, false])(
      "only lets a recipient set their own default (admin %s)",
      async (isAdmin) => {
        const user = userEvent.setup();
        const onSwitch = show(
          [personal, { ...support, access: "shared" }],
          isAdmin,
        );
        expect(
          screen.getByRole("button", {
            name: /Support, Shared with project, 2 members/,
          }),
        ).toBeTruthy();
        expect(
          screen.getByRole("button", { name: /Connect another account/ }),
        ).toBeEnabled();
        await user.click(
          screen.getByRole("button", { name: /Manage Support/ }),
        );
        const items = await screen.findAllByRole("menuitem");
        expect(items).toHaveLength(1);
        expect(items[0]).toHaveTextContent("Set as default");
        await user.click(items[0]);
        expect(mocks.update).toHaveBeenCalledWith(
          "p",
          "s",
          "b",
          "default",
          undefined,
        );
        expect(onSwitch).toHaveBeenCalledOnce();
      },
    );

    it("keeps personal accounts editable for members alongside shared accounts", async () => {
      const user = userEvent.setup();
      show([personal, { ...support, access: "shared" }], false);
      await user.click(screen.getByRole("button", { name: /Manage Work/ }));
      expect(
        await screen.findByRole("menuitem", { name: "Rename" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("menuitem", { name: /Share with project/ }),
      ).toBeNull();
    });

    it("labels the first share Default and lets a member save it explicitly", async () => {
      const user = userEvent.setup();
      show(
        [
          {
            ...support,
            access: "shared",
            isDefault: true,
            automaticDefault: true,
          },
        ],
        false,
      );
      expect(screen.getByText(/Default/)).toBeTruthy();
      expect(screen.queryByText(/Selected automatically/)).toBeNull();
      expect(screen.queryByText(/choose Set as default/)).toBeNull();
      expect(mocks.update).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: /Manage Support/ }));
      await user.click(
        await screen.findByRole("menuitem", { name: "Set as default" }),
      );
      expect(mocks.update).toHaveBeenCalledWith(
        "p",
        "s",
        "b",
        "default",
        undefined,
      );
    });

    it("pins the automatic default first and preserves the order of the other rows", () => {
      show(
        [
          { ...personal, access: "shared", isDefault: false },
          { ...support, access: "shared", isDefault: true, automaticDefault: true },
          { ...personal, connectionId: "c", label: "Home", isDefault: false },
        ],
        false,
      );
      const menus = screen.getAllByRole("button", { name: /^Manage / });
      expect(menus[0]).toHaveAccessibleName(/Manage Support.*Default/);
      expect(menus[1]).toHaveAccessibleName(/Manage Work/);
      expect(menus[2]).toHaveAccessibleName(/Manage Home/);
      expect(screen.queryByText(/choose Set as default/)).toBeNull();
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("does not infer a replacement when the saved choice is revoked", () => {
      show([{ ...support, access: "shared" }], false);
      expect(screen.getByText(/choose Set as default/)).toBeTruthy();
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("lets admins revoke a stale share without allowing new local access", async () => {
      const user = userEvent.setup();
      show([personal, { ...support, needsReauth: true }]);
      await user.click(screen.getByRole("button", { name: /Manage Support/ }));
      expect(
        await screen.findByRole("menuitem", { name: "Stop sharing" }),
      ).toBeEnabled();
      expect(
        screen.queryByRole("menuitem", { name: "Allow local runs" }),
      ).toBeNull();
    });

    it("doesn't count project shares against a member’s personal limit", () => {
      show(
        Array.from({ length: MAX_LIVE_ACCOUNTS_PER_SERVER }, (_, i) => ({
          ...support,
          access: "shared",
          connectionId: "shared-" + i,
        })),
        false,
      );
      expect(
        screen.getByRole("button", { name: /Connect another account/ }),
      ).toBeEnabled();
    });

    it("retains project account management with independent local consent", async () => {
      const user = userEvent.setup();
      show([{ ...support, access: "project" }]);
      await user.click(screen.getByRole("button", { name: /Manage Support/ }));
      expect(
        await screen.findByRole("menuitem", { name: "Allow local runs" }),
      ).toBeTruthy();
      expect(screen.getByRole("menuitem", { name: "Remove" })).toBeTruthy();
      expect(
        screen.queryByRole("menuitem", { name: "Stop sharing" }),
      ).toBeNull();
    });
  });

  it("offers to load the accounts again after they failed to load", async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    mocks.hook.mockReturnValue({
      connections: [],
      shared: false,
      loaded: false,
      error: "Could not load accounts",
      refetch,
    });
    mount();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load accounts",
    );
    await user.click(screen.getByRole("button", { name: "Reload accounts" }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});
