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
app.use(express.json({ limit: '1mb' }));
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
