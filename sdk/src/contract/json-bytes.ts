/**
 * A bounded size check for JSON a third party wrote, such as an MCP server's
 * tool schema, so a caller can refuse oversize data before doing work that
 * grows with its size.
 */

/** The largest input schema MCPJam checks a failed call's arguments against. */
export const MAX_CHECKED_SCHEMA_BYTES = 65_536;

/**
 * The UTF-8 bytes of `JSON.stringify(value)`, counted piece by piece so a huge
 * value costs no more than `cap` bytes of work; `undefined` once over `cap`, or
 * for a value JSON would not carry as plain data.
 */
export function jsonBytesWithin(
  value: unknown,
  cap: number
): number | undefined {
  const encoder = new TextEncoder();
  const pending: unknown[] = [value];
  let total = 0;
  const add = (bytes: number) => (total += bytes) <= cap;
  // A UTF-16 unit takes at least one UTF-8 byte, so a long string is over
  // before it is encoded.
  const stringBytes = (text: string) =>
    text.length > cap - total
      ? Infinity
      : encoder.encode(JSON.stringify(text)).length;
  const omitted = (item: unknown) =>
    item === undefined ||
    typeof item === "function" ||
    typeof item === "symbol";

  while (pending.length > 0) {
    const item = pending.pop();
    let fits: boolean;
    if (item === null || typeof item === "boolean") {
      fits = add(item === false ? 5 : 4);
    } else if (typeof item === "number") {
      fits = add(JSON.stringify(item).length);
    } else if (typeof item === "string") {
      fits = add(stringBytes(item));
    } else if (Array.isArray(item)) {
      fits = add(2);
      for (let i = 0; fits && i < item.length; i++) {
        fits = add(i > 0 ? 1 : 0);
        pending.push(omitted(item[i]) ? null : item[i]);
      }
    } else if (
      typeof item === "object" &&
      typeof (item as { toJSON?: unknown }).toJSON !== "function"
    ) {
      fits = add(2);
      let first = true;
      for (const key in item) {
        if (!fits) break;
        if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
        const entry = (item as Record<string, unknown>)[key];
        if (omitted(entry)) continue;
        fits = add((first ? 0 : 1) + stringBytes(key) + 1);
        first = false;
        pending.push(entry);
      }
    } else {
      return undefined;
    }
    if (!fits) return undefined;
  }
  return total;
}
