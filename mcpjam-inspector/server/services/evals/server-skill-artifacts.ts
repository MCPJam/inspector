import {
  checkSkillIdentity,
  verifyDigest,
  verifySkillMarkdown,
} from "@mcpjam/sdk";
import { z } from "zod";
import { assignServerSlugs } from "../../../shared/server-skill-refs.js";
import type { RunBearer } from "../../utils/run-bearer.js";
import { MAX_SERVER_SKILL_PROMPT_BYTES } from "../../utils/computers/server-skill-reads.js";
import type {
  EffectiveCapabilitySet,
  RuntimeServerSkill,
} from "../environments/effective-capabilities.js";
import {
  EVAL_SKILL_BODY,
  makeEvalSkillManifest,
  type EvalSkillPin,
} from "./server-skill-manifest.js";
import {
  assertEvalSkillShareable,
  callEvalSkillBackend,
  resolveEvalSkillOrigin,
  withEvalSkillOrigin,
} from "./server-skill-origin.js";

const artifact = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), url: z.string().url() }),
  z.object({ status: z.literal("unread"), connectionFingerprint: z.string() }),
  z.object({ status: z.literal("unavailable") }),
]);
const wireRead = z.object({
  resultType: z.literal("complete").optional(),
  ttlMs: z.number().optional(),
  cacheScope: z.string().optional(),
  contents: z.tuple([
    z.union([
      z.object({
        uri: z.string(),
        text: z.string(),
        blob: z.never().optional(),
      }),
      z.object({
        uri: z.string(),
        blob: z.string(),
        text: z.never().optional(),
      }),
    ]),
  ]),
});

export type EvalSkillAccess = {
  bearer: RunBearer;
  runId: string;
  projectId: string;
};

export function assertLazyEvalSkillsSupported(
  pins: readonly EvalSkillPin[],
  supported: boolean,
) {
  if (pins.length > 0 && !supported) {
    throw new Error(
      "This run requires shared server skills. Run it with MCPJam’s built-in agent.",
    );
  }
}

function missingVersion() {
  return new Error(
    "The requested file is unavailable for this frozen skill version.",
  );
}

async function downloadFrozenFile(url: string, size: number) {
  if (!["https:", "http:"].includes(new URL(url).protocol))
    throw missingVersion();
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok || !response.body) throw missingVersion();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > size) {
        await reader.cancel();
        throw missingVersion();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

async function readFrozenFile(
  access: EvalSkillAccess,
  pin: EvalSkillPin,
  path: string,
) {
  const { manifest } = pin;
  const entry =
    path === EVAL_SKILL_BODY
      ? manifest.body
      : manifest.files.find((file) => file.path === path);
  if (!entry) throw missingVersion();
  const params = { runId: access.runId, versionId: pin.versionId, path };
  const stored = await callEvalSkillBackend(
    access.bearer,
    "lookup",
    params,
    artifact,
  );
  if (!stored || stored.status === "unavailable") throw missingVersion();
  let bytes: Buffer;
  if (stored.status === "ready") {
    bytes = await downloadFrozenFile(stored.url, entry.size);
  } else {
    const origin = await resolveEvalSkillOrigin(
      access.bearer,
      access.projectId,
      pin.serverId,
    );
    if (
      !origin ||
      origin.connectionFingerprint !== stored.connectionFingerprint
    )
      throw missingVersion();
    bytes = await withEvalSkillOrigin(origin, pin.serverId, async (manager) => {
      const result = wireRead.parse(
        await manager.readResource(
          pin.serverId,
          { uri: entry.uri },
          { cacheMode: "bypass" },
        ),
      );
      assertEvalSkillShareable(result);
      const [content] = result.contents;
      if (content.uri !== entry.uri) throw missingVersion();
      if (content.text !== undefined) {
        if (Buffer.byteLength(content.text) !== entry.size)
          throw integrityFailure();
        return Buffer.from(content.text, "utf8");
      }
      if (content.blob.length > 4 * Math.ceil(entry.size / 3))
        throw integrityFailure();
      const decoded = Buffer.from(content.blob, "base64");
      if (decoded.toString("base64") !== content.blob) throw integrityFailure();
      return decoded;
    });
  }
  const exactBytes = Uint8Array.from(bytes);
  if (
    bytes.byteLength !== entry.size ||
    !(await verifyDigest(exactBytes, entry.digest)).ok
  ) {
    throw integrityFailure();
  }
  const body =
    path === EVAL_SKILL_BODY
      ? (
          await verifySkillMarkdown({
            entry: {
              uri: manifest.skillUri,
              frontmatter: manifest.frontmatter,
              resources: [manifest.body, ...manifest.files],
            },
            markdown: "",
            bytes: exactBytes,
          })
        ).body
      : null;
  if (stored.status === "unread") {
    const persisted = await callEvalSkillBackend(
      access.bearer,
      "persist",
      {
        ...params,
        connectionFingerprint: stored.connectionFingerprint,
        bytesBase64: bytes.toString("base64"),
      },
      artifact,
    );
    if (persisted?.status !== "ready") throw missingVersion();
  }
  return { bytes, body };
}

function integrityFailure() {
  return new Error(
    "The file did not match this frozen skill version’s size or SHA-256 digest.",
  );
}

export function runtimeEvalServerSkills(args: {
  pins: readonly EvalSkillPin[];
  access: EvalSkillAccess;
  set: EffectiveCapabilitySet;
  serverIds: readonly string[];
  serverNames?: readonly string[];
}): RuntimeServerSkill[] {
  const labels = new Map(
    assignServerSlugs(
      args.serverIds.map((serverId, index) => ({
        serverId,
        serverLabel: args.serverNames?.[index] ?? serverId,
      })),
    ).map(({ server, serverSlug }) => [
      server.serverId,
      { ...server, serverSlug },
    ]),
  );
  const refs = new Set(
    [
      ...args.set.serverSkills,
      ...args.set.standaloneSkills,
      ...args.set.pluginSkills,
    ].map(({ ref }) => ref),
  );
  return args.pins.map((pin) => {
    const { manifest } = pin;
    const valid = makeEvalSkillManifest({
      uri: manifest.skillUri,
      frontmatter: manifest.frontmatter,
      resources: [manifest.body, ...manifest.files],
    });
    const identity = checkSkillIdentity(
      manifest.skillUri,
      manifest.frontmatter,
    );
    const label = labels.get(pin.serverId);
    if (
      !label ||
      !identity.ok ||
      valid.body.uri !== manifest.body.uri ||
      valid.files.some(
        (file, index) => file.path !== manifest.files[index]?.path,
      )
    ) {
      throw missingVersion();
    }
    const baseRef = `${label.serverSlug}/${identity.name}`;
    const ref = refs.has(baseRef)
      ? `${baseRef}~${pin.versionHash.slice(0, 12)}`
      : baseRef;
    if (refs.has(ref))
      throw new Error(
        "This run’s shared server skills have conflicting references.",
      );
    refs.add(ref);
    return {
      ref,
      skillId: pin.selectionId,
      name: identity.name,
      description: identity.description,
      aggregateHash: pin.versionHash,
      frozenManifest: true,
      serverId: pin.serverId,
      serverLabel: label.serverLabel,
      skillUri: manifest.skillUri,
      versionId: pin.versionId,
      versionNumber: 0,
      capturedAt: 0,
      content: async () => {
        if (manifest.body.size > MAX_SERVER_SKILL_PROMPT_BYTES) {
          throw new Error(
            "This frozen skill is too large to load into the model.",
          );
        }
        const { body } = await readFrozenFile(
          args.access,
          pin,
          EVAL_SKILL_BODY,
        );
        if (body === null) throw missingVersion();
        return body;
      },
      files: manifest.files.map(({ path, size }) => ({
        path,
        size,
        url: null,
        read: async () => (await readFrozenFile(args.access, pin, path)).bytes,
      })),
    };
  });
}
