/** The authorized run projection. No account, trace, file contents or cache keys. */
type Skill = {
  uri: string;
  manifestDigest: string;
  delivery: "delivered" | "omitted" | "filtered";
  files: { uri: string; digest?: string }[];
};

type Read = {
  skillUri: string;
  uri: string;
  digest?: string;
  status: "verified" | "changed" | "missing" | "error";
};

type Turn = {
  caseKey: string;
  model: string;
  iterationNumber: number;
  turnIndex: number;
  discovery: "complete" | "partial" | "error";
  skills: Skill[];
  reads: Read[];
};

type Arm = { complete: boolean; observations: Turn[] };

export type RoundSkillEvidence = {
  candidate: Arm;
  parent: Arm | null;
  original: Arm | null;
};

type Observation = Pick<Turn, "discovery" | "skills" | "reads">;
type Key = Pick<Turn, "caseKey" | "model" | "iterationNumber" | "turnIndex">;
type Comparison = {
  status: "changed" | "unchanged" | "unknown";
  changedCases: string[];
};

export type RoundSkillDifference = {
  /** A read cannot establish that the model relied on a skill. */
  attribution: "unverified";
  complete: boolean;
  parent: Comparison | null;
  original: Comparison | null;
  turns: (Key & {
    candidate: Observation | null;
    parent: Observation | null;
    original: Observation | null;
  })[];
};

const byUri = (a: { uri: string }, b: { uri: string }) =>
  a.uri < b.uri ? -1 : a.uri === b.uri ? 0 : 1;

// Allowlist each nested field here too. Backend rows can carry private metadata.
function observation(turn: Turn): Observation {
  return {
    discovery: turn.discovery,
    skills: turn.skills
      .map(({ uri, manifestDigest, delivery, files }) => ({
        uri,
        manifestDigest,
        delivery,
        files: files.map(({ uri, digest }) => ({ uri, digest })).sort(byUri),
      }))
      .sort(byUri),
    reads: turn.reads
      .map(({ skillUri, uri, status, digest }) => ({
        skillUri,
        uri,
        status,
        digest,
      }))
      .sort((a, b) =>
        a.skillUri === b.skillUri
          ? byUri(a, b)
          : a.skillUri < b.skillUri
            ? -1
            : 1
      ),
  };
}

function index(arm: Arm | null, keys: Map<string, Key>) {
  const turns = new Map<string, Observation>();
  const manifests = new Map<string, string>();
  let complete = !!arm?.complete && !!arm.observations.length;
  for (const turn of arm?.observations ?? []) {
    const { caseKey, model, iterationNumber, turnIndex } = turn;
    const key = { caseKey, model, iterationNumber, turnIndex };
    const id = JSON.stringify(key);
    const observed = observation(turn);
    keys.set(id, key);
    if (turns.has(id) || observed.discovery !== "complete") complete = false;
    turns.set(id, observed);
    const files = new Map<string, { owner: string; digest?: string }>();
    for (const skill of observed.skills) {
      const fingerprint = JSON.stringify([skill.manifestDigest, skill.files]);
      if (manifests.has(skill.uri) && manifests.get(skill.uri) !== fingerprint)
        complete = false;
      manifests.set(skill.uri, fingerprint);
      for (const file of skill.files) {
        if (files.has(file.uri) || !file.digest) complete = false;
        files.set(file.uri, { owner: skill.uri, digest: file.digest });
      }
    }
    if (
      observed.reads.some(
        (read) =>
          read.status !== "verified" ||
          !read.digest ||
          files.get(read.uri)?.owner !== read.skillUri ||
          files.get(read.uri)?.digest !== read.digest
      )
    )
      complete = false;
  }
  return { turns, complete };
}

type Indexed = ReturnType<typeof index>;

function compare(
  before: Indexed,
  after: Indexed,
  keys: Map<string, Key>
): Comparison {
  const changed = new Set<string>();
  let complete = before.complete && after.complete;
  for (const [id, key] of keys) {
    const a = before.turns.get(id);
    const b = after.turns.get(id);
    // A turn belonging only to the third version does not affect this pair.
    if (!a && !b) continue;
    if (!a || !b || a.discovery !== "complete" || b.discovery !== "complete") {
      complete = false;
      continue;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) changed.add(key.caseKey);
  }
  return {
    status: !complete ? "unknown" : changed.size ? "changed" : "unchanged",
    changedCases: [...changed].sort(),
  };
}

/** Compare observed delivery and reads independently of saved mock settings. */
export function diffRoundSkills(
  input: RoundSkillEvidence
): RoundSkillDifference {
  const keys = new Map<string, Key>();
  const candidate = index(input.candidate, keys);
  const parent = index(input.parent, keys);
  const original = index(input.original, keys);
  return {
    attribution: "unverified",
    complete: candidate.complete,
    parent: input.parent && compare(parent, candidate, keys),
    original: input.original && compare(original, candidate, keys),
    turns: Array.from(keys, ([id, key]) => ({
      ...key,
      candidate: candidate.turns.get(id) ?? null,
      parent: parent.turns.get(id) ?? null,
      original: original.turns.get(id) ?? null,
    })),
  };
}
