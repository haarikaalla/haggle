/**
 * Haggle Negotiation Protocol (HNP) — message type definitions.
 *
 * HNP is a thin, auditable envelope over the emerging agent-commerce stack:
 *   • AP2  (Agent Payments Protocol) — mandate-scoped delegated authority
 *   • ACP  (Agentic Commerce Protocol) — agent-readable catalog + checkout
 *   • x402 (HTTP 402 payments)         — machine-native settlement trigger
 *   • UAP  (NPCI Unified Agent stack)   — India rails alignment
 *
 * Every message that crosses an agent boundary is one of these types, is
 * appended to the hash-chained audit log, and (for money actions) must pass
 * the GuardianAgent before it can advance the deal.
 */

export const HNP = {
  // Discovery
  DISCOVER_REQUEST: 'hnp.discover.request',
  DISCOVER_RESULT: 'hnp.discover.result',

  // Negotiation
  OFFER: 'hnp.negotiate.offer', // buyer -> merchant
  COUNTER: 'hnp.negotiate.counter', // merchant -> buyer
  ACCEPT_INTENT: 'hnp.negotiate.accept_intent', // buyer signals it wants to accept

  // Guardian gating (money action control plane)
  GUARDIAN_APPROVE: 'hnp.guardian.approve',
  GUARDIAN_BLOCK: 'hnp.guardian.block',

  // Settlement (x402-style trigger)
  DEAL_CLOSED: 'hnp.deal.closed',
  SETTLE_REQUEST: 'hnp.settle.request',
  SETTLE_RESULT: 'hnp.settle.result',

  // Trust
  PROOF_ISSUED: 'hnp.proof.issued',
  REPUTATION_UPDATE: 'hnp.reputation.update',
};

/** Standardised HNP envelope factory. */
export function hnpMessage(type, from, body) {
  return {
    hnp_version: '1.0',
    type,
    from,
    ts: new Date().toISOString(),
    body,
  };
}
