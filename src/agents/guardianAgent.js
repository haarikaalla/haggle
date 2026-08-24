import { evaluateMandate } from '../core/mandate.js';
import { emit } from '../events/bus.js';
import { HNP } from '../core/protocol.js';
import { MoneyActions } from '../db/index.js';

/**
 * GuardianAgent — the money control plane.
 *
 * No deal advances to settlement without the Guardian's approval. It evaluates
 * every candidate money action against the user's mandate envelope and emits a
 * fully-explainable verdict (per-rule pass/fail). This is what lets a human
 * safely hand spending authority to an autonomous agent.
 */
export class GuardianAgent {
  constructor(negotiationId, mandate, auditor) {
    this.negotiationId = negotiationId;
    this.mandate = mandate;
    this.auditor = auditor;
  }

  /**
   * Gate a candidate deal.
   * @returns verdict from evaluateMandate (adds .merchant for context)
   */
  gate({ merchant, item, unitPricePaise, quantity, spentSoFarPaise }) {
    const verdict = evaluateMandate(this.mandate, {
      unitPricePaise,
      quantity,
      category: item.category,
      merchantReputation: merchant.reputation,
      spentSoFarPaise,
    });

    const eventType = verdict.approved ? HNP.GUARDIAN_APPROVE : HNP.GUARDIAN_BLOCK;
    this.auditor.record('GuardianAgent', eventType, {
      merchant_id: merchant.id,
      merchant_name: merchant.name,
      unit_price_paise: unitPricePaise,
      quantity,
      approved: verdict.approved,
      violations: verdict.violations,
      reason: verdict.reason,
    });

    // Money-Action Ledger: record the gate decision as an explainable,
    // bounded money action (satisfies the Track 01 bar directly).
    MoneyActions.create({
      negotiation_id: this.negotiationId,
      deal_id: null,
      action: 'gate',
      amount_paise: unitPricePaise * quantity,
      explanation: `Guardian evaluated ${merchant.name}'s offer of ${unitPricePaise * quantity} paise against the user mandate.`,
      bounded_by: verdict.approved ? 'within all mandate bounds' : verdict.violations.join(', '),
      gate_result: verdict.approved ? 'approved' : 'blocked',
      status: verdict.approved ? 'ok' : 'failed',
      attempt: 1,
    });

    emit(this.negotiationId, 'guardian:decision', {
      merchant_id: merchant.id,
      merchant_name: merchant.name,
      approved: verdict.approved,
      unit_price_paise: unitPricePaise,
      reason: verdict.reason,
      checks: verdict.checks,
    });

    return { ...verdict, merchant };
  }
}
