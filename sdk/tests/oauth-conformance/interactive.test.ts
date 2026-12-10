const childProcessMocks = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  spawn: childProcessMocks.spawn,
}));

import { EventEmitter } from "node:events";
import {
  createInteractiveAuthorizationSession,
  openUrlInBrowser,
} from "../../src/oauth-conformance/auth-strategies/interactive.js";

describe("interactive authorization session", () => {
  afterEach(() => {
    childProcessMocks.spawn.mockReset();
  });

  it("captures the authorization code from the loopback callback", async () => {
    const session = await createInteractiveAuthorizationSession();

    try {
      const resultPromise = session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        expectedState: "expected-state",
        timeoutMs: 2_000,
        openUrl: async () => {
          const response = await fetch(
            `${session.redirectUrl}?code=test-code&state=expected-state`
          );
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toContain("text/html");

          const html = await response.text();
          expect(html).toContain("Authorization complete");
          expect(html).toContain("Return to the terminal to continue.");
        },
      });

      await expect(resultPromise).resolves.toEqual({ code: "test-code" });
    } finally {
      await session.stop().catch(() => undefined);
    }
  });

  it("accepts custom loopback callback paths", async () => {
    const session = await createInteractiveAuthorizationSession({
      redirectUrl: "http://127.0.0.1:0/oauth/custom-callback",
    });

    try {
      expect(session.redirectUrl).toMatch(/\/oauth\/custom-callback$/);

      const resultPromise = session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        expectedState: "expected-state",
        timeoutMs: 2_000,
        openUrl: async () => {
          await fetch(
            `${session.redirectUrl}?code=test-code&state=expected-state`,
          );
        },
      });

      await expect(resultPromise).resolves.toEqual({ code: "test-code" });
    } finally {
      await session.stop().catch(() => undefined);
    }
  });

  it("records repeated code parameters from the loopback callback", async () => {
    const session = await createInteractiveAuthorizationSession();
    const recordCallbackCodeCount = vi.fn();

    try {
      await session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        expectedState: "expected-state",
        timeoutMs: 2_000,
        recordCallbackCodeCount,
        openUrl: async () => {
          await fetch(
            `${session.redirectUrl}?code=test-code&state=expected-state&code=test-code`,
          );
        },
      });
      expect(recordCallbackCodeCount).toHaveBeenCalledExactlyOnceWith(2);
    } finally {
      await session.stop();
    }
  });

  it("records repeated state parameters from the loopback callback", async () => {
    const session = await createInteractiveAuthorizationSession();
    const recordCallbackStateCount = vi.fn();

    try {
      await session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        expectedState: "expected-state",
        timeoutMs: 2_000,
        recordCallbackStateCount,
        openUrl: async () => {
          await fetch(
            `${session.redirectUrl}?code=test-code&state=expected-state&state=expected-state`,
          );
        },
      });
      expect(recordCallbackStateCount).toHaveBeenCalledExactlyOnceWith(2);
    } finally {
      await session.stop();
    }
  });

  it("records repeated state parameters even when the first value differs", async () => {
    const session = await createInteractiveAuthorizationSession();
    const recordCallbackStateCount = vi.fn();

    try {
      const resultPromise = session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        expectedState: "expected-state",
        timeoutMs: 2_000,
        recordCallbackStateCount,
        openUrl: async () => {
          await fetch(
            `${session.redirectUrl}?code=test-code&state=other-state&state=expected-state`,
          );
        },
      });
      await expect(resultPromise).rejects.toThrow(
        /Authorization state mismatch/,
      );
      expect(recordCallbackStateCount).toHaveBeenCalledExactlyOnceWith(2);
    } finally {
      await session.stop();
    }
  });

  it("records repeated state parameters even when none match expectedState", async () => {
    const session = await createInteractiveAuthorizationSession();
    const recordCallbackStateCount = vi.fn();

    try {
      const resultPromise = session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        expectedState: "expected-state",
        timeoutMs: 2_000,
        recordCallbackStateCount,
        openUrl: async () => {
          await fetch(
            `${session.redirectUrl}?code=test-code&state=wrong-a&state=wrong-b`,
          );
        },
      });
      await expect(resultPromise).rejects.toThrow(
        /Authorization state mismatch/,
      );
      expect(recordCallbackStateCount).toHaveBeenCalledExactlyOnceWith(2);
    } finally {
      await session.stop();
    }
  });

  it.each([
    {
      failure: "an OAuth error",
      query: "error=access_denied&state=expected-state",
      rejection: /access_denied/,
    },
    {
      failure: "a missing code",
      query: "state=expected-state",
      rejection: /without a code or error parameter/,
    },
    {
      failure: "a state mismatch",
      query: "code=test-code&state=wrong-state",
      rejection: /Authorization state mismatch/,
    },
  ])(
    "records the callback's iss before $failure fails sign-in (S306)",
    async ({ query, rejection }) => {
      const session = await createInteractiveAuthorizationSession();
      const recordCallbackIss = vi.fn();

      try {
        const resultPromise = session.authorize({
          authorizationUrl: "https://auth.example.com/authorize",
          expectedState: "expected-state",
          timeoutMs: 2_000,
          recordCallbackIss,
          openUrl: async () => {
            await fetch(
              `${session.redirectUrl}?${query}&iss=https%3A%2F%2Fauth.example.com`,
            );
          },
        });
        await expect(resultPromise).rejects.toThrow(rejection);
        expect(recordCallbackIss).toHaveBeenCalledExactlyOnceWith(
          "https://auth.example.com",
        );
      } finally {
        await session.stop();
      }
    },
  );

  it.each([
    {
      callback: "with iss",
      issQuery: "&iss=https%3A%2F%2Fauth.example.com",
      iss: "https://auth.example.com",
    },
    { callback: "without iss", issQuery: "", iss: undefined },
  ])(
    "records the iss of a good callback $callback (S306)",
    async ({ issQuery, iss }) => {
      const session = await createInteractiveAuthorizationSession();
      const recordCallbackIss = vi.fn();

      try {
        const result = await session.authorize({
          authorizationUrl: "https://auth.example.com/authorize",
          expectedState: "expected-state",
          timeoutMs: 2_000,
          recordCallbackIss,
          openUrl: async () => {
            await fetch(
              `${session.redirectUrl}?code=test-code&state=expected-state${issQuery}`,
            );
          },
        });
        expect(result).toEqual({ code: "test-code", ...(iss ? { iss } : {}) });
        expect(recordCallbackIss).toHaveBeenCalledExactlyOnceWith(iss);
      } finally {
        await session.stop();
      }
    },
  );

  it("surfaces OAuth error responses from the callback without waiting for timeout", async () => {
    const session = await createInteractiveAuthorizationSession();

    try {
      const resultPromise = session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        timeoutMs: 10_000,
        openUrl: async () => {
          const response = await fetch(
            `${session.redirectUrl}?error=access_denied&error_description=User+rejected+%3Caccess%3E`
          );
          expect(response.status).toBe(400);
          expect(response.headers.get("content-type")).toContain("text/html");

          const html = await response.text();
          expect(html).toContain("Authorization failed");
          expect(html).toContain("Return to the terminal for details.");
          expect(html).toContain("access_denied: User rejected &lt;access&gt;");
        },
      });

      await expect(resultPromise).rejects.toThrow(
        /access_denied: User rejected <access>/
      );
    } finally {
      await session.stop().catch(() => undefined);
    }
  });

  it("rejects callbacks missing both code and error without hanging", async () => {
    const session = await createInteractiveAuthorizationSession();

    try {
      const resultPromise = session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        timeoutMs: 10_000,
        openUrl: async () => {
          const response = await fetch(`${session.redirectUrl}?state=no-code`);
          expect(response.status).toBe(400);
          expect(response.headers.get("content-type")).toContain("text/html");

          const html = await response.text();
          expect(html).toContain("Authorization incomplete");
          expect(html).toContain(
            "No authorization code was included in the callback."
          );
        },
      });

      await expect(resultPromise).rejects.toThrow(
        /without a code or error parameter/
      );
    } finally {
      await session.stop().catch(() => undefined);
    }
  });

  it("returns an error page when the callback state does not match", async () => {
    const session = await createInteractiveAuthorizationSession();

    try {
      const resultPromise = session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        expectedState: "expected-state",
        timeoutMs: 10_000,
        openUrl: async () => {
          const response = await fetch(
            `${session.redirectUrl}?code=test-code&state=wrong-state`
          );
          expect(response.status).toBe(400);
          expect(response.headers.get("content-type")).toContain("text/html");

          const html = await response.text();
          expect(html).toContain("Authorization failed");
          expect(html).toContain("Authorization state mismatch.");
          expect(html).not.toContain("Authorization complete");
        },
      });

      await expect(resultPromise).rejects.toThrow(
        /Authorization state mismatch/
      );
    } finally {
      await session.stop().catch(() => undefined);
    }
  });

  it("opens the browser with a node-native system command", async () => {
    const child = new EventEmitter() as EventEmitter & {
      unref: jest.Mock;
    };
    child.unref = vi.fn();

    childProcessMocks.spawn.mockImplementation(() => {
      process.nextTick(() => {
        child.emit("spawn");
      });
      return child;
    });

    await openUrlInBrowser("https://auth.example.com/authorize");

    expect(childProcessMocks.spawn).toHaveBeenCalledTimes(1);
    expect(child.unref).toHaveBeenCalledTimes(1);
    const [command, args, options] = childProcessMocks.spawn.mock.calls[0];

    if (process.platform === "darwin") {
      expect(command).toBe("open");
      expect(args).toEqual(["https://auth.example.com/authorize"]);
    } else if (process.platform === "win32") {
      expect(command).toBe("rundll32");
      expect(args).toEqual([
        "url.dll,FileProtocolHandler",
        "https://auth.example.com/authorize",
      ]);
    } else {
      expect(command).toBe("xdg-open");
      expect(args).toEqual(["https://auth.example.com/authorize"]);
    }

    expect(options).toMatchObject({
      detached: true,
      stdio: "ignore",
    });
  });

  it("never hands a server-chosen URL to cmd.exe on Windows", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "win32" });
    const child = new EventEmitter() as EventEmitter & {
      unref: jest.Mock;
    };
    child.unref = vi.fn();
    childProcessMocks.spawn.mockImplementation(() => {
      process.nextTick(() => {
        child.emit("spawn");
      });
      return child;
    });

    try {
      // `&` is a command separator to cmd.exe; here it must stay in one arg.
      const url = "https://auth.example.com/authorize?a=1#&calc.exe";
      await openUrlInBrowser(url);

      const [command, args] = childProcessMocks.spawn.mock.calls.at(-1)!;
      expect(command).toBe("rundll32");
      expect(args).toEqual(["url.dll,FileProtocolHandler", url]);
    } finally {
      Object.defineProperty(process, "platform", platform!);
    }
  });

  it("refuses to open a URL that is not a web page", async () => {
    childProcessMocks.spawn.mockClear();

    await expect(
      openUrlInBrowser("file:///C:/Windows/System32/calc.exe")
    ).rejects.toThrow(/non-HTTP URL/);
    expect(childProcessMocks.spawn).not.toHaveBeenCalled();
  });
});

describe("interactive authorization cancellation", () => {
  it("rejects promptly with the abort reason even when opening the browser hangs", async () => {
    const session = await createInteractiveAuthorizationSession();
    const controller = new AbortController();
    const reason = new Error("Run timed out after 1 seconds");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    try {
      const pending = session.authorize({
        authorizationUrl: "https://auth.example.com/authorize",
        timeoutMs: 300_000,
        signal: controller.signal,
        openUrl: () => new Promise<void>(() => {}),
      });
      const rejected = expect(pending).rejects.toBe(reason);
      controller.abort(reason);
      await rejected;
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    } finally {
      await session.stop();
    }
    await expect(fetch(session.redirectUrl)).rejects.toThrow();
  });

  it("does not open a browser for an already aborted signal", async () => {
    const session = await createInteractiveAuthorizationSession();
    const reason = new Error("cancelled");
    const openUrl = vi.fn();
    try {
      await expect(
        session.authorize({
          authorizationUrl: "https://auth.example.com/authorize",
          timeoutMs: 300_000,
          signal: AbortSignal.abort(reason),
          openUrl,
        })
      ).rejects.toBe(reason);
      expect(openUrl).not.toHaveBeenCalled();
    } finally {
      await session.stop();
    }
  });
});
