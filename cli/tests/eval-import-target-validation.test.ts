/**
 * Live validation of the servers a suite file TARGETS, independent of whether
 * any case makes a deterministic tool call.
 *
 * A prompt-only suite naming a server the project lacks used to validate clean,
 * because the check returned before resolving targets when there was nothing
 * deterministic to look up. These tests pin the target check on its own: a
 * missing or disabled server is a finding, a failed lookup is a command error,
 * and none of it costs a tool listing.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { main } from "../src/index.js";
import {
  captureProcessOutput,
  runArgv,
  startFixture,
  telemetryDisabled,
  validateArgv,
  withSuiteFile,
  type ValidateEnvelope,
} from "./support/eval-import-fixture.js";

function promptOnly(targetBlock: string): string {
  return `schemaVersion: "1"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_billing
  name: Billing smoke
target:
${targetBlock}defaults:
  model: anthropic/claude-sonnet-4-6
  repetitions: 1
  passThreshold: 0.8
  validity: {}
cases:
  - id: c_refund
    title: Refunds a duplicate charge
    steps:
      - id: step-1
        kind: prompt
        prompt: Refund the duplicate charge on invoice 4471.
`;
}

const SERVERS_BILLING = "  servers:\n    - name: billing\n";
const SERVERS_GHOST = "  servers:\n    - name: ghost\n";

/** `billing` resolves; `ghost` does not, and a deterministic call names it. */
const MIXED_WITH_UNKNOWN_SERVER = `schemaVersion: "1"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_billing
  name: Billing smoke
target:
  servers:
    - name: billing
    - name: ghost
defaults:
  model: anthropic/claude-sonnet-4-6
  repetitions: 1
  passThreshold: 0.8
  validity: {}
cases:
  - id: c_render
    title: Renders the refund widget
    steps:
      - id: step-1
        kind: toolCall
        serverName: billing
        toolName: render_refund
        arguments: {}
  - id: c_ghost
    title: Calls a tool on a server the project lacks
    steps:
      - id: step-1
        kind: toolCall
        serverName: ghost
        toolName: haunt
        arguments: {}
`;

async function validate(
  baseUrl: string,
  contents: string
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return withSuiteFile(contents, async (file) => {
    const run = await captureProcessOutput(() =>
      main(
        validateArgv(
          file,
          "--project",
          "Alpha",
          "--api-key",
          "sk_test",
          "--api-url",
          baseUrl
        ),
        { telemetry: telemetryDisabled }
      )
    );
    return {
      exitCode: run.result.exitCode,
      stdout: run.stdout,
      stderr: run.stderr,
    };
  });
}

describe("eval validate --project checks the targeted servers", () => {
  test("a prompt-only suite on an existing server is valid without listing tools", async () => {
    const fixture = await startFixture();
    try {
      const run = await validate(fixture.baseUrl, promptOnly(SERVERS_BILLING));
      assert.equal(run.exitCode, 0, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.equal(envelope.valid, true);
      assert.deepEqual(envelope.projectValidation?.targets, [
        "the file's target.servers",
      ]);
      assert.deepEqual(envelope.projectValidation?.findings, []);
      assert.ok(
        fixture.requests.includes("GET /api/v1/projects/proj-alpha/servers")
      );
      assert.deepEqual(fixture.toolListings, []);
    } finally {
      await fixture.close();
    }
  });

  test("a prompt-only suite naming a missing server is invalid", async () => {
    const fixture = await startFixture();
    try {
      const run = await validate(fixture.baseUrl, promptOnly(SERVERS_GHOST));
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.equal(envelope.valid, false);
      assert.equal(envelope.projectValidation?.valid, false);
      assert.deepEqual(envelope.projectValidation?.findings, [
        {
          code: "SERVER_UNRESOLVED",
          path: ["target", "servers", 0],
          pointer: "target.servers[0]",
          server: "ghost",
          targetLabel: "the file's target.servers",
          message:
            'Server "ghost" in the file\'s target.servers is not a server in this project.',
        },
      ]);
      assert.deepEqual(fixture.toolListings, []);
    } finally {
      await fixture.close();
    }
  });

  test("a prompt-only suite on a disabled server is invalid", async () => {
    const fixture = await startFixture({ disabledServers: ["billing"] });
    try {
      const run = await validate(fixture.baseUrl, promptOnly(SERVERS_BILLING));
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.equal(envelope.valid, false);
      const [found] = envelope.projectValidation!.findings;
      assert.equal(envelope.projectValidation!.findings.length, 1);
      assert.equal(found.code, "SERVER_DISABLED");
      assert.equal(found.server, "billing");
      assert.equal(found.serverId, "srv_billing");
      assert.equal(found.pointer, "target.servers[0]");
      assert.deepEqual(fixture.toolListings, []);
    } finally {
      await fixture.close();
    }
  });

  test("a server named by name and by id is one disabled finding at its first entry", async () => {
    const fixture = await startFixture({ disabledServers: ["billing"] });
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly(
          "  servers:\n    - name: billing\n    - id: srv_billing\n      name: Billing\n"
        )
      );
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.deepEqual(
        envelope.projectValidation!.findings.map((found) => [
          found.code,
          found.pointer,
        ]),
        [["SERVER_DISABLED", "target.servers[0]"]]
      );
    } finally {
      await fixture.close();
    }
  });

  test("a missing server listed twice is one finding at its first entry", async () => {
    const fixture = await startFixture();
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly("  servers:\n    - name: ghost\n    - name: ghost\n")
      );
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.deepEqual(
        envelope.projectValidation!.findings.map((found) => [
          found.code,
          found.pointer,
        ]),
        [["SERVER_UNRESOLVED", "target.servers[0]"]]
      );
    } finally {
      await fixture.close();
    }
  });

  test("a disabled server a file host declares keeps its file location", async () => {
    const fixture = await startFixture({ disabledServers: ["billing"] });
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly(
          SERVERS_BILLING +
            "  hosts:\n    - name: Claude Desktop\n      servers:\n        - name: billing\n"
        )
      );
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.deepEqual(
        envelope.projectValidation!.findings.map((found) => [
          found.code,
          found.pointer,
        ]),
        [["SERVER_DISABLED", "target.hosts[0].servers[0]"]]
      );
    } finally {
      await fixture.close();
    }
  });

  test("several file hosts share one read of the project's servers", async () => {
    const fixture = await startFixture();
    try {
      const host = (name: string) =>
        `    - name: ${name}\n      servers:\n        - name: billing\n`;
      const run = await validate(
        fixture.baseUrl,
        promptOnly(
          SERVERS_BILLING +
            "  hosts:\n" +
            host("Claude Desktop") +
            host("Cursor") +
            host("Codex")
        )
      );
      assert.equal(run.exitCode, 0, run.stderr);
      assert.equal(
        fixture.requests.filter(
          (request) => request === "GET /api/v1/projects/proj-alpha/servers"
        ).length,
        1
      );
    } finally {
      await fixture.close();
    }
  });

  test("a host pin is matched by id, never by a server whose name equals it", async () => {
    const fixture = await startFixture({
      servers: [
        { id: "srv_billing", name: "billing" },
        { id: "srv_other", name: "srv_retired" },
      ],
      hosts: { "Claude Desktop": ["retired"] },
    });
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly(SERVERS_BILLING + "  hosts:\n    - name: Claude Desktop\n")
      );
      assert.notEqual(run.exitCode, 0);
      assert.doesNotMatch(run.stdout, /"valid": ?true/);
      assert.match(
        run.stdout + run.stderr,
        /pins server\(s\) srv_retired that this project no longer has/
      );
    } finally {
      await fixture.close();
    }
  });

  test("a file server's id is matched by id, never by a server with that name", async () => {
    for (const [target, pointer] of [
      [
        "  servers:\n    - id: srv_retired\n      name: billing\n",
        "target.servers[0]",
      ],
      [
        SERVERS_BILLING +
          "  hosts:\n    - name: Claude Desktop\n      servers:\n" +
          "        - id: srv_retired\n          name: billing\n",
        "target.hosts[0].servers[0]",
      ],
    ] as const) {
      const fixture = await startFixture({
        servers: [
          { id: "srv_billing", name: "billing" },
          { id: "srv_other", name: "srv_retired" },
        ],
      });
      try {
        const run = await validate(fixture.baseUrl, promptOnly(target));
        assert.equal(run.exitCode, 1, run.stderr);
        const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
        assert.deepEqual(
          envelope.projectValidation!.findings.map((found) => [
            found.code,
            found.server,
            found.pointer,
          ]),
          [["SERVER_UNRESOLVED", "srv_retired", pointer]]
        );
      } finally {
        await fixture.close();
      }
    }
  });

  test("a blank server name in the file is reported where it was written", async () => {
    const fixture = await startFixture();
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly('  servers:\n    - name: billing\n    - name: " "\n')
      );
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      const [found, ...rest] = envelope.projectValidation!.findings;
      assert.equal(rest.length, 0);
      assert.equal(found.code, "SERVER_UNRESOLVED");
      assert.equal(found.pointer, "target.servers[1]");
      assert.match(String(found.message), /has a blank name/);
    } finally {
      await fixture.close();
    }
  });

  test("an environment's host-config servers an eval launch skips are not checked", async () => {
    const fixture = await startFixture({
      servers: [
        { id: "srv_billing", name: "billing" },
        { id: "srv_legacy", name: "legacy" },
      ],
      environments: { prod: ["billing"] },
      environmentHostDefaults: { prod: ["legacy"] },
      disabledServers: ["legacy"],
    });
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly(`${SERVERS_BILLING}  environment: prod\n`)
      );
      assert.equal(run.exitCode, 0, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.deepEqual(envelope.projectValidation?.targets, [
        "environment prod",
      ]);
      assert.deepEqual(envelope.projectValidation?.findings, []);
    } finally {
      await fixture.close();
    }
  });

  test("a host-config server deleted and re-added is skipped like any host default", async () => {
    // The resolve's `selectedServerIds` still carries the deleted server's id,
    // while its healed `servers` carry the replacement's. The eval launch
    // connects only the plugin server.
    const fixture = await startFixture({
      servers: [
        { id: "srv_plugin", name: "plugin" },
        { id: "srv_legacy", name: "legacy" },
      ],
      environments: { prod: ["plugin"] },
      environmentHostDefaults: { prod: ["legacy"] },
      storedServerIds: { legacy: "srv_legacy_deleted" },
      disabledServers: ["legacy"],
    });
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly("  environment: prod\n")
      );
      assert.equal(run.exitCode, 0, run.stdout + run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.deepEqual(envelope.projectValidation?.findings, []);
    } finally {
      await fixture.close();
    }
  });

  test("a disabled server in an environment's resolved set is reported", async () => {
    const fixture = await startFixture({
      environments: { prod: ["billing"] },
      disabledServers: ["billing"],
    });
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly(`${SERVERS_BILLING}  environment: prod\n`)
      );
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      const findings = envelope.projectValidation!.findings;
      assert.deepEqual(
        findings.map((found) => [found.code, found.targetLabel]),
        [["SERVER_DISABLED", "environment prod"]]
      );
    } finally {
      await fixture.close();
    }
  });

  test("a call on an unknown server is reported as the server, not as 'not part of the target'", async () => {
    const fixture = await startFixture();
    try {
      const run = await validate(fixture.baseUrl, MIXED_WITH_UNKNOWN_SERVER);
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      const findings = envelope.projectValidation!.findings;
      assert.deepEqual(
        findings.map((found) => [found.code, found.pointer]),
        [["SERVER_UNRESOLVED", "target.servers[1]"]]
      );
      assert.doesNotMatch(run.stdout, /not part of/);
      // The resolvable server's call was still checked.
      assert.deepEqual(fixture.toolListings, ["srv_billing"]);
    } finally {
      await fixture.close();
    }
  });

  test("each file host is its own target, and only the broken one is reported", async () => {
    const fixture = await startFixture();
    try {
      const run = await validate(
        fixture.baseUrl,
        promptOnly(
          SERVERS_BILLING +
            "  hosts:\n" +
            "    - name: Claude Desktop\n      servers:\n        - name: billing\n" +
            "    - name: Cursor\n      servers:\n        - name: ghost\n"
        )
      );
      assert.equal(run.exitCode, 1, run.stderr);
      const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
      assert.ok(envelope.projectValidation, run.stdout);
      assert.deepEqual(envelope.projectValidation.targets, [
        "host Claude Desktop",
        "host Cursor",
      ]);
      const findings = envelope.projectValidation!.findings;
      assert.deepEqual(
        findings.map((found) => [found.code, found.pointer, found.targetLabel]),
        [["SERVER_UNRESOLVED", "target.hosts[1].servers[0]", "host Cursor"]]
      );
    } finally {
      await fixture.close();
    }
  });

  test("a failed server lookup is a command error, never a verdict", async () => {
    const fixture = await startFixture({ serversListStatus: 503 });
    try {
      const run = await validate(fixture.baseUrl, promptOnly(SERVERS_BILLING));
      assert.notEqual(run.exitCode, 0);
      assert.doesNotMatch(run.stdout, /"valid"/);
      assert.deepEqual(fixture.toolListings, []);
    } finally {
      await fixture.close();
    }
  });

  test("without --project a missing server reaches no network and stays valid", async () => {
    const fixture = await startFixture();
    try {
      await withSuiteFile(promptOnly(SERVERS_GHOST), async (file) => {
        const run = await captureProcessOutput(() =>
          main(validateArgv(file), { telemetry: telemetryDisabled })
        );
        assert.equal(run.result.exitCode, 0, run.stderr);
        const envelope = JSON.parse(run.stdout) as ValidateEnvelope;
        assert.equal(envelope.valid, true);
        assert.equal(envelope.projectValidation, undefined);
        assert.deepEqual(fixture.requests, []);
      });
    } finally {
      await fixture.close();
    }
  });
});

describe("eval run --file refuses a broken target before it writes", () => {
  for (const [name, contents, options] of [
    ["missing", promptOnly(SERVERS_GHOST), {}],
    ["disabled", promptOnly(SERVERS_BILLING), { disabledServers: ["billing"] }],
  ] as const) {
    test(`a prompt-only suite on a ${name} server`, async () => {
      const fixture = await startFixture(options);
      try {
        await withSuiteFile(contents, async (file) => {
          const run = await captureProcessOutput(() =>
            main(runArgv(fixture.baseUrl, file), {
              telemetry: telemetryDisabled,
            })
          );
          assert.equal(run.result.exitCode, 2, run.stdout);
          assert.match(run.stdout + run.stderr, /IMPORT_TARGET_UNRESOLVED/);
          assert.deepEqual(fixture.fromFileBodies, []);
          assert.deepEqual(fixture.batchBodies, []);
          assert.deepEqual(fixture.runBodies, []);
          assert.deepEqual(fixture.toolListings, []);
        });
      } finally {
        await fixture.close();
      }
    });
  }
});

test("eval run --file refuses a blank --server before it writes", async () => {
  const fixture = await startFixture();
  try {
    await withSuiteFile(promptOnly(SERVERS_BILLING), async (file) => {
      const run = await captureProcessOutput(() =>
        main(
          runArgv(fixture.baseUrl, file, "--server", "billing", "--server", " "),
          { telemetry: telemetryDisabled }
        )
      );
      assert.equal(run.result.exitCode, 2, run.stdout);
      assert.match(run.stdout + run.stderr, /has a blank name/);
      assert.deepEqual(fixture.fromFileBodies, []);
      assert.deepEqual(fixture.runBodies, []);
    });
  } finally {
    await fixture.close();
  }
});

describe("eval run --file --host checks the target the launch selects", () => {
  // Host "Claude Desktop" is reached through the suite's attached environment
  // `prod`, so the launch runs `prod`, never the host's own config.
  const hostThroughEnvironment = {
    servers: [
      { id: "srv_billing", name: "billing" },
      { id: "srv_legacy", name: "legacy" },
    ],
    hosts: { "Claude Desktop": ["legacy"] },
    environments: { prod: ["billing"] },
    suiteEnvironments: { prod: "Claude Desktop" },
  };

  test("a disabled server on the host's own config does not refuse the run", async () => {
    const fixture = await startFixture({
      ...hostThroughEnvironment,
      disabledServers: ["legacy"],
    });
    try {
      await withSuiteFile(promptOnly(SERVERS_BILLING), async (file) => {
        const run = await captureProcessOutput(() =>
          main(runArgv(fixture.baseUrl, file, "--host", "Claude Desktop"), {
            telemetry: telemetryDisabled,
          })
        );
        assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
        assert.equal(fixture.runBodies.length, 1);
        assert.equal(
          (fixture.runBodies[0] as { environmentId?: string }).environmentId,
          "env_0"
        );
      });
    } finally {
      await fixture.close();
    }
  });

  test("a disabled server in the selected environment refuses before any write", async () => {
    const fixture = await startFixture({
      ...hostThroughEnvironment,
      disabledServers: ["billing"],
    });
    try {
      await withSuiteFile(promptOnly(SERVERS_BILLING), async (file) => {
        const run = await captureProcessOutput(() =>
          main(runArgv(fixture.baseUrl, file, "--host", "Claude Desktop"), {
            telemetry: telemetryDisabled,
          })
        );
        assert.equal(run.result.exitCode, 2, run.stdout);
        assert.match(
          run.stdout + run.stderr,
          /in environment prod is disabled/
        );
        assert.deepEqual(fixture.fromFileBodies, []);
        assert.deepEqual(fixture.runBodies, []);
      });
    } finally {
      await fixture.close();
    }
  });

  test("a first run checks the default client against the file's servers", async () => {
    // No suite yet: the sync creates one whose environment `prod` runs the
    // file's servers on the default client "MCPJam".
    const fixture = await startFixture({
      hosts: { MCPJam: [] },
      environments: { prod: ["billing"] },
      suiteEnvironments: { prod: "MCPJam" },
      suiteListing: [],
    });
    try {
      await withSuiteFile(promptOnly(SERVERS_BILLING), async (file) => {
        const run = await captureProcessOutput(() =>
          main(runArgv(fixture.baseUrl, file, "--host", "MCPJam"), {
            telemetry: telemetryDisabled,
          })
        );
        assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
        assert.equal(fixture.runBodies.length, 1);
      });
    } finally {
      await fixture.close();
    }
  });

  test("an environment is checked against the server group the sync moves it to", async () => {
    // `prod` is attached on the disabled `billing`; the file now names the
    // enabled `billing_v2`, which the sync makes `prod`'s group.
    const fixture = await startFixture({
      servers: [
        { id: "srv_billing", name: "billing" },
        { id: "srv_billing_v2", name: "billing_v2" },
      ],
      disabledServers: ["billing"],
      hosts: { "Claude Desktop": [] },
      environments: { prod: ["billing"] },
      groupedEnvironments: ["prod"],
      suiteEnvironments: { prod: "Claude Desktop" },
    });
    try {
      await withSuiteFile(
        promptOnly("  servers:\n    - name: billing_v2\n"),
        async (file) => {
          const run = await captureProcessOutput(() =>
            main(runArgv(fixture.baseUrl, file, "--host", "Claude Desktop"), {
              telemetry: telemetryDisabled,
            })
          );
          assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
          assert.equal(fixture.runBodies.length, 1);
        }
      );
    } finally {
      await fixture.close();
    }
  });

  test("a suite deleted after the listing does not block a renamed file's run", async () => {
    const fixture = await startFixture({
      ...hostThroughEnvironment,
      suiteListing: [
        { id: "suite-file-1", name: "Old billing name" },
        { id: "suite-gone", name: "Unrelated" },
      ],
    });
    try {
      await withSuiteFile(promptOnly(SERVERS_BILLING), async (file) => {
        const run = await captureProcessOutput(() =>
          main(runArgv(fixture.baseUrl, file, "--host", "Claude Desktop"), {
            telemetry: telemetryDisabled,
          })
        );
        assert.equal(run.result.exitCode, 0, run.stdout + run.stderr);
        assert.ok(
          fixture.requests.includes(
            "GET /api/v1/projects/proj-alpha/eval-suites/suite-gone"
          )
        );
        assert.equal(fixture.runBodies.length, 1);
      });
    } finally {
      await fixture.close();
    }
  });
});
