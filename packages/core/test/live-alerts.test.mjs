import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSettings } from '../src/shared/settings.js';
import { state, initState } from '../src/js/state.js';
import { startAlerts } from '../src/js/live-alerts.js';

test('position and duration survive 200 seeded settings round trips', () => {
  let seed = 20261230;
  const pick = list => list[(seed = seed * 16807 % 2147483647) % list.length];
  for (let i = 0; i < 200; i++) {
    const input = {
      liveAlerts: pick([true, false]),
      livePosition: pick(['Top left', 'Top center', 'Top right', 'Bottom left', 'Bottom center', 'Bottom right']),
      liveDuration: pick([3, 5, 8, 10, 15]),
    };
    assert.deepEqual(sanitizeSettings(JSON.parse(JSON.stringify(input))), input);
  }
  assert.deepEqual(sanitizeSettings({ livePosition: 'side', liveDuration: -5 }), { livePosition: 'Top right', liveDuration: 5 });
});

test('silent initial pages, one banner per stream, retries, switching and disabling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  class Element {
    children = [];
    dataset = {};
    classList = { add() {} };
    append(child) { this.children.push(child); if (child instanceof Element) child.parent = this; }
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
    replaceChildren() { this.children = []; }
    setAttribute() {}
  }
  const body = new Element();
  globalThis.Node = Element;
  globalThis.document = { body, createElement: () => new Element(), createTextNode: s => s, getElementById: () => new Element() };
  let settings, auth, calls = 0, extra = [], fail = false;
  const user = id => ({ signedIn: true, active: id, user: { id } });
  globalThis.window = { lurkbox: {
    appInfo: () => ({}), getSettings: () => ({ liveAlerts: true, liveDuration: 5, livePosition: 'Top right' }),
    authState: () => user('1'), onSettingsChanged: fn => settings = fn, onAuthState: fn => auth = fn,
    helix: async ({ path, query }) => {
      if (path === '/users') return { ok: true, data: { data: [] } };
      calls++;
      if (fail) return { ok: false, status: 503 };
      return { ok: true, data: query.after ? { data: [{ id: 'second' }, ...extra] } : { data: [{ id: 'first' }], pagination: { cursor: 'next' } } };
    },
  } };
  await initState();
  startAlerts();
  const step = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
  await step(0);
  assert.equal(calls, 2);
  assert.equal(body.children.length, 0);
  fail = true;
  await step(30000);
  fail = false;
  const stream = { id: 'third', user_id: '3', user_name: 'Example' };
  const other = { id: 'fourth', user_id: '4', user_name: 'Second' };
  extra = [stream, stream, other];
  await step(30000);
  const host = body.children[0];
  assert.equal(host.children.length, 1);
  assert.equal(host.children[0].children[0].children[0].children[0].children[0], 'Example is live');
  await step(5399);
  assert.equal(host.children.length, 1);
  assert.equal(host.children[0].children[0].children[0].children[0].children[0], 'Example is live');
  await step(1);
  assert.equal(host.children.length, 1);
  assert.equal(host.children[0].children[0].children[0].children[0].children[0], 'Second is live');
  await step(5400);
  assert.equal(host.children.length, 0);
  extra = [];
  await step(19200);
  extra = [stream, other];
  await step(30000);
  assert.equal(host.children.length, 0);
  auth(user('2'));
  await step(0);
  assert.equal(host.children.length, 0);
  settings({ ...state.settings, liveAlerts: false });
  const before = calls;
  await step(60000);
  assert.equal(calls, before);
});
