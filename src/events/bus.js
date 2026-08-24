import { EventEmitter } from 'node:events';

/**
 * Global event bus. Agents publish HNP events here; the server bridges them to
 * Socket.IO so the Negotiation Theater streams live. Decoupling agents from the
 * transport keeps the multi-agent core testable and headless-runnable.
 */
class Bus extends EventEmitter {}

export const bus = new Bus();
bus.setMaxListeners(100);

/** Emit a namespaced event AND a firehose 'event' for the live UI. */
export function emit(negotiationId, type, payload) {
  const envelope = { negotiationId, type, payload, ts: new Date().toISOString() };
  bus.emit(type, envelope);
  bus.emit('event', envelope);
  return envelope;
}
