import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const workflow = parse(
  readFileSync(
    new URL("../../../.github/workflows/release.yml", import.meta.url),
    "utf8"
  )
);

test("shipped verifies the published Inspector versioned artifacts", () => {
  const shipped = workflow.jobs.shipped;
  assert.ok(shipped.needs.includes("publish-packages"));
  assert.ok(shipped.needs.includes("docker-publish"));

  const shippedGate = shipped.steps.find(
    ({ name }) => name === "Require that this run shipped"
  );
  assert.ok(shippedGate);
  assert.match(
    shippedGate.run,
    /PUBLISH_INSPECTOR.*DOCKER_PUBLISHED/s
  );

  const verifyStep = shipped.steps.find(
    ({ name }) => name === "Verify published Inspector artifacts"
  );
  assert.ok(verifyStep);
  assert.match(verifyStep.if, /publish_inspector/);
  assert.match(verifyStep.if, /publish-packages\.result == 'success'/);
  assert.match(verifyStep.if, /docker-publish\.result == 'success'/);
  assert.equal(
    verifyStep.env.INSPECTOR_VERSION,
    "${{ needs.preflight.outputs.inspector_version }}"
  );
  assert.match(
    verifyStep.run,
    /npm install[^\n]*@mcpjam\/inspector@\$INSPECTOR_VERSION/
  );
  assert.match(
    verifyStep.run,
    /docker pull "mcpjam\/mcp-inspector:v\$INSPECTOR_VERSION"/
  );
  assert.doesNotMatch(verifyStep.run, /:latest/);
});
