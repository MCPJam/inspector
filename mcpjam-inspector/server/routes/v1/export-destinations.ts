/**
 * Public v1 EXPORT DESTINATIONS: an organization's own bucket (S3 or an
 * S3-compatible store, Google Cloud Storage, or Azure Blob) that session
 * exports are written into instead of being served as links. Shaped like
 * `./trace-destinations.ts`.
 *
 * Credentials are write-only. They cross this request once, into the
 * backend's credential store; no route returns them, and a read carries
 * `credentialHint` instead. Nothing here logs a request body.
 *
 * Convex authorizes every call: member to read, admin to write, and the
 * `export-destinations` flag on create, edit and test, never on switching a
 * destination off. What this file adds is addressing: a destination named
 * under another organization's path answers 404, checked before any write.
 *
 * Not in the public spec while availability is decided per organization (see
 * `KNOWN_UNDOCUMENTED`). Guest-denied by default.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { ConvexHttpClient } from "convex/browser";
import { createConvexClient } from "./convex-client.js";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { v1PageJson, v1Resource } from "./envelope.js";
import { readJsonObjectBody } from "./adapter.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { requireConvexIdParam } from "./convex-id-param.js";

const exportDestinations = new Hono();

const SCOPE = "v1.export-destinations";
const NOT_FOUND = "Export destination not found";
const BASE = "/organizations/:organizationId/export-destinations";
const ONE = `${BASE}/:destinationId`;

/**
 * `exportDestinations:toDestinationDto`, hand-mirrored. The backend drops the
 * credential reference before it answers, so there is no field to mirror.
 */
type DestinationRow = {
  id: string;
  organizationId: string;
  name: string;
  provider: "s3" | "gcs" | "azure_blob";
  bucket?: string;
  region?: string;
  endpoint?: string;
  accountName?: string;
  container?: string;
  prefix?: string;
  credentialHint: string;
  enabled: boolean;
  lastTest?: { at: number; ok: boolean; message: string };
  createdAt: number;
  updatedAt: number;
};

/** Field by field, so a field the backend gains is published on purpose. */
function toDestinationDto(row: DestinationRow) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    provider: row.provider,
    bucket: row.bucket ?? null,
    region: row.region ?? null,
    endpoint: row.endpoint ?? null,
    accountName: row.accountName ?? null,
    container: row.container ?? null,
    prefix: row.prefix ?? null,
    credentialHint: row.credentialHint,
    enabled: row.enabled,
    lastTest: row.lastTest
      ? {
          at: row.lastTest.at,
          ok: row.lastTest.ok,
          message: row.lastTest.message,
        }
      : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Not trimmed: the backend trims what it must, and nothing else rewrites a secret. */
const secret = z.string().max(4096).optional();
const credentialsSchema = z.strictObject({
  accessKeyId: secret,
  secretAccessKey: secret,
  sasToken: secret,
});
const field = z.string().max(2048).optional();
const nameSchema = z.string().trim().min(1).max(80);

const createSchema = z.strictObject({
  name: nameSchema,
  provider: z.enum(["s3", "gcs", "azure_blob"]),
  bucket: field,
  region: field,
  endpoint: field,
  accountName: field,
  container: field,
  prefix: field,
  credentials: credentialsSchema,
  enabled: z.boolean().optional(),
});

const updateSchema = z
  .strictObject({
    name: nameSchema.optional(),
    prefix: field,
    enabled: z.boolean().optional(),
    credentials: credentialsSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: "Provide at least one field to update.",
  });

async function convexFor(c: Context): Promise<ConvexHttpClient> {
  return createConvexClient(await getConvexBearerForRequest(c));
}

/** `list` and `create` take `v.id("organizations")`; a malformed one is a 404. */
function organizationIdOf(c: Context): string {
  return requireConvexIdParam(c, "organizationId", {
    scope: SCOPE,
    notFoundMessage: "Organization not found",
  });
}

/**
 * The destination the path names. `get` checks membership against the
 * destination's own organization; comparing it with the path's is what stops
 * a member of two organizations acting on one through the other's URL.
 */
async function readDestination(
  c: Context,
  client: ConvexHttpClient,
): Promise<DestinationRow> {
  let row: DestinationRow;
  try {
    row = (await client.query(
      "exportDestinations:get" as never,
      { destinationId: c.req.param("destinationId") } as never,
    )) as DestinationRow;
  } catch (error) {
    throw translateConvexReadError(error, {
      scope: SCOPE,
      notFoundMessage: NOT_FOUND,
      redactedIsRefusal: true,
    });
  }
  if (row.organizationId !== c.req.param("organizationId")) {
    throw new WebRouteError(404, ErrorCode.NOT_FOUND, NOT_FOUND);
  }
  return row;
}

/** Every write is a Convex action: credentials are stored by a Node action. */
async function write<T>(
  client: ConvexHttpClient,
  name: "create" | "update" | "remove" | "test",
  args: Record<string, unknown>,
): Promise<T> {
  try {
    return (await client.action(
      `exportDestinations:${name}` as never,
      args as never,
    )) as T;
  } catch (error) {
    throw translateConvexWriteError(error, { resource: "Export destination" });
  }
}

// GET /v1/organizations/:organizationId/export-destinations
exportDestinations.get(BASE, async (c) => {
  const organizationId = organizationIdOf(c);
  const client = await convexFor(c);
  let rows: DestinationRow[];
  try {
    rows = ((await client.query(
      "exportDestinations:list" as never,
      { organizationId } as never,
    )) ?? []) as DestinationRow[];
  } catch (error) {
    throw translateConvexReadError(error, {
      scope: SCOPE,
      notFoundMessage: "Organization not found",
      redactedIsRefusal: true,
    });
  }
  return v1PageJson(c, rows.map(toDestinationDto));
});

// POST /v1/organizations/:organizationId/export-destinations
exportDestinations.post(BASE, async (c) => {
  const organizationId = organizationIdOf(c);
  const body = parseWithSchema(createSchema, await readJsonObjectBody(c));
  const row = await write<DestinationRow>(await convexFor(c), "create", {
    organizationId,
    ...body,
  });
  return v1Resource(c, toDestinationDto(row), 201);
});

// GET /v1/organizations/:organizationId/export-destinations/:destinationId
exportDestinations.get(ONE, async (c) => {
  const row = await readDestination(c, await convexFor(c));
  return v1Resource(c, toDestinationDto(row));
});

// PATCH …/:destinationId: rename, change the prefix, switch on or off, or
// replace the credentials. Switching off alone needs no feature flag.
exportDestinations.patch(ONE, async (c) => {
  const body = parseWithSchema(updateSchema, await readJsonObjectBody(c));
  const client = await convexFor(c);
  const { id } = await readDestination(c, client);
  const row = await write<DestinationRow>(client, "update", {
    destinationId: id,
    ...body,
  });
  return v1Resource(c, toDestinationDto(row));
});

// DELETE …/:destinationId: the destination and its stored credentials go.
// Exports already written stay in the bucket.
exportDestinations.delete(ONE, async (c) => {
  const client = await convexFor(c);
  const { id } = await readDestination(c, client);
  await write<null>(client, "remove", { destinationId: id });
  return v1Resource(c, { id, deleted: true });
});

// POST …/:destinationId/test: write a marker object, report what the bucket
// said. Bodyless; the backend records the outcome as `lastTest` too.
exportDestinations.post(`${ONE}/test`, async (c) => {
  const client = await convexFor(c);
  const { id } = await readDestination(c, client);
  const result = await write<{ ok: boolean; message: string }>(client, "test", {
    destinationId: id,
  });
  return v1Resource(c, { id, ok: result.ok, message: result.message });
});

export default exportDestinations;
