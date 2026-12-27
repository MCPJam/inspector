/**
 * How a server signs people in is decided in one place. The server's own
 * setting wins. A client that requires enterprise sign-in decides for servers
 * set to Automatic, and never quietly falls back to something weaker.
 */
import { expect, it } from "vitest";
import { XAA_ENTERPRISE_POLICY_EXTENSION } from "@mcpjam/sdk";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  parseXaaPolicyValue,
  resolveEffectiveAuthMethod,
  xaaPolicyFromMcpProfile,
  xaaPolicyRequiresConfiguration,
} from "../effective-auth.js";
import type { WebRouteError } from "../../routes/web/errors.js";

const POLICY = { idp: "mcpjam" } as const;
const maybe = (draw: Draw) => draw.pick([undefined, false, true]);

it("gives every server one auth method, its own choice first", async () => {
  await checkProperty(
    (draw) => {
      const server = {
        authMethod: draw.pick([
          undefined,
          "auto",
          "oauth",
          "xaa",
          "bearer",
          "none",
        ] as const),
        useOAuth: maybe(draw),
        useXaa: maybe(draw),
        authServerMode: draw.pick([undefined, "mcpjam", "own"] as const),
        clientId: draw.pick([undefined, "", "client-1"]),
      };
      const policy = draw.pick([undefined, POLICY]);
      const method = resolveEffectiveAuthMethod(server, policy);
      const unready = xaaPolicyRequiresConfiguration(server, policy);
      draw.note(`${JSON.stringify({ server, policy })}: ${method} ${unready}`);
      const { authMethod, useOAuth, useXaa } = server;
      const ready = Boolean(server.authServerMode && server.clientId);
      if (authMethod === "auto") {
        if (method !== (policy || ready ? "xaa" : "discover")) {
          return "auto is XAA when set up or required, and otherwise asks";
        }
        return unready === (policy !== undefined && !ready)
          ? undefined
          : "a required but missing setup is reported";
      }
      if (unready) return "only an auto server follows the host's policy";
      if (authMethod !== undefined) {
        return method === authMethod ? undefined : "an explicit method wins";
      }
      const old = useOAuth ? "oauth" : useXaa ? "xaa" : "none";
      if (method !== old) return "an old row follows its two switches";
    },
    { everyCase: true, maxCases: 5_000 },
  );
});

it("refuses a sign-in policy it does not know instead of dropping it", async () => {
  await checkProperty(
    (draw) => {
      const raw = draw.pick([
        null,
        "yes",
        7,
        [],
        {},
        POLICY,
        { ...POLICY, more: 1 },
        [POLICY],
        { idp: "MCPJAM" },
        { idp: "other" },
        { idp: null },
        { idp: ["mcpjam"] },
      ]);
      const stored = draw.pick([false, true]);
      const known = !Array.isArray(raw) && Object(raw).idp === "mcpjam";
      draw.note(`${JSON.stringify(raw)}, from ${stored ? "a host" : "a page"}`);
      try {
        const policy = stored
          ? xaaPolicyFromMcpProfile({
              extensions: { [XAA_ENTERPRISE_POLICY_EXTENSION]: raw },
            })
          : parseXaaPolicyValue(raw);
        if (!known) return "an unknown policy is an error";
        if (JSON.stringify(policy) !== JSON.stringify(POLICY)) return "read";
      } catch (error) {
        if (known) return "a known policy is read";
        const { status, details } = error as WebRouteError;
        if (status !== 409 || details?.reason !== "xaa_policy_invalid") {
          return "the error is a conflict, and says which";
        }
      }
    },
    { everyCase: true, maxCases: 100 },
  );
  expect(parseXaaPolicyValue(undefined)).toBeUndefined();
  expect(xaaPolicyFromMcpProfile(undefined)).toBeUndefined();
});
