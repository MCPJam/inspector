/**
 * The slop patterns the ratchet counts. `measure.mjs` reports them across the
 * repo, `ratchet.mjs` fails a PR whose changed files add more than they
 * remove, and `check-file.mjs` reports them on one file as an agent edits it.
 * All three read this list, so a rule added here is enforced everywhere.
 *
 * Most are text counts. A rule that has to tell code from comments, strings
 * or JSX text reads the syntax tree from `parse.mjs`. A rule earns its place
 * by being cheap, stable and hard to hit by accident; anything that needs
 * types belongs in ESLint instead.
 */

import { parse, typescript, walk } from "./parse.mjs";
import { extractUiStrings, isUiFile } from "./ui-strings.mjs";
import {
  countHandBuiltErrorBoxes,
  countRawErrorMessageDisplay,
  countValidationToasts,
  isClientNonCentralErrorFile,
  isClientNonCentralErrorTsx,
} from "./error-rules.mjs";

const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py)$/;

const EXCLUDED_PATH =
  /(?:^|\/)(?:node_modules|dist|build|coverage|\.next|__tests__|__mocks__|__fixtures__|fixtures|e2e|tests?)\//;

// `scripts/slop/` is excluded because it spells out the patterns it counts.
// Python can't import a dotted module name, so generated Python lives in a
// `_generated/` package instead of `*.generated.py` files.
const EXCLUDED_FILE =
  /\.(?:test|spec|stories|bundled|generated)\.[^/]+$|\.d\.ts$|(?:^|\/)vendor\/|^scripts\/slop\/|(?:^|\/)_generated\/[^/]+\.py$/;

/** Hand-written, non-test source. Tests are measured separately, not here. */
export function isMeasuredFile(path) {
  return (
    SOURCE_EXTENSIONS.test(path) &&
    !EXCLUDED_PATH.test(path) &&
    !EXCLUDED_FILE.test(path)
  );
}

const SERVER_PATH = /^mcpjam-inspector\/server\//;
const CLIENT_PATH = /^mcpjam-inspector\/client\//;

/** A comment line: `//`, or a line inside a block comment that starts with `*`. */
const COMMENT_LINE = /^\s*(?:\/\/|\/?\*)/;

/**
 * MCP protocol and MCP Apps versions are dates, and comments cite them to
 * explain era-specific behavior. They are not history, so the history rule
 * removes them first. Add a version here when the SDK starts using it.
 */
export const PROTOCOL_VERSIONS = [
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-01-26",
  "2026-07-28",
];

const PROTOCOL_VERSION = new RegExp(PROTOCOL_VERSIONS.join("|"), "g");

function stripProtocolVersions(text) {
  return text.replace(PROTOCOL_VERSION, "");
}

const HISTORY =
  /(?:(?:^|[^\w&])#\d{3,5}\b|\bPR\s*#?\d{3,5}\b|\b20\d\d-\d\d-\d\d\b)/;

function countMatches(text, regex) {
  return text.match(regex)?.length ?? 0;
}

const EFFECTS = new Set(["useEffect", "useLayoutEffect"]);

const TIMERS = new Set([
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "requestIdleCallback",
]);

/**
 * Calls to one of `names`, bare or as a member (`window.setTimeout`). They
 * are read from the syntax tree, so a call named in a comment, a string, a
 * regex literal or JSX text does not count.
 */
function countCalls(path, text, names) {
  const { isCallExpression, isIdentifier, isPropertyAccessExpression } =
    typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (!isCallExpression(node)) return;
    const callee = isPropertyAccessExpression(node.expression)
      ? node.expression.name
      : node.expression;
    if (isIdentifier(callee) && names.has(callee.text)) count += 1;
  });
  return count;
}

/** `catch` clauses whose block has no statement but has a comment. */
function countCommentOnlyCatches(path, text) {
  const { isCatchClause } = typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (!isCatchClause(node) || node.block.statements.length) return;
    // A block with no statement holds only whitespace and comments.
    if (/\S/.test(text.slice(node.block.getStart() + 1, node.block.end - 1))) {
      count += 1;
    }
  });
  return count;
}

function countCommentLines(text, regex) {
  let count = 0;
  for (const line of text.split("\n")) {
    if (COMMENT_LINE.test(line) && regex.test(line)) count += 1;
  }
  return count;
}

/**
 * A comment that justifies a workaround instead of fixing its cause: a named
 * hack, a wait for React or the browser to catch up, a deferral by a frame or
 * tick, or a cause nobody understood. A hack or workaround that the comment
 * says is avoided ("not", "without", "prevent") does not count.
 */
const WORKAROUND =
  /(?<!\b(?:not|no|without|avoid(?:s|ed|ing)?|prevent(?:s|ed|ing)?)\b[^.]{0,30})\b(?:hack(?:s|y|ish)?|workarounds?)\b|\b(?:wait|yield|defer|delay)(?:s|ed|ing)?\b[^.]{0,40}\b(?:React|the DOM|the browser)\b[^.]{0,30}\b(?:commit|flush|paint|render|settle|catch(?:es)? up)|\b(?:wait|yield|defer|delay)(?:s|ed|ing)?\b[^.]{0,30}\b(?:one|a|the next|another) (?:frame|tick|paint)\b|\b(?:for (?:some|whatever) reason|no idea why|not sure why)\b/i;

/**
 * A comment that admits a compromise: a failure tolerated (a swallowed
 * error), a guard for a case believed impossible (belt-and-braces, or a
 * defensive guard beside `NOT_EXPECTED`), or a shortcut taken on purpose
 * (deliberately loose, lossy or duplicated). "Best-effort" is left out: it is
 * the usual name here for a fallback chosen on purpose. The bare words
 * "deliberately", "intentionally" and "swallow" mostly explain real decisions
 * or describe input handling here, so each is matched only next to the words
 * that make it a concession.
 */
const COMPROMISE =
  /(?<!\bnot (?:a |as )?)\bbelt[- ]and[- ](?:braces|suspenders)\b|\b(?:deliberately|intentionally|on purpose)\W+(?:swallow(?:s|ed|ing)?|loose|lossy|duplicat(?:e|es|ed|ing)|(?:ignor(?:e|es|ed|ing)|skip(?:s|ped|ping)?)\W+(?:the |any |this |that |its |a )?(?:errors?|failures?|rejections?|exceptions?|throws?))\b|\bswallow(?:s|ed|ing)?\W+(?:on purpose|deliberately|intentionally)\b|^\s*(?:\/\/|\/\*)\s*swallow\b/i;

const DEFENSIVE =
  /(?<!\bnot (?:a |as )?)\bdefensive(?::|(?:ly)?\s+(?:guard|branch|check|fallback|invariant|default|catch|continue|skip|clamp|re-?check|no-?op|mixed-version)(?:s|es|ed)?\b)/;

/**
 * A claim that the guarded case does not happen. "Defensive check for null"
 * only says what a check does; the same line saying null cannot get there is
 * what makes the guard a concession instead of handling a real input.
 */
const NOT_EXPECTED =
  /\bshould(?:n't|\s+not|\s+never)\b|\bnever\s+(?:happens?|throws?|occurs?|reach(?:es|ed)?)\b|\b(?:can(?:'t|not)|won't)\s+happen\b|\b(?:unreachable|impossible|unexpected|in practice)\b|\bjust\s+in\s+case\b|\b(?:already|should be)\s+(?:guarded|covered|handled|checked|validated|filtered|rejected|caught|ruled out)\b|\b(?:types?|callers?|schemas?|validators?)\s+(?:already\s+)?(?:reject|rule out|prevent|guarantee|exclude)/;

const WORKAROUND_OR_COMPROMISE = new RegExp(
  `${WORKAROUND.source}|${COMPROMISE.source}|(?:${DEFENSIVE.source}).*(?:${NOT_EXPECTED.source})|(?:${NOT_EXPECTED.source}).*(?:${DEFENSIVE.source})`,
  "i",
);

/**
 * A link to one third-party bug: an issue or PR number outside `MCPJam/`, or
 * a bug id. A workaround forced by someone else's bug cannot be fixed here,
 * and the link is how a reader knows when to remove it. A tracker's home or
 * docs page names no bug, and our own issues are ours to fix.
 */
const UPSTREAM_ISSUE =
  /https?:\/\/(?!(?:www\.)?github\.com\/mcpjam\/)[^\s"'`)>\]]*?(?:\/(?:issues|pull|bugs?)\/\d+|\/show_bug\.cgi\?(?:[^\s"'`)>\]#]*&)?id=\d+|crbug\.com\/\d+)/i;

const INDENT = /[ \t]*/y;

/**
 * Lines whose first character sits in a real comment, read from the syntax
 * tree so a `//` inside a string, a template or JSX text is not one, mapped
 * to the comment text on that line so code after a block comment closes is
 * never matched. The scan runs before and after every node and inside every
 * bracket, which also reaches a comment before a closing brace, where no
 * node starts.
 */
function commentLines(path, text) {
  const ts = typescript();
  const tree = parse(path, text);
  const ranges = new Map();
  const jsxText = [];
  const scan = (pos) => {
    for (const range of ts.getLeadingCommentRanges(text, pos) ?? []) {
      ranges.set(range.pos, range);
    }
  };
  walk(tree, (node) => {
    if (ts.isJsxText(node)) {
      jsxText.push(node);
      return;
    }
    scan(node.pos);
    scan(node.end);
    const start = node.getStart(tree);
    if (!ts.isToken(node) && "{([".includes(text[start])) scan(start + 1);
  });
  const lineStarts = tree.getLineStarts();
  const starts = new Set();
  const content = new Map();
  const sorted = [...ranges.values()].sort((a, b) => a.pos - b.pos);
  for (const { pos, end } of sorted) {
    if (jsxText.some((node) => pos >= node.pos && pos < node.end)) continue;
    const first = tree.getLineAndCharacterOfPosition(pos).line;
    const last = tree.getLineAndCharacterOfPosition(end).line;
    for (let line = first; line <= last; line += 1) {
      INDENT.lastIndex = lineStarts[line];
      const at = lineStarts[line] + INDENT.exec(text)[0].length;
      if (at >= pos && at < end) starts.add(line);
      const piece = text.slice(
        Math.max(pos, lineStarts[line]),
        Math.min(end, lineStarts[line + 1] ?? text.length),
      );
      content.set(line, `${content.get(line) ?? ""} ${piece}`);
    }
  }
  return new Map([...starts].map((line) => [line, content.get(line)]));
}

/**
 * Comment lines matching `regex`, except in a run of comment lines that links
 * `exempt`. Each line is matched on its own, so a claim split across two
 * lines ("Defensive check" / "This cannot happen") does not count.
 */
function countUnexemptCommentLines(path, text, regex, exempt) {
  const comments = commentLines(path, text);
  let count = 0;
  let block = 0;
  let exempted = false;
  for (const index of text.split("\n").keys()) {
    const line = comments.get(index);
    if (line === undefined) {
      if (!exempted) count += block;
      block = 0;
      exempted = false;
      continue;
    }
    if (exempt.test(line)) exempted = true;
    if (regex.test(line)) block += 1;
  }
  return exempted ? count : count + block;
}

/** Strings of user-facing copy in a UI file that match `regex`. */
function countCopy(text, regex) {
  return extractUiStrings(text).filter((item) => regex.test(item.text)).length;
}

/** Words that sell instead of saying what happens. `harness` is a domain term here. */
const FILLER =
  /\b(?:leverage|seamless(?:ly)?|robust|effortless(?:ly)?|empower|streamline|delve|supercharge|elevate|cutting-edge|game[- ]chang(?:er|ing)|revolutioni[sz]e|utili[sz]e)\b/i;

/**
 * An error that opens by saying nothing about what failed. A next step after
 * it ("please try again") does not rescue it: the user still cannot tell what
 * happened, which is the case the copy standard asks every error to cover.
 */
const VAGUE_ERROR =
  /^(?:oops|whoops|uh[- ]oh|something went wrong|an? (?:unexpected |unknown )?error (?:has )?occurred|unknown error|error occurred)\b/i;

const HEX = "#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\\w-])";

/**
 * A hex color in a string whose role is a color, alone or after a space
 * (`"1px solid #e4e4e7"`).
 */
const HEX_VALUE = new RegExp(`(?<![^\\s(,:[_])${HEX}`, "g");

/** A string that is one hex color and nothing else. */
const HEX_ONLY = new RegExp(`^\\s*${HEX}\\s*$`);

/**
 * A hex color in any string where CSS or Tailwind holds it: a Tailwind
 * arbitrary value (`bg-[#fff]`) or a color-bearing CSS declaration
 * (`border: 1px solid #ccc`, `--host-bg: #000`).
 */
const HEX_IN_CSS = new RegExp(
  `(?:[[_]|(?:^|[\\s;{])(?:--[\\w-]+|[a-z-]*(?:color|background|border|fill|stroke|shadow|outline)[a-z-]*)\\s*:[^;:]*?)${HEX}`,
  "g",
);

/** Words in a prop, property or variable name that say it holds colors or classes. */
const COLOR_WORDS = new Set(
  "color colors colour colours fill stroke background bg fg foreground border shadow outline ring tint accent palette theme style styles class gradient stop glow hue".split(
    " ",
  ),
);

/** Words in a name that say a `#...` value is a link, an id or a label. */
const NOT_COLOR_WORDS = new Set(
  "href to id hash anchor target key label title alt placeholder path url link route selector".split(
    " ",
  ),
);

/**
 * A color function with a literal first channel; `hsl(var(--x))` is a token.
 * `_` may precede it, as inside `shadow-[0_1px_2px_rgba(0,0,0,0.3)]`.
 */
const COLOR_FUNCTION =
  /(?<![A-Za-z0-9-])(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb)\(\s*[\d.]/g;

/** A Tailwind color utility on the default palette, with any variant prefix. */
const PALETTE_CLASS =
  /(?<![\w-])(?:bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|outline|divide|from|via|to|fill|stroke|decoration|placeholder|caret|accent|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/g;

/**
 * Other hosts' design tokens, host styles and brand tints (ChatGPT, Claude,
 * ...), copied verbatim so a widget and its host chrome look as they do
 * there. They define someone else's palette, so MCPJam's roles cannot
 * replace them, and adding a host template must not trip the ratchet.
 */
const HOST_PALETTE_PATH =
  /^mcpjam-inspector\/client\/src\/(?:config\/[\w-]+-client-context\.ts$|lib\/client-styles\/|lib\/host-ui-metadata\.ts$)/;

const isClientColorCode = (path) =>
  CLIENT_PATH.test(path) && !HOST_PALETTE_PATH.test(path);

/**
 * Whether the names a string is assigned to say it holds a color
 * (`"color"`) or a link, id or label (`"not-color"`). The nearest name with
 * a role word decides, so `href` inside a `theme` object is a link. The
 * words of a name split on case (`termBg` gives `term`, `bg`).
 */
function nameRole(node) {
  const ts = typescript();
  for (let at = node.parent; at && !ts.isStatement(at); at = at.parent) {
    if (ts.isFunctionLike(at) || ts.isSourceFile(at)) break;
    const name =
      ts.isPropertyAssignment(at) ||
      ts.isJsxAttribute(at) ||
      ts.isVariableDeclaration(at) ||
      ts.isParameter(at)
        ? at.name
        : ts.isBinaryExpression(at) &&
            at.operatorToken.kind === ts.SyntaxKind.EqualsToken
          ? at.left
          : undefined;
    if (!name) continue;
    const spaced = name.getText().replace(/([a-z\d])([A-Z])/g, "$1 $2");
    const words = spaced.toLowerCase().split(/[^a-z\d]+/);
    if (words.some((word) => COLOR_WORDS.has(word))) return "color";
    if (words.some((word) => NOT_COLOR_WORDS.has(word))) return "not-color";
  }
  return undefined;
}

/**
 * Literal colors in the strings and template text of a JS/TS/JSX/TSX file.
 * Comments and JSX text are prose, so "order #4521" there never counts. A
 * hex counts where CSS holds it, in a string whose name says it holds colors
 * or classes, or as a whole string unless its name says it is a link, an id
 * or a label, so `href="#feed"` and `"Order: #4521"` do not count.
 */
function countColorLiterals(path, text) {
  const ts = typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (!ts.isStringLiteralLike(node) && !ts.isTemplateLiteralToken(node)) {
      return;
    }
    const value = node.text;
    const role = nameRole(node);
    if (role === "color") {
      count += countMatches(value, HEX_VALUE);
    } else if (HEX_ONLY.test(value)) {
      if (role !== "not-color") count += 1;
    } else count += countMatches(value, HEX_IN_CSS);
    count += countMatches(value, COLOR_FUNCTION);
  });
  return count;
}

/**
 * Palette classes in the strings and template text of a JS/TS/JSX/TSX file.
 * Comments and JSX text describe classes without applying them.
 */
function countPaletteClasses(path, text) {
  const ts = typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      count += countMatches(node.text, PALETTE_CLASS);
    }
  });
  return count;
}

const TOAST_WRAPPER_PATH = /^mcpjam-inspector\/client\/src\/lib\/toast\.tsx$/;

const isClientNonToastWrapper = (path) =>
  CLIENT_PATH.test(path) && !TOAST_WRAPPER_PATH.test(path);

/**
 * Runtime imports or re-exports of `"sonner"` outside `lib/toast.tsx`.
 * Type-only imports (`import type { ExternalToast } from "sonner"`) are
 * allowed because they emit no runtime call that bypasses `lib/toast.tsx`.
 */
function countDirectSonnerImports(path, text) {
  const ts = typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "sonner"
    ) {
      const clause = node.importClause;
      if (!clause) {
        count += 1;
        return;
      }
      if (clause.isTypeOnly) return;
      if (
        !clause.name &&
        clause.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.length > 0 &&
        clause.namedBindings.elements.every((el) => el.isTypeOnly)
      ) {
        return;
      }
      count += 1;
      return;
    }
    if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "sonner"
    ) {
      if (
        node.exportClause &&
        ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.length > 0 &&
        node.exportClause.elements.every((el) => el.isTypeOnly)
      ) {
        return;
      }
      count += 1;
      return;
    }
    if (
      ts.isCallExpression(node) &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === "sonner" &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      count += 1;
    }
  });
  return count;
}

/** `<pre>` elements in a TSX file that print `JSON.stringify(...)` output. */
function countJsonInPre(path, text) {
  const ts = typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (!ts.isJsxElement(node)) return;
    if (node.openingElement.tagName.getText() !== "pre") return;
    let stringifies = false;
    walk(node, (child) => {
      if (
        ts.isCallExpression(child) &&
        ts.isPropertyAccessExpression(child.expression) &&
        child.expression.getText() === "JSON.stringify"
      )
        stringifies = true;
    });
    if (stringifies) count += 1;
  });
  return count;
}

export const RULES = [
  {
    id: "as-any",
    label: "`as any` casts",
    count: (text) => countMatches(text, /\bas\s+any\b/g),
  },
  {
    id: "any-annotation",
    label: "`: any` annotations",
    count: (text) => countMatches(text, /[\w)\]?]\s*:\s*any\b(?![-\w])/g),
  },
  {
    id: "as-unknown-as",
    label: "`as unknown as` double casts",
    count: (text) => countMatches(text, /\bas\s+unknown\s+as\b/g),
  },
  {
    id: "ts-suppression",
    label: "`@ts-ignore` / `@ts-nocheck` / `@ts-expect-error`",
    count: (text) =>
      countMatches(text, /@ts-(?:ignore|nocheck|expect-error)\b/g),
  },
  {
    // The TypeScript rules can't see Python's suppressions. A `# noqa` that
    // names its codes (`# noqa: BLE001 - why`) is allowed; a bare one is not.
    id: "py-suppression",
    label: "`# type: ignore` / `# pyright: ignore` / bare `# noqa` in Python",
    appliesTo: (path) => path.endsWith(".py"),
    count: (text) =>
      countMatches(
        text,
        /#\s*(?:type|pyright):\s*ignore\b|#\s*noqa\b(?!\s*:)/g,
      ),
  },
  {
    id: "swallowed-catch-callback",
    label: "`.catch(() => {})` with no body",
    count: (text) =>
      countMatches(
        text,
        /\.catch\(\s*(?:async\s+)?(?:\(\s*\w*\s*\)|\w+)\s*=>\s*(?:\{\s*\}|undefined|null|void 0)\s*\)/g
      ),
  },
  {
    id: "empty-catch-block",
    label: "empty `catch {}` with no reason comment",
    count: (text) =>
      countMatches(text, /\bcatch\s*(?:\(\s*[\w{}\s,:]*\))?\s*\{\s*\}/g),
  },
  {
    id: "comment-only-catch",
    label: "`catch` blocks that hold only a comment",
    fix: "Propagate the error, or return a failure the caller can tell apart from success. Log it only where the code falls back on purpose, and say what the fallback is.",
    count: (text, path) => countCommentOnlyCatches(path, text),
  },
  {
    id: "client-effect",
    label: "`useEffect` / `useLayoutEffect` calls in the inspector client",
    appliesTo: (path) => CLIENT_PATH.test(path),
    fix: "Derive the value during render, do the work in the event handler that causes it, reset state with a `key`, or subscribe with `useSyncExternalStore`. If an effect is the only option, replace an existing one in the same change.",
    count: (text, path) => countCalls(path, text, EFFECTS),
  },
  {
    id: "client-timer",
    label:
      "`setTimeout` / `setInterval` / `requestAnimationFrame` / `requestIdleCallback` calls in the inspector client",
    appliesTo: (path) => CLIENT_PATH.test(path),
    fix: "A timer that waits for React to commit or for state to settle hides an ordering bug. Act on the event or state change that makes the work possible.",
    count: (text, path) => countCalls(path, text, TIMERS),
  },
  {
    id: "client-color-literal",
    label:
      "literal hex / `rgb()` / `hsl()` / `oklch()` colors in inspector client JS/TS (stylesheets are not read)",
    appliesTo: isClientColorCode,
    fix: "Use a role token from DESIGN.md: a Tailwind utility such as `bg-card`, `text-muted-foreground` or `border-border`, or `var(--success)` where a style object or SVG attribute needs a value. A color with no role goes into `design-system/src/tokens.css` first (then `npm run design:sync`).",
    count: (text, path) => countColorLiterals(path, text),
  },
  {
    id: "client-palette-class",
    label:
      "raw Tailwind palette classes (`bg-red-500`) in the inspector client",
    appliesTo: isClientColorCode,
    fix: "Use the role class instead: `bg-destructive/10 text-destructive` for errors, `text-success`, `text-warning`, `text-info`, `bg-muted text-muted-foreground` for neutral grays. Roles carry their dark-mode value, so no `dark:` twin is needed.",
    count: (text, path) => countPaletteClasses(path, text),
  },
  {
    id: "client-json-pre",
    label: "`<pre>` blocks printing `JSON.stringify` in the inspector client",
    appliesTo: (path) => CLIENT_PATH.test(path) && path.endsWith(".tsx"),
    fix: "Show JSON with `JsonEditor` from `@/components/ui/json-editor` (`viewOnly`, `collapsible`): it highlights, folds and truncates long values. See DESIGN.md, Showing JSON.",
    count: (text, path) => countJsonInPre(path, text),
  },
  {
    id: "client-sonner-import",
    label: 'direct `"sonner"` imports in the inspector client',
    appliesTo: isClientNonToastWrapper,
    fix: 'Import `toast` from `@/lib/toast` instead of `"sonner"` directly so error toasts keep copy support, support references, and consistent duration. Type-only imports (`import type { ExternalToast } from "sonner"`) are allowed.',
    count: (text, path) => countDirectSonnerImports(path, text),
  },
  {
    id: "client-raw-error-display",
    label: "raw `error.message` displayed in inspector client UI",
    appliesTo: isClientNonCentralErrorFile,
    fix: "Never show raw `error.message` in the UI (DESIGN.md E1). Pass errors through `ErrorCard`, `describeError`, or the central error presentation module instead.",
    count: (text, path) => countRawErrorMessageDisplay(path, text),
  },
  {
    id: "client-validation-toast",
    label: "input validation messages shown in `toast.error` / `toast.warning`",
    appliesTo: isClientNonCentralErrorFile,
    fix: "Validation never goes in a toast (DESIGN.md, Where the message goes). Render a `FieldError` adjacent to the control instead.",
    count: (text, path) => countValidationToasts(path, text),
  },
  {
    id: "client-handbuilt-error-box",
    label: "hand-built error boxes or banners outside shared error components",
    appliesTo: isClientNonCentralErrorTsx,
    fix: "Use shared error components (`ErrorCard`, `FieldError`, `AppBanner`, `LimitNotice`, `PreflightNotice`) instead of hand-built `role=\"alert\"` or destructive-tinted native containers (DESIGN.md, Where the message goes).",
    count: (text, path) => countHandBuiltErrorBoxes(path, text),
  },
  {
    id: "eslint-disable",
    label: "`eslint-disable` directives",
    count: (text) => countMatches(text, /eslint-disable/g),
  },
  {
    id: "server-console",
    label: "raw `console.*` in the inspector server",
    appliesTo: (path) => SERVER_PATH.test(path),
    count: (text) =>
      countMatches(text, /\bconsole\.(?:log|info|warn|error|debug)\(/g),
  },
  {
    id: "history-comment",
    label: "comments citing a PR number or a date",
    count: (text) => countCommentLines(stripProtocolVersions(text), HISTORY),
  },
  {
    id: "workaround-comment",
    label:
      "comments that justify a workaround or compromise (hack, wait for React, swallowed error, defensive guard)",
    fix: "Fix the cause instead of explaining it: act on the event or state change the code is waiting for, handle or surface the failure instead of swallowing it, and drop a guard for a case the types or callers already rule out. If a third-party bug forces the workaround, link the upstream issue in the same comment.",
    count: (text, path) =>
      countUnexemptCommentLines(
        path,
        text,
        WORKAROUND_OR_COMPROMISE,
        UPSTREAM_ISSUE,
      ),
  },
  // Copy rules read only the strings a user sees (ui-strings.mjs), so a dash
  // or a sales word in a comment or an identifier does not count.
  {
    id: "ui-dash",
    label: "em or en dashes in user-facing copy",
    appliesTo: isUiFile,
    count: (text) => countCopy(text, /\w\s*[\u2013\u2014]\s*\w/),
  },
  {
    id: "ui-filler",
    label: "marketing filler in user-facing copy",
    appliesTo: isUiFile,
    count: (text) => countCopy(text, FILLER),
  },
  {
    id: "ui-vague-error",
    label: "errors that open with a vague phrase (Oops, Something went wrong)",
    appliesTo: isUiFile,
    count: (text) => countCopy(text, VAGUE_ERROR),
  },
];

/** Count every rule that applies to `path`. Rules that do not apply are 0. */
export function countFile(path, text) {
  const counts = {};
  for (const rule of RULES) {
    counts[rule.id] =
      rule.appliesTo && !rule.appliesTo(path) ? 0 : rule.count(text, path);
  }
  return counts;
}
