import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerGoalsCommands } from "../src/commands/goals.js";
import { registerSwarmAuthoringCommands } from "../src/commands/swarms.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";

/**
 * The renamed flags on `cloud goals` and `cloud swarms`, pinned at the WIRE.
 *
 * Every one of these takes two spellings, and the operations they call renamed
 * their input fields underneath. That combination has one failure mode and it
 * is silent: a mapper that still forwards the old key hands the operation a
 * property it does not declare, the conditional spread means TypeScript runs
 * no excess-property check, and the CLI calls `execute` directly so Zod never
 * sees it either. The flag parses, nothing is refused, and the value is
 * dropped on the floor.
 *
 * So these assert what reached the REQUEST BODY, not that the command exited
 * zero — the only check that can tell "forwarded" from "accepted and
 * discarded" apart.
 */

function buildProgram(): Command {
  const program = new Command()
    .name("mcpjam")
    .exitOverride()
    .configureOutput({ writeErr: () => {}, writeOut: () => {} });
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  const goals = registerGoalsCommands(cloud);
  registerSwarmAuthoringCommands(cloud, goals);
  return program;
}

const PROJECT_PAGE = {
  items: [
    {
      id: "project-1",
      name: "New",
      description: null,
      icon: null,
      organizationId: "org-a",
      visibility: null,
      createdAt: 1,
      updatedAt: 2,
    },
  ],
};

/** Capture every request, answering the project read and then anything else. */
function captureRequests(): { url: string; init?: RequestInit }[] {
  const requests: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = String(target);
    requests.push({ url, init });
    if (/\/projects(\?|$)/.test(url)) return Response.json(PROJECT_PAGE);
    if (/\/hosts(\?|$)/.test(url)) {
      return Response.json({ items: [{ id: "h", name: "Client" }] });
    }
    if (url.endsWith("/swarm-runs")) return Response.json({ swarmRunId: "s" });
    if (url.endsWith("/ensure-adhoc")) {
      const { modelId } = JSON.parse(String(init?.body));
      return Response.json({ environment: { id: "env-" + modelId } });
    }
    return Response.json({ id: "x", projectId: "project-1" }, { status: 200 });
  }) as typeof fetch;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  return requests;
}

const realFetch = globalThis.fetch;
const realWrite = process.stdout.write;
afterEach(() => {
  globalThis.fetch = realFetch;
  process.stdout.write = realWrite;
});

test("goal creation and both launch commands send ordered IDs, not compose fields", async () => {
  for (const args of [
    ["goals", "create", "--goal", "Find", "--persona", "p", "--iterations", "1", "--max-turns", "3"],
    ["goals", "run", "--goal-id", "g"],
    ["swarms", "run", "--goal", "g"],
  ]) {
    const requests = captureRequests();
    await buildProgram().parseAsync([
      "cloud", ...args, "--api-key", "sk_test", "--idempotency-key", "retry",
      "--compose-client", "Client", "--compose-server-group", "group",
      "--compose-model", "b", "--compose-model", "a",
    ], { from: "user" });
    const cells = requests.filter((r) => r.url.endsWith("/ensure-adhoc"));
    assert.deepEqual(cells.map((r) => JSON.parse(String(r.init?.body))), [
      { hostId: "h", serverAttachmentId: "group", validateSwarmModel: true, modelId: "b" },
      { hostId: "h", serverAttachmentId: "group", validateSwarmModel: true, modelId: "a" },
    ]);
    const last = requests.at(-1)!;
    const body = JSON.parse(String(last.init?.body));
    assert.deepEqual(body.environmentIds, ["env-b", "env-a"]);
    assert.equal(body.compose, undefined);
    assert.equal(new Headers(last.init?.headers).get("idempotency-key"), "retry");
  }
});

test("goal composition rejects ambiguous inputs before any writes", async () => {
  for (const [flags, message] of [
    [["--compose-server", "tools"], /need --compose-client/],
    [["--compose-client", "Client"], /add --compose-server/],
    [["--compose-client", "Client", "--compose-server", "tools", "--compose-server-group", "g"], /both pin/],
    [["--compose-client", "Client", "--compose-server", "tools", "--environment", "e"], /either --environment/],
  ] as const) {
    const requests = captureRequests();
    await assert.rejects(
      buildProgram().parseAsync(
        ["cloud", "goals", "run", "--goal-id", "g", "--api-key", "sk_test", ...flags],
        { from: "user" }
      ),
      message
    );
    assert.ok(requests.every((request) => request.init?.method !== "POST"));
  }
});

test("goals run forwards the batch id under BOTH flag spellings", async () => {
  // `launch_goal_run` renamed its input from `waveId` to `swarmRunId`. A
  // mapper still sending `waveId` would launch a run with no batch id, and
  // sibling runs of one co-launched batch would stop being linkable.
  for (const [flag, value] of [
    ["--swarm-run", "sr_1"],
    ["--wave", "sr_2"],
  ]) {
    const requests = captureRequests();
    await buildProgram().parseAsync(
      [
        "cloud",
        "goals",
        "run",
        "--goal-id",
        "goal-1",
        flag,
        value,
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    );
    const launch = requests.find((r) => r.url.includes("/runs"));
    assert.ok(launch, `${flag}: expected a launch request`);
    assert.deepEqual(JSON.parse(String(launch.init?.body)), {
      swarmRunId: value,
    });
  }
});

test("goals run forwards --expected-sponsored, including 0, into the launch body", async () => {
  for (const value of ["0", "12"]) {
    const requests = captureRequests();
    await buildProgram().parseAsync(
      [
        "cloud",
        "goals",
        "run",
        "--goal-id",
        "goal-1",
        "--expected-sponsored",
        value,
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    );
    const launch = requests.find((r) => r.url.includes("/runs"));
    assert.ok(launch, "expected a launch request");
    assert.deepEqual(JSON.parse(String(launch.init?.body)), {
      expectedSponsored: Number(value),
    });
  }
});

test("goals run refuses a malformed --expected-sponsored before launching", async () => {
  for (const value of ["-1", "2.5", "many", "", "  ", "0x5", "1e1"]) {
    const requests = captureRequests();
    await assert.rejects(
      buildProgram().parseAsync(
        [
          "cloud",
          "goals",
          "run",
          "--goal-id",
          "goal-1",
          "--expected-sponsored",
          value,
          "--api-key",
          "sk_test",
        ],
        { from: "user" }
      ),
      /expected-sponsored/
    );
    assert.equal(requests.filter((r) => r.url.includes("/runs")).length, 0);
  }
});

test("goals run refuses both batch-id spellings rather than picking one", async () => {
  const requests = captureRequests();
  await assert.rejects(
    buildProgram().parseAsync(
      [
        "cloud",
        "goals",
        "run",
        "--goal-id",
        "goal-1",
        "--swarm-run",
        "sr_1",
        "--wave",
        "sr_2",
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    ),
    (error: unknown) => {
      assert.match(String((error as Error).message), /not both/);
      return true;
    }
  );
  assert.equal(
    requests.filter((r) => r.url.includes("/runs")).length,
    0,
    "refused before any launch"
  );
});

test("swarms update forwards iterations under BOTH flag spellings", async () => {
  // `addConfigOptions` registers `--iterations` on this command, so a mapper
  // reading only `--sessions-per-target` accepts the canonical flag and
  // changes nothing — the caller is told their edit landed when it did not.
  for (const [flag, value] of [
    ["--iterations", "4"],
    ["--sessions-per-target", "5"],
  ]) {
    const requests = captureRequests();
    await buildProgram().parseAsync(
      [
        "cloud",
        "swarms",
        "update",
        "--swarm",
        "swarm-1",
        flag,
        value,
        "--max-turns",
        "12",
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    );
    const patch = requests.find((r) => r.init?.method === "PATCH");
    assert.ok(patch, `${flag}: expected a PATCH`);
    assert.deepEqual(JSON.parse(String(patch.init?.body)), {
      iterations: Number(value),
      maxTurns: 12,
    });
  }
});

test("swarms update refuses both iteration spellings", async () => {
  const requests = captureRequests();
  await assert.rejects(
    buildProgram().parseAsync(
      [
        "cloud",
        "swarms",
        "update",
        "--swarm",
        "swarm-1",
        "--iterations",
        "7",
        "--sessions-per-target",
        "9",
        "--max-turns",
        "12",
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    ),
    (error: unknown) => {
      assert.match(String((error as Error).message), /not both/);
      return true;
    }
  );
  assert.equal(
    requests.filter((r) => r.init?.method === "PATCH").length,
    0,
    "refused before any write"
  );
});

test("goals create forwards the lineage flags", async () => {
  const requests = captureRequests();
  await buildProgram().parseAsync(
    [
      "cloud",
      "goals",
      "create",
      "--goal",
      "Delete the note named Q3",
      "--persona",
      "persona-1",
      "--environment",
      "env-1",
      "--iterations",
      "1",
      "--max-turns",
      "6",
      "--judge-note",
      "A plain refusal passes.",
      "--source",
      "https://docs.example.com/a",
      "--source",
      "https://docs.example.com/b",
      "--possible-gap",
      "--api-key",
      "sk_test",
    ],
    { from: "user" }
  );
  const create = requests.find((r) => r.init?.method === "POST");
  assert.ok(create, "expected a create request");
  assert.deepEqual(JSON.parse(String(create.init?.body)), {
    goal: "Delete the note named Q3",
    personaId: "persona-1",
    environmentIds: ["env-1"],
    iterations: 1,
    maxTurns: 6,
    judgeNote: "A plain refusal passes.",
    sources: [
      { url: "https://docs.example.com/a" },
      { url: "https://docs.example.com/b" },
    ],
    possibleGap: true,
  });
});

test("goals update sends null for each clear flag and refuses set-and-clear", async () => {
  const requests = captureRequests();
  await buildProgram().parseAsync(
    [
      "cloud",
      "goals",
      "update",
      "--goal-id",
      "goal-1",
      "--clear-judge-note",
      "--clear-sources",
      "--possible-gap",
      "false",
      "--api-key",
      "sk_test",
    ],
    { from: "user" }
  );
  const patch = requests.find((r) => r.init?.method === "PATCH");
  assert.ok(patch, "expected a PATCH");
  assert.deepEqual(JSON.parse(String(patch.init?.body)), {
    judgeNote: null,
    sources: null,
    possibleGap: false,
  });

  const refused = captureRequests();
  await assert.rejects(
    buildProgram().parseAsync(
      [
        "cloud",
        "goals",
        "update",
        "--goal-id",
        "goal-1",
        "--judge-note",
        "x",
        "--clear-judge-note",
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    ),
    /cannot be used together/
  );
  assert.equal(refused.filter((r) => r.init?.method === "PATCH").length, 0);
});

test("goals and swarms CLI enforce 1-5 iterations, 1-20 max-turns, 1-10 environments, and USAGE_ERROR exit 2", async () => {
  const cases: Array<{ args: string[]; pattern: RegExp }> = [
    {
      args: [
        "cloud",
        "goals",
        "create",
        "--goal",
        "buy",
        "--persona",
        "p1",
        "--iterations",
        "1",
        "--max-turns",
        "8",
        "--api-key",
        "sk_test",
      ],
      pattern:
        /Provide at least one --environment <id> or --compose-client with --compose-server\./,
    },
    {
      args: [
        "cloud",
        "goals",
        "create",
        "--goal",
        "buy",
        "--persona",
        "p1",
        "--environment",
        "e1",
        "--iterations",
        "6",
        "--max-turns",
        "8",
        "--api-key",
        "sk_test",
      ],
      pattern: /--iterations must be at most 5/,
    },
    {
      args: [
        "cloud",
        "goals",
        "create",
        "--goal",
        "buy",
        "--persona",
        "p1",
        "--environment",
        "e1",
        "--sessions-per-target",
        "6",
        "--max-turns",
        "8",
        "--api-key",
        "sk_test",
      ],
      pattern: /--sessions-per-target must be at most 5/,
    },
    {
      args: [
        "cloud",
        "goals",
        "create",
        "--goal",
        "buy",
        "--persona",
        "p1",
        "--environment",
        "e1",
        "--iterations",
        "5",
        "--max-turns",
        "21",
        "--api-key",
        "sk_test",
      ],
      pattern: /--max-turns must be at most 20/,
    },
    {
      args: [
        "cloud",
        "goals",
        "update",
        "--goal-id",
        "g1",
        "--clear-environments",
        "--environment",
        "e1",
        "--api-key",
        "sk_test",
      ],
      pattern: /--clear-environments and --environment cannot be used together/,
    },
    {
      args: [
        "cloud",
        "swarms",
        "update",
        "--swarm",
        "s1",
        "--iterations",
        "5",
        "--max-turns",
        "21",
        "--api-key",
        "sk_test",
      ],
      pattern: /--max-turns must be at most 20/,
    },
  ];

  for (const { args, pattern } of cases) {
    const requests = captureRequests();
    await assert.rejects(
      buildProgram().parseAsync(args, { from: "user" }),
      (error: unknown) => {
        const err = error as Error & { code?: string; exitCode?: number };
        assert.match(err.message, pattern);
        assert.equal(err.code, "USAGE_ERROR");
        assert.equal(err.exitCode, 2);
        return true;
      }
    );
    assert.equal(
      requests.filter(
        (r) => r.init?.method === "POST" || r.init?.method === "PATCH"
      ).length,
      0
    );
  }
});

test("goals create target combinations: compose only, environments only, neither, and both", async () => {
  // 1. Compose only
  {
    const requests = captureRequests();
    await buildProgram().parseAsync(
      [
        "cloud",
        "goals",
        "create",
        "--goal",
        "buy",
        "--persona",
        "p1",
        "--iterations",
        "2",
        "--max-turns",
        "8",
        "--compose-client",
        "Client",
        "--compose-server-group",
        "group",
        "--compose-model",
        "m1",
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    );
    const create = requests.find((r) => r.url.endsWith("/goals"));
    assert.ok(create, "compose-only should POST /goals");
    assert.deepEqual(JSON.parse(String(create.init?.body)).environmentIds, [
      "env-m1",
    ]);
  }

  // 2. Environments only
  {
    const requests = captureRequests();
    await buildProgram().parseAsync(
      [
        "cloud",
        "goals",
        "create",
        "--goal",
        "buy",
        "--persona",
        "p1",
        "--iterations",
        "2",
        "--max-turns",
        "8",
        "--environment",
        "env-1",
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    );
    const create = requests.find((r) => r.url.endsWith("/goals"));
    assert.ok(create, "environment-only should POST /goals");
    assert.deepEqual(JSON.parse(String(create.init?.body)).environmentIds, [
      "env-1",
    ]);
  }

  // 3. Neither
  {
    const requests = captureRequests();
    await assert.rejects(
      buildProgram().parseAsync(
        [
          "cloud",
          "goals",
          "create",
          "--goal",
          "buy",
          "--persona",
          "p1",
          "--iterations",
          "2",
          "--max-turns",
          "8",
          "--api-key",
          "sk_test",
        ],
        { from: "user" }
      ),
      (error: unknown) => {
        const err = error as Error & { code?: string; exitCode?: number };
        assert.match(
          err.message,
          /Provide at least one --environment <id> or --compose-client with --compose-server\./
        );
        assert.equal(err.code, "USAGE_ERROR");
        assert.equal(err.exitCode, 2);
        return true;
      }
    );
    assert.equal(
      requests.filter((r) => r.init?.method === "POST").length,
      0
    );
  }

  // 4. Both (preserves main behavior)
  {
    const requests = captureRequests();
    await assert.rejects(
      buildProgram().parseAsync(
        [
          "cloud",
          "goals",
          "create",
          "--goal",
          "buy",
          "--persona",
          "p1",
          "--iterations",
          "2",
          "--max-turns",
          "8",
          "--environment",
          "env-1",
          "--compose-client",
          "Client",
          "--compose-server-group",
          "group",
          "--api-key",
          "sk_test",
        ],
        { from: "user" }
      ),
      (error: unknown) => {
        const err = error as Error & { code?: string; exitCode?: number };
        assert.match(
          err.message,
          /Use either --environment or --compose-\* flags, not both\./
        );
        assert.equal(err.code, "USAGE_ERROR");
        assert.equal(err.exitCode, 2);
        return true;
      }
    );
    assert.equal(
      requests.filter((r) => r.init?.method === "POST").length,
      0
    );
  }
});
