import type {
  MoveView,
  ProjectMove,
  ProjectMovePreview,
} from "@/hooks/useProjectMoves";

/** The sentences of Move Personal Org to Work Org that change with counts and names. */
export function projectCount(count: number): string {
  return `${count} ${count === 1 ? "project" : "projects"}`;
}

/** "A", "A and B", "A, B and C", then "A, B and 3 more projects". */
export function namesOf(projects: ProjectMove["projects"]): string {
  const [a, b, c] = projects.map((project) => project.name);
  if (projects.length <= 1) return a ?? "";
  if (projects.length === 2) return `${a} and ${b}`;
  if (projects.length === 3) return `${a}, ${b} and ${c}`;
  return `${a}, ${b} and ${projects.length - 2} more projects`;
}

/** Without a domain the description drops "the Work organization for {domain}". */
export function moveDescription(
  personal: string,
  work: string,
  domain: string | undefined,
): string {
  const of = domain ? `, the Work organization for ${domain}` : "";
  return `Pick which projects in ${personal} move into ${work}${of}. You can move them back for 7 days. Only the owner of ${work} can do this, from their own Personal organization.`;
}

export function collaboratorsLine(members: number): string {
  if (members === 0) return "Only you";
  return members === 1
    ? "1 member keeps their access"
    : `${members} members keep their access`;
}

export function guestsLine({
  guests,
  guestEmails,
}: ProjectMovePreview["collaborators"]): string {
  if (guests === 0) return "No guests";
  const emails = guestEmails.slice(0, 2);
  const more = guests - emails.length;
  const list = emails.length
    ? ` (${emails.join(", ")}${more > 0 ? `, and ${more} more` : ""})`
    : "";
  return guests === 1
    ? `1 guest stays a guest${list}`
    : `${guests} guests stay guests${list}`;
}

/** The alert's title and text for a move that runs or finished; one project reads in the singular. */
export function statusCopy(
  view: MoveView,
  move: ProjectMove,
  personal: string,
  work: string,
): [title: string, text: string] | undefined {
  const names = namesOf(move.projects);
  const count = projectCount(move.projects.length);
  const one = move.projects.length === 1;
  const [is, its, open, they] = one
    ? ["is", "its", "opens", "it"]
    : ["are", "their", "open", "they"];
  const copy: Partial<Record<MoveView, [string, string]>> = {
    moving: [
      `Moving ${count}`,
      `${names} ${open} read-only until the move finishes.`,
    ],
    done: [
      "Your new Work organization is ready",
      `${names} ${is} in ${work} now, with ${its} collaborators. ${personal} stays, with ${projectCount(move.remainingProjects)}. You can move ${one ? "it" : "them"} back for 7 days.`,
    ],
    moving_back: [
      `Moving ${count} back`,
      `${names} ${open} read-only until ${they} ${is} back in ${personal}.`,
    ],
    moved_back: [
      "Projects moved back",
      `${names} ${is} back in ${personal}, with ${its} collaborators.`,
    ],
  };
  return copy[view];
}
