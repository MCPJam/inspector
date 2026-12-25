import { Button } from "@mcpjam/design-system/button";
import { ASK_ORG_ADMIN, MANAGE_AI_PROVIDERS } from "@/lib/org-keys-refusal";
import { ORG_KEY_MISSING_MESSAGE } from "@/shared/org-key-surfaces";
import { CHOOSE_ORG_JUDGE_MODEL } from "@/components/evals/judge-model-picker";
import { navigateApp, routePaths } from "@/lib/app-navigation";
import { getProviderDisplayName } from "@/lib/provider-registry";
import { CI_OWNED_REASON_COPY } from "@/lib/evals/is-ci-owned-suite";
import { AccountPreflightNotices } from "./suite-run-account-preflight";
import { PreflightNotice } from "./preflight-notice";
import { ORG_PROVIDER_SETUP_REQUIRED } from "./suite-run-preflight-org-keys";
import type { RunPreflightState } from "./suite-run-preflight";

export function OrgProviderSetupNotice({
  preflight,
  disabled,
}: {
  preflight: RunPreflightState;
  disabled: boolean;
}) {
  const manageModels = preflight.manageModels;
  const needsCompatibleModel = preflight.hasIncompatibleOrgModels;
  return (
    <PreflightNotice
      tone="error"
      action={
        manageModels && (
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={manageModels}
          >
            {MANAGE_AI_PROVIDERS}
          </Button>
        )
      }
    >
      {manageModels ? (
        <p className="font-semibold">
          {needsCompatibleModel ? "Add an organization model with tool calling to run this suite." : ORG_PROVIDER_SETUP_REQUIRED}
        </p>
      ) : (
        <p>
          {needsCompatibleModel
            ? "None of the organization’s models can run this suite. Ask an organization admin to add a model with tool calling."
            : "This suite needs an organization AI provider. Ask an organization admin to add one."}
        </p>
      )}
    </PreflightNotice>
  );
}

/** What Set up run would fail on: one notice per message. */
export function RunPreflightNotices({
  preflight,
  disabled = false,
  onEditSettings,
  configLocked = false,
}: {
  preflight: RunPreflightState;
  disabled?: boolean;
  /** Where an environment's launch refusal is fixed. */
  onEditSettings?: () => void;
  configLocked?: boolean;
}) {
  const { removed, refused, disabledProviders, serverName } = preflight;
  const orgConfigProblems = (preflight.orgConfigProblems ?? []).filter(
    (problem): problem is string =>
      typeof problem === "string" && problem !== ORG_PROVIDER_SETUP_REQUIRED,
  );
  if (
    !removed.length &&
    !refused.length &&
    !disabledProviders.length &&
    !orgConfigProblems.length &&
    !preflight.accountProblems?.length
  )
    return null;
  const openServers = (
    <Button
      variant="link"
      size="sm"
      className="h-auto p-0 text-sm text-foreground underline"
      onClick={() => navigateApp(routePaths.servers)}
    >
      Open Servers
    </Button>
  );
  const manageProviders = preflight.manageModels ? (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled}
      onClick={preflight.manageModels}
    >
      {MANAGE_AI_PROVIDERS}
    </Button>
  ) : undefined;
  // The judge is picked in suite settings; the provider page can't pick it.
  const chooseJudge = onEditSettings ? (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled}
      onClick={onEditSettings}
    >
      Open suite settings
    </Button>
  ) : undefined;
  return (
    <section aria-label="Before you run" className="space-y-2">
      <AccountPreflightNotices {...{ preflight, disabled, onEditSettings }} />
      {orgConfigProblems.length > 0 && (
        <div className="space-y-2" data-testid="preflight-org-key-problems">
          {orgConfigProblems.map((message) => {
            const action =
              message === CHOOSE_ORG_JUDGE_MODEL
                ? chooseJudge
                : manageProviders;
            return (
              <PreflightNotice
                key={`org-config:${message}`}
                tone="error"
                action={action}
              >
                <p>
                  {message === CHOOSE_ORG_JUDGE_MODEL && !action && !configLocked
                    ? "Choose an organization judge model in suite settings."
                    : message}
                </p>
                {message === CHOOSE_ORG_JUDGE_MODEL && configLocked && (
                  <p>{CI_OWNED_REASON_COPY}</p>
                )}
                {!action && message !== CHOOSE_ORG_JUDGE_MODEL && message !== ORG_KEY_MISSING_MESSAGE && (
                  <p>{ASK_ORG_ADMIN} if no organization model fits.</p>
                )}
              </PreflightNotice>
            );
          })}
        </div>
      )}
      {refused.map((message) => (
        <PreflightNotice key={`refused:${message}`} tone="error">
          <p>
            {message}{" "}
            {onEditSettings && (
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0 text-sm text-foreground underline"
                onClick={onEditSettings}
              >
                Open suite settings
              </Button>
            )}
          </p>
        </PreflightNotice>
      ))}
      {removed.map((ref) => (
        <PreflightNotice key={`removed:${ref}`} tone="error">
          <p>
            {serverName(ref)} is no longer in this project, so this suite can't
            run. Re-add it, or point the suite at another server. {openServers}
          </p>
        </PreflightNotice>
      ))}
      {disabledProviders.map((provider) => (
        <PreflightNotice
          key={`provider:${provider}`}
          action={
            preflight.manageModels && (
              <Button
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={preflight.manageModels}
              >
                Manage models
              </Button>
            )
          }
        >
          <p>
            {`${getProviderDisplayName(provider)} isn't enabled in your organization's AI providers, so its models will fail to run.`}
          </p>
        </PreflightNotice>
      ))}
    </section>
  );
}
