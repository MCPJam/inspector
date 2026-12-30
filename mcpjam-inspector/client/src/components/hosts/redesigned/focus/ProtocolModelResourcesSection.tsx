import type { ReactNode } from "react";
import { Switch } from "@mcpjam/design-system/switch";
import type { HostConfigMcpProfileV1 } from "@/lib/client-config-v2";
import {
  modelResourcesPolicyFromMcpProfile,
  type ModelResourcesPolicy,
} from "@/shared/mcp-resource-tools";

const code = (text: string) => <code className="text-[10px]">{text}</code>;

const ROWS: ReadonlyArray<{
  label: string;
  description: ReactNode;
  isOn: (policy: ModelResourcesPolicy) => boolean;
  turn: (on: boolean) => Partial<ModelResourcesPolicy>;
}> = [
  {
    label: "Lists resources",
    description: <>Lets the model call {code("resources/list")}.</>,
    isOn: (policy) => policy.list,
    turn: (list) => ({ list }),
  },
  {
    label: "Lists UI resources",
    description: (
      <>Lets the model see {code("ui://")} resources in list results.</>
    ),
    isOn: (policy) => !policy.omitUiFromLists,
    turn: (on) => ({ omitUiFromLists: !on }),
  },
  {
    label: "Lists resource templates",
    description: <>Lets the model call {code("resources/templates/list")}.</>,
    isOn: (policy) => policy.templates,
    turn: (templates) => ({ templates }),
  },
  {
    label: "Reads resources",
    description: <>Lets the model call {code("resources/read")}.</>,
    isOn: (policy) => policy.read,
    turn: (read) => ({ read }),
  },
];

/** The Protocol tab's "Model access to resources" block: four switches. */
export function ProtocolModelResourcesSection({
  profile,
  onChange,
  readOnly,
}: {
  profile: HostConfigMcpProfileV1 | undefined;
  onChange: (next: ModelResourcesPolicy) => void;
  readOnly: boolean;
}) {
  // What the Playground applies, so an unset client shows its real behavior.
  const policy = modelResourcesPolicyFromMcpProfile(profile);
  return (
    <div className="mt-2.5 border-t border-border/50 pt-2.5">
      <div className="min-w-0">
        <span className="text-[12px] font-medium">
          Model access to resources
        </span>
        <p className="text-[11px] leading-snug text-muted-foreground">
          Applies to Playground chats.
        </p>
      </div>
      <div className="mt-2 flex flex-col divide-y divide-border/50 rounded-md border border-border/50">
        {ROWS.map(({ label, description, isOn, turn }) => (
          <div
            key={label}
            className="flex items-center justify-between gap-3 px-3 py-2"
          >
            <div className="min-w-0">
              <span className="text-[12px]">{label}</span>
              <p className="text-[11px] leading-snug text-muted-foreground">
                {description}
              </p>
            </div>
            <Switch
              checked={isOn(policy)}
              // Every leaf is written: once the setting exists, a missing
              // operation reads as off.
              onCheckedChange={(on) => onChange({ ...policy, ...turn(on) })}
              disabled={readOnly}
              aria-label={label}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
