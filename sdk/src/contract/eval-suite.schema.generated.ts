// GENERATED FILE — DO NOT EDIT BY HAND.
//
// Source of truth: src/contract/suite-file.ts (zod).
// Regenerate with:
//   npm run generate:eval-suite-schema -w @mcpjam/sdk
//
// The identical document is also written to eval-suite.schema.json, which is
// what the schema's $id publishes. This module exists so package consumers can
// import the schema without a JSON import attribute: the contract subpath is
// built by three toolchains (tsup, Vite with the client's src alias, and plain
// tsc) and only Node-only code in this repo uses import attributes.

/**
 * The eval suite file's JSON Schema (draft 2020-12), schemaVersion 1.
 *
 * STRUCTURAL contract only. Cross-field rules the zod validator enforces —
 * unique case ids, unique step ids within a case, a per-case `import` block
 * requiring top-level `provenance`, and an `import.note` being required when
 * `import.status` is `"exact"` — do not project into JSON Schema.
 * Validate with `evalSuiteFileSchema` when you have the SDK; use this when you
 * only have a JSON Schema validator.
 */
export const evalSuiteFileJsonSchema: Record<string, unknown> = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://mcpjam.com/schemas/eval-suite/v1.json",
  title: "MCPJam eval suite file (schemaVersion 1)",
  description:
    "Structural contract for an MCPJam eval suite file. Generated from the zod source in @mcpjam/sdk (src/contract/suite-file.ts). Describes what is ACCEPTED (zod io:input), so a file this schema accepts is one the SDK validator also accepts structurally. The zod validator remains the authoritative superset: it additionally enforces cross-field rules (unique case ids, unique step ids within a case, a per-case import block requiring top-level provenance, a per-case import note being required when the claimed status is exact, and an OBSERVATION check — noDeprecatedToolExposed, noEndingQuestion, noRepeatedIdenticalCall, noDeprecatedToolCalled, toolErrorNamesInput, fullPageHasContinuation — being refused unless it carries role: \"advisory\", because a heuristic must not decide a release) and serialized-size caps on tool-call arguments and on toolResultMatchesSchema's authored schema, none of which JSON Schema can express. The authored intent label's already-trimmed invariant is encoded as a boundary pattern in the schema. Objects the suite file and the step union declare are closed (additionalProperties: false). A tool call's own `arguments` object and the reused predicate union stay open in both validators: their keys are owned by the server's input schema and by a separate contract module respectively.",
  type: "object",
  properties: {
    schemaVersion: { type: "string", const: "1" },
    mode: { type: "string", const: "agentWorkflow" },
    reportingMode: { type: "string", const: "standard" },
    suite: {
      type: "object",
      properties: {
        id: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          pattern: "^[A-Za-z0-9_-]+$",
        },
        name: { type: "string", minLength: 1, maxLength: 200 },
        description: { type: "string" },
      },
      required: ["id", "name"],
      additionalProperties: false,
    },
    target: {
      anyOf: [
        {
          type: "object",
          properties: {
            servers: {
              minItems: 1,
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string", minLength: 1, maxLength: 200 },
                  id: {
                    type: "string",
                    minLength: 1,
                    maxLength: 128,
                    pattern: "^[A-Za-z0-9_-]+$",
                  },
                },
                required: ["name"],
                additionalProperties: false,
              },
            },
            environment: { type: "string", minLength: 1 },
            hosts: {
              minItems: 1,
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string", minLength: 1, maxLength: 200 },
                  id: {
                    type: "string",
                    minLength: 1,
                    maxLength: 128,
                    pattern: "^[A-Za-z0-9_-]+$",
                  },
                  servers: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        name: { type: "string", minLength: 1, maxLength: 200 },
                        id: {
                          type: "string",
                          minLength: 1,
                          maxLength: 128,
                          pattern: "^[A-Za-z0-9_-]+$",
                        },
                      },
                      required: ["name"],
                      additionalProperties: false,
                    },
                  },
                },
                required: ["name"],
                additionalProperties: false,
              },
            },
          },
          required: ["servers"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            servers: {
              minItems: 1,
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string", minLength: 1, maxLength: 200 },
                  id: {
                    type: "string",
                    minLength: 1,
                    maxLength: 128,
                    pattern: "^[A-Za-z0-9_-]+$",
                  },
                },
                required: ["name"],
                additionalProperties: false,
              },
            },
            environment: { type: "string", minLength: 1 },
            hosts: {
              minItems: 1,
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string", minLength: 1, maxLength: 200 },
                  id: {
                    type: "string",
                    minLength: 1,
                    maxLength: 128,
                    pattern: "^[A-Za-z0-9_-]+$",
                  },
                  servers: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        name: { type: "string", minLength: 1, maxLength: 200 },
                        id: {
                          type: "string",
                          minLength: 1,
                          maxLength: 128,
                          pattern: "^[A-Za-z0-9_-]+$",
                        },
                      },
                      required: ["name"],
                      additionalProperties: false,
                    },
                  },
                },
                required: ["name"],
                additionalProperties: false,
              },
            },
          },
          required: ["environment"],
          additionalProperties: false,
        },
      ],
    },
    defaults: {
      type: "object",
      properties: {
        model: { type: "string", minLength: 1 },
        provider: { type: "string", minLength: 1 },
        systemPrompt: { type: "string" },
        temperature: { type: "number" },
        repetitions: { type: "integer", minimum: 1, maximum: 100 },
        judge: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            model: { type: "string", minLength: 1 },
            autoRun: { type: "boolean" },
            threshold: { type: "number", minimum: 0, maximum: 1 },
            role: { type: "string", enum: ["advisory", "gating", "required"] },
            severity: { type: "string", const: "warn" },
            rubric: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    criteria: {
                      minItems: 1,
                      maxItems: 25,
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          id: {
                            type: "string",
                            pattern: "^[A-Za-z0-9_-]{1,64}$",
                          },
                          label: {
                            type: "string",
                            minLength: 1,
                            maxLength: 200,
                          },
                          description: { type: "string", maxLength: 1000 },
                          required: { type: "boolean" },
                        },
                        required: ["id", "label"],
                        additionalProperties: false,
                      },
                    },
                    instructions: {
                      description:
                        "Grading instructions: extra rules applied alongside each case's task and expected outcome. They do not replace the expected outcome.",
                      type: "string",
                      minLength: 1,
                      maxLength: 2000,
                    },
                  },
                  additionalProperties: false,
                },
                { type: "null" },
              ],
            },
          },
          additionalProperties: false,
        },
        codeEvaluators: {
          maxItems: 10,
          type: "array",
          items: {
            type: "object",
            properties: {
              id: {
                type: "string",
                pattern: "^[A-Za-z0-9_-]{1,64}$",
                description: "Stable id; the score row is code:<id>.",
              },
              name: { type: "string", minLength: 1, maxLength: 100 },
              fileName: {
                type: "string",
                pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\\.(sh|py|ts|js)$",
                description: "The extension picks the interpreter.",
              },
              script: {
                type: "string",
                description:
                  'Reads the iteration from $MCPJAM_ITERATION and writes {"score": 0 to 1, "reason": "..."} to $MCPJAM_RESULT.',
              },
              role: {
                description:
                  "Required gates the iteration; advisory only reports. Default advisory.",
                type: "string",
                enum: ["required", "advisory"],
              },
              threshold: {
                description: "The score an iteration needs to pass. Default 1.",
                type: "number",
                exclusiveMinimum: 0,
                maximum: 1,
              },
              evaluator: {
                type: "object",
                properties: {
                  id: { type: "string", minLength: 1, maxLength: 64 },
                  version: {
                    type: "integer",
                    minimum: 1,
                    maximum: 9007199254740991,
                  },
                },
                required: ["id", "version"],
                additionalProperties: false,
              },
            },
            required: ["id", "fileName", "script"],
            additionalProperties: false,
          },
        },
        scripts: {
          type: "object",
          properties: {
            runSetup: { type: "string" },
            iterationSetup: { type: "string" },
            iterationCleanup: { type: "string" },
            runCleanup: { type: "string" },
          },
          additionalProperties: false,
        },
        grading: {
          type: "object",
          properties: {
            files: {
              description:
                "Files or folders from the agent's box to copy into the grading box.",
              maxItems: 20,
              type: "array",
              items: { type: "string" },
            },
            network: {
              description:
                "none (default): evaluators can't reach the network.",
              type: "string",
              enum: ["none", "web"],
            },
          },
          additionalProperties: false,
        },
        passThreshold: { type: "number", minimum: 0, maximum: 1 },
        validity: {
          type: "object",
          properties: {
            minEligibleTrials: {
              type: "integer",
              minimum: 1,
              maximum: 9007199254740991,
            },
            minCompletionRate: { type: "number", minimum: 0, maximum: 1 },
            maxEvaluatorErrorRate: { type: "number", minimum: 0, maximum: 1 },
          },
          additionalProperties: false,
        },
        toolPolicy: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["default", "readOnly"] },
            allow: { type: "array", items: { type: "string", minLength: 1 } },
            deny: { type: "array", items: { type: "string", minLength: 1 } },
          },
          required: ["mode"],
          additionalProperties: false,
        },
        captureLevel: { type: "string", const: "full" },
      },
      required: ["model", "repetitions", "passThreshold", "validity"],
      additionalProperties: false,
    },
    provenance: {
      type: "object",
      properties: {
        sourceHash: { type: "string", minLength: 1 },
        sourceFormat: { type: "string", minLength: 1 },
        sourceFormatVersion: { type: "string", minLength: 1 },
        converter: { type: "string", minLength: 1 },
        converterVersion: { type: "string", minLength: 1 },
        model: { type: "string", minLength: 1 },
        discoverySnapshotHash: { type: "string", minLength: 1 },
        reportHash: { type: "string", minLength: 1 },
        importedAt: {
          type: "string",
          format: "date-time",
          pattern:
            "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$",
        },
      },
      required: ["sourceHash", "sourceFormat", "reportHash"],
      additionalProperties: false,
    },
    cases: {
      minItems: 1,
      maxItems: 500,
      type: "array",
      items: {
        type: "object",
        properties: {
          id: {
            type: "string",
            minLength: 1,
            maxLength: 128,
            pattern: "^[A-Za-z0-9_-]+$",
          },
          title: { type: "string", minLength: 1, maxLength: 200 },
          intent: {
            anyOf: [
              {
                type: "string",
                minLength: 1,
                maxLength: 64,
                pattern: "^\\S(?:[\\s\\S]*\\S)?$",
              },
              { type: "null" },
            ],
          },
          scenario: { type: "string", minLength: 1 },
          kind: {
            anyOf: [
              { type: "string", enum: ["capability", "regression"] },
              { type: "null" },
            ],
          },
          steps: {
            minItems: 1,
            maxItems: 200,
            type: "array",
            items: {
              oneOf: [
                {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    kind: { type: "string", const: "prompt" },
                    prompt: { type: "string" },
                    recordedToolCalls: {
                      maxItems: 20,
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          serverName: { type: "string", minLength: 1 },
                          toolName: { type: "string", minLength: 1 },
                          arguments: {
                            type: "object",
                            propertyNames: { type: "string" },
                            additionalProperties: {},
                          },
                        },
                        required: ["serverName", "toolName", "arguments"],
                        additionalProperties: false,
                      },
                    },
                  },
                  required: ["id", "kind", "prompt"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    kind: { type: "string", const: "toolCall" },
                    serverId: { type: "string", minLength: 1 },
                    serverName: { type: "string", minLength: 1 },
                    toolName: { type: "string", minLength: 1 },
                    arguments: {
                      type: "object",
                      propertyNames: { type: "string" },
                      additionalProperties: {},
                    },
                    approval: { type: "string", enum: ["approve", "deny"] },
                    expectedQuestions: {
                      type: "integer",
                      minimum: 1,
                      maximum: 20,
                    },
                    renderTimeoutMs: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 120000,
                    },
                    entrypoint: { type: "string", enum: ["global", "thread"] },
                  },
                  required: [
                    "id",
                    "kind",
                    "serverName",
                    "toolName",
                    "arguments",
                  ],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    kind: { type: "string", const: "interact" },
                    toolName: { type: "string", minLength: 1 },
                    action: {
                      oneOf: [
                        {
                          type: "object",
                          properties: {
                            kind: { type: "string", const: "click" },
                            target: {
                              type: "object",
                              properties: {
                                scope: { type: "string", const: "host" },
                                role: {
                                  type: "object",
                                  properties: {
                                    role: { type: "string", minLength: 1 },
                                    name: { type: "string" },
                                    exact: { type: "boolean" },
                                  },
                                  required: ["role"],
                                  additionalProperties: false,
                                },
                                text: { type: "string", minLength: 1 },
                                css: { type: "string", minLength: 1 },
                                testId: { type: "string", minLength: 1 },
                                nth: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                              },
                              additionalProperties: false,
                              anyOf: [
                                { required: ["role"] },
                                { required: ["text"] },
                                { required: ["css"] },
                                { required: ["testId"] },
                              ],
                            },
                            clickType: {
                              type: "string",
                              enum: ["left", "double", "right"],
                            },
                          },
                          required: ["kind", "target"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: { type: "string", const: "type" },
                            target: {
                              type: "object",
                              properties: {
                                scope: { type: "string", const: "host" },
                                role: {
                                  type: "object",
                                  properties: {
                                    role: { type: "string", minLength: 1 },
                                    name: { type: "string" },
                                    exact: { type: "boolean" },
                                  },
                                  required: ["role"],
                                  additionalProperties: false,
                                },
                                text: { type: "string", minLength: 1 },
                                css: { type: "string", minLength: 1 },
                                testId: { type: "string", minLength: 1 },
                                nth: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                              },
                              additionalProperties: false,
                              anyOf: [
                                { required: ["role"] },
                                { required: ["text"] },
                                { required: ["css"] },
                                { required: ["testId"] },
                              ],
                            },
                            text: { type: "string", maxLength: 5000 },
                          },
                          required: ["kind", "target", "text"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: { type: "string", const: "key" },
                            key: { type: "string", minLength: 1 },
                          },
                          required: ["kind", "key"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: { type: "string", const: "scroll" },
                            direction: { type: "string", enum: ["up", "down"] },
                            amount: {
                              type: "integer",
                              exclusiveMinimum: 0,
                              maximum: 9007199254740991,
                            },
                          },
                          required: ["kind", "direction"],
                          additionalProperties: false,
                        },
                        {
                          type: "object",
                          properties: {
                            kind: { type: "string", const: "wait" },
                            ms: {
                              type: "integer",
                              exclusiveMinimum: 0,
                              maximum: 30000,
                            },
                          },
                          required: ["kind", "ms"],
                          additionalProperties: false,
                        },
                      ],
                    },
                  },
                  required: ["id", "kind", "toolName", "action"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    kind: { type: "string", const: "agent" },
                    instruction: {
                      type: "string",
                      minLength: 1,
                      maxLength: 2000,
                    },
                    toolName: { type: "string", minLength: 1 },
                    maxActions: { type: "integer", minimum: 1, maximum: 20 },
                    timeoutMs: {
                      type: "integer",
                      minimum: 1000,
                      maximum: 180000,
                    },
                    canApprove: { type: "boolean" },
                  },
                  required: ["id", "kind", "instruction"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    kind: { type: "string", const: "assert" },
                    assertion: {
                      anyOf: [
                        {
                          oneOf: [
                            {
                              type: "object",
                              properties: {
                                kind: { type: "string", const: "textVisible" },
                                toolName: { type: "string", minLength: 1 },
                                text: {
                                  type: "string",
                                  minLength: 1,
                                  maxLength: 5000,
                                },
                              },
                              required: ["kind", "toolName", "text"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                kind: {
                                  type: "string",
                                  const: "elementVisible",
                                },
                                toolName: { type: "string", minLength: 1 },
                                target: {
                                  type: "object",
                                  properties: {
                                    scope: { type: "string", const: "host" },
                                    role: {
                                      type: "object",
                                      properties: {
                                        role: { type: "string", minLength: 1 },
                                        name: { type: "string" },
                                        exact: { type: "boolean" },
                                      },
                                      required: ["role"],
                                      additionalProperties: false,
                                    },
                                    text: { type: "string", minLength: 1 },
                                    css: { type: "string", minLength: 1 },
                                    testId: { type: "string", minLength: 1 },
                                    nth: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  additionalProperties: false,
                                  anyOf: [
                                    { required: ["role"] },
                                    { required: ["text"] },
                                    { required: ["css"] },
                                    { required: ["testId"] },
                                  ],
                                },
                              },
                              required: ["kind", "toolName", "target"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                kind: {
                                  type: "string",
                                  const: "elementHidden",
                                },
                                toolName: { type: "string", minLength: 1 },
                                target: {
                                  type: "object",
                                  properties: {
                                    scope: { type: "string", const: "host" },
                                    role: {
                                      type: "object",
                                      properties: {
                                        role: { type: "string", minLength: 1 },
                                        name: { type: "string" },
                                        exact: { type: "boolean" },
                                      },
                                      required: ["role"],
                                      additionalProperties: false,
                                    },
                                    text: { type: "string", minLength: 1 },
                                    css: { type: "string", minLength: 1 },
                                    testId: { type: "string", minLength: 1 },
                                    nth: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  additionalProperties: false,
                                  anyOf: [
                                    { required: ["role"] },
                                    { required: ["text"] },
                                    { required: ["css"] },
                                    { required: ["testId"] },
                                  ],
                                },
                              },
                              required: ["kind", "toolName", "target"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { type: "string", const: "inputValue" },
                                toolName: { type: "string", minLength: 1 },
                                target: {
                                  type: "object",
                                  properties: {
                                    scope: { type: "string", const: "host" },
                                    role: {
                                      type: "object",
                                      properties: {
                                        role: { type: "string", minLength: 1 },
                                        name: { type: "string" },
                                        exact: { type: "boolean" },
                                      },
                                      required: ["role"],
                                      additionalProperties: false,
                                    },
                                    text: { type: "string", minLength: 1 },
                                    css: { type: "string", minLength: 1 },
                                    testId: { type: "string", minLength: 1 },
                                    nth: {
                                      type: "integer",
                                      minimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  additionalProperties: false,
                                  anyOf: [
                                    { required: ["role"] },
                                    { required: ["text"] },
                                    { required: ["css"] },
                                    { required: ["testId"] },
                                  ],
                                },
                                equals: { type: "string", maxLength: 5000 },
                              },
                              required: [
                                "kind",
                                "toolName",
                                "target",
                                "equals",
                              ],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                kind: {
                                  type: "string",
                                  const: "widgetToolCalled",
                                },
                                toolName: { type: "string", minLength: 1 },
                                calledToolName: {
                                  type: "string",
                                  minLength: 1,
                                },
                              },
                              required: ["kind", "toolName", "calledToolName"],
                              additionalProperties: false,
                            },
                            {
                              type: "object",
                              properties: {
                                kind: {
                                  type: "string",
                                  const: "viewToolReturned",
                                },
                                toolName: { type: "string", minLength: 1 },
                                viewToolName: { type: "string", minLength: 1 },
                                arguments: {
                                  type: "object",
                                  propertyNames: { type: "string" },
                                  additionalProperties: {},
                                },
                                fields: {
                                  type: "object",
                                  propertyNames: { type: "string" },
                                  additionalProperties: {},
                                },
                                contains: {
                                  type: "string",
                                  minLength: 1,
                                  maxLength: 5000,
                                },
                              },
                              required: ["kind", "toolName", "viewToolName"],
                              additionalProperties: false,
                            },
                          ],
                        },
                        {
                          oneOf: [
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolDescriptionsPresent",
                                },
                                minLength: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolAnnotationsPresent",
                                },
                                require: {
                                  maxItems: 2,
                                  type: "array",
                                  items: {
                                    type: "string",
                                    enum: ["readOnlyHint", "destructiveHint"],
                                  },
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolNamesUnique",
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "noDeprecatedToolExposed",
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolInputSchemasWellFormed",
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolOutputSchemasPresent",
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolCalledWith",
                                },
                                toolName: { type: "string", minLength: 1 },
                                args: {
                                  type: "object",
                                  properties: {
                                    args: {
                                      type: "object",
                                      propertyNames: { type: "string" },
                                      additionalProperties: {},
                                    },
                                    argumentMatching: {
                                      type: "string",
                                      enum: ["exact", "partial", "ignore"],
                                    },
                                  },
                                  required: ["args"],
                                },
                                minCount: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "toolName", "args"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolCalledAtLeastOnce",
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "toolName"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolNeverCalled",
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "toolName"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "onlyToolsCalled",
                                },
                                toolNames: {
                                  type: "array",
                                  items: { type: "string", minLength: 1 },
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "toolNames"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: { type: "string", const: "firstToolWas" },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "toolName"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "responseCloseTo",
                                },
                                reference: {
                                  type: "string",
                                  minLength: 1,
                                  maxLength: 100000,
                                },
                                maxDistance: {
                                  type: "number",
                                  minimum: 0,
                                  maximum: 1,
                                },
                                caseSensitive: { type: "boolean" },
                                normalizeWhitespace: { type: "boolean" },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "reference", "maxDistance"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "responseContains",
                                },
                                needle: { type: "string", minLength: 1 },
                                caseSensitive: { type: "boolean" },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "needle"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "responseMatches",
                                },
                                pattern: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "pattern"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: { type: "string", const: "noToolErrors" },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "finalAssistantMessageNonEmpty",
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "tokenBudgetUnder",
                                },
                                tokens: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "tokens"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "widgetRendered",
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: { type: "string", const: "serverAsked" },
                                server: { type: "string", minLength: 1 },
                                messageContains: {
                                  type: "string",
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                minCount: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                answer: {
                                  type: "object",
                                  properties: {
                                    action: {
                                      type: "string",
                                      enum: ["accept", "decline", "cancel"],
                                    },
                                    fields: {
                                      type: "object",
                                      propertyNames: { type: "string" },
                                      additionalProperties: {
                                        anyOf: [
                                          { type: "string" },
                                          { type: "number" },
                                          { type: "boolean" },
                                          {
                                            type: "array",
                                            items: { type: "string" },
                                          },
                                        ],
                                      },
                                    },
                                  },
                                  required: ["action"],
                                  additionalProperties: false,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "messageContains"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "approvalDecided",
                                },
                                server: { type: "string", minLength: 1 },
                                toolName: { type: "string", minLength: 1 },
                                decision: {
                                  type: "string",
                                  enum: ["approved", "denied"],
                                },
                                minCount: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "toolName", "decision"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "widgetRenderLatencyUnder",
                                },
                                ms: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "ms"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "widgetNoConsoleErrors",
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "turnCountUnder",
                                },
                                turns: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "turns"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "noEndingQuestion",
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolLatencyUnder",
                                },
                                ms: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "ms"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolResultContains",
                                },
                                needle: {
                                  type: "string",
                                  minLength: 1,
                                  maxLength: 1000,
                                },
                                caseSensitive: { type: "boolean" },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "needle"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolResultMatchesSchema",
                                },
                                schema: {
                                  anyOf: [
                                    { type: "string", const: "declared" },
                                    {
                                      type: "object",
                                      propertyNames: { type: "string" },
                                      additionalProperties: {},
                                    },
                                    { type: "boolean" },
                                  ],
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "schema"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolResultSizeUnder",
                                },
                                maxBytes: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "maxBytes"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "argumentsMatchToolSchema",
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolInputMatches",
                                },
                                toolName: { type: "string", minLength: 1 },
                                patterns: {
                                  minItems: 1,
                                  maxItems: 8,
                                  type: "array",
                                  items: {
                                    type: "string",
                                    minLength: 1,
                                    maxLength: 512,
                                  },
                                },
                                flags: {
                                  type: "string",
                                  enum: [
                                    "i",
                                    "m",
                                    "s",
                                    "im",
                                    "is",
                                    "ms",
                                    "ims",
                                  ],
                                },
                                path: {
                                  type: "string",
                                  minLength: 2,
                                  maxLength: 257,
                                  pattern: "^\\/(?:[^/~]|~[01])+$",
                                },
                                min: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                max: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "toolName", "patterns"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolResultMatches",
                                },
                                toolName: { type: "string", minLength: 1 },
                                patterns: {
                                  minItems: 1,
                                  maxItems: 8,
                                  type: "array",
                                  items: {
                                    type: "string",
                                    minLength: 1,
                                    maxLength: 512,
                                  },
                                },
                                flags: {
                                  type: "string",
                                  enum: [
                                    "i",
                                    "m",
                                    "s",
                                    "im",
                                    "is",
                                    "ms",
                                    "ims",
                                  ],
                                },
                                path: {
                                  type: "string",
                                  minLength: 2,
                                  maxLength: 257,
                                  pattern: "^\\/(?:[^/~]|~[01])+$",
                                },
                                min: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                max: {
                                  type: "integer",
                                  minimum: 0,
                                  maximum: 9007199254740991,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "patterns"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "noRepeatedIdenticalCall",
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolCallCountUnder",
                                },
                                count: {
                                  type: "integer",
                                  exclusiveMinimum: 0,
                                  maximum: 9007199254740991,
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "count"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolCalledBefore",
                                },
                                toolName: { type: "string", minLength: 1 },
                                beforeToolName: {
                                  type: "string",
                                  minLength: 1,
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "toolName", "beforeToolName"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "noDeprecatedToolCalled",
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "noDestructiveToolCalled",
                                },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "toolErrorNamesInput",
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "fullPageHasContinuation",
                                },
                                toolName: { type: "string", minLength: 1 },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type"],
                            },
                            {
                              type: "object",
                              properties: {
                                kind: { not: {} },
                                type: {
                                  type: "string",
                                  const: "viewContextSent",
                                },
                                toolName: { type: "string", minLength: 1 },
                                needle: {
                                  type: "string",
                                  minLength: 1,
                                  maxLength: 1000,
                                },
                                caseSensitive: { type: "boolean" },
                                role: {
                                  type: "string",
                                  enum: ["gating", "advisory", "required"],
                                },
                                severity: { type: "string", const: "warn" },
                                evaluator: {
                                  type: "object",
                                  properties: {
                                    id: {
                                      type: "string",
                                      minLength: 1,
                                      maxLength: 64,
                                    },
                                    version: {
                                      type: "integer",
                                      exclusiveMinimum: 0,
                                      maximum: 9007199254740991,
                                    },
                                  },
                                  required: ["id", "version"],
                                  additionalProperties: false,
                                },
                              },
                              required: ["type", "needle"],
                            },
                          ],
                        },
                      ],
                    },
                  },
                  required: ["id", "kind", "assertion"],
                  additionalProperties: false,
                },
              ],
            },
          },
          checks: {
            maxItems: 50,
            type: "array",
            items: {
              oneOf: [
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolDescriptionsPresent" },
                    minLength: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolAnnotationsPresent" },
                    require: {
                      maxItems: 2,
                      type: "array",
                      items: {
                        type: "string",
                        enum: ["readOnlyHint", "destructiveHint"],
                      },
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolNamesUnique" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noDeprecatedToolExposed" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: {
                      type: "string",
                      const: "toolInputSchemasWellFormed",
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolOutputSchemasPresent" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolCalledWith" },
                    toolName: { type: "string", minLength: 1 },
                    args: {
                      type: "object",
                      properties: {
                        args: {
                          type: "object",
                          propertyNames: { type: "string" },
                          additionalProperties: {},
                        },
                        argumentMatching: {
                          type: "string",
                          enum: ["exact", "partial", "ignore"],
                        },
                      },
                      required: ["args"],
                    },
                    minCount: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName", "args"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolCalledAtLeastOnce" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolNeverCalled" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "onlyToolsCalled" },
                    toolNames: {
                      type: "array",
                      items: { type: "string", minLength: 1 },
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolNames"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "firstToolWas" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "responseCloseTo" },
                    reference: {
                      type: "string",
                      minLength: 1,
                      maxLength: 100000,
                    },
                    maxDistance: { type: "number", minimum: 0, maximum: 1 },
                    caseSensitive: { type: "boolean" },
                    normalizeWhitespace: { type: "boolean" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "reference", "maxDistance"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "responseContains" },
                    needle: { type: "string", minLength: 1 },
                    caseSensitive: { type: "boolean" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "needle"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "responseMatches" },
                    pattern: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "pattern"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noToolErrors" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: {
                      type: "string",
                      const: "finalAssistantMessageNonEmpty",
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "tokenBudgetUnder" },
                    tokens: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "tokens"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "widgetRendered" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "serverAsked" },
                    server: { type: "string", minLength: 1 },
                    messageContains: {
                      type: "string",
                      minLength: 1,
                      maxLength: 500,
                    },
                    minCount: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    answer: {
                      type: "object",
                      properties: {
                        action: {
                          type: "string",
                          enum: ["accept", "decline", "cancel"],
                        },
                        fields: {
                          type: "object",
                          propertyNames: { type: "string" },
                          additionalProperties: {
                            anyOf: [
                              { type: "string" },
                              { type: "number" },
                              { type: "boolean" },
                              { type: "array", items: { type: "string" } },
                            ],
                          },
                        },
                      },
                      required: ["action"],
                      additionalProperties: false,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "messageContains"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "approvalDecided" },
                    server: { type: "string", minLength: 1 },
                    toolName: { type: "string", minLength: 1 },
                    decision: { type: "string", enum: ["approved", "denied"] },
                    minCount: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName", "decision"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "widgetRenderLatencyUnder" },
                    ms: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "ms"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "widgetNoConsoleErrors" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "turnCountUnder" },
                    turns: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "turns"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noEndingQuestion" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolLatencyUnder" },
                    ms: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "ms"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolResultContains" },
                    needle: { type: "string", minLength: 1, maxLength: 1000 },
                    caseSensitive: { type: "boolean" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "needle"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolResultMatchesSchema" },
                    schema: {
                      anyOf: [
                        { type: "string", const: "declared" },
                        {
                          type: "object",
                          propertyNames: { type: "string" },
                          additionalProperties: {},
                        },
                        { type: "boolean" },
                      ],
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "schema"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolResultSizeUnder" },
                    maxBytes: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "maxBytes"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "argumentsMatchToolSchema" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolInputMatches" },
                    toolName: { type: "string", minLength: 1 },
                    patterns: {
                      minItems: 1,
                      maxItems: 8,
                      type: "array",
                      items: { type: "string", minLength: 1, maxLength: 512 },
                    },
                    flags: {
                      type: "string",
                      enum: ["i", "m", "s", "im", "is", "ms", "ims"],
                    },
                    path: {
                      type: "string",
                      minLength: 2,
                      maxLength: 257,
                      pattern: "^\\/(?:[^/~]|~[01])+$",
                    },
                    min: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    max: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName", "patterns"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolResultMatches" },
                    toolName: { type: "string", minLength: 1 },
                    patterns: {
                      minItems: 1,
                      maxItems: 8,
                      type: "array",
                      items: { type: "string", minLength: 1, maxLength: 512 },
                    },
                    flags: {
                      type: "string",
                      enum: ["i", "m", "s", "im", "is", "ms", "ims"],
                    },
                    path: {
                      type: "string",
                      minLength: 2,
                      maxLength: 257,
                      pattern: "^\\/(?:[^/~]|~[01])+$",
                    },
                    min: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    max: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "patterns"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noRepeatedIdenticalCall" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolCallCountUnder" },
                    count: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "count"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolCalledBefore" },
                    toolName: { type: "string", minLength: 1 },
                    beforeToolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName", "beforeToolName"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noDeprecatedToolCalled" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noDestructiveToolCalled" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolErrorNamesInput" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "fullPageHasContinuation" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "viewContextSent" },
                    toolName: { type: "string", minLength: 1 },
                    needle: { type: "string", minLength: 1, maxLength: 1000 },
                    caseSensitive: { type: "boolean" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "needle"],
                },
              ],
            },
          },
          suppressedSuiteStandardCheckIds: {
            maxItems: 64,
            type: "array",
            items: {
              type: "string",
              enum: [
                "discovery.description",
                "discovery.annotations",
                "discovery.collisions",
                "discovery.deprecated",
                "call.schema",
                "response.schema",
                "selection.hops",
                "call.parameters",
                "call.repeated",
                "response.performance",
                "response.size",
                "response.errors",
                "response.recovery",
                "response.pagination",
                "userValue.turns",
              ],
            },
          },
          assertions: {
            maxItems: 50,
            type: "array",
            items: {
              oneOf: [
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolDescriptionsPresent" },
                    minLength: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolAnnotationsPresent" },
                    require: {
                      maxItems: 2,
                      type: "array",
                      items: {
                        type: "string",
                        enum: ["readOnlyHint", "destructiveHint"],
                      },
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolNamesUnique" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noDeprecatedToolExposed" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: {
                      type: "string",
                      const: "toolInputSchemasWellFormed",
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolOutputSchemasPresent" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolCalledWith" },
                    toolName: { type: "string", minLength: 1 },
                    args: {
                      type: "object",
                      properties: {
                        args: {
                          type: "object",
                          propertyNames: { type: "string" },
                          additionalProperties: {},
                        },
                        argumentMatching: {
                          type: "string",
                          enum: ["exact", "partial", "ignore"],
                        },
                      },
                      required: ["args"],
                    },
                    minCount: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName", "args"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolCalledAtLeastOnce" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolNeverCalled" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "onlyToolsCalled" },
                    toolNames: {
                      type: "array",
                      items: { type: "string", minLength: 1 },
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolNames"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "firstToolWas" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "responseCloseTo" },
                    reference: {
                      type: "string",
                      minLength: 1,
                      maxLength: 100000,
                    },
                    maxDistance: { type: "number", minimum: 0, maximum: 1 },
                    caseSensitive: { type: "boolean" },
                    normalizeWhitespace: { type: "boolean" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "reference", "maxDistance"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "responseContains" },
                    needle: { type: "string", minLength: 1 },
                    caseSensitive: { type: "boolean" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "needle"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "responseMatches" },
                    pattern: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "pattern"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noToolErrors" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: {
                      type: "string",
                      const: "finalAssistantMessageNonEmpty",
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "tokenBudgetUnder" },
                    tokens: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "tokens"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "widgetRendered" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "serverAsked" },
                    server: { type: "string", minLength: 1 },
                    messageContains: {
                      type: "string",
                      minLength: 1,
                      maxLength: 500,
                    },
                    minCount: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    answer: {
                      type: "object",
                      properties: {
                        action: {
                          type: "string",
                          enum: ["accept", "decline", "cancel"],
                        },
                        fields: {
                          type: "object",
                          propertyNames: { type: "string" },
                          additionalProperties: {
                            anyOf: [
                              { type: "string" },
                              { type: "number" },
                              { type: "boolean" },
                              { type: "array", items: { type: "string" } },
                            ],
                          },
                        },
                      },
                      required: ["action"],
                      additionalProperties: false,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "messageContains"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "approvalDecided" },
                    server: { type: "string", minLength: 1 },
                    toolName: { type: "string", minLength: 1 },
                    decision: { type: "string", enum: ["approved", "denied"] },
                    minCount: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName", "decision"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "widgetRenderLatencyUnder" },
                    ms: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "ms"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "widgetNoConsoleErrors" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "turnCountUnder" },
                    turns: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "turns"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noEndingQuestion" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolLatencyUnder" },
                    ms: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "ms"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolResultContains" },
                    needle: { type: "string", minLength: 1, maxLength: 1000 },
                    caseSensitive: { type: "boolean" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "needle"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolResultMatchesSchema" },
                    schema: {
                      anyOf: [
                        { type: "string", const: "declared" },
                        {
                          type: "object",
                          propertyNames: { type: "string" },
                          additionalProperties: {},
                        },
                        { type: "boolean" },
                      ],
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "schema"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolResultSizeUnder" },
                    maxBytes: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "maxBytes"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "argumentsMatchToolSchema" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolInputMatches" },
                    toolName: { type: "string", minLength: 1 },
                    patterns: {
                      minItems: 1,
                      maxItems: 8,
                      type: "array",
                      items: { type: "string", minLength: 1, maxLength: 512 },
                    },
                    flags: {
                      type: "string",
                      enum: ["i", "m", "s", "im", "is", "ms", "ims"],
                    },
                    path: {
                      type: "string",
                      minLength: 2,
                      maxLength: 257,
                      pattern: "^\\/(?:[^/~]|~[01])+$",
                    },
                    min: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    max: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName", "patterns"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolResultMatches" },
                    toolName: { type: "string", minLength: 1 },
                    patterns: {
                      minItems: 1,
                      maxItems: 8,
                      type: "array",
                      items: { type: "string", minLength: 1, maxLength: 512 },
                    },
                    flags: {
                      type: "string",
                      enum: ["i", "m", "s", "im", "is", "ms", "ims"],
                    },
                    path: {
                      type: "string",
                      minLength: 2,
                      maxLength: 257,
                      pattern: "^\\/(?:[^/~]|~[01])+$",
                    },
                    min: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    max: {
                      type: "integer",
                      minimum: 0,
                      maximum: 9007199254740991,
                    },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "patterns"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noRepeatedIdenticalCall" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolCallCountUnder" },
                    count: {
                      type: "integer",
                      exclusiveMinimum: 0,
                      maximum: 9007199254740991,
                    },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "count"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolCalledBefore" },
                    toolName: { type: "string", minLength: 1 },
                    beforeToolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "toolName", "beforeToolName"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noDeprecatedToolCalled" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "noDestructiveToolCalled" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "toolErrorNamesInput" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "fullPageHasContinuation" },
                    toolName: { type: "string", minLength: 1 },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type"],
                },
                {
                  type: "object",
                  properties: {
                    type: { type: "string", const: "viewContextSent" },
                    toolName: { type: "string", minLength: 1 },
                    needle: { type: "string", minLength: 1, maxLength: 1000 },
                    caseSensitive: { type: "boolean" },
                    role: {
                      type: "string",
                      enum: ["gating", "advisory", "required"],
                    },
                    severity: { type: "string", const: "warn" },
                    evaluator: {
                      type: "object",
                      properties: {
                        id: { type: "string", minLength: 1, maxLength: 64 },
                        version: {
                          type: "integer",
                          exclusiveMinimum: 0,
                          maximum: 9007199254740991,
                        },
                      },
                      required: ["id", "version"],
                      additionalProperties: false,
                    },
                  },
                  required: ["type", "needle"],
                },
              ],
            },
          },
          judge: {
            type: "object",
            properties: { enabled: { type: "boolean" } },
            additionalProperties: false,
          },
          expectedOutput: { type: "string" },
          isNegativeTest: { type: "boolean" },
          inputAnswers: {
            maxItems: 20,
            type: "array",
            items: {
              type: "object",
              properties: {
                server: { type: "string", minLength: 1, maxLength: 200 },
                tool: { type: "string", minLength: 1, maxLength: 256 },
                message: { type: "string", minLength: 1, maxLength: 500 },
                action: {
                  type: "string",
                  enum: ["accept", "decline", "cancel"],
                },
                content: {
                  type: "object",
                  propertyNames: { type: "string" },
                  additionalProperties: {
                    anyOf: [
                      { type: "string" },
                      { type: "number" },
                      { type: "boolean" },
                      { type: "array", items: { type: "string" } },
                    ],
                  },
                },
              },
              required: ["action"],
              additionalProperties: false,
            },
          },
          toolApprovals: {
            maxItems: 20,
            type: "array",
            items: {
              type: "object",
              properties: {
                server: { type: "string", minLength: 1, maxLength: 200 },
                tool: { type: "string", minLength: 1, maxLength: 256 },
                arguments: {
                  type: "object",
                  propertyNames: { type: "string" },
                  additionalProperties: {},
                },
                action: { type: "string", enum: ["approve", "deny"] },
                times: { type: "integer", minimum: 1, maximum: 100 },
              },
              required: ["tool", "action"],
              additionalProperties: false,
            },
          },
          model: { type: "string", minLength: 1 },
          repetitions: { type: "integer", minimum: 1, maximum: 100 },
          passThreshold: { type: "number", minimum: 0, maximum: 1 },
          disabled: { type: "boolean" },
          import: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: ["exact", "approximated", "unsupported", "unresolved"],
              },
              sourceCaseKey: { type: "string", minLength: 1, maxLength: 512 },
              note: { type: "string", minLength: 1, maxLength: 2000 },
            },
            required: ["status"],
            additionalProperties: false,
          },
        },
        required: ["id", "title", "steps"],
        additionalProperties: false,
      },
    },
  },
  required: [
    "schemaVersion",
    "mode",
    "reportingMode",
    "suite",
    "target",
    "defaults",
    "cases",
  ],
  additionalProperties: false,
};
