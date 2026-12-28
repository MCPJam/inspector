import { describe, expect, it } from "vitest";
import {
  formatDeletedServerActionReason,
  formatDeletedServerSummary,
  isDeletedServerError,
  suiteDeletedServerNames,
} from "../deleted-server-helpers";
import {
  generationEnvironmentTarget,
  resolveGenerationEnvironmentRequest,
} from "../helpers";

describe("deleted-server-helpers", () => {
  it("collects deduplicated deleted server names from live environment targets", () => {
    expect(
      suiteDeletedServerNames({
        environmentTargets: [
          {
            environmentId: "env_1",
            hostName: "Claude",
            serverNames: [],
            deletedServerNames: ["billing"],
            pluginVersionCount: 0,
          },
          {
            environmentId: "env_2",
            hostName: "GPT",
            serverNames: ["search"],
            deletedServerNames: ["billing", "crm"],
            pluginVersionCount: 0,
          },
          {
            environmentId: "env_archived",
            hostName: "Old",
            serverNames: [],
            deletedServerNames: ["ignored"],
            pluginVersionCount: 0,
            unavailable: "archived",
          },
        ],
      }),
    ).toEqual(["billing", "crm"]);
  });

  it("formats single, multiple, and unnamed deleted servers clearly", () => {
    expect(formatDeletedServerSummary(["billing"])).toBe(
      'Server "billing" in this suite\'s server group was deleted.',
    );
    expect(formatDeletedServerSummary(["billing", "crm"])).toBe(
      'Servers "billing" and "crm" in this suite\'s server group were deleted.',
    );
    expect(formatDeletedServerSummary(["[deleted server]"])).toBe(
      "A server in this suite's server group was deleted.",
    );
    expect(formatDeletedServerActionReason(["billing"])).toBe(
      'Server "billing" in this suite\'s server group was deleted. Pick another server or group in suite settings.',
    );
  });

  it("recognizes backend deleted-server launch and validation errors", () => {
    expect(
      isDeletedServerError(
        'Server "billing" in this environment\'s server group was deleted. Pick the servers again before running.',
      ),
    ).toBe(true);
    expect(
      isDeletedServerError(
        'Server "billing" in this server group was deleted. Pick another server or group.',
      ),
    ).toBe(true);
    expect(
      isDeletedServerError(
        "A selected environment server is unavailable. Repair the selection before launching.",
      ),
    ).toBe(true);
    expect(isDeletedServerError("Network timeout")).toBe(false);
  });
});

describe("generationEnvironmentTarget with deleted servers", () => {
  it("reports the deleted server name when all servers in the group were deleted", () => {
    expect(
      generationEnvironmentTarget({
        environmentIds: ["env_1"],
        environmentTargets: [
          {
            environmentId: "env_1",
            hostName: "Claude",
            serverNames: [],
            deletedServerNames: ["billing"],
            pluginVersionCount: 0,
          },
        ],
      }),
    ).toEqual({
      kind: "none",
      reason:
        'Server "billing" in this suite\'s server group was deleted. Pick another server or group in suite settings.',
    });
  });

  it("treats partial groups (one deleted, one live) as non-runnable and names the deleted server", () => {
    expect(
      generationEnvironmentTarget({
        environmentIds: ["env_1"],
        environmentTargets: [
          {
            environmentId: "env_1",
            hostName: "Claude",
            serverNames: ["search"],
            deletedServerNames: ["billing"],
            pluginVersionCount: 0,
          },
        ],
      }),
    ).toEqual({
      kind: "none",
      reason:
        'Server "billing" in this suite\'s server group was deleted. Pick another server or group in suite settings.',
    });
  });

  it("still selects a healthy sibling environment when another environment has a deleted server", () => {
    expect(
      generationEnvironmentTarget({
        environmentIds: ["env_broken", "env_ok"],
        environmentTargets: [
          {
            environmentId: "env_broken",
            hostName: "Claude",
            serverNames: [],
            deletedServerNames: ["billing"],
            pluginVersionCount: 0,
          },
          {
            environmentId: "env_ok",
            hostName: "Claude",
            serverNames: ["search"],
            pluginVersionCount: 0,
          },
        ],
      }),
    ).toEqual({
      kind: "environment",
      environmentId: "env_ok",
    });
  });

  it("refuses an explicitly requested partially deleted environment instead of substituting a healthy sibling", () => {
    expect(
      resolveGenerationEnvironmentRequest(
        {
          environmentIds: ["env_broken", "env_ok"],
          environmentTargets: [
            {
              environmentId: "env_broken",
              name: "Broken Env",
              hostName: "Claude",
              serverNames: ["live-server"],
              deletedServerNames: ["billing"],
              pluginVersionCount: 0,
            },
            {
              environmentId: "env_ok",
              name: "Healthy Env",
              hostName: "Claude",
              serverNames: ["search"],
              pluginVersionCount: 0,
            },
          ],
        },
        "Broken Env",
        undefined,
      ),
    ).toEqual({
      error:
        'Server "billing" in this suite\'s server group was deleted. Pick another server or group in suite settings.',
    });
  });
});
