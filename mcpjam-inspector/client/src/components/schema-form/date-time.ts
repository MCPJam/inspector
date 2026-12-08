/** An RFC 3339 date-time shown in a datetime-local input (local time). */
export function localDateTime(value: unknown): unknown {
  if (typeof value !== "string" || !value) return value;
  if (!/([Zz]|[+-]\d{2}:\d{2})$/.test(value)) return value;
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

/** Date parsing normalizes nonexistent local times; reject that normalization. */
export function validLocalDateTime(value: unknown): boolean {
  if (typeof value !== "string" || !value) return true;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  if (/([Zz]|[+-]\d{2}:\d{2})$/.test(value)) return true;
  const parts = value.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/,
  );
  return (
    !!parts &&
    date.getFullYear() === Number(parts[1]) &&
    date.getMonth() + 1 === Number(parts[2]) &&
    date.getDate() === Number(parts[3]) &&
    date.getHours() === Number(parts[4]) &&
    date.getMinutes() === Number(parts[5]) &&
    date.getSeconds() === Number(parts[6] ?? 0) &&
    date.getMilliseconds() === Number((parts[7] ?? "").padEnd(3, "0"))
  );
}
