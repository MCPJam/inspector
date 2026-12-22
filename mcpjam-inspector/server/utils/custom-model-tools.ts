import { withProviderSafeToolNames } from "@mcpjam/sdk";
import type { CustomProviderConfig } from "./chat-helpers.js";
import type { ModelDefinition } from "@/shared/types";

type Naming = Parameters<typeof withProviderSafeToolNames>;
type NamedModel = ReturnType<typeof withProviderSafeToolNames>;
export type PrepareCustomTools = (
  getShown: Naming[1],
  onRenames: Naming[2],
) => NamedModel;

// A direct turn owns discovery and tracing. Only the model builder knows
// which API it will use, sometimes only after authorizing the next attempt.
const preparations = new WeakMap<object, PrepareCustomTools>();

export function registerCustomModel<T extends object>(
  model: T,
  prepare: PrepareCustomTools,
): T {
  preparations.set(model, prepare);
  return model;
}

export function prepareCustomModel(
  model: object,
  getShown: Naming[1],
  onRenames: Naming[2],
): NamedModel | undefined {
  return preparations.get(model)?.(getShown, onRenames);
}

/** Bind to the model after any policy wrappers, so they still run on each call. */
export function customModelWithProtocol<T extends Naming[0]>(
  model: T,
  definition: ModelDefinition,
  providers: CustomProviderConfig[] | undefined,
): T {
  if (definition.provider !== "custom") return model;
  const protocol = providers?.find(
    (p) => p.name === definition.customProviderName,
  )?.protocol;
  return registerCustomModel(model, (shown, renames) =>
    withProviderSafeToolNames(model, shown, renames, {
      provider: "custom",
      protocol,
    }),
  );
}
