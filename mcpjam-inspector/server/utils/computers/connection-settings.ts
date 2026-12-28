import { z } from "zod";

const setting = z.string().trim().min(1).nullable();
const descriptor = z.object({
  provider: z.literal("e2b"),
  pool: z.string().min(1),
  providerComputerId: z.string().min(1),
  apiKey: setting,
  apiUrl: setting,
  domain: setting,
});

type Settings = Pick<
  z.infer<typeof descriptor>,
  "apiKey" | "apiUrl" | "domain"
>;

// Boot credentials still serve disposable GitHub checks, not Computer attaches.
let checkSettings: Settings | undefined;

export function setCheckSettings(settings?: Settings) {
  checkSettings = settings;
}

function readOperatorSettings():
  | ReturnType<typeof explicitSettings>
  | "invalid"
  | null {
  const apiKey = process.env.E2B_API_KEY?.trim();
  const apiUrl = process.env.E2B_API_URL?.trim();
  const domain = process.env.E2B_DOMAIN?.trim();
  if (!apiKey) return apiUrl || domain ? "invalid" : null;
  try {
    return explicitSettings(apiKey, apiUrl, domain);
  } catch {
    return "invalid";
  }
}

let operatorSettings: ReturnType<typeof readOperatorSettings> | undefined;

export function initOperatorSettings() {
  if (operatorSettings === undefined) operatorSettings = readOperatorSettings();
  return operatorSettings;
}

export function requireValidOperatorSettings() {
  const operator = initOperatorSettings();
  if (operator === "invalid")
    throw new Error("Check the E2B endpoint and set E2B_API_KEY.");
  return operator;
}

export function resetOperatorSettingsForTests() {
  operatorSettings = undefined;
}

export function hasConnectionConfig() {
  // A preflight before bootstrap must not freeze a partially loaded environment.
  const operator =
    operatorSettings === undefined ? readOperatorSettings() : operatorSettings;
  return operator !== "invalid" && Boolean(operator || checkSettings?.apiKey);
}

export function checkSandboxSettings() {
  const apiKey = process.env.E2B_API_KEY?.trim();
  if (
    apiKey ||
    process.env.E2B_API_URL?.trim() ||
    process.env.E2B_DOMAIN?.trim()
  )
    return { apiKey };
  return {
    apiKey: checkSettings?.apiKey ?? undefined,
    apiUrl: checkSettings?.apiUrl ?? undefined,
    domain: checkSettings?.domain ?? undefined,
  };
}

export function connectionSettings(
  value: unknown,
  expected: { providerComputerId: string; pool: string },
) {
  const result = descriptor.safeParse(value);
  if (
    !result.success ||
    result.data.providerComputerId !== expected.providerComputerId ||
    result.data.pool !== expected.pool
  )
    throw new Error("The connection does not match this Computer. Try again.");

  if (result.data.pool === "e2b") {
    const operator = requireValidOperatorSettings();
    if (operator) return operator;
  } else if (!result.data.apiUrl || !result.data.domain) {
    throw new Error("This pool requires an explicit API URL and domain.");
  }
  const { apiKey, apiUrl, domain } = result.data;
  if (!apiKey)
    throw new Error(
      "This Computer has no connection key. Contact your administrator.",
    );
  return explicitSettings(apiKey, apiUrl, domain);
}

// Empty SDK options fall back to process.env, including the API destination.
function explicitSettings(
  apiKey: string,
  url?: string | null,
  base?: string | null,
) {
  const domain = base || "e2b.app";
  const apiUrl = url || `https://api.${domain}`;
  let endpoint: URL;
  try {
    endpoint = new URL(apiUrl);
  } catch {
    throw new Error("Invalid Computer API endpoint.");
  }
  if (
    !["https:", "http:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !/^[a-z0-9.-]+(:[0-9]+)?$/i.test(domain)
  )
    throw new Error("Invalid Computer API endpoint.");
  return { apiKey, apiUrl, domain };
}
