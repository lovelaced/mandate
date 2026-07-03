import { cryptoWaitReady, sr25519Verify } from "@polkadot/util-crypto";
import { Keyring } from "@polkadot/keyring";
import type { KeyringPair } from "@polkadot/keyring/types";
import { fromHex, hashBody, toHex } from "./hash.js";

/** Must resolve before any signing/verification (schnorrkel wasm init). */
export function ready(): Promise<boolean> {
  return cryptoWaitReady();
}

export function devPair(uri: string): KeyringPair {
  const keyring = new Keyring({ type: "sr25519" });
  return keyring.addFromUri(uri);
}

export function pubkeyHex(pair: KeyringPair): `0x${string}` {
  return toHex(pair.publicKey);
}

/**
 * Sign a protocol object per spec §1.3: sr25519 over
 * blake2b256(JCS(body minus sig)). Returns the completed object.
 */
export function signBody<T extends { sig: string }>(
  body: Omit<T, "sig">,
  pair: KeyringPair
): T {
  const msg = fromHex(hashBody(body as unknown as Record<string, unknown>));
  const sig = toHex(pair.sign(msg));
  return { ...(body as object), sig } as unknown as T;
}

/** Verify a protocol object's `sig` against a 32-byte hex public key. */
export function verifyBodySig(
  obj: Record<string, unknown> & { sig?: string },
  pubkey: string
): boolean {
  if (typeof obj.sig !== "string") return false;
  const msg = fromHex(hashBody(obj));
  try {
    return sr25519Verify(msg, fromHex(obj.sig), fromHex(pubkey));
  } catch {
    return false;
  }
}
