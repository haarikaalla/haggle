import crypto from 'node:crypto';
import Razorpay from 'razorpay';
import { config } from '../config.js';

/**
 * Settlement provider abstraction over Razorpay.
 *
 * When RAZORPAY_KEY_ID / _SECRET are present we hit the real TEST-MODE Orders
 * API. When absent we fall back to a deterministic SIMULATED provider so the
 * demo is bulletproof on any laptop / conference wifi. Same interface either way.
 *
 * Supports idempotency keys, deterministic transient-failure injection (for the
 * resilience demo), Razorpay webhook signature verification, and an x402-style
 * payment-requirements descriptor.
 */

let client = null;
if (config.razorpay.enabled) {
  client = new Razorpay({ key_id: config.razorpay.keyId, key_secret: config.razorpay.keySecret });
}

export const settlementMode = config.razorpay.enabled ? 'razorpay' : 'simulated';

/** A transient, retryable settlement error (network/gateway class). */
export class TransientSettlementError extends Error {
  constructor(message, code = 'GATEWAY_TIMEOUT') {
    super(message);
    this.name = 'TransientSettlementError';
    this.code = code;
    this.retryable = true;
  }
}

/** Create a settlement order for a deal (idempotent by dealId). */
export async function createOrder({ dealId, amountPaise, idempotencyKey }) {
  if (client) {
    const order = await client.orders.create(
      {
        amount: amountPaise,
        currency: config.razorpay.currency,
        receipt: `haggle_${dealId.slice(0, 20)}`,
        notes: { source: 'haggle', deal_id: dealId },
      },
      idempotencyKey ? { 'X-Razorpay-Idempotency-Key': idempotencyKey } : undefined,
    );
    return { provider: 'razorpay', order_id: order.id, status: order.status, raw: order };
  }

  // Simulated Razorpay order (shape mirrors the real API response).
  const order_id = `order_SIM${dealId.replace(/-/g, '').slice(0, 14).toUpperCase()}`;
  return {
    provider: 'simulated',
    order_id,
    status: 'created',
    raw: {
      id: order_id,
      entity: 'order',
      amount: amountPaise,
      currency: config.razorpay.currency,
      status: 'created',
      created_at: Math.floor(Date.now() / 1000),
    },
  };
}

/**
 * Capture / confirm payment for a specific attempt.
 *
 * @param {object} opts
 * @param {object} opts.order            order from createOrder
 * @param {number} opts.amountPaise
 * @param {number} opts.attempt          1-based attempt number
 * @param {number} opts.failUntilAttempt inject a transient failure while attempt <= this
 * @throws {TransientSettlementError} on an injected/real transient failure
 */
export async function capturePayment({ order, amountPaise, attempt = 1, failUntilAttempt = 0 }) {
  // Deterministic transient-failure injection powers the resilience demo.
  if (failUntilAttempt && attempt <= failUntilAttempt) {
    throw new TransientSettlementError(
      `Acquiring bank timeout on attempt ${attempt} (order ${order.order_id})`,
      'GATEWAY_TIMEOUT',
    );
  }

  if (client && order.provider === 'razorpay') {
    // In test mode we cannot silently capture without a real payment object,
    // so we surface the order as "authorized" and let the ProofOfDeal reference
    // the live Razorpay order_id. Capture completes via Checkout or webhook.
    return {
      provider: 'razorpay',
      payment_id: null,
      status: 'order_created',
      note: 'Live Razorpay TEST order created. Complete via Checkout / webhook to capture.',
      raw: order.raw,
    };
  }

  const payment_id = `pay_SIM${order.order_id.slice(-12)}`;
  return {
    provider: 'simulated',
    payment_id,
    status: 'captured',
    raw: {
      id: payment_id,
      entity: 'payment',
      amount: amountPaise,
      currency: config.razorpay.currency,
      status: 'captured',
      order_id: order.order_id,
      method: 'agent_settlement',
      captured: true,
      created_at: Math.floor(Date.now() / 1000),
    },
  };
}

/**
 * Verify a Razorpay webhook signature (HMAC-SHA256 over the raw body).
 * https://razorpay.com/docs/webhooks/validate-test/
 */
export function verifyWebhookSignature(rawBody, signature, secret = config.webhookSecret) {
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    return (
      Boolean(signature) &&
      expected.length === signature.length &&
      crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
    );
  } catch {
    return false;
  }
}

/**
 * x402-style payment-requirements descriptor. An AI buyer that hits a resource
 * gated by HTTP 402 receives this machine-readable challenge and knows exactly
 * how to settle. Haggle's nod to the x402 protocol.
 */
export function paymentRequirements({ dealId, amountPaise }) {
  return {
    scheme: 'razorpay',
    network: settlementMode === 'razorpay' ? 'razorpay-test' : 'haggle-sim',
    currency: config.razorpay.currency,
    amount_paise: amountPaise,
    resource: `/api/x402/deals/${dealId}`,
    description: 'Settle a Haggle agent-negotiated deal, then re-request this resource',
    mime_type: 'application/json',
  };
}
