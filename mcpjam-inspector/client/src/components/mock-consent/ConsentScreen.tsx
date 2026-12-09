/** The frame and pieces every screen of the consent page shares. */
import type { ReactNode } from "react";
import { Badge } from "@mcpjam/design-system/badge";
import { describeError, type NormalizedError } from "@mcpjam/sdk/browser";
import { AccountAvatar } from "@/components/evals/account-avatar";
import { httpUrl } from "./consent-api";
import { Shell, Spinner } from "@/components/server-connections/HandoffShell";

export const SECONDARY = "break-words text-sm text-foreground/80";
export const EMPHASIS = "font-medium text-foreground";

/** The host of an address the backend already checked, or the address. */
export const hostOf = (url: string) => httpUrl(url)?.host ?? url;

/** Its own slug, so the error card shows this title, not "Connection error". */
export function failureCard(error: unknown, title: string): NormalizedError {
  return {
    ...describeError(error),
    slug: "mock-consent/call_failed",
    title,
    oneLine: "Retry, or reload the page if it keeps failing.",
    likelyCauses: [],
    nextSteps: [],
  };
}

/** MCPJam's mark, what this page is, a heading and its lines. */
export function ConsentScreen(props: {
  title: string;
  text: ReactNode[];
  children?: ReactNode;
}) {
  return (
    <Shell>
      <div className="flex items-center gap-3">
        <img src="/mcp_jam.svg" alt="MCPJam" className="size-10" />
        <Badge variant="outline">Mock sign-in for testing</Badge>
      </div>
      <div className="space-y-3">
        <h1 className="break-words text-balance text-2xl font-semibold tracking-tight">
          {props.title}
        </h1>
        {props.text.filter(Boolean).map((line, index) => (
          <p key={index} className={SECONDARY}>
            {line}
          </p>
        ))}
      </div>
      {props.children}
    </Shell>
  );
}

export function Section(props: {
  title: string;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3" aria-label={props.title}>
      <h2 className="text-sm font-medium">{props.title}</h2>
      {props.help ? <p className={SECONDARY}>{props.help}</p> : null}
      {props.children}
    </section>
  );
}

export function Working({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <Spinner />
      <span className={SECONDARY}>{children}</span>
    </div>
  );
}

/** A name with a smaller line under it, after its avatar or `icon`. */
export function Row(props: {
  before?: ReactNode;
  icon?: ReactNode;
  name: string;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border p-3 text-sm">
      {props.before}
      {props.icon ?? <AccountAvatar name={props.name} size="md" />}
      <span className="min-w-0">
        <span className="block break-words font-medium">{props.name}</span>
        <span className="block break-all text-xs text-foreground/80">
          {props.note}
        </span>
      </span>
      {props.children}
    </div>
  );
}
