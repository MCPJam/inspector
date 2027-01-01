import { describe, expect, it } from "vitest";
import * as operationsModule from "../../src/platform/operations.js";
import {
  ALL_OPERATIONS,
  OPERATION_FEATURES,
  PLATFORM_FEATURES,
  PLATFORM_FEATURE_KEYS,
  disabledOperations,
  featureAvailabilityFromReport,
  isOperationAvailable,
  operationFeature,
} from "../../src/platform/index.js";

/**
 * Every operation the module exports: `ALL_OPERATIONS` plus the deprecated
 * aliases kept out of it. Read from the exports rather than listed here, so a
 * new alias is caught the same way a new operation is.
 */
function exportedOperationNames(): string[] {
  const names = new Set<string>();
  for (const value of Object.values(operationsModule)) {
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      typeof (value as { name?: unknown }).name === "string" &&
      typeof (value as { execute?: unknown }).execute === "function" &&
      "inputSchema" in value
    ) {
      names.add((value as { name: string }).name);
    }
  }
  return [...names];
}

const known = new Set<string>(PLATFORM_FEATURE_KEYS);

describe("OPERATION_FEATURES", () => {
  it("lists exactly the operations, deprecated aliases included", () => {
    // A new operation fails here until someone decides its feature.
    const expected = new Set([
      ...ALL_OPERATIONS.map((operation) => operation.name),
      ...exportedOperationNames(),
    ]);
    expect(Object.keys(OPERATION_FEATURES).sort()).toEqual(
      [...expected].sort()
    );
  });

  it("names only known features", () => {
    for (const [name, feature] of Object.entries(OPERATION_FEATURES)) {
      if (feature === null) continue;
      const keys = typeof feature === "string" ? [feature] : feature;
      expect(keys.length, name).toBeGreaterThan(0);
      for (const key of keys)
        expect(known.has(key), `${name}: ${key}`).toBe(true);
    }
  });

  it("labels every feature, and nothing else", () => {
    expect(Object.keys(PLATFORM_FEATURES).sort()).toEqual(
      [...PLATFORM_FEATURE_KEYS].sort()
    );
    expect(new Set(PLATFORM_FEATURE_KEYS).size).toBe(
      PLATFORM_FEATURE_KEYS.length
    );
  });
});

describe("operationFeature", () => {
  it("reads the table, and knows nothing it does not list", () => {
    expect(operationFeature("create_mock_server")).toBe("mock-servers");
    expect(operationFeature("get_me")).toBeNull();
    expect(operationFeature("not_an_operation")).toBeUndefined();
    expect(operationFeature("__proto__")).toBeUndefined();
    expect(operationFeature("constructor")).toBeUndefined();
  });

  it("gives a deprecated alias the feature of its replacement", () => {
    expect(operationFeature("list_journeys")).toBe(
      operationFeature("list_goals")
    );
    expect(operationFeature("list_scenarios")).toBe(
      operationFeature("list_studies")
    );
    expect(operationFeature("list_hosts")).toBe(
      operationFeature("list_clients")
    );
  });
});

describe("isOperationAvailable", () => {
  it("keeps released operations available with nothing reported", () => {
    expect(isOperationAvailable("get_me", {})).toBe(true);
    expect(isOperationAvailable("list_chat_sessions", {})).toBe(true);
  });

  it("fails closed on a gated feature that is missing or not true", () => {
    const name = "create_mock_server";
    expect(isOperationAvailable(name, {})).toBe(false);
    expect(isOperationAvailable(name, { "mock-servers": false })).toBe(false);
    expect(
      isOperationAvailable(name, {
        "mock-servers": "yes" as unknown as boolean,
      })
    ).toBe(false);
    expect(isOperationAvailable(name, { "mock-servers": true })).toBe(true);
    // Inherited properties are not reported features.
    expect(
      isOperationAvailable(
        name,
        Object.create({ "mock-servers": true }) as Record<string, boolean>
      )
    ).toBe(false);
  });

  it("hides a gated feature whole, its reads and cleanup included", () => {
    // The backend leaves these open so an organization that lost the feature
    // can clean up; they stay reachable through REST and the SDK.
    for (const [name, feature] of [
      ["list_trace_destinations", "trace-destinations"],
      ["delete_trace_destination", "trace-destinations"],
      ["pause_trace_destination", "trace-destinations"],
      ["list_sandbox_images", "sandbox-images"],
      ["delete_sandbox_image", "sandbox-images"],
      ["archive_project_environment", "environments"],
      ["list_directory_submissions", "directory-readiness"],
      ["delete_directory_submission", "directory-readiness"],
      ["cancel_reviewer_attempt", "directory-readiness"],
      ["close_mock_run", "mock-servers"],
    ] as const) {
      expect(operationFeature(name), name).toBe(feature);
    }
  });

  it("lists features without a rollout gate, and holds scheduled runs", () => {
    // Swarms, studies, conformance and readiness runs have no rollout gate.
    for (const name of [
      "create_swarm",
      "launch_goal_run",
      "publish_study",
      "rotate_share_link",
      "autofill_conformance_inputs",
      "start_conformance_run",
      "start_claude_readiness_run",
      "resume_readiness_run",
      "list_readiness_runs",
    ]) {
      expect(isOperationAvailable(name, {}), name).toBe(true);
    }
    // No organization has scheduled runs yet, so the report never turns it on.
    expect(operationFeature("set_eval_suite_schedule")).toBe("scheduled-evals");
    expect(isOperationAvailable("set_eval_suite_schedule", {})).toBe(false);
  });

  it("hides export destinations with the feature, but never switching one off", () => {
    for (const name of [
      "create_export_destination",
      "test_export_destination",
      "list_export_destinations",
      "get_export_destination",
      "delete_export_destination",
    ]) {
      expect(isOperationAvailable(name, {}), name).toBe(false);
      expect(
        isOperationAvailable(name, { "export-destinations": true }),
        name
      ).toBe(true);
    }
    expect(isOperationAvailable("update_export_destination", {})).toBe(true);
  });

  it("treats an operation it does not know as unavailable", () => {
    expect(isOperationAvailable("not_an_operation", {})).toBe(false);
  });
});

describe("disabledOperations", () => {
  const allOn = featureAvailabilityFromReport({
    enabled: [...PLATFORM_FEATURE_KEYS],
    organizations: [
      { organizationId: "org", enabled: [...PLATFORM_FEATURE_KEYS] },
    ],
  });

  it("disables nothing when every feature is on", () => {
    expect(disabledOperations(allOn)).toEqual([]);
  });

  it("disables every gated operation, and only those, when none is", () => {
    const disabled = new Set(disabledOperations({}));
    for (const [name, feature] of Object.entries(OPERATION_FEATURES)) {
      expect(disabled.has(name), name).toBe(feature !== null);
    }
  });

  it("disables exactly one feature's operations when only it is off", () => {
    const disabled = disabledOperations({ ...allOn, "hosted-browser": false });
    expect(disabled.sort()).toEqual(
      ["drive_chat_session_browser", "observe_chat_session_browser"].sort()
    );
  });

  it("hides every submission and reviewer sign-in tool on directory readiness", () => {
    const disabled = disabledOperations({
      ...allOn,
      "directory-readiness": false,
    });
    expect(disabled).toContain("create_directory_submission");
    expect(disabled).toContain("list_directory_flows");
    expect(disabled).toContain("get_reviewer_attempt");
    expect(
      disabled.every((name) => /directory|reviewer|publishing_pack/.test(name))
    ).toBe(true);
    // A server's own readiness runs are released.
    expect(operationFeature("start_claude_readiness_run")).toBeNull();
  });

  it("hides sandbox images and resetting the computer together", () => {
    expect(
      disabledOperations({ ...allOn, "sandbox-images": false }).sort()
    ).toEqual(
      [
        "build_sandbox_image",
        "create_sandbox_image",
        "delete_sandbox_image",
        "get_sandbox_image",
        "list_sandbox_image_builds",
        "list_sandbox_images",
        "promote_sandbox_image",
        "reset_computer",
        "update_sandbox_image",
        "use_sandbox_image",
        "validate_sandbox_image_blueprint",
      ].sort()
    );
    // Resetting the computer gates on the same key on the backend.
    expect(operationFeature("reset_computer")).toBe("sandbox-images");
  });
});

describe("featureAvailabilityFromReport", () => {
  it("turns on the reported keys this SDK knows and drops the rest", () => {
    expect(
      featureAvailabilityFromReport({
        enabled: ["skills", "evals-preview", "not-a-feature-this-sdk-knows"],
      })
    ).toEqual({ skills: true, "evals-preview": true });
  });

  it("keeps released Evals operations available when preview is absent", () => {
    const features = featureAvailabilityFromReport({ enabled: ["skills"] });
    expect(features["evals-preview"]).toBeUndefined();
    for (const operation of [
      "create_persona",
      "list_goals",
      "list_eval_cases",
      "list_eval_suite_runs",
      "compare_eval_run",
    ]) {
      expect(isOperationAvailable(operation, features), operation).toBe(true);
    }
  });

  it("reads an empty report as nothing on", () => {
    const features = featureAvailabilityFromReport({ enabled: [] });
    expect(features).toEqual({});
    expect(isOperationAvailable("list_project_skills", features)).toBe(false);
  });
});

describe("Preview operation discovery", () => {
  const preview = "evals-preview";
  const review = "session-review";
  const launch = "eval-experiment-launch";
  const enabled = [preview, review, launch, "climbs", "mock-servers"];
  const availability = (...orgs: string[][]) =>
    featureAvailabilityFromReport({
      enabled,
      organizations: orgs.map((keys, i) => ({
        organizationId: String(i),
        enabled: keys,
      })),
    });

  it("never joins permissions across memberships or a legacy union", () => {
    for (const features of [
      availability([preview], [review, "climbs", launch]),
      featureAvailabilityFromReport({ enabled }),
    ]) {
      expect(isOperationAvailable("get_review_queue", features)).toBe(true);
      expect(isOperationAvailable("plan_eval_benchmark", features)).toBe(true);
      for (const name of [
        "search_review_evidence",
        "propose_review_evidence",
        "get_review_status",
        "get_finding_resolution",
        "propose_finding_evaluator",
        "get_experiment_decision",
        "start_experiment",
        "submit_experiment_round",
      ])
        expect(isOperationAvailable(name, features), name).toBe(false);
    }
  });

  it("requires mock access in the same organization only for starting an Experiment", () => {
    const withoutMocks = enabled.filter((key) => key !== "mock-servers");
    for (const features of [
      availability(withoutMocks),
      availability(withoutMocks, ["mock-servers"]),
    ]) {
      expect(isOperationAvailable("start_experiment", features)).toBe(false);
      for (const name of [
        "get_experiment_decision",
        "get_climb",
        "list_climbs",
        "stop_climb",
        "submit_experiment_round",
      ])
        expect(isOperationAvailable(name, features), name).toBe(true);
    }
    expect(isOperationAvailable("start_experiment", availability(enabled))).toBe(true);
  });

  it("allows decision reads without granting launches", () => {
    const features = availability(
      [preview, "climbs"],
      [preview, review],
      [launch]
    );
    expect(isOperationAvailable("get_review_status", features)).toBe(true);
    expect(isOperationAvailable("get_experiment_decision", features)).toBe(
      true
    );
    expect(isOperationAvailable("submit_experiment_round", features)).toBe(
      false
    );
    expect(
      isOperationAvailable("submit_experiment_round", availability(enabled))
    ).toBe(true);
  });
});
