/**
 * The consent, in the order of the decision: who asks, where the code goes,
 * who the mock answers as, whose real account live calls use (shown only when
 * the mock makes them), and what the client may do.
 */
import { useState } from "react";
import { Alert, AlertDescription } from "@mcpjam/design-system/alert";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { RadioGroup, RadioGroupItem } from "@mcpjam/design-system/radio-group";
import { KeyRound, TriangleAlert, Unlock } from "lucide-react";
import { AccountPicker } from "@/components/evals/account-picker";
import { NeedsReconnectTag } from "@/components/evals/suite-accounts-row";
import { HandoffPrimaryButton } from "@/components/server-connections/HandoffPrimaryButton";
import { ErrorCard } from "@/components/ui/error-card";
import {
  TEST_USER_IDENTITY,
  type ConsentDecision,
  type ConsentRequest,
} from "./consent-api";
import {
  ConsentScreen,
  EMPHASIS,
  failureCard,
  hostOf,
  Row,
  Section,
  SECONDARY,
  Working,
} from "./ConsentScreen";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MONO = "break-all font-mono text-xs text-foreground/80";
type Decision = ConsentDecision["decision"];
const ICON = "size-8 shrink-0 rounded-full bg-muted p-2 text-foreground/80";

export function ConsentForm({
  request: { client, mock, redirectUri, scopes, liveCalls, ...request },
  signedInAs,
  onDecide,
}: {
  request: ConsentRequest;
  signedInAs: string | null;
  /** Rejects when the answer could not be sent. */
  onDecide: (decision: ConsentDecision) => Promise<void>;
}) {
  const { serverName: server, account } = liveCalls ?? {};
  const identities = [
    ...request.identities,
    { id: TEST_USER_IDENTITY, name: "Test user", ...request.testUser },
  ];
  const [identity, setIdentity] = useState(
    identities.find((i) => i.id === request.currentIdentityId)?.id ??
      identities[0].id,
  );
  // "" follows the default account until the person picks another.
  const [accountId, setAccountId] = useState("");
  const [pending, setPending] = useState<Decision | null>(null);
  const [failed, setFailed] = useState<{ error: unknown; again: Decision }>();
  const stepUp = scopes.some((scope) => scope.granted);
  const destination = hostOf(redirectUri);
  // The default account, or the first, as the eval suites resolve it.
  const fallback =
    account?.kind === "accounts"
      ? (account.accounts.find((a) => a.isDefault) ?? account.accounts[0])
      : undefined;

  const decide = async (decision: Decision) => {
    setPending(decision);
    setFailed(undefined);
    // The sign-in keeps the account chosen here, so the default is sent too.
    const realAccountId = accountId || fallback?.connectionId;
    try {
      await onDecide(
        decision === "allow"
          ? { decision, identity, realAccountId }
          : { decision, identity },
      );
    } catch (error) {
      setPending(null);
      setFailed({ error, again: decision });
    }
  };

  return (
    <ConsentScreen
      title={`Allow ${client.name}${stepUp ? " more" : ""} access to ${mock.name}?`}
      text={[
        mock.realServerName
          ? `MCPJam runs this mock of ${mock.realServerName} for testing. ${mock.realServerName} isn't involved in this sign-in.`
          : "MCPJam runs this mock for testing.",
        signedInAs && `Signed in to MCPJam as ${signedInAs}.`,
      ]}
    >
      <dl className="divide-y rounded-lg border [&>div]:space-y-1 [&>div]:p-4 [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-foreground/80">
        <div>
          <dt>Client</dt>
          <dd className="break-words text-base font-semibold">{client.name}</dd>
          <dd className={SECONDARY}>
            {client.registration === "metadata_document" ? (
              <>
                Client details from{" "}
                <span className={`font-mono ${EMPHASIS}`}>
                  {hostOf(client.clientId)}
                </span>
              </>
            ) : client.registration === "dynamic" ? (
              "This client registered itself, so its name isn't verified."
            ) : (
              "An editor of this mock registered this client."
            )}
          </dd>
        </div>
        <div>
          <dt>Code goes to</dt>
          <dd className="break-all font-mono text-lg font-semibold">
            {destination}
          </dd>
          <dd className={MONO}>{redirectUri}</dd>
        </div>
      </dl>
      {LOOPBACK_HOSTS.has(destination.replace(/:\d+$/, "")) ? (
        <Alert variant="warning">
          <TriangleAlert aria-hidden />
          <AlertDescription className="text-foreground">
            <strong>Code goes to an app on this computer.</strong> Any app here
            can listen on {destination}. Allow only if you started this sign-in
            in {client.name} a moment ago.
          </AlertDescription>
        </Alert>
      ) : null}
      <Section
        title="Sign in as"
        help="The mock answers as this test identity."
      >
        <RadioGroup
          aria-label="Sign in as"
          value={identity}
          onValueChange={setIdentity}
          disabled={pending !== null}
        >
          {identities.map((option) => (
            <label
              key={option.id}
              className="block cursor-pointer has-[[data-state=checked]]:*:border-foreground has-[[data-state=checked]]:*:bg-primary/5"
            >
              <Row
                before={
                  <RadioGroupItem
                    value={option.id}
                    aria-label={option.name}
                    className="border-foreground text-foreground [&_svg]:fill-foreground"
                  />
                }
                name={option.name}
                note={option.email}
              >
                {option.id === TEST_USER_IDENTITY ? (
                  <Badge variant="outline" className="ml-auto">
                    Built in
                  </Badge>
                ) : null}
              </Row>
            </label>
          ))}
        </RadioGroup>
        {request.identities.length === 0 ? (
          <p className={SECONDARY}>
            This project has no test identities yet. Add some to choose one next
            time.
          </p>
        ) : null}
      </Section>
      {account ? (
        <Section
          title={`Live calls to ${server}`}
          help={`The mock answers as the identity you pick. Calls it makes to ${server} act as the account below, so they can read and change that account's data.`}
        >
          {account.kind === "shared" ? (
            <Row name={account.name} note="The project's shared account" />
          ) : account.kind === "saved_credentials" ? (
            <Row
              icon={<KeyRound className={ICON} />}
              name={`The project's saved credentials for ${server}`}
            />
          ) : account.kind === "none" ? (
            <Row
              icon={<Unlock className={ICON} />}
              name={`No credentials. ${server} needs no sign-in.`}
            />
          ) : !fallback ? (
            // Allow stays enabled: the mock still answers from its saved answers.
            <Alert variant="warning">
              <TriangleAlert aria-hidden />
              <AlertDescription className="text-foreground">
                You have no {server} account in this project, so the mock's live
                calls to it will fail. Connect one in Servers, then sign in to
                the mock again.
              </AlertDescription>
            </Alert>
          ) : account.accounts.length === 1 ? (
            <Row name={fallback.name} note="Your account">
              {fallback.needsReauth ? (
                <span className="ml-auto">
                  <NeedsReconnectTag />
                </span>
              ) : null}
            </Row>
          ) : (
            <AccountPicker
              variant="field"
              ariaLabel={`${server} account`}
              accounts={account.accounts}
              value={accountId}
              onChange={setAccountId}
              disabled={pending !== null}
              inherit={{
                label: `Default · ${fallback.name}`,
                accountName: fallback.name,
                note: "(default)",
              }}
            />
          )}
        </Section>
      ) : null}
      {scopes.length > 0 ? (
        <Section title={`${client.name} will be able to`}>
          <ul className="space-y-2">
            {/* New scopes first; in a step-up, the ones already given are marked. */}
            {[...scopes]
              .sort((a, b) => Number(a.granted) - Number(b.granted))
              .map(({ scope, description, granted }) => (
                <li
                  key={scope}
                  className="flex flex-wrap items-baseline gap-x-2 gap-y-1"
                >
                  {description ? (
                    <span
                      className={granted ? SECONDARY : "text-sm font-medium"}
                    >
                      {description}
                    </span>
                  ) : null}
                  <code className="font-mono text-xs text-foreground/80">
                    {scope}
                  </code>
                  {stepUp ? (
                    <span className="ml-auto text-xs text-foreground/80">
                      {granted ? "Already allowed" : "New"}
                    </span>
                  ) : null}
                </li>
              ))}
          </ul>
        </Section>
      ) : null}
      {failed ? (
        <ErrorCard
          error={failureCard(
            failed.error,
            "Couldn't send your answer. Try again.",
          )}
          onRetry={() => void decide(failed.again)}
        />
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={pending !== null}
          className="h-auto min-h-12 text-base"
          onClick={() => void decide("deny")}
        >
          {pending === "deny" ? "Denying…" : "Deny"}
        </Button>
        <HandoffPrimaryButton
          disabled={pending !== null}
          onClick={() => void decide("allow")}
        >
          {pending === "allow" ? "Allowing…" : "Allow"}
        </HandoffPrimaryButton>
      </div>
      {pending ? <Working>Sending you to {destination}…</Working> : null}
    </ConsentScreen>
  );
}
