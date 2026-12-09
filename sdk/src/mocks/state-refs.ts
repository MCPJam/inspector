import type { JsonValue } from "./definition-types.js";

/**
 * `{{input.<path>}}` references in a state declaration. A reference is a root
 * and a dotted path of field names; there are no expressions. On a mock with
 * sign-in, `{{auth.subject}}`, `{{auth.email}}` and `{{auth.name}}` name the
 * signed-in test identity, so records can belong to it. A string that is
 * only one reference takes the value itself, type included; inside a longer
 * string it takes the value's text (a non-string as JSON).
 */

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type RefRoot = "input" | "record" | "records" | "auth";

const BRACES = /\{\{([^{}]*)\}\}/g;
const REF = /^(input|record|records|auth)((?:\.[A-Za-z0-9_$-]+)+)$/;
const AUTH_FIELDS = [".subject", ".email", ".name"];

/** What is wrong with one string's references, or `undefined` when they are fine. */
export function refProblem(
  text: string,
  roots: readonly RefRoot[]
): string | undefined {
  for (const [, inner] of text.matchAll(BRACES)) {
    const found = REF.exec(inner!);
    if (!found) {
      return `"{{${inner}}}" is not a reference. Write {{input.<field>}}; expressions are not supported.`;
    }
    if (found[1] === "auth" && !roots.includes("auth")) {
      return `"{{${inner}}}" names the signed-in identity, and this mock asks for no sign-in. Add an auth section, or remove the reference.`;
    }
    if (found[1] === "auth" && !AUTH_FIELDS.includes(found[2] ?? "")) {
      return `"{{${inner}}}" is not a sign-in field. Use {{auth.subject}}, {{auth.email}} or {{auth.name}}.`;
    }
    if (!roots.includes(found[1] as RefRoot)) {
      return `"{{${inner}}}" is not available here. Use ${roots.map((r) => `{{${r}.<field>}}`).join(" or ")}.`;
    }
  }
  if (text.replace(BRACES, "").match(/\{\{|\}\}/)) {
    return `"${text}" has an unmatched "{{" or "}}". Close the reference, or remove the braces.`;
  }
  return undefined;
}

type RefIssue = { path: string; message: string };

/** Every string under `value` that `problem` finds fault with, with its path under `path`. */
function stringProblems(
  value: unknown,
  path: string,
  problem: (text: string) => string | undefined
): RefIssue[] {
  if (typeof value === "string") {
    const message = problem(value);
    return message ? [{ path, message: `${path}: ${message}` }] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, i) =>
      stringProblems(item, `${path}[${i}]`, problem)
    );
  }
  if (isObj(value)) {
    return Object.entries(value).flatMap(([k, v]) =>
      stringProblems(v, `${path}.${k}`, problem)
    );
  }
  return [];
}

/** Every string under `value` with a problem, with its path under `path`. */
export function refProblems(
  value: unknown,
  path: string,
  roots: readonly RefRoot[]
): RefIssue[] {
  return stringProblems(value, path, (text) => refProblem(text, roots));
}

const AUTH_REF = /\{\{(auth((?:\.[A-Za-z0-9_$-]+)+))\}\}/g;

/**
 * The `{{auth.*}}` references in a saved answer, whose other text is free:
 * only a mock with sign-in fills them, and only its three fields.
 */
export function authRefProblems(
  value: unknown,
  path: string,
  signIn: boolean
): RefIssue[] {
  return stringProblems(value, path, (text) => {
    for (const [, inner, field] of text.matchAll(AUTH_REF)) {
      if (!signIn)
        return `"{{${inner}}}" names the signed-in identity, and this mock asks for no sign-in. Add an auth section, or remove the reference.`;
      if (!AUTH_FIELDS.includes(field ?? ""))
        return `"{{${inner}}}" is not a sign-in field. Use {{auth.subject}}, {{auth.email}} or {{auth.name}}.`;
    }
    return undefined;
  });
}

/** Whether any string under `value` holds a reference. */
export function hasRefs(value: unknown): boolean {
  if (typeof value === "string") return /\{\{/.test(value);
  if (Array.isArray(value)) return value.some(hasRefs);
  if (isObj(value)) return Object.values(value).some(hasRefs);
  return false;
}

/** A step into an array is an index (`rows.0`) and nothing else: `length` is not a field. */
const INDEX = /^(?:0|[1-9]\d*)$/;

function valueAt(scope: Obj, path: string): unknown {
  let node: unknown = scope;
  for (const step of path.split(".")) {
    const steppable = Array.isArray(node) ? INDEX.test(step) : isObj(node);
    if (!steppable || !Object.hasOwn(node as object, step)) return undefined;
    node = (node as Obj)[step];
  }
  return node;
}

export type Bound<T> = { ok: true; value: T } | { ok: false; missing: string };

/**
 * Fills every reference under `value` from `scope` (`{ input }`, or `{ input,
 * record }` for a result). A reference the scope cannot answer stops the fill
 * and is named, so a missing field never reaches a record as literal text. A
 * filled value is never filled again.
 */
export function bindRefs<T extends JsonValue>(value: T, scope: Obj): Bound<T> {
  let missing: string | undefined;
  const fill = (node: JsonValue): JsonValue => {
    if (missing !== undefined) return node;
    if (typeof node === "string") {
      const whole = /^\{\{([^{}]*)\}\}$/.exec(node);
      if (whole) {
        const found = valueAt(scope, whole[1]!);
        if (found === undefined) missing = whole[1]!;
        return found === undefined ? node : (found as JsonValue);
      }
      return node.replace(BRACES, (text, inner: string) => {
        const found = valueAt(scope, inner);
        if (found === undefined) {
          missing ??= inner;
          return text;
        }
        return typeof found === "string" ? found : JSON.stringify(found);
      });
    }
    if (Array.isArray(node)) return node.map(fill);
    if (isObj(node)) {
      return Object.fromEntries(
        Object.entries(node).map(([k, v]) => [k, fill(v as JsonValue)])
      );
    }
    return node;
  };
  const filled = fill(value);
  return missing === undefined
    ? { ok: true, value: filled as T }
    : { ok: false, missing };
}
