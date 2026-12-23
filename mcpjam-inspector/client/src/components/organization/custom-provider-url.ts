export const HTTPS_BASE_URL_HINT =
  "Use an HTTPS URL, such as https://api.example.com/v1.";

export function validateCustomProviderBaseUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return HTTPS_BASE_URL_HINT;
    }
    return null;
  } catch {
    return HTTPS_BASE_URL_HINT;
  }
}
