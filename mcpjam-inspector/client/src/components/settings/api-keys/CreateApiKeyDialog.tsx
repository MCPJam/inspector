import { useSettingsDraft } from "../SettingsDraftProvider";
import { useCallback, useEffect, useState } from "react";
import { Info, Loader2 } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import {
  API_KEY_EXPIRY_OPTIONS,
  DEFAULT_API_KEY_EXPIRY_DAYS,
  formatExpiryOption,
} from "@/lib/api-key-expiry";
import { useApiKeyMintEligibility } from "@/hooks/useApiKeyMintEligibility";
import { ErrorCard } from "@/components/ui/error-card";

export interface CreateApiKeyOrganization {
  _id: string;
  name: string;
}

export interface CreateApiKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isCreating: boolean;
  /** MCPJam orgs the user belongs to. The key is scoped to the selected one. */
  organizations: CreateApiKeyOrganization[];
  orgsLoading: boolean;
  reviewScope?: { organization: CreateApiKeyOrganization; owner: string };
  onCreate: (args: {
    name: string;
    organizationId: string;
    /** Days until the key stops working. Always set; defaults to 90. */
    expiresInDays: number;
  }) => Promise<void>;
}

export function CreateApiKeyDialog({
  open,
  onOpenChange,
  isCreating,
  organizations,
  orgsLoading,
  reviewScope,
  onCreate,
}: CreateApiKeyDialogProps) {
  const [name, setName] = useState("");
  const [selectedOrgId, setSelectedOrgId] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(
    DEFAULT_API_KEY_EXPIRY_DAYS,
  );
  const [reviewing, setReviewing] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const fixedOrganization = reviewScope?.organization;
  const requiresReview = Boolean(reviewScope);
  const singleOrg = organizations.length === 1;
  const organizationId =
    fixedOrganization?._id ??
    (singleOrg
      ? organizations[0]._id
      : organizations.some((org) => org._id === selectedOrgId)
        ? selectedOrgId
        : "");
  const focusStepControl = useCallback(
    (node: HTMLElement | null) => {
      if (requiresReview) node?.focus();
    },
    [requiresReview],
  );

  useEffect(() => {
    if (!open) return;
    setName("");
    setExpiresInDays(DEFAULT_API_KEY_EXPIRY_DAYS);
    setReviewing(false);
    setFailure(null);
  }, [open]);

  useSettingsDraft(
    open && !!name,
    () => {
      setName("");
      onOpenChange(false);
    },
    open && isCreating,
  );
  // No eligibility answer leaves creation open; the server enforces the policy.
  const eligibility = useApiKeyMintEligibility(organizationId || null, open);
  const mintRefused = eligibility?.mintAllowed === false;
  const trimmed = name.trim();
  const hasOrgs = organizations.length > 0;
  const canCreate =
    trimmed.length > 0 &&
    organizationId.length > 0 &&
    !isCreating &&
    !mintRefused;

  const handleSubmit = async () => {
    if (!canCreate) return;
    if (fixedOrganization && !reviewing) {
      setReviewing(true);
      return;
    }
    setFailure(null);
    try {
      await onCreate({ name: trimmed, organizationId, expiresInDays });
    } catch (error) {
      if (fixedOrganization) setFailure({ error });
    }
  };

  const eligibilityNotice = mintRefused ? (
    <Alert role="status" data-testid="api-key-create-not-allowed">
      <Info aria-hidden />
      <AlertTitle>You can't create keys in this organization</AlertTitle>
      <AlertDescription>
        {eligibility?.mintMinimumRole === "admin"
          ? "Only its owners and admins can create API keys. Ask one of them to create a key for you, or to allow members to create keys."
          : "Your role in this organization can't create API keys."}
      </AlertDescription>
    </Alert>
  ) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && isCreating) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        showCloseButton={!isCreating}
        className="gap-4 sm:max-w-md"
      >
        <DialogHeader className="gap-2 text-left">
          <DialogTitle className="break-words">
            {reviewing
              ? "Review API key"
              : fixedOrganization
                ? `Create an API key for ${fixedOrganization.name}`
                : "Create API key"}
          </DialogTitle>
          <DialogDescription>
            {reviewing
              ? "Check these details before you create the key."
              : fixedOrganization
                ? `This key uses your permissions in ${fixedOrganization.name}. You'll see the key value once, after you create it.`
                : "Give this key a name so you can identify it later. The key value will be shown only once after creation."}
          </DialogDescription>
        </DialogHeader>

        {!reviewing && (
          <div className="space-y-2">
            <Label htmlFor="api-key-name-input">Name</Label>
            <Input
              ref={focusStepControl}
              id="api-key-name-input"
              autoComplete="off"
              placeholder="e.g. ci-pipeline, local-laptop"
              value={name}
              disabled={isCreating}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canCreate) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
            />
          </div>
        )}

        {!fixedOrganization && (
          <div className="space-y-2">
            <Label htmlFor="api-key-org-select">Organization</Label>
            {orgsLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Loading organizations…
              </div>
            ) : !hasOrgs ? (
              <p className="text-sm text-muted-foreground">
                You don't belong to any organization yet. Create one first to
                mint an API key.
              </p>
            ) : (
              <Select
                value={organizationId}
                onValueChange={setSelectedOrgId}
                disabled={isCreating || singleOrg}
              >
                <SelectTrigger id="api-key-org-select">
                  <SelectValue placeholder="Select an organization" />
                </SelectTrigger>
                <SelectContent>
                  {organizations.map((org) => (
                    <SelectItem key={org._id} value={org._id}>
                      {org.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-muted-foreground">
              The key acts inside this organization. Requests are scoped to its
              projects and servers.
            </p>
            {eligibilityNotice}
          </div>
        )}

        {!reviewing && (
          <div className="space-y-2">
            <Label htmlFor="api-key-expiry-select">Expires after</Label>
            <Select
              value={String(expiresInDays)}
              onValueChange={(value) => setExpiresInDays(Number(value))}
              disabled={isCreating}
            >
              <SelectTrigger id="api-key-expiry-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {API_KEY_EXPIRY_OPTIONS.map((days) => (
                  <SelectItem key={days} value={String(days)}>
                    {formatExpiryOption(days)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              The key stops working after this. Create a new one before then.
            </p>
          </div>
        )}

        {reviewing && reviewScope && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-md border border-border bg-muted/20 p-3 text-sm">
            <dt className="text-muted-foreground">Name</dt>
            <dd className="break-words font-medium">{trimmed}</dd>
            <dt className="text-muted-foreground">Organization</dt>
            <dd className="break-words font-medium">
              {reviewScope.organization.name}
            </dd>
            <dt className="text-muted-foreground">Owner</dt>
            <dd className="break-words font-medium">{reviewScope.owner}</dd>
            <dt className="text-muted-foreground">Expires after</dt>
            <dd className="font-medium">{formatExpiryOption(expiresInDays)}</dd>
          </dl>
        )}
        {fixedOrganization && eligibilityNotice}
        {failure && (
          <ErrorCard
            error={failure.error}
            onRetry={canCreate ? () => void handleSubmit() : undefined}
          />
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={isCreating}
            onClick={() => {
              if (reviewing) {
                setFailure(null);
                setReviewing(false);
              } else {
                onOpenChange(false);
              }
            }}
          >
            {reviewing ? "Back" : "Cancel"}
          </Button>
          {!failure && (
            <Button
              key={reviewing ? "confirm" : "next"}
              ref={reviewing ? focusStepControl : undefined}
              type="button"
              variant={requiresReview ? "contrast" : "default"}
              disabled={!canCreate}
              onClick={() => void handleSubmit()}
            >
              {isCreating ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" aria-hidden />
                  Creating…
                </>
              ) : requiresReview && !reviewing ? (
                "Review key"
              ) : (
                "Create key"
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
