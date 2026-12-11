/**
 * Reads which page each outline entry of a Chromium-printed PDF points at.
 *
 * Chromium writes the outline (from the document's headings) and the page
 * tree as plain dictionaries; only page content is compressed. So the title
 * of each entry and the page object its destination names can be read
 * without a PDF library, and the page tree gives that object's number.
 */

const OBJECT = /(\d+) 0 obj\b([\s\S]*?)\bendobj\b/g;
const TITLE = /\/Title\s*(\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]*>)/;
const DEST = /\/Dest\s*\[\s*(\d+) 0 R/;

/** Outline titles and the 1-based page each points at; first entry wins. */
export function pdfOutlinePages(pdf: Uint8Array): Map<string, number> {
  const text = Buffer.from(pdf).toString("latin1");
  const objects = new Map<number, string>();
  for (const [, id, body] of text.matchAll(OBJECT)) {
    objects.set(Number(id), body ?? "");
  }
  const order = pageOrder(objects);
  const pages = new Map<string, number>();
  for (const body of objects.values()) {
    const title = TITLE.exec(body);
    const dest = DEST.exec(body);
    if (!title?.[1] || !dest) continue;
    const index = order.indexOf(Number(dest[1]));
    const name = decodePdfString(title[1]).replace(/\s+/g, " ").trim();
    if (index !== -1 && !pages.has(name)) pages.set(name, index + 1);
  }
  return pages;
}

/** Page object numbers in page order, from the catalog's page tree. */
function pageOrder(objects: Map<number, string>): number[] {
  const catalog = [...objects.values()].find((body) =>
    /\/Type\s*\/Catalog\b/.test(body),
  );
  const root = catalog ? /\/Pages\s+(\d+) 0 R/.exec(catalog) : null;
  const order: number[] = [];
  const walk = (id: number, depth: number) => {
    const body = objects.get(id);
    if (!body || depth > 32) return;
    if (/\/Type\s*\/Pages\b/.test(body)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(body)?.[1] ?? "";
      for (const [, kid] of kids.matchAll(/(\d+) 0 R/g)) {
        walk(Number(kid), depth + 1);
      }
    } else if (/\/Type\s*\/Page\b/.test(body)) {
      order.push(id);
    }
  };
  if (root?.[1]) walk(Number(root[1]), 0);
  return order;
}

const ESCAPES: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  b: "\b",
  f: "\f",
};

/** A PDF string, literal `(…)` or hex `<…>`, as text. */
export function decodePdfString(token: string): string {
  const bytes = token.startsWith("<")
    ? Buffer.from(token.slice(1, -1).replace(/\s+/g, ""), "hex")
    : Buffer.from(
        token
          .slice(1, -1)
          .replace(/\\([0-7]{1,3}|[\s\S])/g, (_, code: string) =>
            /^[0-7]/.test(code)
              ? String.fromCharCode(parseInt(code, 8))
              : (ESCAPES[code] ?? code),
          ),
        "latin1",
      );
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const even = bytes.length - (bytes.length % 2);
    return Buffer.from(bytes.subarray(2, even)).swap16().toString("utf16le");
  }
  return bytes.toString("latin1");
}
