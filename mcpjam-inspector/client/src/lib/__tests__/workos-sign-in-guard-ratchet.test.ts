import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { join, relative, resolve, sep } from "path";
import { fileURLToPath } from "url";
import ts from "typescript";

/**
 * Ratchet for PLB-506: every MCPJam account sign-in starts through
 * `useInspectorAuth`. Its guard shows where sign-in works when the page is at
 * an HTTP address, where browsers hide `crypto.subtle` and AuthKit's PKCE hash
 * would throw before WorkOS is reached.
 *
 * If this fails, take `signIn`/`signUp` from `useInspectorAuth`
 * (`@/hooks/use-inspector-auth`) instead of AuthKit's `useAuth`.
 *
 * It reads one file at a time and trusts allow-listed files whole, so an
 * AuthKit `useAuth()` result passed to another file or a new `signIn` call
 * inside an allow-listed file gets past it.
 */

const CLIENT_SRC = resolve(fileURLToPath(import.meta.url), "../../..");

const AUTHKIT_IMPORT =
  /(?:from\s+|import\(\s*)["']@workos-inc\/authkit-(?:react|js)["']/;
const AUTH_START_NAMES = new Set([
  "signIn",
  "signUp",
  "switchToOrganization",
  "getSignInUrl",
  "getSignUpUrl",
]);
/** Methods that `useInspectorAuth()` wraps behind the HTTP guard. */
const GUARDED_HOOK_METHODS = new Set(["signIn", "signUp"]);
/** AuthKit entry points that also hash, and that the guarded hook does not wrap. */
const UNWRAPPED_AUTH_START =
  /\b(?:switchToOrganization|getSignInUrl|getSignUpUrl)\b/;

const ALLOWED = new Set([
  "hooks/use-inspector-auth.ts",
  // Plugin-server OAuth: its `signIn` never calls WorkOS.
  "hooks/usePluginServerSignIn.ts",
]);

function isUseInspectorAuthCall(expr: ts.Expression | undefined): boolean {
  return (
    expr !== undefined &&
    ts.isCallExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "useInspectorAuth"
  );
}

function isScopeBoundary(node: ts.Node): boolean {
  return (
    ts.isBlock(node) ||
    ts.isFunctionLike(node) ||
    ts.isCaseBlock(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isCatchClause(node)
  );
}

function startsAuthUnguarded(source: string, path = "file.tsx"): boolean {
  if (!AUTHKIT_IMPORT.test(source)) return false;

  const sf = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  // Stack of lexical scopes holding names bound from useInspectorAuth().
  const scopes: Set<string>[] = [new Set()];
  let unguarded = false;

  const isGuarded = (name: string): boolean =>
    scopes.some((scope) => scope.has(name));

  const visit = (node: ts.Node): void => {
    if (unguarded) return;

    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      isUseInspectorAuthCall(node.initializer)
    ) {
      const currentScope = scopes[scopes.length - 1];
      for (const element of node.name.elements) {
        const propName = element.propertyName
          ? ts.isIdentifier(element.propertyName)
            ? element.propertyName.text
            : undefined
          : ts.isIdentifier(element.name)
            ? element.name.text
            : undefined;
        const localName = ts.isIdentifier(element.name)
          ? element.name.text
          : undefined;

        if (propName && GUARDED_HOOK_METHODS.has(propName) && localName) {
          currentScope.add(localName);
          if (element.initializer) visit(element.initializer);
        } else {
          visit(element);
        }
      }
      if (node.initializer) visit(node.initializer);
      return;
    }

    if (ts.isIdentifier(node) && AUTH_START_NAMES.has(node.text)) {
      const parent = node.parent;
      const isPropertyAccessName =
        ts.isPropertyAccessExpression(parent) && parent.name === node;
      const isDeclarationName =
        (ts.isBindingElement(parent) &&
          (parent.name === node || parent.propertyName === node)) ||
        (ts.isVariableDeclaration(parent) && parent.name === node) ||
        (ts.isParameter(parent) && parent.name === node) ||
        (ts.isFunctionDeclaration(parent) && parent.name === node) ||
        (ts.isImportSpecifier(parent) &&
          (parent.name === node || parent.propertyName === node));

      if (isPropertyAccessName || isDeclarationName || !isGuarded(node.text)) {
        unguarded = true;
        return;
      }
    }

    if (isScopeBoundary(node)) {
      scopes.push(new Set());
      ts.forEachChild(node, visit);
      scopes.pop();
      return;
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);
  return unguarded;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("WorkOS sign-in guard ratchet (PLB-506)", () => {
  const files = sourceFiles(CLIENT_SRC).map((file) => ({
    path: relative(CLIENT_SRC, file).split(sep).join("/"),
    source: readFileSync(file, "utf8"),
  }));

  it("scans the client source", () => {
    expect(files.map(({ path }) => path)).toContain(
      "hooks/use-inspector-auth.ts",
    );
  });

  it("starts account sign-in only through useInspectorAuth", () => {
    expect(
      files
        .filter(
          ({ path, source }) =>
            !ALLOWED.has(path) && startsAuthUnguarded(source, path),
        )
        .map(({ path }) => path),
    ).toEqual([]);
  });

  it("never uses the AuthKit entry points the guarded hook does not wrap", () => {
    expect(
      files
        .filter(({ source }) => UNWRAPPED_AUTH_START.test(source))
        .map(({ path }) => path),
    ).toEqual([]);
  });

  it("recognizes the shapes it guards against", () => {
    for (const sample of [
      'import { useAuth } from "@workos-inc/authkit-react";\nconst { user, signIn } = useAuth();',
      'import { useAuth as useWorkOS } from "@workos-inc/authkit-react";\nconst auth = useWorkOS();\nawait auth.signUp();',
      'import { createClient } from "@workos-inc/authkit-js";\nlocation.assign(await client.getSignInUrl());',
      'const { createClient } = await import("@workos-inc/authkit-js");\nawait (await createClient(id)).signIn();',
      'import { useAuth } from "@workos-inc/authkit-react";\nconst { signUp } = useInspectorAuth();\nconst { signIn } = useAuth();\nsignIn();',
      'import { useAuth } from "@workos-inc/authkit-react";\nconst { signIn } = useInspectorAuth();\nconst auth = useAuth();\nauth.signIn();',
      'import { useAuth } from "@workos-inc/authkit-react";\nfunction Guarded() {\n  const { signIn } = useInspectorAuth();\n  return useCallback(() => signIn(), [signIn]);\n}\nfunction Unguarded() {\n  const { signIn } = useAuth();\n  return signIn();\n}',
      'import { useAuth } from "@workos-inc/authkit-react";\nfunction A() {\n  const { signIn } = useInspectorAuth();\n}\nfunction B() {\n  signIn();\n}',
    ]) {
      expect(startsAuthUnguarded(sample), sample).toBe(true);
    }
    expect(
      startsAuthUnguarded(
        'import { useAuth } from "@workos-inc/authkit-react";\nconst id = <T>(x: T) => x;\nconst { signIn } = useAuth();\nsignIn();',
        "file.ts",
      ),
    ).toBe(true);
    for (const sample of [
      'import { useAuth } from "@workos-inc/authkit-react";\nconst { user } = useAuth();',
      'import { useInspectorAuth } from "@/hooks/use-inspector-auth";\nconst { signIn } = useInspectorAuth();',
      "// authkit-js mints the verifier when the app calls signIn()",
      'import { useAuth } from "@workos-inc/authkit-react";\nconst { user } = useAuth();\nfunction useStartSignUp() {\n  const { signUp } = useInspectorAuth();\n  // Both writes must land before signUp() navigates away.\n  signUp(options);\n}',
      'import { useAuth } from "@workos-inc/authkit-react";\nconst { user } = useAuth();\nconst { signIn } = useInspectorAuth();\nconst onClick = useCallback(() => signIn(), [signIn]);',
    ]) {
      expect(startsAuthUnguarded(sample), sample).toBe(false);
    }
  });
});
