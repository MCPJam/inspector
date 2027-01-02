import {
  checkManifestLimits,
  checkSkillIdentity,
  parseDigest,
} from "@mcpjam/sdk";
import { z } from "zod";

export const EVAL_SERVER_SKILLS_CAPABILITY = "eval-server-skills:v1";
export const EVAL_SKILL_BODY = "SKILL.md";
export const MAX_EVAL_SKILL_FILE_BYTES = 2 * 1024 * 1024;

const resource = z.object({
  uri: z.string().min(1),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  size: z.number().int().min(0).max(MAX_EVAL_SKILL_FILE_BYTES),
});
const frontmatter = z.record(z.string(), z.unknown());
const manifest = z.object({
  skillUri: z.string(),
  frontmatter,
  body: resource,
  files: z.array(resource.extend({ path: z.string() })),
});
export type EvalSkillManifest = z.infer<typeof manifest>;

export const evalSkillPins = z.array(
  z.object({
    selectionId: z.string(),
    versionId: z.string(),
    versionHash: z.string(),
    serverId: z.string(),
    manifest,
  }),
);
export type EvalSkillPin = z.infer<typeof evalSkillPins>[number];

export const evalSkillPreflight = z.object({
  version: z.literal(1),
  required: z.boolean(),
  latest: z.array(
    z
      .object({
        serverId: z.string(),
        skillUri: z.string(),
        connectionFingerprint: z.string(),
      })
      .and(
        z.union([
          z.object({ selectionId: z.string() }),
          z.object({ serverSkillId: z.string() }),
        ]),
      ),
  ),
});
export type EvalSkillPreflight = z.infer<typeof evalSkillPreflight>;

function relativePath(uri: string, root: string): string {
  if (!uri.startsWith(root)) return "";
  const path = uri.slice(root.length);
  return path
    .split("/")
    .every(
      (segment) =>
        segment !== "." && segment !== ".." && /^[\w. -]+$/.test(segment),
    )
    ? path
    : "";
}

function manifestFailure(): never {
  throw new Error(
    "This server skill does not offer a complete, verifiable shared manifest.",
  );
}

export function makeEvalSkillManifest(input: {
  uri: string;
  frontmatter: unknown;
  resources?: unknown;
}): EvalSkillManifest {
  const { uri: skillUri, frontmatter: metadata, resources } = input;
  const url = URL.canParse(skillUri) ? new URL(skillUri) : null;
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !skillUri.endsWith("/SKILL.md") ||
    !Array.isArray(resources) ||
    !checkSkillIdentity(skillUri, metadata).ok
  ) {
    manifestFailure();
  }
  const attrs = frontmatter.parse(metadata);
  const root = skillUri.slice(0, -EVAL_SKILL_BODY.length);
  const checked = z
    .array(
      z.object({
        uri: z.string(),
        size: z.number(),
        digest: z.string(),
      }),
    )
    .parse(resources);
  if (!checkManifestLimits(checked).ok) manifestFailure();
  const seen = new Set<string>();
  const files: EvalSkillManifest["files"] = [];
  let body: EvalSkillManifest["body"] | undefined;
  for (const entry of checked) {
    const path = relativePath(entry.uri, root);
    const digest = parseDigest(entry.digest);
    if (!path || seen.has(path) || digest?.algorithm !== "sha256") {
      manifestFailure();
    }
    seen.add(path);
    const file = resource.parse({ ...entry, digest: `sha256:${digest.hex}` });
    if (entry.uri === skillUri) body = file;
    else files.push({ ...file, path });
  }
  if (!body) manifestFailure();
  return { skillUri, frontmatter: attrs, body, files };
}
