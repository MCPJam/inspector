/**
 * The decisions behind the two-tab server picker, kept out of the component.
 *
 * The design puts servers and server groups on sibling tabs instead of nesting
 * one inside the other. Storage does not change: every selection is still a
 * `serverAttachments` row. Picking a single server resolves to the row that
 * holds exactly that server — reusing one when it exists — so a bare server
 * needs no new column. Those rows stay listed on the Groups tab so a group
 * the user named after its only server is not indistinguishable from a
 * stand-in and then hidden.
 *
 * Pure so the rules are testable without a popover and a Convex mock, the same
 * way `server-group-name.ts` and `cloud-server-readiness.ts` are.
 */
import { describe, expect, it } from "vitest";

import {
  findSoloGroup,
  groupDeletedServerReason,
  isServerStandIn,
  listGroupsForTab,
  resolvePickerSelection,
  resolveServerConnection,
} from "../server-picker-model";

const group = (
  _id: string,
  name: string,
  serverIds: string[],
  resolvedServerNames: string[],
) => ({ _id, name, serverIds, resolvedServerNames });

const SOLO_ALPHA = group("g_alpha", "alpha", ["srv_1"], ["alpha"]);
const PAIR = group(
  "g_pair",
  "alpha + 1",
  ["srv_1", "srv_2"],
  ["alpha", "beta"],
);
const TRIO = group(
  "g_trio",
  "Group 3",
  ["srv_1", "srv_2", "srv_3"],
  ["alpha", "beta", "gamma"],
);

describe("listGroupsForTab", () => {
  it("keeps a one-server row named after its server", () => {
    // Same shape as a group the user created and named after that server.
    // Hiding it made the Groups tab lie about what they had just written.
    expect(
      listGroupsForTab([SOLO_ALPHA, PAIR, TRIO]).map((g) => g._id),
    ).toEqual(["g_alpha", "g_pair", "g_trio"]);
  });

  it("KEEPS a one-server group the user named themselves", () => {
    // Both halves of the rule must hold. A group of one server called
    // something of its own is a deliberate group, not a server's stand-in.
    const named = group("g_x", "My prod server", ["srv_9"], ["prod"]);
    expect(listGroupsForTab([named, PAIR]).map((g) => g._id)).toEqual([
      "g_x",
      "g_pair",
    ]);
  });

  it("keeps a stand-in whose name differs only by case or padding", () => {
    // Same normalization `deriveServerGroupName` uses for its collision
    // check — "Alpha" is still that server's stand-in, and still listed.
    const padded = group("g_p", "  Alpha ", ["srv_1"], ["alpha"]);
    expect(listGroupsForTab([padded, PAIR]).map((g) => g._id)).toEqual([
      "g_p",
      "g_pair",
    ]);
  });

  it("KEEPS a one-server row whose server name is unresolved", () => {
    // With no name to compare against, the rule cannot be evaluated. Fail
    // OPEN — hiding a row we cannot judge would strand it.
    const unresolved = group("g_u", "orphan", ["srv_7"], []);
    expect(listGroupsForTab([unresolved]).map((g) => g._id)).toEqual(["g_u"]);
  });

  it("keeps an empty group visible — it is not a server in disguise", () => {
    const empty = group("g_empty", "Group 9", [], []);
    expect(listGroupsForTab([empty])).toEqual([empty]);
  });
});

describe("rows persisted before `resolvedServerNames` existed", () => {
  // Four readers in the repo guard this field with `?? []`
  // (server-picker.tsx, generate-target-recency.ts, evals/helpers.ts ×2), so
  // it is absent at runtime on older rows. Indexing it bare throws, and these
  // run over every row on every render.
  const legacy = { _id: "g_l", name: "legacy", serverIds: ["srv_1"] } as any;

  it("does not throw when judging one", () => {
    expect(() => isServerStandIn(legacy)).not.toThrow();
    expect(isServerStandIn(legacy)).toBe(false);
  });

  it("keeps it listed instead of crashing the tab", () => {
    expect(() => listGroupsForTab([legacy])).not.toThrow();
    expect(listGroupsForTab([legacy]).map((g) => g._id)).toEqual(["g_l"]);
  });

  it("resolves it as a group, by its own name", () => {
    expect(() => resolvePickerSelection([legacy], "g_l")).not.toThrow();
    expect(resolvePickerSelection([legacy], "g_l")).toEqual({
      kind: "group",
      groupId: "g_l",
      label: "legacy",
      serverCount: 1,
    });
  });
});

describe("a stand-in whose name had to be suffixed", () => {
  // `deriveServerGroupName` suffixes when the server's own name is taken, so
  // the mint for a bare pick can land as `alpha 2`. Refusing to recognise the
  // shape we ourselves write means the next pick mints `alpha 3`, then
  // `alpha 4` — one row per click, and none of them deletable.
  const SUFFIXED = group("g_2", "alpha 2", ["srv_1"], ["alpha"]);

  it("is recognised as the server's stand-in", () => {
    expect(isServerStandIn(SUFFIXED)).toBe(true);
  });

  it("is reused instead of minting another row", () => {
    expect(findSoloGroup([SUFFIXED], "srv_1")).toBe(SUFFIXED);
  });

  it("stays on the Groups tab, like any other stand-in", () => {
    expect(listGroupsForTab([SUFFIXED, PAIR]).map((g) => g._id)).toEqual([
      "g_2",
      "g_pair",
    ]);
  });

  it("is labelled with the SERVER, not with the suffixed row name", () => {
    expect(resolvePickerSelection([SUFFIXED], "g_2")).toEqual({
      kind: "server",
      groupId: "g_2",
      serverId: "srv_1",
      label: "alpha",
    });
  });

  it("only accepts the numbers the generator can actually write", () => {
    // `deriveServerGroupName` starts its suffix at 2. `alpha 0` and `alpha 1`
    // are names a person chose, and treating them as ours hides their group
    // and hands it out as the bare server.
    expect(isServerStandIn(group("g_0", "alpha 0", ["srv_1"], ["alpha"]))).toBe(
      false,
    );
    expect(isServerStandIn(group("g_1", "alpha 1", ["srv_1"], ["alpha"]))).toBe(
      false,
    );
    expect(isServerStandIn(group("g_2", "alpha 2", ["srv_1"], ["alpha"]))).toBe(
      true,
    );
    expect(
      isServerStandIn(group("g_10", "alpha 10", ["srv_1"], ["alpha"])),
    ).toBe(true);
  });

  it("anchors at the START, not just the end", () => {
    // Without `^`, any name ENDING in the server's name plus a number is
    // claimed — `staging alpha 2` is a group someone named.
    expect(
      isServerStandIn(group("g_s", "staging alpha 2", ["srv_1"], ["alpha"])),
    ).toBe(false);
  });

  it("refuses a leading zero, which the generator never writes", () => {
    expect(
      isServerStandIn(group("g_z", "alpha 02", ["srv_1"], ["alpha"])),
    ).toBe(false);
  });

  it("still recognises a server name that carries regex punctuation", () => {
    // Every metacharacter, as the name a person actually gave a server. These
    // pin the characters whose UNESCAPED form either stops matching (`a$b`
    // becomes an impossible pattern) or throws (`a(b)` never closes).
    for (const raw of [
      "a+b",
      "a*b",
      "a?b",
      "a(b)",
      "a[b]",
      "a{b}",
      "a|b",
      "a^b",
      "a$b",
      "a\\b",
    ]) {
      expect(
        isServerStandIn(group("g", `${raw} 2`, ["srv_1"], [raw])),
        raw,
      ).toBe(true);
    }
  });

  /**
   * The other half, and the half that was missing.
   *
   * A metacharacter whose unescaped form still matches its own literal text
   * survives the loop above untouched: `^a|b 2$` matches `"a|b 2"` through the
   * `^a` branch, so the assertion passes either way. Only a NEAR MISS — a name
   * the unescaped pattern matches and the escaped one does not — proves the
   * escape is load-bearing.
   *
   * `{` and `}` appear as a pair on purpose. Dropping one leaves the other
   * escaped, which keeps `a{2}b` a literal, so neither is falsifiable alone;
   * together they turn it into the quantifier that matches `aab`.
   */
  it("does not let a metacharacter match text the server name never had", () => {
    const nearMisses: Array<[string, string, string]> = [
      [".", "a.b", "axb 2"],
      ["|", "a|b", "ax 2"],
      ["{ and }", "a{2}b", "aab 2"],
      ["[ and ]", "a[bc]d", "abd 2"],
      ["*", "ab*c", "ac 2"],
      ["+", "ab+c", "abbc 2"],
      ["?", "ab?c", "ac 2"],
      ["\\", "a\\db", "a5b 2"],
    ];
    for (const [meta, serverName, groupName] of nearMisses) {
      expect(
        isServerStandIn(group("g", groupName, ["srv_1"], [serverName])),
        `${meta}: "${groupName}" is not the stand-in for "${serverName}"`,
      ).toBe(false);
    }
  });

  it("does not swallow a name that merely starts the same way", () => {
    // Only the exact shape the generator writes: a space and digits, nothing
    // else. `alpha two` and `alpha 2 backup` are names a person chose.
    expect(
      isServerStandIn(group("g_a", "alpha two", ["srv_1"], ["alpha"])),
    ).toBe(false);
    expect(
      isServerStandIn(group("g_b", "alpha 2 backup", ["srv_1"], ["alpha"])),
    ).toBe(false);
    expect(
      isServerStandIn(group("g_c", "alphax 2", ["srv_1"], ["alpha"])),
    ).toBe(false);
    // The SEPARATOR is a space, not merely "something". Matching the name as
    // a prefix and then reading digits from a fixed offset accepts this.
    expect(isServerStandIn(group("g_d", "alpha-2", ["srv_1"], ["alpha"]))).toBe(
      false,
    );
  });

  it("still needs to hold exactly the one server", () => {
    const pair = group("g_d", "alpha 2", ["srv_1", "srv_2"], ["alpha", "beta"]);
    expect(isServerStandIn(pair)).toBe(false);
  });
});

describe("findSoloGroup", () => {
  it("finds the row that holds exactly this one server", () => {
    expect(findSoloGroup([PAIR, SOLO_ALPHA], "srv_1")).toBe(SOLO_ALPHA);
  });

  it("never returns a multi-server row that merely contains it", () => {
    // Reusing `alpha + 1` for a bare `alpha` pick would silently attach beta.
    expect(findSoloGroup([PAIR, TRIO], "srv_1")).toBeNull();
  });

  it("returns null when no row represents the server yet", () => {
    expect(findSoloGroup([PAIR], "srv_3")).toBeNull();
  });

  it("does NOT reuse a one-server group the user named", () => {
    // `group A` happens to hold this one server, but it is a group the user
    // made and named. Reusing it makes a click on the SERVER report the GROUP:
    // the trigger reads "group A" and the mark lands on the Groups tab. The
    // same stand-in rule the other readers use has to gate this one too.
    const named = group("g_a", "group A", ["srv_1"], ["alpha"]);
    expect(findSoloGroup([named], "srv_1")).toBeNull();
  });

  it("reuses a stand-in even when a named group holds the same server", () => {
    const named = group("g_a", "group A", ["srv_1"], ["alpha"]);
    expect(findSoloGroup([named, SOLO_ALPHA], "srv_1")).toBe(SOLO_ALPHA);
  });
});

describe("resolvePickerSelection", () => {
  it("reads a solo row as a SERVER selection, labelled with the server", () => {
    expect(resolvePickerSelection([SOLO_ALPHA, PAIR], "g_alpha")).toEqual({
      kind: "server",
      groupId: "g_alpha",
      serverId: "srv_1",
      label: "alpha",
    });
  });

  it("reads a multi-server row as a GROUP selection", () => {
    expect(resolvePickerSelection([SOLO_ALPHA, PAIR], "g_pair")).toEqual({
      kind: "group",
      groupId: "g_pair",
      label: "alpha + 1",
      serverCount: 2,
    });
  });

  it("reads a one-server group the USER named as a GROUP, not as a server", () => {
    // Both halves of the stand-in rule must hold here too, or selecting
    // `group A` reports the server it happens to hold: the trigger names
    // `big-mcp` and the Servers tab marks a row the user never picked.
    const named = group("g_a", "group A", ["srv_1"], ["alpha"]);
    expect(resolvePickerSelection([named], "g_a")).toEqual({
      kind: "group",
      groupId: "g_a",
      label: "group A",
      serverCount: 1,
    });
  });

  it("still reads a row NAMED AFTER its server as that server", () => {
    expect(resolvePickerSelection([SOLO_ALPHA], "g_alpha")).toEqual({
      kind: "server",
      groupId: "g_alpha",
      serverId: "srv_1",
      label: "alpha",
    });
  });

  it("reports a selection whose row is gone as dangling, not as absent", () => {
    // Today the trigger renders these identically to "nothing picked", so a
    // suite pointing at a deleted group reads as one that was never set up.
    expect(resolvePickerSelection([PAIR], "g_deleted")).toEqual({
      kind: "dangling",
      groupId: "g_deleted",
    });
  });

  it("returns null when nothing is selected", () => {
    expect(resolvePickerSelection([PAIR], null)).toBeNull();
  });

  it("reads a one-server row with NO resolvable name as a group", () => {
    // The stand-in rule needs a name to compare against. With none, it cannot
    // be judged — so this stays a group, exactly as `listGroupsForTab` keeps
    // it listed. One criterion, one answer, in both readers.
    const nameless = group("g_n", "orphan", ["srv_7"], []);
    expect(resolvePickerSelection([nameless], "g_n")).toEqual({
      kind: "group",
      groupId: "g_n",
      label: "orphan",
      serverCount: 1,
    });
  });
});

describe("resolveServerConnection", () => {
  const runtime = (status: string) => ({ connectionStatus: status }) as any;

  it("reports UNKNOWN when there is no runtime at all", () => {
    // Some surfaces mount the picker outside the server-actions provider. Not
    // knowing is not the same as being disconnected — painting a grey dot and
    // offering a Connect that goes nowhere would be a claim we cannot make.
    expect(resolveServerConnection("alpha", null)).toEqual({
      status: null,
      canConnect: false,
    });
  });

  it("treats a server the runtime has never seen as disconnected", () => {
    expect(resolveServerConnection("alpha", {})).toEqual({
      status: "disconnected",
      canConnect: true,
    });
  });

  it("offers Connect on disconnected and on FAILED", () => {
    // `failed` must not read like `disconnected` (BB-49) but it is equally
    // retryable, so the action stays.
    expect(
      resolveServerConnection("a", { a: runtime("disconnected") }),
    ).toEqual({ status: "disconnected", canConnect: true });
    expect(resolveServerConnection("a", { a: runtime("failed") })).toEqual({
      status: "failed",
      canConnect: true,
    });
  });

  it("withholds Connect while a connection is already in flight", () => {
    // Two clicks on a connecting server would fire two handshakes.
    for (const status of ["connected", "connecting", "oauth-flow"]) {
      expect(resolveServerConnection("a", { a: runtime(status) })).toEqual({
        status,
        canConnect: false,
      });
    }
  });
});

describe("groupDeletedServerReason", () => {
  it("returns undefined when all servers are live", () => {
    expect(
      groupDeletedServerReason(
        group("g_live", "Live", ["srv_1", "srv_2"], ["alpha", "beta"]),
      ),
    ).toBeUndefined();
  });

  it("names a single deleted server from deletedServerNames", () => {
    expect(
      groupDeletedServerReason({
        ...group("g_partial", "Partial", ["srv_1", "srv_2"], [
          "[deleted server]",
          "beta",
        ]),
        deletedServerNames: ["alpha"],
      }),
    ).toBe('Server "alpha" was deleted.');
  });

  it("names multiple deleted servers", () => {
    expect(
      groupDeletedServerReason({
        ...group("g_multi", "Multi", ["srv_1", "srv_2"], [
          "[deleted server]",
          "[deleted server]",
        ]),
        deletedServerNames: ["alpha", "beta"],
      }),
    ).toBe('Servers "alpha" and "beta" were deleted.');
  });

  it("falls back to [deleted server] placeholders when deletedServerNames is absent", () => {
    expect(
      groupDeletedServerReason(
        group("g_old", "Old", ["srv_1", "srv_2"], ["[deleted server]", "beta"]),
      ),
    ).toBe("A server in this group was deleted.");
  });
});
