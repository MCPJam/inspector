import { createSecretScrubber, MIN_SCRUBBABLE_LENGTH } from "@/shared/secret-scrubber";
import { fetchRuntimeSecrets } from "../../../utils/harness/runtime-secrets";
import { secretNamesIn } from "../../../utils/secrets/secret-placeholders";

/**
 * `{{secret:NAME}}` in an agent step, handled as the readiness sign-in agent
 * handles it: the model reads and writes the reference only, the value is
 * substituted when a field is typed, and anything sent to the model is
 * scrubbed of the values first.
 */

/** Values for the names asked, or why they can't be had (a clause). Never logged. */
export type AgentStepSecrets = (
  names: readonly string[],
) => Promise<ReadonlyMap<string, string> | { unavailable: string }>;

/** The project environment's secrets, which only a hosted run can read. */
export function projectSecretsFor(args: {
  bearer: () => string | undefined;
  projectId?: string;
  environmentId?: string;
}): AgentStepSecrets | undefined {
  const { projectId, environmentId } = args;
  if (!projectId || !environmentId) return undefined;
  return async (names) => {
    const fetched = await fetchRuntimeSecrets(args.bearer(), { projectId, environmentId });
    if (!fetched.ok) {
      return { unavailable: "MCPJam couldn't read the project's secrets" };
    }
    return new Map(
      fetched.secrets
        .filter((secret) => names.includes(secret.name))
        .map((secret) => [secret.name, secret.value]),
    );
  };
}

export type ResolvedAgentSecrets =
  | { values: ReadonlyMap<string, string>; scrub: (text: string) => string }
  | { failure: string };

/** Resolves every secret the instruction names, or says which one it can't. */
export async function resolveAgentSecrets(
  instruction: string,
  secrets: AgentStepSecrets | undefined,
): Promise<ResolvedAgentSecrets> {
  const names = secretNamesIn(instruction);
  if (names.length === 0) return { values: new Map(), scrub: (text) => text };
  if (!secrets) {
    return {
      failure: `This run can't read project secrets, so the agent step can't type {{secret:${names[0]}}}. Run the case on MCPJam from a project environment that has ${names[0]}.`,
    };
  }
  const values = await secrets(names);
  if ("unavailable" in values) {
    return {
      failure: `${values.unavailable}, so the agent step can't type {{secret:${names[0]}}}. Try the run again.`,
    };
  }
  const missing = names.find((name) => !values.has(name));
  if (missing) {
    return {
      failure: `The project environment has no secret named ${missing}, so the agent step can't type {{secret:${missing}}}. Add it to the environment, then run the case again.`,
    };
  }
  const short = names.find((name) => values.get(name)!.length < MIN_SCRUBBABLE_LENGTH);
  if (short) {
    return {
      failure: `The secret ${short} is shorter than ${MIN_SCRUBBABLE_LENGTH} characters, too short to keep out of what the agent step's model reads. Give it a longer value.`,
    };
  }
  const scrubber = createSecretScrubber(
    names.map((name) => ({ name, value: values.get(name)! })),
    { replacement: (name) => `{{secret:${name}}}` },
  );
  return {
    values,
    scrub: (text) => (scrubber ? scrubber.scrubString(text) : text),
  };
}
