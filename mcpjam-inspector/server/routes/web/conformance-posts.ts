import {
  savedPostOrigin,
  savedPostUrl,
} from "@/shared/conformance-events-input";
import { postToConvexAuthorized } from "../../utils/server-secrets.js";
import type { EventsConformanceBody } from "../shared/conformance-events.js";

export function hostedPostFetch(
  send: typeof fetch,
  scope: {
    projectId: string;
    serverId: string;
    getBearer: () => Promise<string>;
    inputs: NonNullable<EventsConformanceBody["checkInputs"]>;
  },
): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== savedPostOrigin) return send(input, init);

    // Resolve only at dispatch, after the runner's fresh authorization check.
    // Never merge a caller-supplied destination or body with a stored value.
    const [, checkId, version] = url.pathname.split("/");
    const target = Object.entries(scope.inputs).find(
      ([id]) => id === checkId,
    )?.[1];
    if (
      !checkId ||
      !version ||
      init?.method !== "POST" ||
      init.body != null ||
      target?.trigger?.kind !== "url" ||
      target.trigger.url !== url.href ||
      url.href !== savedPostUrl(checkId, version)
    ) {
      throw new Error("Invalid saved POST reference");
    }
    const headers = new Headers(init.headers);
    for (const name of ["host", "content-length", "transfer-encoding"])
      headers.delete(name);
    const { projectId, serverId } = scope;
    const post = await postToConvexAuthorized({
      path: "/web/conformance/events/resolve-post",
      serviceName: "Events trigger",
      requireInspectorServiceToken: true,
      bearerToken: await scope.getBearer(),
      body: { projectId, serverId, checkId, version },
    });
    init.signal?.throwIfAborted();
    if (
      typeof post.url !== "string" ||
      !/^https?:\/\//i.test(post.url) ||
      (post.body !== undefined && typeof post.body !== "string")
    ) {
      throw new Error("Saved POST unavailable");
    }
    if (post.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    return send(post.url, {
      method: "POST",
      redirect: "manual",
      signal: init.signal,
      headers,
      body: post.body,
    });
  };
}
