/**
 * Sign-ins to a mock server that asks for sign-in. Expire ends the access
 * token of the caller's own run sign-in for a mock, the one MCPJam's hosted
 * runs use, so an agent can check that the next call refreshes it. Behind the
 * `mock-servers-enabled` flag, which the backend answers.
 */
import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
  resolveSavedServer,
  toSelectedProjectInfo,
} from "./operation-support.js";
import { noPermalink } from "./permalinks.js";
import type { SelectedProjectInfo } from "./show-servers.js";
import type { PlatformMockSignInExpired } from "./mock-types.js";

const text = z.string().trim().min(1);

const expireInput = z.object({
  project: text.optional().describe(PROJECT_SELECTOR_DESCRIPTION),
  mock: text.describe("The mock server's name or ID, as saved in the project."),
});

export type ExpireMockSignInInput = z.infer<typeof expireInput>;
export type ExpireMockSignInResult = PlatformMockSignInExpired & {
  project: SelectedProjectInfo;
};

export const expireMockSignInOperation: PlatformOperation<
  ExpireMockSignInInput,
  ExpireMockSignInResult
> = {
  name: "expire_mock_sign_in",
  title: "Expire your sign-in's access token for a mock server",
  description:
    "Expire the access token of your own run sign-in for a mock that asks for sign-in: the sign-in MCPJam's hosted runs, Playground and hosted clients use. The next call with that token is refused, and MCPJam refreshes it once, so use this to check that refresh works. The sign-in and its refresh token go on. Returns signInId. Refused with MOCK_SIGN_IN_NOT_FOUND when you have not signed in to the mock, or your sign-in ended.",
  readOnly: false,
  risk: "none",
  permalink: noPermalink("mutation-only"),
  inputSchema: expireInput,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const mock = await resolveSavedServer(
      context.client,
      project,
      input.mock,
      context.signal
    );
    const expired = await context.client.expireMockSignIn(
      { projectId: project.id, mockId: mock.id },
      { signal: context.signal }
    );
    return { ...expired, project: toSelectedProjectInfo(project) };
  },
};
