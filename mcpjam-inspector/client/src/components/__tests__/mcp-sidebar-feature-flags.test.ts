import { describe, it, expect } from "vitest";
import { WEBMCP_INSPECTOR_FEATURE_FLAG } from "../../hooks/useWebmcpInspectorEnabled";
import {
  applyBillingGateNavState,
  filterByFeatureFlags,
  getHostedNavigationSections,
  navigationSections,
  SIDEBAR_RESOLVED_FLAG_KEYS,
} from "../mcp-sidebar";

const FakeIcon = () => null;

const makeSections = () => [
  {
    id: "main",
    items: [
      { title: "Always Visible", url: "#always", icon: FakeIcon },
      {
        title: "Testing",
        url: "/evals",
        icon: FakeIcon,
      },
    ],
  },
];

describe("filterByFeatureFlags", () => {
  it("treats a missing flag as disabled", () => {
    const result = filterByFeatureFlags(makeSections(), {});
    const titles = result[0].items.map((i) => i.title);
    expect(titles).toContain("Always Visible");
    expect(titles).toContain("Testing");
  });

  it("hides featureFlag items when flag is off", () => {
    const result = filterByFeatureFlags(
      [
        {
          id: "main",
          items: [
            { title: "Always Visible", url: "#always", icon: FakeIcon },
            {
              title: "Registry",
              url: "#registry",
              icon: FakeIcon,
              featureFlag: "registry-enabled",
            },
          ],
        },
      ],
      { "registry-enabled": false },
    );
    const titles = result[0].items.map((i) => i.title);
    expect(titles).toEqual(["Always Visible"]);
  });

  it("keeps Testing visible when unrelated flags are on", () => {
    const result = filterByFeatureFlags(makeSections(), {
      "registry-enabled": true,
    });
    const titles = result[0].items.map((i) => i.title);
    expect(titles).toContain("Always Visible");
    expect(titles).toContain("Testing");
  });

  it("removes empty sections", () => {
    const sections = [
      {
        id: "flagged-only",
        items: [
          {
            title: "Gated",
            url: "#gated",
            icon: FakeIcon,
            featureFlag: "some-flag",
          },
        ],
      },
    ];
    const result = filterByFeatureFlags(sections, { "some-flag": false });
    expect(result).toHaveLength(0);
  });

  it("passes through items with no flag metadata", () => {
    const sections = [
      {
        id: "plain",
        items: [{ title: "Plain", url: "#plain", icon: FakeIcon }],
      },
    ];
    const result = filterByFeatureFlags(sections, {});
    expect(result[0].items).toHaveLength(1);
    expect(result[0].items[0].title).toBe("Plain");
  });

  it("ships Evaluate as one flat, unflagged item (Runs is an in-page mode)", () => {
    const items = navigationSections.flatMap((section) => section.items);
    const evaluate = items.filter((item) => item.url === "/evaluate");
    expect(evaluate).toHaveLength(1);
    expect(evaluate[0]).toMatchObject({
      title: "Evaluate",
      url: "/evaluate",
      billingFeature: "evals",
    });
    expect(evaluate[0].featureFlag).toBeUndefined();
    expect(evaluate[0].hiddenByFlag).toBeUndefined();
    expect(evaluate[0]).not.toHaveProperty("items");
    expect(
      items.some(({ url }) => /^\/(evaluate|evals)\/runs(?:\/|$)/.test(url)),
    ).toBe(false);
  });

  it("declares Evals Preview as a gated sibling of Evaluate", () => {
    const section = navigationSections.find(({ items }) =>
      items.some(({ url }) => url === "/evaluate"),
    );
    expect(
      section?.items.filter(({ url }) => url === "/evaluate/preview"),
    ).toMatchObject([
      {
        title: "Evals Preview",
        url: "/evaluate/preview",
        featureFlag: "evals-preview",
      },
    ]);
  });

  it.each([
    ["off", false],
    ["unresolved", undefined],
    ["enabled", true],
  ] as const)("filters the real Evaluate items when Preview is %s", (_label, flag) => {
    const visible = filterByFeatureFlags(
      navigationSections,
      flag === undefined ? {} : { "evals-preview": flag },
    )
      .flatMap(({ items }) => items)
      .filter(({ url }) => /^\/evaluate(?:\/|$)/.test(url))
      .map(({ title, url }) => ({ title, url }));
    expect(visible).toEqual([
      { title: "Evaluate", url: "/evaluate" },
      ...(flag ? [{ title: "Evals Preview", url: "/evaluate/preview" }] : []),
    ]);
  });

  it("hides Compatibility when the feature flag is off", () => {
    const result = filterByFeatureFlags(
      [
        {
          id: "others",
          items: [
            {
              title: "Compatibility",
              url: "#compatibility",
              icon: FakeIcon,
              featureFlag: "mcpjam-compatibility",
            },
            {
              title: "OAuth Debugger",
              url: "#oauth-flow",
              icon: FakeIcon,
            },
          ],
        },
      ],
      { "mcpjam-compatibility": false },
    );

    expect(result[0].items.map((item) => item.title)).toEqual([
      "OAuth Debugger",
    ]);
  });

  it("keeps a billing-gated item behind its feature flag", () => {
    const sections = [
      {
        id: "connection",
        items: [
          {
            title: "Scenarios",
            url: "#scenarios",
            icon: FakeIcon,
            featureFlag: "registry-enabled",
            billingFeature: "scenarios" as const,
          },
        ],
      },
    ];

    expect(
      filterByFeatureFlags(sections, { "registry-enabled": true })[0].items,
    ).toEqual([
      {
        title: "Scenarios",
        url: "#scenarios",
        icon: FakeIcon,
        featureFlag: "registry-enabled",
        billingFeature: "scenarios",
      },
    ]);
    expect(
      filterByFeatureFlags(sections, { "registry-enabled": false }),
    ).toHaveLength(0);
  });

  it("marks Scenarios disabled when billing enforcement denies scenarios", () => {
    const result = applyBillingGateNavState(
      [
        {
          id: "connection",
          items: [
            {
              title: "Scenarios",
              url: "/scenarios",
              icon: FakeIcon,
              billingFeature: "scenarios",
            },
          ],
        },
      ],
      {
        gateDenied: { scenarios: true },
        enforcementActive: true,
      },
    );

    expect(result[0].items[0].disabled).toBe(true);
  });
});

describe("declared nav flags are actually resolved", () => {
  it("WebMCP uses the deployment Browser flag, not the legacy flag", () => {
    const titles = (flags: Record<string, boolean>) =>
      filterByFeatureFlags(navigationSections, flags)
        .flatMap((section) => section.items)
        .map((item) => item.title);
    expect(titles({ "webmcp-inspector-enabled": true })).not.toContain(
      "WebMCP",
    );
    expect(titles({ [WEBMCP_INSPECTOR_FEATURE_FLAG]: true })).toContain(
      "WebMCP",
    );
    expect(titles({ [WEBMCP_INSPECTOR_FEATURE_FLAG]: false })).not.toContain(
      "WebMCP",
    );
  });
  // The bug this guards: a nav item can declare `featureFlag: "x"` while the
  // sidebar's `featureFlags` map never sets `x`. `filterByFeatureFlags` then
  // reads `undefined`, hides the item permanently, and — because nothing ever
  // calls the flag — PostHog reports it as never evaluated, which reads like a
  // rollout/targeting problem instead of a missing map entry. Sessions shipped
  // that way and was invisible in production with a correctly-configured flag.
  it("every featureFlag / hiddenByFlag key in navigationSections is in SIDEBAR_RESOLVED_FLAG_KEYS", () => {
    const declared = new Set<string>();
    for (const section of navigationSections) {
      for (const item of section.items) {
        if (item.featureFlag) declared.add(item.featureFlag);
        if (item.hiddenByFlag) declared.add(item.hiddenByFlag);
      }
    }

    const resolved = new Set<string>(SIDEBAR_RESOLVED_FLAG_KEYS);
    const missing = [...declared].filter((key) => !resolved.has(key)).sort();

    expect(missing).toEqual([]);
  });

  it("Sessions is gated by unified-sessions-enabled and appears when it is on", () => {
    const sessionsItem = navigationSections
      .flatMap((section) => section.items)
      .find((item) => item.url === "/sessions");

    expect(sessionsItem).toMatchObject({
      title: "Sessions",
      featureFlag: "unified-sessions-enabled",
    });

    const off = filterByFeatureFlags(navigationSections, {})
      .flatMap((s) => s.items)
      .map((i) => i.title);
    expect(off).not.toContain("Sessions");

    const on = filterByFeatureFlags(navigationSections, {
      "unified-sessions-enabled": true,
    })
      .flatMap((s) => s.items)
      .map((i) => i.title);
    expect(on).toContain("Sessions");
  });

  it("shows only the public Evaluate tab regardless of the retired flag", () => {
    const items = navigationSections.flatMap((section) => section.items);
    expect(items.find((item) => item.url === "/evaluate")).toMatchObject({
      title: "Evaluate", billingFeature: "evals",
    });
    expect(items.find((item) => item.url === "/evaluate")?.featureFlag).toBeUndefined();
    expect(items.find((item) => item.url === "/evals")).toBeUndefined();
    for (const enabled of [undefined, false, true]) {
      const titles = filterByFeatureFlags(
        navigationSections,
        enabled === undefined ? {} : { "evaluate-enabled": enabled },
      )
        .flatMap((section) => section.items).map((item) => item.title);
      expect(titles).toContain("Evaluate");
      expect(titles).not.toContain("Evaluate (Legacy)");
      expect(titles).not.toContain("Ding Dong");
    }
  });
});

describe("applyBillingGateNavState", () => {
  it("keeps billed items enabled when enforcement is inactive", () => {
    const result = applyBillingGateNavState(
      [
        {
          id: "main",
          items: [
            {
              title: "Testing",
              url: "/evals",
              icon: FakeIcon,
              billingFeature: "evals",
            },
          ],
        },
      ],
      {
        gateDenied: { evals: true },
        enforcementActive: false,
      },
    );

    expect(result[0].items[0].disabled).not.toBe(true);
  });

  it("marks billed items disabled when enforcement is active and the gate denies access", () => {
    const result = applyBillingGateNavState(
      [
        {
          id: "main",
          items: [
            {
              title: "Testing",
              url: "/evals",
              icon: FakeIcon,
              billingFeature: "evals",
            },
            {
              title: "Servers",
              url: "#servers",
              icon: FakeIcon,
            },
          ],
        },
      ],
      {
        gateDenied: { evals: true },
        enforcementActive: true,
      },
    );

    const evalItem = result[0].items.find((i) => i.title === "Testing");
    const servers = result[0].items.find((i) => i.title === "Servers");
    expect(evalItem?.disabled).toBe(true);
    expect(servers?.disabled).not.toBe(true);
  });
});

describe("getHostedNavigationSections", () => {
  it("drops hosted-blocked tabs and keeps hosted-capable ones", () => {
    const result = getHostedNavigationSections([
      {
        id: "others",
        items: [
          // Tracing is the one surface hosted cannot serve (its live feed
          // comes from the local Inspector's RPC bus), so it is the one item
          // dropped here.
          { title: "Tracing", url: "#tracing", icon: FakeIcon },
          { title: "Tasks", url: "#tasks", icon: FakeIcon },
          {
            title: "Testing",
            url: "/evals",
            icon: FakeIcon,
            billingFeature: "evals",
          },
          { title: "Conformance", url: "#conformance", icon: FakeIcon },
          { title: "OAuth Debugger", url: "#oauth-flow", icon: FakeIcon },
          { title: "XAA Debugger", url: "#xaa-flow", icon: FakeIcon },
        ],
      },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].items).toEqual([
      // Everything else survives: the filter is a block list now, so a tab
      // nobody thought to list is reachable rather than silently missing.
      { title: "Tasks", url: "#tasks", icon: FakeIcon },
      {
        title: "Testing",
        url: "/evals",
        icon: FakeIcon,
        billingFeature: "evals",
      },
      { title: "Conformance", url: "#conformance", icon: FakeIcon },
      {
        title: "OAuth Debugger",
        url: "#oauth-flow",
        icon: FakeIcon,
      },
      {
        title: "XAA Debugger",
        url: "#xaa-flow",
        icon: FakeIcon,
      },
    ]);
  });

  it("keeps Testing visible in hosted", () => {
    const hostedSections = getHostedNavigationSections([
      {
        id: "mcp-apps",
        items: [
          {
            title: "Testing",
            url: "/evals",
            icon: FakeIcon,
          },
        ],
      },
    ]);

    const visibleSections = filterByFeatureFlags(hostedSections, {});

    expect(visibleSections[0].items.map((item) => item.title)).toEqual([
      "Testing",
    ]);
  });

  it("keeps the Evaluate entry in hosted mode", () => {
    const hostedSections = getHostedNavigationSections([
      {
        id: "mcp-apps",
        items: [
          {
            title: "Evaluate",
            url: "#evals",
            icon: FakeIcon,
            billingFeature: "evals",
          },
        ],
      },
    ]);

    expect(hostedSections[0].items).toEqual([
      {
        title: "Evaluate",
        url: "#evals",
        icon: FakeIcon,
        billingFeature: "evals",
      },
    ]);
  });
});

describe("Skills is no longer a sidebar item", () => {
  // Skills moved into Connect as a fourth tab (Servers | Client | Computer |
  // Skills); the sidebar has no Skills entry in either mode, and the hosted
  // filter must not resurrect one.
  it("has no /skills item in any section, local or hosted", () => {
    const skillsItems = (sections: typeof navigationSections) =>
      sections.flatMap((section) =>
        section.items.filter(
          (item) => item.url.replace(/^[#/]+/, "") === "skills",
        ),
      );

    const hosted = getHostedNavigationSections(navigationSections);
    expect(skillsItems(navigationSections)).toEqual([]);
    expect(skillsItems(hosted)).toEqual([]);
  });
});

// The sidebar uses `featureFlag` to keep "Connect" visible and `hiddenByFlag`
// to swap "Servers" out. The "hosts-enabled" map entry is auth-driven (the
// PostHog rollout finished and the flag was removed): signed-in users get
// Connect, signed-out users keep the legacy Servers item.
describe("filterByFeatureFlags (Connect/Servers swap)", () => {
  const connectAndServers = () => [
    {
      id: "connection",
      items: [
        {
          title: "Connect",
          url: "/servers",
          icon: FakeIcon,
          featureFlag: "hosts-enabled",
        },
        {
          title: "Servers",
          url: "/servers",
          icon: FakeIcon,
          hiddenByFlag: "hosts-enabled",
        },
      ],
    },
  ];

  it("shows Connect (and hides legacy Servers) when authenticated", () => {
    const result = filterByFeatureFlags(connectAndServers(), {
      "hosts-enabled": true,
    });
    expect(result[0].items.map((i) => i.title)).toEqual(["Connect"]);
  });

  it("falls back to legacy Servers until the user signs in", () => {
    const result = filterByFeatureFlags(connectAndServers(), {
      "hosts-enabled": false,
    });
    expect(result[0].items.map((i) => i.title)).toEqual(["Servers"]);
  });

  it("real navigationSections: exactly one /servers item is visible per flag state, never both", () => {
    const authed = filterByFeatureFlags(navigationSections, {
      "hosts-enabled": true,
    });
    const signedOut = filterByFeatureFlags(navigationSections, {
      "hosts-enabled": false,
    });

    const serversTitles = (sections: typeof navigationSections) =>
      sections
        .flatMap((s) => s.items)
        .filter((i) => i.url.replace(/^[#/]+/, "") === "servers")
        .map((i) => i.title);

    expect(serversTitles(authed)).toEqual(["Connect"]);
    expect(serversTitles(signedOut)).toEqual(["Servers"]);
  });
});

/**
 * Swarms and User Testing carry no feature flag. REEV-6's route gate decides
 * what a visitor gets — a guest the preview, a member the real tab — so the
 * sidebar has to show both items to a signed-out visitor too.
 */
describe("Swarms and User Testing are not flag-gated or sign-in-gated (REEV-6)", () => {
  const MEASURE_ITEMS = ["User Testing", "Swarms"];

  it("shows both items with no flag resolved", () => {
    const titles = filterByFeatureFlags(navigationSections, {})
      .flatMap((section) => section.items)
      .map((item) => item.title);

    for (const title of MEASURE_ITEMS) {
      expect(titles).toContain(title);
    }
  });

  // They stay CLICKABLE for a plan-locked org rather than disabled: the tab
  // shows the upsell, which is a better answer than a greyed-out row.
  it("keeps its billingFeature, so the upsell still knows what to sell", () => {
    const items = navigationSections
      .flatMap((section) => section.items)
      .filter((item) => MEASURE_ITEMS.includes(item.title));

    for (const item of items) {
      expect(item.billingFeature).toBe("scenarios");
    }
  });
});


describe("Events rollout navigation", () => {
  it.each([
    { sections: navigationSections },
    { sections: getHostedNavigationSections(navigationSections) },
  ])(
    "shows Inspect Events only with mcp-events-enabled",
    ({ sections }) => {
      const eventUrls = (flags: Record<string, boolean>) =>
        filterByFeatureFlags(sections, flags)
          .flatMap((section) => section.items)
          .filter((item) => item.url === "/events" || item.url === "/triggers")
          .map((item) => item.url);

      expect(eventUrls({})).toEqual([]);
      expect(eventUrls({ "mcp-events-enabled": false })).toEqual([]);
      expect(eventUrls({ "mcp-events-enabled": true })).toEqual(["/events"]);
    },
  );
});

describe("Climb nav item", () => {
  const titlesUnder = (flags: Record<string, boolean>) =>
    filterByFeatureFlags(navigationSections, flags)
      .find((section) => section.id === "measure")
      ?.items.map((item) => item.title);

  it("keeps Evaluate and hides only the duplicate Climb destination", () => {
    const flags = { "climbs-enabled": true, "evals-preview": true };
    expect(titlesUnder(flags)).toContain("Climb");
    const titles = titlesUnder({ ...flags, "preview-experiments": true });
    expect(titles).toContain("Evaluate");
    expect(titles).toContain("Evals Preview");
    expect(titles).not.toContain("Climb");
  });

  it("sits right after Sessions under Measure, only with climbs-enabled", () => {
    const on = titlesUnder({
      "unified-sessions-enabled": true,
      "climbs-enabled": true,
    });
    expect(on?.[on.indexOf("Sessions") + 1]).toBe("Climb");
    expect(titlesUnder({ "climbs-enabled": false })).not.toContain("Climb");
  });
});

describe("Reports nav item", () => {
  const measureItems = (flags: Record<string, boolean>) =>
    filterByFeatureFlags(navigationSections, flags).find(
      (section) => section.id === "measure",
    )?.items ?? [];

  it("sits between Sessions and Climb under Measure, only with evaluation-reports", () => {
    const on = measureItems({
      "unified-sessions-enabled": true,
      "evaluation-reports": true,
      "climbs-enabled": true,
    }).map((item) => item.title);
    expect(
      on.slice(on.indexOf("Sessions"), on.indexOf("Sessions") + 3),
    ).toEqual(["Sessions", "Reports", "Climb"]);
    expect(
      measureItems({ "evaluation-reports": false }).map((item) => item.title),
    ).not.toContain("Reports");
  });

  it("links to /reports with a Beta badge", () => {
    const reports = measureItems({ "evaluation-reports": true }).find(
      (item) => item.title === "Reports",
    );
    expect(reports).toMatchObject({ url: "/reports", badge: "Beta" });
  });
});
