import { scanXMcpHeaderDeclarations } from "./mcp-client-manager/mcp-header-mirror.js";

/** An optional ancestor also allows the header-mapped argument to be omitted. */
function mayBeAbsent(schema: unknown, path: readonly string[]): boolean {
  for (const key of path) {
    if (!schema || typeof schema !== "object") return true;
    const required = Reflect.get(schema, "required");
    if (!Array.isArray(required) || !required.includes(key)) return true;
    schema = Reflect.get(schema, "properties")?.[key];
  }
  return false;
}

/** The declarations needed to construct and judge a valid S488 call. */
export function absentParamHeaderDeclarations(schema: unknown) {
  const scan = scanXMcpHeaderDeclarations(schema);
  if (!scan.valid || scan.declarations.some(({ type }) => type === "number"))
    return;
  const optional = scan.declarations.filter(({ path }) =>
    mayBeAbsent(schema, path)
  );
  return optional.length
    ? { declarations: scan.declarations, optional }
    : undefined;
}
