import { isDeepStrictEqual } from "node:util";
import { expect, test } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  describeDraft,
  dirtyKeys,
  initSuiteSettingsDraft,
  readSuiteSettingsValues,
  suiteSettingsReducer,
  toUpdateArgs,
  type SuiteSettingsAction,
} from "../suite-settings-draft";

/** The settings in play: a text, a count, an object, and three stored together. */
type Settings = {
  name: string;
  minIterations?: number;
  judgeRubric?: { criteria: { id: string; label: string }[] };
  turnRetries?: number;
  runTimeoutMs?: number;
  maxConcurrentCases?: number;
};
type Key = keyof Settings;
const KEYS: Key[] = [
  "name",
  "minIterations",
  "judgeRubric",
  "turnRetries",
  "runTimeoutMs",
  "maxConcurrentCases",
];
const BUDGETS: Key[] = ["turnRetries", "runTimeoutMs", "maxConcurrentCases"];
const rubric = (label: string) => ({ criteria: [{ id: "c1", label }] });

const drawChange = (draw: Draw): Settings & { key: Key } => {
  const key = draw.pick(KEYS);
  const values = {
    name: draw.pick(["Alpha", "Beta", " Beta "]),
    minIterations: draw.pick([undefined, 1, 5]),
    judgeRubric: draw.pick([undefined, rubric("Polite"), rubric("Correct")]),
    turnRetries: draw.pick([undefined, 0, 2]),
    runTimeoutMs: draw.pick([undefined, 60_000, 90_000]),
    maxConcurrentCases: draw.pick([undefined, 1, 3]),
  };
  return { ...values, key };
};

/** The suite document the server holds. */
const suiteOf = ({
  name,
  minIterations,
  judgeRubric,
  ...budgets
}: Settings) => ({
  name,
  minIterations,
  judgeRubric,
  executionBudgets: budgets,
});

/** What the server holds after it takes a save. */
function store(server: Settings, args: Record<string, unknown>): Settings {
  const stored = { ...server };
  if (typeof args.name === "string") stored.name = args.name;
  if ("minIterations" in args) {
    stored.minIterations =
      typeof args.minIterations === "number" ? args.minIterations : undefined;
  }
  if ("judgeRubric" in args) {
    stored.judgeRubric =
      (args.judgeRubric as Settings["judgeRubric"] | null) ?? undefined;
  }
  if ("executionBudgets" in args) {
    const budgets = new Map(Object.entries(args.executionBudgets ?? {}));
    const read = (key: Key) => {
      const value: unknown = budgets.get(key);
      return typeof value === "number" ? value : undefined;
    };
    stored.turnRetries = read("turnRetries");
    stored.runTimeoutMs = read("runTimeoutMs");
    stored.maxConcurrentCases = read("maxConcurrentCases");
  }
  return stored;
}

/**
 * One person edits while a colleague saves the same suite. After every event the
 * sheet has to show the person's own edits over the newest saved values.
 */
test("the sheet shows my edits over the newest saved values", async () => {
  const report = await checkProperty(
    (draw) => {
      let server: Settings = { name: "Alpha" };
      let draft = initSuiteSettingsDraft({
        suiteId: "suite-a",
        values: readSuiteSettingsValues(suiteOf(server)),
      });
      const mine = new Map<Key, unknown>();
      const contested = new Set<Key>();
      const send = (action: SuiteSettingsAction) => {
        draft = suiteSettingsReducer(draft, action);
      };
      const edit = () => {
        const change = drawChange(draw);
        const value = change[change.key];
        draw.note(`type ${change.key} = ${JSON.stringify(value)}`);
        mine.set(change.key, value);
        contested.delete(change.key);
        send({ type: "edit", key: change.key, value });
      };
      const colleague = (skip: Key[] = []) => {
        const { key, ...change } = drawChange(draw);
        if (skip.includes(key)) return;
        const value = change[key];
        draw.note(`colleague saves ${key} = ${JSON.stringify(value)}`);
        const moved = !isDeepStrictEqual(value, server[key]);
        server = { ...server, [key]: value };
        if (moved && mine.has(key)) contested.add(key);
        const live = readSuiteSettingsValues(suiteOf(server));
        send({ type: "rebase", suiteId: "suite-a", live });
      };

      for (let left = draw.choice(12); left > 0; left--) {
        const event = draw.pick([
          "edit",
          "edit",
          "colleague",
          "save",
          "discard",
        ]);
        if (event === "edit") edit();
        if (event === "discard") {
          draw.note("discard");
          mine.clear();
          contested.clear();
          send({ type: "discard" });
        }
        if (event === "colleague") colleague();
        if (event === "save" && mine.size > 0) {
          // An older backend takes the save without the grading instructions.
          const refused: Key[] =
            mine.has("judgeRubric") && draw.pick([false, true])
              ? ["judgeRubric"]
              : [];
          draw.note(`save without ${refused.join() || "nothing"}`);
          if (refused.length > 0) draw.saw("partial save");
          const saved = draft;
          const args = toUpdateArgs(saved, "suite-a");
          for (const key of refused) delete args[key];
          if (draw.pick([false, true])) {
            // Saved just before mine. A change to what I am saving is refused.
            colleague(
              KEYS.filter(
                (key) =>
                  key in args ||
                  (BUDGETS.includes(key) && "executionBudgets" in args),
              ),
            );
          }
          server = store(server, args);
          for (const key of KEYS) {
            if (refused.includes(key)) continue;
            mine.delete(key);
            contested.delete(key);
          }
          if (draw.pick([false, true])) {
            draw.saw("typed during a save");
            edit();
          }
          // Typing the same text again is not a new edit.
          for (const [key, value] of mine) {
            if (key in args && isDeepStrictEqual(value, saved.current[key])) {
              mine.delete(key);
            }
          }
          send({ type: "commitSucceeded", saved, retained: refused });
        }

        for (const [key, value] of mine) {
          if (isDeepStrictEqual(value, server[key])) {
            mine.delete(key);
            contested.delete(key);
          }
        }
        for (const key of KEYS) {
          const shown = mine.has(key) ? mine.get(key) : server[key];
          if (!isDeepStrictEqual(draft.current[key], shown))
            return `${key} shows the wrong value`;
        }
        if (
          !isDeepStrictEqual(
            draft.base,
            readSuiteSettingsValues(suiteOf(server)),
          )
        ) {
          return "wrong saved values";
        }
        if (
          !isDeepStrictEqual(new Set(dirtyKeys(draft)), new Set(mine.keys()))
        ) {
          return "wrong unsaved settings";
        }
        if (!isDeepStrictEqual(new Set(draft.conflicts), contested)) {
          return "wrong conflicts";
        }
        if (
          describeDraft(draft).some(
            (row) => row.before === row.after && row.key !== "name",
          )
        ) {
          return "a change that reads as no change";
        }
        if (contested.size > 0) draw.saw("conflict");
      }
    },
    { runs: 5000, seed: 131 },
  );
  expect(report.saw.conflict).toBeGreaterThan(100);
  expect(report.saw["partial save"]).toBeGreaterThan(100);
  expect(report.saw["typed during a save"]).toBeGreaterThan(100);
});
