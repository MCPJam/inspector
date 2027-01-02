// The run page: the browser harness page that evals and swarms show the
// model under test. It is mounted the way `McpAppBrowserHarness` mounts it
// (server/utils/mcp-app-browser-harness.ts): the same host document, bundles,
// App document and page calls, fed a fixture conversation, one App and one
// pending approval.
import type { BrowserContext, Page } from "@playwright/test";
import {
  HARNESS_CLIENT_CONTROL_BUNDLE,
  HARNESS_CLIENT_CONTROL_CSS,
  HARNESS_PAGE_BUNDLE,
} from "../../server/utils/browser-harness/HarnessPageBundle.generated";
import { HarnessViewDocument } from "../../server/utils/browser-harness/view-document";
import {
  injectCspMeta,
  retainedAppHostPolicy,
} from "../../server/utils/browser-harness/view-policy";
import { buildSandboxProxyWidgetCsp } from "../../server/utils/sandbox-proxy-csp";
import { WEBMCP_RELAY_SOURCE } from "../../server/utils/webmcp-view/webmcp-relay-source";
import { WEBMCP_VIEW_POLYFILL_JS } from "../../server/utils/webmcp-view/webmcp-view-polyfill";
import { resolveBuiltInHostCapabilities } from "../../shared/host-style-capabilities";
import type {
  RunClientControl,
  RunClientControlView,
} from "../../shared/run-client-control";
import {
  projectWorkspaceTranscript,
  type HarnessPresentation,
  type RunAppCatalog,
  type RunAppTab,
} from "../../shared/unattended-workspace";
import { FIXED_TIME } from "./app-data";
import { chatResponses, weatherResult, widgetHtml } from "./chat-data";
import { server } from "./product-data";

/** The harness's own viewport, `DEFAULT_VIEWPORT` in mcp-app-browser-harness.ts. */
export const RUN_PAGE_VIEWPORT = { width: 1280, height: 800 };

/**
 * `legacy` and `decision` are the two pages of a run with
 * `shared-client-interface` off: the model's page with its App, and the
 * separate page where the client's pending decision is drawn. `shared` is the
 * one page of a run with it on.
 */
export type RunPageLayout = "legacy" | "decision" | "shared";

const HOST_STYLE = "chatgpt";
// The transcript's own tool call, so the App belongs to it.
const TOOL_CALL_ID = "weather-call";

// The run's model history: chat-data's conversation, then a follow-up whose
// tool call waits for the client's approval.
const history = [
  ...chatResponses["/visual/transcript"],
  { role: "user", content: "And in Oakland?" },
];

const approval: RunClientControl = {
  kind: "approval",
  requestId: "approval-weather-oakland",
  toolName: "get_weather",
  input: { city: "Oakland" },
};

const appCatalog: RunAppCatalog = {
  servers: [
    {
      serverId: server._id,
      name: server.name,
      entries: [
        { kind: "global", toolName: "open_weather", title: "Weather" },
        { kind: "thread", toolName: "show_forecast", title: "Forecast" },
      ],
    },
  ],
};

const appTab: RunAppTab = {
  id: TOOL_CALL_ID,
  title: "get_weather",
  serverId: server._id,
  serverName: server.name,
  kind: "app",
  loading: false,
  failed: false,
  ambiguous: false,
};

type HarnessWindow = typeof globalThis & {
  __mcpjamHarness: {
    renderWidget(
      options: Record<string, unknown>,
    ): Promise<{ mounted: boolean; bridgeInitialized: boolean }>;
    setAppTabs(tabs: readonly RunAppTab[], activeId: string | null): void;
    updatePresentation(
      value: HarnessPresentation,
      controlsOnly?: boolean,
    ): void;
  };
  __mcpjamClientControls: RunClientControlView;
};

async function updatePresentation(
  page: Page,
  value: HarnessPresentation,
  controlsOnly: boolean,
) {
  await page.evaluate(
    ({ value, controlsOnly }) =>
      (globalThis as HarnessWindow).__mcpjamHarness.updatePresentation(
        value,
        controlsOnly,
      ),
    { value, controlsOnly },
  );
}

async function renderApp(
  page: Page,
  presentation: HarnessPresentation,
  document: { html: string; viewUrl?: string },
) {
  const result = await page.evaluate(
    (options) =>
      (globalThis as HarnessWindow).__mcpjamHarness.renderWidget(options),
    {
      widgetId: TOOL_CALL_ID,
      enableViewTools: true,
      ...document,
      presentation,
      hostCapabilities: resolveBuiltInHostCapabilities({
        hostStyle: HOST_STYLE,
      }),
      hostInfo: { name: "ChatGPT", version: "1.0.0" },
      toolInput: { city: "San Francisco" },
      toolOutput: weatherResult,
      // The harness's default render budget.
      renderTimeoutMs: 3_000,
    },
  );
  if (!result.mounted || !result.bridgeInitialized)
    throw new Error("The fixture App did not mount and initialize");
}

/** Open the run page in `layout`; returns the requests and errors it hit. */
export async function openRunPage(
  page: Page,
  context: BrowserContext,
  layout: RunPageLayout,
  theme: "light" | "dark",
) {
  const failures: string[] = [];
  const view = new HarnessViewDocument();
  await context.route("**/*", async (route) => {
    if (await view.serve(route)) return;
    failures.push(`HTTP: ${route.request().url()}`);
    await route.abort("blockedbyclient");
  });
  page.on("pageerror", (error) => failures.push(error.message));
  await page.clock.setFixedTime(FIXED_TIME);
  const presentation: HarnessPresentation = {
    ...projectWorkspaceTranscript(
      history,
      { theme },
      { hostStyle: HOST_STYLE },
    ),
    ...(layout === "shared" && {
      sharedWorkspace: { id: "visual-run-workspace" },
      appCatalog,
    }),
  };
  // Evals and swarms both turn on view tools, which add these two scripts.
  const scripts = [WEBMCP_RELAY_SOURCE, HARNESS_PAGE_BUNDLE];
  const policy = buildSandboxProxyWidgetCsp();
  const app = injectCspMeta(
    widgetHtml,
    policy,
    `<script>${WEBMCP_VIEW_POLYFILL_JS}</script>`,
  );
  if (layout === "shared") {
    // One host document keeps every App, each at its own origin.
    await view.load(page, retainedAppHostPolicy(policy), scripts);
    await updatePresentation(page, presentation, false);
    const viewUrl = view.mountWidget(TOOL_CALL_ID, app, policy, []);
    await renderApp(page, presentation, { html: "", viewUrl });
    await page.evaluate(
      ({ tabs, activeId }) =>
        (globalThis as HarnessWindow).__mcpjamHarness.setAppTabs(
          tabs,
          activeId,
        ),
      { tabs: [appTab], activeId: TOOL_CALL_ID },
    );
  } else {
    await view.load(page, policy, scripts);
    if (layout === "legacy") await renderApp(page, presentation, { html: app });
  }
  if (layout !== "legacy") {
    // `performClientAction`: the decision controls join the page, then the
    // pending approval is shown. Nothing decides it.
    await page.addStyleTag({ content: HARNESS_CLIENT_CONTROL_CSS });
    await page.addScriptTag({ content: HARNESS_CLIENT_CONTROL_BUNDLE });
    await updatePresentation(page, presentation, layout === "decision");
    await page.evaluate(
      (control) =>
        (globalThis as HarnessWindow).__mcpjamClientControls.show(control),
      approval,
    );
  }
  return failures;
}
