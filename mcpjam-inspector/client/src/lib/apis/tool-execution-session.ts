const toolsSessionId = globalThis.crypto.randomUUID();

export function toolsSessionHeaders(): Record<string, string> {
  return { "X-MCP-Tools-Session": toolsSessionId };
}
