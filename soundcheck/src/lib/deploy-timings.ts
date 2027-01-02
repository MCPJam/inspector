import type { Job, Run, Workflow } from "./bot-actions";

// Keep release-triggered backend deploys separate from manual dispatches.
// A passing workflow without its deployment job isn't a sample.
const targets = {
  staging: ["deploy", 15],
  webapp: ["deploy", 15],
  backend: ["deploy-production", 15],
  backend_release: ["deploy-production", 15],
  backend_staging: ["deploy-staging", 30],
  release: ["shipped", 90]
} as const;

export function supportsTiming(key: Workflow): key is keyof typeof targets {
  return Object.hasOwn(targets, key);
}

function seconds(start: string | null, end: string | null) {
  if (!start || !end) return NaN;
  return (Date.parse(end) - Date.parse(start)) / 1000;
}

function median(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function compare(values: number[]) {
  const recent = median(values.slice(0, 3));
  const baseline = median(values.slice(3));
  const delta = recent - baseline;
  return {
    recent,
    baseline,
    delta,
    regressed: delta >= 60 && recent >= 1.2 * baseline
  };
}

function sample(run: Run, jobs: Job[], required: string) {
  if (!jobs.some((j) => j.name === required && j.conclusion === "success"))
    return null;
  const wall = seconds(run.created_at, run.updated_at);
  const first = Math.min(
    ...jobs
      .filter((j) => j.conclusion !== "skipped" && j.started_at)
      .map((j) => seconds(run.created_at, j.started_at))
  );
  if (!(wall > 0 && first >= 0 && first <= wall)) return null;
  const durations = new Map<string, number>();
  for (const j of jobs) {
    const elapsed = seconds(j.started_at, j.completed_at);
    if (j.conclusion === "success" && elapsed >= 0)
      durations.set(j.name, Math.max(elapsed, durations.get(j.name) ?? 0));
  }
  return { runId: run.id, createdAt: run.created_at, wall, first, durations };
}

export async function deployTimings(
  workflow: keyof typeof targets,
  runs: Run[],
  jobsFor: (id: number) => Promise<Job[]>
) {
  const [required, minutes] = targets[workflow];
  const candidates = runs
    .filter(
      (r) =>
        r.status === "completed" &&
        r.conclusion === "success" &&
        r.run_attempt === 1
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const samples: NonNullable<ReturnType<typeof sample>>[] = [];
  // Bound work even if many releases stood down. Limit concurrent GitHub reads.
  for (
    let offset = 0;
    offset < Math.min(candidates.length, 15) && samples.length < 10;
    offset += 5
  ) {
    const batch = await Promise.all(
      candidates
        .slice(offset, offset + 5)
        .map(async (r) => sample(r, await jobsFor(r.id), required))
    );
    for (const item of batch)
      if (item && samples.length < 10) samples.push(item);
  }
  const evidence = samples.map(({ runId, createdAt, wall, first }) => ({
    runId,
    createdAt,
    wall,
    first
  }));
  if (samples.length < 10)
    return {
      status: "insufficient_data",
      workflow,
      required: 10,
      samples: evidence
    };
  const wall = compare(samples.map((s) => s.wall));
  const firstJobDelay = compare(samples.map((s) => s.first));
  const execution = compare(samples.map((s) => s.wall - s.first));
  const jobs = [...samples[0].durations.keys()].flatMap((name) => {
    const times = samples
      .map((s) => s.durations.get(name))
      .filter((t) => t !== undefined);
    return times.length === 10 ? [{ name, ...compare(times) }] : [];
  });
  const budget = minutes * 60;
  return {
    status: wall.regressed
      ? "regression"
      : wall.recent > budget
        ? "over_budget"
        : "stable",
    workflow,
    units: "seconds",
    budget,
    wall,
    firstJobDelay,
    execution,
    slowerJobs: jobs
      .filter((j) => j.regressed)
      .sort((a, b) => b.delta - a.delta)
      .slice(0, 5),
    longestJobs: jobs.sort((a, b) => b.recent - a.recent).slice(0, 5),
    samples: evidence
  };
}
