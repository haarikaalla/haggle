import crypto from 'node:crypto';

/**
 * Deterministic canonical JSON — keys sorted recursively — so the same
 * logical object always hashes to the same digest across machines.
 */
export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
}

export function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function hmac(secret, input) {
  return crypto.createHmac('sha256', secret).update(input).digest('hex');
}

export const GENESIS_HASH = '0'.repeat(64);

/**
 * Compute the hash for a new audit entry given the previous hash.
 * hash = sha256(prev_hash + canonical(entry-without-store-metadata))
 * We exclude `hash` (obviously) plus `id`/`created_at`, which the persistence
 * layer stamps AFTER the hash is computed — so verification stays deterministic.
 */
export function chainHash(prevHash, entry) {
  const { hash, id, created_at, ...rest } = entry;
  return sha256(prevHash + canonicalize(rest));
}

/**
 * Verify an ordered audit chain. Returns { valid, brokenAt }.
 * Any mutation of a historical record breaks every subsequent link.
 */
export function verifyChain(entries) {
  let prev = GENESIS_HASH;
  for (const e of entries) {
    if (e.prev_hash !== prev) return { valid: false, brokenAt: e.seq, reason: 'prev_hash mismatch' };
    const expected = chainHash(prev, e);
    if (expected !== e.hash) return { valid: false, brokenAt: e.seq, reason: 'hash mismatch' };
    prev = e.hash;
  }
  return { valid: true, head: prev };
}
