import { vi } from "vitest";

export async function directProviderTestMock() {
  const { buildOrgModelFromResolvedConfig } = await import(
    "@mcpjam/sdk/model-factory"
  );
  return {
    prepareDirectProvider: vi.fn(async () => ({
      model: buildOrgModelFromResolvedConfig(),
      providerOptions: undefined,
    })),
  };
}
