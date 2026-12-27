/**
 * JSON shown in MCPJam can come from any server. Coloring it must keep every
 * character and never let the server's text become markup, because the page
 * inserts the result as HTML.
 */
import { expect, it } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { highlightJson, tokenizeJson } from "../internal/json-tokens";

type Path = (string | number)[];
interface Leaf {
  type: string;
  text: string;
  path: Path;
}

/** Writes a random document, noting every key and value it writes. */
function write(draw: Draw, path: Path, leaves: Leaf[], depth: number): string {
  const gap = () => draw.pick(["", " ", "\n  ", "\t"]);
  const leaf = (type: string, text: string, at = path) => {
    leaves.push({ type, text, path: at });
    return text;
  };
  // Mostly containers near the top, so that paths get long.
  const kind =
    depth > 0 ? draw.pick([0, 1, 2, 3, 4, 5, 6, 5, 6, 5, 6]) : draw.choice(4);
  if (kind === 5) {
    const items = draw.list(3, (at) =>
      write(draw, [...path, at], leaves, depth - 1),
    );
    return `[${gap()}${items.join(`${gap()},${gap()}`)}${gap()}]`;
  }
  if (kind === 6) {
    const items = draw.list(3, () => {
      const key = draw.pick(["a", "b", 'q"q', "", "0", "a.b", "}", "é"]);
      const at = [...path, key];
      const name = leaf("key", JSON.stringify(key), at);
      return `${name}${gap()}:${gap()}${write(draw, at, leaves, depth - 1)}`;
    });
    return `{${gap()}${items.join(`${gap()},${gap()}`)}${gap()}}`;
  }
  if (kind === 0) return leaf("null", "null");
  if (kind === 1) return leaf("boolean", "true");
  if (kind === 2) return leaf("boolean-false", "false");
  if (kind === 3) {
    return leaf(
      "number",
      draw.pick(
        [...Array(10).keys()]
          .map(String)
          .concat("-1", "12.50", "1e9", "-0.1E-2", "3e+4"),
      ),
    );
  }
  return leaf(
    "string",
    draw.pick([
      '""',
      '"a"',
      '"\\""',
      '"\\\\"',
      '"{[,:]}"',
      '"\\u00e9<b>&"',
      '"null"',
    ]),
  );
}

it("gives every key and value its type and its path", async () => {
  const report = await checkProperty(
    (draw) => {
      const leaves: Leaf[] = [];
      const text = write(draw, [], leaves, 3);
      draw.note(text);
      expect(() => JSON.parse(text)).not.toThrow();
      const tokens = tokenizeJson(text);
      const found = tokens.filter((token) => token.type !== "punctuation");
      draw.note(JSON.stringify(found));
      if (
        JSON.stringify(
          found.map((token) => [token.type, token.value, token.path]),
        ) !==
        JSON.stringify(leaves.map((leaf) => [leaf.type, leaf.text, leaf.path]))
      ) {
        return "each key and value, in order, with its path";
      }
      for (const token of found) {
        const last = token.path!.at(-1);
        const named = typeof last === "string" ? last : undefined;
        if (token.keyName !== named)
          return "a value knows the key it belongs to";
      }
      const marks = tokens.filter((token) => token.type === "punctuation");
      const bare = leaves.reduce(
        (left, leaf) => left.replace(leaf.text, ""),
        text,
      );
      if (
        marks.map((token) => token.value).join("") !== bare.replace(/\s/g, "")
      ) {
        return "and the rest is punctuation";
      }
      if (leaves.some((leaf) => leaf.path.length > 2)) draw.saw("deep");
      return undefined;
    },
    { runs: 10_000, seed: 7, maxMs: 1_000 },
  );
  expect(report.saw["deep"]).toBeGreaterThan(1_000);
});

it("loses none of the text, even when it is not JSON", async () => {
  await checkProperty(
    (draw) => {
      const text = draw
        .list(9, () =>
          draw.pick([
            '"',
            "{",
            "}",
            "[",
            "]",
            ":",
            ",",
            " ",
            "\\",
            "\n",
            "-",
            ".",
            "1",
            "e",
            "true",
            "fals",
            "null",
            "nul",
            "T",
            "<b>",
            "&amp;",
            "é",
            "\u{1F600}",
          ]),
        )
        .join("");
      draw.note(JSON.stringify(text));
      let at = 0;
      for (const token of tokenizeJson(text)) {
        if (token.start < at) return "tokens come in order and never overlap";
        if (token.value === "") return "no token is empty";
        if (text.slice(token.start, token.end) !== token.value)
          return "a token is its text";
        at = token.end;
      }
      const html = highlightJson(text);
      const shown = html
        .replace(/<span class="json-[a-z-]+">|<\/span>/g, "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
      if (shown !== text) return "highlighting shows the same text";
      // The page inserts this as HTML, and the JSON can come from any server.
      if (/<(?!\/?span)/.test(html)) return "and nothing in it becomes markup";
      return undefined;
    },
    { runs: 20_000, seed: 8, maxMs: 1_000 },
  );
});
