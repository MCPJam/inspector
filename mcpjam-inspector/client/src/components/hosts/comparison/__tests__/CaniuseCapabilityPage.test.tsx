import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { readSurfaceSnapshot } from "@/lib/webmcp/surface-snapshot-registry";
import { CaniuseCapabilityPage } from "../CaniuseCapabilityPage";
import { caniuseComparePath } from "../CaniuseSite";

vi.mock("@/lib/host-compat/use-host-catalog", async () => {
  const { bundledHostCompatCatalog } = await import("@mcpjam/sdk/host-compat");
  return { useHostCatalog: () => ({ catalog: bundledHostCompatCatalog() }) };
});

vi.mock("../caniuse-report-card", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../caniuse-report-card")>()),
  drawCaniuseReportCard: vi.fn().mockResolvedValue(undefined),
}));

function RoutedCapability() {
  return <CaniuseCapabilityPage capabilitySlug={useParams().slug} />;
}

function renderCapability(slug: string, search = "") {
  return render(
    <MemoryRouter initialEntries={[`/capabilities/${slug}${search}`]}>
      <CaniuseCapabilityPage capabilitySlug={slug} />
    </MemoryRouter>,
  );
}

describe("CaniuseCapabilityPage", () => {
  it("includes observed clients before untested clients in the bounded agent snapshot", async () => {
    renderCapability("model-visibility-for-content");
    expect(await readSurfaceSnapshot("host-compare")).toMatchObject({
      ok: true,
      data: {
        hosts: expect.arrayContaining([
          expect.objectContaining({
            host: expect.stringMatching(/^Codex( Web)?$/),
            support: "observed",
            label: expect.stringMatching(/Direct · Captured.*\nCode \(full value\) · Captured/),
          }),
          expect.objectContaining({ host: "Grokbot", support: "observed" }),
          expect.objectContaining({
            host: "Pi",
            support: "observed",
            label: expect.stringMatching(/Direct · Captured.*\nCode \(full value\) · Captured/),
          }),
          expect.objectContaining({ support: "untested", label: "Untested" }),
        ]),
      },
    });
  });

  it("shows untested context delivery alongside the original acceptance link", () => {
    renderCapability("mcp-apps-context-delivery");
    expect(screen.getByRole("heading", { name: "ui/update-model-context (host → model)" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Not yet tested" })).toBeVisible();
    const nav = within(screen.getByRole("navigation", { name: "Browse capabilities" }));
    expect(nav.getByRole("link", { name: "ui/update-model-context (widget → host)" }))
      .toHaveAttribute("href", "/capabilities/mcp-apps-update-model-context");
  });

  it("groups frame nesting observations for widget clients without offering emulation", () => {
    renderCapability("double-iframed");
    for (const [name, count] of [["Yes", 16], ["No", 3], ["No result", 2]] as const) {
      const group = screen.getByRole("region", { name });
      expect(within(group).getAllByRole("listitem")).toHaveLength(count);
    }
    expect(screen.queryByRole("link", { name: "Test this capability" })).toBeNull();
  });

  it("shows the Client map and catalog dates on old reference links", () => {
    renderCapability("sampling", "?view=reference");
    expect(screen.getByRole("heading", { name: "Sampling" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Client map" })).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("link", { name: "Test this capability" })).toHaveAttribute(
      "href",
      "https://app.mcpjam.com/playground",
    );
    expect(
      screen.getAllByLabelText(/Last checked \d{4}-\d{2}-\d{2}/).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Compare" })).toHaveAttribute(
      "href",
      "/compare",
    );
  });

  it("lists one Skills over MCP and one Events entry, none of them advertised", () => {
    renderCapability("mcp-events");
    const nav = within(screen.getByRole("navigation", { name: "Browse capabilities" }));
    expect(nav.getAllByRole("link", { name: "Skills over MCP" })).toHaveLength(1);
    expect(nav.getAllByRole("link", { name: "Events" })).toHaveLength(1);
    expect(nav.queryByText(/advertised/i)).not.toBeInTheDocument();
    expect(nav.queryByText("Event delivery")).not.toBeInTheDocument();
  });

  it.each([
    ["event-delivery", "/capabilities/mcp-events", "Events"],
    ["skills-extension", "/capabilities/skills-over-mcp", "Skills over MCP"],
  ])("sends the old %s link to %s", async (slug, path, title) => {
    render(
      <MemoryRouter initialEntries={[`/capabilities/${slug}`]}>
        <Routes>
          <Route path="/capabilities/:slug" element={<RoutedCapability />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    const nav = within(screen.getByRole("navigation", { name: "Browse capabilities" }));
    expect(nav.getByRole("link", { name: title })).toHaveAttribute("href", path);
    expect(nav.getByRole("link", { name: title })).toHaveAttribute("aria-current", "page");
  });

  it("filters the sidebar and exposes matches from collapsed groups", () => {
    renderCapability("mcp-events");
    const nav = within(screen.getByRole("navigation", { name: "Browse capabilities" }));
    const search = nav.getByRole("searchbox", { name: "Search capabilities" });
    expect(nav.getByRole("link", { name: "Events" })).toHaveAttribute("aria-current", "page");
    fireEvent.change(search, { target: { value: "Sampling" } });
    expect(nav.getByRole("link", { name: "Sampling" })).toHaveAttribute("href", "/capabilities/sampling");
    expect(nav.queryByText("Events")).not.toBeInTheDocument();
    const sampling = nav.getByRole("link", { name: "Sampling" });
    sampling.focus();
    fireEvent.click(sampling);
    expect(sampling).toHaveFocus();
    expect(search).toHaveValue("Sampling");
    fireEvent.click(nav.getByRole("button", { name: "Clear search" }));
    expect(nav.getByRole("link", { name: "Events" })).toHaveAttribute("aria-current", "page");
  });

  it("restores a mode from the URL, shares the same mode and prepares the PNG", async () => {
    renderCapability("supported-protocol-versions", "?slice=2026-07-28&view=reference");
    expect(screen.getByRole("button", { name: "2026-07-28" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("region", { name: "Client map" })).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(screen.getByRole("dialog")).toHaveClass("light");
    const download = await screen.findByRole("button", { name: "Download image" });
    await vi.waitFor(() => expect(download).toBeEnabled());

    const url = "https://caniuse.dev/capabilities/supported-protocol-versions?slice=2026-07-28";
    for (const name of ["Post to X", "Post to LinkedIn"]) {
      const href = screen.getByRole<HTMLAnchorElement>("link", { name }).href;
      expect(new URL(href).searchParams.get("url")).toBe(url);
    }
    const card = screen.getByRole("img", { name: /Protocol versions · 2026-07-28/ });
    expect(card).toBeVisible();
    expect(card).toHaveClass("dark", "caniuse-artwork");
    localStorage.removeItem("caniuse-theme");
  });

  it("uses the protocol version from a matrix link to scope the Client map", () => {
    renderCapability("supported-protocol-versions", "?slice=2026-07-28");
    expect(screen.getByRole("button", { name: "2026-07-28" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const supported = screen.getByRole("region", { name: "Supported", exact: true });
    const unsupported = screen.getByRole("region", { name: "Not supported" });
    expect(within(supported).getByRole("img", { name: /^Claude\./ })).toBeVisible();
    expect(within(unsupported).getByRole("img", { name: /^Cursor\./ })).toBeVisible();
  });

  it("identifies the standard protocol share as All versions", () => {
    renderCapability("supported-protocol-versions");
    fireEvent.click(screen.getByRole("button", { name: "Share" }));

    expect(screen.getByRole("img", { name: /Protocol versions · All versions/ })).toBeVisible();
    const x = screen.getByRole<HTMLAnchorElement>("link", { name: "Post to X" });
    expect(new URL(x.href).searchParams.get("url")).toBe("https://caniuse.dev/capabilities/supported-protocol-versions");
  });

  it.each([
    ["skills-over-mcp", "Skills over MCP"],
    ["mcp-events", "Events"],
    ["client-credentials", "Client Credentials"],
  ])("lists the %s extension with every client untested", (slug, title) => {
    renderCapability(slug);
    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    expect(
      screen.getByText("No published client results yet."),
    ).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "No result" })).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Not supported" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Probe runs" }),
    ).not.toBeInTheDocument();
  });

  it("shows GitHub Copilot Desktop in the supported Tasks group", () => {
    renderCapability("mcp-tasks");
    const group = screen.getByRole("region", { name: "Supported" });
    expect(within(group).getByRole("img", { name: /GitHub Copilot Desktop/ })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Probe runs" })).toBeNull();
  });

  it("shares an extension without results without implying a failed test", () => {
    renderCapability("client-credentials");
    expect(
      screen.getByText("No published client results yet."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Not supported" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const x = screen.getByRole<HTMLAnchorElement>("link", { name: "Post to X" });
    expect(new URL(x.href).searchParams.get("text")).toContain("No published client results yet");
    expect(screen.getByRole("img", { name: /No published client results yet/ })).toBeInTheDocument();
  });

  it("opens verification details on the first tap and dismisses them on the second", async () => {
    renderCapability("supported-protocol-versions", "?slice=2026-07-28");
    const tile = screen.getByRole("img", { name: /^ChatGPT\. Last checked/ });
    function tap(focus = false) {
      fireEvent.pointerDown(tile, { pointerType: "touch" });
      fireEvent.pointerUp(tile, { pointerType: "touch" });
      if (focus) fireEvent.focus(tile);
      fireEvent(
        tile,
        new PointerEvent("click", {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
        }),
      );
    }

    tap(true);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/Last checked/);
    tap();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("opens Capabilities on the first capability in the sidebar", () => {
    renderCapability("sampling");
    const browse = screen.getByRole("navigation", { name: "Browse capabilities" });
    const first = within(browse).getAllByRole("link")[0];
    expect(screen.getByRole("link", { name: "Capabilities" })).toHaveAttribute(
      "href",
      first.getAttribute("href"),
    );
  });

  it("links Compare to the caniuse.dev root", () => {
    expect(caniuseComparePath("caniuse.dev")).toBe("/");
    expect(caniuseComparePath("www.caniuse.dev")).toBe("/");
    expect(caniuseComparePath("app.mcpjam.com")).toBe("/compare");
  });

  it("retains navigation on a missing capability", () => {
    renderCapability("not-a-capability");
    expect(
      screen.getByRole("heading", { name: "Capability not found" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Compare" }),
    ).toHaveAttribute("href", "/compare");
  });
});
