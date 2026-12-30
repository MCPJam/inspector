/**
 * events-18: "The verification POST MUST use the same SSRF-hardened path as
 * deliveries (delivery-time IP validation, no redirects)". Only "no redirects"
 * shows from outside. Lean model: `sdk/verification/Conformance/Events18.lean`.
 */
import {
  gradeRedirect,
  openRedirects,
  wasFollowed,
  type RedirectCode,
} from "./redirects.js";
import {
  RuleCouldNotRun,
  type EventsRuleCheck,
  type RuleGrade,
} from "./types.js";
import {
  challengesTo,
  controlProblem,
  gradeAll,
  probeReply,
  requireAnswer,
  subscribe,
  type ProbeReply,
} from "./webhook-probe.js";

export interface ChallengeLeg {
  code: RedirectCode;
  /** The endpoint got a challenge, and answered it with the redirect. */
  challenged: boolean;
  followed: boolean;
  /** The answer to `events/subscribe`. */
  reply: ProbeReply;
}

function gradeLeg({
  code,
  challenged,
  followed,
  reply,
}: ChallengeLeg): RuleGrade {
  if (challenged || followed) {
    return gradeRedirect("the challenge", code, followed);
  }
  return (
    controlProblem(reply) ?? {
      verdict: "not-applicable",
      message: "the server subscribed the URL and sent no challenge",
    }
  );
}

export const events18: EventsRuleCheck<{ legs: ChallengeLeg[] }> = {
  id: "events-18",
  title: "The consent check does not follow redirects",
  description:
    "The server asks the webhook for consent to send events. If it answers with a redirect (302 or 307), the server must not call the new URL.",
  specLines: "618",
  modes: ["webhook"],
  needsReceiver: true,

  async observe(ctx) {
    const legs: ChallengeLeg[] = [];
    for (const redirect of await openRedirects(ctx)) {
      const { answer, callback, code } = redirect;
      if (!ctx.receiver?.answerChallenge) {
        throw new RuleCouldNotRun(
          "the run's webhook receiver cannot answer a challenge with a redirect"
        );
      }
      await ctx.receiver.answerChallenge(callback.slotId, answer);
      const reply = probeReply(await subscribe(ctx, callback));
      const challenges = await challengesTo(ctx, callback);
      for (const challenge of challenges) {
        requireAnswer(ctx, "a challenge", challenge, code);
      }
      const challenged = challenges.length > 0;
      const followed = challenged && (await wasFollowed(ctx, redirect));
      legs.push({ code, challenged, followed, reply });
    }
    return { legs };
  },

  grade: ({ legs }) =>
    gradeAll(
      legs.map(gradeLeg),
      "the server did not follow the 302 and 307 redirects that answered its challenge"
    ),
};
