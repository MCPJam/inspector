import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
  checkClientPageImports,
  describeProblems,
} from "../../client/scripts/check-client-page-imports.mjs";

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const PAGE = "client/src/components/client-workspace/page.tsx";
const GROUPS = {
  "client-workspace": ["client/src/components/client-workspace/"],
};

/** A small inspector tree: root-relative path to source. */
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "client-page-imports-"));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  return root;
}

const check = (root, options = {}) =>
  checkClientPageImports({ root, groups: GROUPS, ...options });

const STORE = {
  "client/src/stores/ui-playground-store.ts":
    'import { create } from "zustand";\nexport const useUiPlaygroundStore = create(() => ({}));\n',
};

test("fails a direct import of an app-wide store", async () => {
  const root = fixture({
    ...STORE,
    [PAGE]:
      'import { useUiPlaygroundStore } from "@/stores/ui-playground-store";\nexport const use = useUiPlaygroundStore;\n',
  });
  const report = await check(root);
  assert.deepEqual(
    report.unexpected.map(({ from, to, rule, chain }) => ({
      from,
      to,
      rule,
      chain,
    })),
    [
      {
        from: PAGE,
        to: "client/src/stores/ui-playground-store.ts",
        rule: "app-store",
        chain: [PAGE, "client/src/stores/ui-playground-store.ts"],
      },
    ],
  );
});

test("fails a Playground tool or package reached through other modules", async () => {
  const root = fixture({
    [PAGE]:
      'import { Thread } from "@/components/chat-v2/thread";\nexport const page = Thread;\n',
    "client/src/components/chat-v2/thread.tsx":
      'import { track } from "../../lib/telemetry";\nimport { TraceTab } from "@/components/playground-tools/trace";\nexport const Thread = [track, TraceTab];\n',
    "client/src/lib/telemetry.ts":
      'import posthog from "posthog-js";\nexport const track = posthog.capture;\n',
    // A forbidden module's own imports are not walked: the crossing into it is the one to fix.
    "client/src/components/playground-tools/trace.tsx":
      'import { useQuery } from "convex/react";\nexport const TraceTab = useQuery;\n',
  });
  const report = await check(root);
  assert.deepEqual(
    report.unexpected.map(({ to, rule, chain }) => ({ to, rule, chain })),
    [
      {
        to: "posthog-js",
        rule: "analytics",
        chain: [
          PAGE,
          "client/src/components/chat-v2/thread.tsx",
          "client/src/lib/telemetry.ts",
          "posthog-js",
        ],
      },
    ],
  );
  assert.deepEqual(
    report.tools.map(({ to, rule, chain }) => ({ to, rule, chain })),
    [
      {
        to: "client/src/components/playground-tools/trace.tsx",
        rule: "playground-tool",
        chain: [
          PAGE,
          "client/src/components/chat-v2/thread.tsx",
          "client/src/components/playground-tools/trace.tsx",
        ],
      },
    ],
  );
});

test("fails a Playground tool the page reaches, naming it, even when baselined", async () => {
  const THREAD = "client/src/components/chat-v2/thread.tsx";
  const LOGS = "client/src/components/logger-view.tsx";
  const SESSIONS = "client/src/components/chat-v2/history/ChatHistoryRail.tsx";
  const root = fixture({
    [PAGE]: [
      'import { LoggerView } from "@/components/logger-view";',
      'import { Thread } from "@/components/chat-v2/thread";',
      "export const page = [LoggerView, Thread];",
      "",
    ].join("\n"),
    [THREAD]:
      'import { ChatHistoryRail } from "./history/ChatHistoryRail";\nexport const Thread = ChatHistoryRail;\n',
    [LOGS]: "export function LoggerView() {}\n",
    [SESSIONS]: "export function ChatHistoryRail() {}\n",
  });
  const baselined = [
    { group: "client-workspace", from: PAGE, to: LOGS, owner: "PR 6" },
    { group: "client-workspace", from: THREAD, to: SESSIONS, owner: "PR 6" },
  ];
  const report = await check(root, { baseline: baselined });
  assert.deepEqual(report.unexpected, []);
  assert.deepEqual(report.stale, []);
  assert.deepEqual(describeProblems(report), [
    `Playground tool "logs" (${LOGS}) is reachable from client-workspace: ${PAGE} > ${LOGS}. Draw it from devtools.view("logs"); a Playground tool is never baselined`,
    `Playground tool "sessions" (${SESSIONS}) is reachable from client-workspace: ${PAGE} > ${THREAD} > ${SESSIONS}. Draw it from devtools.view("sessions"); a Playground tool is never baselined`,
  ]);
});

test("fails a Playground tool behind a baselined crossing", async () => {
  const ADAPTER = "client/src/stores/adapter.ts";
  const LOGS = "client/src/components/logger-view.tsx";
  const root = fixture({
    [PAGE]:
      'import { adapter } from "@/stores/adapter";\nexport const page = adapter;\n',
    [ADAPTER]:
      'import { LoggerView } from "@/components/logger-view";\nexport const adapter = LoggerView;\n',
    [LOGS]: "export function LoggerView() {}\n",
  });
  const baselined = [
    { group: "client-workspace", from: PAGE, to: ADAPTER, owner: "PR 6" },
  ];
  const report = await check(root, { baseline: baselined });
  assert.deepEqual(report.unexpected, []);
  assert.deepEqual(report.stale, []);
  assert.deepEqual(describeProblems(report), [
    `Playground tool "logs" (${LOGS}) is reachable from client-workspace: ${PAGE} > ${ADAPTER} > ${LOGS}. Draw it from devtools.view("logs"); a Playground tool is never baselined`,
  ]);
});

test("lets the handle's views import a tool, while the page imports the handle only as a type", async () => {
  const HANDLE =
    "client/src/components/playground-tools/playground-tools-handle.ts";
  const tree = {
    "client/src/components/playground-tools/tool-views.ts":
      'import { LoggerView } from "@/components/logger-view";\nexport const VIEWS = { logs: LoggerView };\n',
    // The handle names its views as a type; its mount site passes them.
    [HANDLE]:
      'import type { VIEWS } from "./tool-views";\nexport type PlaygroundToolsHandle = typeof VIEWS;\nexport const createPlaygroundTools = (views: typeof VIEWS) => views;\n',
    "client/src/components/logger-view.tsx":
      "export function LoggerView() {}\n",
  };
  const byType = fixture({
    ...tree,
    [PAGE]:
      'import type { PlaygroundToolsHandle } from "@/components/playground-tools/playground-tools-handle";\nexport const devtools: PlaygroundToolsHandle | undefined = undefined;\n',
  });
  assert.deepEqual(describeProblems(await check(byType)), []);
  const byValue = fixture({
    ...tree,
    [PAGE]:
      'import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";\nexport const devtools = createPlaygroundTools();\n',
  });
  assert.deepEqual(describeProblems(await check(byValue)), [
    `the devtools handle's ${HANDLE} is reachable from client-workspace: ${PAGE} > ${HANDLE}. Import the handle only as a type`,
    `${PAGE} imports ${HANDLE}; only PLAYGROUND_TOOL_IMPORTERS may`,
  ]);
});

test("fails a handle that loads its views, and a view that loads its own map", async () => {
  const HANDLE =
    "client/src/components/playground-tools/playground-tools-handle.ts";
  const VIEWS = "client/src/components/playground-tools/tool-views.ts";
  const TRACE = "client/src/components/evals/trace-viewer.tsx";
  const root = fixture({
    [PAGE]: "export const page = 1;\n",
    [HANDLE]:
      'import { VIEWS } from "./tool-views";\nexport const createPlaygroundTools = () => VIEWS;\n',
    [VIEWS]:
      'import { TraceViewer } from "@/components/evals/trace-viewer";\nexport const VIEWS = { TraceViewer };\n',
    [TRACE]:
      'import { VIEWS } from "@/components/playground-tools/tool-views";\nexport function TraceViewer() {\n  return VIEWS;\n}\n',
  });
  const report = await check(root, {
    toolImporters: ["@/components/evals/trace-viewer"],
  });
  assert.deepEqual(describeProblems(report), [
    `the devtools handle loads ${VIEWS}: ${HANDLE} > ${VIEWS}. It imports views only as types; its mount site passes them`,
    `${VIEWS} is loaded back by a view it draws: ${VIEWS} > ${TRACE} > ${VIEWS}. A view must not import its own view map`,
  ]);
});

test("fails a view drawn from a module no Playground tool lists", async () => {
  const VIEWS = "client/src/components/playground-tools/tool-views.ts";
  const root = fixture({
    [PAGE]: "export const page = 1;\n",
    [VIEWS]: [
      'import { LoggerView } from "@/components/logger-view";',
      'import { FlameGraph } from "@/components/evals/flame-graph";',
      'import { TokenPopover } from "./token-popover";',
      "export const VIEWS = { LoggerView, FlameGraph, TokenPopover };",
      "",
    ].join("\n"),
    "client/src/components/playground-tools/token-popover.tsx":
      "export function TokenPopover() {}\n",
    "client/src/components/logger-view.tsx":
      "export function LoggerView() {}\n",
    "client/src/components/evals/flame-graph.tsx":
      "export function FlameGraph() {}\n",
  });
  assert.deepEqual(describeProblems(await check(root)), [
    `${VIEWS} draws a view from client/src/components/evals/flame-graph.tsx; list it in shared/playground-tool-modules.ts`,
  ]);
});

test("passes a crossing the baseline lists, and fails a baseline entry that no longer occurs", async () => {
  const root = fixture({
    ...STORE,
    [PAGE]:
      'import { useUiPlaygroundStore } from "@/stores/ui-playground-store";\nexport const use = useUiPlaygroundStore;\n',
  });
  const listed = {
    group: "client-workspace",
    from: PAGE,
    to: "client/src/stores/ui-playground-store.ts",
    owner: "PR 3",
  };
  const gone = { ...listed, to: "posthog-js" };
  const report = await check(root, { baseline: [listed, gone] });
  assert.deepEqual(report.unexpected, []);
  assert.deepEqual(report.stale, [gone]);
  assert.deepEqual(report.groups, [
    { name: "client-workspace", entries: 1, crossings: 1 },
  ]);
});

test("ignores type-only imports and allows a store its provider scopes", async () => {
  const root = fixture({
    ...STORE,
    [PAGE]: [
      'import type { State } from "@/stores/ui-playground-store";',
      // Used only as types: esbuild drops them without resolving them.
      'import { UiState } from "@/stores/ui-playground-store";',
      'import { ConvexClient } from "convex/browser";',
      'import { usePreferencesStore } from "@/stores/preferences/preferences-provider";',
      "export const state: State | UiState | ConvexClient | undefined = undefined;",
      "export const theme = usePreferencesStore;",
      "",
    ].join("\n"),
    "client/src/stores/preferences/preferences-provider.tsx":
      'import { useStore } from "zustand";\nexport const usePreferencesStore = useStore;\n',
  });
  const report = await check(root);
  assert.deepEqual(report.crossings, []);
});

test("lets only the allowlisted files import playground-tools", async () => {
  const root = fixture({
    [PAGE]: "export const page = 1;\n",
    "client/src/components/playground-tools/index.ts":
      "export const createPlaygroundTools = () => ({});\nexport type PlaygroundToolsHandle = object;\n",
    "client/src/components/ui-playground/PlaygroundMain.tsx":
      'import { createPlaygroundTools } from "@/components/playground-tools";\nexport const tools = createPlaygroundTools();\n',
    "client/src/components/hosted/StudyPage.tsx":
      'import { createPlaygroundTools } from "../playground-tools";\nexport const tools = createPlaygroundTools();\n',
    // Naming the handle's type is not an import of the tools.
    "client/src/components/client-workspace/client-page.tsx":
      'import type { PlaygroundToolsHandle } from "@/components/playground-tools";\nexport const devtools: PlaygroundToolsHandle | undefined = undefined;\n',
  });
  const importers = async (toolImporters) =>
    (await check(root, { toolImporters })).toolImports.map(({ from }) => from);
  assert.deepEqual(await importers([]), [
    "client/src/components/hosted/StudyPage.tsx",
    "client/src/components/ui-playground/PlaygroundMain.tsx",
  ]);
  assert.deepEqual(
    await importers(["@/components/ui-playground/PlaygroundMain"]),
    ["client/src/components/hosted/StudyPage.tsx"],
  );
});

test("checks shared modules for Playground-tool imports too", async () => {
  const root = fixture({
    [PAGE]: "export const page = 1;\n",
    "client/src/components/playground-tools/index.ts":
      "export const createPlaygroundTools = () => ({});\n",
    "shared/tool-bridge.ts":
      'import { createPlaygroundTools } from "@/components/playground-tools";\nexport const bridge = createPlaygroundTools();\n',
    "client/src/components/hosted/StudyPage.tsx":
      'import { bridge } from "@/shared/tool-bridge";\nexport const tools = bridge;\n',
  });
  const { toolImports } = await check(root, { toolImporters: [] });
  assert.deepEqual(
    toolImports.map(({ from }) => from),
    ["shared/tool-bridge.ts"],
  );
});

test("fails when an entry the guard starts from is gone", async () => {
  const root = fixture({ [PAGE]: "export const page = 1;\n" });
  await assert.rejects(
    check(root, { groups: { "run-page": ["server/host-page.ts"] } }),
    /run-page: server\/host-page\.ts does not exist/,
  );
});
