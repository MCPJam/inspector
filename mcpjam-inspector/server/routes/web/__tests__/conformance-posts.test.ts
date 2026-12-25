import { expect, it, vi } from "vitest";
import { hostedPostFetch } from "../conformance-posts";
import { postToConvexAuthorized } from "../../../utils/server-secrets";
import { savedPostUrl } from "@/shared/conformance-events-input";

vi.mock("../../../utils/server-secrets", () => ({
  postToConvexAuthorized: vi.fn(),
}));

const id = "events-poll-delivery";
const url = savedPostUrl(id, "version");
function setup() {
  const send = vi.fn().mockResolvedValue(new Response());
  const dispatch = hostedPostFetch(send, {
    projectId: "project",
    serverId: "server",
    getBearer: async () => "fresh",
    inputs: { [id]: { eventName: "order", trigger: { kind: "url", url } } },
  });
  return { send, dispatch };
}
it("resolves the version at dispatch with both identities and sends a pinned POST", async () => {
  const { send, dispatch } = setup();
  const post = { url: "https://shop.example/secret", body: '{"key":"value"}' };
  vi.mocked(postToConvexAuthorized).mockResolvedValueOnce(post);
  await dispatch(url, {
    method: "POST",
    headers: { "X-Sample": "once", Host: "other.example" },
  });
  expect(postToConvexAuthorized).toHaveBeenCalledWith(
    expect.objectContaining({
      requireInspectorServiceToken: true,
      bearerToken: "fresh",
      body: {
        projectId: "project",
        serverId: "server",
        checkId: id,
        version: "version",
      },
    }),
  );
  expect(send).toHaveBeenCalledWith(
    post.url,
    expect.objectContaining({
      method: "POST",
      redirect: "manual",
      body: post.body,
    }),
  );
  expect(Object.fromEntries(send.mock.calls[0][1].headers)).toEqual({
    "x-sample": "once",
    "content-type": "application/json",
  });
});
it("never sends if the version is stale, the body is overridden or access is denied", async () => {
  const { send, dispatch } = setup();
  await expect(dispatch(url + "2", { method: "POST" })).rejects.toThrow();
  await expect(
    dispatch(url, { method: "POST", body: "override" }),
  ).rejects.toThrow();
  vi.mocked(postToConvexAuthorized).mockRejectedValueOnce(new Error("deleted"));
  await expect(dispatch(url, { method: "POST" })).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
