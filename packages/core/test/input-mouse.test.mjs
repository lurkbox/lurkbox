// Mouse input handling: negative screenX on monitors left of primary, stationary initial pointer (Gamescope),
// and ignoring hover focus inside aria-busy views.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InputMode } from '../src/js/input-core.js';

const listeners = (map) => ({
  addEventListener(type, fn) { (map[type] ||= []).push(fn); },
  emit(type, ev) { for (const fn of map[type] || []) fn(ev); },
});

const winMap = {};
const docMap = {};
const winBus = listeners(winMap);
const docBus = listeners(docMap);

globalThis.window = { addEventListener: winBus.addEventListener };
globalThis.document = {
  addEventListener: docBus.addEventListener,
  activeElement: null,
  body: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} } },
};

const { Input } = await import('../src/js/input.js');

function setupMouse() {
  for (const k of Object.keys(winMap)) delete winMap[k];
  for (const k of Object.keys(docMap)) delete docMap[k];
  document.activeElement = null;
  const changes = [];
  let bumps = 0;
  const inst = {
    mode: new InputMode((mode) => changes.push(mode)),
    bumpCursor() { bumps++; },
    dispatch() {},
  };
  Input.prototype.installMouse.call(inst);
  return { inst, changes, bumps: () => bumps };
}

function fakeCard({ busy = false } = {}) {
  const card = {
    tagName: 'BUTTON',
    focused: 0,
    closest(sel) {
      if (sel === '.focusable') return card;
      if (sel === '[aria-busy="true"]') return busy ? card : null;
      return null;
    },
    focus() { this.focused++; document.activeElement = card; },
  };
  return card;
}

test('mouse moves at negative screenX switch to mouse mode after the initial position', () => {
  const { inst, changes, bumps } = setupMouse();
  winBus.emit('mousemove', { screenX: -800, screenY: 300 });
  assert.equal(inst.mode.mode, 'pad', 'initial pointer position does not switch to mouse mode');
  assert.equal(bumps(), 0);

  winBus.emit('mousemove', { screenX: -790, screenY: 300 });
  winBus.emit('mousemove', { screenX: -790, screenY: 300 }); // synthetic repeat at same coords
  winBus.emit('mousemove', { screenX: -780, screenY: 310 });
  assert.equal(inst.mode.mode, 'mouse');
  assert.deepEqual(changes, ['mouse']);
  assert.equal(bumps(), 2, 'only actual coordinate changes count');
});

test('stationary pointer at the screen centre (Gamescope) never switches to mouse mode or steals focus', () => {
  const { inst, changes } = setupMouse();
  const card = fakeCard();
  winBus.emit('mousemove', { screenX: 640, screenY: 400 });
  winBus.emit('mousemove', { screenX: 640, screenY: 400 });
  docBus.emit('mouseover', { target: card });
  assert.equal(inst.mode.mode, 'pad');
  assert.deepEqual(changes, []);
  assert.equal(card.focused, 0);
});

test('mouseover in mouse mode skips cards inside aria-busy views and focuses ready cards', () => {
  const { inst } = setupMouse();
  winBus.emit('mousemove', { screenX: 100, screenY: 100 });
  winBus.emit('mousemove', { screenX: 120, screenY: 100 });
  assert.equal(inst.mode.mode, 'mouse');

  const busyCard = fakeCard({ busy: true });
  docBus.emit('mouseover', { target: busyCard });
  assert.equal(busyCard.focused, 0);

  const readyCard = fakeCard({ busy: false });
  docBus.emit('mouseover', { target: readyCard });
  assert.equal(readyCard.focused, 1);
  assert.equal(document.activeElement, readyCard);
});

test('directions and Back count as navigation, other buttons do not', () => {
  const inst = { deduper: { accept: () => true }, dispatch() {} };
  const navAt = (action) => { inst.lastNavAt = null; Input.prototype.emit.call(inst, action, 'mouse'); return inst.lastNavAt; };
  for (const a of ['UP', 'DOWN', 'LEFT', 'RIGHT', 'B']) assert.ok(navAt(a) > 0, a);
  assert.equal(navAt('A'), null);
});
