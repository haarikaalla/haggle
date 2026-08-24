/**
 * `npm run verify` — independent, offline verification of the most recent
 * ProofOfDeal. Recomputes the audit hash-chain and the HMAC signature, then
 * demonstrates tamper-evidence by mutating a historical record in memory.
 */
import { store } from '../db/index.js';
import { verifyChain } from '../core/hashchain.js';
import { verifyProofSignature } from '../core/proofOfDeal.js';

const proofs = store.all('proofs');
if (!proofs.length) {
  console.log('No proofs yet. Run a negotiation first (start the server and create an intent).');
  process.exit(0);
}

const proof = proofs[proofs.length - 1];
const entries = store
  .all('audit_log')
  .filter((a) => a.negotiation_id === proof.negotiation_id)
  .sort((a, b) => a.seq - b.seq);

const chain = verifyChain(entries);
const sig = verifyProofSignature(proof.artifact_json, proof.signature);
const headSealed = chain.valid && entries.some((e) => e.hash === proof.audit_head_hash);

console.log('\n── ProofOfDeal verification ─────────────────────────────');
console.log('proof_id           :', proof.id);
console.log('signature_valid    :', sig.valid);
console.log('audit_chain_valid  :', chain.valid);
console.log('audit_head_sealed  :', headSealed);
console.log(
  'verdict            :',
  sig.valid && chain.valid && headSealed
    ? 'AUTHENTIC (verified)'
    : 'TAMPERED (verification failed)',
);

// Prove tamper-evidence: mutate one historical entry and re-verify.
if (entries.length > 2) {
  const tampered = entries.map((e, i) =>
    i === 1 ? { ...e, payload_json: { ...e.payload_json, tampered: true } } : e,
  );
  const after = verifyChain(tampered);
  console.log('\n── Tamper test (mutate audit entry #2) ──────────────────');
  console.log('chain_valid_after  :', after.valid, '->', after.reason || 'ok', `(broke at seq ${after.brokenAt})`);
}
console.log('');
