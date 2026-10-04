export const BROWSER_PROVIDER_ID = "browser";

export const browserProvider = {
  id: BROWSER_PROVIDER_ID,
  name: "Secure Browser",
  version: "1.0.0",
  category: "BROWSER",
  capabilities: ["browser.automation"],
} as const;
