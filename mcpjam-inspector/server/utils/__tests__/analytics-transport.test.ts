import { afterEach, describe, expect, it, vi } from "vitest";
import { analyticsTransport } from "../analytics-transport";
import { RUNTIME_COMPAT } from "../../../server/utils/harness/local/runtime-compat";
import { rebuildServerAnalytics } from "../../../shared/strict-server-analytics";
import { PostHog } from "posthog-node";

const actor = "user_01H00000000000000000000000";
const host = "https://us.i.posthog.com";
afterEach(() => vi.unstubAllGlobals());

describe("server analytics network boundary", () => {
  it("receives and reconstructs actual posthog-node batches", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const client = new PostHog("public-token", {
      host,
      disableCompression: true,
      flushAt: 20,
      fetch: analyticsTransport(host, "public-token", () => false),
    });
    client.capture({
      distinctId: actor,
      event: "api_agent_turn_completed",
      properties: {
        outcome: "ok",
        platform: "docker",
        tool_call_count: 2,
        prompt: "PRIVATE_SENTINEL",
      },
    });
    await client.flush();
    await client.shutdown();
    expect(fetch).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(fetch.mock.calls[0][1].body);
    expect(payload.batch[0].properties.platform).toBe("docker");
    expect(payload.batch[0].properties.tool_call_count).toBe(2);
    expect(JSON.stringify(payload)).not.toContain("PRIVATE_SENTINEL");
  });
  it("preserves authenticated account email through the real flag evaluator", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{"featureFlags":{"local-harness-enabled":true}}'));
    vi.stubGlobal("fetch", fetch);
    const client = new PostHog("public-token", {
      host, fetch: analyticsTransport(host, "public-token", () => true),
    });
    await client.getAllFlags(actor, { personProperties: {
      email: "account@example.test", platform: "linux", customer: "PRIVATE_SENTINEL",
    } });
    await client.shutdown();
    const request = fetch.mock.calls.find(([url]) => String(url).includes("/flags/"));
    expect(request).toBeDefined();
    expect(JSON.parse(request![1].body).person_properties).toMatchObject({ email: "account@example.test", platform: "linux" });
    expect(request![1].body).not.toContain("PRIVATE_SENTINEL");
  });
  it("reconstructs a queued event and blocks it when DNT changes", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    let disabled = false;
    const send = analyticsTransport(host, "public-token", () => disabled);
    const body = JSON.stringify({
      batch: [
        {
          event: "send_message_server",
          distinct_id: actor,
          properties: {
            origin: "playground",
            tool_name: "PRIVATE_SENTINEL",
            $set: { email: "PRIVATE_SENTINEL" },
          },
          context: "PRIVATE_SENTINEL",
        },
      ],
    });
    const options = { method: "POST" as const, headers: {}, body };
    await send(`${host}/batch/`, options);
    expect(fetch).toHaveBeenCalledTimes(1);
    const landed = JSON.parse(fetch.mock.calls[0][1].body);
    expect(landed.batch[0].properties.origin).toBe("playground");
    expect(JSON.stringify(landed)).not.toContain("PRIVATE_SENTINEL");
    disabled = true;
    await send(`${host}/batch/`, options);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([actor, "0192a3f1-8c5e-7b3d-8f21-6a4c9e0d1b2f"])(
    "keeps flag evaluation for %s while removing person content",
    async (distinctId) => {
      const fetch = vi.fn().mockResolvedValue(new Response("{}"));
      vi.stubGlobal("fetch", fetch);
      const send = analyticsTransport(host, "public-token", () => true);
      await send(`${host}/flags/?v=2`, {
        method: "POST",
        headers: {},
        body: JSON.stringify({
          distinct_id: distinctId,
          person_properties: {
            email: "PRIVATE_SENTINEL",
            deployment: "self_hosted",
            platform: "mac",
            customer: "PRIVATE_SENTINEL",
          },
        }),
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][1].body).not.toContain("PRIVATE_SENTINEL");
      expect(JSON.parse(fetch.mock.calls[0][1].body).person_properties).toEqual(
        {
          deployment: "self_hosted",
          platform: "mac",
        },
      );
      expect(JSON.parse(fetch.mock.calls[0][1].body).distinct_id).toBe(
        distinctId,
      );
      await send(`${host}/flags/?v=2`, {
        method: "POST",
        headers: {},
        body: JSON.stringify({ distinct_id: "PRIVATE_SENTINEL" }),
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  // posthog-node 5.73.0 moved remote evaluation from `/flags/?v=2` to
  // `/flags/?v=4`. posthog-node is external to the server bundle, so an npx
  // install resolves the newest 5.x while hosted keeps the lockfile's version.
  it.each(["2", "4"])(
    "forwards flag evaluation on posthog-node's v%s flags endpoint",
    async (version) => {
      const fetch = vi.fn().mockResolvedValue(new Response("{}"));
      vi.stubGlobal("fetch", fetch);
      const send = analyticsTransport(host, "public-token", () => true);
      const url = `${host}/flags/?v=${version}`;
      await send(url, {
        method: "POST",
        headers: {},
        body: JSON.stringify({
          distinct_id: actor,
          person_properties: {
            email: "account@example.test",
            deployment: "self_hosted",
          },
          evaluation_runtime: "server",
        }),
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe(url);
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
        token: "public-token",
        distinct_id: actor,
        groups: {},
        group_properties: {},
        person_properties: {
          email: "account@example.test",
          deployment: "self_hosted",
        },
      });
    },
  );
  it.each([
    `${host}/flags/?v=4&config=true`,
    `${host}/flags/`,
    `${host}.example.test/flags/?v=4`,
  ])("drops a flags request to %s", async (url) => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const send = analyticsTransport(host, "public-token", () => true);
    await send(url, {
      method: "POST",
      headers: {},
      body: JSON.stringify({ distinct_id: actor }),
    });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects unregistered events, malformed identities and invalid scalars", () => {
    expect(rebuildServerAnalytics("attacker", actor, {})).toBeNull();
    expect(
      rebuildServerAnalytics("send_message_server", "attacker", {}),
    ).toBeNull();
    expect(
      rebuildServerAnalytics("api_agent_turn_completed", actor, {
        duration_ms: Infinity,
        outcome: "ok",
        tool_call_count: 3,
        op_names: ["PRIVATE_SENTINEL"],
      })?.properties,
    ).toEqual({ outcome: "ok", tool_call_count: 3 });
  });
  it("treats Object.prototype member names as unknown instead of throwing", () => {
    const inherited = JSON.parse(
      '{"constructor":"ok","toString":"x","hasOwnProperty":true,"valueOf":1,"__proto__":"ok"}',
    );
    expect(
      rebuildServerAnalytics("api_agent_turn_completed", actor, {
        ...inherited,
        outcome: "ok",
      })?.properties,
    ).toEqual({ outcome: "ok" });
    for (const event of ["constructor", "toString", "__proto__"])
      expect(rebuildServerAnalytics(event, actor, {})).toBeNull();
  });
});

it("retains source-owned scenario and harness runtime dimensions", () => {
  const actor = "user_01K00000000000000000000000";
  expect(rebuildServerAnalytics("send_message_server", actor, {
    origin: "scenario", source_type: "direct", success: true,
  })?.properties).toMatchObject({ origin: "scenario", source_type: "direct", success: true });
  expect(rebuildServerAnalytics("send_message_server", actor, {
    source_type: "scenario", harness_id: "cursor",
  })?.properties).toMatchObject({ source_type: "scenario", harness_id: "cursor" });
  const pack = Object.values(RUNTIME_COMPAT.harnesses["claude-code"].targets)[0]?.desired.packVersion;
  expect(pack).toBeTruthy();
  expect(rebuildServerAnalytics("local_runtime_install_started", actor, {
    harness_id: "claude-code", pack_version: pack,
  })?.properties).toMatchObject({ harness_id: "claude-code", pack_version: pack });
  expect(rebuildServerAnalytics("local_runtime_install_started", actor, {
    harness_id: "claude-code", pack_version: "999.999.999",
    source_type: "CUSTOMER_SENTINEL", success: "true",
  })?.properties).toEqual({ harness_id: "claude-code" });
});
