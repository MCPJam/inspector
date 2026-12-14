/** Add exact case tools to the pinned Claude bridge's native permission gate. */
export function patchClaudeCaseApproval(source: string): string {
  const mode = 'const permissionMode = input.start.permissionMode ?? "allow-all";';
  const bypass = 'permissionMode === "allow-all"';
  const settings = '...permissionSettings ? { settings: permissionSettings } : {}';
  const gate = '!inactiveNativeTools.has(toolName) && !nativeToolRequiresApproval';
  const bypassGate = `if (${bypass}) return {`;
  const bypassMode = `${bypass} ? "bypassPermissions"`;
  const dangerouslySkip = `allowDangerouslySkipPermissions: ${bypass}`;
  if (source.includes("const bypassPermissions = permissionMode")) return source;
  for (const anchor of [mode, settings, gate, bypassGate, bypassMode, dangerouslySkip]) {
    if (!source.includes(anchor)) throw new Error("Claude Code case approval bridge is incompatible.");
  }
  return source
    .replace(mode, `${mode}
  const caseTools = new Set(JSON.parse(input.start.env?.MCPJAM_CASE_APPROVAL_TOOLS ?? "[]"));
  const bypassPermissions = permissionMode === "allow-all" && caseTools.size === 0;`)
    .replace(bypassMode, 'bypassPermissions ? "bypassPermissions"')
    .replace(dangerouslySkip, "allowDangerouslySkipPermissions: bypassPermissions")
    .replace(bypassGate, "if (bypassPermissions) return {")
    .replace(settings, `${settings},
    ...(caseTools.size ? {
      settingSources: [],
      settings: {
        ...permissionSettings,
        permissions: {
          ...permissionSettings?.permissions,
          ask: [...(permissionSettings?.permissions?.ask ?? []), ...caseTools],
        },
      },
    } : {})`)
    .replace(gate, `!caseTools.has(toolName) && ${gate}`);
}
