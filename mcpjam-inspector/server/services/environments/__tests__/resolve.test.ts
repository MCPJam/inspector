import { describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import {
  environmentEffectiveServerIds,
  environmentLaunchConflictError,
  environmentLaunchRejectionError,
  environmentServerIds,
  environmentServerNames,
  environmentServerRefsForManager,
  isEnvironmentLaunchConflict,
  resolveEnvironmentForLaunch,
  translateEnvironmentResolveError,
  type ResolvedEnvironmentForLaunch,
} from "../resolve";
import { WebRouteError } from "../../../routes/web/errors";
import { machineUnattendedLocalHarnesses } from "../../../utils/harness/local/run-resources.js";
import { localHarnessCapabilities } from "../../evals/runner-capabilities.js";

const RESOLVED: ResolvedEnvironmentForLaunch = {
  environmentRef: { environmentId: "env-1", name: "Staging", revision: 4 },
  hostId: "host-1",
  hostName: "Alpha",
  hostConfigId: "hc_1",
  selectedServerIds: ["ps_1", "ps_2"],
  effectiveServerIds: ["ps_1", "ps_2"],
  pluginVersions: [],
  servers: [
    { serverId: "ps_1", name: "linear" },
    { serverId: "ps_2", name: "asana" },
  ],
};

/** A resolution whose environment pins a plugin that contributes a server. */
const RESOLVED_WITH_PLUGIN: ResolvedEnvironmentForLaunch = {
  ...RESOLVED,
  selectedServerIds: ["ps_1"],
  effectiveServerIds: ["ps_1", "ps_plugin"],
  pluginVersions: [
    {
      pluginId: "pl_1",
      pluginVersionId: "pv_1",
      name: "linear",
      bundleHash: "abc123",
    },
  ],
  servers: [
    { serverId: "ps_1", name: "linear" },
    { serverId: "ps_plugin", name: "linear-plugin" },
  ],
};

function fakeConvexClient(result: unknown) {
  return {
    query: async () => result,
  } as unknown as Parameters<typeof resolveEnvironmentForLaunch>[0];
}

describe("environmentServerIds", () => {
  it("prefers the live-healed server ids (manager keys by id, not name)", () => {
    expect(environmentServerIds(RESOLVED)).toEqual(["ps_1", "ps_2"]);
  });

  it("returns the healed id when a server was deleted and re-added (id != raw)", () => {
    expect(
      environmentServerIds({
        ...RESOLVED,
        selectedServerIds: ["ps_stale"],
        servers: [{ serverId: "ps_live", name: "linear" }],
      }),
    ).toEqual(["ps_live"]);
  });

  it("keeps a PRESENT-but-empty healed projection empty", () => {
    // `[]` is a real answer — every stored edge was genuinely removed during
    // live healing. Falling back here would resurrect the stored ids and
    // connect servers the environment no longer resolves to.
    expect(environmentServerIds({ ...RESOLVED, servers: [] })).toEqual([]);
  });

  it("falls back to effectiveServerIds when the projection is ABSENT (deploy skew)", () => {
    // An older backend omits `servers` entirely. The fallback must prefer the
    // effective set — `selectedServerIds` excludes plugin-contributed servers.
    expect(
      environmentServerIds({
        ...RESOLVED_WITH_PLUGIN,
        servers: undefined,
      }),
    ).toEqual(["ps_1", "ps_plugin"]);
  });

  it("falls back to selectedServerIds only when effectiveServerIds is also absent", () => {
    expect(
      environmentServerIds({
        ...RESOLVED,
        effectiveServerIds: undefined,
        servers: undefined,
      }),
    ).toEqual(["ps_1", "ps_2"]);
  });
});

describe("environmentServerNames", () => {
  it("projects display names aligned with the healed ids", () => {
    expect(environmentServerNames(RESOLVED)).toEqual(["linear", "asana"]);
  });

  it("is empty when the healed projection is absent or present-but-empty", () => {
    expect(
      environmentServerNames({
        ...RESOLVED,
        servers: undefined,
      }),
    ).toEqual([]);
    expect(environmentServerNames({ ...RESOLVED, servers: [] })).toEqual([]);
  });
});

describe("environmentServerRefsForManager", () => {
  const managerWith = (keys: string[]) => ({
    hasServer: (serverId: string) => keys.includes(serverId),
  });

  it("keeps the ids an id-keyed (hosted) manager already holds", () => {
    expect(
      environmentServerRefsForManager(RESOLVED, managerWith(["ps_1", "ps_2"])),
    ).toEqual(["ps_1", "ps_2"]);
  });

  it("falls back to the display name for a name-keyed (local) manager", () => {
    expect(
      environmentServerRefsForManager(
        RESOLVED,
        managerWith(["linear", "asana"]),
      ),
    ).toEqual(["linear", "asana"]);
  });

  it("keeps the id when no name is known, so the caller still reports it", () => {
    expect(
      environmentServerRefsForManager(
        { ...RESOLVED, servers: undefined },
        managerWith([]),
      ),
    ).toEqual(["ps_1", "ps_2"]);
  });
});

describe("environmentEffectiveServerIds", () => {
  it("echoes the STORED effective set, including plugin-contributed servers", () => {
    expect(environmentEffectiveServerIds(RESOLVED_WITH_PLUGIN)).toEqual([
      "ps_1",
      "ps_plugin",
    ]);
  });

  it("is the stored set, never the live-healed projection", () => {
    // The backend re-derives the STORED set to compare, so echoing healed ids
    // would read as drift for any server that had been delete-and-re-added.
    const healed: ResolvedEnvironmentForLaunch = {
      ...RESOLVED,
      effectiveServerIds: ["ps_stale"],
      servers: [{ serverId: "ps_live", name: "linear" }],
    };
    expect(environmentEffectiveServerIds(healed)).toEqual(["ps_stale"]);
  });

  it("falls back to the non-plugin closed set on deploy skew", () => {
    expect(
      environmentEffectiveServerIds({
        ...RESOLVED,
        effectiveServerIds: undefined,
      }),
    ).toEqual(["ps_1", "ps_2"]);
  });
});

describe("resolveEnvironmentForLaunch", () => {
  it("returns the resolver's closed set untouched", async () => {
    const resolved = await resolveEnvironmentForLaunch(
      fakeConvexClient(RESOLVED),
      { projectId: "p_1", environmentId: "env-1" },
    );
    expect(resolved).toEqual(RESOLVED);
  });

  it("parses the newer backend fields (effectiveServerIds, pluginVersions)", async () => {
    const resolved = await resolveEnvironmentForLaunch(
      fakeConvexClient(RESOLVED_WITH_PLUGIN),
      { projectId: "p_1", environmentId: "env-1" },
    );
    expect(resolved.effectiveServerIds).toEqual(["ps_1", "ps_plugin"]);
    expect(resolved.pluginVersions).toEqual([
      {
        pluginId: "pl_1",
        pluginVersionId: "pv_1",
        name: "linear",
        bundleHash: "abc123",
      },
    ]);
    expect(resolved.hostConfigId).toBe("hc_1");
  });

  it("still parses an older backend that omits the newer fields", async () => {
    const legacy = {
      environmentRef: { environmentId: "env-1", name: "Staging", revision: 4 },
      hostId: "host-1",
      selectedServerIds: ["ps_1"],
      servers: [{ serverId: "ps_1", name: "linear" }],
    };
    const resolved = await resolveEnvironmentForLaunch(
      fakeConvexClient(legacy),
      { projectId: "p_1", environmentId: "env-1" },
    );
    expect(resolved.effectiveServerIds).toBeUndefined();
    expect(environmentEffectiveServerIds(resolved)).toEqual(["ps_1"]);
  });

  it("404s a null / malformed resolution instead of running server-less", async () => {
    for (const bad of [null, {}, { environmentRef: {} }]) {
      await expect(
        resolveEnvironmentForLaunch(fakeConvexClient(bad), {
          projectId: "p_1",
          environmentId: "env-1",
        }),
      ).rejects.toMatchObject({ status: 404 });
    }
  });

  it("maps a missing backend function to a readable 400 (deploy-order skew)", async () => {
    const client = {
      query: async () => {
        throw new Error(
          "Could not find public function for 'projectEnvironments:resolveEnvironmentForLaunch'",
        );
      },
    } as unknown as Parameters<typeof resolveEnvironmentForLaunch>[0];
    await expect(
      resolveEnvironmentForLaunch(client, {
        projectId: "p_1",
        environmentId: "env-1",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("isEnvironmentLaunchConflict", () => {
  it("matches the structured ConvexError codes for BOTH preconditions", () => {
    expect(
      isEnvironmentLaunchConflict(
        new ConvexError({ code: "ENV_REVISION_CONFLICT", expected: 3 }),
      ),
    ).toBe(true);
    // Drift: the environment is unchanged but what it points at moved.
    expect(
      isEnvironmentLaunchConflict(new ConvexError({ code: "ENV_HOST_DRIFT" })),
    ).toBe(true);
    expect(
      isEnvironmentLaunchConflict(new ConvexError({ code: "CONFLICT" })),
    ).toBe(true);
  });

  it("falls back to a message probe, but never matches unrelated errors", () => {
    expect(
      isEnvironmentLaunchConflict(
        new Error("environment revision conflict: expected 3, found 4"),
      ),
    ).toBe(true);
    expect(
      isEnvironmentLaunchConflict(new Error("environment host drift detected")),
    ).toBe(true);
    expect(isEnvironmentLaunchConflict(new Error("quota exceeded"))).toBe(
      false,
    );
    expect(isEnvironmentLaunchConflict(new Error("revision conflict"))).toBe(
      false,
    );
  });
});

describe("environmentLaunchConflictError", () => {
  it("shapes the interactive 409 with the retry copy", () => {
    const err = environmentLaunchConflictError();
    expect(err).toBeInstanceOf(WebRouteError);
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/The environment changed\. Retry the run/);
  });

  it("names the actual cause for drift, since the user's fix differs", () => {
    // "Reload the environment" would mislead: the environment is unchanged —
    // its host config rotated, or the pinned server group was edited.
    const err = environmentLaunchConflictError(
      new ConvexError({ code: "ENV_HOST_DRIFT" }),
    );
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/host or server group changed/i);
  });
});

describe("environmentLaunchRejectionError", () => {
  it("forwards a structured launch refusal as the caller's 400, not a 500", () => {
    // The whole point of the backend raising ConvexError for these: Convex
    // redacts a plain Error's message in production, so an untranslated throw
    // reaches the caller as "Server Error" and they cannot tell a bad request
    // from a broken server.
    const err = environmentLaunchRejectionError(
      new ConvexError({
        code: "VALIDATION",
        message:
          "ephemeralEnvironment requires environmentId — it names the environment to run without attaching it.",
      }),
    )!;
    expect(err).toBeInstanceOf(WebRouteError);
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/requires environmentId/i);
    expect((err.details as Record<string, unknown>).reason).toBe("validation");
  });

  it("makes cross-project and missing INDISTINGUISHABLE, not merely both 404", () => {
    // Deliberately distinct backend messages: if either reached the caller,
    // submitting an arbitrary id would reveal which project it lives in — the
    // enumeration answering 404 exists to prevent. A shared status with a
    // differing body collapses nothing, so the whole payload is compared.
    const crossProject = environmentLaunchRejectionError(
      new ConvexError({
        code: "ENV_CROSS_PROJECT",
        message: "Environment belongs to a different project.",
        details: { environmentId: "env_someone_elses" },
      }),
    )!;
    const missing = environmentLaunchRejectionError(
      new ConvexError({
        code: "ENV_NOT_FOUND",
        message: "Environment not found.",
        details: { environmentId: "env_never_existed" },
      }),
    )!;

    for (const err of [crossProject, missing]) {
      expect(err.status).toBe(404);
    }
    expect(crossProject.message).toBe(missing.message);
    expect(crossProject.details).toEqual(missing.details);
    // And neither leaks the backend's wording or the originating code.
    expect(JSON.stringify(crossProject)).not.toMatch(/different project/i);
    expect(JSON.stringify(crossProject)).not.toMatch(/CROSS_PROJECT/);
  });

  it("keeps a non-member or ambiguous selection a 400 the caller can act on", () => {
    for (const code of ["ENV_NOT_A_MEMBER", "ENV_AMBIGUOUS", "ENV_ARCHIVED"]) {
      const err = environmentLaunchRejectionError(
        new ConvexError({ code, message: "nope" }),
      )!;
      expect(err.status).toBe(400);
      expect((err.details as Record<string, unknown>).code).toBe(code);
    }
  });

  it("keeps a browser profile refusal a 400 with the backend's message", () => {
    const message =
      'Client "Docs" uses a saved browser profile you cannot access.';
    const err = environmentLaunchRejectionError(
      new ConvexError({ code: "BROWSER_PROFILE_NOT_DELIVERABLE", message }),
    )!;
    expect(err.status).toBe(400);
    expect(err.message).toBe(message);
    expect((err.details as Record<string, unknown>).code).toBe(
      "BROWSER_PROFILE_NOT_DELIVERABLE",
    );
  });

  it("returns null for anything unrecognized so a real fault stays a logged 500", () => {
    expect(
      environmentLaunchRejectionError(
        new ConvexError({ code: "SOMETHING_NEW" }),
      ),
    ).toBeNull();
    expect(environmentLaunchRejectionError(new Error("boom"))).toBeNull();
    expect(environmentLaunchRejectionError(null)).toBeNull();
  });

  it("returns null for structured payloads carrying no usable code", () => {
    // These reach the guards rather than the code lookup, and each is a shape
    // a backend can actually produce. Falling through to a 500 is right: we
    // cannot name a reason we were not given.
    expect(environmentLaunchRejectionError({ data: {} })).toBeNull();
    expect(environmentLaunchRejectionError({ data: { code: "" } })).toBeNull();
    expect(environmentLaunchRejectionError({ data: { code: 42 } })).toBeNull();
    expect(environmentLaunchRejectionError({ data: [] })).toBeNull();
    expect(environmentLaunchRejectionError({ data: null })).toBeNull();
  });
});

describe("eval-only resolution compatibility", () => {
  const args = {
    projectId: "p_1",
    environmentId: "env-1",
    serverSource: "environment_only" as const,
  };
  it("forwards the opt-in and preserves an explicit empty set", async () => {
    const empty = {
      ...RESOLVED,
      selectedServerIds: [],
      effectiveServerIds: [],
      servers: [],
    };
    const query = vi.fn().mockResolvedValue(empty);
    expect(await resolveEnvironmentForLaunch({ query } as any, args)).toEqual(
      empty,
    );
    expect(query).toHaveBeenCalledWith(
      "projectEnvironments:resolveEnvironmentForLaunch",
      args,
    );
  });
  it("retries an older validator once without serverSource", async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "ArgumentValidationError: Object contains extra field `serverSource` that is not in the validator.",
        ),
      )
      .mockResolvedValueOnce(RESOLVED);
    expect(await resolveEnvironmentForLaunch({ query } as any, args)).toEqual(
      RESOLVED,
    );
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(
      2,
      "projectEnvironments:resolveEnvironmentForLaunch",
      { projectId: "p_1", environmentId: "env-1" },
    );
  });
  it.each([
    "network failure",
    "Object contains extra field `suiteId`. Object: {serverSource: environment_only}",
    "ENV_NO_SERVERS",
  ])("does not retry %s", async (message) => {
    const error = new Error(message);
    const query = vi.fn().mockRejectedValue(error);
    await expect(
      resolveEnvironmentForLaunch({ query } as any, args),
    ).rejects.toBe(error);
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("does not retry the retry", async () => {
    const error = new Error("Object contains extra field `serverSource`");
    const query = vi.fn().mockRejectedValue(error);
    await expect(
      resolveEnvironmentForLaunch({ query } as any, args),
    ).rejects.toBe(error);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
describe("translateEnvironmentResolveError", () => {
  it.each([
    "ENV_NO_SERVERS",
    "ENV_ATTACHMENT_MISSING",
    "ENV_PLUGIN_UNAVAILABLE",
  ])("maps %s to an actionable conflict", (code) => {
    expect(
      translateEnvironmentResolveError(
        new ConvexError({ code, message: "Pick a valid group" }),
      ),
    ).toMatchObject({
      status: 409,
      message: "Pick a valid group",
      details: { code },
    });
  });
  it.each(["ENV_NOT_FOUND", "ENV_CROSS_PROJECT"])(
    "hides %s behind 404",
    (code) => {
      expect(
        translateEnvironmentResolveError(new ConvexError({ code })),
      ).toMatchObject({ status: 404, message: "Environment not found" });
    },
  );
  it("preserves non-environment errors", () => {
    const error = new Error("broken");
    expect(translateEnvironmentResolveError(error)).toBe(error);
  });
});

describe("explicit local execution context", () => {
  const local: ResolvedEnvironmentForLaunch = {
    ...RESOLVED,
    runtimeVenue: "local",
    environmentRef: {
      ...RESOLVED.environmentRef,
      serverSelection: { mode: "local", names: ["filesystem"] },
    },
  };
  it("retains local bindings alongside the exact project selection", () => {
    expect(
      environmentServerRefsForManager(local, { hasServer: () => true }),
    ).toEqual(["ps_1", "ps_2", "filesystem"]);
  });
  it("refuses to discard local bindings on a hosted runner", () => {
    expect(() =>
      environmentServerRefsForManager(
        { ...local, runtimeVenue: "hosted" },
        { hasServer: () => true },
      ),
    ).toThrow(/local runner/);
  });
  it("passes the local venue through member-gated preflight", async () => {
    const query = vi.fn().mockResolvedValue(local);
    const resolved = await resolveEnvironmentForLaunch({ query } as any, {
      projectId: "project",
      environmentId: "env-1",
      runtimeVenue: "local",
    });
    // A local preview names the harnesses this machine can run unattended, so
    // the backend narrows the venue exactly as the launch will. Which ones that
    // is depends on the released packs and this machine's target, so the
    // expectation is the same derivation, not a hard-coded list.
    expect(query).toHaveBeenCalledWith(
      "projectEnvironments:resolveEnvironmentForLaunch",
      {
        projectId: "project",
        environmentId: "env-1",
        runtimeVenue: "local",
        runnerCapabilities: localHarnessCapabilities(machineUnattendedLocalHarnesses()),
      },
    );
    expect(resolved.runtimeVenue).toBe("local");
  });

  it("keeps a launch's own declaration, and drops it for a backend that predates it", async () => {
    const query = vi.fn()
      .mockRejectedValueOnce(new Error("ArgumentValidationError: Object contains extra field `runnerCapabilities` that is not in the validator."))
      .mockResolvedValueOnce(local);
    const resolved = await resolveEnvironmentForLaunch({ query } as any, {
      projectId: "project",
      environmentId: "env-1",
      runtimeVenue: "local",
      runnerCapabilities: ["local-harness:codex"],
    });
    expect(query.mock.calls[0][1]).toMatchObject({ runnerCapabilities: ["local-harness:codex"] });
    expect(query.mock.calls[1][1]).not.toHaveProperty("runnerCapabilities");
    expect(resolved.runtimeVenue).toBe("local");
  });
});
