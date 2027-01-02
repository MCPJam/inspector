import { createInterface } from "node:readline/promises";
import {
  buildEvalIterationsCommand,
  type LocalEvalRunUploadOutcome,
} from "@mcpjam/sdk";
import type { ReporterFormat } from "./reporting.js";

const CI_ENV_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "BUILDKITE",
  "JENKINS_URL",
  "TF_BUILD",
  "TRAVIS",
  "BITBUCKET_BUILD_NUMBER",
] as const;

export function isCiEnvironment(env: NodeJS.ProcessEnv): boolean {
  for (const key of CI_ENV_VARS) {
    const value = env[key];
    if (value && value !== "0" && value.toLowerCase() !== "false") {
      return true;
    }
  }
  return false;
}

export interface LocalUploadPromptGate {
  uploadFlag?: boolean;
  isTTY: boolean;
  env: NodeJS.ProcessEnv;
  quiet: boolean;
  reporter?: ReporterFormat;
  format: string;
  hasUploader: boolean;
  projectId?: string;
  suiteId?: string;
}

export function shouldPromptForLocalUpload(
  gate: LocalUploadPromptGate
): boolean {
  if (gate.uploadFlag === true || gate.uploadFlag === false) return false;
  if (!gate.isTTY) return false;
  if (isCiEnvironment(gate.env)) return false;
  if (gate.quiet) return false;
  if (gate.reporter !== undefined) return false;
  if (gate.format === "json") return false;
  if (!gate.hasUploader) return false;
  if (!gate.projectId?.trim()) return false;
  if (!gate.suiteId?.trim()) return false;
  return true;
}

export function buildLocalUploadPromptQuestion(projectId: string): string {
  return `Upload this run (including conversation and tool results) to project ${projectId}? [y/N] `;
}

export function isAffirmativeUploadAnswer(answer: string): boolean {
  const normalized = answer.trim().toLowerCase();
  return normalized === "y" || normalized === "yes";
}

export async function promptLocalUploadOnTty(
  question: string
): Promise<string> {
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return await rl.question(question);
  } catch {
    return "";
  } finally {
    rl.close();
  }
}

export function formatPostPromptUploadOutcome(
  outcome: LocalEvalRunUploadOutcome
): string[] {
  if (outcome.status === "uploaded") {
    const lines = [`Uploaded run: ${outcome.runId}`];
    if (outcome.url) lines.push(`Link: ${outcome.url}`);
    lines.push(
      `List iterations: ${buildEvalIterationsCommand(outcome.runId, outcome.projectId)}`
    );
    lines.push(`Inspect trace: ${outcome.traceCommand}`);
    return lines;
  }
  return [`Kept local: ${outcome.message}`];
}
