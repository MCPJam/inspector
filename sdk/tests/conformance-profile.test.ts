import { describe, expect, it } from "vitest";
import {
  buildConformanceProfileStamp,
  conformanceProfile,
  conformanceProfileDigest,
  partitionByProfile,
  partitionByStamp,
  unscoredCheckIds,
  CONFORMANCE_CHECKER_VERSION,
  type ConformanceProfile,
} from "../src/conformance-profile.js";
import {
  computeConformanceScore,
  scoreFromOAuthResult,
} from "../src/conformance-score.js";
import { toConformanceReport } from "../src/conformance-reporting.js";
import { deriveOAuthRunOutcome } from "../src/oauth-conformance/runner.js";
import {
  CONFORMANCE_CHECK_METADATA,
  type ConformanceResult,
} from "../src/oauth-conformance/types.js";
import { MCP_CHECK_IDS } from "../src/mcp-conformance/types.js";
import { MCP_TASKS_CHECK_IDS } from "../src/tasks-conformance/types.js";
import {
  CONFORMANCE_RULINGS,
  conformanceRuling,
  type ConformanceRulingDecision,
} from "../src/conformance-rulings.js";
import type { OutcomeCheckLike } from "../src/conformance-outcome.js";

const PROFILE = conformanceProfile("mcp-protocol");

it.each(
  Object.keys(
    CONFORMANCE_CHECK_METADATA
  ) as (keyof typeof CONFORMANCE_CHECK_METADATA)[]
)(
  "scores a failed %s by default and respects explicit exclusions",
  (checkId) => {
    const evidence = {
      title: "",
      summary: "",
      durationMs: 0,
      logs: [],
      httpAttempts: [],
    };
    const steps: ConformanceResult["steps"] = [
      { ...evidence, step: "request_without_token", status: "passed" },
      { ...evidence, step: checkId, status: "failed" },
    ];
    const verdict = deriveOAuthRunOutcome({ steps, flowComplete: true });
    const result: ConformanceResult = {
      ...evidence,
      ...verdict,
      passed: verdict.outcome === "passed",
      serverUrl: "https://mcp.example.com",
      protocolVersion: "2025-11-25",
      registrationStrategy: "preregistered",
      steps,
    };
    const counts = {
      score: 50,
      failed: 1,
      passed: 1,
      pending: 0,
      outcome: "failed",
    };
    expect(verdict.outcome).toBe("failed");
    expect(scoreFromOAuthResult(result)).toMatchObject(counts);
    const report = toConformanceReport(result);
    expect(report.outcome).toBe("failed");
    expect(report.score).toMatchObject(counts);
    expect(report.groups[0]?.cases[1]?.pending).toBeUndefined();

    const excluded = toConformanceReport(result, {
      oauthUnscoredCheckIds: [checkId],
    });
    expect(excluded.outcome).toBe("passed");
    expect(excluded.score).toMatchObject({
      score: 100,
      failed: 0,
      passed: 1,
      pending: 1,
    });
    expect(excluded.groups[0]?.cases[1]?.pending).toBe(true);
  }
);

function passed(id: string): OutcomeCheckLike {
  return { id, status: "passed" };
}
function failed(id: string): OutcomeCheckLike {
  return { id, status: "failed", error: { message: "boom" } };
}

describe("conformance profile manifest", () => {
  it("names only check ids the inventory can actually produce", () => {
    // A manifest entry for a deleted check would silently shrink the
    // denominator for every server, forever.
    const inventory = new Set<string>(MCP_CHECK_IDS);
    const unknown = PROFILE.scored.filter((id) => !inventory.has(id));
    expect(unknown).toEqual([]);
  });

  it("scores exactly the 84 checks of v2026-12-18.1", () => {
    // v2026-12-03.1 promotes the S005 logging capability declaration check;
    // v2026-12-03.2 the S007 declared list answered check; v2026-12-04.1 the
    // S041 known result types check; v2026-12-04.2 the embedded prompt
    // resource URI check; v2026-12-04.3 the embedded prompt resource MIME
    // type check; v2026-12-04.4 the embedded prompt resource text-or-blob
    // check; v2026-12-06.1 the RFC 3986 resource URI scheme check;
    // v2026-12-06.2 the listed resource URI check; v2026-12-06.3 the S132
    // input request kinds check; v2026-12-06.4 the Audit-29 prompt image
    // Base64 check; v2026-12-06.5 the Audit-30 prompt image MIME type check;
    // v2026-12-06.6 the Audit-31 prompt audio Base64 check; v2026-12-06.7 the
    // Audit-32 prompt audio MIME type check; v2026-12-06.8 the S231 error
    // response id check; v2026-12-06.9 the S126 missing Mcp-Param header check;
    // v2026-12-06.10 the S147 input required only on supported requests check;
    // v2026-12-06.11 the S494 stream notifications belong to the request check.
    // v2026-12-07.1 the S304 progress values increase check.
    // v2026-12-07.2 the Audit-4 metadata key prefix format check.
    // v2026-12-07.3 the Audit-5 metadata prefix label check.
    // v2026-12-08.1 the Audit-7 metadata key name check.
    // v2026-12-08.2 the S500 input request keys are unique check.
    // v2026-12-08.3 the S123 Mcp-Param header mismatch check.
    // v2026-12-08.4 the S120 Base64 Mcp-Param header check.
    // v2026-12-08.5 the S048 missing MCP-Protocol-Version header check.
    // v2026-12-09.1 the S128 missing Mcp-Name header error code check.
    // v2026-12-10.1 the S124 mismatched Mcp-Param header check.
    // v2026-12-13.1 every shipped check, the 17 left pending before included.
    // v2026-12-17.1 the same checks, with two spec rulings open.
    // v2026-12-18.1 the same checks, with both rulings made.
    expect(PROFILE.version).toBe("2026-12-18.1");
    expect(PROFILE.scored).toHaveLength(84);
    expect(PROFILE.scored).toContain("modern-param-header-mismatch-rejected");
    expect(PROFILE.scored).toContain("modern-param-header-mismatch");
    expect(PROFILE.scored).toContain("modern-param-header-base64-decoded");
    expect(PROFILE.scored).toContain("modern-missing-version-header-rejected");
    expect(PROFILE.scored).toContain("modern-missing-name-header-error-code");
    expect(PROFILE.scored).toContain("progress-values-increase");
    expect(PROFILE.scored).toContain("meta-key-prefix-format");
    expect(PROFILE.scored).toContain("meta-key-prefix-label-edges");
    expect(PROFILE.scored).toContain("meta-key-name-edges");
    expect(PROFILE.scored).toContain(
      "modern-stream-notifications-relate-to-request"
    );
    expect(PROFILE.scored).toContain("modern-input-request-keys-unique");
    expect(PROFILE.scored).toContain("prompt-audio-mime-type-valid");
    expect(PROFILE.scored).toContain("prompt-audio-data-base64");
    expect(PROFILE.scored).toContain("error-response-echoes-request-id");
    expect(PROFILE.scored).toContain("modern-param-header-missing-rejected");
    expect(PROFILE.scored).toContain(
      "modern-input-required-only-on-mrtr-methods"
    );
    expect(PROFILE.scored).toContain("modern-input-requests-known-kinds");
    expect(PROFILE.scored).toContain("prompt-image-data-base64");
    expect(PROFILE.scored).toContain("prompt-image-mime-type-valid");
    expect(PROFILE.scored).toContain("logging-capability-declared");
    expect(PROFILE.scored).toContain("modern-declared-list-answered");
    expect(PROFILE.scored).toContain("modern-result-type-known");
    expect(PROFILE.scored).toContain("prompt-embedded-resource-uri-valid");
    expect(PROFILE.scored).toContain("prompt-embedded-resource-mime-type");
    expect(PROFILE.scored).toContain("prompt-embedded-resource-text-or-blob");
    expect(PROFILE.scored).toContain("resource-uri-valid");
    expect(PROFILE.scored).toContain("resource-custom-uri-scheme-rfc3986");
  });

  it("no longer scores the check that graded a client rule", () => {
    // v2026-11-02.1 scored Multiple POST Streams. The check is gone from the
    // suite, so it must be gone from the manifest too: an entry for a deleted
    // check shrinks nothing visibly and still changes the digest.
    expect(PROFILE.scored).not.toContain(
      "server-accepts-multiple-post-streams"
    );
    expect(MCP_CHECK_IDS).not.toContain("server-accepts-multiple-post-streams");
  });

  it("scores every shipped check", () => {
    // No check runs unscored. A new check joins the manifest in a new profile
    // version, as every check since v2026-12-03.1 has.
    expect([...unscoredCheckIds(PROFILE)]).toEqual([]);
    expect([...PROFILE.scored].sort()).toEqual([...MCP_CHECK_IDS].sort());
  });

  it("has no duplicate entries", () => {
    expect(new Set(PROFILE.scored).size).toBe(PROFILE.scored.length);
  });

  it("digests membership, not authoring order", () => {
    const reordered: ConformanceProfile = {
      ...PROFILE,
      scored: [...PROFILE.scored].reverse(),
    };
    expect(conformanceProfileDigest(reordered)).toBe(
      conformanceProfileDigest(PROFILE)
    );
  });

  it("digests differ when the scored set differs, same id and version", () => {
    // The whole point of the digest: an edited manifest that forgot its
    // version bump is detectable. The cache must not paper over it, which is
    // why it is keyed on the object rather than the id.
    const edited: ConformanceProfile = {
      id: PROFILE.id,
      version: PROFILE.version,
      scored: PROFILE.scored.slice(1),
    };
    expect(conformanceProfileDigest(edited)).not.toBe(
      conformanceProfileDigest(PROFILE)
    );
  });
});

describe("the mcp-tasks profile", () => {
  const TASKS = conformanceProfile("mcp-tasks");
  // Shipped by v2026-12-18.1 outside the scored set, graded by ruling CQT-185-B.
  const PENDING_IN_2026_12_18 = "tasks-undeclared-unknown-task-rejected";
  // The eight checks v2026-12-13.1 promoted: every earlier version left them
  // pending.
  const PROMOTED_IN_2026_12_13: string[] = [
    "tasks-created-task-readable",
    "tasks-get-status-valid",
    "tasks-input-request-key-not-reused",
    "tasks-input-request-key-one-request",
    "tasks-input-request-keys-unique",
    "tasks-input-requests-complete",
    "tasks-listen-no-progress-or-log",
    "tasks-partial-update-keeps-unanswered",
  ];

  it("is a separate profile, not a section of mcp-protocol", () => {
    // The design decision this encodes: folding tasks into the protocol
    // manifest would make a tasks addition bump the protocol denominator, so a
    // server that never implemented the extension would see its protocol
    // score's meaning change because we learned something about tasks.
    expect(TASKS.id).toBe("mcp-tasks");
    expect(TASKS.id).not.toBe(PROFILE.id);
    expect(conformanceProfileDigest(TASKS)).not.toBe(
      conformanceProfileDigest(PROFILE)
    );
  });

  it("names only tasks check ids the inventory can produce", () => {
    const inventory = new Set<string>(MCP_TASKS_CHECK_IDS);
    expect(TASKS.scored.filter((id) => !inventory.has(id))).toEqual([]);
  });

  it("scores every shipped tasks check but the one added pending in v2026-12-18.1", () => {
    expect([...unscoredCheckIds(TASKS)]).toEqual([PENDING_IN_2026_12_18]);
  });

  it("scores the integer TTL check from v2026-10-31.1", () => {
    // The extension's schema types ttlMs and pollIntervalMs as integers, so
    // the check is a schema requirement rather than advice.
    expect(TASKS.scored).toContain("tasks-ttl-integer-shape");
  });

  it("scores the update acknowledgement check from v2026-11-01.1", () => {
    // The extension MUSTs an empty result with resultType "complete".
    expect(TASKS.scored).toContain("tasks-update-ack-shape");
  });

  it("scores the last four gap-program checks from v2026-11-01.2", () => {
    // Each states a MUST: -32602 for an unknown id on tasks/get, the
    // per-status payload, the empty cancel ack, and data.requiredCapabilities
    // on -32021.
    expect(TASKS.scored).toEqual(
      expect.arrayContaining([
        "tasks-invalid-task-id-rejected",
        "tasks-status-payload-shape",
        "tasks-cancel-ack-shape",
        "tasks-undeclared-capability-names-requirements",
      ])
    );
  });

  it("scores the eight pending checks and every other shipped check from v2026-12-13.1", () => {
    expect(TASKS.scored).toEqual(
      expect.arrayContaining(PROMOTED_IN_2026_12_13)
    );
    expect([...TASKS.scored].sort()).toEqual(
      MCP_TASKS_CHECK_IDS.filter((id) => id !== PENDING_IN_2026_12_18).sort()
    );
  });

  it("ships the unknown-task check pending in v2026-12-18.1, so no score moves", () => {
    // Adding the check bumps the version and leaves the scored set as it was
    // under v2026-12-13.1: a server that answers an undeclared tasks/update
    // for an unknown task with -32602 keeps the score it had.
    expect(MCP_TASKS_CHECK_IDS).toContain(PENDING_IN_2026_12_18);
    expect(TASKS.scored).not.toContain(PENDING_IN_2026_12_18);
    expect(TASKS.openRulings).toBeUndefined();
  });

  it("is v2026-12-18.1 and scores 20 checks without the two client checks", () => {
    // v2026-11-02.1 scored tasks-wire-resolvable and tasks-declaration-hygiene.
    // Both graded MCPJam's own client and are gone from the suite, so they are
    // gone from the manifest too; their rules are client tests in CI.
    expect(TASKS.version).toBe("2026-12-18.1");
    expect(TASKS.scored).toHaveLength(20);
    expect(TASKS.scored).not.toContain("tasks-wire-resolvable");
    expect(TASKS.scored).not.toContain("tasks-declaration-hygiene");
  });
});

describe("profile stamp", () => {
  it("lists the reported checks the profile does not score, sorted", () => {
    const stamp = buildConformanceProfileStamp({
      profile: PROFILE,
      checks: [passed("ping"), passed("brand-new-check")],
      protocolVersion: "2026-07-28",
    });
    expect(stamp.pendingCheckIds).toEqual(["brand-new-check"]);
    expect(stamp.profileId).toBe("mcp-protocol");
    expect(stamp.profileVersion).toBe(PROFILE.version);
    expect(stamp.manifestDigest).toBe(conformanceProfileDigest(PROFILE));
    expect(stamp.checkerVersion).toBe(CONFORMANCE_CHECKER_VERSION);
    expect(stamp.protocolVersion).toBe("2026-07-28");
  });

  it("omits optional identity fields it was not given", () => {
    const stamp = buildConformanceProfileStamp({
      profile: PROFILE,
      checks: [passed("ping")],
    });
    expect(stamp.pendingCheckIds).toEqual([]);
    expect("protocolVersion" in stamp).toBe(false);
    expect("schemaDigest" in stamp).toBe(false);
    expect("extensionVersions" in stamp).toBe(false);
  });

  it("carries the schema digest and extension versions when supplied", () => {
    const stamp = buildConformanceProfileStamp({
      profile: PROFILE,
      checks: [passed("ping")],
      schemaDigest: "deadbeef",
      extensionVersions: { "io.modelcontextprotocol/tasks": "draft" },
    });
    expect(stamp.schemaDigest).toBe("deadbeef");
    expect(stamp.extensionVersions).toEqual({
      "io.modelcontextprotocol/tasks": "draft",
    });
  });
});

describe("partitioning", () => {
  it("splits by manifest membership at write time", () => {
    const { scored, pending } = partitionByProfile(
      [passed("ping"), passed("brand-new-check")],
      PROFILE
    );
    expect(scored.map((c) => c.id)).toEqual(["ping"]);
    expect(pending.map((c) => c.id)).toEqual(["brand-new-check"]);
  });

  it("reproduces the same split from the stamp alone at read time", () => {
    const checks = [passed("ping"), failed("brand-new-check")];
    const stamp = buildConformanceProfileStamp({ profile: PROFILE, checks });
    const { scored, pending } = partitionByStamp(checks, stamp);
    expect(scored.map((c) => c.id)).toEqual(["ping"]);
    expect(pending.map((c) => c.id)).toEqual(["brand-new-check"]);
  });

  it("scores everything when there is no stamp", () => {
    const checks = [passed("ping"), passed("brand-new-check")];
    const { scored, pending } = partitionByStamp(checks, undefined);
    expect(scored).toHaveLength(2);
    expect(pending).toHaveLength(0);
  });
});

describe("the mcp-apps profile", () => {
  it("is its own profile, scoring every shipped Apps check", () => {
    const apps = conformanceProfile("mcp-apps");
    expect(apps.id).toBe("mcp-apps");
    expect(apps.version).toBe("2026-12-17.1");
    expect(unscoredCheckIds(apps)).toEqual([]);
    expect(apps.scored.some((id) => PROFILE.scored.includes(id))).toBe(false);
    expect(apps.openRulings).toBeUndefined();
  });
});

describe("open spec rulings", () => {
  const ruled = (id: string, ruling: string) => ({
    ...failed(id),
    awaitingRuling: ruling,
  });

  // A profile version with PVH-A1 still open, as v2026-12-17.1 had it.
  const OPEN: ConformanceProfile = { ...PROFILE, openRulings: ["PVH-A1"] };

  it("leaves no ruling open in v2026-12-18.1, after the rulings of 18 Dec", () => {
    expect(PROFILE.openRulings).toBeUndefined();
    expect(conformanceProfile("mcp-tasks").openRulings).toBeUndefined();
  });

  it("names each ruling's check, and leaves open only undecided rulings", () => {
    const tasksIds: readonly string[] = MCP_TASKS_CHECK_IDS;
    for (const ruling of CONFORMANCE_RULINGS) {
      // The profile that grades the check: Tasks checks belong to mcp-tasks.
      const profile = tasksIds.includes(ruling.checkId)
        ? conformanceProfile("mcp-tasks")
        : PROFILE;
      expect([...MCP_CHECK_IDS, ...MCP_TASKS_CHECK_IDS]).toContain(
        ruling.checkId
      );
      const decision: ConformanceRulingDecision | undefined =
        "decision" in ruling ? ruling.decision : undefined;
      if (decision) {
        // Recorded in a profile version no later than the current one, and
        // closed there. A decided ruling may sit on a check the profile has
        // not promoted yet; it then decides what the check reports.
        expect(decision.profileVersion <= profile.version).toBe(true);
        expect(profile.openRulings ?? []).not.toContain(ruling.id);
        expect([ruling.currentReading, ruling.alternative]).toContain(
          decision.reading
        );
      } else {
        // An open ruling holds back answers the profile would score.
        expect(profile.scored).toContain(ruling.checkId);
        expect(profile.openRulings).toContain(ruling.id);
      }
    }
  });

  it("records PVH-A1 as either code and SUB-A1 as strict, both on 18 Dec", () => {
    expect(conformanceRuling("PVH-A1").decision).toMatchObject({
      decidedOn: "2026-12-18",
      reading: "either-code",
      profileVersion: "2026-12-18.1",
    });
    expect(conformanceRuling("SUB-A1").decision).toMatchObject({
      decidedOn: "2026-12-18",
      reading: "strict",
      profileVersion: "2026-12-18.1",
    });
  });

  it("records CQT-185-B as either-on-get for the pending unknown-task check", () => {
    const ruling = conformanceRuling("CQT-185-B");
    expect(ruling.checkId).toBe("tasks-undeclared-unknown-task-rejected");
    expect(ruling.currentReading).toBe("capability-first");
    expect(ruling.alternative).toBe("either-on-get");
    expect(ruling.decision).toMatchObject({
      decidedOn: "2026-12-18",
      reading: "either-on-get",
      profileVersion: "2026-12-18.1",
    });
  });

  it("leaves an answer awaiting an open ruling unscored, and the rest of the check scored", () => {
    const checks = [
      passed("ping"),
      ruled("modern-protocol-version-header-mismatch", "PVH-A1"),
    ];
    const { scored, pending } = partitionByProfile(checks, OPEN);
    expect(scored.map((c) => c.id)).toEqual(["ping"]);
    expect(pending.map((c) => c.id)).toEqual([
      "modern-protocol-version-header-mismatch",
    ]);

    const stamp = buildConformanceProfileStamp({ profile: OPEN, checks });
    expect(stamp.pendingCheckIds).toEqual([
      "modern-protocol-version-header-mismatch",
    ]);
    expect(stamp.awaitingRuling).toEqual({
      "modern-protocol-version-header-mismatch": "PVH-A1",
    });
    // A reader that knows only `pendingCheckIds` splits it the same way.
    expect(partitionByStamp(checks, stamp).pending).toHaveLength(1);
    const score = computeConformanceScore(checks, [], "2026-07-28", stamp);
    expect(score.outcome).toBe("passed");
    expect(score.pending).toBe(1);
  });

  it("scores an answer whose ruling the profile does not list as open", () => {
    const checks = [ruled("modern-protocol-version-header-mismatch", "PVH-A1")];
    expect(partitionByProfile(checks, PROFILE).scored).toHaveLength(1);
    const stamp = buildConformanceProfileStamp({ profile: PROFILE, checks });
    expect(stamp.pendingCheckIds).toEqual([]);
    expect("awaitingRuling" in stamp).toBe(false);
  });

  it("changes the digest when a ruling closes, and keeps it for a profile with none open", () => {
    const closed: ConformanceProfile = { ...OPEN, openRulings: [] };
    expect(conformanceProfileDigest(closed)).not.toBe(
      conformanceProfileDigest(OPEN)
    );
    const withoutField: ConformanceProfile = {
      id: closed.id,
      version: closed.version,
      scored: closed.scored,
    };
    expect(conformanceProfileDigest(closed)).toBe(
      conformanceProfileDigest(withoutField)
    );
  });
});

describe("pending checks and the score", () => {
  it("keeps a failing pending check out of the verdict and the denominator", () => {
    const checks = [
      passed("ping"),
      passed("tools-list"),
      failed("brand-new-check"),
    ];
    const stamp = buildConformanceProfileStamp({ profile: PROFILE, checks });

    const scored = computeConformanceScore(checks, [], "2026-07-28", stamp);
    expect(scored.outcome).toBe("passed");
    expect(scored.applicable).toBe(2);
    expect(scored.passed).toBe(2);
    expect(scored.failed).toBe(0);
    expect(scored.pending).toBe(1);
    expect(scored.score).toBe(100);

    // The same checks WITHOUT a profile fail the run — which is exactly what
    // the pending bucket exists to defer.
    const unstamped = computeConformanceScore(checks, [], "2026-07-28");
    expect(unstamped.outcome).toBe("failed");
    expect(unstamped.pending).toBe(0);
  });

  it("reports zero pending for a suite with no profile", () => {
    expect(computeConformanceScore([passed("a")]).pending).toBe(0);
  });
});
