/**
 * Where the studio runs: inside the Polkadot app as a mini app, or in a plain
 * browser. The product SDK's check is the one the host itself honours (it
 * looks for the transport the app injects), so it is the only check used.
 */
import { isInsideContainerSync } from "@parity/product-sdk-host";

export type HostEnvironment = "app" | "standalone";

export function detectHostEnvironment(): HostEnvironment {
  try {
    return isInsideContainerSync() ? "app" : "standalone";
  } catch {
    return "standalone";
  }
}

export function isInHost(): boolean {
  return detectHostEnvironment() === "app";
}

/** Shown in the masthead. */
export function tierLabel(env: HostEnvironment): string {
  return env === "app" ? "in the Polkadot app" : "in a browser";
}
