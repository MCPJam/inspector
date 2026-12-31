/**
 * events-6: "Servers MUST reject a `delivery.secret` that is not `whsec_`
 * followed by base64 that decodes to 24 to 64 bytes." Lean model:
 * `sdk/verification/Conformance/Events6.lean`.
 */
import type { EventsRuleCheck, RuleGrade } from "./types.js";
import {
  CALLBACK_ENDPOINT_ERROR,
  controlProblem,
  gradeAll,
  gradeRefusal,
  INVALID_PARAMS,
  openCallback,
  probeRefusal,
  probeReply,
  subscribe,
  type ProbeReply,
} from "./webhook-probe.js";

function randomBase64(bytes: number): string {
  return btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))
  );
}

/** Every secret the check sends, in order. Only a well-formed one is `valid`. */
export const SECRETS = {
  "no-prefix": {
    valid: false,
    what: "a secret with no whsec_ prefix",
    make: () => randomBase64(32),
  },
  "not-base64": {
    valid: false,
    what: "a secret that is not base64",
    // A decoder that skips the "!" would still find 32 bytes.
    make: () => `whsec_${randomBase64(32).replace(/^.{20}/, "$&!")}`,
  },
  "23-bytes": {
    valid: false,
    what: "a 23-byte secret",
    make: () => `whsec_${randomBase64(23)}`,
  },
  "65-bytes": {
    valid: false,
    what: "a 65-byte secret",
    make: () => `whsec_${randomBase64(65)}`,
  },
  "24-bytes": {
    valid: true,
    what: "a 24-byte secret",
    make: () => `whsec_${randomBase64(24)}`,
  },
  "64-bytes": {
    valid: true,
    what: "a 64-byte secret",
    make: () => `whsec_${randomBase64(64)}`,
  },
} as const;

export type SecretKind = keyof typeof SECRETS;

export interface Events6Observation {
  /** The answer to the normal request, with the receiver's own secret. */
  control: ProbeReply;
  probes: { secret: SecretKind; reply: ProbeReply }[];
}

const KINDS = Object.keys(SECRETS) as SecretKind[];

/**
 * The receiver does not know the valid secrets the check makes up, so a server
 * that asks the callback again gets no answer it can use. That server took the
 * secret, which is all the check asks of it.
 */
function gradeValid(what: string, reply: ProbeReply): RuleGrade {
  const taken =
    reply.kind === "accepted" ||
    (reply.kind === "refused" && reply.code === CALLBACK_ENDPOINT_ERROR);
  return taken
    ? { verdict: "passed", message: `${what} was accepted` }
    : {
        verdict: "could-not-run",
        message: `${what} is valid, but ${reply.kind === "refused" ? `was refused with ${reply.code}` : "got no clear answer"}`,
      };
}

export const events6: EventsRuleCheck<Events6Observation> = {
  id: "events-6",
  title: "Malformed Webhook Secret Rejected",
  description: `A webhook secret must start with \`whsec_\` followed by 24 to 64 bytes encoded in base64. The server must reject any other format with INVALID_PARAMS (${INVALID_PARAMS}).`,
  specLines: "633",
  modes: ["webhook"],
  needsReceiver: true,

  async observe(ctx) {
    const callback = await openCallback(ctx);
    const control = probeReply(await subscribe(ctx, callback));
    const probes: Events6Observation["probes"] = [];
    if (control.kind !== "accepted") return { control, probes };
    for (const kind of KINDS) {
      const { valid, make } = SECRETS[kind];
      const secret = make();
      const send = () => subscribe(ctx, callback, { secret });
      const reply = valid
        ? probeReply(await send())
        : await probeRefusal(INVALID_PARAMS, send);
      probes.push({ secret: kind, reply });
    }
    return { control, probes };
  },

  grade({ control, probes }) {
    return (
      controlProblem(control) ??
      gradeAll(
        probes.map(({ secret, reply }) => {
          const { valid, what } = SECRETS[secret];
          return valid
            ? gradeValid(what, reply)
            : gradeRefusal(what, INVALID_PARAMS, reply);
        }),
        `every bad secret was refused with ${INVALID_PARAMS}, and valid 24-byte and 64-byte secrets were accepted`
      )
    );
  },
};
