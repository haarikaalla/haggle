import { config } from '../config.js';
import { canonicalize, hmac, sha256 } from './hashchain.js';

/**
 * ProofOfDeal — Haggle's signature artifact.
 *
 * A portable, self-verifying receipt that proves a deal was:
 *   • reached by autonomous agents through a real negotiation transcript,
 *   • authorised within a specific spending mandate,
 *   • approved by the Guardian, and
 *   • sealed against a tamper-evident audit chain.
 *
 * Anyone holding the signing secret (or a future public key) can verify the
 * artifact offline. This is the trust primitive for agent-to-agent commerce:
 * the machine equivalent of a signed contract + notarised receipt.
 */

const PROOF_VERSION = 'haggle.proof/1.0';

export function buildProofOfDeal({ deal, mandate, merchant, item, negotiation, transcript, guardianVerdict, auditHeadHash }) {
  const transcriptHash = sha256(canonicalize(transcript));

  const artifact = {
    version: PROOF_VERSION,
    proof_id: `pod_${deal.id.slice(0, 12)}`,
    issued_at: new Date().toISOString(),
    protocol: 'Haggle Negotiation Protocol (HNP) — AP2/ACP/x402 aligned',

    deal: {
      id: deal.id,
      item: { sku: item.sku, title: item.title, category: item.category },
      unit_price_paise: deal.unit_price_paise,
      quantity: deal.quantity,
      total_paise: deal.total_paise,
      list_total_paise: deal.list_total_paise,
      savings_paise: deal.savings_paise,
      currency: config.razorpay.currency,
    },

    parties: {
      buyer_agent: { role: 'buyer', mandate_id: mandate.id, user_ref: mandate.user_ref },
      merchant_agent: { role: 'merchant', id: merchant.id, name: merchant.name, reputation: merchant.reputation },
    },

    mandate_envelope: {
      max_unit_price_paise: mandate.max_unit_price_paise,
      budget_paise: mandate.budget_paise,
      max_quantity: mandate.max_quantity,
      min_reputation: mandate.min_reputation,
      expires_at: mandate.expires_at,
    },

    negotiation: {
      id: negotiation.id,
      rounds: negotiation.rounds,
      offers_exchanged: transcript.length,
      transcript_sha256: transcriptHash,
    },

    guardian: {
      approved: guardianVerdict.approved,
      checks: guardianVerdict.checks,
    },

    audit: {
      head_hash: auditHeadHash,
      note: 'Seals the tamper-evident audit chain at time of deal close.',
    },
  };

  const canonical = canonicalize(artifact);
  const signature = hmac(config.signingSecret, canonical);

  return {
    artifact,
    signature,
    signature_alg: 'HMAC-SHA256',
    audit_head_hash: auditHeadHash,
  };
}

/** Recompute the signature and confirm it matches — offline verification. */
export function verifyProofSignature(artifact, signature) {
  const expected = hmac(config.signingSecret, canonicalize(artifact));
  return {
    valid: expected === signature,
    expected,
  };
}
