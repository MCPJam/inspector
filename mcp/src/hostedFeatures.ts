import {
  PlatformApiClient,
  featureAvailabilityFromReport,
} from "@mcpjam/sdk/platform";
import { platformPrivacyOptions } from "./platformPrivacy.js";
import type { PlatformToolContext } from "./server.js";

// tools/list has no project argument. Never guess among multiple memberships.
// Fetch again on tools/call, even when a client retains its previous tool list.
export async function hostedFeatures(
  baseUrl: string,
  token: string,
  organizationId?: string,
  telemetryOptedOut?: boolean,
): Promise<Pick<PlatformToolContext, "features" | "previewOrganizationId">> {
  const client = new PlatformApiClient({
    baseUrl,
    ...platformPrivacyOptions(telemetryOptedOut),
    getAuth: () => token,
    userAgent: "mcpjam-mcp-worker/0.2.0",
  });
  try {
    const report = await client.getMyFeatures();
    const target =
      organizationId ??
      (report.organizations?.length === 1
        ? report.organizations[0]?.organizationId
        : undefined);
    return {
      features: featureAvailabilityFromReport(report, target),
      ...(target ? { previewOrganizationId: target } : {}),
    };
  } catch {
    // Fall back to released tools only on older deployments or read failures.
    return { features: {} };
  }
}
