/** An RFC 3339 date-time shown in a datetime-local input (local time). */
export function localDateTime(value: unknown): unknown {
  if (typeof value !== "string" || !value) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}${
    date.getSeconds() ? `:${pad(date.getSeconds())}` : ""
  }`;
}

/** A datetime-local value as the RFC 3339 date-time the schema asks for. */
export function rfc3339(value: unknown): unknown {
  if (typeof value !== "string" || !value) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toISOString().replace(/\.000Z$/, "Z");
}
