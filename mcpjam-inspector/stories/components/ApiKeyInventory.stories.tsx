import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ApiKeyInventory,
  keyLabel,
  ownerLabel,
} from "@/components/settings/api-keys/ApiKeyInventory";
import { RevokeApiKeyDialog } from "@/components/settings/api-keys/RevokeApiKeyDialog";
import type { ApiKey } from "@/lib/apis/web/api-keys";

const organizationNames = new Map([["acme", "Acme"]]);
const examples = [
  ["ci-pipeline", "Alex Rivera", "Lc2D", 90],
  ["nightly-evals", "Sam Lee", "Q7tM", 7],
  ["local-debugger", "Jordan Kim", "V4xN", -7],
] as const;
const fixtures: ApiKey[] = examples.map(([name, owner, suffix, days], index) => ({
  id: `fixture-${index}`,
  name,
  obfuscated_value: `sk_…${suffix}`,
  expires_at: new Date(Date.now() + days * 86_400_000).toISOString(),
  organizationId: "acme",
  owner: {
    id: `owner-${index}`,
    name: owner,
    email: `${owner.split(" ")[0].toLowerCase()}@example.com`,
  },
}));

function Example({ organizationScope }: { organizationScope: boolean }) {
  const [keys, setKeys] = useState(fixtures);
  const [target, setTarget] = useState<ApiKey | null>(null);
  const title = organizationScope ? "Organization keys" : "Your keys";
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <h1 className="text-sm font-medium text-muted-foreground">{title}</h1>
      <p className="text-xs text-muted-foreground">
        Sample keys only. Revoking affects this preview, not your account.
      </p>
      {keys.length ? (
        <ApiKeyInventory
          keys={keys}
          organizationScope={organizationScope}
          organizationNames={organizationNames}
          onRevoke={setTarget}
        />
      ) : (
        <p className="text-sm text-muted-foreground">No API keys.</p>
      )}
      <RevokeApiKeyDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        keyName={target ? keyLabel(target) : ""}
        ownerLabel={organizationScope && target ? ownerLabel(target) : undefined}
        isRevoking={false}
        onConfirm={async () => {
          setKeys((current) => current.filter((key) => key.id !== target?.id));
        }}
      />
    </div>
  );
}

const meta = { title: "Settings/Aligned API key inventory" } satisfies Meta;
export default meta;

export const Organization: StoryObj = {
  render: () => <Example organizationScope />,
};

export const Personal: StoryObj = {
  render: () => <Example organizationScope={false} />,
};
