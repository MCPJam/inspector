/**
 * The cross-surface contract (decision R2.4): every surface in
 * `shared/client-surfaces.ts` shows the same client parts for the same client,
 * with Playground tools only where the registry allows them, and the surfaces
 * with no screen present the same capabilities and model tools through the
 * resolver. A surface added to the registry without an entry here fails (V16).
 *
 * A surface on the client page renders its top-level page from the fixture
 * session, or, where this file can't bundle that page, the client page drawn
 * from its own adapter's session, naming the tests that cover the rest. Each
 * shows the client parts its session supplies. A surface not yet switched is
 * covered as it is today: by its page where this file can render it, and
 * otherwise by the tests named in its entry. Each such entry names the PR
 * that switches it, which moves it to `client-page`, so this file grows with
 * every switch.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HARNESS_IDS } from "@mcpjam/sdk/host-config/internal";
import type { Locator, Page } from "playwright";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLIENT_SURFACE_IDS,
  CLIENT_SURFACES,
  PLAYGROUND_TOOLS,
  type ClientSurfaceId,
} from "../../../../shared/client-surfaces";
import { resolveClientPresentation } from "../../../../shared/client-presentation/resolve";
import {
  CLIENT_NAMED_PARTS,
  PLAYGROUND_TOOL_NAMES,
  PRODUCT_CHROME_NAMES,
  type RenderedName,
} from "../../../../shared/playground-tool-names";
import {
  admitPresentedTools,
  noScreenPresentation,
  type NoScreenSurface,
} from "../../../services/no-screen-presentation";
import {
  drawsClientPage,
  runClientPage,
} from "../../../services/sessionSimulation/run-client-page";
import type { PinnedHostExecutionSpec } from "../../../services/swarm-agent";
import { isChromiumInstalled } from "../../mcp-app-browser-harness";
import {
  appDocumentHtml,
  openRunPage,
  openTesterPage,
  SEAT_MAP_APP,
  type RunPageFixture,
} from "./client-page-fixture";

const CHROMIUM_AVAILABLE = await isChromiumInstalled();
const INSPECTOR = fileURLToPath(new URL("../../../../", import.meta.url));

/** The fixture session's client, with an OpenAI form claim its plugin setting turns off. */
const CLIENT: PinnedHostExecutionSpec = {
  hostId: "host-1",
  hostName: "Client",
  hostConfigId: "config-1",
  modelId: "claude-sonnet-4-6",
  systemPrompt: "",
  requireToolApproval: false,
  serverIds: ["parts"],
  hostStyle: "chatgpt",
  mcpProfile: {
    profileVersion: 1,
    apps: { pluginExtensions: { enabled: false } },
  },
  clientCapabilities: {
    elicitation: { form: {} },
    extensions: {
      "io.modelcontextprotocol/ui": {},
      "openai/elicitation": { form: {} },
    },
  },
};

type Role = Parameters<Page["getByRole"]>[0];
type Named = { role?: Role; name: string | RegExp };

/** A surface's top-level page, read through its accessibility tree. */
interface PageProbe {
  /** How many of `named` show, less those inside any of `leaving`. */
  count(named: Named, leaving?: readonly Named[]): Promise<number>;
  close(): Promise<void>;
}

function find(scope: Page | Locator, { role, name }: Named): Locator {
  return role
    ? scope.getByRole(role, { name, exact: typeof name === "string" })
    : scope.getByText(name, { exact: true });
}

function probe({ page, harness }: RunPageFixture): PageProbe {
  return {
    async count(named, leaving = []) {
      let count = await find(page, named).count();
      for (const part of leaving) count -= await find(find(page, part), named).count();
      return count;
    },
    close: () => harness.dispose(),
  };
}

/** A run's page on the client page, presenting the run's client as `surface` resolves it. */
async function clientRunPage(surface: "swarms" | "evals"): Promise<PageProbe> {
  return probe(
    await openRunPage({
      appHtml: await appDocumentHtml(SEAT_MAP_APP),
      hostStyle: CLIENT.hostStyle,
      clientPage: { client: runClientPage(CLIENT, surface).client },
    }),
  );
}
const swarmRunPage = () => clientRunPage("swarms");
const evalRunPage = () => clientRunPage("evals");

/**
 * A tester's page: the client page drawn from the tester adapter's own
 * session, with the fixture's client, in the client page bundle the swarm
 * entry opens.
 */
async function testersPage(): Promise<PageProbe> {
  const { hostStyle, mcpProfile } = CLIENT;
  return probe(
    await openTesterPage({ profile: { hostStyle, mcpProfile }, hostStyle }),
  );
}

/** What a client page shows of the client, for the fixture session's client. */
const CLIENT_PARTS: readonly Named[] = [
  { role: "region", name: "Conversation" },
  { role: "complementary", name: "App sidebar" },
  { role: "button", name: "Parts library" },
  { role: "button", name: "Chat" },
  { role: "tablist", name: "Side panel" },
  { role: "tab", name: "Seat map" },
  // The approval waiting on the persona, drawn inert, and the composer.
  { role: "button", name: "Approve" },
  { role: "textbox", name: "Message…" },
];

/**
 * What a tester's page shows of the client. A tester's session has no App
 * catalog, so the page draws no Apps sidebar or side panel. A call's approval
 * is drawn in its card by the study's live chat, which this render doesn't
 * have. The server waiting on a sign-in shows its card in the conversation.
 */
const TESTER_PARTS: readonly Named[] = [
  { role: "region", name: "Conversation" },
  { role: "region", name: "Sign in to Parts" },
  { role: "button", name: "Connect" },
  { role: "textbox", name: "Message…" },
];

type Coverage =
  /**
   * On the client page: its top-level page, from the fixture session, with
   * the client parts its session supplies, and the tests that cover what
   * this file can't render of it.
   */
  | {
      page: "client-page";
      open: () => Promise<PageProbe>;
      parts: readonly Named[];
      coveredBy?: readonly string[];
    }
  /** Not yet on the client page: today's page, by `open` or by the tests named. */
  | {
      page: "today";
      switchesIn: string;
      coveredBy: readonly string[];
      open?: () => Promise<PageProbe>;
    }
  /** No screen: servers, Apps and the model still meet the client. */
  | { page: "no-screen"; surface: NoScreenSurface }
  /** The vendor's own client draws it. */
  | { page: "vendor-client" };

const CONTRACT: Record<ClientSurfaceId, Coverage> = {
  playground: {
    page: "today",
    switchesIn: "PR 16",
    coveredBy: [
      "client/src/components/ui-playground/__tests__/PlaygroundMain.test.tsx",
      "e2e/visual/playground-turn.spec.ts",
    ],
  },
  "compare-lanes": {
    page: "today",
    switchesIn: "PR 15",
    coveredBy: [
      "client/src/components/ui-playground/__tests__/multi-model-playground-card.test.tsx",
    ],
  },
  "record-pane": {
    page: "today",
    switchesIn: "PR 14",
    coveredBy: [
      "client/src/components/evals/__tests__/eval-live-chat-panel-shell.test.tsx",
    ],
  },
  replays: {
    page: "today",
    switchesIn: "PR 17",
    coveredBy: ["client/src/components/evals/__tests__/trace-viewer.test.tsx"],
  },
  // The study page with `client-page-user-testing` on runs inside the whole
  // Inspector app: its page services read Convex, auth and the app's stores,
  // which this file can't bundle. So it opens the lightest real render, the
  // client page drawn from the tester adapter's session. The study frame,
  // and what the study's live chat draws, are covered by the tests named.
  "user-testing": {
    page: "client-page",
    open: testersPage,
    parts: TESTER_PARTS,
    coveredBy: [
      "client/src/components/hosted/__tests__/ScenarioChatPage.client-page.test.tsx",
      "e2e/visual/study-page.spec.ts",
    ],
  },
  swarms: { page: "client-page", open: swarmRunPage, parts: CLIENT_PARTS },
  // Behind `client-page-evals`; the eval engine's own runs on the page are
  // `services/evals/__tests__/eval-client-page.chromium.test.ts`.
  evals: { page: "client-page", open: evalRunPage, parts: CLIENT_PARTS },
  api: { page: "no-screen", surface: "api" },
  events: { page: "no-screen", surface: "events" },
  "real-client-harness-runs": { page: "vendor-client" },
};

/** Every Playground tool name and piece of product chrome `surface` shows but may not. */
async function forbiddenShown(page: PageProbe, surface: ClientSurfaceId) {
  const allowed = new Set(CLIENT_SURFACES[surface].playgroundTools);
  const names: Array<[string, RenderedName]> = [
    ...PLAYGROUND_TOOLS.filter((tool) => !allowed.has(tool)).flatMap((tool) =>
      PLAYGROUND_TOOL_NAMES[tool].map((name): [string, RenderedName] => [tool, name]),
    ),
    ...PRODUCT_CHROME_NAMES.map((name): [string, RenderedName] => ["chrome", name]),
  ];
  const shown: string[] = [];
  for (const [owner, name] of names) {
    // A generic word counts only outside the parts that show servers' names.
    if (await page.count(name, name.generic ? CLIENT_NAMED_PARTS : [])) {
      shown.push(`${owner}: ${name.role ?? "text"} ${String(name.name)}`);
    }
  }
  return shown;
}

const opened: PageProbe[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
});
async function open(coverage: { open: () => Promise<PageProbe> }) {
  const page = await coverage.open();
  opened.push(page);
  return page;
}

const surfacesOn = (page: Coverage["page"]) =>
  CLIENT_SURFACE_IDS.filter((id) => CONTRACT[id].page === page);
/** How this file renders a surface's page, where it can. */
function opener(coverage: Coverage) {
  return coverage.page === "client-page" || coverage.page === "today"
    ? coverage.open
    : undefined;
}
const RENDERED = CLIENT_SURFACE_IDS.filter((id) => opener(CONTRACT[id]));

it("has an entry for every surface in the registry, and no other (V16)", () => {
  expect(Object.keys(CONTRACT).sort()).toEqual([...CLIENT_SURFACE_IDS].sort());
});

it.each(CLIENT_SURFACE_IDS)("covers %s by how it shows the client", (id) => {
  const { layouts } = CLIENT_SURFACES[id];
  const coverage = CONTRACT[id];
  if (layouts.includes("no-screen")) expect(coverage.page).toBe("no-screen");
  else if (layouts.includes("vendor-client")) expect(coverage.page).toBe("vendor-client");
  else expect(["client-page", "today"]).toContain(coverage.page);
  if (coverage.page !== "today" && coverage.page !== "client-page") return;
  // The tests an entry names stay where it says.
  for (const path of coverage.coveredBy ?? []) expect(existsSync(`${INSPECTOR}${path}`), path).toBe(true);
});

describe.skipIf(!CHROMIUM_AVAILABLE)("surfaces with a screen", () => {
  it("show the client parts their session supplies for the same client, each once, on the client page", async () => {
    const seen = new Map<ClientSurfaceId, number[]>();
    for (const id of surfacesOn("client-page")) {
      const coverage = CONTRACT[id];
      if (coverage.page !== "client-page") continue;
      const page = await open(coverage);
      seen.set(id, await Promise.all(coverage.parts.map((part) => page.count(part))));
    }
    expect([...seen.keys()]).toEqual(expect.arrayContaining(["swarms", "evals", "user-testing"]));
    for (const [id, parts] of seen) {
      expect(parts, `${id} shows every client part once`).toEqual(parts.map(() => 1));
    }
  }, 90_000);

  it.each(RENDERED)("%s shows Playground tools only where the registry allows them", async (id) => {
    const openPage = opener(CONTRACT[id]);
    if (!openPage) throw new Error(`${id} has no page this file renders.`);
    const page = await open({ open: openPage });
    expect(await forbiddenShown(page, id)).toEqual([]);
  }, 60_000);

  it("scopes a generic name: a server's App called Chat is a client part, not the Playground's Chat view", async () => {
    const page = await open({ open: swarmRunPage });
    const chat: RenderedName = PLAYGROUND_TOOL_NAMES["trace-views"][0]!;
    expect(chat).toMatchObject({ name: "Chat", generic: true });
    expect(await page.count(chat)).toBe(1);
    expect(await page.count(chat, CLIENT_NAMED_PARTS)).toBe(0);
  }, 60_000);
});

describe.each(surfacesOn("no-screen"))("%s, with no screen", (id) => {
  const coverage = CONTRACT[id];
  const surface = coverage.page === "no-screen" ? coverage.surface : "api";

  it("advertises the capabilities the client presents in a swarm run and in the Playground", () => {
    const { clientCapabilities } = noScreenPresentation(surface, CLIENT);
    expect(clientCapabilities).toEqual(runClientPage(CLIENT, "swarms").mcpCapabilities);
    expect(clientCapabilities).toEqual(
      resolveClientPresentation(CLIENT, "playground").mcpCapabilities,
    );
  });

  it("gives the model the client's and servers' tools, with no Playground or run tool", () => {
    const tools = {
      web_search: { _toolOwner: "client" },
      list_project_servers: { _toolOwner: "playground" },
      widget_tools: { _toolOwner: "run" },
      computer: { _toolOwner: "run" },
      search_flights: { _serverId: "parts" },
    };
    const offered = Object.keys(admitPresentedTools(noScreenPresentation(surface, CLIENT), tools));
    expect(offered).toEqual(["web_search", "search_flights"]);
    // The same tools a swarm run's model gets, less the run's own.
    expect(
      Object.keys(runClientPage(CLIENT, "swarms").admitTools(tools)).filter(
        (name) => !["widget_tools", "computer"].includes(name),
      ),
    ).toEqual(offered);
  });
});

describe.each(surfacesOn("vendor-client"))("%s", () => {
  it.each(HARNESS_IDS)("draws no client page for a run on %s, whatever the switch says", (harness) => {
    expect(drawsClientPage({ harness })).toBe(false);
    expect(drawsClientPage({ agentLoop: harness })).toBe(false);
  });
});
