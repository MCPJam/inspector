/**
 * Sign-ins to a mock server that asks for sign-in. List shows who signed in,
 * as which identity and from which client; End ends a sign-in, so its client
 * has to sign in again; Expire ends only an access token, so an agent can
 * check that the next call refreshes it. Each person acts on their own
 * sign-ins, and the mock's editors on everyone's; the backend decides. Behind
 * the `mock-servers-enabled` flag, which the backend answers. Consent stays
 * with the person, on MCPJam's consent page: no operation signs in.
 */
import { z } from "zod";
import type {
  PlatformOperation,
  PlatformOperationContext,
} from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
  resolveSavedServer,
  toSelectedProjectInfo,
} from "./operation-support.js";
import { noPermalink } from "./permalinks.js";
import type { SelectedProjectInfo } from "./show-servers.js";
import type {
  PlatformMockSignInEnded,
  PlatformMockSignInExpired,
  PlatformMockSignIns,
} from "./mock-types.js";

const text = z.string().trim().min(1);
const project = text.optional().describe(PROJECT_SELECTOR_DESCRIPTION);
const mock = text.describe(
  "The mock server's name or ID, as saved in the project."
);
const signIn = text.describe(
  "The sign-in's ID, as `list_mock_sign_ins` returns it."
);

const listInput = z.object({ project, mock });
const endInput = z.object({ project, mock, signIn });
const expireInput = z.object({
  project,
  mock,
  signIn: signIn
    .optional()
    .describe(
      "The sign-in's ID, as `list_mock_sign_ins` returns it. Omit it to expire your own run sign-in for the mock."
    ),
});

export type ListMockSignInsInput = z.infer<typeof listInput>;
export type EndMockSignInInput = z.infer<typeof endInput>;
export type ExpireMockSignInInput = z.infer<typeof expireInput>;
type Scoped<T> = T & { project: SelectedProjectInfo };
export type ListMockSignInsResult = Scoped<PlatformMockSignIns>;
export type EndMockSignInResult = Scoped<PlatformMockSignInEnded>;
export type ExpireMockSignInResult = Scoped<PlatformMockSignInExpired>;

type Context = Pick<
  PlatformOperationContext,
  "client" | "signal" | "onScopeResolved"
>;

async function resolveMock(
  context: Context,
  input: { project?: string; mock: string }
) {
  const { project: resolved } = await resolveProjectOrThrow(
    context,
    input.project
  );
  const found = await resolveSavedServer(
    context.client,
    resolved,
    input.mock,
    context.signal
  );
  return {
    projectId: resolved.id,
    mockId: found.id,
    info: toSelectedProjectInfo(resolved),
  };
}

export const listMockSignInsOperation: PlatformOperation<
  ListMockSignInsInput,
  ListMockSignInsResult
> = {
  name: "list_mock_sign_ins",
  title: "List sign-ins to a mock server",
  description:
    "List the sign-ins to a mock that asks for sign-in: your own, or everyone's when you can edit the mock (canEndOthers). Each names the person, the identity they signed in as, the client, its scopes, the real-server account live calls use, when it was created and last used, the last time MCPJam refused it with the fault that caused it, and when and why it ended. runSignIn marks the sign-in MCPJam's hosted runs use. Newest first; ended sign-ins stay listed for 30 days. Pass an id to end_mock_sign_in or expire_mock_sign_in.",
  readOnly: true,
  permalink: noPermalink(
    "route-not-addressable",
    "Sign-ins show on a climb's page, which a mock does not name. Owed route: servers/:mockId/sign-ins."
  ),
  inputSchema: listInput,
  async execute(input, context) {
    const { projectId, mockId, info } = await resolveMock(context, input);
    const list = await context.client.listMockSignIns(
      { projectId, mockId },
      { signal: context.signal }
    );
    return { ...list, project: info };
  },
};

export const endMockSignInOperation: PlatformOperation<
  EndMockSignInInput,
  EndMockSignInResult
> = {
  name: "end_mock_sign_in",
  title: "End a sign-in to a mock server",
  description:
    "End a sign-in to a mock: its access and refresh tokens stop working, and its client has to sign in again, which needs the person on MCPJam's consent page. You can end your own sign-ins, and anyone's when you can edit the mock. Ending your run sign-in refuses runs on the mock until you sign in again. Ending a sign-in already ended succeeds. Refused with MOCK_SIGN_IN_NOT_FOUND for a sign-in that list_mock_sign_ins does not show you.",
  readOnly: false,
  risk: "destructive",
  permalink: noPermalink("mutation-only"),
  inputSchema: endInput,
  async execute(input, context) {
    const { projectId, mockId, info } = await resolveMock(context, input);
    const ended = await context.client.endMockSignIn(
      { projectId, mockId, signInId: input.signIn },
      { signal: context.signal }
    );
    return { ...ended, project: info };
  },
};

export const expireMockSignInOperation: PlatformOperation<
  ExpireMockSignInInput,
  ExpireMockSignInResult
> = {
  name: "expire_mock_sign_in",
  title: "Expire a sign-in's access token for a mock server",
  description:
    "Expire the access token of a sign-in to a mock that asks for sign-in: the one signIn names (your own, or anyone's when you can edit the mock), or without signIn your own run sign-in, the one MCPJam's hosted runs, Playground and hosted clients use. The next call with that token is refused and the client has to refresh it, so use this to check that refresh works; MCPJam's own clients refresh once. The sign-in and its refresh token go on. Returns signInId. Refused with MOCK_SIGN_IN_NOT_FOUND when there is no such live sign-in you can see.",
  readOnly: false,
  risk: "none",
  permalink: noPermalink("mutation-only"),
  inputSchema: expireInput,
  async execute(input, context) {
    const { projectId, mockId, info } = await resolveMock(context, input);
    const expired = await context.client.expireMockSignIn(
      {
        projectId,
        mockId,
        ...(input.signIn !== undefined && { signInId: input.signIn }),
      },
      { signal: context.signal }
    );
    return { ...expired, project: info };
  },
};
