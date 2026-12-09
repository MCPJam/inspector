import type { ReactNode } from "react";
import { Badge } from "@mcpjam/design-system/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@mcpjam/design-system/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { CopyValueButton } from "@/components/connection/shared/CopyValueButton";
import { CopyableCodeBlock } from "@/components/evals/copyable-code-block";
import { mockRouteAddress } from "@/shared/mock-address";
import type { ClimbMockSignIn, SignInRead } from "./climb-sign-in-api";
import type { MockSignInAction } from "./ClimbSignInNotice";
import { MockSignInList } from "./MockSignInList";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3" aria-label={title}>
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** One value: what it is, then where it came from. */
function Field({
  label,
  source,
  children,
}: {
  label: string;
  source?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
      <div className="space-y-1 text-sm">{children}</div>
      {source ? (
        <p className="text-xs text-muted-foreground">{source}</p>
      ) : null}
    </div>
  );
}

const Code = ({ children }: { children: ReactNode }) => (
  <span className="font-mono text-xs">{children}</span>
);

const SOURCE: Record<string, (server: string) => string> = {
  "protected-resource-metadata": (s) =>
    `From the resource metadata ${s} publishes.`,
  "authorization-server-metadata": (s) =>
    `From the authorization server metadata ${s} publishes.`,
  challenge: (s) => `From the sign-in challenge ${s} sends.`,
  "tool-list": (s) => `From the tool list ${s} returns.`,
  "your-sign-in": (s) => `From your sign-in to ${s}.`,
};

const NOT_MOCKED: Record<string, string> = {
  "enterprise-managed-authorization": "Enterprise-managed authorization (XAA).",
  "client-credentials": "Client credentials.",
  dpop: "DPoP-bound tokens.",
};

function HowTheMockAsks({
  signIn,
  server,
}: {
  signIn: ClimbMockSignIn;
  server: string;
}) {
  // The source of a value: its own path's, or a path inside it.
  const source = (path: string) => {
    const key = Object.keys(signIn.sources).find(
      (k) => k === path || k.startsWith(`${path}.`),
    );
    const from = key ? SOURCE[signIn.sources[key]] : undefined;
    return from ? from(server) : "Set on the mock.";
  };
  const { ask, challenge, scopes, tools, registration: reg, tokens } = signIn;
  const publicTools = tools.filter((tool) => tool.rule === "public");
  const ways = [
    reg.dynamic && "Dynamic registration",
    reg.clientIdMetadataDocuments && "a client ID metadata document",
    reg.preregistered.length &&
      `pre-registered ${reg.preregistered.map((c) => c.name ?? c.clientId).join(", ")}`,
  ].filter(Boolean);
  return (
    <Section title="How the mock asks">
      <Field label="When it asks" source={source("ask")}>
        <p>
          {ask === "on-connect"
            ? "As soon as a client connects"
            : "When a client calls a tool that needs a scope"}
          {challenge === "http"
            ? ", by refusing the request."
            : ", in the tool result."}
        </p>
      </Field>
      {ask === "when-needed" ? (
        <Field
          label="Before sign-in"
          source="An editor turns on live calls for one public tool at a time. A copied sign-in never turns them on."
        >
          <p>
            Anyone can list the mock's tools.
            {publicTools.map((tool) => (
              <span key={tool.name}>
                {" "}
                <Code>{tool.name}</Code>
                {signIn.liveCallTools.includes(tool.name)
                  ? ` makes live calls to ${server} with no credentials.`
                  : " answers from saved answers."}
              </span>
            ))}
          </p>
        </Field>
      ) : null}
      <Field label="Scopes and tools" source={source("scopes")}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-0">Scope</TableHead>
              <TableHead>Lets a client</TableHead>
              <TableHead>Tools</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {scopes.map((scope) => (
              <TableRow key={scope.name}>
                <TableCell className="pl-0 align-top font-mono text-xs">
                  {scope.name}
                </TableCell>
                <TableCell className="whitespace-normal align-top">
                  {scope.description}
                  {scope.implies.length ? (
                    <div className="text-muted-foreground">
                      Includes {scope.implies.join(", ")}.
                    </div>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-normal align-top font-mono text-xs">
                  {tools
                    .filter(
                      (tool) =>
                        Array.isArray(tool.rule) &&
                        tool.rule.includes(scope.name),
                    )
                    .map((tool) => tool.name)
                    .join(", ")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {publicTools.length ? (
          <p>
            <Code>{publicTools.map((tool) => tool.name).join(", ")}</Code> need
            no scope.
          </p>
        ) : null}
      </Field>
      <Field label="Registration" source={source("registration")}>
        <p>
          {ways.length ? `${ways.join(" or ")}.` : "No client can register."}
        </p>
      </Field>
      <Field label="Tokens" source={source("tokens")}>
        <p>
          Access tokens last {Math.round(tokens.accessTokenSeconds / 60)}{" "}
          minutes.
        </p>
        <p>
          {tokens.refreshTokens
            ? `Refresh tokens last ${tokens.refreshTokenDays} days and rotate.`
            : "No refresh tokens. A client signs in again when its access token expires."}
        </p>
      </Field>
      {signIn.notMocked.length ? (
        <Field label="Not mocked">
          {signIn.notMocked.map((id) => (
            <p key={id}>{NOT_MOCKED[id] ?? id}</p>
          ))}
        </Field>
      ) : null}
    </Section>
  );
}

/**
 * Sign-in details: everything about the mock's sign-in. Read-only except the
 * sign-in actions; the agent or the CLI changes settings and faults.
 */
export function MockSignInSheet({
  open,
  onOpenChange,
  read,
  server,
  faultsCommand,
  signIn,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  read: Extract<SignInRead, { status: "ready" }>;
  /** The real server's name. */
  server: string;
  faultsCommand: string;
  signIn: MockSignInAction;
}) {
  const { mock, list } = read;
  const address = mockRouteAddress(window.location.origin, mock.id);
  const faults = mock.signIn.faultsOn;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="w-full gap-0 outline-none sm:max-w-xl"
        // Radix would focus the first button, Expire access token, so Enter
        // on open would expire a token. The panel takes focus instead.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <SheetHeader className="border-b border-border px-6 py-4 pr-12">
          <SheetTitle>Mock sign-in</SheetTitle>
          <SheetDescription>
            {mock.name}, version {mock.headVersion}. Your agent or the CLI
            changes its sign-in settings and faults.
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-8 overflow-y-auto p-6">
          <Section title="Sign-ins">
            <MockSignInList
              list={list}
              yours={mock.signIn.yours}
              signIn={signIn}
              refreshTokens={mock.signIn.tokens.refreshTokens}
            />
          </Section>
          <Section title="Faults">
            {faults.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                None on. A fault breaks one sign-in rule on purpose. Rounds are
                refused while any fault is on.
              </p>
            ) : (
              <>
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  {faults.map((fault) => (
                    <span key={fault} className="flex items-center gap-1.5">
                      <Code>{fault}</Code>
                      <Badge variant="outline">On</Badge>
                    </span>
                  ))}
                </p>
                <p className="text-sm text-muted-foreground">
                  Each reaches every client of the mock, and rounds are refused
                  while any is on. Ask your agent to turn them off, or run:
                </p>
                <CopyableCodeBlock
                  code={faultsCommand}
                  copyLabel="Copy command"
                />
              </>
            )}
          </Section>
          <HowTheMockAsks signIn={mock.signIn} server={server} />
          <Section title="Address">
            <div className="flex items-center gap-1">
              <code className="min-w-0 break-all font-mono text-xs">
                {address}
              </code>
              <CopyValueButton
                value={address}
                subject="mock address"
                size="inline"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Clients sign in to the mock when they connect to this address.
            </p>
          </Section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
