/**
 * Shared mocks, factories and helpers for the ConformancePanel.*.test.tsx files.
 * Every one of those files imports this module first, so its vi.mock calls are
 * in place before the panel loads.
 */
import { expect, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  EventsConformanceResult,
  MCPConformanceResult,
  MCPAppsConformanceResult,
  MCPTasksConformanceResult,
  ConformanceResult as OAuthConformanceResult,
} from "@mcpjam/sdk";
import type { ServerWithName } from "@/hooks/use-app-state";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";
import { notApplicableSubtitle, SUITE_COPY } from "../conformance-ui";

const { enabledFlags, mode } = vi.hoisted(() => ({
  enabledFlags: new Set<string>(),
  mode: { hosted: false },
}));
export { enabledFlags, mode };

vi.mock("@/lib/apis/mode-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apis/mode-client")>()),
  isHostedMode: () => mode.hosted,
}));

vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) => enabledFlags.has(key),
}));

vi.mock("@mcpjam/sdk/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/sdk/browser")>()),
  EVENTS_RULE_CHECK_CATALOG: (await import("@/test/mocks/events-rule-checks"))
    .eventsRuleCatalog,
}));

// Home cards subscribe to each run for suite scores. These tests render
// the home without a Convex client, so the suite rows stay empty.
vi.mock("convex/react", () => ({
  useQuery: (_query: unknown, args: Record<string, unknown> | "skip") =>
    args !== "skip" && args.protocolVersion ? { page: [] } : undefined,
}));

// The answers box is a code editor, which jsdom cannot type in.
vi.mock("@/components/events/SubscribeForm", () => ({
  EventJsonEditor: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <textarea
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));
vi.mock("../PersistConformanceRun", () => ({ PersistConformanceRun: () => null }));

export const mockRunEvents = vi.fn();

vi.mock("@/lib/apis/mcp-events-api", () => ({
  loadEventsCatalog: vi.fn(async () => ({ events: [] })),
}));

export const mockRunProtocol = vi.fn();

export const mockRunApps = vi.fn();

export const mockRunTasks = vi.fn();

export const mockStartOAuth = vi.fn();

export const mockSubmitCode = vi.fn();

export const mockCompleteOAuth = vi.fn();

vi.mock("@/lib/apis/conformance-connection-api", () => ({
  checkConformanceConnection: vi.fn(
    async (_server: string, version: string) => ({
      status: "ready",
      protocolVersion: version === "auto" ? "2025-11-25" : version,
    }),
  ),
}));

vi.mock("@/lib/apis/mcp-conformance-api", () => ({
  cancelOAuthConformance: vi.fn(async () => ({ success: true })),
  runEventsConformanceApi: (...args: unknown[]) => mockRunEvents(...args),
  runProtocolConformance: (...args: unknown[]) => mockRunProtocol(...args),
  runAppsConformance: (...args: unknown[]) => mockRunApps(...args),
  runTasksConformance: (...args: unknown[]) => mockRunTasks(...args),
  startOAuthConformance: (...args: unknown[]) => mockStartOAuth(...args),
  submitOAuthConformanceCode: (...args: unknown[]) => mockSubmitCode(...args),
  completeOAuthConformance: (...args: unknown[]) => mockCompleteOAuth(...args),
}));

// Group scheduling and aggregation are covered by run-task-conformance-groups.test.ts.
// These panel tests supply the completed suite report.
vi.mock("@/hooks/run-task-conformance-groups", () => ({
  runTaskConformanceGroups: async (
    server: string,
    options: Record<string, unknown>,
    _isActive: () => boolean,
    remainingBudget: () => Record<string, unknown>,
  ) => (await mockRunTasks(server, { ...options, ...remainingBudget() })).result,
}));

// Step 2 lists a server's tools for the checks that must call one.
export const mockListTools = vi.fn(async () => ({ tools: [] as unknown[] }));

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: (...args: unknown[]) => mockListTools(...args),
}));

vi.mock("@/components/oauth/utils", () => ({
  deriveOAuthProfileFromServer: () => ({
    serverUrl: "https://test.com",
    clientId: "",
    clientSecret: "",
    scopes: "",
    customHeaders: [],
    protocolVersion: "2025-11-25",
    registrationStrategy: "cimd",
  }),
}));

/** A tool option: its name, then its safety badge. */
export const toolOption = (name: string, tag: string) =>
  new RegExp(`^${name}\\s*·\\s*${tag}$`);

export function createProtocolResult(
  overrides: Partial<MCPConformanceResult> = {},
): MCPConformanceResult {
  return {
    passed: true,
    serverUrl: "https://example.com/mcp",
    summary: "Protocol summary",
    durationMs: 5,
    checks: [],
    categorySummary: {
      core: { total: 0, passed: 0, failed: 0, skipped: 0 },
      protocol: { total: 0, passed: 0, failed: 0, skipped: 0 },
      tools: { total: 0, passed: 0, failed: 0, skipped: 0 },
      prompts: { total: 0, passed: 0, failed: 0, skipped: 0 },
      resources: { total: 0, passed: 0, failed: 0, skipped: 0 },
      security: { total: 0, passed: 0, failed: 0, skipped: 0 },
      transport: { total: 0, passed: 0, failed: 0, skipped: 0 },
    },
    ...overrides,
  };
}

export function createAppsResult(
  overrides: Partial<MCPAppsConformanceResult> = {},
): MCPAppsConformanceResult {
  return {
    passed: true,
    target: "https://example.com/mcp",
    summary: "Apps summary",
    durationMs: 5,
    checks: [],
    categorySummary: {
      tools: { total: 0, passed: 0, failed: 0, skipped: 0 },
      resources: { total: 0, passed: 0, failed: 0, skipped: 0 },
    },
    discovery: {
      toolCount: 0,
      uiToolCount: 0,
      listedResourceCount: 0,
      listedUiResourceCount: 0,
      checkedUiResourceCount: 0,
    },
    ...overrides,
  };
}

export function createTasksResult(
  overrides: Partial<MCPTasksConformanceResult> = {},
): MCPTasksConformanceResult {
  return {
    passed: true,
    target: "https://example.com/mcp",
    summary: "Tasks summary",
    durationMs: 5,
    checks: [],
    categorySummary: {
      dispatch: { total: 0, passed: 0, failed: 0, skipped: 0 },
      creation: { total: 0, passed: 0, failed: 0, skipped: 0 },
      lifecycle: { total: 0, passed: 0, failed: 0, skipped: 0 },
    },
    discovery: {
      protocolVersion: "2026-07-28",
      wire: "extension",
      toolCount: 1,
      taskCapableToolCount: 0,
    },
    ...overrides,
  };
}

export function createEventsResult(
  check: Partial<EventsConformanceResult["checks"][number]> = {},
  overrides: Partial<EventsConformanceResult> = {},
): EventsConformanceResult {
  return {
    profile: "draft@28ec35e",
    target: "https://example.com/mcp",
    outcome: "passed",
    passed: true,
    overrides: [],
    durationMs: 5,
    summary: { passed: 1, failed: 0, warned: 0, skipped: 0 },
    checks: [
      {
        id: "events-3",
        title: "Polls for an event",
        status: "passed",
        strength: "MUST",
        message: "Poll verified",
        durationMs: 1,
        ...check,
      },
    ],
    ...overrides,
  };
}

export function createOAuthResult(
  overrides: Partial<OAuthConformanceResult> = {},
): OAuthConformanceResult {
  return {
    passed: true,
    outcome: "passed",
    protocolVersion: "2025-11-25",
    registrationStrategy: "cimd",
    serverUrl: "https://example.com/mcp",
    summary: "OAuth summary",
    durationMs: 5,
    steps: [],
    ...overrides,
  };
}

export function setupSuccessfulRunMocks({
  protocol = createProtocolResult(),
  apps = createAppsResult(),
  oauth = createOAuthResult(),
}: {
  protocol?: MCPConformanceResult;
  apps?: MCPAppsConformanceResult;
  oauth?: OAuthConformanceResult;
} = {}) {
  mockRunProtocol.mockResolvedValue({ success: true, result: protocol });
  mockRunApps.mockResolvedValue({ success: true, result: apps });
  mockRunTasks.mockResolvedValue({
    success: true,
    result: createTasksResult(),
  });
  mockStartOAuth.mockResolvedValue({ phase: "complete", result: oauth });
}

export function clickRow(title: string) {
  const button = screen.getByText(title).closest("button");
  expect(button).not.toBeNull();
  fireEvent.click(button!);
}

/**
 * Before a run the header and the pre-run prompt both offer Run; either starts
 * it. With a server list, Run opens the setup steps first: continue through
 * both, unless step 1 cannot continue.
 */
export async function clickRun() {
  // After a run the run header offers "Run again" instead.
  fireEvent.click(screen.getAllByRole("button", { name: RUN_OR_AGAIN })[0]);
  const next = screen.queryByRole("button", { name: "Continue" });
  if (!next) return;
  if (screen.queryByText(/Finding a protocol version|Connecting with/))
    await waitFor(() => expect(next).toBeEnabled());
  if ((next as HTMLButtonElement).disabled) return;
  fireEvent.click(next);
  fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
}

export async function continueSetup() {
  const next = screen.getByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());
  fireEvent.click(next);
  // Counts that hang on the server's tools wait for the list to land.
  await waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
}

/** Starts a run and waits until no suite is still running. */
export async function runToCompletion() {
  await clickRun();
  // A run from the setup steps starts a tick later, on the run's own page.
  await screen.findByRole("button", {
    name: /^(Run again|Running\.\.\.|Connecting\.\.\.)$/,
  });
  await waitFor(() => {
    expect(screen.queryByText("RUNNING")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: RUN_OR_AGAIN })[0],
    ).toBeEnabled();
  });
}

export const RUN_OR_AGAIN = new RegExp(`^(${RUN_LABEL}|Run again)$`);

/** Step 1's server picker, named by its label and then its value. */
export const SERVER_FIELD =
  /^Choose the server you want to test for protocol conformance/;

/** A server's row in the open picker: its name, not its Connect. */
export function serverRow(name: string) {
  return within(screen.getByRole("dialog"))
    .getAllByRole("button", { name: new RegExp(`${name}$`) })
    .find((button) => !button.getAttribute("aria-label")?.startsWith("Connect"))!;
}

/** A suite's input badge: "optional" is set in its own element. */
export function inputBadge(text: string) {
  return (_: string, element: Element | null) =>
    element?.tagName === "SPAN" && element.textContent === text;
}

/** A suite's header row, found by its description (unique, unlike titles). */
export function suiteHeader(suite: keyof typeof SUITE_COPY) {
  // A suite that applied to nothing says so in place of its description.
  const button = (
    screen.queryByText(SUITE_COPY[suite].description) ??
    screen.getByText(notApplicableSubtitle(SUITE_COPY[suite].title))
  ).closest("button");
  expect(button).not.toBeNull();
  return button!;
}

/**
 * Collapsed content stays mounted so it can slide shut, marked `inert`
 * instead; "hidden" means inside an inert subtree, not absent.
 */
export function isCollapsed(element: HTMLElement) {
  return element.closest("[inert]") !== null;
}

export function createHttpServer(
  overrides: Partial<ServerWithName> = {},
): ServerWithName {
  return {
    name: "http-server",
    lastConnectionTime: new Date(),
    connectionStatus: "connected",
    enabled: true,
    retryCount: 0,
    config: {
      url: "https://example.com/mcp",
      timeout: 30000,
    },
    ...overrides,
  };
}

export const createRunListItem = (id: string) => ({
  _id: id,
  projectId: "proj_1",
  targetKind: "server",
  targetKey: `server:${id}`,
  serverId: id,
  source: "ui",
  verification: "mcpjam_verified" as const,
  status: "completed",
  outcome: "passed" as const,
  incompleteReason: null,
  score: 100,
  applicable: 3,
  passed: 3,
  failed: 0,
  couldNotRun: 0,
  requestedSuites: ["protocol"],
  protocolVersion: "2025-11-25",
  actorLabel: null,
  ciMetadata: null,
  createdAt: Date.UTC(2026, 9, 28, 12),
  completedAt: null,
  durationMs: null,
  sharingEnabled: false,
});

export function createStdioServer(
  overrides: Partial<ServerWithName> = {},
): ServerWithName {
  return {
    name: "stdio-server",
    lastConnectionTime: new Date(),
    connectionStatus: "connected",
    enabled: true,
    retryCount: 0,
    config: {
      command: "node",
      args: ["server.js"],
    },
    ...overrides,
  };
}

/**
 * jsdom checks every element against each style rule when getComputedStyle
 * runs, which Testing Library does for every role query. Its selector engine
 * keeps the elements an `:nth-child` rule looked at, and sonner's styles have
 * twelve such rules, so each test's DOM stayed in memory until the file ended.
 * No test here reads a toast's style.
 */
export function dropSonnerStyles() {
  for (const style of document.head.querySelectorAll("style")) {
    if (style.textContent?.includes("[data-sonner-toaster]")) style.remove();
  }
}

/** The reset every panel test file runs before each case. */
export function resetPanelTest() {
  vi.clearAllMocks();
  enabledFlags.clear();
  mode.hosted = false;
  // These tests cover the update check and its answers; one below turns it off.
  enabledFlags.add("conformance-tasks-update-check");
  window.localStorage.clear();
  window.sessionStorage.clear();
  dropSonnerStyles();
}

/** The server tools listed for the "tools the checks may call" cases. */
export function mockToolList() {
  mockListTools.mockResolvedValue({
    tools: [
      { name: "delete_row", annotations: { destructiveHint: true } },
      {
        name: "echo",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: { message: { type: "string", "x-mcp-header": "Message" } },
        },
      },
      {
        name: "weather",
        annotations: { readOnlyHint: true },
        outputSchema: {
          type: "object",
          properties: { temperature: { type: "number" } },
        },
      },
    ],
  });
}

    /** Setup on 2026-07-28, where the checks that call a tool run. */
    export async function toStep2(pin = "2026-07-28", catalogVersion = pin) {
      const user = userEvent.setup();
      const alpha = createHttpServer({ name: "alpha", initializationInfo: catalogVersion === "auto" ? undefined : { protocolVersion: catalogVersion } });
      render(
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          onSelectServer={vi.fn()}
        />,
      );
      fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
      if (pin !== "auto") {
        await user.click(
          screen.getByRole("combobox", { name: "Select protocol version" }),
        );
        await user.click(screen.getByRole("option", { name: pin }));
      }
      await continueSetup();
    }

    export const NAME_HEADER_TOOL = "Tool to call without the Mcp-Name header";

    export const NAME_HEADER_CHECK = "Missing Mcp-Name Header Answers 400";

    /** The field a tool dropdown sits in, with its arguments and level. */
    export const fieldOf = (combobox: HTMLElement) =>
      within(combobox.parentElement as HTMLElement);

    /** Setup to step 2 with the Protocol suite open. */
    export async function openProtocolChecks() {
      await toStep2();
      fireEvent.click(
        screen.getByRole("button", { name: /^Protocol.*checks selected$/ }),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: "Tool that emits logs" }),
        ).toBeEnabled(),
      );
    }
