import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { checkClientPageImports } from "../../client/scripts/check-client-page-imports.mjs";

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
    report.unexpected
      .map(({ to, rule, chain }) => ({ to, rule, chain }))
      .sort((a, b) => a.rule.localeCompare(b.rule)),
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
