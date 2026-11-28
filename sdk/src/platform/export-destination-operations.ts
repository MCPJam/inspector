/**
 * Export destinations on every surface: an organization's own bucket that
 * session exports are written into. Organization admins configure them and
 * members read them; creating and testing one needs the organization to have
 * export destinations, and switching one off never does.
 */
import { z } from "zod";
import type {
  PlatformExportDestination,
  PlatformExportDestinationDeleted,
  PlatformExportDestinationTest,
} from "./export-destination-types.js";
import type { PlatformOperation } from "./operations.js";
import { noPermalink } from "./permalinks.js";
import type { PlatformPage } from "./types.js";

const ROUTE_NOTE =
  "No `organizations/:organizationId/export-destinations/:destinationId` route: the app has no page for an export destination yet.";
const WRITE_ONLY =
  "Credentials are write-only: no call returns them, so read them from a file or an environment variable rather than typing them.";

const organization = z
  .string()
  .trim()
  .min(1)
  .describe("Organization id, from list_organizations.");
const destination = z
  .string()
  .trim()
  .min(1)
  .describe("Export destination id, from list_export_destinations.");
const orgInput = z.object({ organization });
const oneInput = z.object({ organization, destination });
const optionalText = (description: string) =>
  z.string().trim().min(1).optional().describe(description);

const credentialsInput = z
  .object({
    accessKeyId: optionalText("S3 access key id, or a GCS HMAC key id."),
    secretAccessKey: z
      .string()
      .min(1)
      .optional()
      .describe("The secret that goes with accessKeyId."),
    sasToken: z
      .string()
      .min(1)
      .optional()
      .describe("Azure SAS token with write permission."),
  })
  .describe(
    `S3 and GCS take an access key pair; Azure takes sasToken. ${WRITE_ONLY}`
  );

export type ListExportDestinationsInput = z.infer<typeof orgInput>;
export type ExportDestinationInput = z.infer<typeof oneInput>;

export const listExportDestinationsOperation: PlatformOperation<
  ListExportDestinationsInput,
  PlatformPage<PlatformExportDestination>
> = {
  name: "list_export_destinations",
  title: "List MCPJam export destinations",
  description:
    "List an organization's export destinations, the buckets session exports can be written into: provider, bucket or container, prefix, whether each is enabled, and its last test. A credential hint appears; the credentials never do.",
  readOnly: true,
  permalink: noPermalink("route-not-addressable", ROUTE_NOTE),
  inputSchema: orgInput,
  async execute(input, { client, signal }) {
    return await client.listExportDestinations(
      { organizationId: input.organization },
      { signal }
    );
  },
};

export const getExportDestinationOperation: PlatformOperation<
  ExportDestinationInput,
  PlatformExportDestination
> = {
  name: "get_export_destination",
  title: "Get an MCPJam export destination",
  description:
    "Read one export destination: where it writes, whether it is enabled, its last test, and a hint of its credentials, never the credentials.",
  readOnly: true,
  permalink: noPermalink("route-not-addressable", ROUTE_NOTE),
  inputSchema: oneInput,
  async execute(input, { client, signal }) {
    return await client.getExportDestination(
      { organizationId: input.organization, destinationId: input.destination },
      { signal }
    );
  },
};

const createInput = orgInput.extend({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe("A label of 1 to 80 characters."),
  provider: z
    .enum(["s3", "gcs", "azure_blob"])
    .describe(
      "s3 (AWS S3, or an S3-compatible store at a public https endpoint), gcs, or azure_blob."
    ),
  bucket: optionalText("S3 or GCS bucket name."),
  region: optionalText("S3 region, such as us-east-1."),
  endpoint: optionalText(
    "Public https endpoint of an S3-compatible store, or of an Azure account."
  ),
  accountName: optionalText("Azure storage account name."),
  container: optionalText("Azure container name."),
  prefix: optionalText("The path object keys start with."),
  credentials: credentialsInput,
  enabled: z.boolean().optional().describe("Default true."),
});

export type CreateExportDestinationInput = z.infer<typeof createInput>;

export const createExportDestinationOperation: PlatformOperation<
  CreateExportDestinationInput,
  PlatformExportDestination
> = {
  name: "create_export_destination",
  title: "Create an MCPJam export destination",
  description: `Add a bucket session exports can be written into: S3 or an S3-compatible store, Google Cloud Storage, or Azure Blob. Needs an organization admin. ${WRITE_ONLY} Run test_export_destination afterwards to check the bucket accepts writes.`,
  readOnly: false,
  risk: "exposure",
  permalink: noPermalink("mutation-only"),
  inputSchema: createInput,
  async execute(input, { client, signal }) {
    const { organization: organizationId, ...body } = input;
    return await client.createExportDestination(
      { organizationId, ...body },
      { signal }
    );
  },
};

const updateInput = oneInput.extend({
  name: z.string().trim().min(1).max(80).optional().describe("A new label."),
  prefix: optionalText("A new path for object keys."),
  enabled: z
    .boolean()
    .optional()
    .describe(
      "false switches the destination off, which works even when the organization no longer has export destinations."
    ),
  credentials: credentialsInput.optional(),
});

export type UpdateExportDestinationInput = z.infer<typeof updateInput>;

export const updateExportDestinationOperation: PlatformOperation<
  UpdateExportDestinationInput,
  PlatformExportDestination
> = {
  name: "update_export_destination",
  title: "Update an MCPJam export destination",
  description: `Rename an export destination, change its prefix, switch it on or off, or replace its credentials. Needs an organization admin. ${WRITE_ONLY}`,
  readOnly: false,
  risk: "exposure",
  permalink: noPermalink("mutation-only"),
  inputSchema: updateInput,
  async execute(input, { client, signal }) {
    const { organization: organizationId, destination, ...body } = input;
    return await client.updateExportDestination(
      { organizationId, destinationId: destination, ...body },
      { signal }
    );
  },
};

export const deleteExportDestinationOperation: PlatformOperation<
  ExportDestinationInput,
  PlatformExportDestinationDeleted
> = {
  name: "delete_export_destination",
  title: "Delete an MCPJam export destination",
  description:
    "Delete an export destination and its stored credentials. Exports already written stay in the bucket. Needs an organization admin.",
  readOnly: false,
  risk: "destructive",
  permalink: noPermalink("mutation-only"),
  inputSchema: oneInput,
  async execute(input, { client, signal }) {
    return await client.deleteExportDestination(
      { organizationId: input.organization, destinationId: input.destination },
      { signal }
    );
  },
};

export const testExportDestinationOperation: PlatformOperation<
  ExportDestinationInput,
  PlatformExportDestinationTest
> = {
  name: "test_export_destination",
  title: "Test an MCPJam export destination",
  description:
    "Write a small marker object, mcpjam/connection-test.json under the prefix, to the destination's bucket and report whether it landed and what the bucket said. Needs an organization admin.",
  readOnly: false,
  risk: "none",
  permalink: noPermalink("mutation-only"),
  inputSchema: oneInput,
  async execute(input, { client, signal }) {
    return await client.testExportDestination(
      { organizationId: input.organization, destinationId: input.destination },
      { signal }
    );
  },
};
