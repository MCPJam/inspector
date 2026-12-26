import { isDeepStrictEqual } from "node:util";
import { expect, test } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  committedSuiteSettingsValues,
  describeDraft,
  dirtyKeys,
  initSuiteSettingsDraft,
  readSuiteSettingsValues,
  suiteSettingsReducer,
  toUpdateArgs,
  type SuiteSettingsAction,
} from "../suite-settings-draft";

/** The settings in play: a text, a count, and two that are stored together. */
type Settings = {
  name: string;
  minIterations?: number;
  turnRetries?: number;
  runTimeoutMs?: number;
};
type Key = keyof Settings;
const KEYS: Key[] = ["name", "minIterations", "turnRetries", "runTimeoutMs"];

const drawChange = (draw: Draw): Settings & { key: Key } => {
  const key = draw.pick(KEYS);
  const values = {
    name: draw.pick(["Alpha", "Beta", " Beta "]),
    minIterations: draw.pick([undefined, 1, 5]),
    turnRetries: draw.pick([undefined, 0, 2]),
    runTimeoutMs: draw.pick([undefined, 60_000, 90_000]),
  };
  return { ...values, key };
};

/** The suite document the server holds. */
const suiteOf = ({ name, minIterations, ...budgets }: Settings) => ({
  name,
  minIterations,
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
  if ("executionBudgets" in args) {
    const budgets = new Map(Object.entries(args.executionBudgets ?? {}));
    const read = (key: Key) => {
      const value: unknown = budgets.get(key);
      return typeof value === "number" ? value : undefined;
    };
    stored.turnRetries = read("turnRetries");
    stored.runTimeoutMs = read("runTimeoutMs");
  }
  return stored;
}

/**
 * One person edits while a colleague saves the same suite. After every event the
 * sheet has to show the person's own edits over the newest saved values.
 */
async function play(options: {
  typesWhileSaving?: boolean;
  exactConflicts?: boolean;
  seed: number;
}) {
  return checkProperty(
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
        draw.note(`type ${change.key} = ${value}`);
        mine.set(change.key, value);
        contested.delete(change.key);
        send({ type: "edit", key: change.key, value });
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
        if (event === "colleague") {
          const change = drawChange(draw);
          draw.note(`colleague saves ${change.key} = ${change[change.key]}`);
          const moved = change[change.key] !== server[change.key];
          server = { ...server, [change.key]: change[change.key] };
          if (moved && mine.has(change.key)) contested.add(change.key);
          const live = readSuiteSettingsValues(suiteOf(server));
          send({ type: "rebase", suiteId: "suite-a", live });
        }
        if (event === "save" && mine.size > 0) {
          draw.note("save");
          const saved = draft;
          const args = toUpdateArgs(saved, "suite-a");
          server = store(server, args);
          mine.clear();
          contested.clear();
          if (options.typesWhileSaving) edit();
          const live = committedSuiteSettingsValues(saved);
          send({ type: "commitSucceeded", suiteId: "suite-a", live });
          if (
            !isDeepStrictEqual(live, readSuiteSettingsValues(suiteOf(server)))
          ) {
            return "the sheet thinks something else was saved";
          }
        }

        for (const [key, value] of mine) {
          if (value === server[key]) {
            mine.delete(key);
            contested.delete(key);
          }
        }
        for (const key of KEYS) {
          const shown = mine.has(key) ? mine.get(key) : server[key];
          if (draft.current[key] !== shown)
            return `${key} shows the wrong value`;
        }
        if (
          !isDeepStrictEqual(new Set(dirtyKeys(draft)), new Set(mine.keys()))
        ) {
          return "wrong unsaved settings";
        }
        const marked = draft.conflicts.filter(
          (key) => options.exactConflicts || dirtyKeys(draft).includes(key),
        );
        if (!isDeepStrictEqual(new Set(marked), new Set(contested))) {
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
    { runs: 5000, seed: options.seed },
  );
}

test("the sheet shows my edits over the newest saved values", async () => {
  const report = await play({ seed: 131 });
  expect(report.saw.conflict).toBeGreaterThan(100);
});

// Known failure: the marker stays after a colleague saves the same value as mine.
test.fails("a conflict ends when we agree", async () => {
  await play({ exactConflicts: true, seed: 131 });
});

// Known failure: the save replaces the draft with what it sent, so an edit made
// before it lands is gone.
test.fails("typing while a save is running is kept", async () => {
  await play({ typesWhileSaving: true, seed: 132 });
});
