import { useEffect, useRef } from "react";
import { useUpgradeCheckout } from "@/hooks/use-upgrade-checkout";
import { useUpgradeRequestRecipients } from "@/hooks/use-upgrade-request-recipients";
import { useNativeHarnessTrial } from "@/hooks/use-native-harness-trial";
import { track } from "@/lib/analytics";
import {
  trackBillingErrorAction,
  trackBillingErrorShown,
} from "@/lib/billing-error-telemetry";
import type { BillingErrorAction } from "@/shared/billing-error-event";
import { useOptionalSharedAppState } from "@/state/app-state-context";
import {
  useNativeHarnessLimitDialogStore,
  type NativeHarnessLimitNotice,
} from "@/stores/native-harness-limit-dialog-store";
import { NATIVE_HARNESS_TRIAL_TURNS } from "@/shared/native-harness-trial";
import { NativeHarnessLimitDialogView } from "./NativeHarnessLimitDialogView";
import { ScenarioOwnerLimitDialogView } from "./ScenarioOwnerLimitDialogView";
import { useNativeHarnessSwitch } from "./use-native-harness-switch";

const WALL = {
  location: "plan_limit_dialog",
  wall_kind: "native_harness",
  limit_kind: "native_harness_turns",
  origin: "native_harness",
  entry_point: "native_harness",
} as const;

/**
 * The refusal for a native turn once a Free organization has used its trial.
 * Mounted by `MCPJamLimitDialog`, so it shows wherever the refusal landed.
 */
export function NativeHarnessLimitDialog() {
  const notice = useNativeHarnessLimitDialogStore((s) => s.notice);
  const close = useNativeHarnessLimitDialogStore((s) => s.close);
  if (!notice) return null;
  // Decided before any billing read: the person on a User Testing link may
  // not belong to the owner's organization at all.
  if (notice.surface === "scenario") {
    return (
      <ScenarioOwnerLimitDialogView
        description="The owner of this test has used their organization's free native harness turns. Ask them to upgrade to continue."
        onDismiss={close}
      />
    );
  }
  return <NativeHarnessUpgradeDialog notice={notice} onClose={close} />;
}

function NativeHarnessUpgradeDialog({
  notice,
  onClose,
}: {
  notice: NativeHarnessLimitNotice;
  onClose: () => void;
}) {
  const appState = useOptionalSharedAppState();
  const activeProject = appState?.projects[appState.activeProjectId];
  const organizationId =
    notice.organizationId ?? activeProject?.organizationId ?? null;
  const upgrade = useUpgradeCheckout({
    organizationId,
    origin: "native_harness",
    limitKind: "native_harness_turns",
  });
  const { recipients, isLoading: isLoadingRecipients } =
    useUpgradeRequestRecipients(organizationId);
  const trial = useNativeHarnessTrial(organizationId);
  // The switch is for the project in front of the person, and only when it
  // belongs to the organization that ran out.
  const switchProjectId =
    activeProject?.sharedProjectId &&
      activeProject.organizationId === organizationId
      ? activeProject.sharedProjectId
      : null;
  const harnessSwitch = useNativeHarnessSwitch(switchProjectId);
  // Nothing renders until billing says who this is: the hook reads as a
  // member until then, which would flash a request at someone who can upgrade.
  // A member's request also waits for the owners, as the credits dialog's
  // does, or it would open with no request to make.
  const isReady =
    !upgrade.isLoadingBilling &&
    (upgrade.canManageBilling || !isLoadingRecipients);
  const audience = upgrade.canManageBilling ? "billing_manager" : "member";

  const noticeSerial = useNativeHarnessLimitDialogStore((s) => s.noticeSerial);
  const shownRef = useRef(false);
  // A notice can replace the open one without remounting: each is a refusal,
  // while the dialog impression stays once per opening.
  const refusalShownRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isReady) return;
    if (!shownRef.current) {
      shownRef.current = true;
      track("plan_limit_dialog_shown", {
        ...WALL,
        organization_id: organizationId,
        audience,
        primary_action: upgrade.canManageBilling
          ? "upgrade"
          : recipients.length > 0
            ? "request_owner"
            : "none",
        request_recipient_count: recipients.length,
        effective_plan: upgrade.effectivePlan,
      });
    }
    if (refusalShownRef.current === noticeSerial) return;
    refusalShownRef.current = noticeSerial;
    // Only a refusal opens this dialog (`notifyMCPJamLimitError`).
    trackBillingErrorShown({
      errorCode: "native_harness_trial_exhausted",
      backendCode: "native_harness_trial_exhausted",
      limitKind: "native_harness",
      display: "dialog",
      organizationId,
      plan: upgrade.effectivePlan,
    });
  }, [
    audience,
    isReady,
    noticeSerial,
    organizationId,
    recipients.length,
    upgrade.canManageBilling,
    upgrade.effectivePlan,
  ]);

  if (!isReady) return null;

  const reportAction = (action: BillingErrorAction) =>
    trackBillingErrorAction({
      errorCode: "native_harness_trial_exhausted",
      action,
      organizationId,
    });
  const dismiss = () => {
    reportAction("dismissed");
    onClose();
    track("plan_limit_dialog_dismissed", {
      ...WALL,
      organization_id: organizationId,
      audience,
    });
  };
  const startUpgrade = async () => {
    reportAction("upgrade");
    // Checkout can outlast its notice: one that replaced it stays open.
    const { noticeSerial } = useNativeHarnessLimitDialogStore.getState();
    const result = await upgrade.start();
    if (result.shouldDismiss)
      useNativeHarnessLimitDialogStore.getState().closeNotice(noticeSerial);
  };
  const switchClients = async () => {
    if (!switchProjectId) return;
    reportAction("switch_client");
    // As with checkout, a notice that replaced this one stays open.
    const { noticeSerial } = useNativeHarnessLimitDialogStore.getState();
    const result = await harnessSwitch.switchClients();
    if (!result) return;
    const store = useNativeHarnessLimitDialogStore.getState();
    store.closeNotice(noticeSerial);
    if (result.switchedHostIds?.length) {
      store.afterSwitch?.({
        projectId: switchProjectId,
        switchedHostIds: result.switchedHostIds,
      });
    }
  };

  return (
    <NativeHarnessLimitDialogView
      granted={notice.granted ?? trial?.granted ?? NATIVE_HARNESS_TRIAL_TURNS}
      canUpgrade={upgrade.canManageBilling}
      requestRecipients={recipients}
      organizationId={organizationId}
      organizationName={upgrade.organizationName}
      teamName={upgrade.teamName}
      isUpgrading={upgrade.isLoadingPrices}
      switchCount={harnessSwitch.switchCount}
      isSwitching={harnessSwitch.isSwitching}
      onUpgrade={() => void startUpgrade()}
      onSwitch={() => void switchClients()}
      onRequestUpgrade={() => reportAction("request_owner")}
      onDismiss={dismiss}
    />
  );
}
