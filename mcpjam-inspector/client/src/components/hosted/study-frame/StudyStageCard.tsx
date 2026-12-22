import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/**
 * The card every study step takes the stage with: the sign-in gate's, so the
 * steps before a session read as one sequence.
 */
export function StudyStageCard({
  icon: Icon,
  title,
  titleId,
  titleAs: Title = "h2",
  body,
  children,
  actions,
  footnote,
}: {
  icon: LucideIcon;
  title: string;
  titleId: string;
  /** `h1` only where nothing above names the page, as on the sign-in gate. */
  titleAs?: "h1" | "h2";
  body: ReactNode;
  /** Content between the body and the actions, such as a list of servers. */
  children?: ReactNode;
  actions?: ReactNode;
  footnote?: ReactNode;
}) {
  return (
    <div className="flex flex-1 items-center justify-center px-6 py-16">
      <section
        className="w-full max-w-md rounded-xl border border-border bg-card p-8 text-center"
        aria-labelledby={titleId}
      >
        <div className="mx-auto mb-6 flex h-12 w-12 items-center justify-center rounded-lg border border-border bg-muted text-foreground">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="mb-3 text-xs font-medium uppercase tracking-widest text-foreground">
          User testing
        </p>
        <Title
          id={titleId}
          className="text-2xl font-semibold tracking-tight text-card-foreground"
        >
          {title}
        </Title>
        <p className="mt-4 text-sm leading-6 text-foreground">{body}</p>
        {children}
        {actions ? (
          <div className="mt-7 flex flex-col gap-3">{actions}</div>
        ) : null}
        {footnote ? (
          <p className="mt-6 text-xs leading-5 text-foreground">{footnote}</p>
        ) : null}
      </section>
    </div>
  );
}
