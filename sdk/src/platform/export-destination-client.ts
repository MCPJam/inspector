/**
 * The export destination methods of `PlatformApiClient`, kept out of
 * `client.ts` like the session export methods. Credentials only go in.
 */
import {
  exportDestinationsPath as path,
  type PlatformExportDestination,
  type PlatformExportDestinationConfig,
  type PlatformExportDestinationCredentials,
  type PlatformExportDestinationDeleted,
  type PlatformExportDestinationTest,
} from "./export-destination-types.js";
import { SessionExportClient } from "./session-export-client.js";
import type { PlatformPage } from "./types.js";

type Org = { organizationId: string };
type One = Org & { destinationId: string };
type RequestOptions = { signal?: AbortSignal };

/** Picked, not spread: the route's bodies are strict. */
function credentialsBody(credentials?: PlatformExportDestinationCredentials) {
  if (!credentials) return undefined;
  const { accessKeyId, secretAccessKey, sasToken } = credentials;
  return { accessKeyId, secretAccessKey, sasToken };
}

export abstract class ExportDestinationClient extends SessionExportClient {
  listExportDestinations(
    params: Org,
    options?: RequestOptions
  ): Promise<PlatformPage<PlatformExportDestination>> {
    return this.request("GET", path(params.organizationId), {}, options);
  }

  getExportDestination(
    params: One,
    options?: RequestOptions
  ): Promise<PlatformExportDestination> {
    const { organizationId, destinationId } = params;
    return this.request(
      "GET",
      path(organizationId, destinationId),
      {},
      options
    );
  }

  /** The credentials go in here and are never returned. */
  createExportDestination(
    params: Org &
      PlatformExportDestinationConfig & {
        name: string;
        credentials: PlatformExportDestinationCredentials;
        enabled?: boolean;
      },
    options?: RequestOptions
  ): Promise<PlatformExportDestination> {
    const { organizationId, name, provider, bucket, region, endpoint } = params;
    const { accountName, container, prefix, enabled } = params;
    const body = {
      name,
      provider,
      bucket,
      region,
      endpoint,
      accountName,
      container,
      prefix,
      credentials: credentialsBody(params.credentials),
      enabled,
    };
    return this.request("POST", path(organizationId), { body }, options);
  }

  /** Rename, change the prefix, switch on or off, or replace the credentials. */
  updateExportDestination(
    params: One & {
      name?: string;
      prefix?: string;
      enabled?: boolean;
      credentials?: PlatformExportDestinationCredentials;
    },
    options?: RequestOptions
  ): Promise<PlatformExportDestination> {
    const { organizationId, destinationId, name, prefix, enabled } = params;
    const body = {
      name,
      prefix,
      enabled,
      credentials: credentialsBody(params.credentials),
    };
    return this.request(
      "PATCH",
      path(organizationId, destinationId),
      { body },
      options
    );
  }

  deleteExportDestination(
    params: One,
    options?: RequestOptions
  ): Promise<PlatformExportDestinationDeleted> {
    const { organizationId, destinationId } = params;
    return this.request(
      "DELETE",
      path(organizationId, destinationId),
      {},
      options
    );
  }

  /** Write a small marker object and report what the bucket said. */
  testExportDestination(
    params: One,
    options?: RequestOptions
  ): Promise<PlatformExportDestinationTest> {
    const { organizationId, destinationId } = params;
    return this.request(
      "POST",
      `${path(organizationId, destinationId)}/test`,
      {},
      options
    );
  }
}
