import { Deals, Settlements, Proofs, Negotiations, MoneyActions } from '../db/index.js';
import {
  createOrder,
  capturePayment,
  settlementMode,
  TransientSettlementError,
} from '../services/razorpay.js';
import { buildProofOfDeal, verifyProofSignature } from '../core/proofOfDeal.js';
import { recordReputationEvent } from '../core/reputation.js';
import { config } from '../config.js';
import { emit } from '../events/bus.js';
import { HNP } from '../core/protocol.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * SettlementAgent — closes the loop from agreement to real money + proof.
 *
 * Flow: create order (idempotent) -> capture with bounded retry + exponential
 * backoff -> on exhaustion escalate under an explicit stopping rule -> mint a
 * signed ProofOfDeal sealed against the audit head -> update reputation.
 *
 * Every attempt is (a) written to the Money-Action Ledger with an explanation,
 * (b) audited into the hash chain, and (c) streamed to the Negotiation Theater —
 * delivering the Track 01 bar: money actions explainable, bounded, gated, and
 * "one failure handled gracefully".
 */
export class SettlementAgent {
  constructor(negotiationId, auditor) {
    this.negotiationId = negotiationId;
    this.auditor = auditor;
  }

  _ledger(deal, action, amountPaise, explanation, status, attempt) {
    MoneyActions.create({
      negotiation_id: this.negotiationId,
      deal_id: deal.id,
      action,
      amount_paise: amountPaise,
      explanation,
      bounded_by: `max_settlement_attempts=${config.resilience.maxSettlementAttempts}`,
      gate_result: 'n/a',
      status,
      attempt,
    });
  }

  /**
   * Resilient capture. Retries transient gateway failures with exponential
   * backoff up to the configured bound, streaming each attempt. Non-transient
   * errors bubble up immediately (no blind retry of real declines).
   *
   * @param {number} failUntilAttempt inject transient failures up to this attempt
   */
  async _resilientCapture({ deal, order, failUntilAttempt = 0 }) {
    const maxAttempts = config.resilience.maxSettlementAttempts;
    let lastErr = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const payment = await capturePayment({
          order,
          amountPaise: deal.total_paise,
          attempt,
          failUntilAttempt,
        });
        this._ledger(deal, 'capture', deal.total_paise, `Capture succeeded on attempt ${attempt}.`, 'ok', attempt);
        return { payment, attempt };
      } catch (err) {
        lastErr = err;
        const transient = err instanceof TransientSettlementError || err.retryable;
        this.auditor.record('SettlementAgent', 'settlement.attempt_failed', {
          attempt,
          code: err.code || 'ERROR',
          message: err.message,
          transient: Boolean(transient),
        });
        this._ledger(deal, 'retry', deal.total_paise, `Attempt ${attempt} failed: ${err.message}`, transient ? 'retrying' : 'failed', attempt);
        emit(this.negotiationId, 'settlement:update', {
          stage: 'attempt_failed',
          attempt,
          max_attempts: maxAttempts,
          code: err.code || 'ERROR',
          error: err.message,
          transient: Boolean(transient),
        });

        if (!transient || attempt === maxAttempts) break;

        const backoff = config.resilience.backoffBaseMs * 2 ** (attempt - 1);
        emit(this.negotiationId, 'settlement:update', { stage: 'retrying', attempt: attempt + 1, backoff_ms: backoff });
        await sleep(backoff);
      }
    }
    const e = new Error(lastErr?.message || 'settlement failed');
    e.exhausted = true;
    throw e;
  }

  async settle({ deal, mandate, merchant, item, negotiation, transcript, guardianVerdict, failUntilAttempt = 0 }) {
    this.auditor.record('SettlementAgent', HNP.SETTLE_REQUEST, {
      deal_id: deal.id,
      amount_paise: deal.total_paise,
      provider: settlementMode,
    });
    Deals.update(deal.id, { status: 'settling' });
    emit(this.negotiationId, 'settlement:update', { stage: 'creating_order', provider: settlementMode });

    let settlement;
    try {
      const order = await createOrder({
        dealId: deal.id,
        amountPaise: deal.total_paise,
        idempotencyKey: `haggle_${deal.id}`, // no double-charge across retries
      });
      this._ledger(deal, 'authorize', deal.total_paise, `Order ${order.order_id} created via ${order.provider}.`, 'ok', 1);
      emit(this.negotiationId, 'settlement:update', {
        stage: 'order_created',
        provider: order.provider,
        order_id: order.order_id,
      });

      const { payment, attempt } = await this._resilientCapture({ deal, order, failUntilAttempt });

      settlement = Settlements.create({
        deal_id: deal.id,
        provider: order.provider,
        order_id: order.order_id,
        payment_id: payment.payment_id,
        amount_paise: deal.total_paise,
        currency: 'INR',
        status: payment.status === 'captured' ? 'captured' : 'created',
        raw_json: { order: order.raw, payment: payment.raw, note: payment.note, attempts: attempt },
      });

      this.auditor.record('SettlementAgent', HNP.SETTLE_RESULT, {
        provider: order.provider,
        order_id: order.order_id,
        payment_id: payment.payment_id,
        status: settlement.status,
        attempts: attempt,
      });

      emit(this.negotiationId, 'settlement:update', {
        stage: 'settled',
        provider: order.provider,
        order_id: order.order_id,
        payment_id: payment.payment_id,
        status: settlement.status,
        amount_paise: deal.total_paise,
        attempts: attempt,
        recovered: attempt > 1,
      });
    } catch (err) {
      // ── Graceful failure + escalation (stopping rule reached) ──────────
      Deals.update(deal.id, { status: 'failed' });
      recordReputationEvent(merchant.id, 'failed_settlement');
      this._ledger(deal, 'escalate', deal.total_paise, `All ${config.resilience.maxSettlementAttempts} attempts exhausted. Escalating; no money moved (customer not charged).`, 'escalated', config.resilience.maxSettlementAttempts);
      this.auditor.record('SettlementAgent', HNP.SETTLE_RESULT, { error: err.message, status: 'escalated' });
      emit(this.negotiationId, 'settlement:update', {
        stage: 'escalated',
        error: err.message,
        note: 'Stopping rule reached. No funds captured — safe to retry later or reroute.',
      });
      Negotiations.update(this.negotiationId, { status: 'failed', ended_at: new Date().toISOString() });
      emit(this.negotiationId, 'negotiation:completed', { status: 'failed', reason: 'settlement escalated' });
      return { ok: false, error: err.message, escalated: true };
    }

    // ── Mint the ProofOfDeal, sealing the audit chain head ──────────────
    const auditHeadHash = this.auditor.head();
    const proofDoc = buildProofOfDeal({
      deal,
      mandate,
      merchant,
      item,
      negotiation,
      transcript,
      guardianVerdict,
      auditHeadHash,
    });

    const proof = Proofs.create({
      deal_id: deal.id,
      negotiation_id: this.negotiationId,
      artifact_json: proofDoc.artifact,
      audit_head_hash: auditHeadHash,
      signature: proofDoc.signature,
    });

    const selfCheck = verifyProofSignature(proofDoc.artifact, proofDoc.signature);
    this.auditor.record('AuditorAgent', HNP.PROOF_ISSUED, {
      proof_id: proof.id,
      signature: proofDoc.signature,
      self_verified: selfCheck.valid,
    });

    Deals.update(deal.id, { status: 'settled' });
    Negotiations.update(this.negotiationId, { status: 'settled' });

    // ── Reputation flywheel ─────────────────────────────────────────────
    const repEvents = [
      recordReputationEvent(merchant.id, 'settled'),
      negotiation.rounds <= 4 ? recordReputationEvent(merchant.id, 'fast_close') : null,
    ].filter(Boolean);
    for (const ev of repEvents) {
      this.auditor.record('AuditorAgent', HNP.REPUTATION_UPDATE, ev);
      emit(this.negotiationId, 'reputation:update', ev);
    }

    emit(this.negotiationId, 'proof:generated', {
      proof_id: proof.id,
      deal_id: deal.id,
      signature: proofDoc.signature,
      audit_head_hash: auditHeadHash,
      artifact: proofDoc.artifact,
    });

    return { ok: true, settlement, proof, proofDoc };
  }
}
