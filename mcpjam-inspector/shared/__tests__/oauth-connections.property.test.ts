/** What the accounts someone has on one server are called. */
import { expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  connectionLabel,
  connectionLabels,
  type OAuthConnection,
} from "../oauth-connections.js";

/** Random accounts whose names are drawn from a few, so they often match. */
const checkNames = (names: string[]) =>
  checkProperty(
    (draw) => {
      const name = () => draw.pick([undefined, ...names]);
      const accounts = draw.list(5, (): OAuthConnection => ({
        connectionId: `${draw.choice(9)}-${draw.pick(["aaaaaa", "bbbbbb"])}`,
        isDefault: false,
        label: name(),
        accountNumber: draw.pick([undefined, 1, 2]),
        profile: draw.pick([
          undefined,
          { id: "p", name: name(), nickname: name(), email: name() },
        ]),
      }));
      const ids = new Set(accounts.map((account) => account.connectionId));
      if (ids.size < accounts.length) return draw.skip();
      const options = { withoutEmail: draw.pick([false, true]) };
      const shown = connectionLabels(accounts, options);
      const plain = accounts.map((account, i) =>
        connectionLabel(account, i, options),
      );
      for (const [i, account] of accounts.entries())
        draw.note(`${JSON.stringify(account)} is shown as "${shown[i]}"`);

      if (shown.length !== accounts.length || shown.some((label) => !label))
        return "every account has a name";
      if (new Set(shown).size < shown.length)
        return "no two accounts share a name";
      if (options.withoutEmail && shown.some((label) => label.includes("@")))
        return "a name others read holds no email";
      for (const [i, label] of shown.entries()) {
        const matches = plain.filter((other) => other === plain[i]).length > 1;
        draw.saw(matches ? "told apart" : "left alone");
        if (matches ? !label.startsWith(plain[i]!) : label !== plain[i])
          return "a name changes only by adding to it, and only when it matches another";
      }
    },
    { runs: 5_000, seed: 1 },
  );

const USUAL = ["Work", "Ann", "ann@work.example"];

it("gives accounts with the same name or email a different one", async () => {
  const { saw } = await checkNames(USUAL);
  expect(saw["told apart"]).toBeGreaterThan(1_000);
  expect(saw["left alone"]).toBeGreaterThan(1_000);
});

// Expected failure until the fix lands (PP-447). Remove `.fails` with it.
it.fails("does so when an account was renamed to look like that", async () => {
  await checkNames([...USUAL, "Work (Ann)"]);
});
