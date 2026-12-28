/**
 * Length limits for the persona and goal text people write in Swarms.
 *
 * The backend trims this text and then cuts whatever is past the limit without
 * an error, so the forms have to say so before saving. It owns the values:
 * `PERSONA_FIELD_MAX_CHARS` and `PERSONA_NOTES_MAX_CHARS` in mcpjam-backend's
 * `convex/lib/swarmLimits.ts`, and the goal `slice` in `convex/journeys.ts`.
 * Change both sides together.
 */
export const PERSONA_TEXT_LIMITS = { name: 120, role: 120, notes: 2_000 };
export const GOAL_MAX_CHARS = 1_000;

/** The message for text past `max`, or null when it fits. Counted after trim
 * in UTF-16 units, the way the backend counts it. */
export function textLimitError(text: string, max: number): string | null {
  const { length } = text.trim();
  if (length <= max) return null;
  return `Shorten this to ${max.toLocaleString()} characters or fewer. It has ${length.toLocaleString()} now.`;
}
