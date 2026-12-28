import {
  declareEvalSuiteFileValidity,
  loadEvalSuiteFile,
} from "@mcpjam/sdk";
import {
  projectResolutionError,
  resolveProject,
  type PlatformApiClient,
} from "@mcpjam/sdk/platform";
import {
  declaredCodeGrading,
  staleCodeGrading,
} from "./eval-run-file-code-grading.js";
import {
  looksLikeCreateEvalApiJson,
  refuseRepetitions,
  refuseUnsupportedHostedSemantics,
  sha256HexOfBuffer,
  suiteFileLoadError,
  syncFileOwnedCases,
} from "./eval-run-file.js";
import {
  negotiateEvalVocabulary,
  suiteDetailFromWire,
} from "./eval-vocabulary.js";
import { type OutputFormat, usageError } from "./output.js";

export interface RegisterEvalSuiteResult {
  registered: true;
  created: boolean;
  project: { id: string; name: string };
  suite: {
    id: string;
    declaredSuiteId: string;
    name: string;
    sourceHash: string;
  };
  cases: {
    total: number;
    enabled: number;
    created: number;
    updated: number;
    deleted: number;
  };
  nextCommand: string;
}

const REGISTER_ONLY_INCOMPATIBLE_FLAGS: ReadonlyArray<
  readonly [key: string, flag: string]
> = [
  ["wait", "--wait"],
  ["waitTimeout", "--wait-timeout"],
  ["reporter", "--reporter"],
  ["out", "--out"],
  ["idempotencyKey", "--idempotency-key"],
  ["case", "--case"],
  ["iterations", "--iterations"],
  ["repetitions", "--repetitions"],
  ["mode", "--mode"],
  ["notes", "--notes"],
  ["minPassRate", "--min-pass-rate"],
  ["matchOptions", "--match-options"],
  ["excludeSkills", "--exclude-skills"],
  ["refreshSnapshot", "--refresh-snapshot"],
  ["allTargets", "--all-targets"],
  ["server", "--server"],
  ["account", "--account"],
  ["environment", "--environment"],
  ["client", "--client"],
  ["host", "--host"],
  ["composeClient", "--compose-client"],
  ["composeHost", "--compose-host"],
  ["composeComputer", "--compose-computer"],
  ["composeModel", "--compose-model"],
  ["composeModelSelection", "--compose-model-selection"],
  ["withClientDefault", "--with-client-default"],
  ["saveTargets", "--save-targets"],
  ["composeServer", "--compose-server"],
  ["composeServerGroup", "--compose-server-group"],
  ["composeHostServers", "--compose-host-servers"],
  ["composeSkill", "--compose-skill"],
  ["composeSecret", "--compose-secret"],
  ["allowApproximated", "--allow-approximated"],
  ["approvalReason", "--approval-reason"],
];

function isOptionPresent(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== false;
}

export function assertRegisterOnlyOptions(
  options: Record<string, unknown>
): void {
  if (!options.file) {
    throw usageError("--register-only requires --file <path>.");
  }
  const incompatible = REGISTER_ONLY_INCOMPATIBLE_FLAGS.filter(([key]) =>
    isOptionPresent(options[key])
  ).map(([, flag]) => flag);
  if (incompatible.length > 0) {
    throw usageError(
      `--register-only cannot be combined with launch-only flags: ${incompatible.join(", ")}.`
    );
  }
}

function quoteShellArg(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildNextUploadCommand(filePath?: string, projectId?: string): string {
  const target = filePath ? quoteShellArg(filePath) : "<suite-file>";
  const projectFlag = projectId ? ` --project ${quoteShellArg(projectId)}` : "";
  return `mcpjam test ${target}${projectFlag} --upload`;
}

/**
 * Syncs a versioned suite file and its cases into a project without running
 * hosted-only checks, launching a run, requesting prepay/disclosure, or
 * sending local server connection settings (only server names and optional
 * cloud server IDs are sent).
 */
export async function executeEvalRegisterFromFile(
  context: {
    client: PlatformApiClient;
    signal: AbortSignal;
  },
  params: {
    source: { text: string; bytes: number; buffer: Uint8Array };
    label: string;
    filePath?: string;
    projectSelector?: string;
  }
): Promise<RegisterEvalSuiteResult> {
  const page = await context.client.listProjects(
    {},
    { signal: context.signal }
  );
  const resolution = resolveProject(page.items, params.projectSelector);
  if (!resolution.ok) {
    throw projectResolutionError(resolution.message);
  }
  const project = resolution.project;

  const negotiated = await negotiateEvalVocabulary(context.client, {
    projectId: project.id,
    signal: context.signal,
  });

  if (looksLikeCreateEvalApiJson(params.source.text)) {
    throw usageError(
      "That looks like an eval create API body, not a versioned suite file. Use `eval create --file` to author a suite from that JSON."
    );
  }

  const loaded = loadEvalSuiteFile(params.source.text, {
    byteLength: params.source.bytes,
  });
  if (!loaded.ok) {
    throw suiteFileLoadError(params.label, loaded);
  }
  refuseRepetitions(loaded);
  refuseUnsupportedHostedSemantics(loaded);

  const sourceHash = sha256HexOfBuffer(params.source.buffer);
  const authored = loaded.authored;
  const servers = authored.target.servers ?? [];

  const syncedOnWire = await negotiated.client.syncFileOwnedEvalSuite(
    {
      projectId: project.id,
      body: {
        judge: authored.defaults.judge ?? null,
        ...declaredCodeGrading(authored.defaults),
        declaredSuiteId: authored.suite.id,
        name: authored.suite.name,
        ...(authored.suite.description !== undefined
          ? { description: authored.suite.description }
          : {}),
        sourceHash,
        ...(authored.provenance ? { provenance: authored.provenance } : {}),
        verdictPolicyVersion: 2,
        verdictPolicyDefaults: {
          repetitions: loaded.resolved.defaults.iterations,
          passThreshold: loaded.resolved.defaults.passThreshold,
          validity: declareEvalSuiteFileValidity(
            loaded.resolved.defaults.validity
          ),
        },
        environment: {
          servers: servers.map((server) => server.name),
          ...(servers.some((server) => server.id)
            ? {
                serverBindings: servers
                  .filter((server) => server.id)
                  .map((server) => ({
                    serverName: server.name,
                    projectServerId: server.id,
                  })),
              }
            : {}),
        },
        defaultConfig: {
          modelId: authored.defaults.model,
          ...(authored.defaults.systemPrompt !== undefined
            ? { systemPrompt: authored.defaults.systemPrompt }
            : {}),
          ...(authored.defaults.temperature !== undefined
            ? { temperature: authored.defaults.temperature }
            : {}),
        },
      },
    },
    { signal: context.signal }
  );

  const staleGrading = staleCodeGrading(authored.defaults, syncedOnWire.suite);
  if (staleGrading) {
    await negotiated.client.syncFileOwnedEvalSuite(
      {
        projectId: project.id,
        body: {
          declaredSuiteId: authored.suite.id,
          name: authored.suite.name,
          sourceHash,
          ...staleGrading,
        },
      },
      { signal: context.signal }
    );
  }

  const synced = {
    ...syncedOnWire,
    suite: suiteDetailFromWire(negotiated.vocabulary, syncedOnWire.suite),
  };

  const cases = loaded.resolved.cases;
  const syncedCases = await syncFileOwnedCases(negotiated.client, {
    projectId: project.id,
    suiteId: synced.suite.id,
    cases,
    declaredCaseIds: new Set(cases.map((testCase) => testCase.id)),
    declaredSuiteId: authored.suite.id,
    vocabulary: negotiated.vocabulary,
    signal: context.signal,
  });

  return {
    registered: true,
    created: synced.created,
    project: { id: project.id, name: project.name },
    suite: {
      id: synced.suite.id,
      declaredSuiteId: authored.suite.id,
      name: synced.suite.name ?? authored.suite.name,
      sourceHash,
    },
    cases: {
      total: cases.length,
      enabled: syncedCases.enabledCases.length,
      created: syncedCases.created,
      updated: syncedCases.updated,
      deleted: syncedCases.deleted,
    },
    nextCommand: buildNextUploadCommand(
      params.filePath,
      params.projectSelector ? project.id : undefined
    ),
  };
}

export function writeRegisterSuiteSummary(
  format: OutputFormat,
  result: RegisterEvalSuiteResult
): void {
  if (format !== "human") return;
  const action = result.created ? "Registered" : "Updated";
  const caseWord = result.cases.total === 1 ? "case" : "cases";
  process.stdout.write(
    `${action} suite ${result.suite.name} (${result.suite.id}, suite.id=${result.suite.declaredSuiteId}) in project ${result.project.name} (${result.project.id}): ${result.cases.total} ${caseWord} (${result.cases.created} created, ${result.cases.updated} updated, ${result.cases.deleted} deleted).\n`
  );
  process.stdout.write(`Next: ${result.nextCommand}\n`);
}
