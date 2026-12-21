// Bundles the eval browser harness page runtime (server/utils/browser-harness/
// host-page.ts) into a self-contained browser IIFE, emitted as a generated TS
// const that the Node harness injects into the Playwright page. Mirrors the
// `bundle:sandbox-proxies` pattern (generated .ts consumed at runtime, wired
// into `pretest` + `build`). Auto-generated output is gitignored.
import { build } from "esbuild";
import { createHash } from "crypto";
import { fileURLToPath } from "url";
import { dirname, join, resolve } from "path";
import { writeFileSync, readFileSync } from "fs";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import {
  clientPageBundleOverBudget,
  pageBundleOverBudget,
} from "./browser-harness-budget.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const inspectorRoot = join(__dirname, "..");
const clientSrc = resolve(inspectorRoot, "client/src");
const sharedDir = resolve(inspectorRoot, "shared");

const appVersion = JSON.parse(
  readFileSync(resolve(inspectorRoot, "package.json"), "utf8"),
).version;

const entry = resolve(
  inspectorRoot,
  "server/utils/browser-harness/host-page.ts",
);
const outputTsPath = resolve(
  inspectorRoot,
  "server/utils/browser-harness/HarnessPageBundle.generated.ts",
);

// Resolve the client-side `@/` and `@/shared` path aliases the way the client
// tsconfig/vite does, so host-app-bridge.ts (and its transitive imports)
// resolve from the server-located entry.
const aliasPlugin = {
  name: "mcpjam-client-alias",
  setup(b) {
    // HostStyledShell imports the same preset logos as Playground. Embed local
    // public assets so the isolated capture requires no new network permission.
    b.onResolve({ filter: /^\/[^/]+\.(png|svg)$/ }, (args) => ({
      path: resolve(inspectorRoot, "client/public", args.path.slice(1)),
    }));
    // As the client's Vite config does, so the page never needs a
    // widget-react build.
    b.onResolve({ filter: /^@mcpjam\/widget-react$/ }, () => ({
      path: resolve(inspectorRoot, "../widget-react/src/index.ts"),
    }));
    b.onResolve({ filter: /^@\// }, async (args) => {
      const rewritten = args.path.startsWith("@/shared/")
        ? resolve(sharedDir, args.path.slice("@/shared/".length))
        : resolve(clientSrc, args.path.slice("@/".length));
      // Delegate to esbuild's resolver so extension + index resolution runs.
      const r = await b.resolve(rewritten, {
        kind: args.kind,
        resolveDir: dirname(rewritten),
      });
      if (r.errors.length) return { errors: r.errors };
      return { path: r.path, external: r.external };
    });
  },
};

async function bundle(entryPoint) {
  return build({
    entryPoints: [entryPoint],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    outfile: "harness.js",
    jsx: "automatic",
    define: {
      "import.meta.env": JSON.stringify({
        VITE_DISABLE_POSTHOG_LOCAL: "true",
        PROD: false,
        MODE: "test",
      }),
      // As Vite defines it for the client: the MCP Apps renderer's host version.
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    external: ["crypto"],
    loader: { ".png": "dataurl", ".svg": "dataurl" },
    legalComments: "none",
    // Every swarm and eval run pushes this script into its own browser.
    minify: true,
    plugins: [aliasPlugin],
    // Resolve .ts/.tsx without explicit extensions, matching the client.
    resolveExtensions: [".ts", ".tsx", ".mjs", ".js", ".json"],
    logLevel: "warning",
  });
}

/**
 * The page script with its stylesheet inlined: the same client stylesheet and
 * compiler Playground uses. esbuild alone leaves @theme/@apply and Tailwind
 * utilities inert in the detached page.
 */
async function withStyles(result, name) {
  const script = result.outputFiles.find((file) =>
    file.path.endsWith(".js"),
  )?.text;
  const css =
    result.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "";
  if (!script) throw new Error(`${name} JavaScript output missing`);
  const hostCss = await postcss([
    tailwind({ base: inspectorRoot, optimize: { minify: true } }),
  ]).process(
    `${readFileSync(resolve(clientSrc, "index.css"), "utf8")}\n${css}`,
    { from: resolve(clientSrc, "index.css") },
  );
  return `(function(){const style=document.createElement("style");style.textContent=${JSON.stringify(
    hostCss.css,
  )};document.head.appendChild(style);})();\n${script}`;
}

try {
  const [result, controls, clientPage] = await Promise.all([
    bundle(entry),
    bundle(resolve(inspectorRoot, "server/utils/browser-harness/client-control-view.tsx")),
    bundle(resolve(inspectorRoot, "server/utils/browser-harness/client-page-host.tsx")),
  ]);
  const controlsScript = controls.outputFiles.find((file) => file.path.endsWith(".js"))?.text;
  if (!controlsScript) throw new Error("Client controls JavaScript output missing");
  const controlsCss = controls.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "";
  // The controls keep their own pass: their stylesheet is appended after the
  // page's, so it re-declares the client theme over any host style.
  const controlStyles = await postcss([
    tailwind({ base: inspectorRoot, optimize: { minify: true } }),
  ]).process(
    `${readFileSync(resolve(clientSrc, "index.css"), "utf8")}
${controlsCss}`,
    { from: resolve(clientSrc, "index.css") },
  );
  const js = await withStyles(result, "Harness");
  const clientPageJs = await withStyles(clientPage, "Client page");
  const overBudget =
    pageBundleOverBudget(Buffer.byteLength(js)) ??
    clientPageBundleOverBudget(Buffer.byteLength(clientPageJs));
  if (overBudget) throw new Error(overBudget);
  // Each turn of a run on the client page carries it beside the page's
  // version, so two builds of one version stay apart (shared/client-page-version.ts).
  const clientPageHash = `sha256:${createHash("sha256").update(clientPageJs).digest("hex")}`;
  const outputContent = `// This file is auto-generated by scripts/bundle-browser-harness.mjs
// Do not edit directly — modify server/utils/browser-harness/host-page.ts.
/* eslint-disable */

export const HARNESS_PAGE_BUNDLE = ${JSON.stringify(js)};
export const HARNESS_CLIENT_PAGE_BUNDLE = ${JSON.stringify(clientPageJs)};
export const HARNESS_CLIENT_PAGE_BUNDLE_HASH = ${JSON.stringify(clientPageHash)};
export const HARNESS_CLIENT_CONTROL_BUNDLE = ${JSON.stringify(controlsScript)};
export const HARNESS_CLIENT_CONTROL_CSS = ${JSON.stringify(controlStyles.css)};
`;
  writeFileSync(outputTsPath, outputContent);
  process.stdout.write(
    `Bundled browser harness page (${(js.length / 1024).toFixed(1)} KiB) and client page (${(clientPageJs.length / 1024).toFixed(1)} KiB)\n`,
  );
} catch (error) {
  process.stderr.write(
    `Failed to bundle browser harness page: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(1);
}
