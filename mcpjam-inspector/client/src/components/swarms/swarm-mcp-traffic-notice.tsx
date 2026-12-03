import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { TriangleAlert } from "lucide-react";
import type { SwarmMcpTrafficServer } from "@/shared/swarm-launch";
import { useSwarmClock } from "./use-swarm-clock";

export function SwarmMcpTrafficNotice({
  servers,
  active,
}: {
  servers?: SwarmMcpTrafficServer[];
  active: boolean;
}) {
  const lastResumeAt = active
    ? (servers ?? []).reduce(
        (latest, server) => Math.max(latest, server.resumeAt),
        0,
      )
    : 0;
  const now = Math.max(useSwarmClock(lastResumeAt), Date.now());
  const waiting = active
    ? (servers ?? []).filter((server) => server.resumeAt > now)
    : [];
  const refused = (servers ?? []).filter((server) => server.paymentRequired);
  if (!waiting.length && !refused.length) return null;
  return (
    <div className="space-y-2" aria-live="polite">
      {waiting.map(({ serverId, serverName, resumeAt }) => (
        <Alert key={serverId}>
          <AlertTitle>{serverName} rate-limited requests</AlertTitle>
          <AlertDescription>
            The server asked us to wait until{" "}
            {new Date(resumeAt).toLocaleString(undefined, {
              dateStyle: "short",
              timeStyle: "medium",
            })}
            .
          </AlertDescription>
        </Alert>
      ))}
      {refused.map(({ serverId, serverName }) => (
        <Alert key={serverId} variant="warning">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{serverName} returned HTTP 402</AlertTitle>
          <AlertDescription>
            Check the MCP server account’s billing or quota.
          </AlertDescription>
        </Alert>
      ))}
    </div>
  );
}
