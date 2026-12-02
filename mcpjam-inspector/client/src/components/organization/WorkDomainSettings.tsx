import { useId, useState, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Switch } from "@mcpjam/design-system/switch";
import {
  resolveOrganizationRole,
  type OrganizationMember,
} from "@/hooks/useOrganizations";
import { workLabel } from "@/components/signup/CompanyStep";
import { useSettingsDraft } from "@/components/settings/SettingsDraftProvider";
import {
  useWorkDomainSettings,
  type WorkDomainDraft,
  type WorkDomainSettingsAnswer,
} from "@/hooks/useWorkDomainSettings";

function FieldRow({
  id,
  label,
  help,
  children,
}: {
  id: string;
  label: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div className="min-w-0">
        <p id={`${id}-label`} className="text-sm font-medium">
          {label}
        </p>
        {help ? (
          <p
            id={`${id}-help`}
            className="max-w-[560px] text-[13px] leading-5 text-muted-foreground"
          >
            {help}
          </p>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/**
 * Members & sharing, Email domain: how coworkers with a verified work email
 * find and join the Work organization. The owner edits two switches and saves
 * once; admins see the same values, read-only. `settings.canEdit` decides
 * which, never the client's idea of the role.
 */
export function WorkDomainSettings({
  organizationName,
  settings,
  save,
}: {
  organizationName: string;
  settings: WorkDomainSettingsAnswer;
  save: (draft: WorkDomainDraft) => Promise<void>;
}) {
  const id = useId();
  const [draft, setDraft] = useState<WorkDomainDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const work = workLabel(organizationName);
  const { domain, canEdit } = settings;
  const value = draft ?? {
    discoverable: settings.discoverable,
    joinWithoutApproval: settings.joinWithoutApproval,
  };
  const changed =
    value.discoverable !== settings.discoverable ||
    value.joinWithoutApproval !== settings.joinWithoutApproval;
  useSettingsDraft(
    changed,
    () => {
      setDraft(null);
      setFailed(false);
    },
    saving,
  );

  const update = (next: Partial<WorkDomainDraft>) => {
    setDraft({ ...value, ...next });
    setSaved(false);
    setFailed(false);
  };
  const submit = async () => {
    setSaving(true);
    setFailed(false);
    try {
      await save(value);
      setDraft(null);
      setSaved(true);
    } catch (error) {
      console.error("[settings] Couldn't save email domain settings", error);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const toggle = (field: keyof WorkDomainDraft, fieldId: string) => (
    <Switch
      checked={value[field]}
      disabled={!canEdit || saving}
      aria-labelledby={`${fieldId}-label`}
      aria-describedby={`${fieldId}-help`}
      onCheckedChange={(checked) => update({ [field]: checked })}
    />
  );

  return (
    <section
      id="setting-email-domain"
      aria-labelledby={`${id}-heading`}
      className="space-y-4 border-t border-border pt-5"
    >
      <div>
        <h2
          id={`${id}-heading`}
          className="text-lg font-semibold text-accent-foreground"
        >
          Email domain
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {`Choose how people with a verified ${domain} email find and join ${work}.`}
        </p>
      </div>
      <FieldRow id={`${id}-domain`} label="Domain">
        <code className="rounded-sm bg-[var(--code-bg)] px-1.5 py-px font-code text-xs leading-[18px] text-[var(--code-text)]">
          {domain}
        </code>
      </FieldRow>
      <FieldRow
        id={`${id}-find`}
        label={`Let coworkers find ${work}`}
        help={`People with a verified ${domain} email see ${work} at signup and on Home. Turn it off to hide ${work}; current members keep access.`}
      >
        {toggle("discoverable", `${id}-find`)}
      </FieldRow>
      <FieldRow
        id={`${id}-join`}
        label="Join without approval"
        help={`People with a verified ${domain} email join right away instead of waiting for an owner or admin to approve them.`}
      >
        {toggle("joinWithoutApproval", `${id}-join`)}
      </FieldRow>
      {canEdit ? (
        <>
          {failed ? (
            <p role="alert" className="text-[13px] leading-5 text-destructive">
              Couldn't save email domain settings. Your changes are kept here.
            </p>
          ) : null}
          <div className="flex items-center gap-3">
            <Button
              variant="secondary"
              disabled={!changed || saving}
              onClick={() => void submit()}
            >
              {saving ? "Saving…" : failed ? "Try again" : "Save changes"}
            </Button>
            {saved ? (
              <span role="status" className="text-xs text-muted-foreground">
                Email domain settings saved.
              </span>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {settings.ownerName
            ? `Only the owner, ${settings.ownerName}, can change these.`
            : "Only the owner can change these."}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Paid seats still need the owner to approve payment, even when people
        join without approval.
      </p>
    </section>
  );
}

/** Queries for owners and admins, then renders nothing for null or while loading. */
export function WorkDomainSection({
  organizationId,
  organizationName,
  enabled,
}: {
  organizationId: string;
  organizationName: string;
  enabled: boolean;
}) {
  const { settings, save } = useWorkDomainSettings(organizationId, enabled);
  if (!settings) return null;
  return (
    <WorkDomainSettings
      key={organizationId}
      organizationName={organizationName}
      settings={settings}
      save={save}
    />
  );
}

/**
 * Under the member list, for an admin while a join request waits. The negative
 * margin pulls it to 12px under the list inside Members & sharing's 24px rhythm.
 */
export function OwnerPaysNote({ members }: { members: OrganizationMember[] }) {
  const owner = members.find((m) => resolveOrganizationRole(m) === "owner");
  const name = owner?.user?.name || owner?.email;
  if (!name) return null;
  return (
    <p className="-mt-3 text-xs text-muted-foreground">
      Owners and admins approve requests. {name}, the owner, pays for the seat.
    </p>
  );
}
