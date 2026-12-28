import { expect, it, vi } from "vitest";
import { listMockSkills } from "@mcpjam/sdk/mocks";
import { fullManifestDigest } from "../../../../shared/server-skill-refs.js";
import type { MockDoorContext } from "../registry.js";
import { serveMock } from "../route.js";
import { resolvedMock } from "./helpers.js";

const main = "skill://orders/order-lookup/SKILL.md";
const routing = "skill://orders/order-lookup/routing.md";
const definition = {
  resources: {
    [main]: { text: "---\nname: order-lookup\ndescription: Lookup\n---\nRead routing.md" },
    [routing]: { text: "Packed" },
    "skill://other/SKILL.md": { text: "Other" },
    "orders://recent": { text: "Not a skill" },
  },
};
const run = { runId: "private", epoch: 2 };
const resolved = resolvedMock({ definition, run: { ...run, expiresAt: Date.now() + 300000 } });

async function binding() {
  const [skill] = await listMockSkills(definition, []);
  if (!Array.isArray(skill.resources)) throw new Error("Expected enumerated files");
  return {
    projectId: resolved.projectId,
    pinnedVersion: resolved.version,
    grant: "bootstrap",
    bearerToken: "synthetic",
    caller: {},
    profile: { timeoutMs: 5000, advertiseSkillsExtension: true },
    journeyRun: run,
    journeySkillScope: {
      version: 1,
      environmentId: "env",
      serverId: resolved.mockId,
      accountRef: "server:mock1",
      discovery: "complete",
      excludedUris: [],
      skills: [{
        uri: main,
        metadataDigest: "a".repeat(64),
        manifestDigest: await fullManifestDigest(skill.resources),
        files: skill.resources.map(({ uri, size, digest }) => ({ uri, size, digest: digest.slice(7) })),
      }],
    },
  } satisfies MockDoorContext;
}

async function denied(door: MockDoorContext, method: string, uri?: string, answer = resolved) {
  const request = new Request("https://mock.invalid", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { uri } }),
  });
  const open = vi.fn();
  const response = await serveMock(request, resolved.mockId, { kind: "in-process", ...door }, {
    resolve: async () => answer, open,
  });
  expect(response.status).toBe(403);
  expect(open).not.toHaveBeenCalled();
}

it("keeps planning list-only and rejects unreviewed, excluded and changed files", async () => {
  const door = await binding();
  await denied({ ...door, journeyRun: null }, "resources/read", main);
  await denied({ ...door, journeySkillScope: undefined }, "resources/read", routing);
  for (const uri of [undefined, "orders://recent", "skill://other/SKILL.md", routing + "?extra"]) {
    await denied(door, "resources/read", uri);
  }
  await denied(door, "skills/get", main);
  await denied(door, "resources/read", main, {
    ...resolved,
    definition: { resources: { ...definition.resources, [routing]: { text: "Changed" } } },
  });
  const excluded = { ...door.journeySkillScope, excludedUris: [routing] };
  await denied({ ...door, journeySkillScope: excluded }, "resources/read", main);
});

it.each(["skills/list", "resources/read"])("keeps %s pinned to the authorized isolated mock", async (method) => {
  const door = await binding();
  await denied({ ...door, profile: { timeoutMs: 5000 } }, method, main);
  await denied({ ...door, pinnedVersion: undefined }, method, main);
  await denied(
    { ...door, journeyReferenceBase: { serverId: "base", version: "1" }, journeyRun: undefined },
    method, main,
    { ...resolved, baseServerId: "base", baseJourneyReferenceVersion: "1", run: undefined },
  );
  for (const change of [
    { projectId: "other" },
    { version: 3 },
    { mockId: "other" },
    { baseServerId: "base" },
    { run: { ...run, epoch: 3, expiresAt: Date.now() + 300000 } },
  ]) {
    await denied(door, method, main, { ...resolved, ...change });
  }
});
