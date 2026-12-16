// Audio only on Android (playback.js): it doesn't keep the screen on or open picture-in-picture, and it keeps
// playing in the background through AudioService (LurkboxNative.backgroundAudio, mocked here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anyVideoPlaying, audioOnlyState, installBackgroundAudio } from '../src/playback.js';

function fakeDoc() {
  const classes = new Set();
  const listeners = {};
  const videos = [];
  const video = (cls) => { const c = new Set(cls ? [cls] : []); const v = { paused: true, ended: false, classList: { contains: (x) => c.has(x) } }; videos.push(v); return v; };
  return {
    video,
    body: { classList: { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) } },
    defaultView: {},
    addEventListener: (n, fn) => { (listeners[n] = listeners[n] || []).push(fn); },
    removeEventListener: (n, fn) => { listeners[n] = (listeners[n] || []).filter((f) => f !== fn); },
    querySelectorAll: (sel) => (sel === 'video' ? videos : []),
    querySelector: (sel) => (sel === 'video.audio-only' ? videos.find((v) => v.classList.contains('audio-only')) || null : sel === '.audio-name' ? { textContent: 'Pixel Moth' } : null),
    fire: (n) => { for (const fn of listeners[n] || []) fn({ type: n }); },
  };
}

test('audio only is not a playing video (no keep-screen-on, no picture-in-picture)', () => {
  const doc = fakeDoc();
  const v = doc.video('audio-only');
  v.paused = false;
  assert.equal(anyVideoPlaying(doc), false);
  const w = doc.video();
  w.paused = false;
  assert.equal(anyVideoPlaying(doc), true);
});

test('background audio: on while the player (or its corner window) has audio only, with its play state', async () => {
  const doc = fakeDoc();
  const calls = [];
  installBackgroundAudio(doc, { backgroundAudio: async (a) => { calls.push(a); } });
  const v = doc.video('audio-only');
  assert.deepEqual(audioOnlyState(doc), { on: false, playing: false }, 'no player open');
  doc.body.classList.add('player-active');
  v.paused = false;
  doc.fire('playing');
  assert.deepEqual(calls.pop(), { on: true, playing: true, title: 'Pixel Moth' });
  v.paused = true;
  doc.fire('pause');
  assert.deepEqual(calls.pop(), { on: true, playing: false, title: 'Pixel Moth' });
  doc.fire('pause');
  assert.equal(calls.length, 0, 'the same state is not sent again');
  doc.body.classList.remove('player-active');
  doc.body.classList.add('player-docked');
  v.paused = false;
  doc.fire('playing');
  assert.deepEqual(calls.pop(), { on: true, playing: true, title: 'Pixel Moth' }, 'the corner window keeps it');
  doc.body.classList.remove('player-docked');
  doc.fire('emptied');
  assert.deepEqual(calls.pop(), { on: false, playing: false, title: '' });
});
