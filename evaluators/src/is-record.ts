/** Any object that is not an array. Dates, Maps and class instances pass. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
