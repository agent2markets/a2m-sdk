import { canonicalDecisionBytes } from './canonical.js';
import type { Decision, PublicKey, SignedDecision } from './types.js';

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is unavailable in this runtime');
  }
  return subtle;
}

function isUnsupportedAlgorithmError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'NotSupportedError' || /Ed25519/i.test(err.message);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0) return null;
  if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Signs a complete A2M v2 Decision payload using Web Crypto Ed25519.
 * Callers must populate `schema_version` and `key_id` before signing; this function
 * never mutates the payload or invents identifiers.
 */
export async function signDecision(decision: Decision, privateKey: CryptoKey): Promise<SignedDecision> {
  const subtle = getSubtleCrypto();
  const payload = canonicalDecisionBytes(decision);
  let sigBuf: ArrayBuffer;
  try {
    sigBuf = await subtle.sign('Ed25519', privateKey, payload as BufferSource);
  } catch (err) {
    if (isUnsupportedAlgorithmError(err)) {
      throw new Error(`Runtime Web Crypto does not support Ed25519 signing: ${(err as Error).message}`);
    }
    throw err;
  }
  return {
    decision,
    signature: bytesToHex(new Uint8Array(sigBuf)),
  };
}

/**
 * Verifies an Ed25519 SignedDecision offline against caller-trusted public keys.
 * Historical (expired) decisions remain verifiable; execution liveness (`expires_at`)
 * is checked separately by the execution boundary.
 */
export async function verifyDecision(
  signed: SignedDecision,
  trustedKeys: readonly PublicKey[]
): Promise<boolean> {
  if (!signed || typeof signed !== 'object' || !signed.decision || typeof signed.signature !== 'string') {
    return false;
  }
  const keyId = signed.decision.key_id;
  if (!keyId || !signed.signature) return false;

  const matched = trustedKeys.find((k) => k.key_id === keyId && k.algorithm === 'Ed25519');
  if (!matched) return false;

  const pubBytes = hexToBytes(matched.public_key);
  if (!pubBytes || pubBytes.length !== 32) return false;

  const sigBytes = hexToBytes(signed.signature);
  if (!sigBytes || sigBytes.length !== 64) return false;

  let payload: Uint8Array;
  try {
    payload = canonicalDecisionBytes(signed.decision);
  } catch {
    return false;
  }

  const subtle = getSubtleCrypto();
  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await subtle.importKey('raw', pubBytes, 'Ed25519', false, ['verify']);
  } catch (err) {
    if (isUnsupportedAlgorithmError(err)) {
      throw new Error(`Runtime Web Crypto does not support Ed25519 verification: ${(err as Error).message}`);
    }
    return false;
  }

  try {
    return await subtle.verify('Ed25519', cryptoKey, sigBytes, payload as BufferSource);
  } catch (err) {
    if (isUnsupportedAlgorithmError(err)) {
      throw new Error(`Runtime Web Crypto does not support Ed25519 verification: ${(err as Error).message}`);
    }
    return false;
  }
}
