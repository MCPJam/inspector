import type { RegistrationRefusalDetails } from "./handoff-api";

const CODE = "rounded bg-muted px-1 font-mono text-xs";

/**
 * The target's authorization server refused to register MCPJam as a client.
 *
 * Takes the Authorize button's place because pressing it again would ask the
 * same question and get the same answer. What it offers instead are the two
 * routes that do not need registration from this origin.
 */
export function RegistrationRefused({
  refusal,
}: {
  refusal: RegistrationRefusalDetails;
}) {
  return (
    <div className="space-y-3 rounded-md border border-destructive/40 bg-destructive/10 p-3">
      <p className="text-sm font-medium">
        This server's sign-in provider won't register MCPJam
      </p>
      <p className="text-sm text-muted-foreground">
        {refusal.errorDescription ? (
          <>
            It answered: “{refusal.errorDescription}”{" "}
            <code className={CODE}>{refusal.oauthError}</code>
          </>
        ) : (
          <>
            It answered <code className={CODE}>{refusal.oauthError}</code>.
          </>
        )}{" "}
        Trying again won't change that.
      </p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        <li>
          If the provider gave you an OAuth client ID and secret, add them to
          this server in MCPJam.
        </li>
        <li>
          Or sign in locally with{" "}
          <code className={CODE}>mcpjam oauth login</code> and upload the token
          with <code className={CODE}>mcpjam cloud server-accounts set</code>.
        </li>
      </ul>
    </div>
  );
}
