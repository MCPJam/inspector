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
 * longer occurs, so the baseline only shrinks. A crossing into a Playground
 * tool fails whatever the baseline says: the page gets tools only from its
 * `devtools` handle.
 */
import { build, transform } from "esbuild";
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

/** The handle's own folder, which the page may name only as a type. */
const TOOLS = "@/components/playground-tools/**";
const HANDLE =
  "client/src/components/playground-tools/playground-tools-handle.ts";
/** The views a mount site passes the handle: the full set, and a replay's. */
const VIEW_MAPS = [
  "client/src/components/playground-tools/tool-views.ts",
  "client/src/components/playground-tools/replay-views.ts",
];

/** `shared/playground-tool-modules.ts`: where each Playground tool lives. */
async function loadToolModules() {
  const file = new URL(
    "../../shared/playground-tool-modules.ts",
    import.meta.url,
  );
  const { code } = await transform(readFileSync(file, "utf8"), {
    loader: "ts",
    format: "esm",
  });
  const loaded = await import(
    `data:text/javascript,${encodeURIComponent(code)}`
  );
  return loaded.PLAYGROUND_TOOL_MODULES;
}
const PLAYGROUND_TOOL_MODULES = await loadToolModules();

/** `@/` module paths without extension (a folder matches its `index`), or
 *  package names. A trailing `/**` matches everything below. */
export const FORBIDDEN = {
  "playground-tool": [TOOLS, ...Object.values(PLAYGROUND_TOOL_MODULES).flat()],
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
 * surfaces that make their handle where they mount the conversation. The
 * Playground makes its handle around its rails and center together.
 */
export const PLAYGROUND_TOOL_IMPORTERS = [
  "@/components/playground/PlaygroundTab",
  "@/components/evals/eval-live-chat-panel",
  "@/components/evals/trace-viewer",
];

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

/** The Playground tool whose module `path` is; none for the handle's folder. */
function toolOf(path) {
  const id = moduleId(path);
  return Object.keys(PLAYGROUND_TOOL_MODULES).find((tool) =>
    PLAYGROUND_TOOL_MODULES[tool].some((pattern) => matches(pattern, id)),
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

/**
 * Crossings reachable from `entries`, each with the first chain found. The walk
 * stops at the first forbidden module on each path. With `toolsOnly` it goes on
 * past every boundary but a Playground tool's and records only the tools, so a
 * tool behind a baselined crossing is found too.
 */
function findCrossings(graph, entries, { toolsOnly = false } = {}) {
  const crossings = new Map();
  for (const entry of entries) {
    const parent = new Map([[entry, null]]);
    const queue = [entry];
    for (let i = 0; i < queue.length; i += 1) {
      const from = queue[i];
      for (const [to, isPackage = false] of graph.get(from) ?? []) {
        const rule = forbiddenRule(to, isPackage);
        const stop = rule && (!toolsOnly || rule === "playground-tool");
        if (stop && !crossings.has(`${from}\0${to}`)) {
          const chain = [to];
          for (let at = from; at; at = parent.get(at)) chain.unshift(at);
          crossings.set(`${from}\0${to}`, { from, to, rule, chain });
        } else if (!stop && !isPackage && !parent.has(to)) {
          parent.set(to, from);
          queue.push(to);
        }
      }
    }
  }
  return [...crossings.values()];
}

/** The first import chain from `start` to a module `hit` accepts, if any. */
function chainTo(graph, start, hit) {
  const parent = new Map();
  const queue = [start];
  for (let i = 0; i < queue.length; i += 1) {
    for (const [to, isPackage] of graph.get(queue[i]) ?? []) {
      if (isPackage || parent.has(to)) continue;
      parent.set(to, queue[i]);
      if (hit(to)) {
        const chain = [to];
        for (let at = queue[i]; at !== start; at = parent.get(at)) {
          chain.unshift(at);
        }
        return [start, ...chain];
      }
      queue.push(to);
    }
  }
}

const key = ({ group, from, to }) => `${group}\0${from}\0${to}`;
const isTool = (crossing) => crossing.rule === "playground-tool";

/**
 * Walks each group, every importer of `playground-tools/**`, the handle and
 * the view maps its mount sites pass it.
 */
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
  const views = VIEW_MAPS.filter((map) => existsSync(join(root, map)));
  const handle = existsSync(join(root, HANDLE)) ? [HANDLE] : [];
  const graph = await importGraph(root, [
    ...new Set([
      ...starts.flatMap(([, files]) => files),
      ...candidates,
      ...views,
      ...handle,
    ]),
  ]);
  const crossings = starts.flatMap(([group, files]) => {
    const first = findCrossings(graph, files);
    const seen = new Set(first.map(({ from, to }) => `${from}\0${to}`));
    // A Playground tool behind a baselined crossing fails as well.
    const behind = findCrossings(graph, files, { toolsOnly: true }).filter(
      ({ from, to }) => !seen.has(`${from}\0${to}`),
    );
    return [...first, ...behind].map((crossing) => ({ group, ...crossing }));
  });
  const found = new Set(crossings.map(key));
  const known = new Set(baseline.map(key));
  return {
    groups: starts.map(([group, files]) => ({
      name: group,
      entries: files.length,
      crossings: crossings.filter((c) => c.group === group).length,
    })),
    crossings,
    unexpected: crossings.filter((c) => !isTool(c) && !known.has(key(c))),
    // Each fails even when baselined: no entry can admit a Playground tool.
    tools: crossings.filter(isTool).map((c) => ({ ...c, tool: toolOf(c.to) })),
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
    // A view drawn from a module no tool lists leaves that module open.
    unlistedViews: views.flatMap((from) =>
      graph
        .get(from)
        .filter(
          ([to, isPackage]) => !isPackage && !matches(TOOLS, moduleId(to)),
        )
        .filter(([to]) => !toolOf(to))
        .map(([to]) => ({ from, to })),
    ),
    // The handle names its views only as types, so loading it loads no tool,
    // and a view map no view loads back is never half-loaded when used.
    loads: [
      ...handle.map((from) =>
        chainTo(graph, from, (to) => views.includes(to) || !!toolOf(to)),
      ),
      ...views.map((map) => chainTo(graph, map, (to) => to === map)),
    ].filter(Boolean),
  };
}

/** What the check prints for each failure in a report. */
export function describeProblems(report) {
  return [
    ...report.tools.map(({ tool, to, group, chain }) =>
      tool
        ? `Playground tool "${tool}" (${to}) is reachable from ${group}: ${chain.join(" > ")}. Draw it from devtools.view("${tool}"); a Playground tool is never baselined`
        : `the devtools handle's ${to} is reachable from ${group}: ${chain.join(" > ")}. Import the handle only as a type`,
    ),
    ...report.unexpected.map(
      (c) => `new ${c.rule} crossing in ${c.group}: ${c.chain.join(" > ")}`,
    ),
    ...report.stale.map(
      (e) => `${e.group}: ${e.from} -> ${e.to} no longer occurs; delete it`,
    ),
    ...report.toolImports.map(
      (t) => `${t.from} imports ${t.to}; only PLAYGROUND_TOOL_IMPORTERS may`,
    ),
    ...report.unlistedViews.map(
      (v) =>
        `${v.from} draws a view from ${v.to}; list it in shared/playground-tool-modules.ts`,
    ),
    ...report.loads.map((chain) =>
      chain[0] === chain.at(-1)
        ? `${chain[0]} is loaded back by a view it draws: ${chain.join(" > ")}. A view must not import its own view map`
        : `the devtools handle loads ${chain.at(-1)}: ${chain.join(" > ")}. It imports views only as types; its mount site passes them`,
    ),
  ];
}

async function main() {
  const file = new URL("client-page-import-baseline.json", import.meta.url);
  const baseline = JSON.parse(readFileSync(file, "utf8")).crossings;
  const report = await checkClientPageImports({ baseline });
  for (const { name, entries, crossings } of report.groups) {
    const count = entries ? `${crossings} crossing(s)` : "no modules yet";
    console.log(`[client-page-imports] ${name}: ${count}`);
  }
  const problems = describeProblems(report);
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
