import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import type { HostComparisonSubject } from "@/lib/host-config-field-schema";
import { HostConfigComparisonMatrix } from "../host-config-comparison-matrix";

function makeConfig(overrides: Partial<HostConfigDtoV2> = {}): HostConfigDtoV2 {
  return {
    id: "hc_test",
    schemaVersion: 2,
    hostStyle: "mcpjam",
    modelId: "claude-sonnet-4-6",
    systemPrompt: "You are a helpful assistant.",
    temperature: 0.2,
    requireToolApproval: false,
    respectToolVisibility: true,
    serverIds: [],
    optionalServerIds: [],
    connectionDefaults: { headers: {}, requestTimeout: 60_000 },
    clientCapabilities: {},
    hostContext: {},
    ...overrides,
  } as HostConfigDtoV2;
}

function makeSubject(
  hostId: string,
  hostName: string,
  overrides: Partial<HostConfigDtoV2> = {},
  configHashShort?: string,
  verifiedAt?: number,
): HostComparisonSubject {
  return {
    hostId,
    hostName,
    hostStyle: overrides.hostStyle ?? "mcpjam",
    configHashShort: configHashShort ?? hostId.slice(-6),
    verifiedAt,
    config: makeConfig(overrides),
  };
}

describe("HostConfigComparisonMatrix", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the empty-state hint when no subjects are passed", () => {
    render(<HostConfigComparisonMatrix subjects={[]} />);
    expect(screen.getByText(/No clients to compare/i)).toBeInTheDocument();
  });

  it("uses fixed columns on mobile so long field labels cannot hide client values", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_claude", "Claude"),
          makeSubject("h_chatgpt", "ChatGPT"),
        ]}
        mobileOptimized
      />,
    );
    expect(screen.getByRole("table")).toHaveClass("table-fixed", "min-w-full");
    expect(screen.getByRole("table")).toHaveStyle({ width: "404px" });
  });

  it("allows stale verification labels to wrap inside mobile columns", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-08T00:00:00.001Z"));
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("preset:cline", "Cline", {}, "cline", Date.UTC(2026, 6, 8)),
        ]}
        verifyBaseUrl="https://app.mcpjam.com"
        mobileOptimized
      />,
    );

    const label = screen.getByText("Last checked over 30 days ago");
    expect(label).toHaveClass("whitespace-normal");
    expect(label).not.toHaveClass("whitespace-nowrap");
    expect(label.closest("td")).toHaveClass("min-w-0");
    expect(label.closest("td")).not.toHaveClass("min-w-[220px]");
  });

  it("renders the three section bands in the canonical order", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[makeSubject("h_a3f9d2_claude", "Claude Code")]}
      />,
    );
    const sections = screen
      .getAllByRole("columnheader", { hidden: true })
      .map((el) => el.textContent ?? "")
      .filter((text) => /^Agent|^MCP Protocol|^Apps/.test(text.trim()));
    // The first three matching headers should be MCP Protocol → Agent → Apps.
    expect(sections.length).toBeGreaterThanOrEqual(3);
    expect(sections[0]).toMatch(/^MCP Protocol/);
    expect(sections[1]).toMatch(/^Agent/);
    expect(sections[2]).toMatch(/^Apps/);
  });

  it("renders a column header per subject with host name", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_claude_001", "Claude Code", {}, "a3f9d2"),
          makeSubject(
            "h_cursor_002",
            "Cursor",
            { hostStyle: "cursor" },
            "1b8e44",
          ),
        ]}
      />,
    );
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
    expect(screen.getByText("Cursor")).toBeInTheDocument();
  });

  it("links preset columns to the host verifier with the Agent tab selected", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[makeSubject("preset:mcpjam", "MCPJam")]}
        verifyBaseUrl="https://app.mcpjam.com"
      />,
    );

    expect(
      screen.getByRole("link", {
        name: "Verify MCPJam against your server",
      }),
    ).toHaveAttribute(
      "href",
      "https://app.mcpjam.com/hosts?template=mcpjam&hostTab=agent",
    );
  });

  it("does not link public reference-only gated hosts to host creation", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("preset:claude-code", "Claude Code"),
          makeSubject("preset:codex", "Codex"),
          makeSubject("preset:claude", "Claude"),
        ]}
        verifyBaseUrl="https://app.mcpjam.com"
        disabledVerifyTemplateIds={new Set(["claude-code", "codex"])}
      />,
    );

    expect(
      screen.queryByRole("link", {
        name: "Verify Claude Code against your server",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Verify Codex against your server" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Verify Claude against your server" }),
    ).toHaveAttribute(
      "href",
      "https://app.mcpjam.com/hosts?template=claude&hostTab=agent",
    );
  });

  it("shows per-host verified dates only in public caniuse mode", () => {
    const subject = makeSubject(
      "preset:claude",
      "Claude",
      { hostStyle: "claude" },
      "claude",
      Date.UTC(2026, 6, 8),
    );

    // Freeze the clock 2 days after the verified date so it stays inside the
    // 30-day "recent" window. Without this the test is a time bomb: it passed
    // when written in mid-July 2026, then broke once real time crossed 30 days
    // past the hardcoded date and the row flipped to "Last checked over 30 days
    // ago". Mirrors the frozen-clock setup in the sibling test below.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-10T00:00:00.000Z"));

    const { rerender } = render(
      <HostConfigComparisonMatrix subjects={[subject]} />,
    );
    expect(screen.queryByText("Verified at")).not.toBeInTheDocument();

    rerender(
      <HostConfigComparisonMatrix
        subjects={[subject]}
        verifyBaseUrl="https://app.mcpjam.com"
      />,
    );

    expect(screen.getByText("Verified at")).toBeInTheDocument();
    expect(screen.getByText("2026-07-08")).toBeInTheDocument();

    rerender(
      <HostConfigComparisonMatrix
        subjects={[subject]}
        verifyBaseUrl="https://app.mcpjam.com"
        summaryColumn={{ label: "Client adoption", render: () => null }}
      />,
    );

    expect(screen.queryByText("Verified at")).not.toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Claude/ })).toHaveTextContent(
      "Verified on 2026-07-08",
    );
  });

  it("flags caniuse hosts checked over 30 days ago", () => {
    const subject = makeSubject(
      "preset:claude",
      "Claude",
      { hostStyle: "claude" },
      "claude",
      Date.UTC(2026, 6, 8),
    );

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-10T00:00:00.000Z"));

    const { rerender } = render(
      <HostConfigComparisonMatrix
        subjects={[subject]}
        verifyBaseUrl="https://app.mcpjam.com"
      />,
    );

    expect(
      screen.queryByText("Last checked over 30 days ago"),
    ).not.toBeInTheDocument();

    vi.setSystemTime(new Date("2026-08-08T00:00:00.001Z"));
    rerender(
      <HostConfigComparisonMatrix
        subjects={[subject]}
        verifyBaseUrl="https://app.mcpjam.com"
      />,
    );

    expect(
      screen.getByText("Last checked over 30 days ago"),
    ).toBeInTheDocument();
    expect(screen.queryByText("2026-07-08")).not.toBeInTheDocument();
    // The exact date stays reachable on hover, same as the client header.
    expect(screen.getByText("Last checked over 30 days ago")).toHaveAttribute(
      "title",
      "Last checked 2026-07-08",
    );
  });

  it("uses the dark Goose logo in dark theme column headers", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_goose_001", "Goose", { hostStyle: "goose" }, "goose1"),
        ]}
        themeMode="dark"
      />,
    );

    const header = screen.getByText("Goose").closest("th");
    const logo = header?.querySelector("img");
    expect(logo?.getAttribute("src")).toContain("goose_logo_dark");
  });

  it("paints the diverge gutter on rows whose value differs across hosts", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_a", "A", { temperature: 0.2 }),
          makeSubject("h_b", "B", { temperature: 0.7 }),
        ]}
      />,
    );
    expect(
      screen.getByTestId("diverge-gutter-temperature"),
    ).toBeInTheDocument();
  });

  it("omits the diverge gutter on rows that agree", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[makeSubject("h_a", "A"), makeSubject("h_b", "B")]}
      />,
    );
    expect(
      screen.queryByTestId("diverge-gutter-temperature"),
    ).not.toBeInTheDocument();
  });

  it("hides non-diverging rows when divergingOnly is set", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_a", "A", { temperature: 0.2 }),
          makeSubject("h_b", "B", { temperature: 0.7 }),
        ]}
        divergingOnly
      />,
    );
    // temperature differs → still visible
    expect(
      screen.getByTestId("diverge-gutter-temperature"),
    ).toBeInTheDocument();
    // modelId is identical across both → row hidden
    expect(screen.queryByText("modelId")).not.toBeInTheDocument();
  });

  it("renders boolean values as Yes/No support chips", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_a", "A", { requireToolApproval: true }),
          makeSubject("h_b", "B", { requireToolApproval: false }),
        ]}
      />,
    );
    expect(screen.getAllByText("Yes").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("No").length).toBeGreaterThanOrEqual(1);
  });

  it("renders progressiveToolDiscovery=undefined as Auto (tri-state)", () => {
    render(<HostConfigComparisonMatrix subjects={[makeSubject("h_a", "A")]} />);
    expect(screen.getAllByText("Auto").length).toBeGreaterThanOrEqual(1);
  });

  it("renders client capabilities as Supported / Not supported chips", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_a", "A", { clientCapabilities: { sampling: {} } }),
        ]}
      />,
    );
    // sampling present → Supported
    expect(screen.getAllByText("Supported").length).toBeGreaterThanOrEqual(1);
    // roots/elicitation/experimental absent → Not supported
    expect(screen.getAllByText("Not supported").length).toBeGreaterThanOrEqual(
      1,
    );
  });

  it("shows catalog-only Skills support as partial with a caveat", async () => {
    const subject = makeSubject("h_a", "A");
    render(
      <HostConfigComparisonMatrix
        subjects={[
          {
            ...subject,
            config: { ...subject.config, mcpSkillsInteractiveSince: "2.1.331" },
          },
        ]}
      />,
    );
    const skillsRow = screen.getByRole("row", { name: /Skills over MCP/ });
    const chip = within(skillsRow).getByText("Partial");
    expect(chip).toHaveAttribute("data-support-level", "partial");
    await userEvent.hover(
      within(skillsRow).getByRole("button", { name: "Capability details" }),
    );
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent(
      "Beta in interactive terminal sessions on v2.1.331 and later with supported models.",
    );
    expect(tooltip).not.toHaveTextContent("interactiveSince");
  });

  it("shows a per-row coverage stat for capability rows", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_a", "A", { clientCapabilities: { sampling: {} } }),
          makeSubject("h_b", "B", { clientCapabilities: {} }),
        ]}
      />,
    );
    // sampling supported by 1 of 2 hosts
    expect(
      screen.getByTestId("coverage-capabilities.sampling"),
    ).toHaveTextContent("1/2");
    // scalar rows get no coverage stat
    expect(screen.queryByTestId("coverage-modelId")).not.toBeInTheDocument();
  });

  it("explodes the apps capability surface into per-dimension rows", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[makeSubject("h_a", "A", { hostStyle: "claude" })]}
      />,
    );
    // Effective MCP Apps + OpenAI shim dimensions render as their own rows…
    expect(screen.getByText("openLinks")).toBeInTheDocument();
    expect(screen.getByText("serverTools")).toBeInTheDocument();
    expect(screen.getByText("callTool")).toBeInTheDocument();
    expect(screen.getByText("camera")).toBeInTheDocument();
    // …and the old opaque override rows are gone.
    expect(screen.queryByText("Spec-bridge overrides")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Permissions allow-list"),
    ).not.toBeInTheDocument();
  });

  it("filters rows live by search query", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[makeSubject("h_a", "A")]}
        searchQuery="temperature"
      />,
    );
    expect(screen.getByText("Temperature")).toBeInTheDocument();
    expect(screen.queryByText("Model")).not.toBeInTheDocument();
  });

  it("shows an empty state when nothing matches the search", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[makeSubject("h_a", "A")]}
        searchQuery="zzz-no-such-field"
      />,
    );
    expect(screen.getByText(/No fields match/i)).toBeInTheDocument();
  });

  it("filters to rows missing support when supportFilter=missing", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_a", "A", { clientCapabilities: { sampling: {} } }),
          makeSubject("h_b", "B", { clientCapabilities: { sampling: {} } }),
        ]}
        supportFilter="missing"
      />,
    );
    // sampling supported by all → hidden
    expect(screen.queryByText("Sampling")).not.toBeInTheDocument();
    // roots not advertised by either → still shown
    expect(screen.getByText("Roots")).toBeInTheDocument();
    // scalar rows are hidden under a capability filter
    expect(screen.queryByText("Model")).not.toBeInTheDocument();
  });

  it("filters columns instead of rows for searched support filters", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_supported", "Supported Host", {
            clientCapabilities: { sampling: {} },
          }),
          makeSubject("h_missing_a", "Missing A", { clientCapabilities: {} }),
          makeSubject("h_missing_b", "Missing B", { clientCapabilities: {} }),
        ]}
        searchQuery="sampling"
        supportFilter="missing"
      />,
    );

    expect(screen.getByText("Sampling")).toBeInTheDocument();
    expect(screen.queryByText("Supported Host")).not.toBeInTheDocument();
    expect(screen.getByText("Missing A")).toBeInTheDocument();
    expect(screen.getByText("Missing B")).toBeInTheDocument();
    expect(
      screen.getByTestId("coverage-capabilities.sampling"),
    ).toHaveTextContent("1/3");
  });

  it("shows supported columns for searched support filters", () => {
    render(
      <HostConfigComparisonMatrix
        subjects={[
          makeSubject("h_supported", "Supported Host", {
            clientCapabilities: { sampling: {} },
          }),
          makeSubject("h_missing", "Missing Host", { clientCapabilities: {} }),
        ]}
        searchQuery="sampling"
        supportFilter="supported"
      />,
    );

    expect(screen.getByText("Supported Host")).toBeInTheDocument();
    expect(screen.queryByText("Missing Host")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("coverage-capabilities.sampling"),
    ).toHaveTextContent("1/2");
  });

  it("renders column remove buttons when onRemoveHost is provided", async () => {
    const user = userEvent.setup();
    const onRemoveHost = vi.fn();

    render(
      <HostConfigComparisonMatrix
        subjects={[makeSubject("h_a", "A"), makeSubject("h_b", "B")]}
        onRemoveHost={onRemoveHost}
      />,
    );

    await user.click(screen.getByTestId("host-compare-remove-h_b"));
    expect(onRemoveHost).toHaveBeenCalledWith("h_b");
  });
});
