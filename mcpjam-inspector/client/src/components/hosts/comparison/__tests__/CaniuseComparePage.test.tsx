import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Link, MemoryRouter, Route, Routes } from "react-router";
import { RouterProvider } from "react-router/dom";
import { describe, expect, it, vi } from "vitest";
import { AnnouncementQueueProvider, useAnnouncementSlot } from "@/components/announcement-slot";
import { CaniuseComparePage } from "../CaniuseComparePage";
import * as comparisonCard from "../caniuse-comparison-card";

const { captureSnapshot } = vi.hoisted(() => ({ captureSnapshot: vi.fn() }));
vi.mock("@/lib/webmcp/use-surface-agent-bridge", () => ({
  useSurfaceAgentBridge: ({ snapshot }: { snapshot: () => unknown }) => {
    captureSnapshot(snapshot());
  },
}));

vi.mock("@/lib/host-compat/use-host-catalog", async () => {
  const { bundledHostCompatCatalog } = await import("@mcpjam/sdk/host-compat");
  return { useHostCatalog: () => ({ catalog: bundledHostCompatCatalog() }) };
});

describe("CaniuseComparePage", () => {
  it("redraws the open comparison artwork when the system theme changes", async () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    const matchMedia = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) =>
      query === "(prefers-color-scheme: dark)" ? media : matchMedia(query),
    );
    const draw = vi.spyOn(comparisonCard, "drawCaniuseComparisonCard").mockResolvedValue(undefined);
    try {
      render(
        <MemoryRouter initialEntries={["/compare?q=Events"]}>
          <CaniuseComparePage />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Share comparison" }));
      const card = screen.getByRole("img", { name: /Compare MCP client capability support/ });
      const download = screen.getByRole("button", { name: "Download image" });
      await vi.waitFor(() => expect(download).toBeEnabled());
      expect(card).toHaveClass("light", "caniuse-artwork");
      expect(draw.mock.lastCall?.[5]).toBe("light");

      media.matches = true;
      act(() => { media.dispatchEvent(new Event("change")); });
      await vi.waitFor(() => expect(download).toBeEnabled());
      expect(card).toHaveClass("dark", "caniuse-artwork");
      expect(draw.mock.lastCall?.[5]).toBe("dark");
    } finally {
      draw.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("plays the intro only on the initial Compare load", () => {
    vi.useFakeTimers();
    try {
      function EarlierAnnouncement({ active }: { active: boolean }) {
        const { open } = useAnnouncementSlot(active);
        return open ? <p>Earlier announcement</p> : null;
      }
      function TestPage({ announcement }: { announcement: boolean }) {
        return (
          <AnnouncementQueueProvider>
            <EarlierAnnouncement active={announcement} />
            <MemoryRouter initialEntries={["/compare"]}>
              <Routes>
                <Route path="/compare" element={<CaniuseComparePage />} />
                <Route
                  path="/capabilities/:slug"
                  element={<Link to="/compare">Back to Compare</Link>}
                />
              </Routes>
            </MemoryRouter>
          </AnnouncementQueueProvider>
        );
      }
      const { rerender } = render(<TestPage announcement />);
      const matrixSearch = () =>
        screen.getByRole("combobox", { name: "Search capabilities" });
      expect(screen.getByText("Earlier announcement")).toBeVisible();
      expect(screen.queryByText("elicitation", { exact: true, selector: ".caniuse-prompt span" })).toBeNull();
      rerender(<TestPage announcement={false} />);
      expect(screen.getByText("elicitation", { exact: true, selector: ".caniuse-prompt span" })).toBeVisible();
      expect(matrixSearch()).toBeInTheDocument();
      const skip = screen.getByRole("button", { name: "Skip intro" });
      act(() => skip.focus());
      expect(skip).toHaveFocus();
      act(() => vi.advanceTimersByTime(1400));
      expect(screen.getByText("MCP Apps", { exact: true, selector: ".caniuse-prompt span" })).toBeVisible();
      fireEvent.focus(matrixSearch());
      expect(document.querySelector(".caniuse-intro")).toBeNull();
      expect(matrixSearch()).toBeVisible();
      fireEvent.click(screen.getByRole("link", { name: "Capabilities" }));
      fireEvent.click(screen.getByRole("link", { name: "Back to Compare" }));
      expect(matrixSearch()).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows evidence for selected presets independently of the capability matrix", async () => {
    render(<MemoryRouter initialEntries={["/compare?hosts=preset:chatgpt,preset:cursor"]}>
      <CaniuseComparePage />
    </MemoryRouter>);
    await userEvent.click(screen.getByText("Model visibility and output limits"));
    expect(await screen.findByRole("button", { name: "ChatGPT · structuredContent · Observed" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Cursor · Fallback behavior · JSON not observed" })).toBeVisible();
  });

  it.each(["ArrowRight", "Escape", "click"])("skips the intro with %s", async (action) => {
    vi.resetModules();
    const { CaniuseComparePage: FreshPage } = await import("../CaniuseComparePage");
    render(
      <MemoryRouter initialEntries={["/compare"]}>
        <FreshPage />
      </MemoryRouter>,
    );
    const skip = screen.getByRole("button", { name: "Skip intro" });
    expect(fireEvent.keyDown(window, { key: "ArrowRight", altKey: true })).toBe(true);
    expect(skip).toBeVisible();
    if (action === "click") fireEvent.click(skip);
    else expect(fireEvent.keyDown(window, { key: action })).toBe(false);
    expect(skip).not.toBeInTheDocument();
    expect(fireEvent.keyDown(window, { key: "ArrowRight" })).toBe(true);
  });

  it("fades the intro out after its last prompt", async () => {
    vi.resetModules();
    const { CaniuseComparePage: FreshPage } = await import("../CaniuseComparePage");
    vi.useFakeTimers();
    try {
      render(
        <MemoryRouter initialEntries={["/compare"]}>
          <FreshPage />
        </MemoryRouter>,
      );
      act(() => vi.advanceTimersByTime(1400));
      act(() => vi.advanceTimersByTime(1400));
      expect(screen.getByText("Events", { exact: true, selector: ".caniuse-prompt span" })).toBeVisible();
      expect(document.querySelector(".caniuse-intro[data-leaving]")).toBeNull();
      act(() => vi.advanceTimersByTime(1400));
      expect(document.querySelector(".caniuse-intro[data-leaving]")).toBeInTheDocument();
      expect(screen.getByText("Events", { exact: true, selector: ".caniuse-prompt span" })).toBeInTheDocument();
      fireEvent.animationEnd(document.querySelector(".caniuse-prompt")!);
      expect(document.querySelector(".caniuse-intro")).toBeInTheDocument();
      fireEvent.animationEnd(document.querySelector(".caniuse-intro")!);
      expect(document.querySelector(".caniuse-intro")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists one Skills over MCP and one Events row, none of them advertised", () => {
    render(
      <MemoryRouter initialEntries={["/compare"]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const matrix = within(screen.getByTestId("compare-matrix"));
    expect(matrix.getAllByText("Skills over MCP", { exact: true })).toHaveLength(1);
    expect(matrix.getAllByText("Events", { exact: true })).toHaveLength(1);
    expect(matrix.queryByText(/advertised/i)).not.toBeInTheDocument();
    expect(matrix.queryByText("Event delivery")).not.toBeInTheDocument();
  });

  it("stacks the selected clients and preserves adoption links on mobile", () => {
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(320);
    try {
      render(
        <MemoryRouter initialEntries={["/compare?capability=sampling"]}>
          <CaniuseComparePage />
        </MemoryRouter>,
      );
      const matrix = within(screen.getByTestId("compare-matrix"));
      const sampling = within(matrix.getByRole("article", { name: "Sampling" }));
      expect(matrix.queryByRole("table")).not.toBeInTheDocument();
      const rows = sampling.getAllByRole("listitem");
      expect(rows).toHaveLength(3);
      for (const [index, client] of ["Claude", "ChatGPT", "Cursor"].entries()) {
        expect(rows[index]).toHaveTextContent(client);
        expect(rows[index].querySelector("[data-support-level]")).toBeInTheDocument();
        expect(rows[index].querySelector("time")).toBeNull();
        const replace = screen.getByRole("button", { name: `Replace ${client}` });
        expect(replace).toHaveAccessibleDescription(/^Verified on \d{4}-\d{2}-\d{2}$/);
        const date = replace.querySelector("time");
        expect(date).toHaveAttribute("datetime", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
        expect(date?.querySelector(".whitespace-nowrap")).toHaveTextContent(
          /^\d{4}-\d{2}-\d{2}$/,
        );
      }
      expect(sampling.getByRole("link", { name: /^\d+%, \d+ of \d+ probed clients/ }))
        .toHaveAttribute("href", "/capabilities/sampling");
    } finally {
      width.mockRestore();
    }
  });

  it("shows the share URL when direct clipboard access is blocked", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new DOMException("Clipboard access denied", "NotAllowedError"),
    );
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    try {
      render(
        <MemoryRouter initialEntries={["/compare?q=Events"]}>
          <CaniuseComparePage />
        </MemoryRouter>,
      );
      await user.click(screen.getByRole("button", { name: "Copy comparison link" }));
      const link = await screen.findByRole("textbox", { name: "Shareable link" });
      expect(link).toHaveValue(writeText.mock.calls[0][0]);
      expect(debug).toHaveBeenCalledWith("Comparison link clipboard write failed");
    } finally {
      writeText.mockRestore();
      debug.mockRestore();
    }
  });

  it.each([
    ["?hosts=preset:claude-code&capability=mcp-events", "mcp-events", null],
    ["?hosts=preset:claude-code&q=Events", null, "Events"],
  ])("keeps %s when copying the comparison link", async (search, capability, q) => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    try {
      render(
        <MemoryRouter initialEntries={[`/compare${search}`]}>
          <CaniuseComparePage />
        </MemoryRouter>,
      );
      await user.click(screen.getByRole("button", { name: "Copy comparison link" }));
      const params = new URL(writeText.mock.calls[0][0]).searchParams;
      expect(params.get("capability")).toBe(capability);
      expect(params.get("q")).toBe(q);
    } finally {
      writeText.mockRestore();
    }
  });

  it("dismisses hero suggestions without clearing or selecting a capability", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/compare?q="]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const search = screen.getByRole("combobox", { name: "Type a capability" });
    await user.type(search, "Events");
    expect(search).toHaveFocus();
    expect(search).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
    await user.keyboard("{Escape}{Enter}");
    expect(search).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("option")).toBeNull();
    expect(search).toHaveValue("Events");
    await user.keyboard("{ArrowDown}");
    expect(search).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
  });

  it("keeps both search fields in sync between rapid keystrokes", () => {
    const router = createMemoryRouter(
      [{ path: "/compare", element: <CaniuseComparePage /> }],
      { initialEntries: ["/compare?hosts=preset:claude"] },
    );
    render(<RouterProvider router={router} />);
    const hero = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Type a capability",
    });
    const toolbar = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search capabilities",
    });

    act(() => {
      for (const character of "Events") {
        fireEvent.change(hero, { target: { value: hero.value + character } });
      }
      expect(toolbar).toHaveValue("Events");
    });

    expect(hero).toHaveValue("Events");
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get("q")).toBe("Events");
    expect(params.get("hosts")).toBe("preset:claude");
  });

  it("shows the first match when reopening scrolled suggestions from the keyboard", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/compare?q=resource"]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const search = screen.getByRole("combobox", { name: "Type a capability" });
    await user.click(search);
    const listbox = screen.getByRole("listbox");
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(1);
    await user.keyboard("{ArrowDown}");
    expect(search).toHaveAttribute("aria-activedescendant", options[1].id);
    listbox.scrollTop = 120;
    await user.keyboard("{Escape}");
    expect(search).not.toHaveAttribute("aria-activedescendant");
    await user.keyboard("{ArrowDown}");
    expect(search).toHaveAttribute("aria-activedescendant", options[0].id);
    expect(screen.getByRole("listbox").scrollTop).toBe(0);
  });

  it("clears the copy feedback timer when leaving the comparison", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <MemoryRouter initialEntries={["/compare?hosts=preset:claude-code"]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const schedule = vi.spyOn(window, "setTimeout");
    const cancel = vi.spyOn(window, "clearTimeout");
    try {
      const share = screen.getByRole("button", { name: "Copy comparison link" });
      await user.click(share);
      expect(await within(share).findByText("Link copied")).toBeInTheDocument();
      const index = schedule.mock.calls.findIndex(([, delay]) => delay === 2000);
      expect(index).toBeGreaterThanOrEqual(0);
      const timer = schedule.mock.results[index].value;
      expect(cancel).not.toHaveBeenCalledWith(timer);
      unmount();
      expect(cancel).toHaveBeenCalledWith(timer);
    } finally {
      schedule.mockRestore();
      cancel.mockRestore();
    }
  });

  it("copies the exact comparison on the first click and hides gated verification", async () => {
    const query = "toolResult.content.image";
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    render(
      <MemoryRouter initialEntries={[`/compare?hosts=preset:claude-code&q=${query}`]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link", { name: "Claude Code" })).toBeNull();
    const share = screen.getByRole("button", { name: "Copy comparison link" });
    const heading = screen.getByRole("heading", { name: "Capability matrix" });
    expect(heading.nextElementSibling).toBe(share);
    expect(share).toHaveTextContent(/^$/);
    await user.click(share);
    expect(await within(share).findByText("Link copied")).toHaveClass("sr-only");
    expect(screen.queryByRole("dialog")).toBeNull();
    const params = new URL(writeText.mock.calls[0][0]).searchParams;
    expect(params.get("q")).toBe(query);
    expect(params.get("hosts")).toBe("preset:claude-code");
    writeText.mockRestore();
  });

  it("opens a pinned comparison, keeps adoption stable when clients change, and allows removing the last client", () => {
    render(
      <MemoryRouter
        initialEntries={[
          "/compare?hosts=preset%3Aclaude%2Cpreset%3Acursor&capability=elicitation",
        ]}
      >
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const search = screen.getByRole("combobox", {
      name: "Search capabilities",
    });
    expect(search).toHaveValue("Elicitation");
    expect(screen.getByRole("link", { name: "By MCPJam" })).toHaveAttribute(
      "href",
      "https://www.mcpjam.com/",
    );
    expect(
      screen.getByRole("button", { name: "Replace Claude" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Replace Cursor" }),
    ).toBeInTheDocument();
    const adoption = () =>
      within(screen.getByRole("table"))
        .getAllByRole("link", { name: /^\d+%, \d+ of \d+ probed clients/ })
        .find(
          (link) => link.getAttribute("href") === "/capabilities/elicitation",
        );
    expect(adoption()).toBeInTheDocument();
    const original = adoption()?.textContent;
    fireEvent.click(screen.getByRole("button", { name: "Remove Claude" }));
    expect(adoption()).toHaveTextContent(original ?? "");
    fireEvent.click(screen.getByRole("button", { name: "Remove Cursor" }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add client" }),
    ).toBeInTheDocument();
  });

  it("distinguishes nested, direct and unknown frames in the matrix", () => {
    const url = "/compare?hosts=preset:goose,preset:codex,preset:mistral&q=Double%20iframed";
    render(
      <MemoryRouter initialEntries={[url]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const row = within(screen.getByRole("row", { name: /^Double iframed/ }));
    const [, goose, codex, mistral] = row.getAllByRole("cell");
    expect(goose).toHaveTextContent(/^Yes$/);
    expect(codex).toHaveTextContent(/^No$/);
    expect(mistral).toHaveTextContent("No result—");
    expect(row.getByText("16 Yes · 3 No")).toHaveAttribute("href", "/capabilities/double-iframed");
  });

  it("includes the displayed protocol date in the comparison snapshot", () => {
    render(
      <MemoryRouter initialEntries={["/compare?q=2026-07-28"]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const version = screen.getByRole("link", { name: "2026-07-28" });
    expect(version).toHaveAttribute(
      "href",
      "/capabilities/supported-protocol-versions?slice=2026-07-28",
    );
    const adoption = within(screen.getByRole("row", { name: /^2026-07-28/ })).getByRole("link", {
      name: /^\d+%, \d+ of \d+ probed clients/,
    });
    expect(adoption).toHaveTextContent(/\d+\/\d+/);
    expect(adoption).toHaveAttribute(
      "href",
      "/capabilities/supported-protocol-versions?slice=2026-07-28",
    );
    expect(captureSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({
        capabilityRows: expect.arrayContaining(["2026-07-28"]),
      }),
    );
  });

  it.each([
    ["?capability=mcp-apps-message", 1],
    ["?q=message", 2],
  ])("shows the matching matrix rows for %s", (search, atLeast) => {
    render(
      <MemoryRouter initialEntries={[`/compare${search}`]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const { capabilityRows } = captureSnapshot.mock.lastCall?.[0] as {
      capabilityRows: string[];
    };
    if (atLeast === 1) expect(capabilityRows).toEqual(["message"]);
    else expect(capabilityRows.length).toBeGreaterThanOrEqual(atLeast);
  });

  it("keeps a removed client out when the search changes in the same update", () => {
    render(
      <MemoryRouter initialEntries={["/compare?hosts=preset:claude,preset:cursor"]}>
        <CaniuseComparePage />
      </MemoryRouter>,
    );
    const search = screen.getByRole("combobox", { name: "Search capabilities" });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Remove Claude" }));
      fireEvent.change(search, { target: { value: "Events" } });
    });

    expect(search).toHaveValue("Events");
    expect(screen.queryByRole("button", { name: "Replace Claude" })).toBeNull();
    expect(screen.getByRole("button", { name: "Replace Cursor" })).toBeVisible();
  });
});
