import type { RoundSkillEvidence } from "../../src/mocks/skill-evidence.js";

export const skillUri = "skill://lookup/SKILL.md";
export const companion = "skill://lookup/reference.md";

export function roundSkills(): RoundSkillEvidence {
  const parent: RoundSkillEvidence["candidate"] = {
    complete: true,
    observations: [
      {
        caseKey: "search",
        model: "client/model",
        iterationNumber: 1,
        turnIndex: 0,
        discovery: "complete",
        skills: [
          {
            uri: skillUri,
            manifestDigest: "version-1",
            delivery: "delivered",
            files: [
              { uri: skillUri, digest: "main" },
              { uri: companion, digest: "reference" },
            ],
          },
        ],
        reads: [
          { skillUri, uri: companion, digest: "reference", status: "verified" },
        ],
      },
    ],
  };
  const original = structuredClone(parent);
  for (const turn of original.observations) {
    turn.reads = [];
    for (const skill of turn.skills) skill.delivery = "filtered";
  }
  const candidate = structuredClone(parent);
  for (const turn of candidate.observations) {
    turn.skills = [];
    turn.reads = [];
  }
  return { candidate, parent, original };
}
