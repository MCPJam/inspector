export const publisherFiles = [
  "workflows/release.yml",
  "scripts/publish-dependencies-first.mjs",
  "scripts/dependency-publish-evidence.mjs"
] as const;

// Keep recovery read-only until independent review verifies both the workflow
// and the publisher, including skipped attempts, pagination and stale reads.
// Add their Git blob IDs together, in publisherFiles order, never a branch.
export const reviewedPublishers: readonly [string, string, string][] = [];
