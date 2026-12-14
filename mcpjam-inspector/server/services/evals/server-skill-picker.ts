import { checkSkillIdentity, type SkillEntry } from "@mcpjam/sdk";
import { z } from "zod";
import { makeEvalSkillManifest } from "./server-skill-manifest.js";
import {
  callEvalSkillBackend,
  evalSkillUnavailable,
  fetchEvalSkillManifest,
  resolveEvalSkillOrigin,
  withEvalSkillOrigin,
} from "./server-skill-origin.js";

type Candidate = { projectId: string; serverId: string };

export async function listSharedEvalSkills(
  bearer: string,
  { projectId, serverId }: Candidate,
) {
  const origin = await resolveEvalSkillOrigin(
    bearer,
    projectId,
    serverId,
    true,
  );
  if (!origin) return { skills: [] };
  return withEvalSkillOrigin(origin, serverId, async (manager) => {
    if (!(await manager.ensureSkillsSupport(serverId)).active)
      return { skills: [] };
    const cursors = new Set<string>();
    const entries = new Map<string, SkillEntry | null>();
    let cursor: string | undefined;
    do {
      const page = await manager.listServerSkills(
        serverId,
        cursor === undefined ? undefined : { cursor },
        { cacheMode: "bypass" },
      );
      if (page.cacheScope !== "public" || !page.ttlMs || page.ttlMs < 0)
        return { skills: [] };
      for (const entry of page.skills) {
        entries.set(entry.uri, entries.has(entry.uri) ? null : entry);
      }
      cursor = page.nextCursor;
      if (cursor !== undefined) {
        if (cursors.has(cursor) || cursors.size >= 100) {
          throw evalSkillUnavailable(
            "The server’s skills list did not finish. Check the server and try again.",
          );
        }
        cursors.add(cursor);
      }
    } while (cursor !== undefined);
    return {
      skills: [...entries.values()].flatMap((entry) => {
        if (!entry) return [];
        try {
          makeEvalSkillManifest(entry);
          const identity = checkSkillIdentity(entry.uri, entry.frontmatter);
          return identity.ok
            ? [
                {
                  serverId,
                  uri: entry.uri,
                  name: identity.name,
                  description: identity.description,
                },
              ]
            : [];
        } catch (error) {
          // Listing can contain private, dynamic or otherwise ineligible rows.
          if (error instanceof Error) return [];
          throw error;
        }
      }),
    };
  });
}

export async function confirmSharedEvalSkill(
  bearer: string,
  { projectId, serverId, uri }: Candidate & { uri: string },
) {
  const origin = await resolveEvalSkillOrigin(bearer, projectId, serverId);
  if (!origin)
    throw evalSkillUnavailable("This server no longer offers shared skills.");
  const manifest = await withEvalSkillOrigin(origin, serverId, (manager) =>
    fetchEvalSkillManifest(manager, serverId, uri),
  );
  return callEvalSkillBackend(
    bearer,
    "confirm",
    {
      projectId,
      serverId,
      connectionFingerprint: origin.connectionFingerprint,
      manifest,
    },
    z.object({
      selectionId: z.string(),
      versionId: z.string(),
      versionHash: z.string(),
    }),
  );
}
