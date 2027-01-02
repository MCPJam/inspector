// Keep observations independent of authored policies and widget delivery.
type Limit = {
  size: number;
  strategy: string;
  recovery: string;
  unit?: "characters";
  lowerBound?: boolean;
  setting?: string;
  note?: string;
};

type Observation = {
  version: string;
  mode?: string;
  paired: "content" | "structuredContent" | "both";
  empty?: "missing" | "empty";
  followUp?: string;
  limit?: Limit;
};

const codex: Limit = {
  size: 11964,
  strategy: "Middle removed",
  recovery: "Unverified",
  setting: "Token limit for tool results in conversation history",
  note: "The time label takes up some of the space available for the result.",
};

const codexCode: Limit = { ...codex, size: 11952 };

const pi: Limit = {
  size: 20480,
  strategy: "Middle removed",
  recovery: "File saved",
};

const observations: Record<string, Observation[]> = {
  claude: [
    {
      version: "Opus / Sonnet 5.5 Medium",
      paired: "content",
      followUp: "Claude web",
    },
  ],
  chatgpt: [
    {
      version: "openai-mcp 1.0.0",
      paired: "structuredContent",
      followUp: "ChatGPT web",
    },
  ],
  "claude-desktop": [
    { version: "19.9903.1", paired: "content", followUp: "Opus 5.5 Medium" },
  ],
  "github-copilot": [
    { version: "1.7.0", paired: "both", followUp: "Fusion Standard" },
  ],
  cursor: [
    {
      version: "3.34.14",
      paired: "content",
      empty: "missing",
      followUp: "Gemini 4 Neon Medium",
    },
  ],
  grokbot: [
    {
      version: "1.11.1",
      paired: "both",
      followUp: "One private conversation reused across trials",
    },
  ],
  "claude-code": [
    {
      version: "2.1.341",
      paired: "structuredContent",
      limit: {
        size: 50000,
        unit: "characters",
        strategy: "First 2 KB preview",
        recovery: "File reported",
        setting: "Character limit set by the tool author",
        note: "Applies to successful text results. The token limit applies separately.",
      },
    },
  ],
  "codex-cli": [
    { version: "0.172.0", paired: "structuredContent", limit: codex },
  ],
  codex: [
    {
      version: "Desktop app-server 0.177.4",
      mode: "Direct",
      paired: "structuredContent",
      limit: codex,
    },
    {
      version: "Desktop app-server 0.177.4",
      mode: "Code mode",
      paired: "both",
      limit: codexCode,
    },
  ],
  pi: [
    { version: "1.10.0", mode: "Direct", paired: "content", limit: pi },
    {
      version: "1.10.0",
      mode: "Code mode",
      paired: "both",
      limit: { ...pi, size: 40000 },
    },
  ],
  opencode: [
    {
      version: "1.19.6",
      paired: "content",
      limit: {
        size: 51200,
        strategy: "First complete lines",
        recovery: "File reported",
        setting: "Tool output size and line limits",
        note: "Also limited to 2,000 lines. One oversized line left no inline text.",
      },
    },
  ],
  mcpjam: [
    {
      version: "3.30.0",
      mode: "Plain tool",
      paired: "both",
      limit: {
        size: 200000,
        lowerBound: true,
        strategy: "Limit not reached",
        recovery: "Untested",
      },
    },
    { version: "3.30.0", mode: "MCP App", paired: "content", empty: "empty" },
  ],
};

export const visibilityRows = [
  "content",
  "structuredContent",
  "Result _meta",
  "Fallback behavior",
  "Duplicate token risk",
] as const;
export const limitRows = [
  "Maximum inline output",
  "Estimated token capacity",
  "Truncation strategy",
  "Full result recoverable",
  "Configurable limit",
] as const;
export type Metric =
  (typeof visibilityRows)[number] | (typeof limitRows)[number];

export function variants(id: string): (Observation | undefined)[] {
  return Object.prototype.hasOwnProperty.call(observations, id)
    ? observations[id]
    : [undefined];
}

export function measurement(row: Metric, observation?: Observation) {
  const version = observation?.version ?? "Unknown";
  const unknown = {
    value: "Unverified",
    detail:
      "No verified observation. Source and confidence unavailable. Client version " +
      version +
      ". No verification date.",
  };
  if (!observation) return unknown;
  const { paired, empty, followUp, limit, mode } = observation;
  const evidence = (value: string, source: string, confidence = "High") => ({
    value,
    detail: [
      source.trim().replace(/\.$/, ""),
      confidence + " confidence",
      version,
      "13 Dec 2026",
    ].join(" · "),
  });
  const code = mode === "Code mode";
  const context = code ? " Full result printed by script." : "";
  const method = followUp
    ? "10 controlled follow-up submissions per case. " +
      followUp +
      ". Missing markers cannot prove filtering."
    : "Captured outgoing model request." + context;
  if (row === "Duplicate token risk") {
    return evidence(
      paired === "both" ? "Possible" : "Not observed",
      method +
        " Inferred from distinct markers. We did not test whether the client removes identical results or how much they cost.",
      "Limited",
    );
  }
  if (row === "Fallback behavior") {
    const fallback =
      empty === "missing"
        ? "JSON not observed"
        : empty === "empty"
          ? "Empty result"
          : "JSON used";
    return evidence(
      fallback,
      method +
        " With content empty and JSON present. Text alone worked in the control.",
    );
  }
  if (
    row === "content" ||
    row === "structuredContent" ||
    row === "Result _meta"
  ) {
    const hit = row !== "Result _meta" && (paired === "both" || row === paired);
    return evidence(
      hit ? "Observed" : followUp ? "Not observed" : "Absent",
      method +
        " Distinct codes in text, JSON and result metadata. Both text and JSON present.",
    );
  }
  if (!limit) return unknown;
  const {
    size,
    strategy,
    recovery,
    lowerBound,
    setting,
    unit = "bytes",
  } = limit;
  const tested = lowerBound
    ? "Full result through 200,000 bytes. Upper bound unknown."
    : size.toLocaleString("en-US") +
      " " +
      unit +
      " complete. First shortened at " +
      (size + 1).toLocaleString("en-US") +
      ".";
  const source = [
    "We checked the request to a local model provider using one line of text with one byte per character.",
    tested,
    code ? "Includes the JSON around the result." : "",
    limit.note,
  ]
    .filter(Boolean)
    .join(" ");
  const prefix = lowerBound ? "≥" : "";
  switch (row) {
    case "Maximum inline output":
      return evidence(
        prefix +
          (unit === "characters"
            ? "50K chars"
            : Number((size / 1000).toFixed(2)) + " KB"),
        source,
      );
    case "Estimated token capacity":
      return evidence(
        (lowerBound ? "≥" : "~") + Number((size / 4000).toFixed(1)) + "K",
        source +
          " Estimated at four bytes per token. Actual counts vary by text and model.",
        "Low",
      );
    case "Truncation strategy":
      return evidence(strategy, source);
    case "Full result recoverable":
      return recovery === "Unverified" || lowerBound
        ? unknown
        : evidence(
            recovery,
            source +
              " The client gave a file path. We did not test whether the agent could read the file.",
            "Moderate",
          );
    case "Configurable limit":
      return setting
        ? evidence(
            "Documented",
            "Client documentation. " +
              setting +
              ". We tested the default settings.",
            "Moderate",
          )
        : unknown;
  }
}
