// Each probe runs the real suite against one in-memory edit. A syntax error,
// test timeout or unrelated failure never counts as detecting a regression.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createVitest } from "vitest/node";
import { normalizePath } from "vite";

const root = fileURLToPath(new URL("../client", import.meta.url));
const source = normalizePath(root + "/src/lib/billing-entitlements.ts");
const suite = "src/lib/__tests__/billing-entitlements.property.test.ts";
const gate = "closes only on a refusal";
const probes = [
  [
    "ignore a refusal",
    "return decision.canAccess === false;",
    "return false;",
    gate,
  ],
  [
    "enforce a disabled gate",
    'premiumness.enforcementState !== "disabled"',
    "true",
    gate,
  ],
  ["ignore the project", "hasProject && projectPremiumness", "false", gate],
  [
    "show a renewal notice during a trial",
    'billingStatus.source !== "trial"',
    "true",
    "shows renewal and payment notices",
  ],
  [
    "round discounts down",
    "Math.round(((monthly",
    "Math.floor(((monthly",
    "advertises the discount",
  ],
];

async function run(probe) {
  let applied = false;
  const runner = await createVitest(
    "test",
    {
      root,
      config: root + "/vitest.node.config.ts",
      watch: false,
      reporters: [{}],
    },
    {
      plugins: [
        {
          name: "probe-billing",
          enforce: "pre",
          transform(code, id) {
            if (!probe || id !== source) return;
            const [, from, to] = probe;
            assert.equal(
              code.split(from).length,
              2,
              `Expected a unique match for ${from}`,
            );
            applied = true;
            return code.replace(from, to);
          },
        },
      ],
    },
  );
  try {
    const { testModules, unhandledErrors } = await runner.start([suite]);
    assert.deepEqual(unhandledErrors, []);
    assert.equal(testModules.length, 1);
    const [file] = testModules;
    assert.deepEqual(file.errors(), []);
    const tests = [...file.children.allTests()];
    assert.ok(
      tests.length &&
        tests.every((t) => ["passed", "failed"].includes(t.result().state)),
    );
    const failures = tests.filter((t) => t.result().state === "failed");
    if (!probe) {
      assert.equal(
        failures.length,
        0,
        "The unmodified billing suite must pass first",
      );
      return;
    }
    assert.ok(applied, "The mutation did not run");
    if (!failures.length) throw new Error(`Survived: ${probe[0]}`);
    for (const test of failures) {
      assert.ok(test.name.startsWith(probe[3]), test.fullName);
      assert.ok(test.result().errors.length);
      for (const error of test.result().errors) {
        assert.match(error.name, /^(PropertyFailure|AssertionError)$/);
        assert.doesNotMatch(error.message, /^Broke: threw /);
      }
    }
    console.log(`Caught "${probe[0]}" in "${failures[0].name}"`);
  } finally {
    await runner.close();
  }
}

await run();
for (const probe of probes) {
  const status = process.exitCode;
  await run(probe);
  // Vitest sets the exit code for the expected failing assertion.
  process.exitCode = status;
}
console.log(`Caught ${probes.length}/${probes.length} billing mutations`);
