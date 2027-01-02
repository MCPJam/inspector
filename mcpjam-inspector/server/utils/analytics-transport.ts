import type { PostHogOptions } from "posthog-node";
import { randomUUID } from "node:crypto";
import { resolveAppVersion } from "./log-events.js";
import { serverOptsOutOfTelemetry } from "./telemetry-environment.js";
import { telemetryRecord } from "@mcpjam/sdk/internal/telemetry";
import {
  rebuildServerAnalytics,
  rolloutActorId,
  rolloutPersonProperties,
} from "../../shared/strict-server-analytics.js";

/** Check queued retries at the last network boundary as well as at capture. */
export function analyticsTransport(
  host: string,
  token: string,
  disabled: () => boolean,
): NonNullable<PostHogOptions["fetch"]> {
  // posthog-node picks the flags response version (`v=2` before 5.73.0, `v=4`
  // since) and is not bundled, so installs resolve different versions. The
  // body is rebuilt below the same way for every version.
  const flagsUrl = `${host}/flags/?v=`;
  return async (url, options) => {
    const dropped = () => new Response("{}", { status: 200 });
    if (options.method !== "POST" || typeof options.body !== "string")
      return dropped();
    let body: Record<string, unknown>;
    try {
      body = telemetryRecord(JSON.parse(options.body));
    } catch {
      return dropped();
    }
    if (url === `${host}/batch/`) {
      if (disabled() || !Array.isArray(body.batch)) return dropped();
      const batch = rebuildBatch(body.batch);
      if (!batch.length) return dropped();
      body = { api_key: token, batch };
    } else if (
      url.startsWith(flagsUrl) &&
      /^\d+$/.test(url.slice(flagsUrl.length))
    ) {
      // Local event capture can be off while flags remain enabled. The
      // process opt-out also covers the actor sent for a flag lookup.
      if (serverOptsOutOfTelemetry()) return dropped();
      const distinctId = rolloutActorId(body.distinct_id);
      if (!distinctId) return dropped();
      body = {
        token,
        distinct_id: distinctId,
        groups: {},
        group_properties: {},
        person_properties: rolloutPersonProperties(
          telemetryRecord(body.person_properties) as Record<string, string>,
          // This private client only receives email from verified account callers.
          typeof telemetryRecord(body.person_properties).email === "string"
            ? String(telemetryRecord(body.person_properties).email) : undefined,
        ),
      };
    } else return dropped();
    return fetch(url, {
      ...options,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  };
}

function rebuildBatch(rawBatch: unknown[]) {
  return rawBatch.flatMap((raw) => {
    const event = telemetryRecord(raw);
    const props = telemetryRecord(event.properties);
    const rebuilt = rebuildServerAnalytics(
      String(event.event),
      event.distinct_id,
      props,
    );
    if (!rebuilt) return [];
    // This is the API build that handled the operation. A client may be
    // running a different version. Never take either value from its payload.
    const version =
      rebuilt.event === "api_v1_request_completed" && props.deployment === "hosted"
        ? resolveAppVersion()
        : null;
    return [
      {
        event: rebuilt.event,
        distinct_id: rebuilt.distinctId,
        timestamp: new Date().toISOString(),
        properties: {
          ...rebuilt.properties,
          ...(version && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version)
            ? { inspector_server_version: version }
            : {}),
          $geoip_disable: true,
          $insert_id:
            typeof props.$insert_id === "string" &&
            /^[0-9a-f-]{36}$/.test(props.$insert_id)
              ? props.$insert_id
              : randomUUID(),
          source: "server",
          platform:
            typeof props.platform === "string" &&
            ["web", "npm", "docker", "electron"].includes(props.platform)
            ? props.platform
            : "npm",
          environment: [
            "prod",
            "dev",
            "staging",
            "preview",
            "local",
            "test",
          ].includes(String(props.environment))
            ? props.environment
            : "dev",
          deployment: props.deployment === "hosted" ? "hosted" : "self_hosted",
        },
      },
    ];
  });
}
