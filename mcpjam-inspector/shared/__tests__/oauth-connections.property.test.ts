import { expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  connectionLabel,
  connectionLabels,
  type OAuthConnection,
} from "../oauth-connections";

/** Rules for naming the accounts someone has on one server. */
const NAMES = [
  "Work",
  "Ann",
  "Work (Ann)",
  "ann@work.example",
  "Account 2",
  "",
];

it("gives every account its own name, and an email only where it may show", async () => {
  const report = await checkProperty(
    (draw) => {
      const name = () => (draw.choice(1) ? draw.pick(NAMES) : undefined);
      const accounts = draw.list(5, (): OAuthConnection => {
        const id = String.fromCharCode(97 + draw.choice(25)).repeat(26);
        return {
          connectionId: id + String(draw.choice(1)).repeat(6),
          isDefault: false,
          label: name(),
          accountNumber: draw.pick([undefined, 1, 2]),
          profile: draw.choice(1)
            ? { id: "p", name: name(), nickname: name(), email: name() }
            : undefined,
        };
      });
      const ids = new Set(accounts.map((account) => account.connectionId));
      if (ids.size < accounts.length) return draw.skip();
      const withoutEmail = draw.pick([false, true]);
      const labels = connectionLabels(accounts, { withoutEmail });
      draw.note(JSON.stringify(accounts));
      draw.note(JSON.stringify(labels));
      if (labels.length !== accounts.length) return "one name each";
      if (labels.some((label) => !label)) return "no name is empty";
      if (new Set(labels).size !== labels.length) {
        return "no two accounts share a name";
      }
      if (withoutEmail && labels.some((label) => label.includes("@"))) {
        return "a name others read holds no address";
      }
      const plain = accounts.map((account, index) =>
        connectionLabel(account, index, { withoutEmail }),
      );
      const unique = new Set(plain).size === plain.length;
      draw.saw(unique ? "already apart" : "told apart");
      if (unique && labels.join("|") !== plain.join("|")) {
        return "names that already differ stay as they are";
      }
      if (labels.some((label, index) => !label.startsWith(plain[index]!))) {
        return "a longer name starts with the plain one";
      }
    },
    { runs: 20_000, seed: 20261231 },
  );
  expect(report.saw["told apart"]).toBeGreaterThan(1_000);
  expect(report.saw["already apart"]).toBeGreaterThan(1_000);
});

it("keeps explicit names even when they look like generated suffixes", () => {
  const id = "a".repeat(26) + "123456";
  const labels = ["Work", "Work", "Work (123456)", `Work (${id})`, `Work (${id}) 2`];
  const accounts = labels.map((label, index) => ({
    label,
    isDefault: false,
    connectionId: index === 0 ? id : String(index).repeat(32),
  }));
  const names = connectionLabels(accounts);
  expect(new Set(names).size).toBe(accounts.length);
  expect(names.slice(2)).toEqual(labels.slice(2));
});
