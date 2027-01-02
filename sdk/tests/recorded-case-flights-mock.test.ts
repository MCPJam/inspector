import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateMockDefinition } from "../src/mocks/validate-definition";

/**
 * The mock server KES-1125's end-to-end checks run against: a question
 * ("Which city?"), a write that needs approval (book_flight, into `bookings`),
 * a read of those records, and an app with Select buttons that calls
 * hold_seat and a password field. Create it with
 * `mcpjam cloud mocks create --name flights-qa --definition-file <this file>`.
 */
const definition = JSON.parse(
  readFileSync(
    new URL("./fixtures/recorded-case-flights-mock.json", import.meta.url),
    "utf8"
  )
);

describe("the recorded-case QA mock", () => {
  it("is a valid mock definition", () => {
    expect(validateMockDefinition(definition)).toMatchObject({ ok: true });
  });

  it("asks a question, writes behind an approval and serves an app", () => {
    expect(definition.tools.plan_trip.answer.cases[0].steps[0]).toMatchObject({
      kind: "ask",
      message: "Which city?",
    });
    expect(definition.tools.book_flight.state).toMatchObject({
      op: "create",
      collection: "bookings",
    });
    expect(definition.tools.search_flights._meta.ui.resourceUri).toBe(
      "ui://flights/list"
    );
    const app: string = definition.resources["ui://flights/list"].text;
    expect(app).toContain('aria-label="Select LA2045"');
    expect(app).toContain('type="password"');
  });
});
