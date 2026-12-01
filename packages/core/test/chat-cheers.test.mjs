import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cheermoteMap, pickTier, cheerParts, CheermoteCache } from '../src/js/chat-cheers.js';

const img = (n) => ({ dark: { animated: { 1: `a${n}-1`, 2: `a${n}-2` }, static: { 2: `s${n}-2` } } });
const DATA = [
  { prefix: 'Cheer', tiers: [{ min_bits: 100, color: '#9c3ee8', images: img(100) }, { min_bits: 1, color: '#979797', images: img(1) }, { min_bits: 1000, color: '#1db2a5', images: img(1000) }] },
  { prefix: 'Kappa', tiers: [{ min_bits: 1, color: '#fff', images: { light: { static: { 1: 'k1' } } } }] },
  { prefix: '', tiers: [] },
];

test('cheermotes: tiers sorted, the 2x animated image (static as fallback), light when there is no dark', () => {
  const m = cheermoteMap(DATA);
  assert.deepEqual([...m.keys()], ['cheer', 'kappa']);
  assert.deepEqual(m.get('cheer').map((t) => t.min), [1, 100, 1000]);
  assert.equal(m.get('cheer')[1].url, 'a100-2');
  assert.equal(m.get('cheer')[1].urlStatic, 's100-2');
  assert.equal(m.get('kappa')[0].url, 'k1');
  assert.equal(pickTier(m.get('cheer'), 99).min, 1);
  assert.equal(pickTier(m.get('cheer'), 100).min, 100);
  assert.equal(pickTier(m.get('cheer'), 5000).min, 1000);
});

test('cheer words become cheer parts; other words, unknown prefixes and emotes stay', () => {
  const m = cheermoteMap(DATA);
  const emote = { t: 'emote', emote: { name: 'Kappa' }, effects: [], overlays: [] };
  const parts = cheerParts([{ t: 'text', s: 'Cheer100 great stream cheer1 Foo50 ' }, emote, { t: 'text', s: ' Kappa5' }], m);
  assert.deepEqual(parts.map((p) => p.t), ['cheer', 'text', 'cheer', 'text', 'emote', 'text', 'cheer']);
  assert.equal(parts[0].amount, 100);
  assert.equal(parts[0].color, '#9c3ee8');
  assert.equal(parts[0].emote.url, 'a100-2');
  assert.equal(parts[1].s, ' great stream ');
  assert.equal(parts[3].s, ' Foo50 ');
  assert.equal(cheerParts(parts, m, { animated: false })[0].emote.url, 'a100-2', 'already converted parts pass through');
  assert.equal(cheerParts([{ t: 'text', s: 'Cheer100' }], m, { animated: false })[0].emote.url, 's100-2');
  assert.deepEqual(cheerParts([{ t: 'text', s: 'Cheer100' }], null), [{ t: 'text', s: 'Cheer100' }], 'not loaded yet: text');
});

test('the cache asks once per channel and retries after a failure', async () => {
  let calls = 0;
  let fail = true;
  const c = new CheermoteCache(async (path, q) => { calls++; assert.equal(path, '/bits/cheermotes'); assert.equal(q.broadcaster_id, '7'); if (fail) throw new Error('x'); return { data: DATA }; });
  assert.equal((await c.forChannel('7')).size, 0);
  fail = false;
  assert.equal((await c.forChannel('7')).size, 2);
  await c.forChannel('7');
  assert.equal(calls, 2);
});
