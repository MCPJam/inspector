/**
 * The three ways this codebase asks "is this an object with named fields?".
 * They differ on arrays and on class instances, so the choice matters.
 *
 * Imports nothing, so the client, the server and Sentry's start-up code can
 * all use it without loading anything else.
 */

/** Any object that is not an array. Dates, Maps and class instances pass. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value itself when `isRecord` holds, so a chain can continue with `?.`. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

/**
 * Only what `JSON.parse` or `Object.create(null)` makes. A Date, a Map, a class
 * instance and an object from another realm all fail.
 */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
