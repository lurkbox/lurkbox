import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wantImmersive } from '../src/js/immersive.js';

test('full screen: the player hides the bars unless its Fullscreen turned them back on; elsewhere the setting decides', () => {
  assert.equal(wantImmersive({ playerOn: true, playerHide: true, appFullscreen: false }), true);
  assert.equal(wantImmersive({ playerOn: true, playerHide: false, appFullscreen: true }), false);
  assert.equal(wantImmersive({ playerOn: false, playerHide: true, appFullscreen: false }), false);
  assert.equal(wantImmersive({ playerOn: false, playerHide: false, appFullscreen: true }), true);
});
