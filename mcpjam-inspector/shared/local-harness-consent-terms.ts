export const LOCAL_FOLDER_CONSENT_REVOKED = "local_folder_consent_revoked";

/** The terms shown when a user approves running a local harness. */
export interface LocalHarnessConsentExpectations {
  machineId: string;
  packVersion: string;
  treeDigest: string;
  permissionProfile: string;
  policyVersion: string;
}
