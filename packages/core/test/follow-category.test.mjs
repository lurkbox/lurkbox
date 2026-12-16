import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryUrl, validSlug, categoryPageSource, runCategoryFollow, fetchFollowedCategories, fetchCategorySlug, FOLLOWED_GAMES_QUERY } from '../src/shared/follow-category.js';
import { pressFollowCategory, resetFollowBusy } from '../src/js/follow.js';

test('categoryUrl: only valid slugs, on www.twitch.tv/directory/category', () => {
  assert.equal(categoryUrl('just-chatting'), 'https://www.twitch.tv/directory/category/just-chatting');
  for (const bad of ['', 'Just Chatting', '../x', 'a/b', '-x', 'x?y', 'a'.repeat(101), null, 5]) assert.equal(categoryUrl(bad), null, String(bad));
  assert.ok(validSlug('yule-dogs'));
});

test('the page source parses, carries the slug and refuses an unconfirmed unfollow', () => {
  for (const o of [{ slug: 'music' }, { slug: 'music', act: 'follow' }, { slug: 'music', act: 'unfollow', confirmed: true }]) {
    const src = categoryPageSource(o);
    assert.doesNotThrow(() => new Function(`return ${src};`), 'valid JS');
    assert.match(src, /const SLUG = "music", ACT = /);
  }
  assert.throws(() => categoryPageSource({ slug: 'music', act: 'unfollow' }), /confirmation/);
  assert.throws(() => categoryPageSource({ slug: 'x/y' }), /invalid/);
  assert.throws(() => categoryPageSource({ slug: 'music', act: 'block' }), /bad action/);
});

const fakePage = (states, act) => {
  const opened = [];
  return {
    opened,
    openPage: async (url) => {
      opened.push(url);
      return { eval: async (src) => (/ACT = null;/.test(src) ? { state: states.shift() || 'not-following' } : act), close: () => {} };
    },
  };
};
const base = { hasSession: async () => true, sleep: async () => {}, pollMs: 1, readyTimeoutMs: 5 };

test('runCategoryFollow: the category page only, one press, ok when the button flipped', async () => {
  const p = fakePage(['loading', 'not-following'], { state: 'following', clicked: true, flipped: true });
  assert.deepEqual(await runCategoryFollow({ ...base, slug: 'music', action: 'follow', openPage: p.openPage }), { ok: true, following: true });
  assert.deepEqual(p.opened, ['https://www.twitch.tv/directory/category/music']);
  const q = fakePage([], null);
  assert.equal((await runCategoryFollow({ ...base, slug: 'music', action: 'unfollow', openPage: q.openPage })).reason, 'invalid');
  assert.equal((await runCategoryFollow({ ...base, slug: '../x', action: 'follow', openPage: q.openPage })).reason, 'invalid');
  assert.equal((await runCategoryFollow({ ...base, slug: 'music', action: 'follow', hasSession: async () => false, openPage: q.openPage })).reason, 'no-session');
  assert.deepEqual(q.opened, [], 'nothing loads for a refused request');
});

const gqlFetch = (body, status = 200) => {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init }); return { ok: status < 400, status, json: async () => body }; };
  f.calls = calls;
  return f;
};

test('fetchFollowedCategories: Twitch\'s list in Helix\'s shape, by login, anonymous', async () => {
  const f = gqlFetch({ data: { user: { id: '1', followedGames: { nodes: [
    { id: '26936', name: 'Music', displayName: 'Music', slug: 'music', boxArtURL: 'https://static-cdn.jtvnw.net/ttv-boxart/26936-285x380.jpg' },
    { id: 'x', name: 'Bad', slug: 'bad' },
    { id: '5', name: 'NoSlug', slug: 'Not A Slug' },
  ] } } } });
  const items = await fetchFollowedCategories({ fetch: f, login: 'SomeUser' });
  assert.deepEqual(items, [{ id: '26936', name: 'Music', slug: 'music', box_art_url: 'https://static-cdn.jtvnw.net/ttv-boxart/26936-{width}x{height}.jpg' }]);
  const req = JSON.parse(f.calls[0].init.body);
  assert.equal(req.query, FOLLOWED_GAMES_QUERY);
  assert.deepEqual(req.variables, { login: 'someuser' });
  assert.ok(!f.calls[0].init.headers.Authorization, 'no session sent');
  assert.deepEqual(await fetchFollowedCategories({ fetch: gqlFetch({ data: { user: null } }), login: 'nobody' }), []);
  await assert.rejects(() => fetchFollowedCategories({ fetch: gqlFetch({}, 500), login: 'x' }), /GQL 500/);
  assert.deepEqual(await fetchFollowedCategories({ fetch: f, login: 'a b' }), []);
});

test('fetchCategorySlug: by id, null for anything odd', async () => {
  assert.equal(await fetchCategorySlug({ fetch: gqlFetch({ data: { game: { id: '509658', slug: 'just-chatting' } } }), id: '509658' }), 'just-chatting');
  assert.equal(await fetchCategorySlug({ fetch: gqlFetch({ data: { game: null } }), id: '1' }), null);
  const f = gqlFetch({});
  assert.equal(await fetchCategorySlug({ fetch: f, id: '1; drop' }), null);
  assert.equal(f.calls.length, 0);
});

function rig({ answers = [], answer = 'yes' } = {}) {
  const calls = [];
  const dialogs = [];
  const toasts = [];
  const changes = [];
  const deps = {
    api: { followCategory: async (req) => { calls.push(req); return answers.shift() || { ok: false, reason: 'timeout' }; } },
    confirm: (d) => { dialogs.push(d.title); queueMicrotask(() => (answer === 'yes' ? d.onYes() : d.onNo())); },
    toast: (m) => toasts.push(m),
    onChange: (f) => changes.push(f),
    openPage: async () => true,
    recheck: async () => null,
  };
  return { deps, calls, dialogs, toasts, changes };
}
const GAME = { id: '26936', name: 'Music', slug: 'music' };

test('category Follow: one press, the list updates; Unfollow only after a Yes', async () => {
  resetFollowBusy();
  let r = rig({ answers: [{ ok: true, following: true }] });
  assert.equal(await pressFollowCategory(GAME, false, r.deps), true);
  assert.deepEqual(r.calls, [{ id: '26936', slug: 'music', name: 'Music', action: 'follow', confirmed: false }]);
  assert.deepEqual(r.toasts, ['Followed Music']);
  assert.deepEqual(r.changes, [true]);

  r = rig({ answer: 'no' });
  assert.equal(await pressFollowCategory(GAME, true, r.deps), true);
  assert.deepEqual(r.dialogs, ['Unfollow Music?']);
  assert.deepEqual(r.calls, []);

  r = rig({ answers: [{ ok: true, following: false }] });
  assert.equal(await pressFollowCategory({ id: '7', name: 'Art' }, true, r.deps), false);
  assert.deepEqual(r.calls, [{ id: '7', name: 'Art', action: 'unfollow', confirmed: true }], 'no slug: the host looks it up');
  assert.deepEqual(r.changes, [false]);
});

test('category Follow without a twitch.tv session asks to sign in; without host support nothing is sent', async () => {
  resetFollowBusy();
  const r = rig({ answers: [{ ok: false, reason: 'no-session' }], answer: 'no' });
  assert.equal(await pressFollowCategory(GAME, false, r.deps), false);
  assert.deepEqual(r.dialogs, ['Sign in to follow']);
  const toasts = [];
  assert.equal(await pressFollowCategory(GAME, false, { api: {}, toast: (m) => toasts.push(m) }), false);
  assert.equal(toasts.length, 1);
});
