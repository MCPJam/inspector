// Backend collector builds import this file from a sparse Inspector checkout
// and call `mountedRoutes(entry)`. Keep its path, that signature and its
// self-contained imports (typescript and node builtins only) stable.
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

// Loaded on the first parse: a warm cache answers without it (about 300 ms).
let ts;
export const loadTypeScript = () => (ts ??= createRequire(import.meta.url)("typescript"));

const VERBS = ["get", "post", "put", "patch", "delete", "head", "options", "all", "use"];
const join = (left, right) =>
  `${left}/${right}`.replace(/\/+/g, "/").replace(/\/$/, "") || "/";

// Hono's .on() accepts one method or a list. Reject the entire registration
// when any method or the path is dynamic. Never infer routes from traffic.
function literalHttpMounts(args) {
  const [first, path] = args;
  if (
    args.length < 3 ||
    !ts.isStringLiteral(path) ||
    // This is the constrained suffix the Railway collector also understands.
    !cleanTemplate(path.text.replace(/\/:surface\{\(\?:tools\|events\)\}$/, "/:surface"))
  ) return [];
  const methods = ts.isArrayLiteralExpression(first) ? first.elements : [first];
  if (!methods.every((verb) =>
    ts.isStringLiteral(verb) && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(verb.text)
  )) return [];
  return methods.map((verb) => ({ method: verb.text.toLowerCase(), path: path.text }));
}

function cleanTemplate(path) {
  if (path === "/" || path === "/*") return path;
  return typeof path === "string" && /^\/[a-zA-Z0-9_./:-]+(?:\/\*)?$/.test(path) &&
    !path.includes("//") ? path : undefined;
}

// Resolve only earlier constants and one literal suffix in the same module.
function literalPath(value, paths) {
  if (!value) return;
  if (ts.isIdentifier(value)) return paths.get(value.text);
  if (ts.isStringLiteral(value)) return cleanTemplate(value.text);
  const append = (ref, suffix) => {
    if (ts.isIdentifier(ref) && paths.has(ref.text) && suffix.startsWith("/"))
      return cleanTemplate(paths.get(ref.text) + suffix);
  };
  if (ts.isTemplateExpression(value) && value.head.text === "" && value.templateSpans.length === 1) {
    const { expression, literal } = value.templateSpans[0];
    return append(expression, literal.text);
  }
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      ts.isStringLiteral(value.right)) return append(value.left, value.right.text);
}

function fixedList(node) {
  if (ts.isAsExpression(node) && ts.isTypeReferenceNode(node.type) &&
      ts.isIdentifier(node.type.typeName) && node.type.typeName.text === "const") node = node.expression;
  if (!ts.isArrayLiteralExpression(node) || node.elements.length > 100 ||
      !node.elements.every((e) => ts.isStringLiteral(e) &&
        (e.text.startsWith("/") ? cleanTemplate(e.text) : /^[a-zA-Z0-9_./-]*$/.test(e.text)))) return;
  return node.elements.map((e) => e.text);
}

// Match a single loop variable used directly in a route, including the
// two local aliases for the root and the context update operation.
function iterationPath(arg, name, value) {
  const ref = (n) => ts.isIdentifier(n) && n.text === name;
  if (ref(arg)) return cleanTemplate(value);
  if (ts.isStringLiteral(arg)) return cleanTemplate(arg.text);
  if (ts.isTemplateExpression(arg) && arg.templateSpans.length === 1) {
    const { expression, literal } = arg.templateSpans[0];
    if (ref(expression)) return cleanTemplate(arg.head.text + value + literal.text);
  }
  if (ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
      ref(arg.left) && ts.isStringLiteral(arg.right) && arg.right.text === "/")
    return value ? cleanTemplate(value) : "/";
  if (ts.isConditionalExpression(arg) && ts.isBinaryExpression(arg.condition)) {
    const { left, right, operatorToken } = arg.condition;
    if (operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && ref(left) && ts.isStringLiteral(right))
      return iterationPath(right.text === value ? arg.whenTrue : arg.whenFalse, name, value);
  }
}

function loopMounts(loop, lists, routers) {
  const init = loop.initializer;
  if (!ts.isVariableDeclarationList(init) || !(init.flags & ts.NodeFlags.Const) ||
      init.declarations.length !== 1 || !ts.isIdentifier(init.declarations[0].name)) return [];
  const src = loop.expression;
  const values = ts.isIdentifier(src) ? lists.get(src.text) : fixedList(src);
  if (!values) return [];
  if (ts.isBlock(loop.statement) && loop.statement.statements.length !== 1) return [];
  const body = ts.isBlock(loop.statement) ? loop.statement.statements[0] : loop.statement;
  if (!body || !ts.isExpressionStatement(body) || !ts.isCallExpression(body.expression)) return [];
  const call = body.expression;
  if (call.arguments.length < 2 || !ts.isPropertyAccessExpression(call.expression)) return [];
  const { expression, name } = call.expression;
  if (!ts.isIdentifier(expression) || !routers.has(expression.text) || !VERBS.includes(name.text)) return [];
  const paths = values.map((v) => iterationPath(call.arguments[0], init.declarations[0].name.text, v));
  if (paths.some((path) => !path)) return [];
  return paths.map((path) => ({ method: name.text, path }));
}

function newRouter(expr) {
  return ts.isNewExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === "Hono";
}

// Keep the extra rules scoped to direct registrations on the exported
// Hono instance. Never resolve constants across a local scope or a callback.
function staticHonoMounts(tree) {
  const paths = new Map();
  const lists = new Map();
  const routers = new Set();
  const mounts = [];
  const hasHonoImport = (types) => tree.statements.some((statement) => {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== "hono") return false;
    const names = statement.importClause?.namedBindings;
    return (types || !statement.importClause?.isTypeOnly) && names && ts.isNamedImports(names) &&
      names.elements.some((name) => !name.propertyName && (types || !name.isTypeOnly) && name.name.text === "Hono");
  });
  if (!hasHonoImport(true)) return mounts;
  const runtime = hasHonoImport(false);
  const exported = tree.statements.find(ts.isExportAssignment)?.expression;
  for (const statement of tree.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.body && statement.name) {
      const local = new Set();
      for (const { name, type } of statement.parameters)
        if (ts.isIdentifier(name) && type && ts.isTypeReferenceNode(type) &&
            ts.isIdentifier(type.typeName) && type.typeName.text === "Hono") local.add(name.text);
      const returned = statement.body.statements.find(ts.isReturnStatement)?.expression;
      for (const step of statement.body.statements) {
        if (ts.isVariableStatement(step) && (step.declarationList.flags & ts.NodeFlags.Const))
          for (const { name, initializer } of step.declarationList.declarations)
            if (runtime && initializer && newRouter(initializer) && returned && ts.isIdentifier(returned) &&
                ts.isIdentifier(name) && name.text === returned.text) local.add(name.text);
        if (ts.isForOfStatement(step))
          for (const row of loopMounts(step, new Map(), local)) mounts.push({ ...row, owner: statement.name.text });
      }
    }
    if (ts.isVariableStatement(statement) && (statement.declarationList.flags & ts.NodeFlags.Const)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (!ts.isIdentifier(name) || !initializer) continue;
        if (runtime && newRouter(initializer) && exported && ts.isIdentifier(exported) &&
            name.text === exported.text) routers.add(name.text);
        const path = literalPath(initializer, paths);
        if (path) paths.set(name.text, path);
        const list = fixedList(initializer);
        if (list && ts.isAsExpression(initializer)) lists.set(name.text, list);
      }
    }
    if (ts.isForOfStatement(statement)) mounts.push(...loopMounts(statement, lists, routers));
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
    const call = statement.expression;
    if (!ts.isPropertyAccessExpression(call.expression)) continue;
    const receiver = call.expression.expression;
    if (!ts.isIdentifier(receiver) || !routers.has(receiver.text)) continue;
    const method = call.expression.name.text;
    if (method === "on") mounts.push(...literalHttpMounts(call.arguments));
    const arg = call.arguments[0];
    if (call.arguments.length < 2 || !VERBS.includes(method) || ts.isStringLiteral(arg)) continue;
    const path = literalPath(arg, paths);
    if (path) mounts.push({ method, path });
  }
  return mounts;
}

// An imported router name can be rebound locally in a wrapper.
function shadows(fn, name) {
  const binds = (n) => ts.isIdentifier(n) ? n.text === name :
    n.elements.some((e) => !ts.isOmittedExpression(e) && binds(e.name));
  const visit = (node) =>
    ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && binds(node.name)) ||
    (ts.isFunctionDeclaration(node) && node.name?.text === name) ||
    ts.forEachChild(node, visit);
  return ts.forEachChild(fn, visit);
}

function isRebound(node, name) {
  for (let scope = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    if (ts.isFunctionLike(scope) && shadows(scope, name)) return true;
  }
  return false;
}

/** The literal mounts one file declares, in source order. */
function routeFacts(tree) {
  const imports = [];
  const importedNames = {};
  const forwards = [];
  for (const node of tree.statements) {
    if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.exportClause &&
        ts.isNamedExports(node.exportClause) && node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith(".")) {
      for (const item of node.exportClause.elements) {
        if (!item.isTypeOnly && !item.propertyName && /^create\w+Routes$/.test(item.name.text))
          forwards.push({ factory: item.name.text, forward: node.moduleSpecifier.text });
      }
    }
    if (
      !ts.isImportDeclaration(node) ||
      !ts.isStringLiteral(node.moduleSpecifier) ||
      !node.moduleSpecifier.text.startsWith(".")
    )
      continue;
    const clause = node.importClause;
    const names = [];
    if (clause?.isTypeOnly) continue;
    if (clause?.name) names.push(clause.name.text);
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings))
      for (const binding of clause.namedBindings.elements) {
        if (binding.isTypeOnly) continue;
        names.push(binding.name.text);
        if (binding.propertyName) importedNames[binding.name.text] = binding.propertyName.text;
      }
    if (names.length) imports.push([node.moduleSpecifier.text, names]);
  }
  const mounts = [...staticHonoMounts(tree), ...forwards];
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const path = node.arguments[0];
      if (path && ts.isStringLiteral(path) && (path.text.startsWith("/") || path.text === "*")) {
        if (VERBS.includes(method)) mounts.push({ method, path: path.text });
        if (method === "route") {
          const child = node.arguments[1];
          const name =
            child &&
            (ts.isIdentifier(child)
              ? child.text
              : ts.isCallExpression(child) && ts.isIdentifier(child.expression)
                ? child.expression.text
                : "");
          if (name && !isRebound(node, name)) mounts.push({ method, path: path.text, child: name });
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text.startsWith("register") &&
      !isRebound(node, node.expression.text)
    )
      mounts.push({ register: node.expression.text });
    // A mounted factory may return an imported router, for example the
    // hosted XAA wrapper. Follow only that factory's direct return.
    if (ts.isReturnStatement(node) && node.expression && ts.isCallExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) && ts.isBlock(node.parent)) {
      const fn = node.parent.parent;
      const child = node.expression.expression.text;
      if (ts.isFunctionDeclaration(fn) && ts.isSourceFile(fn.parent) && fn.name &&
          /^create\w+Router$/.test(fn.name.text) && /^create\w+Router$/.test(child) &&
          !shadows(fn, child))
        mounts.push({ factory: fn.name.text, child });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { imports, importedNames, mounts };
}

/**
 * Per-file facts keyed by (path, mtimeMs, size). Every lookup re-stats the
 * file, so a long-lived cache re-parses only what changed and never returns a
 * deleted or edited file's old facts. `extract` adds caller facts from the
 * same parse.
 */
export function createSourceCache({ extract, entries = new Map() } = {}) {
  const cache = {
    entries,
    used: new Set(),
    parsed: 0,
    facts(file) {
      const { mtimeMs, size } = statSync(file);
      cache.used.add(file);
      const hit = entries.get(file);
      if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.facts;
      loadTypeScript();
      const tree = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const facts = { ...routeFacts(tree), ...extract?.(tree, file) };
      entries.set(file, { mtimeMs, size, facts });
      cache.parsed++;
      return facts;
    },
  };
  return cache;
}

/** Follow only literal mounts in the source graph, never runtime request paths. */
export function mountedRoutes(entry, cache = createSourceCache(), { markMiddleware = false } = {}) {
  const rows = new Map();
  const seen = new Set();
  const active = new Set();
  const visitModule = (file, prefix, factory = "") => {
    const key = `${file}:${prefix}:${factory}`;
    const frame = `${file}:${factory}`;
    if (seen.has(key) || active.has(frame)) return;
    active.add(frame);
    seen.add(key);
    const facts = cache.facts(file);
    // Resolved per scan, so a newly created target is followed without a re-parse.
    const imports = new Map();
    for (const [specifier, names] of facts.imports) {
      const target = resolve(dirname(file), specifier.replace(/\.js$/, ""));
      const path = [target + ".ts", target + "/index.ts"].find(existsSync);
      if (path) for (const name of names) imports.set(name, path);
    }
    const follow = (name, at) => {
      if (imports.has(name)) visitModule(imports.get(name), at, facts.importedNames?.[name] ?? name);
    };
    for (const mount of facts.mounts) {
      if (mount.owner && mount.owner !== factory) continue;
      if (mount.factory) {
        if (factory !== mount.factory) continue;
        if (mount.forward) {
          const child = resolve(dirname(file), mount.forward.replace(/\.js$/, ".ts"));
          if (existsSync(child) && statSync(child).isFile()) visitModule(child, prefix, factory);
        } else follow(mount.child, prefix);
        continue;
      }
      if (mount.register) {
        follow(mount.register, prefix);
        continue;
      }
      const full = join(prefix, mount.path);
      if (mount.method === "route") {
        follow(mount.child, full);
        continue;
      }
      // The hosted wrapper can supply only the organization-scoped CIMD
      // provider. The unscoped endpoint mounts only with the local provider.
      if (full === "/api/web/xaa/confidential-cimd/client") continue;
      const verb = ["all", "use"].includes(mount.method) ? "ALL" : mount.method.toUpperCase();
      const routeKey = `${verb} ${full}`;
      // Middleware can stop a request, but it cannot establish that the
      // target handler accepts this method. An explicit .all() can.
      const middleware = mount.method === "use";
      if (markMiddleware && middleware && rows.has(routeKey)) continue;
      rows.set(routeKey, { method: verb, path: full, ...(markMiddleware && { middleware }) });
    }
    active.delete(frame);
  };
  const start = resolve(entry);
  visitModule(start, "");
  // Both entry points mount production handlers. The sparse collector
  // build supplies server/ and calls this function with app.ts alone.
  if (start.replaceAll("\\", "/").endsWith("/mcpjam-inspector/server/app.ts")) {
    const sibling = resolve(dirname(start), "index.ts");
    if (existsSync(sibling)) visitModule(sibling, "");
  }
  return [...rows.values()].sort((a, b) =>
    `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`),
  );
}
