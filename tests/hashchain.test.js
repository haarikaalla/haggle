import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainHash, verifyChain, GENESIS_HASH, canonicalize } from '../src/core/hashchain.js';

/** Build a valid chain of N entries the same way AuditorAgent does. */
function buildChain(payloads) {
  const entries = [];
  let prev = GENESIS_HASH;
  payloads.forEach((payload, i) => {
    const base = { seq: i + 1, negotiation_id: 'n1', actor: 'Test', event_type: 'e', payload_json: payload, prev_hash: prev };
    const hash = chainHash(prev, base);
    entries.push({ ...base, hash });
    prev = hash;
  });
  return entries;
}

test('canonicalize is stable regardless of key order', () => {
  assert.equal(canonicalize({ a: 1, b: 2 }), canonicalize({ b: 2, a: 1 }));
});

test('a well-formed chain verifies', () => {
  const chain = buildChain([{ x: 1 }, { y: 2 }, { z: 3 }]);
  const res = verifyChain(chain);
  assert.equal(res.valid, true);
});

test('mutating a historical entry breaks the chain', () => {
  const chain = buildChain([{ x: 1 }, { y: 2 }, { z: 3 }]);
  chain[1].payload_json = { y: 999 }; // tamper
  const res = verifyChain(chain);
  assert.equal(res.valid, false);
  assert.equal(res.brokenAt, 2);
});

test('reordering entries breaks the chain', () => {
  const chain = buildChain([{ x: 1 }, { y: 2 }, { z: 3 }]);
  const swapped = [chain[0], chain[2], chain[1]];
  const res = verifyChain(swapped);
  assert.equal(res.valid, false);
});
