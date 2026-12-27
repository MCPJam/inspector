/** A server's accounts list: no two of its rows read the same. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import type { OAuthConnection } from "@/shared/oauth-connections";
import { ConnectionAccountsList } from "../ConnectionAccountsSection";

afterEach(cleanup);

type Case = { profileNames: string[]; needReconnecting: boolean[] };

/** Three accounts of one person, who has one email address. */
const checkRows = ({ profileNames, needReconnecting }: Case) =>
  checkProperty(
    (draw) => {
      const defaultAccount = draw.pick([0, 1, 2]);
      const accounts = profileNames.map((name, i): OAuthConnection => ({
        connectionId: `account-${i}`,
        accountNumber: i + 1,
        isDefault: i === defaultAccount,
        needsReauth: draw.pick(needReconnecting),
        label: draw.pick([undefined, `Renamed ${i}`]),
        profile: { id: `p${i}`, email: "ann@work.example", name },
      }));
      render(
        <ConnectionAccountsList
          connections={accounts}
          shared={false}
          isAdmin
          onUpdate={vi.fn()}
        />,
      );
      const rows = screen
        .getAllByRole("button", { name: /^Manage / })
        .map((menu) => ({
          menu: menu.getAttribute("aria-label")!,
          text: menu.previousElementSibling!.textContent!,
        }));
      cleanup();
      for (const row of rows) draw.note(`"${row.text}", menu "${row.menu}"`);

      if (rows.length !== accounts.length) return "every account has a row";
      if (new Set(rows.map((row) => row.text)).size < rows.length)
        return "no two rows show the same text";
      if (new Set(rows.map((row) => row.menu)).size < rows.length)
        return "no two menus have the same name";
    },
    { everyCase: true, maxCases: 200 },
  );

const DIFFERENT = ["Acme", "Side project", "Home"];

it("tells accounts with one email apart by their profile names", async () => {
  await checkRows({ profileNames: DIFFERENT, needReconnecting: [false] });
});

// Expected failures until the fix lands (PP-447). Remove `.fails` with it.
it.fails("tells them apart when the profile names match too", async () => {
  const profileNames = ["Ann", "Ann", "Ann"];
  await checkRows({ profileNames, needReconnecting: [false] });
});

it.fails("tells them apart when some need reconnecting", async () => {
  await checkRows({ profileNames: DIFFERENT, needReconnecting: [false, true] });
});
