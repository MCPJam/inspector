/**
 * Finds the backend functions a set of source files names.
 *
 * The app often names a Convex function in a config object rather than at a
 * call site (`requestMutation: "serverQuality:requestServerQuality"`), so
 * the scan includes literals in code, not only arguments to `useQuery` and
 * friends. Exclude JSX placeholder text and CSS classes by context, since
 * other props and even calls inside class expressions can name functions.
 *
 * Inspector CI has no backend checkout, so a literal cannot be checked against
 * the backend's function list. Strings that only look like one are dropped by
 * module prefix (`NOT_BACKEND_PREFIXES` in `map.ts`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** `module:function`, where a module may be a path (`github/checks:list`). */
export const BACKEND_FUNCTION_SHAPE =
  /^[a-z][A-Za-z0-9_]*(\/[A-Za-z0-9_]+)*:[a-z][A-Za-z0-9_]*$/;

const SKIPPED_DIRS = new Set(["__tests__", "__preview__", "__fixtures__"]);

function isSourceFile(name: string): boolean {
  return (
    /\.tsx?$/.test(name) &&
    !name.endsWith(".d.ts") &&
    !/\.(test|spec|stories)\.tsx?$/.test(name)
  );
}

/** Every non-test source file under `dir`. */
export function sourceFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ? [] : sourceFilesUnder(path);
    }
    return isSourceFile(entry.name) ? [path] : [];
  });
}

/** The non-test source files directly in `dir`, without descending. */
export function sourceFilesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isSourceFile(entry.name))
    .map((entry) => join(dir, entry.name));
}

function isJsxDisplayValue(node: ts.Node, classOnly = false): boolean {
  const parent = node.parent;
  if (ts.isParenthesizedExpression(parent)) {
    return isJsxDisplayValue(parent, classOnly);
  }
  // Follow only values contributing classes, never conditions or arbitrary calls.
  if (
    (ts.isConditionalExpression(parent) && parent.condition !== node) ||
    (ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      parent.right === node) ||
    (ts.isCallExpression(parent) &&
      ts.isIdentifier(parent.expression) &&
      parent.expression.text === "cn")
  ) {
    return isJsxDisplayValue(parent, true);
  }
  const attribute = ts.isJsxExpression(parent) ? parent.parent : parent;
  return (
    ts.isJsxAttribute(attribute) &&
    ts.isIdentifier(attribute.name) &&
    (attribute.name.text === "className" ||
      (!classOnly && attribute.name.text === "placeholder"))
  );
}

/** Backend function name → the files (relative to `root`) that name it. */
export function backendNamesIn(
  files: readonly string[],
  root: string,
  notBackendPrefixes: ReadonlySet<string>,
): Map<string, string[]> {
  const found = new Map<string, Set<string>>();
  for (const path of files) {
    const source = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        BACKEND_FUNCTION_SHAPE.test(node.text) &&
        !isJsxDisplayValue(node) &&
        !notBackendPrefixes.has(node.text.slice(0, node.text.indexOf(":")))
      ) {
        const files = found.get(node.text) ?? new Set<string>();
        files.add(relative(root, path));
        found.set(node.text, files);
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return new Map(
    [...found].map(([name, files]) => [name, [...files].sort()] as const),
  );
}
