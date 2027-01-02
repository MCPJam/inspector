import { PlatformApiClient } from "@mcpjam/sdk/platform";
import { platformPrivacyOptions } from "../../src/platformPrivacy.js";

export default {
  async fetch(request: Request): Promise<Response> {
    const { optedOut, baseUrl } = (await request.json()) as {
      optedOut: boolean;
      baseUrl: string;
    };
    const client = new PlatformApiClient({
      baseUrl,
      getAuth: () => "sk_synthetic",
      rateLimitRetries: 0,
      ...platformPrivacyOptions(optedOut),
    });
    try {
      await client.listProjects({});
      return Response.json({ ok: true });
    } catch (error) {
      const { code, status } = error as { code?: string; status?: number };
      return Response.json({ ok: false, code, status });
    }
  },
};
