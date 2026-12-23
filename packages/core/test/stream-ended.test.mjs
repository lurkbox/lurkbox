import test from 'node:test';
import assert from 'node:assert/strict';
import { endedSuggestions, LAST_BROADCAST_MS } from '../src/shared/stream-ended.js';

const s = (login, viewers = 10, id = `id-${login}`) => ({ user_login: login, user_name: login, user_id: id, viewer_count: viewers });
const NOW = 1797460000000;

test('endedSuggestions: followed first by viewers, then the category, never the channel itself or twice', () => {
  const r = endedSuggestions({
    current: { login: 'Foxy', userId: 'id-foxy' },
    followed: [s('a', 5), s('foxy', 999), s('b', 50)],
    category: [s('b', 50), s('c', 7), s('d'), s('e')],
    now: NOW,
  });
  assert.deepEqual(r.live.map((x) => [x.stream.user_login, x.why]), [['b', 'followed'], ['a', 'followed'], ['c', 'category'], ['d', 'category']]);
  assert.equal(r.video, null);
});

test('endedSuggestions: the login matches without a user id, case ignored', () => {
  const r = endedSuggestions({ current: { login: 'FOXY' }, followed: [s('foxy', 1, 'other')], now: NOW });
  assert.deepEqual(r.live, []);
});

test('endedSuggestions: the archive only when it is from this broadcast (recent)', () => {
  const fresh = { id: '1', created_at: new Date(NOW - 3600e3).toISOString() };
  const old = { id: '2', created_at: new Date(NOW - LAST_BROADCAST_MS - 1).toISOString() };
  assert.equal(endedSuggestions({ lastVideo: fresh, now: NOW }).video, fresh);
  assert.equal(endedSuggestions({ lastVideo: old, now: NOW }).video, null);
  assert.equal(endedSuggestions({ lastVideo: { id: '3' }, now: NOW }).video, null);
});

test('endedSuggestions: max and empty input', () => {
  assert.equal(endedSuggestions({ followed: [s('a'), s('b'), s('c')], max: 2, now: NOW }).live.length, 2);
  assert.deepEqual(endedSuggestions(), { video: null, live: [] });
});
