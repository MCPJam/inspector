import * as readline from "node:readline/promises";
import type { PlatformProject } from "@mcpjam/sdk/platform";
import { cliError, type CliError, type OutputFormat } from "./output.js";

/** Exit 2, like every other missing or invalid argument. */
const PROJECT_REQUIRED_EXIT_CODE = 2;

type ProjectChoice = Pick<PlatformProject, "id" | "name">;

/** Whether a person is at the keyboard and is not reading machine output. */
export function canPromptForProject(format: OutputFormat): boolean {
  return (
    format === "human" &&
    Boolean(process.stdin.isTTY) &&
    Boolean(process.stderr.isTTY) &&
    !process.env.CI
  );
}

/**
 * The refusal for a command that needs a project and was given none. The
 * projects are in `details`, so an agent can ask the user in chat and retry
 * with `--project <id>`.
 */
export function projectRequiredError(
  projects: readonly ProjectChoice[],
): CliError {
  return cliError(
    "PROJECT_REQUIRED",
    projects.length === 0
      ? "No project was given, and this account has none. Create one with `mcpjam cloud projects create`, then retry with --project <id>."
      : "No project was given. Ask the user which one to use, then retry with --project <id>.",
    PROJECT_REQUIRED_EXIT_CODE,
    { projects: projects.map(({ id, name }) => ({ id, name })) },
  );
}

/** The project a typed answer names: its number in the list, or its id. */
export function projectFromAnswer(
  answer: string,
  projects: readonly ProjectChoice[],
): ProjectChoice | undefined {
  const typed = answer.trim();
  return (
    projects.find((project) => project.id === typed) ??
    (/^\d+$/.test(typed) ? projects[Number(typed) - 1] : undefined)
  );
}

/**
 * Ask which project to use. The list and question go to stderr so stdout stays
 * the result. Ctrl-C, Ctrl-D and an empty answer choose nothing.
 */
export async function promptForProject(
  projects: readonly ProjectChoice[],
): Promise<ProjectChoice> {
  if (projects.length === 0) throw projectRequiredError(projects);
  const reader = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  const closed = new AbortController();
  reader.once("close", () => closed.abort());
  try {
    process.stderr.write("Which project should this use?\n");
    projects.forEach((project, index) => {
      process.stderr.write(`  ${index + 1}. ${project.name} (${project.id})\n`);
    });
    for (;;) {
      const answer = await reader
        .question("Project number or ID: ", { signal: closed.signal })
        .catch((error: unknown) => {
          // The person closed the prompt, which is an answer of "none".
          if (closed.signal.aborted) return "";
          throw error;
        });
      if (!answer.trim()) throw projectRequiredError(projects);
      const chosen = projectFromAnswer(answer, projects);
      if (chosen) return chosen;
      process.stderr.write(
        `Enter a number from 1 to ${projects.length}, or a project ID.\n`,
      );
    }
  } finally {
    reader.close();
  }
}
