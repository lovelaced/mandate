/**
 * Three-way host detection — the one and only place this logic lives.
 * (polkadot-triangle canonical implementation.)
 */
export type HostEnvironment = "desktop-webview" | "web-iframe" | "standalone";

declare global {
  interface Window {
    __HOST_WEBVIEW_MARK__?: boolean;
  }
}

export function detectHostEnvironment(): HostEnvironment {
  if (typeof window === "undefined") return "standalone";
  // Desktop host sets this flag — check FIRST (window.parent === window in Desktop)
  if (window.__HOST_WEBVIEW_MARK__) return "desktop-webview";
  // Web host (dotli) loads the product in an iframe — cross-origin access can throw
  try {
    if (window !== window.top) return "web-iframe";
  } catch {
    return "web-iframe"; // SecurityError → cross-origin iframe → host
  }
  return "standalone";
}

export function isInHost(): boolean {
  return detectHostEnvironment() !== "standalone";
}

/** Tier label rendered in the connect chip (§9.1). */
export function tierLabel(env: HostEnvironment): string {
  switch (env) {
    case "desktop-webview":
      return "in-host · Polkadot Desktop";
    case "web-iframe":
      return "in-host · dotli";
    case "standalone":
      return "standalone · read-only until connect";
  }
}
