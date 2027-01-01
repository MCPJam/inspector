import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import {
  NEW_CHECKS_FLAG_KEY,
  loadNewChecksFlag,
  newChecksEnabled,
  newChecksInput,
  resolveNewChecksFlag,
  setNewChecksFlagForTesting,
  telemetryFlagIdentity,
  type NewChecksFlagClient,
} from "../src/lib/new-checks-flag.js";
import { setTelemetryEnabled } from "../src/lib/telemetry.js";
import { cleanTelemetryEnv, createStatePath } from "./support/telemetry-harness.js";

const INSTALL_ID = "11111111-1111-4111-8111-111111111111";

interface FakePostHog {
  asked: Array<{ key: string; distinctId: string }>;
  closed: () => number;
  createClient: (timeoutMs: number) => NewChecksFlagClient;
}

function fakePostHog(
  answer: () => Promise<boolean | undefined>,
): FakePostHog {
  const asked: FakePostHog["asked"] = [];
  let closed = 0;
  return {
    asked,
    closed: () => closed,
    createClient: () => ({
      isEnabled(key, distinctId) {
        asked.push({ key, distinctId });
        return answer();
      },
      close() {
        closed += 1;
      },
    }),
  };
}

/** A PostHog that must not be reached: file, inline and opt-out answers. */
function unreachablePostHog(): Pick<
  Parameters<typeof resolveNewChecksFlag>[0] & object,
  "identity" | "createClient"
> {
  return {
    identity: () => {
      throw new Error("the install id was read");
    },
    createClient: () => {
      throw new Error("PostHog was asked");
    },
  };
}

function flagEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = cleanTelemetryEnv();
  delete env.MCPJAM_FEATURE_FLAGS_FILE;
  delete env.MCPJAM_FEATURE_FLAGS;
  return { ...env, ...overrides };
}

test("a flag file answers, and PostHog is never asked", async () => {
  const env = flagEnv({ MCPJAM_FEATURE_FLAGS_FILE: "/flags.json" });
  const read = (answers: string) => (path: string) => {
    assert.equal(path, "/flags.json");
    return answers;
  };

  assert.equal(
    await resolveNewChecksFlag({
      env,
      readFile: read(`{"${NEW_CHECKS_FLAG_KEY}":true}`),
      ...unreachablePostHog(),
    }),
    true,
  );
  for (const answers of [
    `{"${NEW_CHECKS_FLAG_KEY}":false}`,
    `{"${NEW_CHECKS_FLAG_KEY}":"true"}`,
    `{"another-flag":true}`,
    `[true]`,
    `not json`,
  ]) {
    assert.equal(
      await resolveNewChecksFlag({
        env,
        readFile: read(answers),
        ...unreachablePostHog(),
      }),
      false,
      answers,
    );
  }
});

test("a flag file that cannot be read is off, not PostHog", async () => {
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv({ MCPJAM_FEATURE_FLAGS_FILE: "/missing.json" }),
      readFile: () => {
        throw new Error("ENOENT");
      },
      ...unreachablePostHog(),
    }),
    false,
  );
});

test("a real flag file on disk is read", async () => {
  const filePath = `${await createStatePath()}.flags.json`;
  await writeFile(filePath, JSON.stringify({ [NEW_CHECKS_FLAG_KEY]: true }));
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv({ MCPJAM_FEATURE_FLAGS_FILE: filePath }),
      ...unreachablePostHog(),
    }),
    true,
  );
});

test("the file wins over inline flags", async () => {
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv({
        MCPJAM_FEATURE_FLAGS_FILE: "/flags.json",
        MCPJAM_FEATURE_FLAGS: `{"${NEW_CHECKS_FLAG_KEY}":true}`,
      }),
      readFile: () => "{}",
      ...unreachablePostHog(),
    }),
    false,
  );
});

test("inline flags answer, and PostHog is never asked", async () => {
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv({ MCPJAM_FEATURE_FLAGS: `{"${NEW_CHECKS_FLAG_KEY}":true}` }),
      ...unreachablePostHog(),
    }),
    true,
  );
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv({ MCPJAM_FEATURE_FLAGS: `{"another-flag":true}` }),
      ...unreachablePostHog(),
    }),
    false,
  );
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv({ MCPJAM_FEATURE_FLAGS: "not json" }),
      ...unreachablePostHog(),
    }),
    false,
  );
});

test("telemetry off is off, and PostHog is never asked", async () => {
  const posthog = fakePostHog(async () => true);
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv(),
      identity: () => null,
      createClient: posthog.createClient,
    }),
    false,
  );
  assert.deepEqual(posthog.asked, []);
});

test("every telemetry opt-out withholds the install id", async () => {
  const statePath = await createStatePath();
  setTelemetryEnabled(true, { statePath, createId: () => INSTALL_ID });

  assert.equal(
    telemetryFlagIdentity({ statePath, env: cleanTelemetryEnv() }),
    INSTALL_ID,
  );
  for (const optOut of [
    { DO_NOT_TRACK: "1" },
    { MCPJAM_TELEMETRY_DISABLED: "1" },
    { MCPJAM_TELEMETRY_DEBUG: "1" },
  ]) {
    assert.equal(
      telemetryFlagIdentity({ statePath, env: cleanTelemetryEnv(optOut) }),
      null,
      JSON.stringify(optOut),
    );
  }
  assert.equal(
    telemetryFlagIdentity({
      statePath,
      env: cleanTelemetryEnv(),
      commandOptOut: true,
    }),
    null,
  );

  setTelemetryEnabled(false, { statePath });
  assert.equal(
    telemetryFlagIdentity({ statePath, env: cleanTelemetryEnv() }),
    null,
  );
});

test("a first run saves an install id to ask with", async () => {
  const statePath = await createStatePath();
  const options = {
    statePath,
    env: cleanTelemetryEnv(),
    createId: () => INSTALL_ID,
  };
  assert.equal(telemetryFlagIdentity(options), INSTALL_ID);
  assert.equal(telemetryFlagIdentity(options), INSTALL_ID);
});

test("PostHog is asked for the flag with the install id", async () => {
  const on = fakePostHog(async () => true);
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv(),
      identity: () => INSTALL_ID,
      createClient: on.createClient,
    }),
    true,
  );
  assert.deepEqual(on.asked, [
    { key: "conformance-new-checks", distinctId: INSTALL_ID },
  ]);
  assert.equal(on.closed(), 1);

  for (const answer of [false, undefined]) {
    const off = fakePostHog(async () => answer);
    assert.equal(
      await resolveNewChecksFlag({
        env: flagEnv(),
        identity: () => INSTALL_ID,
        createClient: off.createClient,
      }),
      false,
    );
    assert.equal(off.closed(), 1);
  }
});

test("a PostHog failure is off", async () => {
  const failing = fakePostHog(async () => {
    throw new Error("network down");
  });
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv(),
      identity: () => INSTALL_ID,
      createClient: failing.createClient,
    }),
    false,
  );
  assert.equal(failing.closed(), 1);

  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv(),
      identity: () => INSTALL_ID,
      createClient: () => {
        throw new Error("no client");
      },
    }),
    false,
  );
});

test("a PostHog answer that comes too late is off", async () => {
  const slow = fakePostHog(
    () => new Promise((resolve) => setTimeout(() => resolve(true), 200)),
  );
  const startedAt = Date.now();
  assert.equal(
    await resolveNewChecksFlag({
      env: flagEnv(),
      identity: () => INSTALL_ID,
      createClient: slow.createClient,
      timeoutMs: 20,
    }),
    false,
  );
  assert.ok(Date.now() - startedAt < 150);
});

test("the flag is resolved once per process and is off until then", async () => {
  setNewChecksFlagForTesting(undefined);
  assert.equal(newChecksEnabled(), false);
  assert.deepEqual(newChecksInput(), {});

  const posthog = fakePostHog(async () => true);
  const dependencies = {
    env: flagEnv(),
    identity: () => INSTALL_ID,
    createClient: posthog.createClient,
  };
  assert.equal(await loadNewChecksFlag(dependencies), true);
  assert.equal(await loadNewChecksFlag(dependencies), true);
  assert.equal(posthog.asked.length, 1);
  assert.equal(newChecksEnabled(), true);
  assert.deepEqual(newChecksInput(), { __newChecks: true });

  setNewChecksFlagForTesting(undefined);
  assert.equal(newChecksEnabled(), false);
});
