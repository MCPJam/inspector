import {
  gradeMCPApps,
  planMCPAppsResourceReads,
  type MCPListedTool,
} from "../../src/apps-conformance/grading.js";
import { MCPAppsConformanceTest } from "../../src/apps-conformance/index.js";
import type {
  MCPAppsCheckId,
  MCPAppsResourceReadOutcome,
} from "../../src/apps-conformance/types.js";
import type {
  MCPReadResourceResult,
  MCPResource,
} from "../../src/mcp-client-manager/index.js";
import { MCPAuthError } from "../../src/mcp-client-manager/errors.js";
import { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import * as operations from "../../src/operations.js";

const HTML = "text/html;profile=mcp-app";

const tools: MCPListedTool[] = [
  {
    name: "show_chart",
    inputSchema: { type: "object" },
    _meta: { ui: { resourceUri: "ui://chart", visibility: ["model"] } },
  },
  {
    name: "old_widget",
    inputSchema: { type: "object" },
    _meta: { "ui/resourceUri": "ui://legacy" },
  },
  { name: "plain", inputSchema: { type: "object" } },
];

const resources: MCPResource[] = [
  { uri: "ui://chart", name: "chart", mimeType: HTML },
  { uri: "ui://orphan", name: "orphan", mimeType: "text/plain" },
];

const reads: Record<string, MCPReadResourceResult | Error> = {
  "ui://chart": {
    contents: [
      {
        uri: "ui://chart",
        mimeType: HTML,
        text: "<!doctype html><html></html>",
        _meta: { ui: { prefersBorder: "yes" } },
      },
    ],
  },
  // The server answers that the resource does not exist (catalog A5.F1).
  "ui://legacy": Object.assign(new Error("Resource not found"), {
    code: -32002,
  }),
  "ui://orphan": {
    contents: [{ uri: "ui://orphan", mimeType: HTML, text: "hello" }],
  },
};

function readOutcomes(uris: string[]): MCPAppsResourceReadOutcome[] {
  const plan = planMCPAppsResourceReads(tools, resources);
  return uris.map((uri) => {
    const read = reads[uri];
    return {
      uri,
      referencedByTools: plan.uiTools
        .filter((tool) => tool.resourceUri === uri)
        .map((tool) => tool.name),
      listed: plan.listedUiResourceUris.has(uri),
      ...(read instanceof Error ? { error: read } : { result: read }),
    };
  });
}

const withoutDuration = <T extends { durationMs: number }>(checks: T[]) =>
  checks.map(({ durationMs: _durationMs, ...rest }) => rest);

describe("planMCPAppsResourceReads", () => {
  it("reads every referenced and listed UI resource once", () => {
    const plan = planMCPAppsResourceReads(tools, resources);
    expect(plan.uris).toEqual(["ui://chart", "ui://legacy", "ui://orphan"]);
    expect(plan.uiTools.map((tool) => tool.name)).toEqual([
      "show_chart",
      "old_widget",
    ]);
    expect([...plan.listedUiResourceUris]).toEqual([
      "ui://chart",
      "ui://orphan",
    ]);
  });
});

describe("gradeMCPApps", () => {
  it("passes differing URI fields and reports the deprecated field", () => {
    const grading = gradeMCPApps({
      tools: [
        {
          name: "chart",
          inputSchema: { type: "object" },
          _meta: {
            ui: { resourceUri: "ui://chart" },
            "ui/resourceUri": "ui://old",
          },
        },
      ],
      resources: [],
      readOutcomes: [],
      checkIds: ["ui-tool-metadata-valid"],
    });
    expect(grading.checks[0].status).toBe("passed");
    expect(grading.readiness).toEqual([
      expect.objectContaining({ id: "apps-readiness-deprecated-resource-uri" }),
    ]);
    expect(grading.passedAdvice).toEqual([]);
  });

  it.each([
    { permissions: { camera: {}, usb: {} }, status: "passed" },
    { permissions: { usb: { devices: ["keyboard"] } }, status: "passed" },
    { permissions: { usb: {}, camera: true }, status: "failed" },
    { permissions: ["camera"], status: "failed" },
  ])(
    "grades permissions $permissions as $status",
    ({ permissions, status }) => {
      const uri = "ui://chart";
      const { checks } = gradeMCPApps({
        tools,
        resources,
        checkIds: ["ui-resource-meta-valid"],
        readOutcomes: [
          {
            uri,
            listed: true,
            referencedByTools: ["show_chart"],
            result: {
              contents: [{ uri, text: "", _meta: { ui: { permissions } } }],
            },
          },
        ],
      });
      expect(checks[0]?.status).toBe(status);
    }
  );

  it("lists the deprecated-field advice as met when every UI tool uses _meta.ui", () => {
    const modernTools = tools.filter((tool) => tool.name !== "old_widget");
    const grading = gradeMCPApps({
      tools: modernTools,
      resources,
      readOutcomes: [],
      checkIds: ["ui-tool-metadata-valid"],
    });

    expect(grading.readiness).toEqual([]);
    expect(grading.passedAdvice).toEqual([
      {
        id: "apps-readiness-deprecated-resource-uri",
        title: "Deprecated ui/resourceUri Field",
        specStrength: "Deprecation Notice",
      },
    ]);
  });

  it("claims no pass when there are no UI tools to look at", () => {
    const grading = gradeMCPApps({
      tools: [{ name: "plain", inputSchema: { type: "object" } }] as never,
      resources: [],
      readOutcomes: [],
      checkIds: ["ui-tool-metadata-valid"],
    });

    expect(grading.passedAdvice).toEqual([]);
  });

  it("grades lists and reads without a connection", () => {
    const plan = planMCPAppsResourceReads(tools, resources);
    const grading = gradeMCPApps({
      tools,
      resources,
      readOutcomes: readOutcomes(plan.uris),
    });

    expect(
      Object.fromEntries(
        grading.checks.map((check) => [check.id, check.status])
      )
    ).toEqual({
      "ui-tool-metadata-valid": "passed",
      // ui://orphan is listed as text/plain: a SHOULD, so advice, not a fail.
      "ui-listed-resources-valid": "passed",
      "ui-resources-readable": "failed",
      // Both read contents use the Apps mimeType; ui://orphan is not HTML.
      "ui-resource-mime-type-valid": "passed",
      "ui-resource-contents-valid": "failed",
      "ui-resource-meta-valid": "failed",
      // No tool call was given, so no UI tool was called.
      "ui-tool-result-content-present": "skipped",
    });
    expect(grading.readiness.map((warning) => warning.id)).toEqual([
      "apps-readiness-deprecated-resource-uri",
      "apps-readiness-listed-ui-mime-type",
    ]);
    // A tool still uses the flat field, so the advice is not also a pass.
    expect(grading.passedAdvice).toEqual([]);
    expect(grading.discovery).toEqual({
      toolCount: 3,
      uiToolCount: 2,
      listedResourceCount: 2,
      listedUiResourceCount: 2,
      checkedUiResourceCount: 3,
    });
  });

  it.each([
    { label: "resource-only", tools: [], resources: [resources[0]] },
    {
      label: "visibility-only",
      tools: [
        {
          name: "plain",
          inputSchema: { type: "object" },
          _meta: { ui: { visibility: ["model"] } },
        },
      ],
      resources: [],
    },
  ])("keeps UI presence out of scoring for a $label server", (fixture) => {
    const grading = gradeMCPApps({ ...fixture, readOutcomes: [] });
    expect(grading.discovery.uiToolCount).toBe(0);
    expect(grading.discovery.listedUiResourceCount).toBe(
      fixture.resources.length
    );
    expect(grading.checks.map((check) => check.id)).not.toContain(
      "ui-tools-present"
    );
  });

  it.each([
    { visibility: ["model"], status: "passed" },
    { visibility: [], status: "passed" },
    { visibility: ["unknown"], status: "failed" },
    { visibility: [{ toString: 0 }], status: "failed" },
    { visibility: "model", status: "failed" },
  ])(
    "grades visibility-only metadata as $status for $visibility",
    ({ visibility, status }) => {
      const result = gradeMCPApps({
        tools: [
          {
            name: "plain",
            inputSchema: { type: "object" },
            _meta: { ui: { visibility } },
          },
        ],
        resources: [],
        readOutcomes: [],
        checkIds: ["ui-tool-metadata-valid"],
      });
      expect(result.checks[0]?.status).toBe(status);
      if (Array.isArray(visibility) && status === "failed") {
        expect(result.checks[0]?.details?.violations).toEqual([
          'Tool plain _meta.ui.visibility entries must be "model" or "app"',
        ]);
      }
      expect(result.discovery.uiToolCount).toBe(0);
    }
  );

  it("grades only the selected checks", () => {
    const grading = gradeMCPApps({
      tools,
      resources,
      readOutcomes: [],
      checkIds: ["ui-tool-metadata-valid"],
    });
    expect(grading.checks.map((check) => check.id)).toEqual([
      "ui-tool-metadata-valid",
    ]);
  });

  it("skips the tool checks for login when tools/list was refused", () => {
    const grading = gradeMCPApps({
      tools: [],
      toolsError: new MCPAuthError("Unauthorized", 401),
      resources,
      readOutcomes: [],
      checkIds: ["ui-tool-metadata-valid"],
      credentials: { accessToken: "token" },
    });
    expect(
      grading.checks.map((check) => [check.id, check.status, check.skipReason])
    ).toEqual([["ui-tool-metadata-valid", "skipped", "could-not-run"]]);
  });

  it("returns the checks the runner reports for the same server", async () => {
    const manager = new MCPClientManager();
    jest.spyOn(manager, "listTools").mockResolvedValue({ tools });
    jest.spyOn(manager, "listResources").mockResolvedValue({ resources });
    jest
      .spyOn(manager, "readResource")
      .mockImplementation(async (_id, { uri }) => {
        const read = reads[uri];
        if (read instanceof Error) throw read;
        return read;
      });
    const spy = jest
      .spyOn(operations, "withEphemeralClient")
      .mockImplementation(async (_config, fn) => fn(manager, "server"));

    try {
      const result = await new MCPAppsConformanceTest({
        url: "https://example.com/mcp",
        timeout: 1_000,
      }).run();
      const plan = planMCPAppsResourceReads(tools, resources);
      const grading = gradeMCPApps({
        tools,
        resources,
        readOutcomes: readOutcomes(plan.uris),
      });

      expect(withoutDuration(result.checks)).toEqual(
        withoutDuration(grading.checks)
      );
      expect(result.readiness).toEqual(grading.readiness);
      expect(result.discovery).toEqual(grading.discovery);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("ui-listed-resources-valid: the mimeType in resources/list (catalog A4.P2)", () => {
  // Apps apps.mdx:92-96: the listed UIResource's mimeType "SHOULD be
  // text/html;profile=mcp-app". The MUST (apps.mdx:268) is on the content
  // resources/read returns, which ui-resource-contents-valid grades.
  const grade = (listed: MCPResource[]) =>
    gradeMCPApps({
      tools: [],
      resources: listed,
      readOutcomes: [],
      checkIds: ["ui-listed-resources-valid"],
    });
  const verdict = (grading: ReturnType<typeof grade>) =>
    grading.checks.find((check) => check.id === "ui-listed-resources-valid");

  it.each([
    ["another mimeType", "text/html", '"text/html"'],
    ["no mimeType", undefined, "no mimeType"],
  ])(
    "passes a ui:// resource listed with %s, and advises",
    (_label, mimeType, said) => {
      const grading = grade([
        { uri: "ui://chart", name: "chart", ...(mimeType ? { mimeType } : {}) },
      ]);

      expect(verdict(grading)?.status).toBe("passed");
      expect(grading.readiness).toEqual([
        expect.objectContaining({
          id: "apps-readiness-listed-ui-mime-type",
          checkId: "ui-listed-resources-valid",
          title: "Listed UI Resource mimeType",
          specStrength: "SHOULD",
          informational: true,
          details: {
            resources: [{ uri: "ui://chart", mimeType: mimeType ?? null }],
          },
        }),
      ]);
      expect(grading.readiness[0].message).toContain(
        `ui://chart is listed with ${said}`
      );
      expect(grading.passedAdvice).toEqual([]);
    }
  );

  it("lists the advice as met when every listed UI resource uses the Apps mimeType", () => {
    const grading = grade([
      { uri: "ui://chart", name: "chart", mimeType: HTML },
    ]);

    expect(verdict(grading)?.status).toBe("passed");
    expect(grading.readiness).toEqual([]);
    expect(grading.passedAdvice).toEqual([
      {
        id: "apps-readiness-listed-ui-mime-type",
        title: "Listed UI Resource mimeType",
        specStrength: "SHOULD",
      },
    ]);
  });

  it("still fails a resource listed with the Apps mimeType but no ui:// URI (A4.F1)", () => {
    const grading = grade([
      { uri: "https://hello.example/app.html", name: "app", mimeType: HTML },
    ]);

    expect(verdict(grading)?.status).toBe("failed");
    expect(JSON.stringify(verdict(grading)?.details)).toContain(
      "must use the ui:// scheme"
    );
  });

  it("claims no pass when no UI resource is listed", () => {
    const grading = grade([
      { uri: "test://plain", name: "plain", mimeType: "text/plain" },
    ]);

    expect(verdict(grading)?.status).toBe("skipped");
    expect(grading.passedAdvice).toEqual([]);
  });
});

describe("ui-resource-contents-valid when no read came back usable (catalog A6.F2, A6.F4, A6.W1)", () => {
  // Apps apps.mdx:266-269: the content MUST be given as text or blob. The MCP
  // client refuses a resources/read answer that has neither, or a blob that
  // is not base64 (SdkErrorCode.InvalidResult), so the read never returns a
  // result to grade. That refusal is the evidence: the server answered with
  // content no client accepts.
  const UI = "ui://chart";
  const clientRejection = (issues: unknown[]) =>
    Object.assign(
      new Error(
        `Invalid result for resources/read: ${JSON.stringify(issues, null, 2)}`
      ),
      { code: "INVALID_RESULT" }
    );
  const NO_PAYLOAD = clientRejection([
    {
      code: "invalid_union",
      errors: [
        [
          {
            code: "invalid_type",
            path: ["text"],
            message: "Invalid input: expected string, received undefined",
          },
        ],
        [
          {
            code: "invalid_type",
            path: ["blob"],
            message: "Invalid input: expected string, received undefined",
          },
        ],
      ],
      path: ["contents", 0],
      message: "Invalid input",
    },
  ]);
  const BAD_BASE64 = clientRejection([
    {
      code: "custom",
      path: ["contents", 0, "blob"],
      message: "Invalid Base64 string",
    },
  ]);
  const grade = (outcomes: Array<Partial<MCPAppsResourceReadOutcome>>) =>
    gradeMCPApps({
      tools: [],
      resources: [{ uri: UI, name: "chart", mimeType: HTML }],
      readOutcomes: outcomes.map((outcome) => ({
        uri: UI,
        referencedByTools: [],
        listed: true,
        ...outcome,
      })),
      checkIds: ["ui-resource-contents-valid"],
    }).checks.find((check) => check.id === "ui-resource-contents-valid");

  it("fails content with neither text nor blob (A6.F2)", () => {
    const check = grade([{ error: NO_PAYLOAD }]);

    expect(check?.status).toBe("failed");
    expect(JSON.stringify(check?.details)).toContain(
      "ui://chart resources/read returned content the MCP client rejects: contents[0] has neither a text nor a blob"
    );
  });

  it("fails a blob that is not base64 (A6.F4)", () => {
    const check = grade([{ error: BAD_BASE64 }]);

    expect(check?.status).toBe("failed");
    expect(JSON.stringify(check?.details)).toContain(
      "ui://chart resources/read returned content the MCP client rejects: contents[0].blob: Invalid Base64 string"
    );
  });

  it("fails a bad blob even when the read is also missing cacheScope", () => {
    const check = grade([
      {
        error: clientRejection([
          {
            code: "invalid_value",
            path: ["cacheScope"],
            message: "Invalid option",
          },
          {
            code: "custom",
            path: ["contents", 0, "blob"],
            message: "Invalid Base64 string",
          },
        ]),
      },
    ]);

    expect(check?.status).toBe("failed");
    expect(JSON.stringify(check?.details)).toContain("Invalid Base64 string");
  });

  it("could not run when every read failed for another reason (A6.W1)", () => {
    const check = grade([
      { error: Object.assign(new Error("Internal error"), { code: -32603 }) },
    ]);

    expect([check?.status, check?.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check?.error?.message).toContain("could not be read");
  });

  it("could not run when the client refused something other than the content", () => {
    // A 2026-07-28 answer without cacheScope: the content was never seen, and
    // the caching checks own that rule.
    const check = grade([
      {
        error: clientRejection([
          {
            code: "invalid_value",
            path: ["cacheScope"],
            message: "Invalid option",
          },
        ]),
      },
    ]);

    expect([check?.status, check?.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
  });

  it("is still not applicable when there is nothing to read", () => {
    const check = gradeMCPApps({
      tools: [],
      resources: [],
      readOutcomes: [],
      checkIds: ["ui-resource-contents-valid"],
    }).checks.find((entry) => entry.id === "ui-resource-contents-valid");

    expect([check?.status, check?.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
  });

  it("grades the reads that worked and fails the rejected one beside them", () => {
    const check = gradeMCPApps({
      tools: [],
      resources: [
        { uri: UI, name: "chart", mimeType: HTML },
        { uri: "ui://other", name: "other", mimeType: HTML },
      ],
      readOutcomes: [
        {
          uri: "ui://other",
          referencedByTools: [],
          listed: true,
          result: {
            contents: [
              {
                uri: "ui://other",
                mimeType: HTML,
                text: "<!doctype html><html></html>",
              },
            ],
          },
        },
        { uri: UI, referencedByTools: [], listed: true, error: BAD_BASE64 },
      ],
      checkIds: ["ui-resource-contents-valid"],
    }).checks.find((entry) => entry.id === "ui-resource-contents-valid");

    expect(check?.status).toBe("failed");
    expect(JSON.stringify(check?.details)).not.toContain("ui://other");
  });
});

describe("resources/read content: MIME type and HTML payload are graded apart (catalog A6)", () => {
  // Apps apps.mdx:267 (mimeType MUST be text/html;profile=mcp-app) and
  // apps.mdx:268-269 (content MUST be text or base64 blob, and a valid HTML5
  // document) are separate requirements, so each gets its own verdict.
  const UI = "ui://chart";
  const DOC = "<!doctype html><html></html>";
  const gradeRead = (
    outcome: Partial<MCPAppsResourceReadOutcome>,
    checkIds: MCPAppsCheckId[] = [
      "ui-resource-mime-type-valid",
      "ui-resource-contents-valid",
    ]
  ) => {
    const grading = gradeMCPApps({
      tools: [],
      resources: [{ uri: UI, name: "chart", mimeType: HTML }],
      readOutcomes: [
        { uri: UI, referencedByTools: [], listed: true, ...outcome },
      ],
      checkIds,
    });
    const find = (id: MCPAppsCheckId) =>
      grading.checks.find((check) => check.id === id);
    return {
      mime: find("ui-resource-mime-type-valid"),
      payload: find("ui-resource-contents-valid"),
    };
  };
  const content = (fields: Record<string, unknown>) => ({
    result: { contents: [{ uri: UI, ...fields }] } as MCPReadResourceResult,
  });

  it("fails only the MIME check for HTML served as text/html (A6.F1)", () => {
    const { mime, payload } = gradeRead(
      content({ mimeType: "text/html", text: DOC })
    );

    expect(mime?.status).toBe("failed");
    expect(JSON.stringify(mime?.details)).toContain(
      'ui://chart contents[0] returned mimeType \\"text/html\\" instead of \\"text/html;profile=mcp-app\\"'
    );
    expect(payload?.status).toBe("passed");
  });

  it("fails the MIME check when the content has no mimeType", () => {
    const { mime } = gradeRead(content({ text: DOC }));

    expect(mime?.status).toBe("failed");
    expect(JSON.stringify(mime?.details)).toContain("<missing>");
  });

  it("fails only the payload check for markup-free text with the right MIME type (A6.F3)", () => {
    const { mime, payload } = gradeRead(
      content({ mimeType: HTML, text: "Hello, world!" })
    );

    expect(mime?.status).toBe("passed");
    expect(payload?.status).toBe("failed");
    expect(JSON.stringify(payload?.details)).toContain(
      "must contain an HTML document"
    );
  });

  it("passes both for the right MIME type and an HTML document as text or blob (A6.P1, A6.P2)", () => {
    for (const body of [
      { text: DOC },
      { blob: Buffer.from(DOC).toString("base64") },
    ]) {
      const { mime, payload } = gradeRead(content({ mimeType: HTML, ...body }));
      expect([mime?.status, payload?.status]).toEqual(["passed", "passed"]);
    }
  });

  it("could not check the MIME type when the client refused the content (A6.F2)", () => {
    const refused = Object.assign(
      new Error(
        `Invalid result for resources/read: ${JSON.stringify([
          {
            code: "custom",
            path: ["contents", 0, "blob"],
            message: "Invalid Base64 string",
          },
        ])}`
      ),
      { code: "INVALID_RESULT" }
    );
    const { mime, payload } = gradeRead({ error: refused });

    expect([mime?.status, mime?.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(mime?.error?.message).toContain("ui://chart");
    expect(payload?.status).toBe("failed");
  });

  it("could not run either when the read failed (A6.W1), and is not applicable with nothing to read", () => {
    const failed = gradeRead({
      error: Object.assign(new Error("Internal error"), { code: -32603 }),
    });
    expect([failed.mime?.status, failed.mime?.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect([failed.payload?.status, failed.payload?.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);

    const none = gradeMCPApps({
      tools: [],
      resources: [],
      readOutcomes: [],
      checkIds: ["ui-resource-mime-type-valid"],
    }).checks.find((check) => check.id === "ui-resource-mime-type-valid");
    expect([none?.status, none?.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
  });

  it("names its spec line and its own title", () => {
    const { mime } = gradeRead(content({ mimeType: HTML, text: DOC }), [
      "ui-resource-mime-type-valid",
    ]);

    expect(mime?.title).toBe("UI Resource MIME Type Valid");
    expect(mime?.category).toBe("resources");
  });
});

describe("ui-resource-contents-valid: a blob must be standard Base64 (apps.mdx:269)", () => {
  // Each bad blob below still decodes to the HTML document with Buffer, so
  // the check used to pass it. The MCP client's atob() also lets the first
  // two through; only the junk one gets refused before grading.
  const UI = "ui://chart";
  const DOC = "<!doctype html><html><body></body></html>";
  const BLOB = Buffer.from(DOC).toString("base64");
  const grade = (fields: Record<string, unknown>) =>
    gradeMCPApps({
      tools: [],
      resources: [{ uri: UI, name: "chart", mimeType: HTML }],
      readOutcomes: [
        {
          uri: UI,
          referencedByTools: [],
          listed: true,
          result: {
            contents: [{ uri: UI, mimeType: HTML, ...fields }],
          } as MCPReadResourceResult,
        },
      ],
      checkIds: ["ui-resource-contents-valid"],
    }).checks.find((check) => check.id === "ui-resource-contents-valid");

  it.each([
    ["missing padding", BLOB.slice(0, -1)],
    ["a space", `${BLOB.slice(0, 8)} ${BLOB.slice(8, -1)}`],
    ["junk characters", `${BLOB.slice(0, -1)}@`],
  ])("fails a blob with %s", (_name, blob) => {
    expect(Buffer.from(blob, "base64").toString("utf8")).toBe(DOC);

    const check = grade({ blob });

    expect(check?.status).toBe("failed");
    expect(check?.details?.violations).toEqual([
      "ui://chart contents[0] blob is not valid Base64",
    ]);
  });

  it("passes a padded Base64 HTML blob and HTML text", () => {
    expect(BLOB.endsWith("=")).toBe(true);

    expect(grade({ blob: BLOB })?.status).toBe("passed");
    expect(grade({ text: DOC })?.status).toBe("passed");
  });
});

describe("each content check gets only what the client refused it for (Nacho's review on #8443)", () => {
  const UI = "ui://chart";
  const DOC = "<!doctype html><html></html>";
  // The refusal @modelcontextprotocol/client gives for a content entry whose
  // mimeType is a number: the entry is a union (text or blob), so each branch
  // reports its own issues.
  const refusal = (branches: unknown[][]) =>
    Object.assign(
      new Error(
        `Invalid result for resources/read: ${JSON.stringify([
          {
            code: "invalid_union",
            errors: branches,
            path: ["contents", 0],
            message: "Invalid input",
          },
        ])}`
      ),
      { code: "INVALID_RESULT" }
    );
  const numericMime = {
    expected: "string",
    code: "invalid_type",
    path: ["mimeType"],
    message: "Invalid input: expected string, received number",
  };
  const noText = {
    expected: "string",
    code: "invalid_type",
    path: ["text"],
    message: "Invalid input: expected string, received undefined",
  };
  const noBlob = {
    expected: "string",
    code: "invalid_type",
    path: ["blob"],
    message: "Invalid input: expected string, received undefined",
  };
  const grade = (
    outcomes: Array<Partial<MCPAppsResourceReadOutcome> & { uri?: string }>
  ) => {
    const grading = gradeMCPApps({
      tools: [],
      resources: [
        { uri: UI, name: "chart", mimeType: HTML },
        { uri: "ui://other", name: "other", mimeType: HTML },
      ],
      readOutcomes: outcomes.map((outcome) => ({
        uri: UI,
        referencedByTools: [],
        listed: true,
        ...outcome,
      })),
      checkIds: ["ui-resource-mime-type-valid", "ui-resource-contents-valid"],
    });
    const find = (id: MCPAppsCheckId) =>
      grading.checks.find((check) => check.id === id);
    return {
      mime: find("ui-resource-mime-type-valid"),
      payload: find("ui-resource-contents-valid"),
    };
  };

  it("fails the MIME check, not the payload check, for valid HTML with a numeric mimeType", () => {
    const { mime, payload } = grade([
      { error: refusal([[numericMime], [numericMime, noBlob]]) },
    ]);

    expect(mime?.status).toBe("failed");
    expect(JSON.stringify(mime?.details)).toContain(
      "ui://chart resources/read returned a mimeType the MCP client rejects: contents[0].mimeType: expected string, received number"
    );
    // The client never handed over the HTML, so the payload was not seen.
    expect([payload?.status, payload?.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(payload?.error?.message).toContain(
      "ui://chart (refused by the MCP client for its mimeType)"
    );
  });

  it("fails both when the mimeType is a number and there is neither text nor blob", () => {
    const { mime, payload } = grade([
      {
        error: refusal([
          [numericMime, noText],
          [numericMime, noBlob],
        ]),
      },
    ]);

    expect(mime?.status).toBe("failed");
    expect(payload?.status).toBe("failed");
    expect(JSON.stringify(payload?.details)).toContain(
      "contents[0] has neither a text nor a blob"
    );
    expect(JSON.stringify(payload?.details)).not.toContain("mimeType");
  });

  it("could not check a mimeType when resources/read returned no content entries", () => {
    const { mime, payload } = grade([{ result: { contents: [] } }]);

    expect([mime?.status, mime?.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(mime?.error?.message).toContain(
      "returned no content entries for ui://chart"
    );
    expect(payload?.status).toBe("failed");
    expect(JSON.stringify(payload?.details)).toContain(
      "must return exactly one content entry from resources/read (got 0)"
    );
  });

  it("grades the mimeType of the reads that returned an entry beside an empty one", () => {
    const { mime } = grade([
      { result: { contents: [] } },
      {
        uri: "ui://other",
        result: {
          contents: [{ uri: "ui://other", mimeType: HTML, text: DOC }],
        },
      },
    ]);

    expect(mime?.status).toBe("passed");
  });
});

describe("a list or read that failed without an answer about the resource (catalog A4.W1, A5.W1)", () => {
  // The spec does not make an internal error, a timeout or a dropped
  // connection a violation of the Apps rules: nothing was observed to grade.
  // A server that answers the resource does not exist (A5.F1) still fails.
  const UI = "ui://chart";
  const rpcError = (code: number, message: string) =>
    Object.assign(new Error(message), { code });
  // The MCP client marks its own request timeout this way.
  const timeout = Object.assign(new Error("Request timed out"), {
    code: "REQUEST_TIMEOUT",
  });
  const readable = (error: unknown) =>
    gradeMCPApps({
      tools: [],
      resources: [{ uri: UI, name: "chart", mimeType: HTML }],
      readOutcomes: [{ uri: UI, referencedByTools: [], listed: true, error }],
      checkIds: ["ui-resources-readable"],
    }).checks[0]!;

  it.each([
    ["an internal error", rpcError(-32603, "Internal error")],
    ["a timeout", timeout],
    ["a dropped connection", new TypeError("fetch failed")],
  ])("could not run ui-resources-readable on %s", (_label, error) => {
    const check = readable(error);
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toContain(UI);
  });

  it.each([
    ["-32002 (2025)", rpcError(-32002, "Resource not found")],
    ["-32602 (2026-07-28)", rpcError(-32602, "Resource not found")],
  ])("still fails a read the server answers with %s", (_label, error) => {
    expect(readable(error).status).toBe("failed");
  });

  it("fails only the reads the server answered, beside one that timed out", () => {
    const check = gradeMCPApps({
      tools: [],
      resources: [
        { uri: UI, name: "chart", mimeType: HTML },
        { uri: "ui://other", name: "other", mimeType: HTML },
      ],
      readOutcomes: [
        { uri: UI, referencedByTools: [], listed: true, error: timeout },
        {
          uri: "ui://other",
          referencedByTools: [],
          listed: true,
          error: rpcError(-32002, "Resource not found"),
        },
      ],
      checkIds: ["ui-resources-readable"],
    }).checks[0]!;
    expect(check.status).toBe("failed");
    expect(JSON.stringify(check.details)).toContain("ui://other");
    expect(JSON.stringify(check.details)).not.toContain(UI + '"');
  });

  it("could not run ui-listed-resources-valid when resources/list hit an internal error", () => {
    const check = gradeMCPApps({
      tools: [],
      resources: [],
      resourcesError: rpcError(-32603, "Internal error"),
      readOutcomes: [],
      checkIds: ["ui-listed-resources-valid"],
    }).checks[0]!;
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toContain("resources/list");
  });

  it("could not run ui-resources-readable when the connection closed under the read", () => {
    const closed = Object.assign(new Error("Connection closed"), {
      code: "CONNECTION_CLOSED",
    });
    const check = readable(closed);
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
  });

  it("shows the login when every UI read was refused for it", () => {
    // A 401 read carries the client's AUTH_ERROR code, not a server answer.
    const check = gradeMCPApps({
      tools: [],
      resources: [{ uri: UI, name: "chart", mimeType: HTML }],
      readOutcomes: [
        {
          uri: UI,
          referencedByTools: [],
          listed: true,
          error: new MCPAuthError("Unauthorized", 401),
        },
      ],
      checkIds: ["ui-resources-readable"],
      credentials: { accessToken: "token" },
    }).checks[0]!;
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "could-not-run",
    ]);
    expect(check.error?.message).toMatch(/authorization/i);
  });

  it("keeps the reason of a read that timed out when tools/list stopped early", () => {
    const check = gradeMCPApps({
      tools: [],
      resources: [{ uri: UI, name: "chart", mimeType: HTML }],
      readOutcomes: [
        { uri: UI, referencedByTools: [], listed: true, error: timeout },
      ],
      checkIds: ["ui-resources-readable"],
      partialToolList: true,
    }).checks[0]!;
    expect(check.skipReason).toBe("could-not-run");
    expect(check.error?.message).toContain(UI);
  });
});
