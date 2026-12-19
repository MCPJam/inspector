import { useMemo } from "react";
import { useHostCatalog } from "@/lib/host-compat/use-host-catalog";
import { hostConfigField } from "@/lib/host-config-field-schema";
import { buildPresetCompareEntries } from "../../comparison/host-compare-presets";
import { caniuseFieldHasPresetData } from "../../comparison/caniuse-capability-catalog";

/**
 * Whether any catalog client other than MCPJam has a value for this field.
 * Settings for capabilities MCPJam supports by default stay hidden until a
 * real client has been measured: before that, the switch would only ever
 * repeat MCPJam's own default.
 */
export function useCatalogFieldHasData(fieldId: string): boolean {
  const { catalog } = useHostCatalog();
  return useMemo(() => {
    if (!catalog) return false;
    const { subjects } = buildPresetCompareEntries(catalog);
    const others = Object.fromEntries(
      Object.entries(subjects).filter(
        ([, subject]) => subject.hostStyle !== "mcpjam",
      ),
    );
    return caniuseFieldHasPresetData(hostConfigField(fieldId), others);
  }, [catalog, fieldId]);
}
