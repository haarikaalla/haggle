import { config } from '../config.js';

/**
 * Optional LLM adapter for natural-language agent rationales.
 *
 * Haggle's negotiation MATH is deterministic (see negotiationEngine.js) — that
 * keeps every money action explainable and reproducible. The LLM only decorates
 * moves with human-readable reasoning. If no LLM is configured we synthesise a
 * crisp templated rationale, so the product is 100% functional offline.
 */

export async function rationale({ role, merchantName, round, priceRupees, prevRupees, targetRupees, mood }) {
  if (config.llm.enabled) {
    try {
      return await callLLM({ role, merchantName, round, priceRupees, prevRupees, targetRupees, mood });
    } catch (err) {
      // Never let the LLM break a deal — fall back silently.
      console.warn('[llm] fallback:', err.message);
    }
  }
  return templated({ role, merchantName, round, priceRupees, prevRupees, mood });
}

function templated({ role, merchantName, round, priceRupees, prevRupees, mood }) {
  const moved = prevRupees != null ? Math.abs(priceRupees - prevRupees) : 0;
  if (role === 'buyer') {
    if (round === 0) return `Opening at ₹${priceRupees}. Anchoring low to test the room.`;
    return `Conceding ₹${moved} to ₹${priceRupees}. Still under my mandate cap — pushing for value.`;
  }
  const tone =
    mood === 'firm'
      ? `Holding margin; ₹${priceRupees} is close to my floor.`
      : `Meeting you partway at ₹${priceRupees} to win the order.`;
  return `${merchantName}: ${tone}`;
}

async function callLLM({ role, merchantName, round, priceRupees, prevRupees, targetRupees, mood }) {
  const prompt = `You are the ${role} agent${role === 'merchant' ? ` for ${merchantName}` : ''} in an autonomous B2A negotiation.
Round ${round}. Your current price is ₹${priceRupees} (previous ₹${prevRupees ?? 'n/a'}, target ₹${targetRupees ?? 'n/a'}), mood: ${mood}.
In ONE short sentence (<=18 words), state your negotiation rationale. No preamble.`;

  const res = await fetch(`${config.llm.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.llm.apiKey}`,
    },
    body: JSON.stringify({
      model: config.llm.model,
      temperature: 0.7,
      max_tokens: 40,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || templated({ role, merchantName, round, priceRupees, prevRupees, mood });
}
