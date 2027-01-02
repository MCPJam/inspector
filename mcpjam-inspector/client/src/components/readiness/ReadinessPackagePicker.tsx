import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import type {
  PluginSummary,
  PluginVersionSummary,
} from "@/lib/plugins/plugin-api-types";
import { dayOf } from "./AnswerOrigin";

export function PackagePicker({
  plugins,
  pluginId,
  versions,
  selected,
  disabled,
  onPackage,
  onVersion,
}: {
  plugins?: PluginSummary[];
  pluginId?: string;
  versions: PluginVersionSummary[];
  selected: string;
  disabled: boolean;
  onPackage: (id: string) => void;
  onVersion: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={pluginId ?? ""}
        disabled={disabled || !plugins?.length}
        onValueChange={onPackage}
      >
        <SelectTrigger aria-label="Saved package" className="w-48">
          <SelectValue
            placeholder={plugins ? "Select saved package" : "Loading packages…"}
          />
        </SelectTrigger>
        <SelectContent>
          {plugins?.map((item) => (
            <SelectItem key={item.pluginId} value={item.pluginId}>
              {item.displayName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={selected}
        disabled={disabled || versions.length === 0}
        onValueChange={onVersion}
      >
        <SelectTrigger aria-label="Package version" className="w-40">
          <SelectValue placeholder="Select version" />
        </SelectTrigger>
        <SelectContent>
          {versions.map((version) => (
            <SelectItem
              key={version.pluginVersionId}
              value={version.pluginVersionId}
            >
              {version.declaredVersion ?? dayOf(version.createdAt)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {plugins?.length === 0 && (
        <p className="text-xs text-muted-foreground">
          Save a package in Agent Plugins to run ChatGPT checks.
        </p>
      )}
    </div>
  );
}
