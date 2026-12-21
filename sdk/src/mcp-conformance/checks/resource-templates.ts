/**
 * Resource templates for the two missing-resource checks: whether a listed
 * template could serve the made-up URI they read, and the server's full
 * template listing, read raw and marked incomplete when it was not read to
 * the end.
 */

import {
  jsonRpcError,
  jsonRpcResult,
  MAX_TOOLS_LIST_PAGES,
} from "../raw-http.js";
import type { RawHttpResult } from "../raw-http.js";

const METHOD_NOT_FOUND = -32601;

/**
 * The literal text around a template's `{…}` expressions, in order. One pass:
 * an expression runs from a `{` to the next `}`, and a `{` with no `}` after
 * it means none later has one either, so the rest is literal text.
 */
export function templateLiterals(template: string): string[] {
  const literals: string[] = [];
  let literalStart = 0;
  let at = 0;
  while (at < template.length) {
    const open = template.indexOf("{", at);
    if (open < 0) break;
    const close = template.indexOf("}", open + 1);
    if (close < 0) break;
    literals.push(template.slice(literalStart, open));
    literalStart = close + 1;
    at = close + 1;
  }
  literals.push(template.slice(literalStart));
  return literals;
}

/**
 * Whether `uri` fits the template's literal text, in order, with anything in
 * place of each expression. Every expression is read as matching anything, so
 * a template counts whenever it COULD match. Linear: no pattern is compiled
 * from server text, so no template can stall the run.
 */
export function templateMayMatch(template: string, uri: string): boolean {
  const literals = templateLiterals(template);
  if (literals.length === 1) return template === uri;
  const first = literals[0]!;
  const last = literals[literals.length - 1]!;
  const end = uri.length - last.length;
  if (end < first.length || !uri.startsWith(first) || !uri.endsWith(last)) {
    return false;
  }
  let at = first.length;
  for (const literal of literals.slice(1, -1)) {
    const found = uri.indexOf(literal, at);
    if (found < 0 || found + literal.length > end) return false;
    at = found + literal.length;
  }
  return true;
}

export interface TemplateListing {
  templates: string[];
  /** False when the listing was not read to the end. */
  complete: boolean;
}

/**
 * Walk `resources/templates/list` to its last page, under the page cap.
 * Cursors are opaque and may repeat, so only the cap bounds the walk. A
 * `-32601` answer means the server has no templates (complete). Any other
 * error, a malformed page, a cursor that is not a string, a thrown request or
 * a cursor still pending at the cap leaves the listing incomplete.
 */
export async function walkResourceTemplates(
  request: (id: number, cursor: string | undefined) => Promise<RawHttpResult>,
  startId: number
): Promise<TemplateListing> {
  const templates: string[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < MAX_TOOLS_LIST_PAGES; page += 1) {
      const result = await request(startId + page, cursor);
      const payload = jsonRpcResult(result);
      const listed = payload?.resourceTemplates;
      if (!Array.isArray(listed)) {
        const unsupported =
          page === 0 && jsonRpcError(result)?.code === METHOD_NOT_FOUND;
        return { templates, complete: unsupported };
      }
      for (const entry of listed) {
        const uriTemplate = (entry as { uriTemplate?: unknown } | null)
          ?.uriTemplate;
        if (typeof uriTemplate === "string") templates.push(uriTemplate);
      }
      const next = payload?.nextCursor;
      // Only an absent (or null) cursor ends the listing. A cursor of any
      // other type may point to a page that was never read.
      if (next === undefined || next === null) {
        return { templates, complete: true };
      }
      if (typeof next !== "string") return { templates, complete: false };
      cursor = next;
    }
  } catch {
    return { templates, complete: false };
  }
  return { templates, complete: false };
}
