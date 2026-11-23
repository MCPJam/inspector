// Type-only: the switcher's tests mock "@/hooks/useOrganizations" whole.
import type { Organization } from "@/hooks/useOrganizations";

export type OrganizationKind = "personal" | "work";
type Named = { name: string; kind?: OrganizationKind | null };

const KIND_SUFFIX: Record<OrganizationKind, string> = {
  personal: " (Personal)",
  work: " (Work)",
};

/** Same as organizationDisplayName, from a plain name and a kind. */
export function displayNameFor(
  name: string,
  kind?: OrganizationKind | null,
): string {
  if (!kind) return name;
  const suffix = KIND_SUFFIX[kind];
  return name.toLowerCase().endsWith(suffix.toLowerCase())
    ? name
    : name + suffix;
}

/**
 * "Acme (Work)", "Alex's Org (Personal)", or the plain name for an
 * organization with no kind. Editable fields and typed confirmations keep the
 * plain name.
 */
export function organizationDisplayName(organization: Named): string {
  return displayNameFor(organization.name, organization.kind);
}

export type OrganizationGroup = "work" | "personal" | "shared";

export const ORGANIZATION_GROUP_LABELS: Record<OrganizationGroup, string> = {
  work: "Work",
  personal: "Personal",
  shared: "Shared with you",
};

const GROUP_ORDER: OrganizationGroup[] = ["work", "personal", "shared"];

/** The switcher shows its sections only once the server sends a kind. */
export function hasOrganizationKinds(
  organizations: readonly Pick<Organization, "kind">[],
): boolean {
  return organizations.some((organization) => Boolean(organization.kind));
}

function groupOf(
  organization: Pick<Organization, "kind" | "myRole">,
): OrganizationGroup {
  if (organization.kind === "work") return "work";
  if (organization.kind === "personal" && organization.myRole === "owner") {
    return "personal";
  }
  // Someone else's Personal organization, or one with no kind.
  return "shared";
}

/** Work, Personal, then Shared with you, in input order; empty groups dropped. */
export function groupOrganizationsByKind<
  T extends Pick<Organization, "kind" | "myRole">,
>(
  organizations: readonly T[],
): { group: OrganizationGroup; label: string; organizations: T[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    label: ORGANIZATION_GROUP_LABELS[group],
    organizations: organizations.filter((org) => groupOf(org) === group),
  })).filter((section) => section.organizations.length > 0);
}
