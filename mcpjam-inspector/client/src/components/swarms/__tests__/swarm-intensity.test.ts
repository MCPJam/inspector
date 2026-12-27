/**
 * The launch quote is the only number the user sees before spending anything,
 * and the iterations it multiplies are written onto every journey the swarm
 * creates. Two things must hold: the quote matches the arithmetic the launch
 * actually performs, and every knob stays inside the backend validators (which
 * reject, not clamp).
 */
import { describe, expect, it } from "vitest";
import {
  MAX_SWARM_ITERATIONS,
  MIN_SWARM_ITERATIONS,
  SWARM_INTENSITY_PRESETS,
  estimateSwarmJourneys,
} from "../swarm-intensity";

describe("swarm intensity presets", () => {
  it("counts journeys as personas × journeys each", () => {
    expect(estimateSwarmJourneys(SWARM_INTENSITY_PRESETS.launch)).toBe(60);
  });

  it("stays inside every backend validator bound", () => {
    for (const preset of Object.values(SWARM_INTENSITY_PRESETS)) {
      // MAX_PERSONA_COUNT / MAX_JOURNEY_COUNT on the generation routes,
      // sessionsPerTarget + maxTurns on journeys:createJourney.
      expect(preset.personaCount).toBeGreaterThanOrEqual(1);
      expect(preset.personaCount).toBeLessThanOrEqual(12);
      expect(preset.journeyCount).toBeGreaterThanOrEqual(1);
      expect(preset.journeyCount).toBeLessThanOrEqual(5);
      expect(preset.maxTurns).toBeGreaterThanOrEqual(1);
      expect(preset.maxTurns).toBeLessThanOrEqual(20);
    }
  });

  it("seeds the iterations control from inside its own range", () => {
    // The preset's sessionsPerTarget lands in the control on Confirm. A seed
    // outside the control's bounds would render a value the user cannot
    // return to after touching the counter.
    for (const preset of Object.values(SWARM_INTENSITY_PRESETS)) {
      expect(preset.sessionsPerTarget).toBeGreaterThanOrEqual(
        MIN_SWARM_ITERATIONS,
      );
      expect(preset.sessionsPerTarget).toBeLessThanOrEqual(
        MAX_SWARM_ITERATIONS,
      );
    }
  });

  it("keeps the control inside what journeys:createJourney accepts", () => {
    expect(MIN_SWARM_ITERATIONS).toBeGreaterThanOrEqual(1);
    expect(MAX_SWARM_ITERATIONS).toBeLessThanOrEqual(5);
  });
});
