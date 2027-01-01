// Following initial focus: cold start holds aria-busy until Continue watching, Categories, and followed channels
// have all settled so a fast Categories row does not take focus before cards above it appear.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const matchesSimple = (node, sel) => {
  if (!node || !node.tagName) return false;
  const s = sel.trim();
  if (s.startsWith('.')) return node.classList.contains(s.slice(1));
  return node.tagName.toLowerCase() === s.toLowerCase();
};

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.children = [];
    this.parent = null;
    this.dataset = {};
    this.hidden = false;
    this.style = {};
    this.textContent = '';
    this._listeners = {};
    this.classList = {
      _set: new Set(),
      add: (...c) => c.forEach((x) => this.classList._set.add(x)),
      remove: (...c) => c.forEach((x) => this.classList._set.delete(x)),
      toggle: (x, f) => (f === undefined ? (this.classList._set.has(x) ? this.classList._set.delete(x) : this.classList._set.add(x)) : (f ? this.classList._set.add(x) : this.classList._set.delete(x))),
      contains: (x) => this.classList._set.has(x),
    };
  }
  get className() { return [...this.classList._set].join(' '); }
  set className(v) { this.classList._set = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get parentElement() { return this.parent; }
  get isConnected() { return this.tagName === 'BODY' || !!(this.parent && this.parent.isConnected); }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'hidden') this.hidden = true;
  }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) {
    delete this.attrs[k];
    if (k === 'hidden') this.hidden = false;
  }
  append(...nodes) {
    for (const raw of nodes) {
      const n = raw instanceof FakeNode ? raw : document.createTextNode(String(raw));
      if (n.parent) n.remove();
      n.parent = this;
      this.children.push(n);
    }
  }
  insertBefore(node, ref) {
    if (node.parent) node.remove();
    node.parent = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i >= 0) this.children.splice(i, 0, node);
    else this.children.push(node);
  }
  remove() {
    if (!this.parent) return;
    if (this.contains(document.activeElement)) document.activeElement = body;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  contains(node) {
    for (let p = node; p; p = p.parent) if (p === this) return true;
    return false;
  }
  closest(sel) {
    const parts = sel.split(',').map((s) => s.trim());
    for (let p = this; p; p = p.parent) {
      for (const s of parts) {
        if (s === '[hidden]' && p.hidden) return p;
        if (s === '[inert]' && p.inert) return p;
        if (s === '[data-k]' && 'k' in p.dataset) return p;
        if (s.startsWith('.') && p.classList.contains(s.slice(1))) return p;
      }
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (matchesSimple(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { if (this._listeners[type]) this._listeners[type] = this._listeners[type].filter((x) => x !== fn); }
  dispatchEvent(ev) {
    const event = { ...ev, target: ev.target || this };
    for (let p = this; p; p = p.parent) {
      for (const fn of p._listeners[ev.type] || []) fn(event);
      if (!ev.bubbles) break;
    }
  }
  focus() {
    document.activeElement = this;
    this.dispatchEvent({ type: 'focusin', target: this, bubbles: true });
  }
}

const body = new FakeNode('body');
globalThis.Node = FakeNode;
globalThis.CSS = { escape: (s) => String(s) };
globalThis.document = {
  body,
  activeElement: body,
  createElement: (t) => new FakeNode(t),
  createTextNode: (t) => Object.assign(new FakeNode('#text'), { textContent: String(t) }),
  addEventListener() {},
};

const defer = () => {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };

let helixImpl = async () => ({ ok: true, status: 200, data: { data: [], pagination: {} } });
let catsImpl = async () => ({ ok: true, items: [] });
let resumeImpl = async () => [];
let activeAccount = '1';

globalThis.window = {
  lurkbox: {
    async getSettings() { return { continueWatchingOn: true }; },
    async setSettings(p) { return p; },
    async authState() { return { hasClientId: true, signedIn: true, active: activeAccount, user: { id: activeAccount, login: `user${activeAccount}` } }; },
    async appInfo() { return {}; },
    onSettingsChanged() {},
    onAuthState() {},
    async helix(req) { return helixImpl(req); },
    async followedCategories(login) { return catsImpl(login); },
    async resumeList() { return resumeImpl(); },
    async resumeSet() { return true; },
  },
};

const { state, initState } = await import('../src/js/state.js');
await initState();
const { followingView } = await import('../src/js/views/following.js');

const visibleFocusables = (host) => host.querySelectorAll('.focusable').filter((n) => !n.closest('[hidden]'));

function mountFollowing(accountId) {
  activeAccount = accountId;
  state.auth = { hasClientId: true, signedIn: true, active: accountId, user: { id: accountId, login: `user${accountId}` } };
  const host = new FakeNode('section');
  body.append(host);
  const pollers = [];
  const nav = {
    registerPoller: (p) => pollers.push(p),
    unregisterPoller: () => {},
    canPoll: () => true,
    isNavigating: () => false,
    playStream() {},
    playVideo() {},
    openChannel() {},
    push() {},
  };
  const view = followingView();
  view.mount(host, nav);
  return { host, view, cleanup: () => { view.destroy(); host.remove(); } };
}

test('cold start holds aria-busy when Categories loads before Live streams, then focuses Live first', async () => {
  const streamsGate = defer();
  catsImpl = async () => ({ ok: true, items: [{ id: 'g1', name: 'Cozy Game', slug: 'cozy-game', box_art_url: '' }] });
  resumeImpl = async () => [];
  helixImpl = async (req) => {
    if (req.path === '/streams/followed') {
      await streamsGate.promise;
      return { ok: true, status: 200, data: { data: [{ user_id: 'u1', user_login: 'alice', user_name: 'Alice', title: 'Hi', game_name: 'Cozy Game', viewer_count: 10, started_at: '2026-12-19T10:00:00Z' }], pagination: {} } };
    }
    if (req.path === '/channels/followed') return { ok: true, status: 200, data: { data: [{ broadcaster_id: 'u1', broadcaster_login: 'alice', broadcaster_name: 'Alice' }], pagination: {} } };
    return { ok: true, status: 200, data: { data: [], pagination: {} } };
  };

  const { host, cleanup } = mountFollowing('acct-live');
  try {
    await flush();
    assert.equal(host.getAttribute('aria-busy'), 'true', 'still busy while channels are in flight');
    assert.equal(visibleFocusables(host).length, 1, 'Categories already painted');
    assert.ok(visibleFocusables(host)[0].classList.contains('card-game'), 'only the category card is painted so far');

    streamsGate.resolve();
    await flush();
    assert.equal(host.getAttribute('aria-busy'), null, 'busy clears once all initial sections finish');
    const first = visibleFocusables(host)[0];
    assert.equal(first.dataset.channelLogin, 'alice', 'first focusable is now the live streamer above Categories');
  } finally {
    cleanup();
  }
});

test('cold start clears aria-busy when Continue watching loads after Live streams', async () => {
  const cwGate = defer();
  catsImpl = async () => ({ ok: true, items: [{ id: 'g1', name: 'Cozy Game', slug: 'cozy-game', box_art_url: '' }] });
  resumeImpl = async () => {
    await cwGate.promise;
    return [{ id: '1001', position: 600, duration: 3600, at: Date.now() - 1000, title: 'Saved VOD', login: 'bob', name: 'Bob' }];
  };
  helixImpl = async (req) => {
    if (req.path === '/streams/followed') return { ok: true, status: 200, data: { data: [{ user_id: 'u1', user_login: 'alice', user_name: 'Alice', title: 'Hi', game_name: 'Cozy Game', viewer_count: 10 }], pagination: {} } };
    if (req.path === '/channels/followed') return { ok: true, status: 200, data: { data: [{ broadcaster_id: 'u1', broadcaster_login: 'alice', broadcaster_name: 'Alice' }], pagination: {} } };
    if (req.path === '/videos') return { ok: true, status: 200, data: { data: [{ id: '1001', title: 'Saved VOD', user_login: 'bob', user_name: 'Bob' }] } };
    return { ok: true, status: 200, data: { data: [], pagination: {} } };
  };

  const { host, cleanup } = mountFollowing('acct-cw');
  try {
    await flush();
    assert.equal(host.getAttribute('aria-busy'), 'true', 'waits for Continue watching above Live');
    cwGate.resolve();
    await flush();
    assert.equal(host.getAttribute('aria-busy'), null);
    assert.equal(visibleFocusables(host)[0].dataset.cwId, '1001', 'first focusable is Continue watching');
  } finally {
    cleanup();
  }
});

test('cold start clears aria-busy on a channel load error so Categories can still take focus', async () => {
  catsImpl = async () => ({ ok: true, items: [{ id: 'g1', name: 'Cozy Game', slug: 'cozy-game', box_art_url: '' }] });
  resumeImpl = async () => [];
  helixImpl = async () => { throw new Error('offline'); };

  const { host, cleanup } = mountFollowing('acct-err');
  try {
    await flush();
    assert.equal(host.getAttribute('aria-busy'), null, 'error status releases the initial focus hold');
    assert.ok(visibleFocusables(host)[0].classList.contains('card-game'));
  } finally {
    cleanup();
  }
});

test('cached re-entry paints immediately without setting aria-busy', async () => {
  catsImpl = async () => ({ ok: true, items: [] });
  resumeImpl = async () => [];
  helixImpl = async (req) => {
    if (req.path === '/streams/followed') return { ok: true, status: 200, data: { data: [{ user_id: 'u1', user_login: 'alice', user_name: 'Alice', title: 'Hi', game_name: 'Cozy Game', viewer_count: 10 }], pagination: {} } };
    if (req.path === '/channels/followed') return { ok: true, status: 200, data: { data: [{ broadcaster_id: 'u1', broadcaster_login: 'alice', broadcaster_name: 'Alice' }], pagination: {} } };
    return { ok: true, status: 200, data: { data: [], pagination: {} } };
  };

  const first = mountFollowing('acct-cached');
  try { await flush(); } finally { first.cleanup(); }

  const second = mountFollowing('acct-cached');
  try {
    assert.equal(second.host.getAttribute('aria-busy'), null, 'cached mount does not wait');
    assert.equal(visibleFocusables(second.host)[0].dataset.channelLogin, 'alice');
  } finally {
    second.cleanup();
  }
});

test('a stalled Categories request does not hold aria-busy past the initial focus cap', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    catsImpl = () => new Promise(() => {});
    resumeImpl = async () => [];
    helixImpl = async (req) => {
      if (req.path === '/streams/followed') return { ok: true, status: 200, data: { data: [{ user_id: 'u1', user_login: 'alice', user_name: 'Alice', title: 'Hi', game_name: 'Cozy Game', viewer_count: 10 }], pagination: {} } };
      if (req.path === '/channels/followed') return { ok: true, status: 200, data: { data: [{ broadcaster_id: 'u1', broadcaster_login: 'alice', broadcaster_name: 'Alice' }], pagination: {} } };
      return { ok: true, status: 200, data: { data: [], pagination: {} } };
    };

    const { host, cleanup } = mountFollowing('acct-stalled-cats');
    try {
      await flush();
      assert.equal(host.getAttribute('aria-busy'), 'true', 'waits before the cap expires');
      mock.timers.tick(3000);
      await flush();
      assert.equal(host.getAttribute('aria-busy'), null, 'cap releases aria-busy');
      assert.equal(visibleFocusables(host)[0].dataset.channelLogin, 'alice');
    } finally {
      cleanup();
    }
  } finally {
    mock.timers.reset();
  }
});

test('slow channels arriving after the cap move auto-focus from Categories to the first live card unless the user moved focus', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const streamsGate1 = defer();
    catsImpl = async () => ({
      ok: true,
      items: [
        { id: 'g1', name: 'Cozy Game', slug: 'cozy-game', box_art_url: '' },
        { id: 'g2', name: 'Puzzle Game', slug: 'puzzle-game', box_art_url: '' },
      ],
    });
    resumeImpl = async () => [];
    helixImpl = async (req) => {
      if (req.path === '/streams/followed') {
        await streamsGate1.promise;
        return { ok: true, status: 200, data: { data: [{ user_id: 'u1', user_login: 'alice', user_name: 'Alice', title: 'Hi', game_name: 'Cozy Game', viewer_count: 10 }], pagination: {} } };
      }
      if (req.path === '/channels/followed') return { ok: true, status: 200, data: { data: [{ broadcaster_id: 'u1', broadcaster_login: 'alice', broadcaster_name: 'Alice' }], pagination: {} } };
      return { ok: true, status: 200, data: { data: [], pagination: {} } };
    };

    // Case 1: user did not move focus after the cap landed it on the first Categories card.
    const first = mountFollowing('acct-slow-auto');
    try {
      await flush();
      assert.equal(first.host.getAttribute('aria-busy'), 'true');
      mock.timers.tick(3000);
      await flush();
      assert.equal(first.host.getAttribute('aria-busy'), null);
      const catCards = visibleFocusables(first.host);
      assert.equal(catCards.length, 2);
      catCards[0].focus(); // simulate tryPendingFocus landing on the first Categories card

      streamsGate1.resolve();
      await flush();
      assert.equal(document.activeElement.dataset.channelLogin, 'alice', 'moves auto-focus up to the first live card');
    } finally {
      first.cleanup();
    }

    // Case 2: user moved focus to another card after the cap fired; arriving live cards keep the user's focus.
    const streamsGate2 = defer();
    helixImpl = async (req) => {
      if (req.path === '/streams/followed') {
        await streamsGate2.promise;
        return { ok: true, status: 200, data: { data: [{ user_id: 'u2', user_login: 'bob', user_name: 'Bob', title: 'Hi', game_name: 'Cozy Game', viewer_count: 10 }], pagination: {} } };
      }
      if (req.path === '/channels/followed') return { ok: true, status: 200, data: { data: [{ broadcaster_id: 'u2', broadcaster_login: 'bob', broadcaster_name: 'Bob' }], pagination: {} } };
      return { ok: true, status: 200, data: { data: [], pagination: {} } };
    };

    const second = mountFollowing('acct-slow-user-moved');
    try {
      await flush();
      mock.timers.tick(3000);
      await flush();
      const catCards = visibleFocusables(second.host);
      catCards[0].focus(); // auto-focus
      catCards[1].focus(); // user moves to the second category
      catCards[0].focus(); // even if user moves back to the first category

      streamsGate2.resolve();
      await flush();
      assert.equal(document.activeElement, catCards[0], 'leaves focus alone after user navigation');
    } finally {
      second.cleanup();
    }
  } finally {
    mock.timers.reset();
  }
});

test('a refresh that moves the focused card to another place keeps focus on it', async () => {
  const { KeyedGrid } = await import('../src/js/grid.js');
  const host = new FakeNode('div');
  body.append(host);
  try {
    const card = (k) => { const n = new FakeNode('button'); n.className = 'card focusable'; n.textContent = k; n.childNodes = []; return n; };
    const grid = new KeyedGrid(host, { key: (k) => k, render: card });
    grid.set(['a', 'b', 'c', 'd']);
    const c = host.children[2];
    c.focus();
    grid.set(['a', 'c', 'b', 'd']);
    assert.deepEqual(host.children.map((n) => n.textContent), ['a', 'c', 'b', 'd']);
    assert.equal(document.activeElement, c);
  } finally {
    host.remove();
  }
});
