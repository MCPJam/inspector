// @vitest-environment node
import { Hono } from "hono";
import { expect, it } from "vitest";
import { sandboxViewOwner, type SandboxViewOwner } from "../sandbox-view-owner.js";

it("scopes hosted browser storage to an account and project across sign-ins", async () => {
  const app = new Hono();
  app.get("/api/web/:actor/:project/:session", async (c) => {
    c.set("workosUserId", c.req.param("actor"));
    c.set("workosSessionId", c.req.param("session"));
    return c.json(await sandboxViewOwner(c, c.req.param("project")));
  });
  async function read(path: string): Promise<SandboxViewOwner> {
    const response = await app.request(`/api/web/${path}`);
    expect(response.status).toBe(200);
    return response.json();
  }
  const initial = await read("alice/project-one/session-one");
  const signedInAgain = await read("alice/project-one/session-two");
  expect(initial.originOwner).toBe(signedInAgain.originOwner);
  expect(initial.ownerHash).not.toBe(signedInAgain.ownerHash);
  expect((await read("bob/project-one/session-one")).originOwner).not.toBe(initial.originOwner);
  expect((await read("alice/project-two/session-one")).originOwner).not.toBe(initial.originOwner);
});
