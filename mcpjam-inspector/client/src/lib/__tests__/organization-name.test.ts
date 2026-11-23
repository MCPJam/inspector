import { describe, expect, it } from "vitest";
import {
  displayNameFor,
  groupOrganizationsByKind,
  hasOrganizationKinds,
  organizationDisplayName,
} from "../organization-name";

describe("organizationDisplayName", () => {
  it("tags Work and Personal organizations", () => {
    expect(organizationDisplayName({ name: "Acme", kind: "work" })).toBe(
      "Acme (Work)",
    );
    expect(
      organizationDisplayName({ name: "Alex's Org", kind: "personal" }),
    ).toBe("Alex's Org (Personal)");
  });

  it("keeps the plain name when there is no kind", () => {
    expect(organizationDisplayName({ name: "Nimbus" })).toBe("Nimbus");
    expect(organizationDisplayName({ name: "Nimbus", kind: null })).toBe(
      "Nimbus",
    );
    expect(displayNameFor("Nimbus")).toBe("Nimbus");
  });

  it("never doubles a suffix the name already ends with", () => {
    expect(displayNameFor("Acme (Work)", "work")).toBe("Acme (Work)");
    expect(displayNameFor("Jo's Org (personal)", "personal")).toBe(
      "Jo's Org (personal)",
    );
  });
});

describe("groupOrganizationsByKind", () => {
  const acme = { id: "acme", kind: "work" as const, myRole: "admin" };
  const mine = { id: "alex", kind: "personal" as const, myRole: "owner" };
  const sams = { id: "sam", kind: "personal" as const, myRole: "member" };
  const nimbus = { id: "nimbus", myRole: "owner" };
  const riley = { id: "riley", kind: "personal" as const, myRole: "admin" };

  it("orders Work, Personal, then Shared with you, keeping input order", () => {
    const groups = groupOrganizationsByKind([sams, nimbus, mine, acme, riley]);
    expect(
      groups.map(({ group, label, organizations }) => [
        group,
        label,
        organizations.map((org) => org.id),
      ]),
    ).toEqual([
      ["work", "Work", ["acme"]],
      ["personal", "Personal", ["alex"]],
      ["shared", "Shared with you", ["sam", "nimbus", "riley"]],
    ]);
  });

  it("drops empty groups", () => {
    expect(
      groupOrganizationsByKind([acme]).map((section) => section.group),
    ).toEqual(["work"]);
    expect(groupOrganizationsByKind([])).toEqual([]);
  });
});

describe("hasOrganizationKinds", () => {
  it("is true only when some organization has a kind", () => {
    expect(hasOrganizationKinds([{}, { kind: "work" }])).toBe(true);
    expect(hasOrganizationKinds([{}, { kind: undefined }])).toBe(false);
    expect(hasOrganizationKinds([])).toBe(false);
  });
});
