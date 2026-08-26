import express from 'express';
import cors from 'cors';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server as SocketServer } from 'socket.io';

import { config } from './config.js';
import { api } from './routes/api.js';
import { bus } from './events/bus.js';
import { store, Merchants } from './db/index.js';
import { seedIfEmpty } from './db/seed.js';
import { settlementMode } from './services/razorpay.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Ensure the marketplace has merchants + catalog on first boot.
seedIfEmpty();

const app = express();
app.use(cors());
// Capture the exact raw request bytes so webhook HMAC verification runs against
// what the sender actually signed (re-serialising the parsed body can reorder
// keys / drop whitespace and break a valid signature).
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  }),
);
app.use('/api', api);

// Serve the Negotiation Theater frontend.
const publicDir = path.resolve(__dirname, '../public');
app.use(express.static(publicDir));
app.get('/', (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));

const server = http.createServer(app);
const io = new SocketServer(server, { cors: { origin: '*' } });

// ── Bridge the internal event bus to Socket.IO ────────────────────────
bus.on('event', (envelope) => {
  io.emit('haggle', envelope);
});

// ── Server-side audit log to stdout ───────────────────────────────────
// Mirrors the money-critical lifecycle to the console so operators (and demo
// captures) can see settlement retries, recoveries and Guardian gating without
// opening the UI. Kept terse and money-focused.
bus.on('event', ({ type, payload }) => {
  if (type === 'guardian:decision') {
    const verb = payload.approved ? 'APPROVE' : 'BLOCK';
    console.log(`[guardian] ${verb} ${payload.merchant_name} @ ${payload.unit_price_paise}p — ${payload.reason}`);
  } else if (type === 'settlement:update') {
    const s = payload.stage;
    if (s === 'order_created') console.log(`[settlement] order created via ${payload.provider}: ${payload.order_id}`);
    else if (s === 'attempt_failed') console.log(`[settlement] attempt ${payload.attempt}/${payload.max_attempts} FAILED (${payload.code}) — ${payload.transient ? 'transient, will retry' : 'non-retryable'}`);
    else if (s === 'retrying') console.log(`[settlement] retry attempt ${payload.attempt} after ${payload.backoff_ms}ms backoff`);
    else if (s === 'settled') console.log(`[settlement] CAPTURED ${payload.order_id}${payload.recovered ? ` (recovered after ${payload.attempts} attempts; idempotency key blocked double-charge)` : ''}`);
    else if (s === 'escalated') console.log(`[settlement] ESCALATED — stopping rule reached, no funds captured`);
  }
});

io.on('connection', (socket) => {
  socket.emit('hello', {
    service: 'haggle',
    settlement_mode: settlementMode,
    merchants: Merchants.all().length,
  });
});

server.listen(config.port, () => {
  console.log('');
  console.log('  ╦ ╦╔═╗╔═╗╔═╗╦  ╔═╗   Trust, Negotiation & Settlement');
  console.log('  ╠═╣╠═╣║ ╦║ ╦║  ║╣    for Agent-to-Agent Commerce');
  console.log('  ╩ ╩╩ ╩╚═╝╚═╝╩═╝╚═╝');
  console.log('');
  console.log(`  ▶ Negotiation Theater : http://localhost:${config.port}`);
  console.log(`  ▶ API                 : http://localhost:${config.port}/api/health`);
  console.log(`  ▶ Settlement mode     : ${settlementMode.toUpperCase()}`);
  console.log(`  ▶ Merchants online    : ${Merchants.all().length}`);
  console.log('');
});

// Flush store on shutdown (best-effort).
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try {
      store._persist();
    } catch {}
    process.exit(0);
  });
}
