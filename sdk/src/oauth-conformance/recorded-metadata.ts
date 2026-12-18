import { describePkceMetadataNonConformance } from "../oauth/state-machines/shared/required-metadata.js";
import type {
  OAuthAuthMode,
  OAuthFlowState,
} from "../oauth/state-machines/types.js";
import type { NormalizedOAuthConformanceConfig, StepResult } from "./types.js";

/** Discovery already ran before login revealed the MCP version. Grade its recorded response. */
export function gradeRecordedMetadata(
  steps: StepResult[],
  state: OAuthFlowState,
  version: NormalizedOAuthConformanceConfig["protocolVersion"],
  authMode?: OAuthAuthMode,
): void {
  const step = steps.find((row) => row.step === "received_authorization_server_metadata");
  if (!step) return;

  const metadata = state.authorizationServerMetadata;
  const errors = [
    describePkceMetadataNonConformance(
      metadata?.code_challenge_methods_supported,
      version,
      authMode,
    ),
    version === "2026-07-28" && metadata?.issuer !== state.authorizationServerUrl
      ? "The recorded metadata issuer did not match the authorization server URL used for discovery."
      : undefined,
  ].filter(Boolean);
  if (errors.length) {
    step.status = "failed";
    step.error = { message: errors.join(" ") };
  }
}
