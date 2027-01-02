import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { countFile, isMeasuredFile } from "./rules.mjs";
import { addedCopy, extractUiStrings, isUiFile } from "./ui-strings.mjs";
import {
  BATCH,
  MODELS,
  acceptRewrite,
  callClaude,
  classify,
  collectAdded,
  commentBody,
  main as reviewCopy,
  marker,
  matchFindings,
  report,
  suggestion,
} from "./copy-review.mjs";

const RATCHET = join(dirname(fileURLToPath(import.meta.url)), "ratchet.mjs");

// Scripts copied into a temp repo resolve `typescript` from there, and it
// has no node_modules. Child processes find the package these tests load.
process.env.NODE_PATH = dirname(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
);

function count(text, path = "sdk/src/a.ts") {
  return countFile(path, text);
}

describe("isMeasuredFile", () => {
  it("measures hand-written source", () => {
    assert.equal(isMeasuredFile("sdk/src/platform/operations.ts"), true);
    assert.equal(isMeasuredFile("mcpjam-inspector/client/src/App.tsx"), true);
  });

  it("measures hand-written Python", () => {
    assert.equal(isMeasuredFile("python/src/mcpjam/_runtime/driver.py"), true);
    assert.equal(isMeasuredFile("python/hatch_build.py"), true);
  });

  it("skips generated Python and Python tests", () => {
    assert.equal(isMeasuredFile("python/src/mcpjam/_generated/protocol.py"), false);
    assert.equal(isMeasuredFile("python/tests/test_driver.py"), false);
  });

  it("skips tests, generated output and non-source", () => {
    for (const path of [
      "sdk/src/a.test.ts",
      "mcpjam-inspector/server/__tests__/a.ts",
      "sdk/tests/a.ts",
      "sdk/dist/index.js",
      "mcpjam-inspector/server/utils/x.bundled.ts",
      "sdk/src/types.d.ts",
      "README.md",
      "scripts/slop/rules.mjs",
    ]) {
      assert.equal(isMeasuredFile(path), false, path);
    }
  });
});

describe("rules", () => {
  it("counts Python suppressions in Python files only", () => {
    const text =
      "a = 1  # type: ignore[attr-defined]\nb = 2  # pyright: ignore\nc = 3  # noqa\nd = 4  # noqa: BLE001 - why\n";
    assert.equal(count(text, "python/src/mcpjam/a.py")["py-suppression"], 3);
    assert.equal(count(text, "sdk/src/a.ts")["py-suppression"], 0);
  });

  it("counts type escapes", () => {
    const counts = count(
      "const a = b as any;\nfunction f(x: any): any {}\nconst c = d as unknown as E;\n",
    );
    assert.equal(counts["as-any"], 1);
    assert.equal(counts["any-annotation"], 2);
    assert.equal(counts["as-unknown-as"], 1);
  });

  it("does not read words that contain `any` as type escapes", () => {
    const counts = count(
      'const company = "x";\nconst label = { any: 1, many: 2 };\n',
    );
    assert.equal(counts["as-any"], 0);
    assert.equal(counts["any-annotation"], 0);
  });

  it("counts swallowed promise rejections", () => {
    const counts = count(
      "p.catch(() => {});\np.catch((_e) => undefined);\np.catch(() => null);\np.catch(async () => {});\np.catch((e) => log(e));\n",
    );
    assert.equal(counts["swallowed-catch-callback"], 4);
  });

  it("counts empty catch blocks but not ones with a reason comment", () => {
    const counts = count(
      "try { a(); } catch {}\ntry { a(); } catch (e) {\n}\ntry { a(); } catch {\n  // best effort: the file may be gone\n}\n",
    );
    assert.equal(counts["empty-catch-block"], 2);
  });

  it("counts catch blocks that hold only a comment, not ones that act", () => {
    const counts = count(
      [
        "try { a(); } catch {",
        "  // best effort: the file may be gone",
        "}",
        "try { a(); } catch (error) {",
        "  /* ignored */",
        "  // on purpose",
        "}",
        "try { a(); } catch (error) {",
        "  // the file may be gone",
        "  logger.debug(error);",
        "}",
        "try { a(); } catch {}",
      ].join("\n"),
    );
    assert.equal(counts["comment-only-catch"], 2);
    assert.equal(counts["empty-catch-block"], 1);
  });

  it("counts effects and timers only in the inspector client", () => {
    const text = [
      'import { useEffect, useLayoutEffect } from "react";',
      "useEffect(() => {}, []);",
      "React.useLayoutEffect(() => {});",
      "const id = setTimeout(run, 0);",
      "window.requestAnimationFrame(run);",
      "setInterval(run, 1000);",
      "requestIdleCallback(run);",
      "clearTimeout(id);",
    ].join("\n");
    const client = count(text, "mcpjam-inspector/client/src/a.tsx");
    assert.equal(client["client-effect"], 2);
    assert.equal(client["client-timer"], 4);

    const server = count(text, "mcpjam-inspector/server/a.ts");
    assert.equal(server["client-effect"], 0);
    assert.equal(server["client-timer"], 0);
  });

  it("counts literal colors in client code, not comments or host palettes", () => {
    const text = [
      'const style = { color: "#fff", border: "1px solid #E4E4E7" };',
      'const ring = "rgba(0, 0, 0, 0.5)", fill = "oklch(0.6 0.1 155)";',
      'const shadow = "shadow-[0_1px_2px_rgba(0,0,0,0.28)] bg-[#303030]";',
      'const css = `--hp-host-bg: #000;`;',
      'const token = "hsl(var(--primary))", link = "https://x.dev/#a1";',
      "<p>What is the status of order #4521?</p>",
      "// Matches ChatGPT #212121 and rgb(33, 33, 33).",
      "/* Was a literal `#ae5630`. */",
    ].join("\n");
    // `#fff` and `#E4E4E7` in the style object, two functions, the shadow's
    // rgba and `bg-[#303030]`, and the CSS custom property.
    assert.equal(
      count(text, "mcpjam-inspector/client/src/a.tsx")["client-color-literal"],
      7,
    );
    for (const path of [
      "mcpjam-inspector/server/a.ts",
      "mcpjam-inspector/client/src/config/chatgpt-client-context.ts",
      "mcpjam-inspector/client/src/lib/client-styles/built-ins.ts",
      "mcpjam-inspector/client/src/lib/host-ui-metadata.ts",
    ]) {
      assert.equal(count(text, path)["client-color-literal"], 0, path);
    }
  });

  it("counts a hex only where a color goes, not in links or copy", () => {
    const path = "mcpjam-inspector/client/src/a.tsx";
    const colors = (line) => count(line, path)["client-color-literal"];
    for (const line of [
      '<path fill="#fff" />;',
      'const COLORS = { ok: "#0f0" };',
      '<div style={{ backgroundColor: "#abcdef80" }} />;',
      'const cls = cn("text-[#fff]");',
      'const termBg = dark ? "#1a1916" : null;',
      'const TONES = { slate: { dark: "#22262b" } };',
      'theme.color = "#fff";',
    ]) {
      assert.equal(colors(line), 1, line);
    }
    for (const line of [
      '<a href="#feed">Feed</a>;',
      'const label = "Order: #4521";',
      '<p title={"Order: #4521"}>Order #4521</p>;',
      'const color = "#12345";',
      'navigate({ to: "#add" });',
      'const theme = { href: "#feed" };',
    ]) {
      assert.equal(colors(line), 0, line);
    }
  });

  it("counts Tailwind palette classes in client code, not role classes", () => {
    const text = [
      'cn("bg-red-500/10 text-red-600 dark:text-red-400", "hover:border-zinc-200");',
      'const ok = "bg-gradient-to-b from-card to-blue-50/40 ring-offset-slate-950";',
      'const roles = "bg-destructive/10 text-muted-foreground border-border";',
      'const scale = "text-2xl bg-white my-red-500 text-red-500x";',
      "// Was text-zinc-400.",
      'const open = "/*", cls = "bg-red-500", close = "*/";',
      "const example = <code>bg-red-500</code>;",
    ].join("\n");
    assert.equal(
      count(text, "mcpjam-inspector/client/src/a.tsx")["client-palette-class"],
      7,
    );
    assert.equal(
      count(text, "mcpjam-inspector/server/a.ts")["client-palette-class"],
      0,
    );
  });

  it("counts JSON.stringify printed in a <pre>, only in client TSX", () => {
    const text = [
      "const a = <pre>{JSON.stringify(value, null, 2)}</pre>;",
      'const b = <pre className="x"><code>{JSON.stringify(v)}</code></pre>;',
      "const c = <pre>{text}</pre>;",
      "const d = <JsonEditor value={value} viewOnly />;",
      "copy(JSON.stringify(value, null, 2));",
      "// <pre>{JSON.stringify(value)}</pre>",
    ].join("\n");
    assert.equal(
      count(text, "mcpjam-inspector/client/src/a.tsx")["client-json-pre"],
      2,
    );
    assert.equal(
      count(text, "mcpjam-inspector/server/a.tsx")["client-json-pre"],
      0,
    );
  });

  it("counts effects and timers only in executable code", () => {
    const path = "mcpjam-inspector/client/src/a.tsx";
    const commented = [
      "// useEffect(() => {}, []);",
      "/* setTimeout(run, 0); */",
      'const a = "useEffect(";',
      "const b = 'setInterval(run)';",
      "const c = `requestAnimationFrame(${x})`;",
    ].join("\n");
    assert.equal(count(commented, path)["client-effect"], 0);
    assert.equal(count(commented, path)["client-timer"], 0);

    const uncommented = commented.replace("// useEffect", "useEffect");
    assert.equal(count(uncommented, path)["client-effect"], 1);

    const inTemplate =
      "const d = `${setTimeout(run, 0)} ${'x'}`;\nsetInterval(run);";
    assert.equal(count(inTemplate, path)["client-timer"], 2);

    const afterComment = "void/* scheduled cleanup */setTimeout(run, 0);";
    assert.equal(count(afterComment, path)["client-timer"], 1);

    const afterRegex = [
      "const tick = /`/;",
      "const quote = x.replace(/'/g, '');",
      "const ratio = a / b / c;",
      "setTimeout(run, 0);",
    ].join("\n");
    assert.equal(count(afterRegex, path)["client-timer"], 1);
  });

  it("reads a slash after a postfix update as division", () => {
    const path = "mcpjam-inspector/client/src/a.tsx";
    const postfix = "const ratio = n++ / setTimeout(run, 0) / 2;";
    assert.equal(count(postfix, path)["client-timer"], 1);
    const decrement = "const ratio = n-- / setTimeout(run, 0) / 2;";
    assert.equal(count(decrement, path)["client-timer"], 1);

    const plusRegex = "const s = n+++/setTimeout(run)/.source;";
    assert.equal(count(plusRegex, path)["client-timer"], 0);
  });

  it("reads a slash after an identifier named of as division", () => {
    const path = "mcpjam-inspector/client/src/a.tsx";
    const identifier =
      "const of = 2;\nconst ratio = of / setTimeout(run, 0) / 2;";
    assert.equal(count(identifier, path)["client-timer"], 1);

    const forOf = "for (const m of /setTimeout(run)/g.exec(s) ?? []) use(m);";
    assert.equal(count(forOf, path)["client-timer"], 0);
  });

  it("reads a regex literal after an if condition as a regex", () => {
    const path = "mcpjam-inspector/client/src/a.tsx";
    const regex = "if (enabled) /setTimeout(foo)/.test(source);";
    assert.equal(count(regex, path)["client-timer"], 0);
    const call = "if (enabled) setTimeout(foo, 0);";
    assert.equal(count(call, path)["client-timer"], 1);
  });

  it("counts a timer on a line whose JSX text holds an apostrophe", () => {
    const path = "mcpjam-inspector/client/src/a.tsx";
    const jsx =
      "const v = <p>Don't <button onClick={() => setTimeout(open, 1)}>Go</button></p>;";
    assert.equal(count(jsx, path)["client-timer"], 1);
    const text = "const v = <p>Don't setTimeout(open, 1) yet</p>;";
    assert.equal(count(text, path)["client-timer"], 0);
  });

  it("does not count a catch written inside a string", () => {
    const inString = 'const example = "try { a(); } catch { /* why */ }";';
    assert.equal(count(inString)["comment-only-catch"], 0);
    const inCode = "try { a(); } catch { /* why */ }";
    assert.equal(count(inCode)["comment-only-catch"], 1);
  });

  it("counts a comment-only catch whose binding holds a dollar sign", () => {
    const counts = count("try { a(); } catch ($error) { /* ignored */ }");
    assert.equal(counts["comment-only-catch"], 1);
  });

  it("counts raw console only in the inspector server", () => {
    const text = "console.log('x');\nconsole.error('y');\n";
    assert.equal(
      count(text, "mcpjam-inspector/server/a.ts")["server-console"],
      2,
    );
    assert.equal(
      count(text, "mcpjam-inspector/client/a.ts")["server-console"],
      0,
    );
  });

  it("counts PR numbers and dates in comments, not in code", () => {
    const counts = count(
      [
        "// Fixed in #5474.",
        " * Landed 2026-09-24 (#6001).",
        "// See PR 4556 for history.",
        'const issue = "#5474";',
        "// HTTP 404 is fine here.",
      ].join("\n"),
    );
    assert.equal(counts["history-comment"], 3);
  });

  it("does not count MCP protocol versions as history", () => {
    const counts = count(
      [
        "// 2026-07-28 servers omit X.",
        "// A 2025-11-25 server can land on the legacy wire.",
        "// Spec 2025-06-18, changed on 2026-09-24.",
      ].join("\n"),
    );
    assert.equal(counts["history-comment"], 1);
  });

  it("counts workaround comments, not ones that explain a decision", () => {
    const counts = count(
      [
        "// Hack: the picker reads stale props.",
        "/* Same vendor declaration workaround as schema.ts. */",
        "// Yield one frame so React can flush the status update.",
        "/** Wait for React to paint the new screen before measuring. */",
        "// `requestAnimationFrame` defers the scroll one paint so it wins.",
        "// For some reason the second call returns null.",
        "const hack = workaround();",
        "// Deliberately not cached: the token rotates.",
        "// The retry is not a workaround for a flaky server.",
        "// Renders a hackathon banner.",
      ].join("\n"),
    );
    assert.equal(counts["workaround-comment"], 6);
  });

  // Each compromise pattern with a comment it should catch and the nearest
  // neutral wording it must not.
  const COMPROMISE_CASES = [
    [
      "belt-and-braces",
      "// Belt and braces: the lister already drops symlinks.",
      "// Digesting first is not belt-and-braces: timingSafeEqual throws.",
    ],
    [
      "defensive guard",
      "// Validators reject empty locators; defensive guard.",
      "// Defensive copy so a caller mutating its array does not leak in.",
    ],
    [
      "Defensive:",
      "// Defensive: every disabled reason should be covered above.",
      "// Read defensively: older hosts return a bare string.",
    ],
    [
      "defensive check for a case that cannot happen",
      "// Defensive check for null; it should never be null here.",
      "// Defensive check for null",
    ],
    [
      "defensive fallback just in case",
      "// Defensive fallback just in case the API returns garbage.",
      "// Defensive: skip if already defined (another runtime ran first).",
    ],
    [
      "deliberately swallowed",
      "// Deliberately swallowed, see the docblock.",
      "// Deliberately not swallowed into state: the page shows it.",
    ],
    [
      "deliberately loose",
      " * Deliberately loose wire schema; zod validates later.",
      " * Deliberately looser than the sk_ budget of 60/min.",
    ],
    [
      "intentionally lossy",
      " * Intentionally lossy: images are dropped.",
      " * Intentionally narrow so the engine stays decoupled.",
    ],
    [
      "deliberately duplicated",
      " * Deliberately duplicated rather than imported.",
      " * Deliberately a loopback allowlist rather than a denylist.",
    ],
    [
      "deliberately ignore the error",
      "// We deliberately ignore the error and keep the cached value.",
      "// The server deliberately ignores client-sent price fields.",
    ],
    [
      "swallowed on purpose",
      "// Failures are swallowed on purpose.",
      "// A failure is reported rather than swallowed.",
    ],
    [
      "leading swallow",
      "// swallow: analytics must not block the success path",
      " * swallow every click in silence, which reads as broken.",
    ],
  ];

  // A ` * ` line is only a comment inside a block comment.
  const inComment = (line) =>
    line.startsWith(" *") ? `/**\n${line}\n */` : line;

  for (const [name, positive, negative] of COMPROMISE_CASES) {
    it(`counts a "${name}" comment and skips its neutral neighbour`, () => {
      const counts = (line) => count(inComment(line))["workaround-comment"];
      assert.equal(counts(positive), 1, positive);
      assert.equal(counts(negative), 0, negative);
    });
  }

  it("does not count a workaround the comment says is avoided", () => {
    const avoided =
      "// Prevent a common logging workaround from becoming necessary.";
    assert.equal(count(avoided)["workaround-comment"], 0);
    const used = "// A common logging workaround: print and continue.";
    assert.equal(count(used)["workaround-comment"], 1);
  });

  it("reads only real comments, not a // line inside a template", () => {
    const template = "const s = `\n// hack around the parser\n`;\n";
    assert.equal(count(template)["workaround-comment"], 0);
    const jsx = "const v = <p>\n  // hack around the parser\n</p>;\n";
    assert.equal(count(jsx, "sdk/src/a.tsx")["workaround-comment"], 0);
    const closing = "function f() {\n  go();\n  // hack around the parser\n}\n";
    assert.equal(count(closing)["workaround-comment"], 1);
    const afterToken = [
      'switch (a) {\n  case "b":\n    // hack around the parser\n    break;\n}',
      "const o = {\n  a: 1,\n  // hack around the parser\n  b: 2,\n};\n",
    ].join("\n");
    assert.equal(count(afterToken)["workaround-comment"], 2);
  });

  it("exempts only a link to one upstream bug, not a tracker's docs", () => {
    const docs =
      "// Hack around the vendor bug: https://bugs.vendor.example/docs\n";
    assert.equal(count(docs)["workaround-comment"], 1);
    for (const link of [
      "https://bugs.vendor.example/show_bug.cgi?id=4521",
      "https://gitlab.com/vendor/lib/-/issues/88",
      "https://crbug.com/40123",
    ]) {
      const exempt = `// Hack around the vendor bug: ${link}\n`;
      assert.equal(count(exempt)["workaround-comment"], 0, link);
    }
    const queryId =
      "// Hack around the vendor bug: https://bugs.vendor.example/docs?id=4521\n";
    assert.equal(count(queryId)["workaround-comment"], 1);
  });

  it("matches only the comment text, not code after it on the line", () => {
    const string = '/* Note. */ const label = "hack";\n';
    assert.equal(count(string)["workaround-comment"], 0);
    const link =
      '/* Hack around the parser. */ const u = "https://github.com/a/b/issues/1";\n';
    assert.equal(count(link)["workaround-comment"], 1);
  });

  it("matches each line alone, so a claim split over two lines does not count", () => {
    const split =
      "// Defensive check for a missing state.\n// This cannot happen.\n";
    assert.equal(count(split)["workaround-comment"], 0);
    const joined =
      "// Defensive check for a missing state; this cannot happen.\n";
    assert.equal(count(joined)["workaround-comment"], 1);
  });

  it("does not count a workaround that links an upstream issue", () => {
    const counts = count(
      [
        "// Workaround for a Radix focus bug:",
        "// https://github.com/radix-ui/primitives/issues/1234",
        "useThing();",
        "// Workaround until our own fix lands:",
        "// https://github.com/MCPJam/inspector/issues/99",
        "useThing();",
        "/* Wait for the browser to paint first; see",
        " * https://crbug.com/40123 */",
      ].join("\n"),
    );
    assert.equal(counts["workaround-comment"], 1);
  });

  it("counts suppressions", () => {
    const counts = count(
      "// @ts-nocheck\n// @ts-ignore\n// @ts-expect-error\n/* eslint-disable no-console */\n",
    );
    assert.equal(counts["ts-suppression"], 3);
    assert.equal(counts["eslint-disable"], 1);
  });
});


describe("ui strings", () => {
  const texts = (source) => extractUiStrings(source).map((item) => item.text);

  it("finds copy in literals, templates, attributes and JSX text", () => {
    const found = extractUiStrings(
      [
        'toast.error("Failed to import servers. Try again.");',
        "toast.error(`Failed to import servers: ${errorMessage}`);",
        'throw new Error("Choose an image that is 5 MB or smaller.");',
        "return (",
        '  <p title="Reload MCPJam to try again">',
        "    Don't worry, your",
        "    work is saved",
        "  </p>",
        ");",
      ].join("\n")
    );
    assert.deepEqual(found, [
      { line: 1, text: "Failed to import servers. Try again." },
      { line: 2, text: "Failed to import servers: ${errorMessage}" },
      { line: 3, text: "Choose an image that is 5 MB or smaller." },
      { line: 5, text: "Reload MCPJam to try again" },
      { line: 5, text: "Don't worry, your work is saved" },
    ]);
  });

  it("skips class names, paths, logs, identifiers and comments", () => {
    assert.deepEqual(
      texts(
        [
          'import { toast } from "@/lib/toast";',
          '// a comment with "quoted words" in it',
          '/* and a block comment "with more" */',
          'const cls = "flex items-center gap-2";',
          '<div className="text-sm text-muted-foreground" data-testid="row one" />',
          'console.log("not user facing text");',
          'logger.warn("not user facing either");',
          'const url = "https://mcpjam.com/docs here";',
          'const style = "0.75rem 1.5rem";',
          'const flag = "SOME_CONSTANT NAME";',
        ].join("\n")
      ),
      []
    );
  });

  it("does not read operators, generics or regexes as JSX text", () => {
    assert.deepEqual(
      texts(
        [
          "if (a > b && c < d) return null;",
          "const re = /\"['\"]/g;",
          'function f(x: Foo<string>) { return g("Keep this label"); }',
          "function runAttempt<T>(attempt: Attempt<T>): Promise<void> {",
          '{count > 0 ? <Empty label="No results yet" /> : "Loading your servers"}',
          '<span>{"—"}</span>',
          '<Button onClick={() => save()}>Save changes</Button>',
          "{a ? (",
          "  <p>One two</p>",
          ") : hint ? (",
          "  <p>Three four</p>",
          ") : null}",
          "element: <Boundary />,",
          "children: [",
          "  // a comment — about the route",
          '  { path: "*" },',
        ].join("\n")
      ),
      [
        "Keep this label",
        "No results yet",
        "Loading your servers",
        "Save changes",
        "One two",
        "Three four",
      ]
    );
  });

  it("reports copy a change adds, not copy it moves", () => {
    const before = '<p>\n  Nothing here yet\n</p>\n<p>Try again</p>';
    const after = '<p>Try again</p>\n<p>Nothing here yet</p>\n<p>Saved to your project</p>';
    assert.deepEqual(addedCopy(before, after), [
      { line: 3, text: "Saved to your project" },
    ]);
  });

  it("scopes the copy rules to UI packages", () => {
    assert.equal(isUiFile("mcpjam-inspector/client/src/App.tsx"), true);
    assert.equal(isUiFile("chat-ui/src/parts/text.tsx"), true);
    assert.equal(isUiFile("mcpjam-inspector/server/routes/a.ts"), false);
    assert.equal(isUiFile("sdk/src/index.ts"), false);
  });

  it("counts dashes, filler and vague errors only in copy", () => {
    const source = [
      "// history — not copy",
      '<div className="flex — gap" />',
      'toast.error("Something went wrong");',
      'toast.error("Oops! An error occurred — please try again.");',
      'toast.error("Could not save the server. Check the URL and try again.");',
      '<p>Leverage seamless, robust tooling</p>',
      '<p>Fix prompt copied — paste it into your agent</p>',
      '<p>The local harness is ready</p>',
    ].join("\n");
    const counts = countFile("mcpjam-inspector/client/src/A.tsx", source);
    assert.equal(counts["ui-dash"], 2);
    assert.equal(counts["ui-filler"], 1);
    assert.equal(counts["ui-vague-error"], 2);
    assert.equal(countFile("sdk/src/a.ts", source)["ui-dash"], 0);
  });
});


describe("copy review", () => {
  const repo = mkdtempSync(join(tmpdir(), "slop-copy-"));
  after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const ui = "mcpjam-inspector/client/src/A.tsx";
  const catalog = "sdk/src/error-describer/catalog.ts";
  const policyCatalog = "sdk/src/error-describer/org-policy-catalog.ts";
  const catalogBefore = `const entries = {
  "test/save": entry(
    "test/save",
    "Save interrupted",
    "The server stopped before saving.",
    ["The connection closed."],
    ["Try again."],
    "save-interrupted",
  ),
  "test/open": entry(
    "test/open",
    "Connection interrupted",
    "The server stopped before opening.",
    ["The connection closed."],
    ["Try again."],
    "open-interrupted",
  ),
};`;
  mkdirSync(join(repo, "mcpjam-inspector/client/src"), { recursive: true });
  mkdirSync(join(repo, "sdk/src/error-describer"), { recursive: true });
  mkdirSync(join(repo, ".agents/skills/ui-copy"), { recursive: true });
  writeFileSync(
    join(repo, ".agents/skills/ui-copy/SKILL.md"),
    "---\nname: ui-copy\n---\n# Rubric\nvague-error: say what failed.\n"
  );
  writeFileSync(join(repo, "DESIGN.md"), "## Errors\nUntrusted PR design.\n");
  const workflow = readFileSync(new URL("../../.github/workflows/ui-copy-review.yml", import.meta.url), "utf8");
  const sparse = workflow.match(/path: \.reviewer\r?\n\s+sparse-checkout: \|\r?\n((?: {12}.+\r?\n)+)/)?.[1];
  assert.ok(sparse, "The workflow must define the trusted .reviewer checkout.");
  for (const path of sparse.trim().split(/\r?\n/).map(line => line.trim())) {
    cpSync(new URL(`../../${path}`, import.meta.url), join(repo, ".reviewer", path), { recursive: true });
  }
  const runner = join(repo, "review-copy.mjs");
  writeFileSync(runner, `
    import assert from "node:assert/strict";
    import { main } from "./.reviewer/scripts/slop/copy-review.mjs";
    let calls = 0;
    const code = await main(["--base", "HEAD", "--dry-run"], async request => {
      calls += 1;
      for (const id of ["E1", "E2", "E3", "E4"]) assert.ok(request.system.includes("**" + id + " —"));
      assert.match(request.system, /vague-error/);
      assert.doesNotMatch(request.system, /Untrusted PR design|# Rubric|## Order of decision/);
      return { items: [], usage: {} };
    });
    assert.equal(calls, 1);
    process.exitCode = code;
  `);
  const runSparse = () => spawnSync(process.execPath, [runner], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
  });
  writeFileSync(join(repo, ui), '<p>Try again</p>\n');
  writeFileSync(join(repo, catalog), catalogBefore);
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("add", ".");
  git("commit", "-qm", "base");
  writeFileSync(
    join(repo, ui),
    '<p>Try again</p>\ntoast.error("Something went wrong");\ntoast.error(`Saved ${name} to your project`);\n'
  );
  const cwd = process.cwd();
  const inRepo = (fn) => {
    process.chdir(repo);
    try {
      return fn();
    } finally {
      process.chdir(cwd);
    }
  };

  it("classifies added copy from the workflow-defined sparse .reviewer checkout", () => {
    const result = runSparse();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /2 new strings, none matched a pattern/);
  });

  for (const path of ["scripts/check-error-rules.mjs", "DESIGN.md"]) {
    it(`fails closed when the trusted checkout lacks ${path}`, () => {
      const file = join(repo, ".reviewer", path);
      const contents = readFileSync(file);
      rmSync(file);
      try {
        const result = runSparse();
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /ERR_MODULE_NOT_FOUND|ENOENT/);
        assert.ok(result.stderr.includes(path), result.stderr);
      } finally {
        writeFileSync(file, contents);
      }
    });
  }

  it("lists the copy a change added with its source line", () => {
    const items = inRepo(() => collectAdded("HEAD"));
    assert.deepEqual(items, [
      { id: 1, path: ui, line: 2, text: "Something went wrong", source: 'toast.error("Something went wrong");' },
      { id: 2, path: ui, line: 3, text: "Saved ${name} to your project", source: "toast.error(`Saved ${name} to your project`);" },
    ]);
  });

  it("reviews edited catalog copy and new policy entries from the trusted checkout", () => {
    writeFileSync(join(repo, catalog), catalogBefore
      .replace('"Save interrupted"', '"Interrupted"')
      .replace('"Try again."', '"Check the server; then try again."'));
    writeFileSync(join(repo, policyCatalog), `const entries = {
  "org/save": entry(
    "org/save",
    "Couldn't save the server",
    "The server is outside this organization's project.",
    ["The organization changed."],
    ["Open the server from its own project."],
    "save-outside-org",
    "warning",
  ),
};`);
    try {
      const items = inRepo(() => collectAdded("HEAD")).filter(item => item.path !== ui);
      assert.deepEqual(items.map(({ path, line, text }) => [path, line, text]), [
        [catalog, 4, "Interrupted"],
        [catalog, 7, "Check the server; then try again."],
        [policyCatalog, 4, "Couldn't save the server"],
        [policyCatalog, 5, "The server is outside this organization's project."],
        [policyCatalog, 6, "The organization changed."],
        [policyCatalog, 7, "Open the server from its own project."],
      ]);
      const result = runSparse();
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /8 new strings, none matched a pattern/);
    } finally {
      writeFileSync(join(repo, catalog), catalogBefore);
      rmSync(join(repo, policyCatalog));
    }
  });

  it("points duplicated catalog copy to the newly edited occurrence", () => {
    writeFileSync(join(repo, catalog), catalogBefore.replace('"Save interrupted"', '"Connection interrupted"'));
    try {
      const edits = inRepo(() => collectAdded("HEAD")).filter(item => item.path === catalog);
      assert.deepEqual(edits.map(({ line, text }) => [line, text]), [
        [4, "Connection interrupted"],
      ]);
    } finally {
      writeFileSync(join(repo, catalog), catalogBefore);
    }
  });

  it("turns a rewrite into a one-line suggestion when the copy sits on one line", () => {
    assert.equal(
      suggestion('toast.error("Something went wrong");', "Something went wrong", "Could not save."),
      'toast.error("Could not save.");'
    );
    assert.equal(suggestion("<p>", "spans two lines", "x"), null);
  });

  it("escapes the rewrite for the literal it sits in, or gives up", () => {
    assert.equal(
      suggestion("toast.error('Failed to save');", "Failed to save", "Couldn't save. Try again."),
      "toast.error('Couldn\\'t save. Try again.');"
    );
    assert.equal(
      suggestion('t("Say \\"hi\\" now");', 'Say \\"hi\\" now', 'Say "hello"'),
      't("Say \\"hello\\"");'
    );
    assert.equal(
      suggestion("toast.error(`Saved ${name}`);", "Saved ${name}", "Saved ${name} to `main`"),
      "toast.error(`Saved ${name} to \\`main\\``);"
    );
    assert.equal(
      suggestion("t(`Old copy here`)", "Old copy here", "Path C:\\\\tmp for ${name}"),
      "t(`Path C:\\\\\\\\tmp for ${name}`)"
    );
    assert.equal(suggestion("<p>Old copy here</p>", "Old copy here", "New copy"), "<p>New copy</p>");
    assert.equal(suggestion("<p>Old copy here</p>", "Old copy here", "Use {count}"), null);
    assert.equal(suggestion("      Old copy here", "Old copy here", "New copy"), "      New copy");
    assert.equal(suggestion("x(y, Old copy here)", "Old copy here", "New"), null);
    assert.equal(suggestion('t("Old copy here")', "Old copy here", "Two\nlines"), null);
    const finding = { path: ui, line: 2, text: "Something went wrong", source: 'toast.error("Something went wrong");', pattern: "vague-error", note: "names no cause", rewrite: "Could not save." };
    const body = commentBody(finding);
    assert.match(body, /```suggestion\ntoast\.error\("Could not save\."\);\n```/);
    assert.ok(body.endsWith(marker(finding)));
  });

  it("fails on an answer whose id is not in the batch or repeats one", () => {
    const items = [{ id: 1, path: ui, text: "a b", source: "" }, { id: 2, path: ui, text: "c d", source: "" }];
    assert.equal(matchFindings(items, [{ id: 2, pattern: "p", note: "n" }])[0].text, "c d");
    assert.throws(() => matchFindings(items, [{ id: 3, pattern: "p", note: "n" }]), /not in the batch/);
    assert.throws(() => matchFindings(items, [{ id: 1, pattern: "p", note: "n" }, { id: 1, pattern: "q", note: "n" }]), /duplicate/);
  });

  it("offers a rewrite only when it keeps the placeholders", () => {
    assert.equal(acceptRewrite("Saved ${name}", "${name} saved."), "${name} saved.");
    assert.equal(acceptRewrite("Saved ${name}", "Saved."), null);
    assert.equal(acceptRewrite("Saved.", "Saved ${name}."), null);
    assert.equal(acceptRewrite("Saved.", "   "), null);
    const finding = { path: ui, line: 2, text: "Saved ${name}", source: "t(`Saved ${name}`)", pattern: "p", note: "n", rewrite: null };
    assert.match(commentBody(finding), /adjust the copy by hand/);
    assert.doesNotMatch(commentBody(finding), /```suggestion/);
  });

  it("classifies every string, in batches, and lists them all in the report", async () => {
    const many = Array.from({ length: BATCH + 1 }, (_, i) => ({ id: i + 1, path: ui, text: `String ${i + 1} here`, source: "" }));
    const batches = [];
    const fake = async (request) => {
      batches.push(JSON.parse(request.user).length);
      return { items: [], usage: { input_tokens: 10, output_tokens: 1 } };
    };
    const result = await classify(many, "rubric", fake);
    assert.deepEqual(batches, [BATCH, 1]);
    assert.equal(result.usage.input_tokens, 20);
    const logged = [];
    const log = console.log;
    console.log = (text) => logged.push(text);
    try {
      report({ items: many.slice(0, 2), findings: [], usd: 0, waived: false, posted: 0 });
    } finally {
      console.log = log;
    }
    assert.match(logged[0], /String 1 here[\s\S]*String 2 here/);
  });

  it("classifies with Haiku, rewrites with Sonnet, and fails without a waiver", async () => {
    const calls = [];
    const fake = async (request) => {
      calls.push(request);
      if (request.model === MODELS.classify) {
        assert.match(request.system, /vague-error/);
        return { items: [{ id: 1, pattern: "vague-error", note: "names no cause" }], usage: { input_tokens: 1000, output_tokens: 50 } };
      }
      assert.deepEqual(JSON.parse(request.user).map((item) => item.id), [1]);
      return { items: [{ id: 1, text: "Could not save." }], usage: { input_tokens: 500, output_tokens: 20 } };
    };
    const code = await inRepo(() => reviewCopy(["--base", "HEAD", "--dry-run"], fake));
    assert.equal(code, 1);
    assert.deepEqual(calls.map((request) => request.model.id), ["claude-haiku-5-5", "claude-sonnet-5-5"]);
    process.env.SLOP_WAIVER = "true";
    try {
      assert.equal(await inRepo(() => reviewCopy(["--base", "HEAD", "--dry-run"], fake)), 0);
    } finally {
      delete process.env.SLOP_WAIVER;
    }
  });

  it("sends a structured-output request and surfaces a refusal", async () => {
    let body;
    const ok = async (_url, init) => {
      body = JSON.parse(init.body);
      return { ok: true, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: '{"items":[{"id":1}]}' }], usage: {} }) };
    };
    const result = await callClaude({ model: MODELS.classify, system: "s", user: "u", format: { type: "object" }, effort: "low" }, ok);
    assert.deepEqual(result.items, [{ id: 1 }]);
    assert.equal(body.model, "claude-haiku-5-5");
    assert.equal(body.output_config.format.type, "json_schema");
    assert.equal(body.output_config.effort, "low");
    const refused = async () => ({ ok: true, json: async () => ({ stop_reason: "refusal", stop_details: { category: "general_harms" }, content: [] }) });
    await assert.rejects(callClaude({ model: MODELS.classify, system: "s", user: "u", format: {} }, refused), /declined/);
    const cutOff = async () => ({ ok: true, json: async () => ({ stop_reason: "max_tokens", content: [{ type: "thinking", thinking: "" }], usage: {} }) });
    await assert.rejects(callClaude({ model: MODELS.classify, system: "s", user: "u", format: {} }, cutOff), /no result \(stop_reason max_tokens\)/);
  });
});

describe("ratchet", () => {
  const repo = mkdtempSync(join(tmpdir(), "slop-ratchet-"));
  after(() => rmSync(repo, { recursive: true, force: true }));

  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const run = (env = {}) => {
    try {
      const stdout = execFileSync("node", [RATCHET, "--base", "base"], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, GITHUB_STEP_SUMMARY: "", ...env },
      });
      return { code: 0, stdout };
    } catch (error) {
      return { code: error.status, stdout: error.stdout };
    }
  };

  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  write("sdk/src/a.ts", "export const a = b as any;\n");
  write("sdk/src/b.ts", "export const ok = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("tag", "base");

  it("passes when nothing changed", () => {
    assert.equal(run().code, 0);
  });

  it("advises on new nondeterministic tests without applying source rules", () => {
    const path = "mcpjam-inspector/client/src/__tests__/poll.test.ts";
    write(path, [
      "const sample = Math.random(); // Date.now()",
      "it.each([1,2,3,4,5,6,7,8,9,10])(String, check);",
      'const label = "waitFor()";',
      "await new Promise((done) => setTimeout(done, 50));",
      "await waitFor(() => screen.getByTestId('status'));",
      "it('waits', { timeout: 5000 }, () => Date.now());",
    ].join("\n"));
    const result = run();
    assert.equal(result.code, 0);
    for (const kind of ["sleep", "clock", "random", "poll", "test-id", "timeout", "examples"]) {
      assert.ok(result.stdout.includes(`${kind} +1`), result.stdout);
    }
    write(path, 'const example = "Math.random()"; // Date.now()');
    assert.doesNotMatch(run().stdout, /Test advice/);
  });

  it("fails when a change adds a cast", () => {
    write("sdk/src/b.ts", "export const ok = c as any;\n");
    const result = run();
    assert.equal(result.code, 1);
    assert.match(result.stdout, /sdk\/src\/b\.ts`: as-any \+1/);
  });

  it("passes when the change removes as many as it adds", () => {
    write("sdk/src/a.ts", "export const a = b;\n");
    assert.equal(run().code, 0);
  });

  it("treats a move into a new file as neutral", () => {
    write("sdk/src/a.ts", "export const a = b as any;\n");
    write("sdk/src/b.ts", "export const ok = 1;\n");
    git("mv", "sdk/src/a.ts", "sdk/src/moved.ts");
    assert.equal(run().code, 0);
    git("mv", "sdk/src/moved.ts", "sdk/src/a.ts");
  });

  it("counts untracked new files", () => {
    write("sdk/src/new.ts", "p.catch(() => {});\n");
    assert.equal(run().code, 1);
  });

  it("exits 2, not 1, when the base cannot be resolved", () => {
    const result = spawnSync("node", [RATCHET, "--base", "no-such-ref"], {
      cwd: repo,
      encoding: "utf8",
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /no-such-ref/);
  });

  it("reports but passes under a waiver", () => {
    const result = run({ SLOP_WAIVER: "true" });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Waived/);
  });

  it("names the fix for a rule that has one", () => {
    write(
      "mcpjam-inspector/client/src/a.tsx",
      "useEffect(() => setA(b), [b]);\n",
    );
    const result = run();
    assert.equal(result.code, 1);
    assert.match(result.stdout, /client-effect \+1/);
    assert.match(result.stdout, /Derive the value during render/);
  });
});

describe("deletion bot check", async () => {
  const { checkLane, codeOnly, MAX_LINES } =
    await import("./deletion-bot-check.mjs");
  const CHECK = join(
    dirname(fileURLToPath(import.meta.url)),
    "deletion-bot-check.mjs",
  );
  const lines = (n) => () => n;

  it("accepts pure deletions in the dead-files lane", () => {
    const { problems } = checkLane(
      "dead-files",
      [{ status: "D", path: "a.ts" }],
      { before: () => "", after: () => "", linesOf: lines(40) },
    );
    assert.deepEqual(problems, []);
  });

  it("rejects additions, edits and oversize changes", () => {
    const { problems } = checkLane(
      "dead-files",
      [
        { status: "D", path: "a.ts" },
        { status: "M", path: "b.ts" },
        { status: "??", path: "c.ts" },
      ],
      { before: () => "", after: () => "", linesOf: lines(MAX_LINES) },
    );
    assert.equal(problems.length, 3);
  });

  it("allows only comment changes in the history lane", () => {
    const before = [
      "// Fixed in #5474 on 2026-09-24.",
      "const a = 1; // PR 4556",
      "/** Landed in #6001. */",
      'const url = "http://x//y";',
    ].join("\n");
    const after = [
      "// Retries once: the first read can race the writer.",
      "const a = 1;",
      'const url = "http://x//y";',
    ].join("\n");
    assert.equal(codeOnly(before), codeOnly(after));
    const { problems } = checkLane(
      "history-comments",
      [{ status: "M", path: "sdk/src/a.ts" }],
      { before: () => before, after: () => after, linesOf: lines(5) },
    );
    assert.deepEqual(problems, []);
  });

  it("catches code hidden behind a comment marker", () => {
    assert.notEqual(
      codeOnly("/* fixed in #123 */ doThing();"),
      codeOnly("/* why */ doOther();"),
    );
    assert.notEqual(
      codeOnly("class A {\n  *gen() {}\n}"),
      codeOnly("class A {\n  *other() {}\n}"),
    );
    assert.notEqual(
      codeOnly("const a = 1; // #5474"),
      codeOnly("const a = 2;"),
    );
    assert.notEqual(
      codeOnly('const s = "a  b"; // #5474'),
      codeOnly('const s = "a b";'),
    );
    assert.notEqual(
      codeOnly("const t = `x\n  y`;"),
      codeOnly("const t = `x\ny`;"),
    );
  });

  it("refuses a real tree that adds a file, and passes a real deletion", () => {
    const repo = mkdtempSync(join(tmpdir(), "slop-bot-"));
    try {
      const git = (...args) =>
        execFileSync("git", args, { cwd: repo, encoding: "utf8" });
      git("init", "-q");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "test");
      mkdirSync(join(repo, "sdk/src"), { recursive: true });
      writeFileSync(join(repo, "sdk/src/dead.ts"), "export const x = 1;\n");
      git("add", ".");
      git("commit", "-qm", "base");
      const run = () => {
        try {
          execFileSync("node", [CHECK, "--lane", "dead-files"], {
            cwd: repo,
            encoding: "utf8",
            stdio: "pipe",
          });
          return 0;
        } catch (error) {
          return error.status;
        }
      };
      git("rm", "-q", "sdk/src/dead.ts");
      assert.equal(run(), 0);
      // `git rm` removed the now-empty directory.
      mkdirSync(join(repo, "sdk/src"), { recursive: true });
      writeFileSync(join(repo, "sdk/src/new.ts"), "export const y = 2;\n");
      assert.equal(run(), 1);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("agent hooks", async () => {
  const {
    checkNewPath,
    checkEdit,
    editFragments,
    FILE_BUDGET,
    GROWTH_ALLOWANCE,
  } = await import("./hook.mjs");
  const HOOK = join(dirname(fileURLToPath(import.meta.url)), "hook.mjs");

  it("refuses scratch notes, spike folders and new root files", () => {
    assert.match(checkNewPath("NOTES-item-4.md", false), /scratch notes/);
    assert.match(checkNewPath("sdk/NOTES_plan.md", false), /scratch notes/);
    assert.match(checkNewPath(".spike-foo/run.mjs", false), /spike/);
    assert.match(checkNewPath("plan.md", false), /RFC/);
  });

  it("allows package files, existing files and allowlisted root files", () => {
    assert.equal(checkNewPath("sdk/src/new.ts", false), null);
    assert.equal(checkNewPath("plan.md", true), null);
    assert.equal(checkNewPath("CLAUDE.md", false), null);
  });

  it("reports what an edit added, not what the file already had", () => {
    const fragments = editFragments("Edit", {
      old_string: "const a = b;",
      new_string: "const a = b as any;",
    });
    const problem = checkEdit("sdk/src/a.ts", {
      ...fragments,
      fileBefore: "x as any\n",
      fileAfter: "x as any\nconst a = b as any;\n",
    });
    assert.match(problem, /`as any` casts: \+1/);

    const effect = checkEdit("mcpjam-inspector/client/src/a.tsx", {
      ...editFragments("Edit", {
        old_string: "const a = b;",
        new_string: "useEffect(() => setA(b), [b]);",
      }),
      fileBefore: "const a = b;\n",
      fileAfter: "useEffect(() => setA(b), [b]);\n",
    });
    assert.match(effect, /calls in the inspector client: \+1\. Derive the value/);

    const clean = checkEdit("sdk/src/a.ts", {
      ...editFragments("Edit", { old_string: "a", new_string: "b" }),
      fileBefore: "x as any\n",
      fileAfter: "x as any\n",
    });
    assert.equal(clean, null);
  });

  it("flags a file growing past the budget", () => {
    const under = "x\n".repeat(FILE_BUDGET - 1);
    const problem = checkEdit("sdk/src/a.ts", {
      before: "",
      after: "x\n".repeat(5),
      fileBefore: under,
      fileAfter: `${under}${"x\n".repeat(5)}`,
    });
    assert.match(problem, /line budget/);
  });

  it("lets a file already over the budget grow by the allowance only", () => {
    const big = "x\n".repeat(FILE_BUDGET + 10);
    const grow = (lines) =>
      checkEdit("sdk/src/a.ts", {
        before: "",
        after: "x\n".repeat(lines),
        fileBefore: big,
        fileAfter: `${big}${"x\n".repeat(lines)}`,
      });
    assert.equal(grow(GROWTH_ALLOWANCE), null);
    assert.match(grow(GROWTH_ALLOWANCE + 1), /line budget/);
  });

  it("ignores tests", () => {
    const problem = checkEdit("sdk/src/a.test.ts", {
      before: "",
      after: "x as any",
      fileBefore: "",
      fileAfter: "x as any",
    });
    assert.equal(problem, null);
  });

  it("exits 2 with the reason on stdin input, and 0 on garbage", () => {
    const run = (input) => {
      try {
        execFileSync("node", [HOOK], {
          input,
          encoding: "utf8",
          stdio: "pipe",
        });
        return { code: 0 };
      } catch (error) {
        return { code: error.status, stderr: error.stderr };
      }
    };
    const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
    const denied = run(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Write",
        tool_input: { file_path: join(root, "NOTES-item-9.md") },
      }),
    );
    assert.equal(denied.code, 2);
    assert.match(denied.stderr, /scratch notes/);
    assert.equal(run("not json").code, 0);
  });
});

describe("hook paths", async () => {
  const { repoPath } = await import("./hook.mjs");
  const { posix, win32 } = await import("node:path");

  it("normalizes native separators to git-style paths", () => {
    assert.equal(
      repoPath("/repo/sdk/src/a.ts", "/repo", posix),
      "sdk/src/a.ts",
    );
    assert.equal(
      repoPath("C:\\repo\\sdk\\src\\a.ts", "C:\\repo", win32),
      "sdk/src/a.ts",
    );
  });

  it("fails open when git cannot read HEAD", async () => {
    const { isMeasuredFile } = await import("./rules.mjs");
    const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
    // A measured file that already has casts. Read against an empty HEAD, a
    // Write to it would report all of them as new.
    const target = execFileSync(
      "git",
      ["grep", "-l", "as any", "--", "sdk/src"],
      {
        cwd: root,
        encoding: "utf8",
      },
    )
      .split("\n")
      .find((path) => path && isMeasuredFile(path));
    const HOOK = join(dirname(fileURLToPath(import.meta.url)), "hook.mjs");
    const input = JSON.stringify({
      hook_event_name: "PostToolUse",
      tool_name: "Write",
      tool_input: { file_path: join(root, target) },
    });
    // No git on PATH: the HEAD read fails for a reason other than a new path.
    execFileSync(process.execPath, [HOOK], {
      input,
      env: { PATH: "/nonexistent" },
      stdio: "pipe",
    });
  });
});

describe("lint on stop", async () => {
  const { lintTargets, trimOutput, repeatCheck, MAX_LINES } = await import(
    "./lint-stop.mjs"
  );

  it("lints only what the inspector's lint script covers", () => {
    assert.deepEqual(
      lintTargets([
        "mcpjam-inspector/client/src/App.tsx",
        "mcpjam-inspector/client/src/lib/a.test.ts",
        "mcpjam-inspector/server/routes/a.ts",
        "mcpjam-inspector/shared/types.ts",
        "mcpjam-inspector/server/routes/a.ts",
        "mcpjam-inspector/client/vite.config.ts",
        "mcpjam-inspector/client/src/index.css",
        "mcpjam-inspector/server/views/a.tsx",
        "mcpjam-inspector/scripts/a.mjs",
        "sdk/src/index.ts",
        "",
      ]),
      [
        "client/src/App.tsx",
        "client/src/lib/a.test.ts",
        "server/routes/a.ts",
        "shared/types.ts",
      ],
    );
    assert.deepEqual(lintTargets(["README.md", "sdk/src/a.ts"]), []);
  });

  it("keeps a short report whole and cuts a long one", () => {
    assert.equal(trimOutput("a\nb\n"), "a\nb");
    const long = Array.from({ length: MAX_LINES + 5 }, (_, i) => `line ${i}`);
    const trimmed = trimOutput(long.join("\n")).split("\n");
    assert.equal(trimmed.length, MAX_LINES + 1);
    assert.equal(trimmed[MAX_LINES - 1], `line ${MAX_LINES - 1}`);
    assert.match(trimmed[MAX_LINES], /^\.\.\. 5 more lines\. Run `npm run lint/);
  });

  it("reports the same failure on the same tree once, and again otherwise", () => {
    const first = repeatCheck("a.ts:1 error", "tree", "");
    assert.equal(first.repeat, false);
    assert.equal(repeatCheck("a.ts:1 error", "tree", first.seen).repeat, true);
    assert.equal(repeatCheck("a.ts:2 error", "tree", first.seen).repeat, false);
    assert.equal(repeatCheck("a.ts:1 error", "edited", first.seen).repeat, false);
  });
});

describe("repo hygiene", async () => {
  const { checkChange, parseNameStatus } = await import("./repo-hygiene.mjs");
  const { FILE_BUDGET, GROWTH_ALLOWANCE } = await import("./hook.mjs");
  const sizes = (map) => (path) => map[path] ?? 0;

  it("parses NUL-delimited name-status output", () => {
    assert.deepEqual(parseNameStatus("A\0NOTES-x.md\0M\0sdk/src/a.ts\0"), [
      { status: "A", path: "NOTES-x.md" },
      { status: "M", path: "sdk/src/a.ts" },
    ]);
  });

  it("fails litter and files crossing the budget", () => {
    const { failures } = checkChange(
      [
        { status: "A", path: "NOTES-item-9.md" },
        { status: "A", path: "plan.md" },
        { status: "A", path: "sdk/src/big.ts" },
        { status: "M", path: "sdk/src/grew.ts" },
      ],
      sizes({ "sdk/src/grew.ts": FILE_BUDGET - 10 }),
      sizes({
        "sdk/src/big.ts": FILE_BUDGET + 1,
        "sdk/src/grew.ts": FILE_BUDGET + 5,
      }),
    );
    assert.equal(failures.length, 4);
  });

  it("only warns when an already-large file grows past the allowance", () => {
    const grow = (lines) =>
      checkChange(
        [{ status: "M", path: "sdk/src/huge.ts" }],
        sizes({ "sdk/src/huge.ts": 2000 }),
        sizes({ "sdk/src/huge.ts": 2000 + lines }),
      );
    assert.deepEqual(grow(GROWTH_ALLOWANCE), { failures: [], warnings: [] });
    const { failures, warnings } = grow(GROWTH_ALLOWANCE + 1);
    assert.equal(failures.length, 0);
    assert.equal(warnings.length, 1);
  });

  it("ignores tests, deletions and shrinking files", () => {
    const { failures, warnings } = checkChange(
      [
        { status: "A", path: "sdk/src/big.test.ts" },
        { status: "D", path: "sdk/src/gone.ts" },
        { status: "M", path: "sdk/src/huge.ts" },
      ],
      sizes({ "sdk/src/huge.ts": 2000 }),
      sizes({ "sdk/src/big.test.ts": 5000, "sdk/src/huge.ts": 1900 }),
    );
    assert.deepEqual([failures, warnings], [[], []]);
  });
});

describe("pr-size verdict", async () => {
  const { verdict, parseNumstat, countPatchLines, parseLabels, LARGE, LIMIT } =
    await import("./pr-size.mjs");

  it("applies the approved size exception only to the exact repository and PR", () => {
    const approved = { repository: "MCPJam/inspector", pullRequestNumber: "5764" };
    assert.equal(verdict(LIMIT + 1, [], approved), "size-exception");
    assert.equal(verdict(LARGE, [], approved), "ok");
    assert.equal(verdict(LIMIT + 1, [], { ...approved, pullRequestNumber: "5765" }), "fail");
    assert.equal(verdict(LIMIT + 1, [], { ...approved, pullRequestNumber: "57640" }), "fail");
    assert.equal(verdict(LIMIT + 1, [], { ...approved, repository: "another/inspector" }), "fail");
    assert.equal(verdict(LIMIT + 1, [], { pullRequestNumber: "5764" }), "fail");
    assert.equal(verdict(LIMIT + 1, [], { repository: "MCPJam/inspector" }), "fail");
    assert.equal(verdict(LIMIT + 1, []), "fail");
  });

  it("counts NUL-delimited paths, including non-ASCII and tab ones", () => {
    const output = [
      "10\t2\tsdk/src/caf\u00e9.ts",
      "5\t0\tsdk/src/a.test.ts",
      "-\t-\tdocs/logo.png",
      "3\t3\tmcpjam-inspector/client/src/App.tsx",
      "4\t0\tsdk/src/weird\tname.ts",
      "-\t-\tsdk/src/opaque.ts",
      "",
    ].join("\0");
    const { files, uncounted } = parseNumstat(output);
    assert.deepEqual(
      files.map((file) => [file.path, file.lines]),
      [
        ["sdk/src/caf\u00e9.ts", 12],
        ["mcpjam-inspector/client/src/App.tsx", 6],
        ["sdk/src/weird\tname.ts", 4],
      ],
    );
    assert.deepEqual(uncounted, ["sdk/src/opaque.ts"]);
  });

  it("counts patch lines inside hunks only", () => {
    const patch = [
      "diff --git a/x.ts b/x.ts",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1 +1,2 @@",
      "-old",
      "+--flag",
      "+++counter",
    ].join("\n");
    assert.equal(countPatchLines(patch), 3);
  });

  /** The report for a repo whose last commit holds `files` on top of `base`. */
  function measure(base, files) {
    const repo = mkdtempSync(join(tmpdir(), "slop-size-"));
    try {
      const git = (...args) =>
        execFileSync("git", args, { cwd: repo, encoding: "utf8" });
      const write = (contents) => {
        for (const [path, text] of Object.entries(contents)) {
          mkdirSync(dirname(join(repo, path)), { recursive: true });
          writeFileSync(join(repo, path), text);
        }
        git("add", ".");
      };
      git("init", "-q");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "test");
      write(base);
      git("commit", "-qm", "base");
      write(files);
      git("commit", "-qm", "change");
      return execFileSync(
        "node",
        [
          join(dirname(fileURLToPath(import.meta.url)), "pr-size.mjs"),
          "--base",
          "HEAD^1",
        ],
        {
          cwd: repo,
          encoding: "utf8",
          env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
        },
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }

  it("counts source files a -diff attribute marks as binary", () => {
    const out = measure(
      { ".gitattributes": "*.ts -diff\n" },
      { "sdk/src/a.ts": "export const a = 1;\n".repeat(5) },
    );
    assert.match(out, /\*\*5\*\* changed lines/);
  });

  it("counts a moved line once", () => {
    const block = Array.from(
      { length: 30 },
      (_, i) => `export const value${i} = "moved line ${i}";\n`,
    ).join("");
    const out = measure(
      { "sdk/src/a.ts": block },
      { "sdk/src/a.ts": "export const kept = 1;\n", "sdk/src/b.ts": block },
    );
    // a.ts: +1 -30, b.ts: +30; the 30 removed lines reappear in b.ts.
    assert.match(out, /\*\*31\*\* changed lines .*30 moved lines counted once/);
  });

  it("keeps a label with a comma in its name whole", () => {
    assert.deepEqual(parseLabels('["review,mechanical"]'), [
      "review,mechanical",
    ]);
    assert.equal(
      verdict(LIMIT + 1, parseLabels('["review,mechanical"]')),
      "fail",
    );
    assert.deepEqual(parseLabels(undefined), []);
    assert.throws(() => parseLabels('"mechanical"'), /JSON array/);
  });

  it("is ok within budget", () => {
    assert.equal(verdict(LARGE, []), "ok");
  });

  it("flags a large PR and accepts either label", () => {
    assert.equal(verdict(LARGE + 1, []), "large");
    assert.equal(verdict(LARGE + 1, ["large-pr"]), "large-labelled");
    assert.equal(verdict(LARGE + 1, ["mechanical"]), "large-labelled");
  });

  it("fails over the hard limit unless mechanical", () => {
    assert.equal(verdict(LIMIT + 1, ["large-pr"]), "fail");
    assert.equal(verdict(LIMIT + 1, ["mechanical"]), "large-labelled");
  });
});

describe("hooks in a worktree", async () => {
  const { snapshotFile } = await import("./hook.mjs");
  const SLOP = dirname(fileURLToPath(import.meta.url));
  // Resolved: node runs a symlinked script under its real path, and the hook
  // runs only when it is the main module (macOS /var is /private/var).
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "slop-hook-")));
  after(() => rmSync(temp, { recursive: true, force: true }));
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  /** A repository with these scripts committed, so it can run its own hook. */
  const makeRepo = (name) => {
    const dir = join(temp, name);
    mkdirSync(join(dir, "sdk/src"), { recursive: true });
    git(dir, "init", "-q");
    git(dir, "config", "user.email", "test@example.com");
    git(dir, "config", "user.name", "test");
    cpSync(SLOP, join(dir, "scripts/slop"), { recursive: true });
    writeFileSync(join(dir, "sdk/src/a.ts"), "export const a = 1;\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    return dir;
  };
  const run = (event, hook) =>
    spawnSync("node", [hook], {
      input: JSON.stringify(event),
      encoding: "utf8",
    });

  // The hook loads from the main checkout, as `$CLAUDE_PROJECT_DIR` does in
  // a worktree session, and the session works in the worktree.
  const repo = makeRepo("repo");
  // The ratchet compares with origin/main, which a fresh repo lacks.
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  const wt = join(temp, "wt");
  git(repo, "worktree", "add", "-q", "--detach", wt);
  const HOOK = join(repo, "scripts/slop/hook.mjs");
  const hook = (event) => run(event, HOOK).status;

  it("checks an edit in the session's worktree, not the hook's checkout", () => {
    writeFileSync(join(wt, "sdk/src/a.ts"), "export const a = b as any;\n");
    const code = hook({
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_input: {
        file_path: join(wt, "sdk/src/a.ts"),
        old_string: "1",
        new_string: "b as any",
      },
    });
    assert.equal(code, 2);
    git(wt, "checkout", "--", "sdk/src/a.ts");
  });

  it("leaves another repository alone", () => {
    const other = makeRepo("other");
    git(other, "update-ref", "refs/remotes/origin/main", "HEAD");
    const newRootFile = (dir) => ({
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { file_path: join(dir, "PLAN.md"), content: "plan" },
    });
    assert.equal(hook(newRootFile(wt)), 2);
    assert.equal(hook(newRootFile(other)), 0);
    writeFileSync(join(other, "sdk/src/a.ts"), "export const a = b as any;\n");
    assert.equal(
      hook({
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: {
          file_path: join(other, "sdk/src/a.ts"),
          old_string: "1",
          new_string: "b as any",
        },
      }),
      0,
    );
    assert.equal(hook({ hook_event_name: "Stop", cwd: other }), 0);
  });

  it("counts files created during the turn, not files that were already there", () => {
    const session = `test-${process.pid}-${Date.now()}`;
    writeFileSync(join(wt, "sdk/src/before.ts"), "p.catch(() => {});\n");
    assert.equal(
      hook({
        hook_event_name: "UserPromptSubmit",
        cwd: wt,
        session_id: session,
      }),
      0,
    );
    assert.equal(
      hook({ hook_event_name: "Stop", cwd: wt, session_id: session }),
      0,
    );
    // What a Bash command might create: no Edit or Write hook saw it.
    writeFileSync(
      join(wt, "sdk/src/during.ts"),
      "export const d = x as any;\n",
    );
    assert.equal(
      hook({ hook_event_name: "Stop", cwd: wt, session_id: session }),
      2,
    );
    rmSync(join(wt, "sdk/src/before.ts"));
    rmSync(join(wt, "sdk/src/during.ts"));
    rmSync(snapshotFile(session, realpathSync(wt)), { force: true });
  });

  it("lets the turn end when the ratchet itself fails", () => {
    // No origin/main: the ratchet cannot find a base.
    const bare = makeRepo("no-origin");
    const result = run(
      { hook_event_name: "Stop", cwd: bare },
      join(bare, "scripts/slop/hook.mjs"),
    );
    assert.equal(result.status, 0);
    assert.match(result.stderr, /slop Stop check skipped/);
  });

  it("ignores an unwritable GITHUB_STEP_SUMMARY", () => {
    const result = spawnSync("node", [HOOK], {
      input: JSON.stringify({ hook_event_name: "Stop", cwd: wt }),
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: "/nonexistent/dir/summary.md",
      },
    });
    assert.equal(result.status, 0);
  });

  describe("lint on stop", () => {
    const lintRepo = makeRepo("lint");
    const pkg = join(lintRepo, "mcpjam-inspector");
    const eslintDir = join(pkg, "node_modules/eslint");
    // Stands in for ESLint: a marker in a file decides the verdict.
    const installEslint = () => {
      mkdirSync(join(eslintDir, "bin"), { recursive: true });
      writeFileSync(join(eslintDir, "package.json"), '{"name":"eslint"}');
      writeFileSync(
        join(eslintDir, "bin/eslint.js"),
        [
          'const { readFileSync } = require("node:fs");',
          'const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));',
          "let failed = false;",
          "for (const file of files) {",
          '  const text = readFileSync(file, "utf8");',
          '  if (text.includes("LINT_CRASH")) { console.error("config broke"); process.exit(2); }',
          '  if (text.includes("LINT_ERROR")) { console.log(file + ": error"); failed = true; }',
          "}",
          "process.exit(failed ? 1 : 0);",
        ].join("\n"),
      );
    };
    installEslint();
    mkdirSync(join(pkg, "server"), { recursive: true });
    writeFileSync(join(lintRepo, ".gitignore"), "node_modules/\n");
    writeFileSync(join(pkg, "server/old.ts"), "export const o = 1;\n");
    writeFileSync(join(pkg, "server/wip.ts"), "export const w = 1;\n");
    git(lintRepo, "add", ".");
    git(lintRepo, "commit", "-qm", "inspector");
    git(lintRepo, "update-ref", "refs/remotes/origin/main", "HEAD");
    const lintHook = join(lintRepo, "scripts/slop/hook.mjs");
    // The hook keeps its turn state in the temp directory; keep it in ours.
    const state = join(temp, "lint-state");
    mkdirSync(state);
    const lintRun = (event) =>
      spawnSync("node", [lintHook], {
        input: JSON.stringify(event),
        encoding: "utf8",
        env: { ...process.env, TMPDIR: state, TEMP: state, TMP: state },
      });
    const session = `lint-${process.pid}-${Date.now()}`;
    const event = (name) => ({
      hook_event_name: name,
      cwd: lintRepo,
      session_id: session,
    });
    const startTurn = () =>
      assert.equal(lintRun(event("UserPromptSubmit")).status, 0);
    // Claude Code sets stop_hook_active on the Stop that follows a block.
    const stop = (stop_hook_active = false) =>
      lintRun({ ...event("Stop"), stop_hook_active });
    const write = (path, text) => writeFileSync(join(pkg, path), text);

    it("leaves the branch's earlier changes and a person's edits alone", () => {
      write("server/old.ts", "export const o = 2; // LINT_ERROR\n");
      git(lintRepo, "commit", "-qam", "branch work");
      write("server/wip.ts", "export const w = 2; // LINT_ERROR\n");
      write("server/scratch.ts", "export const s = 1; // LINT_ERROR\n");
      startTurn();
      const result = stop();
      assert.equal(result.status, 0);
      assert.doesNotMatch(result.stderr, /ESLint/);
    });

    it("lints a file the turn edited, even one untracked before it", () => {
      write("server/scratch.ts", "export const s = 1;\n");
      startTurn();
      write("server/scratch.ts", "export const s = 2; // LINT_ERROR\n");
      const first = stop();
      assert.equal(first.status, 2);
      assert.match(first.stderr, /server\/scratch\.ts: error/);
      assert.doesNotMatch(first.stderr, /wip\.ts|old\.ts/);
      // The same report on the same files goes back once.
      assert.equal(stop(true).status, 0);
      // The same report on edited files is new.
      write("server/scratch.ts", "export const s = 3; // LINT_ERROR\n");
      assert.equal(stop(true).status, 2);
    });

    it("says so when ESLint cannot give a verdict", () => {
      startTurn();
      write("server/scratch.ts", "export const s = 4; // LINT_CRASH\n");
      const crash = stop();
      assert.equal(crash.status, 0);
      assert.match(crash.stderr, /ESLint Stop check skipped: config broke/);

      rmSync(eslintDir, { recursive: true, force: true });
      const missing = stop();
      assert.equal(missing.status, 0);
      assert.match(missing.stderr, /ESLint Stop check skipped: Cannot find/);
      installEslint();

      const unknown = lintRun({
        hook_event_name: "Stop",
        cwd: lintRepo,
        session_id: `${session}-x`,
      });
      assert.equal(unknown.status, 0);
      assert.match(unknown.stderr, /ESLint Stop check skipped: no turn-start/);
    });
  });

  it("stops on tracked changes but not on someone's untracked files", () => {
    writeFileSync(join(wt, "sdk/src/scratch.ts"), "p.catch(() => {});\n");
    assert.equal(hook({ hook_event_name: "Stop", cwd: wt }), 0);
    writeFileSync(join(wt, "sdk/src/a.ts"), "export const a = b as any;\n");
    assert.equal(hook({ hook_event_name: "Stop", cwd: wt }), 2);
  });
});
