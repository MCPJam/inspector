#!/usr/bin/env node
/**
 * Import guard for the client page, the page agents, testers and study guests
 * act on. It knows its surface only through the session and services an
 * adapter hands it, so nothing it imports, directly or through other modules,
 * may reach a Playground tool, Convex, auth, analytics or an app-wide store.
 *
 * The graph is esbuild's metafile: imports resolve as the bundles resolve
 * them, packages stay external, and an import used only as a type is no edge.
 * A crossing is an import from an allowed first-party module into a forbidden
 * one; the walk stops there, so each crossing is one import to replace.
 * `client-page-import-baseline.json` lists today's, each with the PR that
 * removes it. A crossing missing from it fails, and so does an entry that no
 * longer occurs, so the baseline only shrinks.
 */
import { build } from "esbuild";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Where each walk starts; a path ending in `/` is every non-test module in
 * that folder. The conversation groups are what the client page will import
 * where it lives: the thread, the composer, and the question dialog and
 * approval card the run page's decision view renders, with the form card.
 */
export const GROUPS = {
  "run-page": [
    "server/utils/browser-harness/host-page.ts",
    "server/utils/browser-harness/client-page-host.tsx",
  ],
  "client-workspace": ["client/src/components/client-workspace/"],
  "study-frame": ["client/src/components/hosted/study-frame/"],
  "conversation-thread": ["client/src/components/chat-v2/thread.tsx"],
  "conversation-composer": ["client/src/components/chat-v2/chat-input.tsx"],
  "conversation-dialogs": [
    "client/src/components/elicitation/ElicitationRequestDialog.tsx",
    "client/src/components/chat-v2/thread/parts/tool-approval-card.tsx",
    "client/src/components/elicitation/ComposerFormCard.tsx",
  ],
};
/** Groups whose folder is still to be written. */
const NOT_YET_WRITTEN = new Set(["study-frame"]);

/** `@/` module paths without extension (a folder matches its `index`), or
 *  package names. A trailing `/**` matches everything below. */
export const FORBIDDEN = {
  "playground-tool": [
    "@/components/playground-tools/**",
    // Today's tools where they live, in `shared/client-surfaces.ts` order.
    "@/components/evals/trace-view-mode-tabs",
    "@/components/evals/single-model-trace-diagnostics-body",
    "@/components/evals/trace-viewer",
    "@/components/evals/trace-raw-view",
    "@/components/evals/eval-raw-payload-inspector",
    "@/components/logger-view",
    "@/components/chat-v2/chat-input/system-prompt-selector",
    "@/components/shared/ClientStylePillSelector",
    "@/components/chat-v2/chat-input/client-selector",
    "@/components/ui-playground/multi-model-playground-card",
    "@/components/ui-playground/playground-compare-layout",
    // The Sandbox tab's workbench UI; the widget host also uses its parsers.
    "@/components/chat-v2/thread/csp-workbench",
    "@/components/chat-v2/thread/csp-workbench/CspWorkbench",
    "@/components/chat-v2/shared/edit-message-action",
    "@/components/chat-v2/chat-input/context",
    "@/components/ui-playground/PlaygroundLeft",
    "@/components/playground/panes/**",
    "@/components/tools/ResultsPanel",
    "@/components/chat-v2/shared/save-as-test-case-action",
    "@/components/ui-playground/repeat-prompt-tip",
    "@/components/connection/AddServerModal",
    "@/components/playground/events/PlaygroundEventsPane",
    "@/components/playground/events/AddPlaygroundEvent",
    "@/components/chat-v2/history/ChatHistoryRail",
    "@/components/computer/ComputerTerminal",
    "@/components/computer/ComputerTerminalPane",
  ],
  convex: ["convex", "convex/**", "@convex-dev/**"],
  auth: [
    "@workos-inc/**",
    "@/lib/auth/**",
    "@/lib/session-token",
    "@/lib/guest-session",
    "@/hooks/use-inspector-auth",
  ],
  analytics: ["@/lib/analytics", "posthog-js", "posthog-js/**"],
  "app-store": [
    "@/state/**",
    "@/hooks/use-app-state",
    // Each creates its store when it loads, except ALLOWED's.
    "@/stores/**",
    // Module-level zustand stores elsewhere on these graphs:
    "@/components/chat-v2/thread/mcp-apps/widget-surface-store",
    "@/lib/auth-challenge-chat",
    "@/lib/auth-challenge-lifecycle",
    "@/lib/webmcp/ask-user-store",
  ],
};
/**
 * Stores a provider creates per page: preferences, which the run page
 * already mounts, and page stores (`definePageStore`).
 */
export const ALLOWED = [
  "@/stores/preferences/**",
  "@/stores/model-picker-intent-store",
];

/**
 * The only modules (`@/` paths) that may import `playground-tools/**`, so a
 * surface gets a Playground tool only from `createPlaygroundTools`: the
 * surfaces that make their handle where they mount the conversation.
 */
export const PLAYGROUND_TOOL_IMPORTERS = [
  "@/components/playground/PlaygroundCenter",
  "@/components/evals/eval-live-chat-panel",
  "@/components/evals/trace-viewer",
];
const TOOLS = "@/components/playground-tools/**";

/** The `@/` id of a root-relative module path, without its extension. */
function moduleId(path) {
  const bare = path.replace(/\.(?:[cm]?[jt]sx?|json)$/, "");
  if (bare.startsWith("client/src/")) return `@/${bare.slice(11)}`;
  return bare.startsWith("shared/") ? `@/${bare}` : bare;
}

function matches(pattern, id) {
  if (pattern.endsWith("/**")) return id.startsWith(pattern.slice(0, -2));
  return id === pattern || id === `${pattern}/index`;
}

/** The rule a module (by path) or a package (by name) breaks, if any. */
function forbiddenRule(target, isPackage) {
  const id = isPackage ? target : moduleId(target);
  if (!isPackage && ALLOWED.some((pattern) => matches(pattern, id))) return;
  return Object.keys(FORBIDDEN).find((rule) =>
    FORBIDDEN[rule].some(
      (pattern) =>
        pattern.startsWith("@/") !== isPackage && matches(pattern, id),
    ),
  );
}

/** Non-test `.ts`/`.tsx` modules under `dir`, as root-relative paths. */
function sourceFiles(root, dir) {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir))
    .sort()
    .flatMap((name) => {
      const path = `${dir.replace(/\/$/, "")}/${name}`;
      if (statSync(join(root, path)).isDirectory()) {
        return name.startsWith("__") ? [] : sourceFiles(root, path);
      }
      const test = /\.(?:d|test|spec|stories)\.tsx?$/.test(name);
      return /\.tsx?$/.test(name) && !test ? [path] : [];
    });
}

function groupEntries(root, group, entries) {
  const files = entries.flatMap((entry) => {
    if (!existsSync(join(root, entry)) && !NOT_YET_WRITTEN.has(group)) {
      throw new Error(`${group}: ${entry} does not exist; update GROUPS`);
    }
    return entry.endsWith("/") ? sourceFiles(root, entry) : [entry];
  });
  if (!files.length && !NOT_YET_WRITTEN.has(group)) {
    throw new Error(`${group}: no modules to start from; update GROUPS`);
  }
  return files;
}

/**
 * Each module's imports as `[target, isPackage]`: modules from the metafile,
 * packages from esbuild's resolve calls. The metafile also lists, unresolved,
 * an import esbuild dropped as type-only; it resolves only those it keeps.
 */
async function importGraph(root, entries) {
  const packages = new Map();
  const plugin = {
    name: "client-page-graph",
    setup(b) {
      // Data with no imports, absent until `telemetry:catalogs` runs.
      b.onResolve({ filter: /\.generated\.json$/ }, ({ path }) => ({
        path,
        external: true,
      }));
      b.onResolve({ filter: /^\/[^/]+\.(?:png|svg)$/ }, ({ path }) => ({
        path: join(root, "client/public", path),
      }));
      b.onResolve({ filter: /^@\// }, async ({ path, kind }) => {
        const target = path.startsWith("@/shared/")
          ? join(root, path.slice(2))
          : join(root, "client/src", path.slice(2));
        const found = await b.resolve(target, {
          kind,
          resolveDir: dirname(target),
        });
        if (found.errors.length) return { errors: found.errors };
        return { path: found.path, external: found.external };
      });
      b.onResolve({ filter: /^[^./]/ }, ({ path, kind, importer }) => {
        if (kind === "entry-point" || isAbsolute(path)) return undefined;
        const from = relative(root, importer).split(sep).join("/");
        if (!packages.has(from)) packages.set(from, new Set());
        packages.get(from).add(path);
        return undefined;
      });
    },
  };
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: entries,
    bundle: true,
    write: false,
    metafile: true,
    packages: "external",
    format: "esm",
    outdir: "out",
    jsx: "automatic",
    // Resolution comes from the plugin, not each folder's tsconfig paths.
    tsconfigRaw: {},
    loader: { ".css": "empty", ".png": "empty", ".svg": "empty" },
    logLevel: "error",
    plugins: [plugin],
  });
  const graph = new Map();
  for (const [path, { imports }] of Object.entries(metafile.inputs)) {
    const modules = imports.filter((i) => !i.external).map((i) => [i.path]);
    const names = [...(packages.get(path) ?? [])].map((name) => [name, true]);
    graph.set(path, [...modules, ...names]);
  }
  return graph;
}

/** Crossings reachable from `entries`, each with the first chain found. */
function findCrossings(graph, entries) {
  const crossings = new Map();
  for (const entry of entries) {
    const parent = new Map([[entry, null]]);
    const queue = [entry];
    for (let i = 0; i < queue.length; i += 1) {
      const from = queue[i];
      for (const [to, isPackage = false] of graph.get(from) ?? []) {
        const rule = forbiddenRule(to, isPackage);
        if (rule && !crossings.has(`${from}\0${to}`)) {
          const chain = [to];
          for (let at = from; at; at = parent.get(at)) chain.unshift(at);
          crossings.set(`${from}\0${to}`, { from, to, rule, chain });
        } else if (!rule && !isPackage && !parent.has(to)) {
          parent.set(to, from);
          queue.push(to);
        }
      }
    }
  }
  return [...crossings.values()];
}

const key = ({ group, from, to }) => `${group}\0${from}\0${to}`;

/** Walks each group and every importer of `playground-tools/**`. */
export async function checkClientPageImports({
  root = fileURLToPath(new URL("../../", import.meta.url)),
  groups = GROUPS,
  baseline = [],
  toolImporters = PLAYGROUND_TOOL_IMPORTERS,
} = {}) {
  const starts = Object.entries(groups).map(([group, entries]) => [
    group,
    groupEntries(root, group, entries),
  ]);
  // `shared/` too: a module there could pass a tool on to any importer.
  const candidates = [
    ...sourceFiles(root, "client/src"),
    ...sourceFiles(root, "shared"),
    ...sourceFiles(root, "server/utils/browser-harness"),
  ].filter(
    (path) =>
      !matches(TOOLS, moduleId(path)) &&
      readFileSync(join(root, path), "utf8").includes("playground-tools"),
  );
  const graph = await importGraph(root, [
    ...new Set([...starts.flatMap(([, files]) => files), ...candidates]),
  ]);
  const crossings = starts.flatMap(([group, files]) =>
    findCrossings(graph, files).map((crossing) => ({ group, ...crossing })),
  );
  const found = new Set(crossings.map(key));
  const known = new Set(baseline.map(key));
  return {
    groups: starts.map(([group, files]) => ({
      name: group,
      entries: files.length,
      crossings: crossings.filter((c) => c.group === group).length,
    })),
    crossings,
    unexpected: crossings.filter((crossing) => !known.has(key(crossing))),
    stale: baseline.filter((entry) => !found.has(key(entry))),
    toolImports: candidates
      .filter((from) => !toolImporters.includes(moduleId(from)))
      .flatMap((from) =>
        graph
          .get(from)
          .filter(
            ([to, isPackage]) => !isPackage && matches(TOOLS, moduleId(to)),
          )
          .map(([to]) => ({ from, to })),
      ),
  };
}

async function main() {
  const file = new URL("client-page-import-baseline.json", import.meta.url);
  const baseline = JSON.parse(readFileSync(file, "utf8")).crossings;
  const report = await checkClientPageImports({ baseline });
  for (const { name, entries, crossings } of report.groups) {
    const count = entries ? `${crossings} crossing(s)` : "no modules yet";
    console.log(`[client-page-imports] ${name}: ${count}`);
  }
  const problems = [
    ...report.unexpected.map(
      (c) => `new ${c.rule} crossing in ${c.group}: ${c.chain.join(" > ")}`,
    ),
    ...report.stale.map(
      (e) => `${e.group}: ${e.from} -> ${e.to} no longer occurs; delete it`,
    ),
    ...report.toolImports.map(
      (t) => `${t.from} imports ${t.to}; only PLAYGROUND_TOOL_IMPORTERS may`,
    ),
  ];
  if (problems.length) {
    console.error(
      "[client-page-imports] Reach the surface through the session, ClientPageServices, a page-scoped store or devtools, and keep the baseline exact:",
    );
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
  } else {
    console.log(`[client-page-imports] OK, ${baseline.length} baselined`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
