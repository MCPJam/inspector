import { expect, it } from "vitest";
import { buildXaaMintArgs } from "../xaa-mint.js";

const mint = (identity: { xaaSubject?: string; xaaEmail?: string }) => {
  const { subject, email } = buildXaaMintArgs({
    issuer: "https://idp.example.com",
    hostedMode: true,
    serverConfig: { url: "https://mcp.example.com", ...identity },
    serverId: "server",
    projectId: "project",
    bearerToken: "user",
  });
  return { subject, email };
};

it("connects as the server's own test person", () => {
  expect(mint({ xaaSubject: "alice", xaaEmail: "alice@example.com" })).toEqual({
    subject: "alice",
    email: "alice@example.com",
  });
});

// PP-447: the missing half is taken from the demo person.
it.fails("never connects as half one person and half another", () => {
  const demo = mint({});
  const args = mint({ xaaSubject: "alice" });
  expect(args.subject === "alice" && args.email === demo.email).toBe(false);
});
