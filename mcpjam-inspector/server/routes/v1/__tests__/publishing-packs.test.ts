import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { convexToJson } from "convex/values";
import { getFunctionName } from "convex/server";
import JSZip from "jszip";
import { generatePublishingDraft } from "@mcpjam/sdk";
import type { PlatformReviewerAttempt } from "@mcpjam/sdk/platform";
import { reviewerSignInMethod } from "../publishing-pack-evidence.js";
import { sha256, publishingProof } from "../publishing-pack-store.js";
import routes from "../publishing-packs.js";
import { WebRouteError } from "../../web/errors.js";

const { client, generate } = vi.hoisted(() => ({
  client: { query: vi.fn(), mutation: vi.fn(), action: vi.fn() },
  generate: vi.fn(),
}));
vi.mock("../convex-client.js", () => ({ createConvexClient: () => client }));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: () => "test",
}));
vi.mock("../../../utils/computers/runtime-config.js", () => ({
  getInspectorServiceToken: () => "test-signing-key",
}));
vi.mock("../../../utils/analytics.js", () => ({ captureServerEvent: vi.fn() }));
vi.mock("../publishing-pack-source.js", () => ({
  discoverPublishingDraft: generate,
  sourcePluginBytes: vi.fn(),
}));
vi.mock("../directory-submissions.js", () => ({
  scopeOf: () => ({ projectId: "p1", submissionId: "s1" }),
  readSubmission: () => ({ id: "s1", serverId: "demo" }),
}));

describe("publishing pack API", () => {
  it("freezes the checked plugin ZIP, replays save by key, and keeps the original after an edit", async () => {
    const draft = generatePublishingDraft({
      directory: "openai",
      server: {
        name: "Review QA",
        url: "https://example.test/mcp",
        authentication: "oauth",
        tools: [
          {
            name: "get_workspace",
            description: "Read the current workspace.",
            inputSchema: {
              type: "object",
              $defs: { value: { type: "string" } },
            },
            annotations: { readOnlyHint: true },
          },
        ],
      },
    });
    generate.mockResolvedValue(draft);
    let draftRevision = 0;
    let current = draft;
    const archives = new Map<string, Uint8Array>();
    const stored = new Map<string, Uint8Array>();
    let grant = 0;
    let saved:
      | {
          number: number;
          draftRevision: number;
          packSha256: string;
          pluginSha256: string;
        }
      | undefined;
    const verifyCall = (op: string, args: Record<string, unknown>) => {
      const { serviceProof, ...signed } = args;
      const proof = serviceProof as { issuedAt: number; mac: string };
      expect(proof).toEqual(
        publishingProof(op, signed, "test-signing-key", proof.issuedAt),
      );
    };
    client.query.mockImplementation(async (ref, args) => {
      switch (getFunctionName(ref).split(":")[1]) {
        case "getDraft":
          return draftRevision
            ? { draft: current, revision: draftRevision }
            : null;
        case "findRevisionByKey":
          return saved ?? null;
        case "download":
          return {
            url: "https://files.test/download/" + args.kind,
            sha256:
              args.kind === "pack" ? saved?.packSha256 : saved?.pluginSha256,
            filename: args.kind + ".zip",
          };
        default:
          throw new Error("Unexpected read " + getFunctionName(ref));
      }
    });
    client.mutation.mockImplementation(async (ref, args) => {
      const op = getFunctionName(ref).split(":")[1];
      verifyCall(op, args);
      if (op === "putDraft") {
        // This is the same conversion the actual Convex transport applies.
        expect(() => convexToJson(args.draft)).not.toThrow();
        current = args.draft;
        return { draft: current, revision: ++draftRevision };
      }
      if (op === "beginUpload") {
        return {
          grantId: String(++grant),
          prefix: "private-prefix:",
          uploadUrl: "https://files.test/upload/" + grant,
        };
      }
      if (op === "saveRevision") {
        archives.set("plugin", stored.get(args.plugin.grantId)!);
        archives.set("pack", stored.get(args.pack.grantId)!);
        return (saved = {
          number: 1,
          draftRevision,
          packSha256: args.pack.sha256,
          pluginSha256: args.plugin.sha256,
        });
      }
      throw new Error("Unexpected write " + op);
    });
    client.action.mockImplementation(async (_ref, args) => {
      verifyCall("sealUpload", args);
      const bytes = stored.get(args.storageId)!;
      return { grantId: args.grantId, sha256: sha256(bytes) };
    });
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const key = input.split("/").at(-1)!;
      if (input.includes("/upload/")) {
        const bytes = Buffer.from(await (init!.body as Blob).arrayBuffer());
        expect(bytes.subarray(0, 15).toString()).toBe("private-prefix:");
        stored.set(key, bytes.subarray(15));
        return Response.json({ storageId: key });
      }
      return new Response(Uint8Array.from(archives.get(key)!));
    });
    try {
      const app = new Hono().route("/", routes);
      app.onError((error, c) =>
        c.json(
          { message: error.message },
          error instanceof WebRouteError ? (error.status as 400) : 500,
        ),
      );
      const url = "/projects/p1/directory-submissions/s1/packs";
      const send = (suffix: string, body: unknown, method = "POST") =>
        app.request(url + suffix, {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      expect((await send("/generate", { expectedRevision: 0 })).status).toBe(
        200,
      );
      expect((await send("/generate", { expectedRevision: 0 })).status).toBe(
        409,
      );
      expect(
        (
          await send(
            "",
            {
              expectedRevision: 1,
              edits: { evidence: { reviewer: { status: "passed" } } },
            },
            "PATCH",
          )
        ).status,
      ).toBe(400);
      const save = { expectedRevision: 1, idempotencyKey: "rehearsal-1" };
      const first = await send("/revisions", save);
      expect(first.status).toBe(201);
      expect(await (await send("/revisions", save)).json()).toEqual(
        await first.json(),
      );
      expect(grant).toBe(2);
      const read = async () => {
        const receipt = await (
          await app.request(url + "/revisions/1/download?kind=plugin")
        ).json();
        const bytes = new Uint8Array(
          await (await fetch(receipt.url)).arrayBuffer(),
        );
        expect(sha256(bytes)).toBe(receipt.sha256);
        return bytes;
      };
      const original = await read();
      const zip = await JSZip.loadAsync(original);
      expect(zip.file("mcp.json")).toBeTruthy();
      expect(
        JSON.parse(await zip.file("plugin.json")!.async("string")).version,
      ).toBe("1.0.0");
      expect(
        (
          await send(
            "",
            {
              expectedRevision: 1,
              edits: { listing: { description: "Changed listing" } },
            },
            "PATCH",
          )
        ).status,
      ).toBe(200);
      expect(await read()).toEqual(original);
      const pack = await JSZip.loadAsync(archives.get("pack")!);
      expect(await pack.file("plugin.zip")!.async("uint8array")).toEqual(
        original,
      );
      expect(
        JSON.parse(await pack.file("publishing-report.json")!.async("string"))
          .status,
      ).toBe("draft");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("binds authenticated tool proof to the fresh sign-in and server", () => {
    const attempt = {
      id: "attempt",
      state: "passed",
      serverId: "server",
      reviewerAccountId: "account",
      testedAt: 10,
      stages: [
        { stage: "sign-in", status: "passed" },
        { stage: "connected", status: "passed" },
      ],
    } as PlatformReviewerAttempt;
    const proof = { reviewerAccountId: "account" };
    expect(reviewerSignInMethod(proof, attempt, "server", 20)).toBe(
      "automatic",
    );
    expect(reviewerSignInMethod(proof, attempt, "server", 9)).toBeUndefined();
    expect(
      reviewerSignInMethod(
        { ...proof, reviewerAttemptId: "other" },
        attempt,
        "server",
        20,
      ),
    ).toBeUndefined();
    expect(
      reviewerSignInMethod(
        { reviewerAccountId: "someone-else" },
        attempt,
        "server",
        20,
      ),
    ).toBeUndefined();
    expect(
      reviewerSignInMethod(
        proof,
        { ...attempt, state: "failed" },
        "server",
        20,
      ),
    ).toBeUndefined();
    expect(
      reviewerSignInMethod(proof, { ...attempt, stages: [] }, "server", 20),
    ).toBeUndefined();
    expect(
      reviewerSignInMethod(proof, attempt, "different-server", 20),
    ).toBeUndefined();
    const handedOff = {
      ...attempt,
      testedAt: undefined,
      stages: [],
      humanSignInCompletedAt: 15,
    };
    expect(reviewerSignInMethod(proof, handedOff, "server", 20)).toBe(
      "human-assisted",
    );
    expect(
      reviewerSignInMethod(proof, handedOff, "server", 14),
    ).toBeUndefined();
  });
});
