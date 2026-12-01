// Cheers: "Cheer100" in a message with bits becomes Twitch's cheermote image for that tier plus the amount in the
// tier's colour. Cheermotes come from Helix /bits/cheermotes (the channel's own plus the global ones), cached per
// channel for the session. The parts functions are pure (unit-tested).

/** Helix cheermotes → Map(lowercased prefix → tiers sorted by min_bits, each { min, color, url, urlStatic }). */
export function cheermoteMap(data) {
  const map = new Map();
  for (const c of data || []) {
    if (!c || !c.prefix || !Array.isArray(c.tiers)) continue;
    const tiers = c.tiers.filter(Boolean).map((t) => {
      const img = (t.images && (t.images.dark || t.images.light)) || {};
      const pick = (kind) => { const set = img[kind] || {}; return set['2'] || set['1.5'] || set['1'] || set['3'] || set['4'] || ''; };
      return { min: Number(t.min_bits) || 1, color: t.color || '', url: pick('animated') || pick('static'), urlStatic: pick('static') || pick('animated') };
    }).filter((t) => t.url).sort((a, b) => a.min - b.min);
    if (tiers.length) map.set(String(c.prefix).toLowerCase(), tiers);
  }
  return map;
}

/** The tier for an amount: the highest one whose minimum it reaches. */
export function pickTier(tiers, n) {
  let best = tiers[0];
  for (const t of tiers) if (n >= t.min) best = t;
  return best;
}

/**
 * Splits text parts on cheer words ("Cheer100", "Kappa50"…) known to `cheers`; each becomes
 * { t: 'cheer', emote: { provider: 'cheer', name, url }, amount, color }. Other parts pass through.
 */
export function cheerParts(parts, cheers, { animated = true } = {}) {
  if (!cheers || !cheers.size) return parts;
  const out = [];
  const pushText = (s) => { if (!s) return; const prev = out[out.length - 1]; if (prev && prev.t === 'text') prev.s += s; else out.push({ t: 'text', s }); };
  for (const p of parts) {
    if (p.t !== 'text') { out.push(p); continue; }
    for (const piece of p.s.split(/(\s+)/)) {
      const m = /^([A-Za-z][A-Za-z0-9]*?)(\d+)$/.exec(piece);
      const tiers = m && cheers.get(m[1].toLowerCase());
      const amount = m ? Number(m[2]) : 0;
      if (!tiers || !(amount > 0)) { pushText(piece); continue; }
      const tier = pickTier(tiers, amount);
      out.push({ t: 'cheer', emote: { provider: 'cheer', name: piece, url: animated ? tier.url : tier.urlStatic }, amount, color: tier.color });
    }
  }
  return out;
}

/** Cheermotes per channel (Helix /bits/cheermotes), one request per channel per session. */
export class CheermoteCache {
  constructor(helixFn) { this.helix = helixFn; this.channels = new Map(); }

  /** Resolves a Map (empty on failure; a failure is retried next time). */
  forChannel(id) {
    const key = String(id || '');
    if (!this.channels.has(key)) {
      this.channels.set(key, this.helix('/bits/cheermotes', key ? { broadcaster_id: key } : {}).then((r) => cheermoteMap(r && r.data))
        .catch(() => { this.channels.delete(key); return new Map(); }));
    }
    return this.channels.get(key);
  }
}
