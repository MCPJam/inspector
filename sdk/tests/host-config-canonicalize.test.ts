import {
  APP_HARNESS_IDS,
  canonicalizeHostConfigV2,
  computeHostConfigHashV2,
} from "../src/host-config/internal";
import type { HostConfigInputV2 } from "../src/host-config/internal";
import { canonicalToPublic, isHostJson } from "../src/host-config/host";
import {
  AUTH_CHALLENGE_ACTIONS,
  AUTH_CHALLENGE_POLICY_DEFAULTS,
  TOOL_RESULT_AUTH_CHALLENGE_TRIGGERS,
  UNAUTHORIZED_CHALLENGE_TRIGGERS,
  authChallengePolicyFrom,
} from "../src/mcp-client-manager/auth-challenge";

function base(overrides: Partial<HostConfigInputV2> = {}): HostConfigInputV2 {
  return {
    hostStyle: "claude",
    modelId: "anthropic/claude-sonnet-4-6",
    systemPrompt: "You are a helpful assistant.",
    temperature: 0.7,
    requireToolApproval: false,
    connectionDefaults: { headers: {}, requestTimeout: 10000 },
    clientCapabilities: {},
    hostContext: {},
    ...overrides,
  };
}

const hash = (input: HostConfigInputV2) => computeHostConfigHashV2(input);

describe("canonicalizeHostConfigV2 — hash stability", () => {
  it("is independent of header / capability key order at every depth (deep sort)", async () => {
    // connectionDefaults.headers stays shallow (flat by design).
    // clientCapabilities and hostContext now deep-sort: nested key order
    // must not leak into the canonical hash.
    const a = base({
      connectionDefaults: { headers: { a: "1", b: "2" }, requestTimeout: 1 },
      clientCapabilities: { x: { p: 1, q: 2 }, y: 3 },
      hostContext: { foo: { a: 1, b: 2 } },
    });
    const b = base({
      connectionDefaults: { headers: { b: "2", a: "1" }, requestTimeout: 1 },
      clientCapabilities: { y: 3, x: { q: 2, p: 1 } },
      hostContext: { foo: { b: 2, a: 1 } },
    });
    expect(await hash(a)).toBe(await hash(b));
  });

  it("deep-sorts hostCapabilitiesOverride (nested order-independent)", async () => {
    const a = base({ hostCapabilitiesOverride: { x: { p: 1, q: 2 }, y: 3 } });
    const b = base({ hostCapabilitiesOverride: { y: 3, x: { q: 2, p: 1 } } });
    expect(await hash(a)).toBe(await hash(b));
  });

  it("normalizes undefined serverIds to [] (same hash as explicit empty)", async () => {
    expect(await hash(base())).toBe(
      await hash(base({ serverIds: [], optionalServerIds: [] }))
    );
  });

  it("sorts and dedupes serverIds deterministically", () => {
    const c = canonicalizeHostConfigV2(
      base({
        serverIds: ["c", "a", "b", "a"] as string[],
        optionalServerIds: ["z", "x", "x"] as string[],
      })
    );
    expect(c.serverIds).toEqual(["a", "b", "c"]);
    expect(c.optionalServerIds).toEqual(["x", "z"]);
  });
});

describe("canonicalizeHostConfigV2 — builtInToolIds", () => {
  it("omits builtInToolIds when absent (pre-feature rows stay byte-identical)", () => {
    const canonical = JSON.parse(
      JSON.stringify(canonicalizeHostConfigV2(base()))
    );
    expect("builtInToolIds" in canonical).toBe(false);
  });

  it("treats undefined and [] as identical (both omitted, same hash)", async () => {
    expect(await hash(base())).toBe(await hash(base({ builtInToolIds: [] })));
    const canonical = JSON.parse(
      JSON.stringify(canonicalizeHostConfigV2(base({ builtInToolIds: [] })))
    );
    expect("builtInToolIds" in canonical).toBe(false);
  });

  it("a populated set shifts the hash vs absent", async () => {
    expect(await hash(base())).not.toBe(
      await hash(base({ builtInToolIds: ["web_search"] }))
    );
  });

  it("dedupes and sorts deterministically (order-insensitive)", async () => {
    const c = canonicalizeHostConfigV2(
      base({ builtInToolIds: ["web_search", "code_exec", "web_search"] })
    );
    expect(c.builtInToolIds).toEqual(["code_exec", "web_search"]);
    // Order + dupes do not affect the hash.
    expect(
      await hash(base({ builtInToolIds: ["web_search", "code_exec"] }))
    ).toBe(
      await hash(
        base({ builtInToolIds: ["code_exec", "web_search", "code_exec"] })
      )
    );
  });

  it("preserves opaque ids verbatim (no trimming — backend rejects malformed)", () => {
    const c = canonicalizeHostConfigV2(
      base({ builtInToolIds: ["web_search "] })
    );
    expect(c.builtInToolIds).toEqual(["web_search "]);
  });

  it("rejects a non-array builtInToolIds", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ builtInToolIds: "web_search" as unknown as string[] })
      )
    ).toThrow(/builtInToolIds must be a string\[\]/);
  });

  it("rejects non-string entries", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ builtInToolIds: [123 as unknown as string] })
      )
    ).toThrow(/builtInToolIds entries must be strings/);
  });

  it("rejects empty / whitespace-only entries", () => {
    expect(() =>
      canonicalizeHostConfigV2(base({ builtInToolIds: [""] }))
    ).toThrow(/builtInToolIds entries must be non-empty strings/);
    expect(() =>
      canonicalizeHostConfigV2(base({ builtInToolIds: ["   "] }))
    ).toThrow(/builtInToolIds entries must be non-empty strings/);
  });
});

describe("canonicalizeHostConfigV2 — browserToolPolicy", () => {
  it("omits browserToolPolicy when absent (pre-feature rows stay byte-identical)", () => {
    const canonical = JSON.parse(
      JSON.stringify(canonicalizeHostConfigV2(base()))
    );
    expect("browserToolPolicy" in canonical).toBe(false);
  });

  it("HASHES the policy — two configs differing only by it are different hosts", async () => {
    // The whole reason the canonicalizer must learn this field: a canonicalizer
    // that does not know a field DROPS it, so editing the policy would leave
    // the content hash unchanged — the edited config would dedupe onto the old
    // row, and a frozen config would keep the old policy forever.
    expect(await hash(base())).not.toBe(
      await hash(base({ browserToolPolicy: { mode: "allow_all" } }))
    );
    expect(
      await hash(base({ browserToolPolicy: { mode: "allow_all" } }))
    ).not.toBe(await hash(base({ browserToolPolicy: { mode: "read_only" } })));
  });

  it("hashes a widened origin allowlist differently from a narrow one", async () => {
    expect(
      await hash(
        base({
          browserToolPolicy: {
            mode: "allowlist",
            originAllowlist: ["example.com"],
          },
        })
      )
    ).not.toBe(
      await hash(
        base({
          browserToolPolicy: {
            mode: "allowlist",
            originAllowlist: ["example.com", "evil.test"],
          },
        })
      )
    );
  });

  it("is insensitive to allowlist ORDER and duplicates (they are sets)", async () => {
    const c = canonicalizeHostConfigV2(
      base({
        browserToolPolicy: {
          mode: "allowlist",
          originAllowlist: ["b.test", "a.test", "b.test"],
          toolAllowlist: ["browser_observe", "browser_act", "browser_observe"],
        },
      })
    );
    expect(c.browserToolPolicy?.originAllowlist).toEqual(["a.test", "b.test"]);
    expect(c.browserToolPolicy?.toolAllowlist).toEqual([
      "browser_act",
      "browser_observe",
    ]);
    expect(
      await hash(
        base({
          browserToolPolicy: {
            mode: "allowlist",
            originAllowlist: ["a.test", "b.test"],
          },
        })
      )
    ).toBe(
      await hash(
        base({
          browserToolPolicy: {
            mode: "allowlist",
            originAllowlist: ["b.test", "a.test", "a.test"],
          },
        })
      )
    );
  });

  it("is insensitive to FIELD order", async () => {
    expect(
      await hash(
        base({
          browserToolPolicy: {
            mode: "allowlist",
            originAllowlist: ["a.test"],
            toolAllowlist: ["browser_observe"],
          },
        })
      )
    ).toBe(
      await hash(
        base({
          browserToolPolicy: {
            toolAllowlist: ["browser_observe"],
            originAllowlist: ["a.test"],
            mode: "allowlist",
          } as never,
        })
      )
    );
  });

  it("trims entries — a stored-verbatim rule would silently match nothing", () => {
    const c = canonicalizeHostConfigV2(
      base({
        browserToolPolicy: {
          mode: "allowlist",
          originAllowlist: [" example.com "],
        },
      })
    );
    expect(c.browserToolPolicy?.originAllowlist).toEqual(["example.com"]);
  });

  it("collapses an empty allowlist to an omitted key", () => {
    const c = canonicalizeHostConfigV2(
      base({
        browserToolPolicy: { mode: "allow_all", originAllowlist: [] },
      })
    );
    expect(c.browserToolPolicy).toEqual({ mode: "allow_all" });
  });

  it("collapses null to absent, so cleared and never-set hash identically", async () => {
    expect(await hash(base({ browserToolPolicy: null as never }))).toBe(
      await hash(base())
    );
  });

  it("rejects an unknown mode", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ browserToolPolicy: { mode: "anything_goes" as never } })
      )
    ).toThrow(/browserToolPolicy\.mode must be one of/);
  });

  it("rejects a stray key rather than silently dropping it", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          browserToolPolicy: {
            mode: "allow_all",
            originAllowList: ["a.test"],
          } as never,
        })
      )
    ).toThrow(/browserToolPolicy has unknown key "originAllowList"/);
  });

  it("rejects a non-array or non-string allowlist", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          browserToolPolicy: {
            mode: "allow_all",
            originAllowlist: "a.test" as never,
          },
        })
      )
    ).toThrow(/originAllowlist must be a string\[\]/);
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          browserToolPolicy: {
            mode: "allowlist",
            toolAllowlist: [7 as never],
          },
        })
      )
    ).toThrow(/toolAllowlist entries must be strings/);
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          browserToolPolicy: { mode: "allowlist", toolAllowlist: ["  "] },
        })
      )
    ).toThrow(/toolAllowlist entries must be non-empty strings/);
  });

  it("refuses a toolAllowlist in a mode that would never read it", async () => {
    // Both readers in the browser builder gate on `mode === "allowlist"`, so a
    // toolAllowlist anywhere else changes nothing a run does. Hashing it would
    // give two configs that behave identically two identities; dropping it
    // silently would let an author believe they had narrowed a policy that in
    // fact permits every tool. Same choice `skillSelection` makes for
    // `skillIds` under `all_visible`.
    for (const mode of ["allow_all", "read_only"] as const) {
      expect(() =>
        canonicalizeHostConfigV2(
          base({
            browserToolPolicy: { mode, toolAllowlist: ["browser_observe"] },
          })
        )
      ).toThrow(/toolAllowlist is only meaningful with mode "allowlist"/);
    }
    // `originAllowlist` is NOT mode-specific: it gates navigation in every
    // mode, so it stays legal — and stays hashed — everywhere.
    expect(
      canonicalizeHostConfigV2(
        base({
          browserToolPolicy: { mode: "read_only", originAllowlist: ["a.test"] },
        })
      ).browserToolPolicy
    ).toEqual({ mode: "read_only", originAllowlist: ["a.test"] });
  });

  it("refuses an `allowlist` mode that names nothing (it would mean everything)", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ browserToolPolicy: { mode: "allowlist" } })
      )
    ).toThrow(/needs a non-empty originAllowlist or toolAllowlist/);
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          browserToolPolicy: {
            mode: "allowlist",
            originAllowlist: [],
            toolAllowlist: [],
          },
        })
      )
    ).toThrow(/needs a non-empty originAllowlist or toolAllowlist/);
  });
});

describe("canonicalizeHostConfigV2 — undefined vs explicit", () => {
  it("distinguishes hostCapabilitiesOverride undefined from {}", async () => {
    const omitted = canonicalizeHostConfigV2(base());
    expect(
      "hostCapabilitiesOverride" in JSON.parse(JSON.stringify(omitted))
    ).toBe(false);
    expect(await hash(base())).not.toBe(
      await hash(base({ hostCapabilitiesOverride: {} }))
    );
  });

  it("distinguishes progressiveToolDiscovery undefined from false", async () => {
    expect(await hash(base())).not.toBe(
      await hash(base({ progressiveToolDiscovery: false }))
    );
  });

  it("distinguishes MCP tool-result policy undefined from explicit values", async () => {
    const omitted = JSON.parse(
      JSON.stringify(canonicalizeHostConfigV2(base()))
    );
    expect("modelVisibleMcpToolResults" in omitted).toBe(false);
    expect(await hash(base())).not.toBe(
      await hash(
        base({
          modelVisibleMcpToolResults: {
            directContent: { image: false },
          },
        })
      )
    );
    expect(await hash(base())).not.toBe(
      await hash(
        base({
          modelVisibleMcpToolResults: {
            directContent: { image: true },
          },
        })
      )
    );
  });

  it("distinguishes MCP tool-result image rendering undefined from explicit policies", async () => {
    const omitted = JSON.parse(
      JSON.stringify(canonicalizeHostConfigV2(base()))
    );
    expect("mcpToolResultImageRendering" in omitted).toBe(false);
    expect(await hash(base())).not.toBe(
      await hash(base({ mcpToolResultImageRendering: { placement: "none" } }))
    );
    expect(await hash(base())).not.toBe(
      await hash(
        base({ mcpToolResultImageRendering: { placement: "collapsed" } })
      )
    );
    expect(await hash(base())).not.toBe(
      await hash(
        base({
          mcpToolResultImageRendering: {
            placement: "inline",
            directContent: { image: false },
          },
        })
      )
    );
    expect(await hash(base())).not.toBe(
      await hash(
        base({
          mcpToolResultImageRendering: {
            embeddedResources: { blob: { image: false } },
          },
        })
      )
    );
    expect(await hash(base())).not.toBe(
      await hash(
        base({
          mcpToolResultImageRendering: {
            linkedResources: { blob: { image: false } },
          },
        })
      )
    );
  });

  it("rejects unknown MCP tool-result image rendering modes", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpToolResultImageRendering: {
            placement: "floating" as never,
          },
        })
      )
    ).toThrow(/placement must be "none", "collapsed", or "inline"/);
  });
});

describe("canonicalizeHostConfigV2 — computer", () => {
  // Resource-only shape; capabilities (e.g. "bash") ride builtInToolIds.
  const personal = { kind: "personal" } as const;
  // Original MVP input shape — still accepted, dropped from canonical.
  const legacy = { kind: "personal", toolset: "bash" } as const;
  // Runtime-minted at a run-snapshot boundary; never authored.
  const ephemeral = { kind: "ephemeral" } as const;

  it("omits the key entirely when absent (pre-feature byte shape)", () => {
    const c = canonicalizeHostConfigV2(base());
    expect("computer" in JSON.parse(JSON.stringify(c))).toBe(false);
  });

  it("collapses null to absent — cleared hashes identically to never-set", async () => {
    const cleared = canonicalizeHostConfigV2(base({ computer: null }));
    expect("computer" in JSON.parse(JSON.stringify(cleared))).toBe(false);
    expect(await hash(base({ computer: null }))).toBe(await hash(base()));
  });

  it("hashes a personal computer distinctly from absent", async () => {
    expect(await hash(base({ computer: personal }))).not.toBe(
      await hash(base())
    );
  });

  it("drops the legacy toolset key — legacy input hashes identically to the new shape", async () => {
    expect(
      canonicalizeHostConfigV2(base({ computer: legacy })).computer
    ).toEqual({ kind: "personal" });
    expect(await hash(base({ computer: legacy }))).toBe(
      await hash(base({ computer: personal }))
    );
  });

  it("preserves workdir and hashes it distinctly from no-workdir", async () => {
    const withDir = base({ computer: { ...personal, workdir: "/srv/app" } });
    expect(canonicalizeHostConfigV2(withDir).computer).toEqual({
      kind: "personal",
      workdir: "/srv/app",
    });
    expect(await hash(withDir)).not.toBe(
      await hash(base({ computer: personal }))
    );
  });

  it("trims workdir; whitespace-only collapses to absent", async () => {
    expect(
      await hash(base({ computer: { ...personal, workdir: "  /srv/app  " } }))
    ).toBe(
      await hash(base({ computer: { ...personal, workdir: "/srv/app" } }))
    );
    expect(
      await hash(base({ computer: { ...personal, workdir: "   " } }))
    ).toBe(await hash(base({ computer: personal })));
  });

  it("rejects an unknown kind", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ computer: { kind: "shared", toolset: "bash" } as never })
      )
    ).toThrow(/computer\.kind must be "personal" or "ephemeral"/);
  });

  // ── The runtime-minted `ephemeral` kind ────────────────────────────────
  // Platform-only: minted at a run-snapshot boundary (one box per eval
  // iteration, booted from the run's frozen environment image), never
  // authored. Persisted and content-addressed, so it canonicalizes like any
  // other kind.

  it("accepts the runtime-minted ephemeral kind and preserves it", () => {
    expect(
      canonicalizeHostConfigV2(base({ computer: ephemeral })).computer
    ).toEqual({ kind: "ephemeral" });
  });

  it("hashes ephemeral distinctly from personal and from absent", async () => {
    const e = await hash(base({ computer: ephemeral }));
    expect(e).not.toBe(await hash(base({ computer: personal })));
    expect(e).not.toBe(await hash(base()));
  });

  it("drops the legacy toolset key on ephemeral too", async () => {
    // The backend runs one `shimLegacyComputerToolset` pipeline for every
    // kind; if `toolset` survived on ephemeral the two canonicalizers would
    // diverge on a shape the backend can produce.
    expect(
      canonicalizeHostConfigV2(
        base({ computer: { kind: "ephemeral", toolset: "bash" } })
      ).computer
    ).toEqual({ kind: "ephemeral" });
    expect(
      await hash(base({ computer: { kind: "ephemeral", toolset: "bash" } }))
    ).toBe(await hash(base({ computer: ephemeral })));
  });

  it("treats workdir identically for both kinds — no kind-gated field rules", async () => {
    // The platform mints ephemeral rows WITHOUT a workdir (provisioning
    // supplies the box's cwd), and that rule is enforced at the minting site.
    // It is deliberately NOT re-checked here: canonicalization is pure
    // content-addressing, so one field's treatment must not depend on another's
    // value. This pins that the code path stays single.
    expect(
      canonicalizeHostConfigV2(
        base({ computer: { ...ephemeral, workdir: "  /w  " } })
      ).computer
    ).toEqual({ kind: "ephemeral", workdir: "/w" });
    expect(
      await hash(base({ computer: { ...ephemeral, workdir: "   " } }))
    ).toBe(await hash(base({ computer: ephemeral })));
  });

  it("rejects an unknown legacy toolset value", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ computer: { kind: "personal", toolset: "zsh" } as never })
      )
    ).toThrow(/computer\.toolset must be "bash"/);
  });

  it("rejects an unknown key (typo defense + hash hygiene)", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ computer: { ...personal, workDir: "/x" } as never })
      )
    ).toThrow(/computer has unknown key "workDir"/);
  });

  it("rejects a non-string workdir", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ computer: { ...personal, workdir: 7 } as never })
      )
    ).toThrow(/computer\.workdir must be a string/);
  });

  it("rejects a non-object computer", () => {
    expect(() =>
      canonicalizeHostConfigV2(base({ computer: "personal" as never }))
    ).toThrow(/computer must be a plain object or null/);
  });
});

describe("canonicalizeHostConfigV2 — validation", () => {
  it("throws on non-finite temperature", () => {
    expect(() => canonicalizeHostConfigV2(base({ temperature: NaN }))).toThrow(
      /temperature must be finite/
    );
  });

  it.each([true, false])(
    "round-trips widget listing %s independently of reads",
    (serverResourcesList) => {
      const mcpAppsOverrides = {
        serverResources: !serverResourcesList,
        serverResourcesList,
      };
      const saved = canonicalizeHostConfigV2(
        base({
          mcpProfile: { profileVersion: 1, apps: { mcpAppsOverrides } },
        })
      );
      expect(saved.mcpProfile?.apps?.mcpAppsOverrides).toEqual(
        mcpAppsOverrides
      );
    }
  );

  it("rejects an unknown mcpAppsOverrides key (typo defense)", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            apps: { mcpAppsOverrides: { toolCanceled: true } as never },
          },
        })
      )
    ).toThrow(/unknown key "toolCanceled"/);
  });

  it("rejects a serverConnectionOverrides key not in serverIds", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          serverIds: ["a"] as string[],
          serverConnectionOverrides: { b: { requestTimeoutOverride: 1 } },
        })
      )
    ).toThrow(/not in serverIds or optionalServerIds/);
  });

  it("rejects a non-finite per-server request timeout override", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          serverIds: ["a"] as string[],
          serverConnectionOverrides: {
            a: { requestTimeoutOverride: Infinity },
          },
        })
      )
    ).toThrow(/requestTimeoutOverride must be finite/);
  });

  it("requires mcpProfile.profileVersion === 1", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ mcpProfile: { profileVersion: 2 } as never })
      )
    ).toThrow(/profileVersion must be 1/);
  });

  it("rejects an empty availableDisplayModes array", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            apps: { mcpAppsOverrides: { availableDisplayModes: [] } },
          },
        })
      )
    ).toThrow(/must contain at least one mode/);
  });

  it("preserves partial CSP probe findings", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          apps: {
            mcpAppsOverrides: {
              cspConnectDomains: { fetch: false, xhr: false },
              cspResourceDomains: {
                script: false,
                stylesheet: false,
                image: false,
                font: false,
                media: false,
              },
            },
          },
        },
      })
    );

    expect(c.mcpProfile?.apps?.mcpAppsOverrides).toMatchObject({
      cspConnectDomains: { fetch: false, xhr: false },
    });
    expect(
      c.mcpProfile?.apps?.mcpAppsOverrides?.cspConnectDomains
    ).not.toHaveProperty("websocket");
  });

  it("drops spec permission features from allowFeatures and blocks injection", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          apps: {
            sandbox: { allowFeatures: { camera: "*", fullscreen: "'self'" } },
          },
        },
      })
    );
    const allowFeatures = c.mcpProfile?.apps?.sandbox?.allowFeatures ?? {};
    expect("camera" in allowFeatures).toBe(false);
    expect(allowFeatures.fullscreen).toBe("'self'");

    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            apps: { sandbox: { allowFeatures: { fullscreen: "*; camera *" } } },
          },
        })
      )
    ).toThrow(/must not contain ';' or ','/);
  });
});

describe("canonicalizeHostConfigV2 — mcpProfile derivation", () => {
  it("derives supportedProtocolVersions for a stateful pin", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: { profileVersion: 1, mcpProtocolVersion: "2025-06-18" },
      })
    );
    expect(c.mcpProfile?.initialize?.supportedProtocolVersions).toEqual([
      "2025-06-18",
    ]);
  });

  it("does not derive for a stateless pin", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: { profileVersion: 1, mcpProtocolVersion: "2026-07-28" },
      })
    );
    expect(c.mcpProfile?.initialize).toBeUndefined();
  });

  it("preserves automatic dual-era selection in the existing initialize envelope", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          mcpProtocolVersion: "auto",
          initialize: {
            supportedProtocolVersions: ["2025-11-25", "2026-07-28"],
            clientInfo: { name: "openai-mcp", version: "1.0.0" },
          },
        },
      })
    );
    expect(c.mcpProfile).toMatchObject({
      mcpProtocolVersion: "auto",
      initialize: {
        supportedProtocolVersions: ["2025-11-25", "2026-07-28"],
        clientInfo: { name: "openai-mcp", version: "1.0.0" },
      },
    });
  });

  it("throws ConflictingProtocolVersionPin when pin not advertised", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            mcpProtocolVersion: "2025-06-18",
            initialize: { supportedProtocolVersions: ["2025-11-25"] },
          },
        })
      )
    ).toThrow(/ConflictingProtocolVersionPin/);
  });

  it("keeps an unadvertised 2026 pin — it never runs initialize", () => {
    // A host saved this way predates the dual-era work. It must keep saving
    // (editing an unrelated field would otherwise be rejected); the UI warns
    // when a client is not verified for the selected revision.
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          mcpProtocolVersion: "2026-07-28",
          initialize: { supportedProtocolVersions: ["2025-11-25"] },
        },
      })
    );
    expect(c.mcpProfile?.mcpProtocolVersion).toBe("2026-07-28");
    expect(c.mcpProfile?.initialize?.supportedProtocolVersions).toEqual([
      "2025-11-25",
    ]);
  });
});

describe("canonicalizeHostConfigV2 — toolParamHeaderMirroring", () => {
  it("round-trips both literals", () => {
    for (const mode of ["mirror", "omit"] as const) {
      const c = canonicalizeHostConfigV2(
        base({
          mcpProfile: { profileVersion: 1, toolParamHeaderMirroring: mode },
        })
      );
      expect(c.mcpProfile?.toolParamHeaderMirroring).toBe(mode);
    }
  });

  it("is omitted when absent, so pre-feature configs keep their hash", async () => {
    // The whole point of the omit-when-absent discipline: a stored row that
    // predates this field must canonicalize to the same bytes it always did.
    const before = base();
    const c = canonicalizeHostConfigV2(before);
    expect(c.mcpProfile).toBeUndefined();
    expect(JSON.stringify(c)).not.toContain("toolParamHeaderMirroring");
    expect(await hash(before)).toBe(await hash({ ...before }));
  });

  it("does not collide with an untouched profile's hash", async () => {
    expect(
      await hash(
        base({
          mcpProfile: { profileVersion: 1, toolParamHeaderMirroring: "omit" },
        })
      )
    ).not.toBe(
      await hash(
        base({
          mcpProfile: { profileVersion: 1, toolParamHeaderMirroring: "mirror" },
        })
      )
    );
  });

  it("throws on an unknown literal rather than storing it", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            toolParamHeaderMirroring: "corrupt" as unknown as "mirror",
          },
        })
      )
    ).toThrow(/toolParamHeaderMirroring must be one of mirror, omit/);
  });
});

describe("canonicalizeHostConfigV2 — client-conformance knobs", () => {
  const KNOBS = [
    ["paginationTraversal", ["full", "firstPageOnly"]],
    ["mrtrSupport", ["full", "none"]],
    ["unauthorizedChallenge", ["prompt", "notify", "passthrough"]],
    [
      "unauthorizedChallengeTrigger",
      ["any", "bearer-header", "resource-metadata"],
    ],
    ["toolResultAuthChallenge", ["prompt", "notify", "passthrough"]],
    [
      "toolResultAuthChallengeTrigger",
      ["any", "oauth2-scheme", "oauth2-scheme+error-params"],
    ],
  ] as const;

  it("round-trips every literal of every knob", () => {
    for (const [key, modes] of KNOBS) {
      for (const mode of modes) {
        const c = canonicalizeHostConfigV2(
          base({ mcpProfile: { profileVersion: 1, [key]: mode } })
        );
        expect(
          (c.mcpProfile as Record<string, unknown> | undefined)?.[key]
        ).toBe(mode);
      }
    }
  });

  it("omits every knob when absent, so pre-feature configs keep their hash", () => {
    const c = canonicalizeHostConfigV2(base());
    expect(c.mcpProfile).toBeUndefined();
    for (const [key] of KNOBS) {
      expect(JSON.stringify(c)).not.toContain(key);
    }
  });

  it("hashes the default literal distinctly from absent", async () => {
    // Same discipline as toolParamHeaderMirroring: "mirror" — explicit
    // default values are stored, and absence stays the canonical spelling.
    for (const [key, modes] of KNOBS) {
      expect(
        await hash(base({ mcpProfile: { profileVersion: 1, [key]: modes[0] } }))
      ).not.toBe(await hash(base()));
    }
  });

  it("throws on an unknown literal rather than storing it", () => {
    for (const [key, modes] of KNOBS) {
      expect(() =>
        canonicalizeHostConfigV2(
          base({
            mcpProfile: {
              profileVersion: 1,
              [key]: "bogus",
            } as never,
          })
        )
      ).toThrow(`${key} must be one of ${modes.join(", ")}`);
    }
  });

  it("emits profileVersion first then alphabetical keys when combined", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          toolParamHeaderMirroring: "omit",
          mrtrSupport: "none",
          paginationTraversal: "firstPageOnly",
        },
      })
    );
    expect(Object.keys(c.mcpProfile ?? {})).toEqual([
      "profileVersion",
      "mrtrSupport",
      "paginationTraversal",
      "toolParamHeaderMirroring",
    ]);
  });
});

describe("canonicalizeHostConfigV2 — mid-session sign-in knobs", () => {
  // [key, every permitted literal, the literal that means the same as absent].
  // Spelled out rather than imported: the backend restores these fields under
  // these exact names and values, so a rename on either side must fail here.
  const KNOBS = [
    ["unauthorizedChallenge", ["prompt", "notify", "passthrough"], "prompt"],
    [
      "unauthorizedChallengeTrigger",
      ["any", "bearer-header", "resource-metadata"],
      "any",
    ],
    [
      "toolResultAuthChallenge",
      ["prompt", "notify", "passthrough"],
      // The asymmetry: the `_meta` challenge is not in the MCP spec, so its
      // absent action is the one that does not act.
      "passthrough",
    ],
    [
      "toolResultAuthChallengeTrigger",
      ["any", "oauth2-scheme", "oauth2-scheme+error-params"],
      "oauth2-scheme+error-params",
    ],
  ] as const;

  const withKnob = (key: string, value: unknown) =>
    base({
      mcpProfile: { profileVersion: 1, [key]: value } as never,
    });

  it("accepts exactly the literals the auth-challenge policy defines", () => {
    expect([...AUTH_CHALLENGE_ACTIONS]).toEqual([...KNOBS[0][1]]);
    expect([...UNAUTHORIZED_CHALLENGE_TRIGGERS]).toEqual([...KNOBS[1][1]]);
    expect([...AUTH_CHALLENGE_ACTIONS]).toEqual([...KNOBS[2][1]]);
    expect([...TOOL_RESULT_AUTH_CHALLENGE_TRIGGERS]).toEqual([...KNOBS[3][1]]);
  });

  it("documents the same absent values the runtime policy applies", () => {
    for (const [key, , absent] of KNOBS) {
      expect(AUTH_CHALLENGE_POLICY_DEFAULTS[key]).toBe(absent);
    }
  });

  it("round-trips every literal of every knob", () => {
    for (const [key, modes] of KNOBS) {
      for (const mode of modes) {
        const c = canonicalizeHostConfigV2(withKnob(key, mode));
        expect(
          (c.mcpProfile as Record<string, unknown> | undefined)?.[key]
        ).toBe(mode);
      }
    }
  });

  it("omits every knob when absent, so pre-feature configs keep their hash", async () => {
    const c = canonicalizeHostConfigV2(base());
    expect(c.mcpProfile).toBeUndefined();
    const bare = canonicalizeHostConfigV2(
      base({ mcpProfile: { profileVersion: 1 } })
    );
    for (const [key] of KNOBS) {
      expect(JSON.stringify(c)).not.toContain(key);
      expect(JSON.stringify(bare)).not.toContain(key);
    }
    // An explicit `undefined` is absence, not a value.
    expect(
      await hash(
        base({
          mcpProfile: {
            profileVersion: 1,
            unauthorizedChallenge: undefined,
            toolResultAuthChallenge: undefined,
          },
        })
      )
    ).toBe(await hash(base({ mcpProfile: { profileVersion: 1 } })));
  });

  it("stores the absent-value literal and hashes it distinctly from absent", async () => {
    // Same discipline as `paginationTraversal: "full"`: the literal that
    // behaves like absence is still stored as given. UIs write absence.
    const absentHash = await hash(base({ mcpProfile: { profileVersion: 1 } }));
    for (const [key, , absent] of KNOBS) {
      const c = canonicalizeHostConfigV2(withKnob(key, absent));
      expect((c.mcpProfile as Record<string, unknown> | undefined)?.[key]).toBe(
        absent
      );
      expect(await hash(withKnob(key, absent))).not.toBe(absentHash);
    }
  });

  it("hashes every literal of every knob distinctly", async () => {
    const seen = new Set<string>([await hash(base())]);
    for (const [key, modes] of KNOBS) {
      for (const mode of modes) {
        const h = await hash(withKnob(key, mode));
        expect(seen.has(h)).toBe(false);
        seen.add(h);
      }
    }
  });

  it("throws on an unknown literal rather than storing it", () => {
    for (const [key, modes] of KNOBS) {
      for (const bogus of ["bogus", "Prompt", null, true, 1]) {
        expect(() => canonicalizeHostConfigV2(withKnob(key, bogus))).toThrow(
          new RegExp(
            `mcpProfile\\.${key} must be one of ${modes
              .join(", ")
              .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`
          )
        );
      }
    }
  });

  it("stores a trigger without its action (inert at runtime, not invalid)", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          toolResultAuthChallengeTrigger: "any",
        },
      })
    );
    expect(c.mcpProfile).toEqual({
      profileVersion: 1,
      toolResultAuthChallengeTrigger: "any",
    });
  });

  it("emits profileVersion first then alphabetical keys when combined", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          unauthorizedChallengeTrigger: "bearer-header",
          unauthorizedChallenge: "notify",
          toolResultAuthChallengeTrigger: "oauth2-scheme",
          toolResultAuthChallenge: "prompt",
          paginationTraversal: "firstPageOnly",
        },
      })
    );
    expect(Object.keys(c.mcpProfile ?? {})).toEqual([
      "profileVersion",
      "paginationTraversal",
      "toolResultAuthChallenge",
      "toolResultAuthChallengeTrigger",
      "unauthorizedChallenge",
      "unauthorizedChallengeTrigger",
    ]);
  });

  it("reads back through authChallengePolicyFrom unchanged", () => {
    const policy = {
      unauthorizedChallenge: "notify",
      unauthorizedChallengeTrigger: "bearer-header",
      toolResultAuthChallenge: "prompt",
      toolResultAuthChallengeTrigger: "oauth2-scheme",
    } as const;
    const c = canonicalizeHostConfigV2(
      base({ mcpProfile: { profileVersion: 1, ...policy } })
    );
    expect(authChallengePolicyFrom(c.mcpProfile)).toEqual(policy);
  });
});

describe("canonicalizeHostConfigV2 — toolListChanged / toolResult probe fields", () => {
  it("round-trips both fields and omits them when absent", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          toolListChanged: { listens: false },
          apps: {
            mcpAppsOverrides: { toolResult: { structuredContent: false } },
          },
        },
      })
    );
    expect(c.mcpProfile).toMatchObject({
      toolListChanged: { listens: false },
      apps: { mcpAppsOverrides: { toolResult: { structuredContent: false } } },
    });

    const absent = canonicalizeHostConfigV2(base());
    expect(absent.mcpProfile).toBeUndefined();
  });

  it("round-trips toolResult.content and sandbox.browserStorage", () => {
    const c = canonicalizeHostConfigV2(
      base({
        mcpProfile: {
          profileVersion: 1,
          apps: {
            mcpAppsOverrides: {
              toolResult: {
                structuredContent: true,
                content: {
                  text: true,
                  image: false,
                  audio: true,
                  resource: false,
                  resourceLink: true,
                },
              },
            },
            sandbox: {
              browserStorage: {
                localStorage: true,
                sessionStorage: false,
                indexedDB: true,
              },
            },
          },
        },
      })
    );
    expect(c.mcpProfile?.apps?.mcpAppsOverrides?.toolResult).toEqual({
      content: {
        text: true,
        image: false,
        audio: true,
        resource: false,
        resourceLink: true,
      },
      structuredContent: true,
    });
    expect(c.mcpProfile?.apps?.sandbox?.browserStorage).toEqual({
      localStorage: true,
      sessionStorage: false,
      indexedDB: true,
    });
  });

  it("hashes an empty record the same as absent, so pre-feature configs keep their hash", async () => {
    const emptyHash = await hash(
      base({
        mcpProfile: {
          profileVersion: 1,
          toolListChanged: {},
          apps: {
            mcpAppsOverrides: { toolResult: { content: {} } },
            sandbox: { browserStorage: {} },
          },
        },
      })
    );
    const absentHash = await hash(base({ mcpProfile: { profileVersion: 1 } }));
    expect(emptyHash).toBe(absentHash);
  });

  it("throws on an unknown key rather than storing it", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            toolListChanged: { subscribes: true } as never,
          },
        })
      )
    ).toThrow(/toolListChanged has unknown key "subscribes"/);
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            apps: {
              mcpAppsOverrides: { toolResult: { structured: true } as never },
            },
          },
        })
      )
    ).toThrow(/toolResult has unknown key "structured"/);
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            apps: {
              mcpAppsOverrides: {
                toolResult: { content: { video: true } } as never,
              },
            },
          },
        })
      )
    ).toThrow(/toolResult\.content has unknown key "video"/);
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            apps: {
              sandbox: { browserStorage: { cookies: true } } as never,
            },
          },
        })
      )
    ).toThrow(/sandbox\.browserStorage has unknown key "cookies"/);
  });

  it("keeps sandbox.sameOriginAppIframe, true and false alike", () => {
    const withValue = (value: unknown) =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            apps: { sandbox: { sameOriginAppIframe: value } as never },
          },
        })
      );
    expect(withValue(false).mcpProfile?.apps?.sandbox).toEqual({
      sameOriginAppIframe: false,
    });
    // An explicit `true` is a measurement, not the same as "never probed".
    expect(withValue(true).mcpProfile?.apps?.sandbox).toEqual({
      sameOriginAppIframe: true,
    });
    expect(() => withValue("no")).toThrow(
      /sandbox\.sameOriginAppIframe must be a boolean/
    );
  });

  it("keeps mcpProfile.webmcp, true and false alike", () => {
    const withValue = (value: unknown) =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: { profileVersion: 1, webmcp: value as never },
        })
      );
    expect(withValue(false).mcpProfile).toEqual({
      profileVersion: 1,
      webmcp: false,
    });
    expect(withValue(true).mcpProfile?.webmcp).toBe(true);
    expect(() => withValue("no")).toThrow(
      /mcpProfile\.webmcp must be a boolean/
    );
  });

  it("keeps mcpProfile.modelResources leaves and drops an empty record", () => {
    const withValue = (value: unknown) =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: { profileVersion: 1, modelResources: value as never },
        })
      );
    expect(
      withValue({ read: false, list: true }).mcpProfile?.modelResources
    ).toEqual({ list: true, read: false });
    expect(withValue({}).mcpProfile).toEqual({ profileVersion: 1 });
    expect(() => withValue({ read: "no" })).toThrow(
      /modelResources\.read must be a boolean/
    );
    expect(() => withValue({ write: true })).toThrow(
      /modelResources has unknown key "write"/
    );
  });

  it("keeps apps.appTools leaves and drops an empty record", () => {
    const withValue = (value: unknown) =>
      canonicalizeHostConfigV2(
        base({
          mcpProfile: {
            profileVersion: 1,
            apps: { appTools: value as never },
          },
        })
      );
    expect(
      withValue({ webmcp: false, mcpApps: true }).mcpProfile?.apps
    ).toEqual({
      appTools: { mcpApps: true, webmcp: false },
    });
    // Absent stays absent: `{}` carries nothing, so the hash is unchanged.
    expect(withValue({}).mcpProfile?.apps).toBeUndefined();
    expect(() => withValue({ mcpApps: "no" })).toThrow(
      /apps\.appTools\.mcpApps must be a boolean/
    );
    expect(() => withValue({ other: false })).toThrow(
      /apps\.appTools has unknown key "other"/
    );
  });
});

describe("canonicalizeHostConfigV2 — tightening (Stage B)", () => {
  // Item 5: fail-fast on missing required record fields. The previous
  // `?? {}` coalescing silently merged undefined-cap rows with explicit-{}
  // rows; both now reach an explicit error at the canonicalize boundary.
  it("throws when clientCapabilities is missing (fail-fast, no `?? {}` fallback)", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        // The Input type marks it required; cast simulates an upstream bug
        // (writer who let v.any() through with undefined).
        base({
          clientCapabilities: undefined as unknown as Record<string, unknown>,
        })
      )
    ).toThrow(/clientCapabilities is required/);
  });

  it("throws when hostContext is missing (fail-fast)", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ hostContext: undefined as unknown as Record<string, unknown> })
      )
    ).toThrow(/hostContext is required/);
  });

  it("throws when clientCapabilities is not a plain object", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({ clientCapabilities: [] as unknown as Record<string, unknown> })
      )
    ).toThrow(/clientCapabilities must be a plain object/);
  });

  // Regression: Date / Map / Set / class instances all return `[]` from
  // `Object.keys`, so without the prototype guard in isPlainObject they
  // would silently canonicalize to `{}` and merge with the empty-record
  // dedupe pool — the exact dedupe collapse the fail-fast is meant to
  // prevent. CodeRabbit flagged this on the original PR.
  it("rejects Date / Map / Set / class instances on plain-object fields (prototype-guarded)", () => {
    const samples: Array<[string, unknown]> = [
      ["Date", new Date(0)],
      ["Map", new Map()],
      ["Set", new Set()],
      [
        "class instance",
        new (class {
          x = 1;
        })(),
      ],
    ];
    for (const [label, value] of samples) {
      expect(
        () =>
          canonicalizeHostConfigV2(
            base({ clientCapabilities: value as Record<string, unknown> })
          ),
        `clientCapabilities = ${label}`
      ).toThrow(/clientCapabilities must be a plain object/);
    }
  });

  it("accepts Object.create(null) records on plain-object fields (no prototype, still serializable)", async () => {
    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto.foo = 1;
    nullProto.bar = { baz: 2 };
    expect(() =>
      canonicalizeHostConfigV2(base({ clientCapabilities: nullProto }))
    ).not.toThrow();
    // And hashes identically to the `{}`-literal form — proto difference
    // doesn't leak into canonical JSON.
    const a = base({ clientCapabilities: nullProto });
    const b = base({ clientCapabilities: { foo: 1, bar: { baz: 2 } } });
    expect(await hash(a)).toBe(await hash(b));
  });

  // Item 3: empty allowFeatures collapses to absent. Sibling
  // openaiAppsOverrides already does this; allowFeatures was the odd one
  // out and minted distinct hashes for semantically identical configs.
  it("collapses empty allowFeatures to absent (hash-identical to omitting it)", async () => {
    const omitted = base({
      mcpProfile: { profileVersion: 1, apps: { sandbox: {} } },
    });
    const explicitEmpty = base({
      mcpProfile: {
        profileVersion: 1,
        apps: { sandbox: { allowFeatures: {} } },
      },
    });
    expect(await hash(omitted)).toBe(await hash(explicitEmpty));
  });

  it("collapses an allowFeatures with only spec-feature keys (all dropped) to absent", async () => {
    const omitted = base({
      mcpProfile: { profileVersion: 1, apps: { sandbox: {} } },
    });
    const onlySpecKeys = base({
      mcpProfile: {
        profileVersion: 1,
        apps: {
          sandbox: { allowFeatures: { camera: "*", microphone: "self" } },
        },
      },
    });
    expect(await hash(omitted)).toBe(await hash(onlySpecKeys));
  });

  // Item 6: drop openaiAppsOverrides when openaiApps:false. The resolver
  // ignores them when the shim isn't injected; letting them affect the
  // hash mints rows that resolve to identical runtime behavior.
  it("drops openaiAppsOverrides when compatRuntime.openaiApps is false (resolver ignores them)", async () => {
    const withOverrides = base({
      mcpProfile: {
        profileVersion: 1,
        apps: {
          compatRuntime: {
            openaiApps: false,
            openaiAppsOverrides: { requestModal: true, uploadFile: false },
          },
        },
      },
    });
    const withoutOverrides = base({
      mcpProfile: {
        profileVersion: 1,
        apps: { compatRuntime: { openaiApps: false } },
      },
    });
    expect(await hash(withOverrides)).toBe(await hash(withoutOverrides));
  });

  it("keeps openaiAppsOverrides when compatRuntime.openaiApps is true (overrides are live)", async () => {
    const withOverrides = base({
      mcpProfile: {
        profileVersion: 1,
        apps: {
          compatRuntime: {
            openaiApps: true,
            openaiAppsOverrides: { requestModal: true },
          },
        },
      },
    });
    const withoutOverrides = base({
      mcpProfile: {
        profileVersion: 1,
        apps: { compatRuntime: { openaiApps: true } },
      },
    });
    expect(await hash(withOverrides)).not.toBe(await hash(withoutOverrides));
  });
});

describe("canonicalizeHostConfigV2 — harness field", () => {
  it("pins distinct desktop and phone apps without reusing template IDs", async () => {
    const ids = ["claude", "chatgpt"].flatMap((vendor) =>
      ["macos", "windows", "android", "ios"].map((os) => `${vendor}-${os}-app`)
    );
    expect([...APP_HARNESS_IDS].sort()).toEqual(ids.sort());
    const hashes = new Set([await hash(base({}))]);
    const snapshot = canonicalToPublic(canonicalizeHostConfigV2(base()));
    expect(isHostJson(snapshot)).toBe(true);
    for (const harness of APP_HARNESS_IDS) {
      expect(isHostJson({ ...snapshot, harness })).toBe(false);
      expect(isHostJson({ ...snapshot, agentLoop: harness })).toBe(false);
      const config = base({ harness });
      const saved = canonicalizeHostConfigV2(config);
      expect(saved.harness).toBe(harness);
      expect(() => canonicalToPublic(saved)).toThrow("Choose another client");
      hashes.add(await hash(config));
    }
    expect(hashes.size).toBe(ids.length + 1);
  });

  it("rejects an unknown harness id (closed-enum guard)", () => {
    // Untyped (JS) callers must not persist a value the runtime can't honor.
    // `pi` is a plausible-but-unregistered runtime — not in HARNESS_IDS.
    expect(() =>
      canonicalizeHostConfigV2(base({ harness: "pi" as never }))
    ).toThrow(/^hostConfigV2: harness must be one of (?!.*-app).*"codex"/);
  });

  it.each(["claude-code", "codex"] as const)(
    "passes the registered harness %s through to the canonical form",
    (harness) => {
      const canonical = canonicalizeHostConfigV2(base({ harness }));
      expect(canonical.harness).toBe(harness);
    }
  );

  it("absent harness drops from canonical JSON and hashes distinctly from when set", async () => {
    const without = base();
    const withHarness = base({ harness: "claude-code" });
    // Absent ⇒ no key in canonical JSON (JSON.stringify drops the undefined
    // property), so pre-feature rows hash byte-identically.
    expect(JSON.stringify(canonicalizeHostConfigV2(without))).not.toContain(
      "harness"
    );
    // Setting it writes the key and changes the hash (distinct from emulated).
    expect(JSON.stringify(canonicalizeHostConfigV2(withHarness))).toContain(
      '"harness":"claude-code"'
    );
    expect(await hash(withHarness)).not.toBe(await hash(without));
  });
});

describe("canonicalizeHostConfigV2 — skillSelection", () => {
  it("omits skillSelection when absent (legacy all-visible rows stay byte-identical)", () => {
    const canonical = JSON.parse(
      JSON.stringify(canonicalizeHostConfigV2(base()))
    );
    expect("skillSelection" in canonical).toBe(false);
  });

  it('canonicalizes { mode: "all-visible" } to ABSENT (single identity per behavior)', async () => {
    const c = JSON.parse(
      JSON.stringify(
        canonicalizeHostConfigV2(
          base({ skillSelection: { mode: "all-visible" } })
        )
      )
    );
    expect("skillSelection" in c).toBe(false);
    // Absent and explicit all-visible are ONE behavior → one hash. Two
    // encodings would mint two content-addressed identities for the same
    // host, breaking dedupe and host comparison.
    expect(await hash(base({ skillSelection: { mode: "all-visible" } }))).toBe(
      await hash(base())
    );
  });

  it("preserves explicit-EMPTY and hashes it distinctly from absent (absence is semantic)", async () => {
    const c = canonicalizeHostConfigV2(
      base({ skillSelection: { mode: "explicit", skillIds: [] } })
    );
    expect(c.skillSelection).toEqual({ mode: "explicit", skillIds: [] });
    expect(
      await hash(base({ skillSelection: { mode: "explicit", skillIds: [] } }))
    ).not.toBe(await hash(base()));
  });

  it("dedupes and sorts explicit skillIds deterministically (order-insensitive)", async () => {
    const c = canonicalizeHostConfigV2(
      base({
        skillSelection: {
          mode: "explicit",
          skillIds: ["sk-b", "sk-a", "sk-b"],
        },
      })
    );
    expect(c.skillSelection).toEqual({
      mode: "explicit",
      skillIds: ["sk-a", "sk-b"],
    });
    expect(
      await hash(
        base({
          skillSelection: { mode: "explicit", skillIds: ["sk-a", "sk-b"] },
        })
      )
    ).toBe(
      await hash(
        base({
          skillSelection: {
            mode: "explicit",
            skillIds: ["sk-b", "sk-a", "sk-b"],
          },
        })
      )
    );
  });

  it("different explicit skillIds hash distinctly", async () => {
    expect(
      await hash(
        base({ skillSelection: { mode: "explicit", skillIds: ["sk-1"] } })
      )
    ).not.toBe(
      await hash(
        base({ skillSelection: { mode: "explicit", skillIds: ["sk-2"] } })
      )
    );
  });

  it("rejects an unknown mode", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          skillSelection: { mode: "some-of-them" } as unknown as {
            mode: "all-visible";
          },
        })
      )
    ).toThrow(/skillSelection\.mode must be "all-visible" \| "explicit"/);
  });

  it("rejects a non-object skillSelection", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          skillSelection: "all-visible" as unknown as { mode: "all-visible" },
        })
      )
    ).toThrow(/skillSelection must be a plain object/);
  });

  it("rejects stray keys (loud error, not silent drop)", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          skillSelection: {
            mode: "all-visible",
            skillIds: ["sk-1"],
          } as unknown as { mode: "all-visible" },
        })
      )
    ).toThrow(/skillSelection\.skillIds is not supported/);
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          skillSelection: {
            mode: "explicit",
            skillIds: [],
            extra: true,
          } as unknown as { mode: "explicit"; skillIds: string[] },
        })
      )
    ).toThrow(/skillSelection\.extra is not supported/);
  });

  it("rejects missing / non-array skillIds on explicit", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          skillSelection: { mode: "explicit" } as unknown as {
            mode: "explicit";
            skillIds: string[];
          },
        })
      )
    ).toThrow(/skillSelection\.skillIds must be a string\[\]/);
  });

  it("rejects non-string / empty skillIds entries", () => {
    expect(() =>
      canonicalizeHostConfigV2(
        base({
          skillSelection: {
            mode: "explicit",
            skillIds: [42 as unknown as string],
          },
        })
      )
    ).toThrow(/skillSelection\.skillIds entries must be strings/);
    expect(() =>
      canonicalizeHostConfigV2(
        base({ skillSelection: { mode: "explicit", skillIds: [" "] } })
      )
    ).toThrow(/skillSelection\.skillIds entries must be non-empty strings/);
  });
});

it("preserves delivery independently of acceptance and leaves legacy profiles sparse", async () => {
  const profile = (delivery?: boolean) =>
    base({
      mcpProfile: {
        profileVersion: 1,
        apps: {
          mcpAppsOverrides: {
            updateModelContext: true,
            ...(delivery !== undefined ? { contextDelivery: delivery } : {}),
          },
        },
      },
    });
  const overrides = (delivery?: boolean) =>
    canonicalizeHostConfigV2(profile(delivery)).mcpProfile?.apps
      ?.mcpAppsOverrides;
  expect(overrides()).toEqual({ updateModelContext: true });
  expect(overrides(false)).toEqual({
    updateModelContext: true,
    contextDelivery: false,
  });
  expect(await hash(profile(false))).not.toBe(await hash(profile(true)));
});

it("preserves explicit message declarations and leaves unknown types unset", () => {
  const messageContent = { text: true, audio: false };
  const config = canonicalizeHostConfigV2({
    ...base(),
    mcpProfile: {
      profileVersion: 1,
      apps: { mcpAppsOverrides: { messageContent } },
    },
  });
  expect(config.mcpProfile?.apps?.mcpAppsOverrides?.messageContent).toEqual(
    messageContent
  );
});
