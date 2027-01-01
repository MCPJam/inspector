/**
 * An enterprise test sign-in is one person: a subject and an email together.
 * Mixing one source's half with another's signs in as someone nobody set up.
 */
import { it } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  isCompleteIdentityPair,
  resolveXaaIdentitySaveFields,
  resolveXaaTestIdentity,
} from "../identity";

const BLANKS = [undefined, null, "", "  "] as const;

/** Absent, or a pair where either half may be blank. */
function pair(draw: Draw, source: string) {
  if (draw.choice(5) === 0) return draw.pick([null, undefined]);
  const half = (name: string) =>
    draw.pick([`${source} ${name}`, ...BLANKS]) as string;
  return { subject: half("subject"), email: half("email") };
}
const filled = (value: unknown) =>
  typeof value === "string" && value.trim() !== "";
const state = (value: ReturnType<typeof pair>) =>
  Number(filled(value?.subject)) + Number(filled(value?.email));

it("takes a whole pair from the first source that has one", async () => {
  await checkProperty(
    (draw) => {
      const input = {
        selectedPerson: pair(draw, "person"),
        serverOverride: pair(draw, "server_override"),
        projectDefault: pair(draw, "project_default"),
        runFallback: {
          subject: "run_fallback subject",
          email: "run_fallback email",
        },
      };
      const result = resolveXaaTestIdentity(input);
      draw.note(`${JSON.stringify(input)}: ${JSON.stringify(result)}`);
      const person = state(input.selectedPerson) === 2;
      if (!person && state(input.serverOverride) === 1) {
        return result.ok ? "half an override stops the run" : undefined;
      }
      if (!result.ok) return "nothing else stops it";
      const source = person
        ? "person"
        : state(input.serverOverride) === 2
          ? "server_override"
          : state(input.projectDefault) === 2
            ? "project_default"
            : "run_fallback";
      if (result.source !== source) return `the first whole pair is ${source}`;
      const { subject, email } = result.identity;
      if (subject !== `${source} subject` || email !== `${source} email`) {
        return "both halves come from it";
      }
      if (isCompleteIdentityPair(input.selectedPerson) !== person) {
        return "a pair is complete when neither half is blank";
      }
    },
    { runs: 20_000, seed: 20261229 },
  );
});

it("saves a whole pair, an empty one, or what was there", async () => {
  await checkProperty(
    (draw) => {
      const mode = () => draw.pick([undefined, "mcpjam", "own"] as const);
      const form = () => draw.pick([undefined, " new ", "", "  "]);
      const stored = () => draw.pick([undefined, "old", ""]);
      const input = {
        useXaa: draw.choice(3) > 0,
        formAuthServerMode: mode(),
        formSubject: form(),
        formEmail: form(),
        existing: draw.pick([true, false])
          ? { authServerMode: mode(), xaaSubject: stored(), xaaEmail: stored() }
          : undefined,
      };
      const saved = resolveXaaIdentitySaveFields(input);
      draw.note(`${JSON.stringify(input)}: ${JSON.stringify(saved)}`);
      const { useXaa, formSubject, formEmail, existing } = input;
      const expectedMode = useXaa
        ? (input.formAuthServerMode ?? "mcpjam")
        : existing?.authServerMode;
      if (saved.authServerMode !== expectedMode)
        return "the mode is the form's";
      if (!useXaa || (formSubject ?? formEmail) === undefined) {
        const same =
          saved.xaaSubject === existing?.xaaSubject &&
          saved.xaaEmail === existing?.xaaEmail;
        return same ? undefined : "an untouched pair stays as it was";
      }
      const half = (typed?: string, old?: string) =>
        (typed ?? old ?? "").trim();
      const subject = half(formSubject, existing?.xaaSubject);
      const email = half(formEmail, existing?.xaaEmail);
      const whole = subject !== "" && email !== "";
      if (saved.xaaSubject !== (whole ? subject : "")) return "subject";
      if (saved.xaaEmail !== (whole ? email : "")) return "email";
    },
    { runs: 20_000, seed: 20261230 },
  );
});
