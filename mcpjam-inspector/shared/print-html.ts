/**
 * Markup for documents the server prints, built as strings with every value
 * escaped. What they print can come from tools, servers and web pages, and
 * must only ever show as text.
 */

/** Markup that is already safe to print. */
export class Html {
  constructor(readonly text: string) {}
}

export type HtmlPart =
  Html | string | number | null | undefined | false | HtmlPart[];

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);
}

function print(part: HtmlPart): string {
  if (part === null || part === undefined || part === false) return "";
  if (part instanceof Html) return part.text;
  if (Array.isArray(part)) return part.map(print).join("");
  return escapeHtml(String(part));
}

/** A template whose values are escaped unless they are already `Html`. */
export function markup(
  strings: TemplateStringsArray,
  ...parts: HtmlPart[]
): Html {
  return new Html(
    strings.reduce(
      (out, text, i) => out + text + (i < parts.length ? print(parts[i]) : ""),
      "",
    ),
  );
}

/** One element with a fixed tag and class, around escaped content. */
export function element(
  tag: string,
  content: HtmlPart,
  className?: string,
): Html {
  const attribute = className ? ` class="${className}"` : "";
  return new Html(`<${tag}${attribute}>${print(content)}</${tag}>`);
}

/**
 * One `@font-face` rule for a woff2 face. Pass a data URL where the page may
 * fetch nothing.
 */
export function fontFaceRule(
  face: { family: string; weight: number },
  url: string,
): string {
  return (
    `@font-face{font-family:"${face.family}";font-style:normal;font-weight:${face.weight};` +
    `src:url(${JSON.stringify(url)}) format("woff2");}`
  );
}
