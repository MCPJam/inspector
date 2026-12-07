/** The terms shown when a user approves running a local harness. */
export interface LocalHarnessConsentExpectations {
  machineId: string;
  packVersion: string;
  treeDigest: string;
  permissionProfile: string;
  policyVersion: string;
}
