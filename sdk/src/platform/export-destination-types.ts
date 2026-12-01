/**
 * Export destination shapes: an organization's own bucket (S3 or an
 * S3-compatible store, Google Cloud Storage, or Azure Blob) that session
 * exports are written into instead of being served as links.
 *
 * Credentials are write-only. They go in on create and update, and nothing
 * returns them: a read carries `credentialHint` instead.
 */

export type PlatformExportDestinationProvider = "s3" | "gcs" | "azure_blob";

export interface PlatformExportDestination {
  id: string;
  organizationId: string;
  name: string;
  provider: PlatformExportDestinationProvider;
  bucket: string | null;
  region: string | null;
  endpoint: string | null;
  /** Azure only, with `container`. */
  accountName: string | null;
  container: string | null;
  /** Object keys start with this path. */
  prefix: string | null;
  /** Never the secret: "access key ending 1234", or "SAS token". */
  credentialHint: string;
  /** A disabled destination refuses new exports. */
  enabled: boolean;
  /** The last test write and what the bucket said. */
  lastTest: { at: number; ok: boolean; message: string } | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * Write-only. S3 and GCS take an access key pair (GCS: HMAC keys); Azure
 * takes a SAS token with write permission.
 */
export interface PlatformExportDestinationCredentials {
  accessKeyId?: string;
  secretAccessKey?: string;
  sasToken?: string;
}

/** Where a destination writes: the provider and its fields. */
export interface PlatformExportDestinationConfig {
  provider: PlatformExportDestinationProvider;
  bucket?: string;
  region?: string;
  endpoint?: string;
  accountName?: string;
  container?: string;
  prefix?: string;
}

export interface PlatformExportDestinationTest {
  id: string;
  /** Whether the test write landed; `message` says what the bucket said. */
  ok: boolean;
  message: string;
}

export interface PlatformExportDestinationDeleted {
  id: string;
  deleted: true;
}

/** An organization's export destinations, or one of them. */
export function exportDestinationsPath(
  organizationId: string,
  destinationId?: string
): string {
  const base = `/organizations/${encodeURIComponent(organizationId)}/export-destinations`;
  return destinationId === undefined
    ? base
    : `${base}/${encodeURIComponent(destinationId)}`;
}
