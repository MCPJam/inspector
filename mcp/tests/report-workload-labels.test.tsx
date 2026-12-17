// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LaunchSettings } from "../src/reports/ui/launch-settings";
import { emptyChoices } from "../src/reports/ui/goals-model";

afterEach(cleanup);
describe("paid workload disclosure", () => {
  it.each([
    [1, 1, 1, "1 swarm session (1 goal × 1 session × 1 client)"],
    [2, 3, 2, "12 swarm sessions (2 goals × 3 sessions × 2 clients)"],
  ] as const)(
    "describes %d goals, %d sessions and %d clients",
    (goals, sessions, clients, expected) => {
      const { container } = render(
        <LaunchSettings
          plan={{
            personaIds: [],
            goalIds: Array.from({ length: goals }, (_, i) => String(i)),
            hostIds: Array.from({ length: clients }, (_, i) => String(i)),
            sessionsPerGoal: sessions,
          }}
          data={emptyChoices}
          account=""
          setAccount={() => {}}
          onChange={() => {}}
        />,
      );
      expect(container.textContent).toContain(
        expected + ", plus one conformance run. Credit price is unknown.",
      );
    },
  );
});
