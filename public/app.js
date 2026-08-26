// ── Haggle Negotiation Theater — frontend controller ──────────────────
const socket = io();

const $ = (id) => document.getElementById(id);
const fmtINR = (paise) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(
    (paise || 0) / 100,
  );

const state = {
  negotiationId: null,
  dealId: null,
  startedAt: null,
  merchants: {}, // id -> {el, name, reputation}
  lastProof: null,
};

// ── Connection status ─────────────────────────────────────────────────
socket.on('connect', () => {
  $('conn-pill').textContent = '● connected';
  $('conn-pill').classList.add('ok');
});
socket.on('disconnect', () => {
  $('conn-pill').textContent = '● disconnected';
  $('conn-pill').classList.remove('ok');
});
socket.on('hello', (info) => {
  const pill = $('mode-pill');
  const live = info.settlement_mode === 'razorpay';
  pill.textContent = live ? '💳 settlement: RAZORPAY TEST' : '🧪 settlement: SIMULATED';
  pill.classList.toggle('live-mode', live);
  pill.classList.toggle('sim-mode', !live);
  pill.title = live
    ? 'Real Razorpay test-mode Orders API is wired (keys present).'
    : 'No Razorpay keys — deterministic simulated provider. Add test-mode keys in .env to create real orders.';
});

// ── Launch a negotiation ──────────────────────────────────────────────
$('launch').addEventListener('click', async () => {
  resetUI();
  const body = {
    intent: $('intent').value,
    category: 'electronics',
    keywords: $('keywords').value.split(',').map((s) => s.trim()).filter(Boolean),
    quantity: Number($('qty').value) || 1,
    maxUnitPriceRupees: Number($('maxUnit').value),
    budgetRupees: Number($('budget').value),
    minReputation: Number($('minRep').value),
    injectFailure: $('chaos').checked,
  };
  $('launch').disabled = true;
  $('launch').textContent = '⏳ Agents negotiating…';
  state.startedAt = Date.now();

  try {
    const res = await fetch('/api/intents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'request failed');
    renderMandate(body);
  } catch (err) {
    addFeed('system', '⚠️', 'System', '', `Error: ${err.message}`);
    resetLaunch();
  }
});

// ── Central event stream ──────────────────────────────────────────────
socket.on('haggle', (env) => {
  const { type, payload } = env;
  switch (type) {
    case 'negotiation:started':
      state.negotiationId = payload.negotiation_id;
      $('live-dot').hidden = false;
      $('chain-badge').hidden = false;
      addFeed('system', '🚀', 'BuyerAgent', 'discovery', `Received mandate. Discovering merchants for “${payload.intent?.category || 'product'}”…`);
      break;

    case 'discovery:result':
      upsertMerchant(payload);
      break;

    case 'offer:new':
      renderOffer(payload);
      break;

    case 'guardian:decision':
      renderGuardian(payload);
      break;

    case 'deal:closed':
      renderDealClosed(payload);
      break;

    case 'settlement:update':
      renderSettlement(payload);
      break;

    case 'proof:generated':
      renderProof(payload);
      break;

    case 'reputation:update':
      bumpReputation(payload);
      break;

    case 'audit:append':
      renderAudit(payload);
      break;

    case 'negotiation:completed':
      $('live-dot').hidden = true;
      resetLaunch();
      loadLedger();
      if (payload.status === 'failed')
        addFeed('system', '🛑', 'Haggle', 'closed', `Negotiation ended without a settled deal.`);
      break;
  }
});

// ── Renderers ─────────────────────────────────────────────────────────
function renderMandate(b) {
  $('mandate-card').hidden = false;
  $('mandate-body').innerHTML = `
    max_unit_price : ${fmtINR(b.maxUnitPriceRupees * 100)}<br/>
    budget         : ${fmtINR(b.budgetRupees * 100)}<br/>
    quantity       : ${b.quantity}<br/>
    min_reputation : ${b.minReputation.toFixed(2)}<br/>
    guardian       : <span style="color:var(--accent-2)">ARMED</span>`;
}

function upsertMerchant(p) {
  if (state.merchants[p.merchant_id]) return;
  const el = document.createElement('div');
  el.className = 'mcard';
  el.id = `m-${p.merchant_id}`;
  el.innerHTML = `
    <div class="mname">${escapeHtml(p.merchant_name)} ${p.eligible ? '' : '<span title="below reputation floor">⚠️</span>'}</div>
    <div class="mrep">rep ${Number(p.reputation).toFixed(2)} · ${p.sku}</div>
    <div class="mprice"><span class="cur">—</span> <small>list ${fmtINR(p.list_price_paise)}</small></div>
    <div class="rep-bar"><span style="width:${Math.round(p.reputation * 100)}%"></span></div>`;
  $('merchants').appendChild(el);
  state.merchants[p.merchant_id] = { el, name: p.merchant_name, reputation: p.reputation };
  addFeed('system', '🔎', 'DiscoveryAgent', 'discovery', `Found <b>${escapeHtml(p.merchant_name)}</b> (rep ${Number(p.reputation).toFixed(2)}) — ${escapeHtml(p.title)}`);
}

function renderOffer(p) {
  const clearEmpty = $('feed').querySelector('.empty');
  if (clearEmpty) clearEmpty.remove();

  if (p.from_role === 'buyer') {
    addFeed('buyer', '🧑‍💼', 'BuyerAgent', 'bid', `<span class="round">R${p.round}</span> Bids <span class="price">${fmtINR(p.unit_price_paise)}</span> — ${escapeHtml(p.rationale || '')}`);
  } else {
    const repTag = p.reputation != null ? `<span class="rep-chip" title="merchant reputation">rep ${Number(p.reputation).toFixed(2)}</span> ` : '';
    addFeed('merchant', '🏪', p.merchant_name, 'ask', `<span class="round">R${p.round}</span> ${repTag}Asks <span class="price">${fmtINR(p.unit_price_paise)}</span> — ${escapeHtml(p.rationale || '')}`);
    const m = state.merchants[p.merchant_id];
    if (m) m.el.querySelector('.cur').textContent = fmtINR(p.unit_price_paise);
  }
}

function renderGuardian(p) {
  const empty = $('guardian').querySelector('.empty');
  if (empty) empty.remove();
  const card = document.createElement('div');
  card.className = `gcard ${p.approved ? 'approve' : 'block'}`;
  const checks = (p.checks || [])
    .map((c) => `<span class="chk ${c.ok ? 'pass' : 'fail'}">${c.rule}${c.ok ? '✓' : '✗'}</span>`)
    .join('');
  card.innerHTML = `
    <div class="gh"><span>${p.approved ? '✅ APPROVED' : '⛔ BLOCKED'} · ${escapeHtml(p.merchant_name)}</span><span>${fmtINR(p.unit_price_paise)}</span></div>
    <div class="greason">${escapeHtml(p.reason)}</div>
    <div class="gchecks">${checks}</div>`;
  $('guardian').prepend(card);

  if (!p.approved) {
    const m = state.merchants[p.merchant_id];
    if (m) m.el.classList.add('blocked');
    addFeed('system', '🛡️', 'GuardianAgent', 'block', `Blocked <b>${escapeHtml(p.merchant_name)}</b>’s ${fmtINR(p.unit_price_paise)} offer — ${escapeHtml(p.reason)}`);
  } else {
    addFeed('system', '🛡️', 'GuardianAgent', 'approve', `Approved <b>${escapeHtml(p.merchant_name)}</b> at ${fmtINR(p.unit_price_paise)} — within mandate.`);
  }
}

function renderDealClosed(p) {
  state.dealId = p.deal_id;
  const m = state.merchants[p.merchant_id];
  if (m) m.el.classList.add('winner');
  addFeed('system', '🤝', 'Haggle', 'closed', `Deal closed with <b>${escapeHtml(p.merchant_name)}</b> at <span class="price">${fmtINR(p.unit_price_paise)}</span> × ${p.quantity}. Saved ${fmtINR(p.savings_paise)}.`);

  $('metrics').hidden = false;
  $('m-savings').textContent = fmtINR(p.savings_paise);
  const discount = p.list_total_paise ? Math.round((p.savings_paise / p.list_total_paise) * 100) : 0;
  $('m-discount').textContent = `${discount}%`;
}

function renderSettlement(p) {
  const empty = $('settlement').querySelector('.empty');
  if (empty) empty.remove();
  const labelMap = {
    creating_order: 'Creating order…',
    order_created: `Order created (${p.provider})`,
    attempt_failed: `⚠ Attempt ${p.attempt}/${p.max_attempts} failed — ${p.code}`,
    retrying: `↻ Retrying (attempt ${p.attempt}, backoff ${p.backoff_ms}ms)…`,
    settled: p.recovered ? `✅ Payment settled (recovered after ${p.attempts} attempts)` : 'Payment settled',
    escalated: '🛑 Escalated — stopping rule reached, no funds captured',
    failed: 'Settlement failed',
  };
  const cls =
    p.stage === 'attempt_failed' || p.stage === 'retrying'
      ? 'warn'
      : p.stage === 'escalated' || p.stage === 'failed'
        ? 'bad'
        : 'done';
  const step = document.createElement('div');
  step.className = `settle-step ${cls}`;
  step.innerHTML = `<span class="dot"></span> ${labelMap[p.stage] || p.stage}`;
  $('settlement').appendChild(step);

  if (p.stage === 'attempt_failed') {
    addFeed('system', '💥', 'SettlementAgent', 'failure', `Gateway failure on attempt ${p.attempt}: ${escapeHtml(p.error)}. ${p.transient ? 'Transient — will retry.' : 'Non-retryable.'}`);
  }
  if (p.stage === 'settled' && p.recovered) {
    addFeed('system', '🔁', 'SettlementAgent', 'recovered', `Recovered gracefully and settled after ${p.attempts} attempts. Idempotency key prevented any double-charge.`);
  }
  if (p.stage === 'escalated') {
    addFeed('system', '🛑', 'SettlementAgent', 'escalated', `${escapeHtml(p.note || 'Escalated')} — customer was not charged.`);
  }

  if (p.order_id) {
    const o = document.createElement('div');
    o.className = 'settle-order';
    o.textContent = `${p.order_id}${p.payment_id ? ' · ' + p.payment_id : ''}`;
    $('settlement').appendChild(o);
  }
  if (p.stage === 'settled' && state.startedAt) {
    $('m-rounds').textContent = document.querySelectorAll('.msg.buyer').length;
    $('m-time').textContent = `${((Date.now() - state.startedAt) / 1000).toFixed(1)}s`;
  }
}

async function loadLedger() {
  if (!state.negotiationId) return;
  try {
    const res = await fetch(`/api/money-actions/${state.negotiationId}`);
    const { actions } = await res.json();
    if (!actions || !actions.length) return;
    $('ledger-badge').hidden = false;
    $('ledger').innerHTML = actions
      .map((a) => {
        const cls = a.status === 'ok' ? 'ok' : a.status === 'escalated' || a.status === 'failed' ? 'bad' : 'warn';
        return `<div class="ledger-row ${cls}">
          <div class="lh"><span class="laction">${escapeHtml(a.action)}</span><span class="lamt">${fmtINR(a.amount_paise)}</span></div>
          <div class="lexp">${escapeHtml(a.explanation)}</div>
          <div class="lmeta">bound: ${escapeHtml(a.bounded_by)}${a.gate_result !== 'n/a' ? ' · gate: ' + a.gate_result : ''} · ${a.status}</div>
        </div>`;
      })
      .join('');
  } catch {
    /* ignore */
  }
}

function renderProof(p) {
  state.lastProof = p;
  const a = p.artifact;
  $('proof').innerHTML = `
    <div class="proof-card">
      <div class="proof-row"><span class="k">proof</span><span class="v">${a.proof_id}</span></div>
      <div class="proof-row"><span class="k">total</span><span class="v">${fmtINR(a.deal.total_paise)}</span></div>
      <div class="proof-row"><span class="k">savings</span><span class="v">${fmtINR(a.deal.savings_paise)}</span></div>
      <div class="proof-row"><span class="k">transcript</span><span class="v">${a.negotiation.transcript_sha256.slice(0, 14)}…</span></div>
      <div class="proof-row"><span class="k">signature</span><span class="v">${p.signature.slice(0, 14)}…</span></div>
      <div class="proof-row"><span class="k">audit head</span><span class="v">${p.audit_head_hash.slice(0, 14)}…</span></div>
      <div class="proof-actions">
        <button class="btn-sm" id="verify-btn">🔍 Verify</button>
        <button class="btn-sm" id="explain-btn">💬 Explain</button>
        <button class="btn-sm" id="download-btn">⬇ Download</button>
      </div>
      <div id="verdict-slot"></div>
    </div>`;

  $('verify-btn').addEventListener('click', () => verifyDeal(p.deal_id));
  $('explain-btn').addEventListener('click', () => explainDeal(p.deal_id));
  $('download-btn').addEventListener('click', () => downloadProof(p));
}

function renderAudit(p) {
  const empty = $('audit').querySelector('.empty');
  if (empty) empty.remove();
  const row = document.createElement('div');
  row.className = 'aentry';
  row.innerHTML = `
    <span class="aseq">#${String(p.seq).padStart(2, '0')}</span>
    <span class="aactor">${escapeHtml(p.actor)}</span>
    <span class="atype">${escapeHtml(p.event_type)}</span>
    <span class="ahash">${p.hash.slice(0, 8)}</span>`;
  $('audit').appendChild(row);
  $('audit').scrollTop = $('audit').scrollHeight;
}

function bumpReputation(p) {
  const m = state.merchants[p.merchantId];
  if (!m) return;
  m.reputation = p.reputation;
  const bar = m.el.querySelector('.rep-bar > span');
  if (bar) bar.style.width = `${Math.round(p.reputation * 100)}%`;
  const rep = m.el.querySelector('.mrep');
  if (rep) rep.innerHTML = rep.innerHTML.replace(/rep [0-9.]+/, `rep ${p.reputation.toFixed(2)}`);
}

async function verifyDeal(dealId) {
  const res = await fetch('/api/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dealId }),
  });
  const v = await res.json();
  const ok = v.signature_valid && v.audit_chain_valid && v.audit_head_matches;
  const slot = $('verdict-slot');
  slot.innerHTML = `<div class="verdict ${ok ? 'ok' : 'bad'}">${ok ? '✔ ' : '✗ '}${v.verdict}</div>`;
}

async function explainDeal(dealId) {
  const slot = $('verdict-slot');
  slot.innerHTML = `<div class="explain">Loading narration…</div>`;
  try {
    const res = await fetch(`/api/deals/${dealId}/explain`);
    const x = await res.json();
    const steps = (x.steps || [])
      .map((s) => `<div class="explain-step"><span class="es-stage">${escapeHtml(s.stage)}</span>${escapeHtml(s.text)}</div>`)
      .join('');
    slot.innerHTML = `<div class="explain"><div class="explain-head">${escapeHtml(x.headline || '')}</div>${steps}</div>`;
  } catch (err) {
    slot.innerHTML = `<div class="verdict bad">✗ could not load explanation</div>`;
  }
}

function downloadProof(p) {
  const blob = new Blob([JSON.stringify({ artifact: p.artifact, signature: p.signature, audit_head_hash: p.audit_head_hash }, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${p.proof_id}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// ── Helpers ───────────────────────────────────────────────────────────
function addFeed(kind, avatar, who, role, txt) {
  const empty = $('feed').querySelector('.empty');
  if (empty) empty.remove();
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  el.innerHTML = `
    <div class="avatar">${avatar}</div>
    <div class="body">
      <div class="who">${escapeHtml(who)}<span class="role">${role}</span></div>
      <div class="txt">${txt}</div>
    </div>`;
  $('feed').appendChild(el);
  $('feed').scrollTop = $('feed').scrollHeight;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function resetUI() {
  state.merchants = {};
  state.dealId = null;
  state.lastProof = null;
  $('merchants').innerHTML = '';
  $('feed').innerHTML = '<div class="empty">Merchant agents will appear here once discovery runs…</div>';
  $('guardian').innerHTML = '<div class="empty small">No money action attempted yet.</div>';
  $('settlement').innerHTML = '<div class="empty small">Awaiting a closed deal…</div>';
  $('ledger').innerHTML = '<div class="empty small">Every money action is logged with its reason, bound and gate.</div>';
  $('proof').innerHTML = '<div class="empty small">Generated on settlement.</div>';
  $('audit').innerHTML = '<div class="empty small">Every agent action is notarised here.</div>';
  $('metrics').hidden = true;
}

function resetLaunch() {
  $('launch').disabled = false;
  $('launch').textContent = '▶ Launch Autonomous Negotiation';
}
