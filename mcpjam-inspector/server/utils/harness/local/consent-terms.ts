import type { LocalHarnessConsentExpectations } from "../../../../shared/local-harness-consent-terms.js";
import { LOCAL_HARNESS_POLICY_VERSION } from "./targets.js";

export function localHarnessConsentTerms(
  machineId: string,
  pack: Pick<LocalHarnessConsentExpectations, "packVersion" | "treeDigest">,
): LocalHarnessConsentExpectations {
  return {
    machineId,
    packVersion: pack.packVersion,
    treeDigest: pack.treeDigest,
    permissionProfile: "workspace-edits",
    policyVersion: LOCAL_HARNESS_POLICY_VERSION,
  };
}

type ConsentClaims = Partial<Record<keyof LocalHarnessConsentExpectations, unknown>>;
const consentFields = ["machineId", "packVersion", "treeDigest", "permissionProfile", "policyVersion"] as const;

export class LocalHarnessConsentContextChangedError extends Error {
  constructor(
    readonly changed: (keyof LocalHarnessConsentExpectations)[],
    readonly current: LocalHarnessConsentExpectations,
  ) {
    super("Couldn't finish local setup because the approval details changed. Review them and allow setup again.");
  }

  responseBody() {
    return {
      error: this.message,
      reason: "consent-context-changed",
      changed: this.changed,
      current: this.current,
    };
  }
}

export function compareLocalHarnessConsent(
  claims: ConsentClaims,
  current: LocalHarnessConsentExpectations,
): LocalHarnessConsentContextChangedError | null {
  const changed = consentFields.filter((field) => claims[field] !== undefined && claims[field] !== current[field]);
  return changed.length ? new LocalHarnessConsentContextChangedError(changed, current) : null;
}

export function isLocalHarnessConsentExpectations(value: unknown): value is LocalHarnessConsentExpectations {
  if (typeof value !== "object" || value === null) return false;
  const claims: ConsentClaims = value;
  return consentFields.every((field) => {
    const claim = claims[field];
    return typeof claim === "string" && claim.length > 0;
  });
}
