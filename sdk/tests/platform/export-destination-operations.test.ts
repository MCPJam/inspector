import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  createExportDestinationOperation,
  deleteExportDestinationOperation,
  getExportDestinationOperation,
  listExportDestinationsOperation,
  requestSessionExportOperation,
  testExportDestinationOperation,
  updateExportDestinationOperation,
} from "../../src/platform/index.js";

const BASE = "/api/v1/organizations/org-1/export-destinations";

/** A real client over a fetch that records each request and answers `{}`. */
function recordingClient() {
  const requests: Array<{ key: string; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({
        items: [{ id: "project-1", name: "P", organizationId: "org-1" }],
      });
    }
    requests.push({
      key: `${init?.method ?? "GET"} ${url.pathname}`,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json({});
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, requests };
}

const ONE = { organization: "org-1", destination: "dest-1" };

describe("export destination operations", () => {
  it("call each route, sending only the fields each body takes", async () => {
    const { client, requests } = recordingClient();
    await listExportDestinationsOperation.execute(
      { organization: "org-1" },
      { client }
    );
    await getExportDestinationOperation.execute(ONE, { client });
    await createExportDestinationOperation.execute(
      {
        organization: "org-1",
        name: "Lake",
        provider: "s3",
        bucket: "example-bucket",
        region: "us-east-1",
        credentials: {
          accessKeyId: "id",
          secretAccessKey: "secret",
          // A wider object's extra field: never forwarded.
          ...({ sessionToken: "not-sent" } as object),
        },
      },
      { client }
    );
    await updateExportDestinationOperation.execute(
      { ...ONE, enabled: false },
      { client }
    );
    await deleteExportDestinationOperation.execute(ONE, { client });
    await testExportDestinationOperation.execute(ONE, { client });

    expect(requests.map((request) => request.key)).toEqual([
      `GET ${BASE}`,
      `GET ${BASE}/dest-1`,
      `POST ${BASE}`,
      `PATCH ${BASE}/dest-1`,
      `DELETE ${BASE}/dest-1`,
      `POST ${BASE}/dest-1/test`,
    ]);
    expect(requests[2]!.body).toEqual({
      name: "Lake",
      provider: "s3",
      bucket: "example-bucket",
      region: "us-east-1",
      credentials: { accessKeyId: "id", secretAccessKey: "secret" },
    });
    expect(requests[3]!.body).toEqual({ enabled: false });
    expect(requests[5]!.body).toBeUndefined();
  });

  it("passes a destination through on a session export request", async () => {
    const { client, requests } = recordingClient();
    await requestSessionExportOperation.execute(
      { swarmRunId: "sr-1", destinationId: "dest-1" },
      { client }
    );
    expect(requests[0]).toEqual({
      key: "POST /api/v1/projects/project-1/session-exports",
      body: { swarmRunId: "sr-1", destinationId: "dest-1" },
    });
  });
});
