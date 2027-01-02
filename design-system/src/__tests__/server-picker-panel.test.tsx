/**
 * The two-tab picker panel — what the popover shows. Presentational: it takes
 * rows and calls back, so it tests without Convex. The load-bearing assertion
 * is "renders no expandable control" — the nesting BB-142 exists to remove.
 */
// @vitest-environment jsdom
//
// Per FILE: this package's `tokens-parity` test reads `tokens.css` through
// `import.meta.url`, which jsdom turns into http: and `readFileSync` rejects.
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";

import {
  ServerPickerPanel,
  ServerPickerServerList,
} from "../components/server-picker-panel";

// The package has no setup file and no `globals`, so Testing Library cannot
// register its own auto-cleanup. Do it explicitly.
afterEach(cleanup);

const CONNECTED = { label: "Connected", indicatorClassName: "bg-success" };
const DISCONNECTED = {
  label: "Disconnected",
  indicatorClassName: "bg-muted-foreground",
};
const FAILED = { label: "Failed", indicatorClassName: "bg-destructive" };

function panelProps(overrides: Record<string, unknown> = {}) {
  return {
    tab: "servers" as const,
    onTabChange: vi.fn(),
    servers: [
      { id: "srv_1", name: "Excalidraw (App)", status: CONNECTED },
      { id: "srv_2", name: "Demo (App)", status: CONNECTED },
      {
        id: "srv_3",
        name: "Broken (App)",
        status: DISCONNECTED,
        onConnect: vi.fn(),
      },
    ],
    groups: [
      { id: "g_1", name: "Group 1", serverNames: ["excalidraw", "sample"] },
      { id: "g_2", name: "Group 2", serverNames: ["excalidraw", "sample"] },
    ],
    selectedServerId: null,
    selectedGroupId: null,
    onSelectServer: vi.fn(),
    onSelectGroup: vi.fn(),
    onCreateGroup: vi.fn(),
    ...overrides,
  };
}

async function openForm() {
  await userEvent.click(screen.getByText("Create new group…"));
}

describe("ServerPickerPanel — Servers tab", () => {
  it("disables one server without disabling the others", () => {
    const onConnect = vi.fn();
    render(
      <ServerPickerPanel
        {...panelProps({
          servers: ["A", "B"].map((name) => ({
            id: name,
            name: `Server ${name}`,
            status: DISCONNECTED,
            onConnect,
            disabled: name === "A",
          })),
        })}
      />,
    );
    expect(screen.getByText("Server A").closest("button")).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Connect Server A" }),
    ).toBeDisabled();
    expect(screen.getByText("Server B").closest("button")).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Connect Server B" }),
    ).toBeEnabled();
  });

  it("renders one row per server", () => {
    render(<ServerPickerPanel {...panelProps()} />);
    expect(screen.getByText("Excalidraw (App)")).toBeInTheDocument();
    expect(screen.getByText("Broken (App)")).toBeInTheDocument();
  });

  it("paints the dot with the role token it was handed, and computes none", () => {
    // The panel is given a class, not a colour: an inline colour cannot follow
    // the theme, and mapping a ConnectionStatus is the caller's job anyway, so
    // `failed` can never look like `disconnected` here by accident.
    render(
      <ServerPickerPanel
        {...panelProps({
          servers: [{ id: "s", name: "Broken", status: FAILED }],
        })}
      />,
    );
    const dot = screen.getByTestId("server-status-dot-s");
    expect(dot).toHaveClass("bg-destructive");
    expect(dot.getAttribute("style")).toBeNull();
    expect(dot).toHaveAccessibleName("Failed");
  });

  it("offers Connect only on rows that came with a handler", () => {
    const onConnect = vi.fn();
    render(
      <ServerPickerPanel
        {...panelProps({
          servers: [
            { id: "up", name: "Up", status: CONNECTED },
            { id: "down", name: "Down", status: DISCONNECTED, onConnect },
          ],
        })}
      />,
    );
    expect(screen.getAllByRole("button", { name: /^Connect / })).toHaveLength(
      1,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Connect / }));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("connecting a server does not select it", () => {
    // Two actions on one row: the row picks, the link connects. A click on
    // Connect must not also commit a selection the user did not make.
    const onConnect = vi.fn();
    const onSelectServer = vi.fn();
    render(
      <ServerPickerPanel
        {...panelProps({
          servers: [
            { id: "down", name: "Down", status: DISCONNECTED, onConnect },
          ],
          onSelectServer,
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Connect / }));
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onSelectServer).not.toHaveBeenCalled();
  });

  it("reports the picked server and marks the current one", () => {
    const onSelectServer = vi.fn();
    const { rerender } = render(
      <ServerPickerPanel {...panelProps({ onSelectServer })} />,
    );
    fireEvent.click(screen.getByText("Excalidraw (App)"));
    expect(onSelectServer).toHaveBeenCalledWith("srv_1");

    // Controlled: the mark follows the prop, the panel keeps no state.
    rerender(
      <ServerPickerPanel
        {...panelProps({ onSelectServer, selectedServerId: "srv_1" })}
      />,
    );
    expect(screen.getByRole("button", { name: /Excalidraw/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("renders no expandable control — the nesting is gone", () => {
    // BB-142's whole point: the old picker put an accordion inside the
    // popover. Asserted on the DOM, not through `queryByRole(…, {expanded})` —
    // that option only matches elements that already carry `aria-expanded`, so
    // both queries were null for any panel and adding a chevron kept them so.
    const { container } = render(<ServerPickerPanel {...panelProps()} />);
    expect(container.querySelector("[aria-expanded]")).toBeNull();
    expect(container.querySelector("[data-state='closed']")).toBeNull();
  });

  it("keeps Create new group off the Servers tab", () => {
    render(<ServerPickerPanel {...panelProps()} />);
    expect(screen.queryByText(/Create new group/)).toBeNull();
  });
});

describe("the create form and an unanswered catalog", () => {
  /**
   * Two reasons to refuse, asserted apart.
   *
   * The single test these replace set `servers={[]}` AND `catalogKnown={false}`
   * at once, so `servers.length === 0` alone kept the button disabled and the
   * `catalogKnown` half of the guard could be deleted with the suite still
   * green. Each case below leaves the other condition satisfied, so it fails
   * when — and only when — its own reason stops being read.
   */
  it("stays shut while the catalog is unanswered, though rows are on screen", () => {
    // Servers come from `panelProps()`, so the list is NOT empty: the only
    // thing left to disable this is `catalogKnown`.
    render(
      <ServerPickerPanel {...panelProps()} tab="groups" catalogKnown={false} />,
    );
    expect(
      screen.getByRole("button", { name: /Create new group/ }),
    ).toBeDisabled();
  });

  it("stays shut when the catalog answered with nothing to tick", () => {
    // The mirror: the catalog HAS answered, and answered empty.
    render(<ServerPickerPanel {...panelProps()} tab="groups" servers={[]} />);
    expect(
      screen.getByRole("button", { name: /Create new group/ }),
    ).toBeDisabled();
  });

  it("opens once the catalog answers", () => {
    render(<ServerPickerPanel {...panelProps()} tab="groups" />);
    expect(
      screen.getByRole("button", { name: /Create new group/ }),
    ).toBeEnabled();
  });
});

describe("ServerPickerPanel — no synthetic 'none' row", () => {
  it("offers no Client default row on either tab", () => {
    // Not in the design: with nothing selected the client's own default already
    // applies, so a row for it would be a second way to say the same thing.
    render(<ServerPickerPanel {...panelProps()} />);
    expect(screen.queryByText(/Client default/i)).toBeNull();

    cleanup();
    render(<ServerPickerPanel {...panelProps({ tab: "groups" as const })} />);
    expect(screen.queryByText(/Client default/i)).toBeNull();
  });
});

describe("ServerPickerPanel — Server Groups tab", () => {
  const onGroups = (overrides: Record<string, unknown> = {}) =>
    panelProps({ tab: "groups" as const, ...overrides });

  it("lists groups with their servers as chips", () => {
    render(<ServerPickerPanel {...onGroups()} />);
    expect(screen.getByText("Group 1")).toBeInTheDocument();
    expect(screen.getAllByText("excalidraw")).toHaveLength(2);
  });

  it("fits chips to the room they take, not to a count", () => {
    // Straight from the design: `Group 1` holds six servers and shows TWO
    // `excalidraw` chips plus `+4`, while a group of three shorter names shows
    // all three. A fixed count showed three wide names and wrapped the row.
    //
    // This is also the reservation case: a third chip fits on its own (192 of
    // 200px) but not once `+3` is counted, so dropping the reservation turns
    // this into three chips and a wrapped row.
    render(
      <ServerPickerPanel
        {...onGroups({
          groups: [
            {
              id: "g_wide",
              name: "Group 1",
              serverNames: [
                "excalidraw",
                "excalidraw",
                "excalidraw",
                "excalidraw",
                "excalidraw",
                "excalidraw",
              ],
            },
          ],
        })}
      />,
    );
    expect(screen.getAllByText("excalidraw")).toHaveLength(2);
    expect(screen.getByText("+4")).toBeInTheDocument();
  });

  it("shows all three when the names are short enough to fit", () => {
    render(
      <ServerPickerPanel
        {...onGroups({
          groups: [
            {
              id: "g_narrow",
              name: "Group 2",
              serverNames: ["excalidraw", "sample", "sample"],
            },
          ],
        })}
      />,
    );
    expect(screen.getByText("excalidraw")).toBeInTheDocument();
    expect(screen.getAllByText("sample")).toHaveLength(2);
    expect(screen.queryByText(/^\+/)).toBeNull();
  });

  it("uses the room a chip actually takes, padding included", () => {
    // Measured in the app: the chip lane is 202px, and `big-mcp` (47px) +
    // `Excalidraw (App)` (86px) + `+1` (21px) + gaps is 160px — they fit. A
    // budget counted in CHARACTERS cut after the first name with 42px to
    // spare, because it ignored the ~16px of padding every chip carries.
    render(
      <ServerPickerPanel
        {...onGroups({
          groups: [
            {
              id: "g_real",
              name: "big-mcp + 2",
              serverNames: ["big-mcp", "Excalidraw (App)", "no-existe.invalid"],
            },
          ],
        })}
      />,
    );
    expect(screen.getByText("big-mcp")).toBeInTheDocument();
    expect(screen.getByText("Excalidraw (App)")).toBeInTheDocument();
    expect(screen.getByText("+1")).toBeInTheDocument();
  });

  it("charges a wide glyph what it actually draws", () => {
    // CJK and emoji render about twice as wide as latin at the same size, so
    // a per-character estimate let two of them in and the row wrapped — the
    // thing fitting-to-width exists to stop.
    render(
      <ServerPickerPanel
        {...onGroups({
          groups: [
            {
              id: "g_cjk",
              name: "Group CJK",
              serverNames: ["日本語サーバー", "中文服务器", "한국어서버"],
            },
          ],
        })}
      />,
    );
    expect(screen.getByText("日本語サーバー")).toBeInTheDocument();
    expect(screen.queryByText("中文服务器")).toBeNull();
    expect(screen.getByText("+2")).toBeInTheDocument();
  });

  it("always shows one chip, even for a name wider than the room", () => {
    render(
      <ServerPickerPanel
        {...onGroups({
          groups: [
            {
              id: "g_huge",
              name: "Group 3",
              serverNames: ["a-server-name-longer-than-the-whole-budget", "b"],
            },
          ],
        })}
      />,
    );
    expect(
      screen.getByText("a-server-name-longer-than-the-whole-budget"),
    ).toBeInTheDocument();
    expect(screen.getByText("+1")).toBeInTheDocument();
  });

  it("shows every chip when the group fits the limit", () => {
    render(
      <ServerPickerPanel
        {...onGroups({
          groups: [{ id: "g", name: "G", serverNames: ["a", "b", "c"] }],
          chipRoomPx: 400,
        })}
      />,
    );
    expect(screen.queryByText(/^\+/)).toBeNull();
  });

  it("reports the picked group", () => {
    const onSelectGroup = vi.fn();
    render(<ServerPickerPanel {...onGroups({ onSelectGroup })} />);
    fireEvent.click(screen.getByText("Group 1"));
    expect(onSelectGroup).toHaveBeenCalledWith("g_1");
  });

  it("disables groups with disabledReason and shows the reason without firing onSelectGroup", () => {
    const onSelectGroup = vi.fn();
    render(
      <ServerPickerPanel
        {...onGroups({
          onSelectGroup,
          groups: [
            {
              id: "g_dead",
              name: "Broken group",
              serverNames: ["[deleted server]", "live-srv"],
              disabledReason: 'Server "billing" was deleted.',
            },
          ],
        })}
      />,
    );
    const row = screen.getByRole("button", { name: /Broken group/ });
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText('Server "billing" was deleted.')).toBeInTheDocument();
    fireEvent.click(row);
    expect(onSelectGroup).not.toHaveBeenCalled();
  });

  it("opens the create form here rather than submitting straight away", async () => {
    // `Create new group…` used to be the whole gesture. It now opens a form,
    // and only its Create button submits — see the creation suite below.
    const onCreateGroup = vi.fn();
    render(<ServerPickerPanel {...onGroups({ onCreateGroup })} />);
    await userEvent.click(screen.getByText("Create new group…"));

    expect(screen.getByLabelText("Group name")).toBeInTheDocument();
    expect(onCreateGroup).not.toHaveBeenCalled();
  });
});

describe("ServerPickerPanel — tabs", () => {
  it("exposes the tabs as a tablist with the active one selected", () => {
    render(<ServerPickerPanel {...panelProps()} />);
    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Servers" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Server Groups" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });

  it("reports a tab change instead of switching itself", async () => {
    // `userEvent`, not `fireEvent.click`: Radix activates a tab on pointer-down
    // and focus, which a synthetic click does not produce. A real click does.
    const onTabChange = vi.fn();
    render(<ServerPickerPanel {...panelProps({ onTabChange })} />);
    await userEvent.click(screen.getByRole("tab", { name: "Server Groups" }));
    expect(onTabChange).toHaveBeenCalledWith("groups");
  });
});

describe("ServerPickerPanel — creating a group", () => {
  const onCreate = (overrides: Record<string, unknown> = {}) =>
    panelProps({
      tab: "groups" as const,
      deriveName: (picked: string[]) =>
        picked.length === 0
          ? "group 1"
          : picked.length === 1
            ? picked[0]
            : `${picked[0]} + ${picked.length - 1}`,
      ...overrides,
    });

  it("swaps the group list for a form", async () => {
    render(<ServerPickerPanel {...onCreate()} />);
    await openForm();
    expect(screen.getByLabelText("Group name")).toBeInTheDocument();
    expect(screen.queryByText("Group 1")).toBeNull();
  });

  it("suggests a name derived from the servers picked so far", async () => {
    render(<ServerPickerPanel {...onCreate()} />);
    await openForm();
    // Nothing picked yet — the caller's rule decides what that means.
    expect(screen.getByLabelText("Group name")).toHaveValue("group 1");

    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    expect(screen.getByLabelText("Group name")).toHaveValue("Excalidraw (App)");

    await userEvent.click(screen.getByLabelText("Demo (App)"));
    expect(screen.getByLabelText("Group name")).toHaveValue(
      "Excalidraw (App) + 1",
    );
  });

  it("stops re-deriving once the user types their own name", async () => {
    render(<ServerPickerPanel {...onCreate()} />);
    await openForm();
    await userEvent.clear(screen.getByLabelText("Group name"));
    await userEvent.type(screen.getByLabelText("Group name"), "Prod");

    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    expect(screen.getByLabelText("Group name")).toHaveValue("Prod");
  });

  it("refuses to submit without a server or without a name", async () => {
    render(<ServerPickerPanel {...onCreate()} />);
    await openForm();
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();

    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    expect(screen.getByRole("button", { name: "Create" })).toBeEnabled();

    await userEvent.clear(screen.getByLabelText("Group name"));
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
  });

  it("hands the caller the name and the picked ids", async () => {
    const onCreateGroup = vi.fn();
    render(<ServerPickerPanel {...onCreate({ onCreateGroup })} />);
    await openForm();
    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(onCreateGroup).toHaveBeenCalledWith("Excalidraw (App)", ["srv_1"]);
  });

  it("CANCEL discards the draft and never submits", async () => {
    // The picker this replaces committed a filled-in form on click-away,
    // because its Create button could fall below the fold. Cancel must
    // discard, and nothing but Create may submit.
    const onCreateGroup = vi.fn();
    render(<ServerPickerPanel {...onCreate({ onCreateGroup })} />);
    await openForm();
    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onCreateGroup).not.toHaveBeenCalled();
    expect(screen.getByText("Group 1")).toBeInTheDocument();
  });

  it("KEEPS the draft when the caller rejects", async () => {
    // The submit is fire-and-forget today, so a duplicate-name rejection
    // leaves the user re-ticking every server they had picked.
    const onCreateGroup = vi
      .fn()
      .mockRejectedValue(new Error("already exists"));
    render(<ServerPickerPanel {...onCreate({ onCreateGroup })} />);
    await openForm();
    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(screen.getByLabelText("Group name")).toBeInTheDocument();
    expect(screen.getByText("Servers (1 picked)")).toBeInTheDocument();
  });

  it("clears the form once the caller resolves", async () => {
    const onCreateGroup = vi.fn().mockResolvedValue(undefined);
    render(<ServerPickerPanel {...onCreate({ onCreateGroup })} />);
    await openForm();
    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByText("Group 1")).toBeInTheDocument();
    expect(screen.queryByLabelText("Group name")).toBeNull();
  });

  it("blocks a second submit while the first is in flight", async () => {
    // The disabled guard and the spinner were unreachable: the form used to
    // unmount in the same tick as the submit.
    let release!: () => void;
    const onCreateGroup = vi
      .fn()
      .mockImplementation(() => new Promise<void>((r) => (release = r)));
    render(<ServerPickerPanel {...onCreate({ onCreateGroup })} />);
    await openForm();
    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(screen.getByRole("button", { name: /Create/ })).toBeDisabled();
    release();
  });

  it("gives each panel its own field id", async () => {
    // Two pickers coexist — a Dialog over the composer. A fixed id makes the
    // dialog's label focus the input behind it.
    const { unmount } = render(<ServerPickerPanel {...onCreate()} />);
    await openForm();
    const first = screen.getByLabelText("Group name").getAttribute("id");
    unmount();

    render(<ServerPickerPanel {...onCreate()} />);
    await openForm();
    const second = screen.getByLabelText("Group name").getAttribute("id");

    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it("reopens on an empty form, not the discarded draft", async () => {
    render(<ServerPickerPanel {...onCreate()} />);
    await openForm();
    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await openForm();

    expect(screen.getByLabelText("Group name")).toHaveValue("group 1");
  });
});

describe("ServerPickerPanel — a draft emptied by the catalog", () => {
  it("stops offering Create when nothing picked still exists", async () => {
    // `draftIds.size` counts ids, not rows. When the catalog drops all of
    // them the button stayed live and submitted `[]`, which the route rejects.
    const onCreateGroup = vi.fn();
    const deriveName = () => "Pair";
    const { rerender } = render(
      <ServerPickerPanel
        {...panelProps({ tab: "groups", onCreateGroup, deriveName })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /new group/i }));
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Excalidraw (App)" }),
    );
    expect(screen.getByRole("button", { name: /^Create$/ })).toBeEnabled();

    rerender(
      <ServerPickerPanel
        {...panelProps({
          tab: "groups",
          onCreateGroup,
          deriveName,
          servers: [],
        })}
      />,
    );

    expect(screen.getByRole("button", { name: /^Create$/ })).toBeDisabled();
    expect(screen.getByText(/Servers \(0 picked\)/)).toBeInTheDocument();
  });
});

describe("ServerPickerPanel — a submit in flight", () => {
  it("does not re-name the draft it already sent", async () => {
    // The caller writes the row, which changes the names already taken, which
    // re-derives this field — all while the commit is still pending. If that
    // commit then fails, the kept draft carries a name PAST the row that was
    // written, so the retry writes a duplicate instead of colliding.
    let derived = "Pair";
    const deriveName = () => derived;
    const { rerender } = render(
      <ServerPickerPanel
        {...panelProps({
          tab: "groups",
          deriveName,
          onCreateGroup: () => new Promise(() => {}),
        })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /new group/i }));
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Excalidraw (App)" }),
    );
    expect(screen.getByLabelText("Group name")).toHaveValue("Pair");

    await userEvent.click(screen.getByRole("button", { name: /^Create$/ }));

    derived = "Pair 2";
    rerender(
      <ServerPickerPanel
        {...panelProps({
          tab: "groups",
          deriveName: () => derived,
          onCreateGroup: () => new Promise(() => {}),
        })}
      />,
    );

    expect(screen.getByLabelText("Group name")).toHaveValue("Pair");
  });

  it("freezes the draft it already sent", async () => {
    // `onCreateGroup` is handed the name and ids as they were on click. Leaving
    // the controls live means a success then calls `resetForm` over edits the
    // written group does not contain.
    const deriveName = () => "Pair";
    render(
      <ServerPickerPanel
        {...panelProps({
          tab: "groups",
          deriveName,
          onCreateGroup: () => new Promise(() => {}),
        })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /new group/i }));
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Excalidraw (App)" }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Create$/ }));

    expect(screen.getByLabelText("Group name")).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Demo (App)" })).toBeDisabled();
  });
});

describe("ServerPickerPanel — removing a group", () => {
  it("offers no delete where the caller cannot perform one", () => {
    render(<ServerPickerPanel {...panelProps({ tab: "groups" })} />);
    expect(
      screen.queryByRole("button", { name: /^Delete Group 1$/ }),
    ).toBeNull();
  });

  it("reports the group to delete, and does not select it on the way", async () => {
    const onDeleteGroup = vi.fn();
    const onSelectGroup = vi.fn();
    render(
      <ServerPickerPanel
        {...panelProps({ tab: "groups", onDeleteGroup, onSelectGroup })}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Delete Group 1" }),
    );
    expect(onDeleteGroup).toHaveBeenCalledWith("g_1");
    // The delete sits inside the row; a click that also picked the group would
    // select the thing being removed.
    expect(onSelectGroup).not.toHaveBeenCalled();
  });

  it("withholds delete while a write is in flight", () => {
    render(
      <ServerPickerPanel
        {...panelProps({ tab: "groups", onDeleteGroup: vi.fn(), busy: true })}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Delete Group 1" }),
    ).toBeDisabled();
  });

  it("greys out delete for a group in use and says why on hover", async () => {
    // Radix's tooltip measures itself; jsdom has no ResizeObserver.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const onDeleteGroup = vi.fn();
    render(
      <ServerPickerPanel
        {...panelProps({
          tab: "groups",
          onDeleteGroup,
          groups: [
            {
              id: "g_1",
              name: "Group 1",
              serverNames: ["excalidraw"],
              deleteDisabledReason: "In use by a test suite.",
            },
            { id: "g_2", name: "Group 2", serverNames: ["sample"] },
          ],
        })}
      />,
    );

    const blocked = screen.getByRole("button", { name: "Delete Group 1" });
    expect(blocked).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("button", { name: "Delete Group 2" }),
    ).toBeEnabled();

    await userEvent.hover(blocked);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "In use by a test suite.",
    );
    await userEvent.click(blocked);
    expect(onDeleteGroup).not.toHaveBeenCalled();
  });
});

describe("ServerPickerPanel — a draft the catalog moved under", () => {
  it("submits only ids it still renders", async () => {
    // Nothing closes the form when `servers` changes, so a draft can outlive
    // the rows it was built from. Submitting a stale id writes a group whose
    // members the caller cannot resolve — and the name it derived, and the
    // "(N picked)" count, already disagree with it.
    const onCreateGroup = vi.fn();
    const deriveName = () => "Pair";
    const { rerender } = render(
      <ServerPickerPanel
        {...panelProps({ tab: "groups", onCreateGroup, deriveName })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /new group/i }));
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Excalidraw (App)" }),
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "Demo (App)" }));

    rerender(
      <ServerPickerPanel
        {...panelProps({
          tab: "groups",
          onCreateGroup,
          deriveName,
          servers: [
            { id: "srv_1", name: "Excalidraw (App)", status: CONNECTED },
          ],
        })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /^Create$/ }));

    expect(onCreateGroup).toHaveBeenCalledWith("Pair", ["srv_1"]);
  });
});

describe("ServerPickerPanel — busy", () => {
  // The caller refuses a second write while one is in flight. Without a signal
  // the panel keeps offering the controls, so the refusal reads as a dead
  // button rather than as "not yet".
  it("stops offering a server row it cannot act on", async () => {
    const onSelectServer = vi.fn();
    render(
      <ServerPickerPanel {...panelProps({ onSelectServer, busy: true })} />,
    );

    await userEvent.click(screen.getByTestId("server-status-dot-srv_1"));
    expect(onSelectServer).not.toHaveBeenCalled();
  });

  it("stops offering a group row it cannot act on", async () => {
    const onSelectGroup = vi.fn();
    render(
      <ServerPickerPanel
        {...panelProps({ tab: "groups", onSelectGroup, busy: true })}
      />,
    );

    const row = screen.getByText("Group 1").closest("button")!;
    await userEvent.click(row);
    expect(onSelectGroup).not.toHaveBeenCalled();
  });

  it("disables Create so the refusal is visible rather than silent", async () => {
    // The caller throws on a second write. Leaving Create enabled turns that
    // into a button that does nothing and says nothing.
    const deriveName = () => "New group";
    const { rerender } = render(
      <ServerPickerPanel {...panelProps({ tab: "groups", deriveName })} />,
    );
    await userEvent.click(screen.getByRole("button", { name: /new group/i }));
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Excalidraw (App)" }),
    );
    expect(screen.getByRole("button", { name: /^Create$/ })).toBeEnabled();

    rerender(
      <ServerPickerPanel
        {...panelProps({ tab: "groups", deriveName, busy: true })}
      />,
    );
    expect(screen.getByRole("button", { name: /^Create$/ })).toBeDisabled();
  });
});

describe("ServerPickerPanel — an unanswered catalog", () => {
  it("says it is loading rather than claiming the project is empty", () => {
    // Carried over from the fix to the picker this replaces: `undefined` from
    // the catalog query means UNKNOWN, and unknown is not zero.
    render(
      <ServerPickerPanel
        {...panelProps({ servers: [], catalogKnown: false })}
      />,
    );
    expect(screen.queryByText("No servers in this project yet.")).toBeNull();
    expect(screen.getByText("Loading servers…")).toBeInTheDocument();
  });

  it("states the project is empty once the catalog has answered", () => {
    render(
      <ServerPickerPanel
        {...panelProps({ servers: [], catalogKnown: true })}
      />,
    );
    expect(
      screen.getByText("No servers in this project yet."),
    ).toBeInTheDocument();
  });

  it("offers Add server only when the caller can send the user somewhere", async () => {
    const onAddServer = vi.fn();
    render(
      <ServerPickerPanel
        {...panelProps({ servers: [], catalogKnown: true, onAddServer })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(onAddServer).toHaveBeenCalledTimes(1);
  });

  it("does not invent an Add server control the caller never gave it", () => {
    render(
      <ServerPickerPanel
        {...panelProps({ servers: [], catalogKnown: true })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Add server" })).toBeNull();
  });

  it("does not offer Add server while the catalog is still unknown", () => {
    render(
      <ServerPickerPanel
        {...panelProps({
          servers: [],
          catalogKnown: false,
          onAddServer: vi.fn(),
        })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Add server" })).toBeNull();
  });

  it("offers Add server on the groups tab only when the project has no servers", async () => {
    const onAddServer = vi.fn();
    render(
      <ServerPickerPanel
        {...panelProps({
          tab: "groups",
          servers: [],
          groups: [],
          catalogKnown: true,
          onAddServer,
        })}
      />,
    );
    expect(screen.queryByText(/Create new group/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(onAddServer).toHaveBeenCalledTimes(1);
  });

  it("does not offer Add server on the groups tab when servers already exist", () => {
    render(
      <ServerPickerPanel
        {...panelProps({ tab: "groups", groups: [], onAddServer: vi.fn() })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Add server" })).toBeNull();
    expect(
      screen.getByRole("button", { name: /Create new group/ }),
    ).toBeInTheDocument();
  });
});

/**
 * The slot between the tabs and their content. WHAT goes in it is the
 * caller's — BB-234's warning is a product rule about agents, and this
 * package ships primitives — but WHERE it sits is this panel's contract: a
 * place no tab and no form can drop.
 */
describe("ServerPickerPanel — the notice slot", () => {
  const NOTICE = <span data-testid="notice">heed this</span>;

  it("sits between the tab strip and the first row, inside neither", () => {
    render(<ServerPickerPanel {...panelProps({ notice: NOTICE })} />);

    const notice = screen.getByTestId("notice");
    const tabs = screen.getByRole("tablist");
    // Containment, not just order: `& FOLLOWING` is set for a node CONTAINED
    // BY the tablist too, where this `grid-cols-2` strip would paint it as a
    // third tab cell — so the order assertions alone allow the one placement
    // that breaks it.
    expect(tabs.contains(notice)).toBe(false);
    expect(
      tabs.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      notice.compareDocumentPosition(screen.getByText("Excalidraw (App)")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("stays above the list on the groups tab", () => {
    render(
      <ServerPickerPanel {...panelProps({ notice: NOTICE, tab: "groups" })} />,
    );

    const notice = screen.getByTestId("notice");
    expect(
      notice.compareDocumentPosition(screen.getByText("Group 1")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("survives the create form replacing the group list", async () => {
    render(
      <ServerPickerPanel {...panelProps({ notice: NOTICE, tab: "groups" })} />,
    );

    await openForm();

    expect(screen.queryByText("Group 1")).not.toBeInTheDocument();
    expect(screen.getByTestId("notice")).toBeInTheDocument();
  });

  it("survives a project with nothing to pick yet", () => {
    // The first-run path: one create away from pointing something somewhere.
    render(
      <ServerPickerPanel
        {...panelProps({ notice: NOTICE, servers: [], groups: [] })}
      />,
    );

    expect(screen.getByTestId("notice")).toBeInTheDocument();
  });

  it("renders nothing there for a caller that supplies none", () => {
    render(<ServerPickerPanel {...panelProps()} />);

    expect(screen.queryByTestId("notice")).toBeNull();
  });
});

describe("ServerPickerPanel — a project with no groups yet", () => {
  it("says so rather than leaving the tab blank", () => {
    // With no groups and an empty catalog, `Create new group…` is disabled
    // too, so without this the tab is one greyed button and no explanation.
    render(
      <ServerPickerPanel {...panelProps({ tab: "groups", groups: [] })} />,
    );

    expect(
      screen.getByText("No server groups yet — create one below."),
    ).toBeVisible();
  });

  it("claims nothing while the list is still unknown", () => {
    render(
      <ServerPickerPanel
        {...panelProps({ tab: "groups", groups: [], busy: true })}
      />,
    );

    expect(screen.queryByText(/No server groups yet/)).toBeNull();
  });
});

describe("ServerPickerPanel — the create form from the keyboard", () => {
  it("creates on Enter from the name field", async () => {
    const onCreateGroup = vi.fn().mockResolvedValue(undefined);
    render(
      <ServerPickerPanel {...panelProps({ tab: "groups", onCreateGroup })} />,
    );
    await openForm();
    await userEvent.click(screen.getByLabelText("Excalidraw (App)"));

    await userEvent.type(screen.getByLabelText("Group name"), "pair{Enter}");

    expect(onCreateGroup).toHaveBeenCalledWith("pair", ["srv_1"]);
  });

  it("does not submit a draft Create would refuse", async () => {
    const onCreateGroup = vi.fn();
    render(
      <ServerPickerPanel {...panelProps({ tab: "groups", onCreateGroup })} />,
    );
    await openForm();

    // A name and no servers: the same state the button is disabled for.
    await userEvent.type(screen.getByLabelText("Group name"), "pair{Enter}");

    expect(onCreateGroup).not.toHaveBeenCalled();
  });
});

describe("ServerPickerServerList & ServerPickerPanel — search", () => {
  it("filters servers by query, shows empty state, and clears search", async () => {
    const user = userEvent.setup();
    const onSelectServer = vi.fn();
    render(
      <ServerPickerServerList
        servers={[
          {
            id: "srv_1",
            name: "Excalidraw",
            status: { label: "Connected", indicatorClassName: "bg-success" },
          },
          {
            id: "srv_2",
            name: "Asana",
            status: { label: "Disconnected", indicatorClassName: "bg-muted" },
          },
        ]}
        onSelectServer={onSelectServer}
      />,
    );

    const search = screen.getByRole("searchbox", { name: "Search servers…" });
    await user.type(search, "asa");
    expect(screen.queryByText("Excalidraw")).toBeNull();
    expect(screen.getByText("Asana")).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "missing");
    expect(screen.getByText("No servers match your search.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("Excalidraw")).toBeInTheDocument();
    expect(screen.getByText("Asana")).toBeInTheDocument();
  });

  it("omits search when searchable is false", () => {
    render(
      <ServerPickerServerList
        servers={[
          {
            id: "srv_1",
            name: "Excalidraw",
            status: { label: "Connected", indicatorClassName: "bg-success" },
          },
        ]}
        searchable={false}
        onSelectServer={vi.fn()}
      />,
    );

    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("filters groups by group or member server name and filters the create-group checklist", async () => {
    const user = userEvent.setup();
    const onCreateGroup = vi.fn().mockResolvedValue(undefined);
    render(
      <ServerPickerPanel
        {...panelProps({
          tab: "groups",
          groups: [
            { id: "g_1", name: "Design", serverNames: ["Excalidraw"] },
            { id: "g_2", name: "Ops", serverNames: ["Asana"] },
          ],
          onCreateGroup,
        })}
      />,
    );

    const groupSearch = screen.getByRole("searchbox", {
      name: "Search groups…",
    });
    await user.type(groupSearch, "asana");
    expect(screen.queryByText("Design")).toBeNull();
    expect(screen.getByText("Ops")).toBeInTheDocument();

    await user.click(screen.getByText("Create new group…"));
    const checklistSearch = screen.getByRole("searchbox", {
      name: "Search servers…",
    });
    await user.type(checklistSearch, "excal");
    await user.click(screen.getByLabelText("Excalidraw (App)"));

    // Filtering to another server keeps the earlier pick counted and submitted.
    await user.clear(checklistSearch);
    await user.type(checklistSearch, "asana");
    expect(screen.getByText("Servers (1 picked)")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Group name"), "picked{Enter}");
    expect(onCreateGroup).toHaveBeenCalledWith("picked", ["srv_1"]);
  });
});
