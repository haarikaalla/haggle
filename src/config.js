import 'dotenv/config';

/**
 * Central configuration for Haggle.
 * Everything degrades gracefully: no Razorpay keys => SIMULATED settlement,
 * no LLM keys => deterministic negotiation brain.
 */
export const config = {
  port: Number(process.env.PORT) || 4000,

  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    get enabled() {
      return Boolean(this.keyId && this.keySecret);
    },
    currency: 'INR',
  },

  llm: {
    baseUrl: process.env.LLM_BASE_URL || '',
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
    get enabled() {
      return Boolean(this.baseUrl && this.apiKey);
    },
  },

  // Secret for HMAC signing of ProofOfDeal + audit hash-chain seal.
  signingSecret: process.env.HAGGLE_SIGNING_SECRET || 'haggle-dev-signing-secret',

  // Secret Razorpay uses to sign webhooks (Dashboard -> Settings -> Webhooks).
  webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || 'haggle-dev-webhook-secret',

  negotiation: {
    maxRounds: 8,
    roundDelayMs: 750, // pacing so the live "Negotiation Theater" is watchable
  },

  // Settlement resilience — powers the "one failure handled gracefully" bar.
  resilience: {
    maxSettlementAttempts: 3, // total capture attempts before escalation
    backoffBaseMs: 500, // exponential backoff base between retries
    escalate: true, // reroute/refund-safe stop after exhausting retries
  },
};
