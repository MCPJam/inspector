import { deriveOAuthEmulation } from "../../oauth/emulation/derive.js";
import { runEmulatedOAuthPreflight } from "../../oauth/emulation/preflight.js";
import {
  isInvalidRedirectUriRejection,
  planCompletionSafeRedirects,
} from "../../oauth/emulation/redirects.js";
import type { OAuthRequestExecutor } from "../../oauth/state-machines/types.js";
import type { DriverContext, MethodHandlers } from "../context.js";
import type { CallbackRef } from "../protocol/common.js";
import {
  authorizationAnswer,
  requestResult,
  type oauthEmulationMethods,
} from "../protocol/oauth-emulation.js";

/**
 * A client callback as the preflight's executor. A form body crosses as its
 * encoded string, so the client sees what goes on the wire.
 */
function executorFrom(
  ctx: DriverContext,
  ref: CallbackRef
): OAuthRequestExecutor {
  const execute = ctx.callback(ref);
  return async (request) => {
    const body =
      request.body instanceof URLSearchParams
        ? request.body.toString()
        : request.body;
    return requestResult.parse(await execute({ ...request, body }));
  };
}

export const oauthEmulationHandlers: MethodHandlers<
  keyof typeof oauthEmulationMethods
> = {
  async "functions.deriveOAuthEmulation"({ profile }) {
    return deriveOAuthEmulation(profile);
  },
  async "functions.runEmulatedOAuthPreflight"({ config }, ctx) {
    const { completeAuthorization, requestExecutor, ...rest } = config;
    const complete = completeAuthorization
      ? ctx.callback(completeAuthorization)
      : undefined;
    return runEmulatedOAuthPreflight({
      ...rest,
      ...(complete && {
        completeAuthorization: async (input: {
          authorizationUrl: string;
          callbackUrl: string;
        }) => authorizationAnswer.parse(await complete(input)),
      }),
      ...(requestExecutor && {
        requestExecutor: executorFrom(ctx, requestExecutor),
      }),
    });
  },
  async "functions.planCompletionSafeRedirects"({ input }) {
    return planCompletionSafeRedirects(input);
  },
  async "functions.isInvalidRedirectUriRejection"({ response }) {
    return isInvalidRedirectUriRejection(response);
  },
};
