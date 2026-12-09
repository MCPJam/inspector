import { describe, expect, it } from "vitest";
import { CHECK_ERAS, MCP_CHECK_IDS } from "@mcpjam/sdk/browser";
import { runnableSelection } from "@/hooks/use-conformance-run";
import {
  checkCatalogs,
  withOAuthStep,
  withOAuthSuite,
  withPicked,
} from "../ConformanceCheckPicker";
import {
  OAUTH_ADVICE_CATALOG,
  OAUTH_SCORABLE_CATALOG,
  TASKS_ADVICE_CATALOG,
  oauthCatalog,
  protocolAdviceCatalog,
} from "../conformance-catalogs";

const modernOnly = MCP_CHECK_IDS.filter(
  (id) => !(CHECK_ERAS[id] as readonly string[]).includes("legacy"),
);

it.each(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] as const)(
  "shows the embedded resource MIME, text-or-blob, prompt image and audio, and resource URI checks in the protocol picker for %s",
  (version) => {
    expect(checkCatalogs(version).protocol).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "prompt-image-data-base64",
          title: "Prompt Image Data Base64",
        }),
        expect.objectContaining({
          id: "prompt-audio-data-base64",
          title: "Prompt Audio Data Base64",
        }),
        expect.objectContaining({
          id: "prompt-image-mime-type-valid",
          title: "Prompt Image MIME Type Valid",
        }),
        expect.objectContaining({
          id: "prompt-audio-mime-type-valid",
          title: "Prompt Audio MIME Type Valid",
        }),
        expect.objectContaining({
          id: "prompt-embedded-resource-mime-type",
          title: "Prompt Embedded Resource MIME Type Present",
        }),
        expect.objectContaining({
          id: "prompt-embedded-resource-text-or-blob",
          title: "Prompt Embedded Resource Text Or Blob",
        }),
        expect.objectContaining({
          id: "resource-uri-valid",
          title: "Resource URI Valid",
        }),
      ]),
    );
  },
);

describe("withPicked", () => {
  it("keeps the checks a version pin hides", () => {
    const pinned = checkCatalogs("2025-11-25").protocol;
    const next = withPicked({}, "protocol", pinned, ["ping"], false);

    expect(next.protocol).not.toContain("ping");
    // Unticking one legacy check must not drop every newer-version check.
    expect(modernOnly.length).toBeGreaterThan(0);
    for (const id of modernOnly) expect(next.protocol).toContain(id);
  });

  it("goes back to the whole suite once everything is picked", () => {
    const pinned = checkCatalogs("2025-11-25").protocol;
    const without = withPicked({}, "protocol", pinned, ["ping"], false);
    expect(
      withPicked(without, "protocol", pinned, ["ping"], true).protocol,
    ).toBeUndefined();
  });
});

describe("protocol advice picks", () => {
  it("lists only the advice a pinned version can give", () => {
    const legacy = protocolAdviceCatalog("2025-11-25").map((entry) => entry.id);
    expect(legacy).not.toContain("readiness-log-level-filtering");
    expect(legacy).not.toContain("readiness-tool-order-deterministic");
    expect(
      protocolAdviceCatalog("2026-07-28").map((entry) => entry.id),
    ).toEqual(
      expect.arrayContaining([
        "readiness-log-level-filtering",
        "readiness-tool-order-deterministic",
      ]),
    );
    // Auto lists all of it and tags the era-only ones.
    expect(
      protocolAdviceCatalog("auto").find(
        (entry) => entry.id === "readiness-log-level-filtering",
      )?.note,
    ).toBe("modern only");
  });

  it("keeps the advice a pin hides, and goes back to all of it", () => {
    const pinned = protocolAdviceCatalog("2025-11-25");
    const without = withPicked(
      {},
      "protocolAdvice",
      pinned,
      ["readiness-session-termination"],
      false,
    );
    expect(without.protocolAdvice).not.toContain(
      "readiness-session-termination",
    );
    expect(without.protocolAdvice).toContain("readiness-log-level-filtering");
    expect(
      withPicked(
        without,
        "protocolAdvice",
        pinned,
        ["readiness-session-termination"],
        true,
      ).protocolAdvice,
    ).toBeUndefined();
  });

  it("keeps an empty list, which runs no advice", () => {
    const all = protocolAdviceCatalog("auto");
    const none = withPicked(
      {},
      "protocolAdvice",
      all,
      all.map((entry) => entry.id),
      false,
    );
    expect(none.protocolAdvice).toEqual([]);
    expect(runnableSelection(none, "2026-07-28")?.protocolAdvice).toEqual([]);
  });
});

describe("Tasks and OAuth advice picks", () => {
  it("picks each suite's advice in its own list", () => {
    const tasks = withPicked(
      {},
      "tasksAdvice",
      TASKS_ADVICE_CATALOG,
      ["tasks-readiness-failed-status-message"],
      false,
    );
    expect(tasks.tasksAdvice).toEqual([
      "tasks-readiness-unknown-task-id-mutations",
    ]);
    expect(tasks.protocolAdvice).toBeUndefined();

    const oauth = withPicked(
      {},
      "oauthAdvice",
      OAUTH_ADVICE_CATALOG,
      ["readiness-oauth-iss-advertised"],
      false,
    );
    expect(oauth.oauthAdvice).toEqual([]);
    expect(
      withPicked(
        oauth,
        "oauthAdvice",
        OAUTH_ADVICE_CATALOG,
        ["readiness-oauth-iss-advertised"],
        true,
      ).oauthAdvice,
    ).toBeUndefined();
  });

  it("no longer lists the iss advice under Protocol", () => {
    expect(
      protocolAdviceCatalog("auto").map((entry) => entry.id),
    ).not.toContain("readiness-oauth-iss-advertised");
  });
});

describe("runnableSelection", () => {
  it("maps a saved Tasks check rename before filtering and deduplicates it", () => {
    const saved = JSON.parse(
      '{"tasks":["tasks-input-required-update-completes","tasks-update-ack-shape","unknown"]}',
    );
    expect(runnableSelection(saved, "auto")?.tasks).toEqual([
      "tasks-update-ack-shape",
    ]);
    expect(
      runnableSelection(
        JSON.parse('{"tasks":["tasks-input-required-update-completes"]}'),
        "auto",
      )?.tasks,
    ).toEqual(["tasks-update-ack-shape"]);
  });
  it("picks the check that replaced a saved retired advice", () => {
    const saved = JSON.parse(
      '{"protocol":["ping"],"protocolAdvice":["readiness-protocol-version-header-required","readiness-server-identity"]}',
    );
    const selection = runnableSelection(saved, "auto");
    expect(selection?.protocol).toEqual([
      "ping",
      "modern-missing-version-header-rejected",
    ]);
    expect(selection?.protocolAdvice).toEqual(["readiness-server-identity"]);
    // An empty protocol list leaves the suite out, so the advice adds nothing.
    expect(
      runnableSelection(
        JSON.parse(
          '{"protocol":[],"protocolAdvice":["readiness-protocol-version-header-required"]}',
        ),
        "auto",
      )?.protocol,
    ).toEqual([]);
  });

  it("drops ids this build does not know", () => {
    const selection = runnableSelection(
      {
        protocol: ["ping", "renamed-check"] as never,
        apps: ["gone"] as never,
        oauth: false,
      },
      "auto",
    );
    expect(selection).toEqual({
      protocol: ["ping"],
      apps: [],
      tasks: undefined,
      oauth: false,
    });
  });

  it("drops protocol checks outside a pinned version's era", () => {
    const selection = runnableSelection(
      { protocol: ["ping", ...modernOnly] },
      "2025-11-25",
    );
    expect(selection?.protocol).toEqual(["ping"]);
  });

  it("leaves an absent selection absent", () => {
    expect(runnableSelection(undefined, "auto")).toBeUndefined();
  });

  it("offers and runs the tasks update acknowledgement check", () => {
    // The app sends the answers set under it, so it runs like any other.
    const selection = runnableSelection(
      { tasks: ["tasks-update-ack-shape", "tasks-invalid-task-id-rejected"] },
      "auto",
    );
    // In catalog order.
    expect(selection?.tasks).toEqual([
      "tasks-invalid-task-id-rejected",
      "tasks-update-ack-shape",
    ]);
    expect(checkCatalogs("auto").tasks.map((entry) => entry.id)).toContain(
      "tasks-update-ack-shape",
    );
  });
});

describe("OAuth checks that do not count", () => {
  const ids = OAUTH_SCORABLE_CATALOG.map((entry) => entry.id);

  it("does not enable OAuth when asked to score an always-unscored check", () => {
    const selection = { oauth: false };
    expect(withOAuthStep(selection, "oauth_as_endpoints_https", true)).toBe(
      selection,
    );
  });

  it.each([
    "oauth_authorization_response_single_code",
    "oauth_authorization_response_single_state",
    "oauth_token_response_no_store",
  ])("cannot make always-unscored %s count toward the score", (pendingId) => {
    expect(withOAuthStep({ oauth: false }, pendingId, true)).toEqual({ oauth: false });
    // A main-list check: listed with the new-checks flag off and on.
    for (const newChecks of [false, true]) {
      expect(
        oauthCatalog(newChecks).some((entry) => entry.id === pendingId),
      ).toBe(true);
    }
    expect(ids).not.toContain(pendingId);
  });

  it("records an unchecked OAuth check as unscored, and the flow still runs", () => {
    const next = withOAuthStep({}, ids[0]!, false);
    expect(next).toEqual({ oauth: true, oauthUnscored: [ids[0]] });
    expect(withOAuthStep(next, ids[0]!, true)).toEqual({ oauth: true });
  });

  it("leaves the flow out once no check counts", () => {
    let selection = {};
    for (const id of ids) selection = withOAuthStep(selection, id, false);
    expect(selection).toEqual({ oauth: false });
  });

  it("turns the flow on with only the checked one counting", () => {
    const next = withOAuthStep({ oauth: false }, ids[1]!, true);
    expect(next.oauth).toBe(true);
    expect(next.oauthUnscored).toHaveLength(ids.length - 1);
    expect(next.oauthUnscored).not.toContain(ids[1]);
    expect(next.oauthUnscored).not.toContain("oauth_as_endpoints_https");
  });

  it("puts every check back with the suite's box", () => {
    expect(
      withOAuthSuite({ oauth: true, oauthUnscored: [ids[0]!] }, true),
    ).toEqual({ oauth: true });
  });
});
