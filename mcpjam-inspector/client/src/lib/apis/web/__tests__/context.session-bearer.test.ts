import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentSessionBearer, setApiContext } from "../context";

const signedIn = (getAccessToken: () => Promise<string | null | undefined>) =>
  setApiContext({
    projectId: "p1",
    serverIdsByName: {},
    getAccessToken,
    isAuthenticated: true,
  });

describe("currentSessionBearer", () => {
  beforeEach(() => setApiContext(null));
  afterEach(() => {
    vi.useRealTimers();
    setApiContext(null);
  });

  it("gives the signed-in person's token", async () => {
    signedIn(async () => "member-token");
    expect(await currentSessionBearer()).toBe("member-token");
  });

  it("gives a guest nothing, without asking AuthKit", async () => {
    const getAccessToken = vi.fn(async () => "stale");
    setApiContext({
      projectId: null,
      serverIdsByName: {},
      getAccessToken,
      isAuthenticated: false,
    });
    expect(await currentSessionBearer()).toBeNull();
    expect(getAccessToken).not.toHaveBeenCalled();
  });

  it("stops waiting for AuthKit, so a request isn't held up offline", async () => {
    vi.useFakeTimers();
    signedIn(() => new Promise(() => {}));
    const bearer = currentSessionBearer();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await bearer).toBeNull();
  });

  it("never gives the last person's token to the next one", async () => {
    let answer = (_token: string) => {};
    signedIn(() => new Promise((resolve) => (answer = resolve)));
    const bearer = currentSessionBearer();
    signedIn(async () => "next-person");
    answer("last-person");
    expect(await bearer).toBeNull();
  });
});
