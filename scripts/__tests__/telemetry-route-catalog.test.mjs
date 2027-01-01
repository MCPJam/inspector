import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { OUTPUTS, buildTelemetryCatalogs, loadCatalogCache } from "../generate-telemetry-catalogs.mjs";
import * as routeCatalog from "../telemetry-route-catalog.mjs";
import { loadTypeScript, mountedRoutes } from "../telemetry-route-catalog.mjs";

test("the route catalog keeps the contract its out-of-repo importer relies on", () => {
  // Backend collector builds import this file alone from a sparse checkout and
  // call `mountedRoutes(entry)`: one required argument, and nothing to resolve
  // beyond Node builtins and `typescript`.
  assert.equal(typeof routeCatalog.mountedRoutes, "function");
  assert.equal(routeCatalog.mountedRoutes.length, 1);
  const ts = loadTypeScript();
  const file = fileURLToPath(new URL("../telemetry-route-catalog.mjs", import.meta.url));
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const specifiers = [];
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
      specifiers.push(node.moduleSpecifier.text);
    // import("x"), require("x") and createRequire(...)("x").
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require") ||
        (ts.isCallExpression(node.expression) && node.expression.expression.getText(source) === "createRequire"))
    )
      specifiers.push(node.arguments[0] && ts.isStringLiteral(node.arguments[0]) ? node.arguments[0].text : "<computed>");
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(specifiers.includes("typescript"), "typescript is loaded through createRequire");
  assert.deepEqual(specifiers.filter((specifier) => !specifier.startsWith("node:") && specifier !== "typescript"), []);
});

test("mount graph composes literal route prefixes and methods", () => {
  const rows = mountedRoutes(fileURLToPath(new URL("../../mcpjam-inspector/server/app.ts", import.meta.url)));
  const keys = rows.map(({ method, path }) => `${method} ${path}`);
  assert.ok(keys.includes("POST /api/web/chat-v2"));
  assert.ok(keys.includes("POST /api/web/tools/execute"));
  assert.ok(keys.includes("POST /api/mcp/chat-v2"));
  assert.ok(keys.includes("GET /api/v1/projects/:projectId/servers/:serverId/accounts"));
  assert.ok(keys.includes("POST /api/v1/organizations/:organizationId/export-destinations/:destinationId/test"));
  assert.ok(keys.includes("GET /api/web/xaa/.well-known/jwks.json"));
  assert.ok(!keys.includes("GET /api/web/xaa/confidential-cimd/client"));
  assert.ok(keys.includes("GET /api/web/xaa/o/:orgId/confidential-cimd/client"));
  assert.ok(keys.includes("GET /api/mcp-cli-config"));
  assert.ok(keys.includes("POST /api/shutdown"));
  assert.ok(keys.includes("GET /api/web-clients/local-connectors"));
  assert.ok(keys.includes("POST /api/v1/projects/:projectId/eval-ingest/runs/iterations"));
  assert.ok(keys.includes("POST /api/v1/chat-sessions/:sessionId/browser/command"));
  assert.ok(keys.includes("POST /api/web/oauth/session"));
  assert.ok(keys.includes("GET /api/v1/projects/:projectId/directory-submissions/:submissionId/packs/compare"));
  const environment = "/api/web/environments/:environmentId/:surface{(?:tools|events)}";
  assert.deepEqual(rows.filter((row) => row.path === environment).map((row) => row.method), ["GET", "POST"]);
  assert.ok(!keys.includes("POST /chat-v2"));
  assert.ok(rows.every(({ path }) => path.startsWith("/") && !path.includes("://")));
});

test("only explicit HTTP methods and route literals count as .on mounts", () => {
  const root = mkdtempSync(join(tmpdir(), "inspector-route-catalog-"));
  const entry = join(root, "fixture.ts");
  try {
    writeFileSync(entry, [
      'import { Hono } from "hono";',
      'const app = new Hono();',
      'export default app;',
      'app.on(["GET", "POST", "POST"], "/environment/:id", handle);',
      'app.on("DELETE", "/resource/:id", handle);',
      'app.on(["GET", dynamic], "/mixed", handle);',
      'app.on(["GET", ...extra], "/spread", handle);',
      'app.on(["GET", "ALL"], "/wildcard", handle);',
      'app.on("GET", computed, handle);',
      'app.on("GET", `/concrete/${id}`, handle);',
      'app.on("GET", "https://private.invalid", handle);',
      'app.on("GET", "//private.invalid", handle);',
      'app.on("GET", "/no-handler");',
      'app.on("GET", "/demo/:mode{(?:a|b)}", handle);',
      'app.on("GET", "/demo/fixed{(?:tools|events)}", handle);',
      'emitter.on("data", "/not-http", callback);',
    ].join("\n"));
    assert.deepEqual(mountedRoutes(entry), [
      { method: "GET", path: "/environment/:id" },
      { method: "POST", path: "/environment/:id" },
      { method: "DELETE", path: "/resource/:id" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("root mounts survive and a loop that can stop early never invents a route", () => {
  const root = mkdtempSync(join(tmpdir(), "inspector-route-catalog-"));
  const entry = join(root, "fixture.ts");
  try {
    writeFileSync(entry, [
      'import { Hono } from "hono";',
      'const app = new Hono();',
      'export default app;',
      'app.on("GET", "/", handle);',
      'app.on("OPTIONS", "/*", handle);',
      'for (const path of ["/", "/ok"]) app.post(path, handle);',
      'for (const path of ["/skip-a", "/skip-b"]) { app.get(path, handle); break; }',
    ].join("\n"));
    assert.deepEqual(mountedRoutes(entry).map((r) => r.method + " " + r.path).sort(), [
      "GET /", "OPTIONS /*", "POST /", "POST /ok",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only static Hono paths and the mounted wrapper contribute templates", () => {
  const root = mkdtempSync(join(tmpdir(), "inspector-const-routes-"));
  const entry = join(root, "entry.ts");
  try {
    writeFileSync(entry, [
      'import { Hono } from "hono";',
      'import { createWebRouter } from "./web.js";',
      'const app = new Hono();',
      'export default app;',
      'const base = "/objects/:id";',
      'const item = `${base}/items/:key`;',
      'app.get(base, handler);',
      'app.patch(item, handler);',
      'app.delete(`${item}/token`, handler);',
      'app.get(`${base}/${request.field}`, handler);',
      'const dynamic = computePath();',
      'app.get(dynamic, handler);',
      'let changing = "/mutable";',
      'app.get(changing, handler);',
      'const fake = "/unrelated";',
      'cache.get(fake, options);',
      'cache.on("GET", "/not-a-route", fn);',
      'function scoped(base) { app.post(base, handler); }',
      'const path = "//private.invalid";',
      'app.get(path, handler);',
      'app.route("/public", createWebRouter());',
    ].join("\n"));
    writeFileSync(join(root, "web.ts"), [
      'import { createOneRouter } from "./one.js";',
      'import { createOtherRouter } from "./other.js";',
      'export function createWebRouter() { return createOneRouter({}); }',
      'export function createUnusedRouter() { return createOtherRouter({}); }',
    ].join("\n"));
    writeFileSync(join(root, "one.ts"), 'router.post("/exchange", handle);');
    writeFileSync(join(root, "other.ts"), 'router.get("/private", handle);');
    assert.deepEqual(mountedRoutes(entry), [
      { method: "GET", path: "/objects/:id" },
      { method: "PATCH", path: "/objects/:id/items/:key" },
      { method: "DELETE", path: "/objects/:id/items/:key/token" },
      { method: "POST", path: "/public/exchange" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("follows finite operations, excluding non-routes and arbitrary path fragments", () => {
  const root = mkdtempSync(join(tmpdir(), "inspector-operations-"));
  try {
    const entry = join(root, "entry.ts");
    writeFileSync(entry, [
      'import { Hono } from "hono";',
      'const app = new Hono();',
      'const spare = new Hono();',
      'export default app;',
      'const base = "/items/:id";',
      'app.get(base + "/versions", handler);',
      'app.get(base + token, handler);',
      'spare.get(base, handler);',
      'app.on("GET", "/private?token=fixture", handler);',
      'app.on("GET", "/hash#fragment", handler);',
      'const values = ["start", "runs/sync"] as const;',
      'for (const value of values) app.post(`/events/${value}`, handler);',
      'for (const path of ["", "/active"]) app.post(path || "/", handler);',
      'for (const operation of ["save", "undo"] as const) {',
      '  app.post(operation === "save" ? "/edit" : `/edit/${operation}`, handler);',
      '}',
      'for (const item of ["ok", source]) app.post(`/secret/${item}`, handler);',
      'for (const item of ["url?phone=123"]) app.post(`/unsafe/${item}`, handler);',
      'for (const name of userValues) app.post(`/${name}`, handler);',
      'for (const name of ["/first"]) app.delete(getPath(name), handler);',
      'function shadow(values) { for (const value of values) app.post(`/dynamic/${value}`, handler); }',
    ].join("\n"));
    const keys = mountedRoutes(entry).map((r) => r.method + " " + r.path);
    assert.deepEqual(keys.sort(), [
      "GET /items/:id/versions", "POST /", "POST /active", "POST /edit",
      "POST /edit/undo", "POST /events/runs/sync", "POST /events/start",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("middleware lists keep the exact refusal template, including params and wildcards", () => {
  const root = mkdtempSync(join(tmpdir(), "inspector-middleware-"));
  const entry = join(root, "app.ts");
  try {
    const paths = [
      "/bench/preflight", "/bench/quotes", "/bench/runs", "/bench/runs/*",
      "/projects/:projectId/servers/:serverId/doctor",
      "/projects/:projectId/servers/:serverId/validate",
    ];
    writeFileSync(entry, [
      'import { Hono } from "hono";',
      'const app = new Hono();',
      'export default app;',
      `for (const path of ${JSON.stringify(paths.slice(0, 4))}) { app.use(path, auth); }`,
      `for (const path of ${JSON.stringify(paths.slice(4))}) app.use(path, limiter);`,
      'for (const path of ["/redacted", "/token?key=:id"]) app.use(path, auth);',
      'for (const path of ["/unsafe/*/tail"]) app.use(path, auth);',
      'for (const path of ["//private.invalid/:secret"]) app.use(path, auth);',
    ].join("\n"));
    assert.deepEqual(mountedRoutes(entry), paths.map((path) => ({ method: "ALL", path })));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a wrapper cannot follow a shadow, type-only import or back edge", () => {
  const root = mkdtempSync(join(tmpdir(), "inspector-wrapper-"));
  const entry = join(root, "app.ts");
  try {
    writeFileSync(entry, [
      'import { createOuterRouter as createMountedRouter } from "./outer.js";',
      'import { createShadowRouter, createTypeRouter } from "./skip.js";',
      'app.route("/first", createMountedRouter());',
      'app.route("/second", createMountedRouter());',
      'app.route("/shadow", createShadowRouter());',
      'app.route("/type", createTypeRouter());',
      'function wire(createMountedRouter) { app.route("/wrong", createMountedRouter()); }',
      'function local() { const createMountedRouter = fake; app.route("/wrong-local", createMountedRouter()); }',
    ].join("\n"));
    writeFileSync(join(root, "outer.ts"), [
      'import { createChildRouter } from "./inner.js";',
      'export function createOuterRouter() { return createChildRouter({}); }',
    ].join("\n"));
    writeFileSync(join(root, "skip.ts"), [
      'import { createChildRouter, type createAnotherRouter } from "./inner.js";',
      'export function createShadowRouter() { const createChildRouter = getHelper(); return createChildRouter({}); }',
      'export function createTypeRouter() { return createAnotherRouter({}); }',
    ].join("\n"));
    writeFileSync(join(root, "inner.ts"), [
      'import { createOuterRouter } from "./outer.js";',
      'child.get("/page", handler);',
      'child.route("/cycle", createOuterRouter());',
    ].join("\n"));
    const cache = routeCatalog.createSourceCache();
    let reads = 0;
    const bounded = { facts(file) { assert.ok(++reads < 30, "recursive mount"); return cache.facts(file); } };
    const rows = mountedRoutes(entry, bounded);
    assert.deepEqual(rows.map((r) => r.path), ["/first/page", "/second/page"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("diagnostic names include unique sorted events and literal logger messages", () => {
  const catalog = JSON.parse(buildTelemetryCatalogs({ cache: loadCatalogCache() })[OUTPUTS.inspector]);
  assert.deepEqual(catalog.events, [...new Set(catalog.events)].sort());
  assert.ok(catalog.events.every((name) => catalog.messages.includes(name)));
  assert.ok(catalog.messages.includes("[host-runtime-config] network error"));
});
