import { useId, useState } from "react";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Button } from "@mcpjam/design-system/button";
import { Card, CardContent, CardHeader } from "@mcpjam/design-system/card";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Label } from "@mcpjam/design-system/label";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { Switch } from "@mcpjam/design-system/switch";
import { Textarea } from "@mcpjam/design-system/textarea";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { messageOf } from "@/hooks/useOrgScopedWrite";
import { useSettingsDraft } from "../settings/SettingsDraftProvider";

type Scope = { organizationId: string };
type Domains = string[] | null;
const read = makeFunctionReference<"query", Scope, Domains>(
  "organizations:getDesktopDomains",
);
const write = makeFunctionReference<
  "mutation",
  Scope & { domains: Domains },
  null
>("organizations:setDesktopDomains");

export function DesktopDomains({ organizationId }: Scope) {
  const { isAuthenticated } = useConvexAuth();
  const ready = useDbUserReady();
  const domains = useQuery(
    read,
    isAuthenticated && ready ? { organizationId } : "skip",
  );
  return (
    <Card className="gap-4 border-0 bg-transparent py-0 shadow-none">
      <CardHeader className="px-0">
        <h2 className="text-lg font-semibold text-accent-foreground">
          Desktop network access
        </h2>
      </CardHeader>
      <CardContent className="p-0">
        {domains === undefined ? (
          <Skeleton className="h-12 w-full" />
        ) : (
          <DomainForm organizationId={organizationId} domains={domains} />
        )}
      </CardContent>
    </Card>
  );
}

function DomainForm({ organizationId, domains }: Scope & { domains: Domains }) {
  const id = useId();
  const save = useMutation(write);
  const [draft, setDraft] = useState<{ enabled: boolean; text: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const { enabled, text } = draft ?? {
    enabled: domains !== null,
    text: domains?.join("\n") ?? "",
  };
  const next = enabled
    ? text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    : null;
  const dirty = JSON.stringify(next) !== JSON.stringify(domains);
  const problem =
    next && next.length > 256 ? "Enter up to 256 domains." : error;
  function edit(value: typeof draft) {
    setDraft(value);
    setError("");
    setSaved(false);
  }
  useSettingsDraft(dirty, () => edit(null), saving);
  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!dirty || saving || (next && next.length > 256)) return;
        setSaving(true);
        setError("");
        try {
          await save({ organizationId, domains: next });
          setDraft(null);
          setSaved(true);
        } catch (cause) {
          setError(messageOf(cause));
        } finally {
          setSaving(false);
        }
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-1">
          <Label htmlFor={id}>Restrict browser desktops to these domains</Label>
          <p className="text-xs text-muted-foreground" id={id + "-help"}>
            Changes apply to all browser desktops in this organization the next
            time they start or resume.
          </p>
        </div>
        <Switch
          id={id}
          aria-describedby={id + "-help"}
          checked={enabled}
          disabled={saving}
          onCheckedChange={(checked) => edit({ enabled: checked, text })}
        />
      </div>
      {enabled && (
        <div className="space-y-2">
          <Label htmlFor={id + "-list"}>Allowed domains</Label>
          <Textarea
            id={id + "-list"}
            rows={5}
            placeholder={"example.com\n*.example.org"}
            value={text}
            spellCheck={false}
            disabled={saving}
            aria-invalid={Boolean(problem)}
            aria-describedby={id + "-hint " + id + "-error"}
            onChange={(e) => edit({ enabled, text: e.target.value })}
          />
          <p id={id + "-hint"} className="text-xs text-muted-foreground">
            Enter up to 256 domains, one per line. Use *.example.org for
            subdomains. Leave the list empty to allow only services required by
            MCPJam and configured credentials.
          </p>
        </div>
      )}
      <FieldError id={id + "-error"}>{problem}</FieldError>
      {dirty && (
        <div className="flex gap-2">
          <Button
            type="submit"
            disabled={saving || Boolean(next && next.length > 256)}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => edit(null)}
          >
            Cancel
          </Button>
        </div>
      )}
      {saved && (
        <p role="status" className="text-sm">
          Desktop network settings saved.
        </p>
      )}
    </form>
  );
}
