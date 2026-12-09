import {
  pausedProxyRelaySource,
  proxyRefreshControlSource,
  proxyRelayValidationSource,
} from "../forwarding/paused-proxy-relay.js";

export function patchCopilotRelayResume(source: string): string {
  const marker = "var mcpjamRefreshNativeMcp;";
  if (source.includes(marker)) return source;
  const bridge = "await runBridge({";
  const control = '      case "abort":';
  const start = "    const nativeServers = parseNativeMcpServers(start.nativeMcpServers);";
  const config = "nativeMcpSessionConfig(nativeServers);";
  const end = "  },\n  onStop: async () => {";
  if (![bridge, control, start, config, end].every((needle) => source.split(needle).length === 2)) {
    throw new Error("Copilot bridge does not support relay configuration refresh.");
  }
  return source
    .replace(bridge, `${pausedProxyRelaySource}${proxyRelayValidationSource}\n${marker}\n${bridge}`)
    .replace(control, `${proxyRefreshControlSource}${control}`)
    .replace(start, `${start}
    let pausedMcpRelay;
    let refreshNativeMcp;
    try {
      pausedMcpRelay = await mcpjamOpenPausedMcpRelay(nativeServers);
      if (pausedMcpRelay && Object.keys(pausedMcpRelay.config).length === Object.keys(nativeServers).length) {
        refreshNativeMcp = (servers) => {
          mcpjamValidateProxyRelayRefresh(nativeServers, servers);
          pausedMcpRelay.rotate(servers);
        };
        mcpjamRefreshNativeMcp = refreshNativeMcp;
      }`)
    .replace(config, "nativeMcpSessionConfig({ ...nativeServers, ...pausedMcpRelay?.config });")
    .replace(end, `    } finally {
      if (mcpjamRefreshNativeMcp === refreshNativeMcp) mcpjamRefreshNativeMcp = void 0;
      pausedMcpRelay?.close();
    }
${end}`);
}
