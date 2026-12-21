import { createRemoteBrowserAuthorizationController } from "../../src/oauth-conformance/auth-strategies/remote-browser.js";

describe("createRemoteBrowserAuthorizationController", () => {
  it("surfaces the authorization URL when the runner asks and resolves on deliverCode", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });

    const session = await controller.createSession();
    expect(session.redirectUrl).toBe(
      "https://inspector.example/oauth/callback"
    );

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize?state=abc",
      expectedState: "abc",
      timeoutMs: 5_000,
    });

    await expect(controller.awaitAuthorizationUrl).resolves.toEqual({
      authorizationUrl: "https://auth.example/authorize?state=abc",
      expectedState: "abc",
    });

    controller.deliverCode({ code: "good-code", state: "abc" });

    await expect(authorizePromise).resolves.toEqual({ code: "good-code" });
  });

  it("rejects authorize with a state mismatch when state is wrong", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });
    const session = await controller.createSession();

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize",
      expectedState: "expected",
      timeoutMs: 5_000,
    });

    controller.deliverCode({ code: "c", state: "wrong" });

    await expect(authorizePromise).rejects.toThrow(/state mismatch/i);
  });

  it("rejects authorize when state is missing but one was expected", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });
    const session = await controller.createSession();

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize",
      expectedState: "expected",
      timeoutMs: 5_000,
    });

    controller.deliverCode({ code: "c" });

    await expect(authorizePromise).rejects.toThrow(
      /state mismatch.*received missing/i
    );
  });

  it("passes the callback's iss on to the runner", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });
    const session = await controller.createSession();
    const recordCallbackCodeCount = vi.fn();

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize",
      expectedState: "abc",
      timeoutMs: 5_000,
      recordCallbackCodeCount,
    });

    controller.deliverCode({
      code: "c",
      state: "abc",
      iss: "https://auth.example",
      codeParameterCount: 2,
    });

    await expect(authorizePromise).resolves.toEqual({
      code: "c",
      iss: "https://auth.example",
    });
    expect(recordCallbackCodeCount).toHaveBeenCalledWith(2);
  });

  it("propagates fail() to a pending authorize", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });
    const session = await controller.createSession();

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize",
      timeoutMs: 5_000,
    });

    controller.fail(new Error("user cancelled"));

    await expect(authorizePromise).rejects.toThrow("user cancelled");
  });

  it("rejects awaitAuthorizationUrl when fail() is called before the runner asks", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });

    controller.fail(new Error("boom"));

    await expect(controller.awaitAuthorizationUrl).rejects.toThrow("boom");
  });

  it("times out the pending authorize using codeTimeoutMs when provided", async () => {
    vi.useFakeTimers();
    try {
      const controller = createRemoteBrowserAuthorizationController({
        redirectUrl: "https://inspector.example/oauth/callback",
        codeTimeoutMs: 100,
      });
      const session = await controller.createSession();
      const authorizePromise = session.authorize({
        authorizationUrl: "https://auth.example/authorize",
        timeoutMs: 9_999_999, // would otherwise dominate
      });

      vi.advanceTimersByTime(200);

      await expect(authorizePromise).rejects.toThrow(/timed out after 100/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires a redirectUrl", () => {
    expect(() =>
      createRemoteBrowserAuthorizationController({ redirectUrl: "" })
    ).toThrow(/redirectUrl is required/);
  });
});

describe("createRemoteBrowserAuthorizationController state count (S092)", () => {
  it("records the callback's state count from deliverCode", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });
    const session = await controller.createSession();
    const recordCallbackStateCount = vi.fn();

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize",
      expectedState: "abc",
      timeoutMs: 5_000,
      recordCallbackStateCount,
    });
    controller.deliverCode({ code: "c", state: "abc", stateParameterCount: 2 });

    await expect(authorizePromise).resolves.toEqual({ code: "c" });
    expect(recordCallbackStateCount).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("records the state count even when the state value is wrong", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });
    const session = await controller.createSession();
    const recordCallbackStateCount = vi.fn();

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize",
      expectedState: "abc",
      timeoutMs: 5_000,
      recordCallbackStateCount,
    });
    controller.deliverCode({
      code: "c",
      state: "other",
      stateParameterCount: 2,
    });

    await expect(authorizePromise).rejects.toThrow(/state mismatch/i);
    expect(recordCallbackStateCount).toHaveBeenCalledExactlyOnceWith(2);
  });
});

describe("createRemoteBrowserAuthorizationController callback iss (S306)", () => {
  it("records the iss even when the state value is wrong", async () => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });
    const session = await controller.createSession();
    const recordCallbackIss = vi.fn();

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize",
      expectedState: "abc",
      timeoutMs: 5_000,
      recordCallbackIss,
    });
    controller.deliverCode({
      code: "c",
      state: "other",
      iss: "https://auth.example",
    });

    await expect(authorizePromise).rejects.toThrow(/state mismatch/i);
    expect(recordCallbackIss).toHaveBeenCalledExactlyOnceWith(
      "https://auth.example"
    );
  });

  it.each([
    { callback: "with iss", iss: "https://auth.example" },
    { callback: "without iss", iss: undefined },
  ])("records the iss of a good callback $callback", async ({ iss }) => {
    const controller = createRemoteBrowserAuthorizationController({
      redirectUrl: "https://inspector.example/oauth/callback",
    });
    const session = await controller.createSession();
    const recordCallbackIss = vi.fn();

    const authorizePromise = session.authorize({
      authorizationUrl: "https://auth.example/authorize",
      expectedState: "abc",
      timeoutMs: 5_000,
      recordCallbackIss,
    });
    controller.deliverCode({
      code: "c",
      state: "abc",
      ...(iss ? { iss } : {}),
    });

    await expect(authorizePromise).resolves.toEqual({
      code: "c",
      ...(iss ? { iss } : {}),
    });
    expect(recordCallbackIss).toHaveBeenCalledExactlyOnceWith(iss);
  });
});
