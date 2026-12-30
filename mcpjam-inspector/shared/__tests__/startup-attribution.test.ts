import {
  checkProperty,
  PropertyFailure,
  type Property,
} from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { rebuildStrictPostHogEvent } from "../strict-posthog";

type Projection = (
  event: string,
  fields: Record<string, unknown>,
) => Record<string, unknown> | undefined;
const project: Projection = (event, properties) =>
  rebuildStrictPostHogEvent({ event, properties })?.properties;

function rule(rebuild: Projection): Property {
  return (draw) => {
    const event = draw.pick([
      "app_startup_blocked",
      "app_startup_recovered",
      "app_startup_started",
    ]);
    const stage = draw.pick([
      "app_load/auth_pending",
      "app_load/actor_pending",
      "private",
    ]);
    const trigger = draw.pick(["deadline", "failure", undefined]);
    const wait = draw.pick([
      "provider_loading",
      "convex_loading",
      "unresolved",
      "private",
      false,
      null,
    ]);
    const deadline = draw.pick(["elapsed", "remaining", "private", true, null]);
    const eligible =
      event === "app_startup_blocked" &&
      stage === "app_load/auth_pending" &&
      trigger === "deadline";
    const keepWait =
      eligible &&
      (wait === "provider_loading" ||
        wait === "convex_loading" ||
        wait === "unresolved");
    const keepDeadline =
      eligible && (deadline === "elapsed" || deadline === "remaining");
    draw.saw(eligible ? "eligible" : "excluded");
    draw.saw(keepWait ? "keptWait" : "droppedWait");
    draw.saw(keepDeadline ? "keptDeadline" : "droppedDeadline");
    const result = rebuild(event, {
      stage,
      trigger,
      auth_wait: wait,
      deadline_at_tracker: deadline,
      user: "private",
    });
    expect(result?.distinct_id).toBe("strict");
    expect(result?.auth_wait).toBe(keepWait ? wait : undefined);
    expect(result?.deadline_at_tracker).toBe(
      keepDeadline ? deadline : undefined,
    );
    expect(JSON.stringify(result)).not.toContain("private");
  };
}

const options = { everyCase: true, maxCases: 810, maxMs: 100 } as const;
it("keeps only bounded observations on the first pending auth deadline", async () => {
  const { saw, cases } = await checkProperty(rule(project), options);
  expect(cases).toBe(810);
  expect(saw).toEqual({
    eligible: 30,
    excluded: 780,
    keptWait: 15,
    droppedWait: 795,
    keptDeadline: 12,
    droppedDeadline: 798,
  });
});

it("replays both discarded and over-reported observations in isolation", async () => {
  for (const broken of [
    (event, fields) => ({ ...project(event, fields), auth_wait: undefined }),
    (event, fields) => ({
      ...project(event, fields),
      deadline_at_tracker: fields.deadline_at_tracker,
    }),
  ] satisfies Projection[]) {
    const failure = await checkProperty(rule(broken), options).catch(
      (error: unknown) => error,
    );
    if (!(failure instanceof PropertyFailure))
      throw new Error("Expected a counterexample");
    await expect(
      checkProperty(rule(broken), { replay: failure.replay }),
    ).rejects.toMatchObject({
      replay: failure.replay,
    });
  }
});

it("keeps guest retry policy only on guest failures and their recoveries", async () => {
  const result = await checkProperty(
    (draw) => {
      const event = draw.pick([
        "app_startup_ready",
        "app_startup_blocked",
        "app_startup_recovered",
      ]);
      const stage = draw.pick([
        "app_load/guest_session_failed",
        "app_load/auth_pending",
      ]);
      const trigger = draw.pick(["deadline", "failure"]);
      const kind = draw.pick(["manual", "transient", "private", null]);
      const eligible =
        event !== "app_startup_ready" &&
        stage === "app_load/guest_session_failed" &&
        trigger === "failure" &&
        (kind === "manual" || kind === "transient");
      draw.saw(eligible ? "keep" : "drop");
      const props = project(event, {
        guest_failure: kind,
        stage,
        trigger,
        elapsed_ms: 78,
        platform: "win",
        $session_id: "private",
      });
      expect(props).toMatchObject({
        distinct_id: "strict",
        elapsed_ms: 78,
        platform: "win",
      });
      expect(props?.guest_failure).toBe(eligible ? kind : undefined);
      expect(JSON.stringify(props)).not.toContain("private");
    },
    { everyCase: true, maxCases: 48 },
  );
  expect(result).toMatchObject({ cases: 48, saw: { keep: 4, drop: 44 } });
});
