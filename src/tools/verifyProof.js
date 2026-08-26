/**
 * `npm run verify` — independent, offline verification of a ProofOfDeal.
 *
 * Recomputes the audit hash-chain and the HMAC signature of the most recent
 * proof, then demonstrates tamper-evidence by mutating a historical record and
 * re-verifying (the chain visibly breaks). If the store holds no proof yet
 * (e.g. right after `npm run benchmark`, which resets the store), it runs one
 * real negotiation headlessly first so the command is always self-contained.
 */
import { store, Mandates } from '../db/index.js';
import { verifyChain } from '../core/hashchain.js';
import { verifyProofSignature } from '../core/proofOfDeal.js';
import { seedIfEmpty } from '../db/seed.js';
import { runNegotiation } from '../agents/negotiationEngine.js';
import { toPaise } from '../core/money.js';
import { config } from '../config.js';

async function ensureProof() {
  if (store.all('proofs').length) return;
  console.log('No proof in the store yet — running one negotiation headlessly…\n');
  config.negotiation.roundDelayMs = 0;
  seedIfEmpty();
  const mandate = Mandates.create({
    user_ref: 'verify',
    intent: 'verify ProofOfDeal',
    category: 'electronics',
    max_unit_price_paise: toPaise(7500),
    budget_paise: toPaise(8000),
    max_quantity: 1,
    min_reputation: 0.6,
    velocity_cap_paise: toPaise(24000),
    velocity_window_sec: 3600,
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
  });
  await runNegotiation({
    mandate,
    intent: {
      category: 'electronics',
      keywords: ['headphones', 'wireless', 'anc'],
      maxUnitPricePaise: mandate.max_unit_price_paise,
      minReputation: mandate.min_reputation,
    },
    quantity: 1,
    injectFailure: true, // also exercises the retry/recovery path
  });
}

async function main() {
  await ensureProof();

  const proofs = store.all('proofs');
  if (!proofs.length) {
    console.log('Still no proof (negotiation did not settle). Try `npm start` and launch a negotiation.');
    process.exit(1);
  }

  const proof = proofs[proofs.length - 1];
  const entries = store
    .all('audit_log')
    .filter((a) => a.negotiation_id === proof.negotiation_id)
    .sort((a, b) => a.seq - b.seq);

  const chain = verifyChain(entries);
  const sig = verifyProofSignature(proof.artifact_json, proof.signature);
  const headSealed = chain.valid && entries.some((e) => e.hash === proof.audit_head_hash);
  const authentic = sig.valid && chain.valid && headSealed;

  console.log('── ProofOfDeal verification ─────────────────────────────');
  console.log('proof_id           :', proof.id);
  console.log('audit_entries      :', entries.length);
  console.log('signature_valid    :', sig.valid);
  console.log('audit_chain_valid  :', chain.valid);
  console.log('audit_head_sealed  :', headSealed);
  console.log('verdict            :', authentic ? 'AUTHENTIC (verified)' : 'TAMPERED (verification failed)');

  // Prove tamper-evidence: mutate one historical entry and re-verify.
  if (entries.length > 2) {
    const idx = 1;
    const tampered = entries.map((e, i) =>
      i === idx ? { ...e, payload_json: { ...e.payload_json, tampered: true } } : e,
    );
    const after = verifyChain(tampered);
    console.log(`\n── Tamper test (mutate audit entry #${idx + 1}) ─────────────────`);
    console.log('original entry     :', entries[idx].actor, entries[idx].event_type, `(seq ${entries[idx].seq})`);
    console.log('chain_valid_after  :', after.valid, '->', after.reason || 'ok', `(broke at seq ${after.brokenAt})`);
    console.log(
      'result             :',
      after.valid ? 'FAIL — tamper went undetected' : 'PASS — tamper detected, chain broken as expected',
    );
  }
  console.log('');
  process.exit(authentic ? 0 : 1);
}

main();
