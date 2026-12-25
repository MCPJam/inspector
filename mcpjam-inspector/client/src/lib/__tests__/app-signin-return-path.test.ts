import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_SIGN_IN_RETURN_PATH_TTL_MS,
  captureAppSignInReturnPath,
  clearAppSignInReturnPath,
  consumeAppSignInReturnPath,
  queueProjectSignInReturnPath,
  readAppSignInReturnPath,
  writeAppSignInReturnPath,
} from "../app-signin-return-path";

const A = "k5700000000000000000000000a";
const NOW = 1_700_000_000_000;

describe("generic app sign-in return path", () => {
  it("restores the standalone card confirmation without a bearer in the return path", () => {
    writeAppSignInReturnPath("/redeem", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBe("/redeem");
  });
  it("restores the scanned campaign when sign-in state is missing", () => {
    writeAppSignInReturnPath("/redeem?campaign=talk-123&code=private", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBe("/redeem?campaign=talk-123");
    expect(readAppSignInReturnPath(NOW)).toBeNull();
  });
  it("restores an access request page with the email's decision and via", () => {
    writeAppSignInReturnPath("/access-requests/req_1?decision=decline", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBe(
      "/access-requests/req_1?decision=decline",
    );
    writeAppSignInReturnPath(
      "/access-requests/req_1?decision=approve&via=email&extra=1",
      NOW,
    );
    expect(consumeAppSignInReturnPath(NOW)).toBe(
      "/access-requests/req_1?decision=approve&via=email",
    );
    writeAppSignInReturnPath("/access-requests/req_1?via=bell", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBe(
      "/access-requests/req_1?via=bell",
    );
  });
  it("restores an upgrade link with only its own query", () => {
    writeAppSignInReturnPath(
      "/upgrade?plan=team&interval=monthly&org=org_1&source=plans&return=%2Fevals&x=1",
      NOW,
    );
    expect(consumeAppSignInReturnPath(NOW)).toBe(
      "/upgrade?plan=team&interval=monthly&source=plans&org=org_1&return=%2Fevals",
    );
  });
  it("keeps only a valid decision on an access request page", () => {
    writeAppSignInReturnPath(
      "/access-requests/req_1?decision=approve&x=1",
      NOW,
    );
    expect(consumeAppSignInReturnPath(NOW)).toBe(
      "/access-requests/req_1?decision=approve",
    );
    writeAppSignInReturnPath("/access-requests/req_1?decision=delete", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBe("/access-requests/req_1");
    writeAppSignInReturnPath("/access-requests/req_1/extra", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBeNull();
  });
  it("restores an access request page opened with a trailing slash", () => {
    writeAppSignInReturnPath("/access-requests/req_1/?decision=approve", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBe(
      "/access-requests/req_1?decision=approve",
    );
  });
  it("keeps manual entry when sign-in state is missing", () => {
    writeAppSignInReturnPath("/redeem?manual=1&campaign=talk-123", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBe(
      "/redeem?manual=1&campaign=talk-123",
    );
  });
  beforeEach(() => {
    clearAppSignInReturnPath();
  });

  it("restores the COMPLETE canonical URL, project segment and all", () => {
    // Postcondition 7: signing in from a project link returns to that link,
    // not to the app's front door with a project resolved from storage.
    writeAppSignInReturnPath(`/p/${A}/evals/suite/s1?view=runs#case-3`, NOW);
    expect(readAppSignInReturnPath(NOW)).toBe(
      `/p/${A}/evals/suite/s1?view=runs#case-3`,
    );
  });

  it("captures path, search and hash from the current location", () => {
    window.history.replaceState({}, "", `/p/${A}/servers?a=1#b`);
    captureAppSignInReturnPath();
    expect(readAppSignInReturnPath()).toBe(`/p/${A}/servers?a=1#b`);
  });

  it("captures and restores an organization billing page URL", () => {
    window.history.replaceState(
      {},
      "",
      "/organizations/org_1/billing?tab=invoices#history",
    );
    captureAppSignInReturnPath();
    expect(consumeAppSignInReturnPath()).toBe(
      "/organizations/org_1/billing?tab=invoices#history",
    );
  });

  it("queues scoped AuthKit returns but leaves unscoped returns immediate", () => {
    const path = `/p/${A}/evals?view=runs#case-3`;
    expect(queueProjectSignInReturnPath(path)).toBe(true);
    expect(readAppSignInReturnPath()).toBe(path);

    clearAppSignInReturnPath();
    expect(queueProjectSignInReturnPath("/servers")).toBe(false);
    expect(readAppSignInReturnPath()).toBeNull();
  });

  it("does not report a queued return when session storage is unavailable", () => {
    vi.stubGlobal("sessionStorage", undefined);
    try {
      expect(queueProjectSignInReturnPath(`/p/${A}/servers`)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not report a queued return when storage rejects the write", () => {
    const setItem = vi
      .spyOn(Object.getPrototypeOf(sessionStorage), "setItem")
      .mockImplementation(() => {
        throw new Error("storage unavailable");
      });
    try {
      expect(queueProjectSignInReturnPath(`/p/${A}/servers`)).toBe(false);
    } finally {
      setItem.mockRestore();
    }
  });

  it("is consumed exactly once", () => {
    // A path left in storage outlives this sign-in and hijacks the next one.
    writeAppSignInReturnPath("/servers", NOW);
    expect(consumeAppSignInReturnPath(NOW)).toBe("/servers");
    expect(consumeAppSignInReturnPath(NOW)).toBeNull();
  });

  it("expires", () => {
    writeAppSignInReturnPath("/servers", NOW);
    expect(
      readAppSignInReturnPath(NOW + APP_SIGN_IN_RETURN_PATH_TTL_MS - 1),
    ).toBe("/servers");
    expect(
      readAppSignInReturnPath(NOW + APP_SIGN_IN_RETURN_PATH_TTL_MS + 1),
    ).toBeNull();
  });

  it("refuses anything that could leave this origin", () => {
    for (const hostile of [
      "https://evil.example/servers",
      "//evil.example/servers",
      "javascript:alert(1)",
      "/\\evil.example",
    ]) {
      writeAppSignInReturnPath(hostile, NOW);
      expect(readAppSignInReturnPath(NOW), hostile).toBeNull();
    }
  });

  it("refuses a stored value rewritten after the fact", () => {
    // sessionStorage is writable by anything on the origin, so the value is
    // re-validated on the way OUT, not only on the way in.
    writeAppSignInReturnPath("/servers", NOW);
    sessionStorage.setItem(
      "mcpjam_app_signin_return_path_v1",
      JSON.stringify({ path: "https://evil.example", storedAt: NOW }),
    );
    expect(readAppSignInReturnPath(NOW)).toBeNull();
  });

  it("does not store the sign-in entry points themselves", () => {
    // Restoring one of these would loop the user back into the flow they
    // just completed.
    for (const path of [
      "/callback",
      "/login",
      "/oauth/callback/debug",
      "/",
      "/?x=1",
    ]) {
      writeAppSignInReturnPath(path, NOW);
      expect(readAppSignInReturnPath(NOW), path).toBeNull();
    }
  });

  it("survives a corrupt or legacy stored value", () => {
    sessionStorage.setItem("mcpjam_app_signin_return_path_v1", "not json");
    expect(readAppSignInReturnPath(NOW)).toBeNull();
    sessionStorage.setItem("mcpjam_app_signin_return_path_v1", '"/servers"');
    expect(readAppSignInReturnPath(NOW)).toBeNull();
  });
});
