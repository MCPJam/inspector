import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { join, relative, resolve, sep } from "path";
import { fileURLToPath } from "url";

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
 * AuthKit `useAuth()` result passed to another file, a new `signIn` call
 * inside an allow-listed file, or a name that one file takes from both hooks,
 * gets past it.
 */

const CLIENT_SRC = resolve(fileURLToPath(import.meta.url), "../../..");

const AUTHKIT_IMPORT =
  /(?:from\s+|import\(\s*)["']@workos-inc\/authkit-(?:react|js)["']/;
const AUTH_START =
  /\b(?:signIn|signUp|switchToOrganization|getSignInUrl|getSignUpUrl)\b/;
/** AuthKit entry points that also hash, and that the guarded hook does not wrap. */
const UNWRAPPED_AUTH_START =
  /\b(?:switchToOrganization|getSignInUrl|getSignUpUrl)\b/;

const ALLOWED = new Set([
  "hooks/use-inspector-auth.ts",
  // Plugin-server OAuth: its `signIn` never calls WorkOS.
  "hooks/usePluginServerSignIn.ts",
]);

/** Names destructured from `useInspectorAuth()` start sign-in through the guard. */
const GUARDED_DESTRUCTURE = /\{([^{}]*)\}\s*=\s*useInspectorAuth\(\)/g;
const COMMENT = /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm;

function startsAuthUnguarded(source: string): boolean {
  if (!AUTHKIT_IMPORT.test(source)) return false;
  let code = source.replace(COMMENT, "");
  const guarded = [...code.matchAll(GUARDED_DESTRUCTURE)]
    .flatMap(([, names]) => names.split(",").map((name) => name.trim()))
    .filter((name) => /^\w+$/.test(name));
  code = code.replace(GUARDED_DESTRUCTURE, "");
  for (const name of guarded) {
    code = code.replace(new RegExp(`(?<![.\\w])${name}\\b`, "g"), "");
  }
  return AUTH_START.test(code);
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
            !ALLOWED.has(path) && startsAuthUnguarded(source),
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
    ]) {
      expect(startsAuthUnguarded(sample), sample).toBe(true);
    }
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
