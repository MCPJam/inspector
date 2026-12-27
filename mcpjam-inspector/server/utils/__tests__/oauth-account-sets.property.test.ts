/**
 * A run uses exactly the accounts a person chose for a server, or it doesn't
 * start. It never falls back to an account nobody chose, and its account
 * names carry no email address, because teammates can open the run.
 */
import { expect, it } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type { AuthorizedOAuthConnection } from "../../../shared/oauth-connections.js";
import type { ConvexBatchAuthorizeSuccess } from "../../routes/web/auth.js";
import { WebRouteError } from "../../routes/web/errors.js";
import { accountSetGroup } from "../oauth-account-sets.js";

const EMAIL = "ann@work.example";
const id = (index: number) => String.fromCharCode(97 + index).repeat(32);

function drawAccounts(draw: Draw): AuthorizedOAuthConnection[] {
  const defaultIndex = draw.choice(4);
  let count = 0;
  return draw.list(4, () => {
    const index = count++;
    return {
      connectionId: id(index),
      isDefault: index === defaultIndex,
      label: draw.pick([undefined, "Work", EMAIL]),
      displayName: draw.pick([undefined, `Account ${index + 1}`]),
      profile: draw.pick([
        undefined,
        { id: "p", name: "Ann", nickname: "an", email: EMAIL },
        { id: EMAIL, name: "Ann" },
        { id: "p", name: EMAIL, nickname: EMAIL },
      ]),
      needsReauth: draw.choice(5) === 5,
      accessToken: draw.choice(5) === 5 ? null : `token ${index}`,
      delivery: draw.choice(5) === 5 ? "hosted_proxy" : undefined,
      accountKind: draw.pick([undefined, "uploaded"]),
    };
  });
}

const isUsable = (account?: AuthorizedOAuthConnection) =>
  !!account &&
  !account.needsReauth &&
  !!(account.accessToken || account.delivery);

it("runs with exactly the chosen accounts, or doesn't start", async () => {
  const report = await checkProperty(
    (draw) => {
      const accounts = drawAccounts(draw);
      // Chosen in either order, now and then with one that is gone.
      const set = accounts
        .filter(() => draw.choice(3) > 0)
        .map((account) => account.connectionId);
      if (draw.choice(1)) set.reverse();
      if (draw.choice(7) === 7) set.push(id(9));

      const applied = draw.choice(5) < 5;
      const token = draw.pick([null, "default's token"]);
      const delivery = draw.pick([undefined, "hosted_proxy"] as const);
      draw.note(JSON.stringify({ accounts, set, applied, token, delivery }));
      const run = () => {
        try {
          return accountSetGroup({
            serverId: "mail",
            serverName: "Mail",
            auth: {
              ok: true,
              oauthAccountSet: applied ? "applied" : undefined,
              oauthAccessToken: token,
              oauthDelivery: delivery,
              oauthConnections: accounts,
            } as unknown as ConvexBatchAuthorizeSuccess,
            set,
          });
        } catch (error) {
          if (error instanceof WebRouteError) return error;
          throw error;
        }
      };
      const group = run();
      draw.note(group instanceof Error ? String(group) : JSON.stringify(group));

      if (!applied && !token && !delivery) {
        draw.saw("no sign-in");
        return group && "a server that needs no sign-in has no accounts";
      }
      const chosen = set.map((chosenId) =>
        accounts.find((account) => account.connectionId === chosenId),
      );
      if (!applied || !set.length || !chosen.every(isUsable)) {
        draw.saw("refused");
        if (!(group instanceof WebRouteError)) return "any doubt stops the run";
        return group.message.includes("Mail")
          ? undefined
          : "the refusal names the server";
      }

      draw.saw("ran");
      if (!group || group instanceof Error) return "usable accounts run";
      if (group.map((account) => account.connectionId).join() !== set.join())
        return "it uses every chosen account and no other";
      const main = chosen.find((account) => account?.isDefault) ?? chosen[0];
      const [first, ...rest] = group.filter((account) => account.isDefault);
      if (rest.length || first?.connectionId !== main?.connectionId)
        return "the person's default leads, or else the first one chosen";
      if (first?.key !== "mail") return "the leading one has the server's key";
      if (new Set(group.map((account) => account.key)).size !== group.length)
        return "every account has its own key";
      if (JSON.stringify(group).includes("@"))
        return "account names carry no email address";
    },
    { runs: 20_000, seed: 20261232 },
  );
  for (const seen of ["ran", "refused", "no sign-in"])
    expect(report.saw[seen], seen).toBeGreaterThan(300);
});
