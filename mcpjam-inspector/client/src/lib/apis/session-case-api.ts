/**
 * Proposes the eval case a stored session becomes, with the `propose_eval_case`
 * operation agents call, run here over the platform API with the user's auth.
 * `authFetch` owns the bearer (see `eval-cancel-api.ts`), so the client's own
 * `Authorization` is stripped.
 */
import { PlatformApiClient, proposeEvalCaseOperation, type ProposedEvalCase } from "@mcpjam/sdk/platform";
import { authFetch } from "@/lib/session-token";

const proposeFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.delete("authorization");
  return authFetch(input as Parameters<typeof authFetch>[0], { ...init, headers });
};

export function proposeSessionCase(input: {
  sessionId: string;
  promptIndex?: number;
  title?: string;
}): Promise<ProposedEvalCase> {
  const client = new PlatformApiClient({ baseUrl: "/api/v1", getAuth: () => "", fetch: proposeFetch });
  const { sessionId, promptIndex, title } = input;
  return proposeEvalCaseOperation.execute(
    { session: sessionId, ...(promptIndex !== undefined && { promptIndex }), ...(title && { title }) },
    { client },
  );
}
