import { AuditLog } from '../db/index.js';
import { chainHash, GENESIS_HASH } from '../core/hashchain.js';
import { emit } from '../events/bus.js';
import { HNP } from '../core/protocol.js';

/**
 * AuditorAgent — the notary of the swarm.
 *
 * Appends a tamper-evident, hash-chained record of EVERY event to the ledger.
 * Each entry's hash covers the previous hash, so altering any historical record
 * invalidates the entire downstream chain. Nothing an agent does is off the books.
 */
export class AuditorAgent {
  constructor(negotiationId) {
    this.negotiationId = negotiationId;
  }

  _headHash() {
    const entries = AuditLog.byNegotiation(this.negotiationId);
    return entries.length ? entries[entries.length - 1].hash : GENESIS_HASH;
  }

  /** Append an event to the immutable chain and stream it to the UI. */
  record(actor, eventType, payload) {
    const prev_hash = this._headHash();
    const seq = AuditLog.nextSeq();
    const base = {
      seq,
      negotiation_id: this.negotiationId,
      actor,
      event_type: eventType,
      payload_json: payload,
      prev_hash,
    };
    const hash = chainHash(prev_hash, base);
    const entry = AuditLog.append({ ...base, hash });

    emit(this.negotiationId, HNP.PROOF_ISSUED === eventType ? eventType : 'audit:append', {
      seq: entry.seq,
      actor,
      event_type: eventType,
      hash: entry.hash,
      prev_hash,
      payload,
    });
    return entry;
  }

  head() {
    return this._headHash();
  }
}
