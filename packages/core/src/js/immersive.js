// Full screen on Android (window.lurkbox.setImmersive: the status and navigation bars hidden; a swipe from an edge
// shows them for a moment). The player is always full screen; its menu's Fullscreen (or F11) brings the bars back for
// that playback. Elsewhere Settings → Appearance → "Full screen everywhere" decides. Hosts without setImmersive (the
// desktop) keep their own window fullscreen (toggleFullscreen).
import { state, onState, saveSettings } from './state.js';

let playerOn = false;
let playerHide = true; // this playback's choice (the player's Fullscreen item)
let applied = null;

/** Whether the bars should be hidden now (pure; unit-tested). */
export function wantImmersive({ playerOn: p, playerHide: h, appFullscreen }) {
  return p ? !!h : !!appFullscreen;
}

function sync() {
  const lb = window.lurkbox;
  if (!lb || !lb.setImmersive) return;
  const want = wantImmersive({ playerOn, playerHide, appFullscreen: state.settings.fullscreenApp === true });
  if (want === applied) return;
  applied = want;
  lb.setImmersive(want).catch(() => { applied = null; });
}

/** Watches the player (the body's player-active class) and the setting. Call once at start. */
export function installImmersive() {
  const lb = window.lurkbox;
  if (!lb || !lb.setImmersive) return;
  const body = document.body;
  new MutationObserver(() => {
    const on = body.classList.contains('player-active');
    if (on === playerOn) return;
    playerOn = on;
    if (on) playerHide = true; // every playback starts full screen
    sync();
  }).observe(body, { attributes: true, attributeFilter: ['class'] });
  onState((what) => { if (what === 'settings') sync(); });
  playerOn = body.classList.contains('player-active');
  sync();
}

/** Can Lurkbox go full screen here (the player menu's Fullscreen item, F11)? */
export function canFullscreen() {
  const lb = window.lurkbox;
  return !!(lb && (lb.setImmersive || lb.toggleFullscreen));
}

/** The player menu's Fullscreen and F11: this playback's bars in the player, else the "Full screen everywhere" setting. */
export function toggleFullscreen() {
  const lb = window.lurkbox;
  if (!lb) return;
  if (!lb.setImmersive) { if (lb.toggleFullscreen) lb.toggleFullscreen(); return; }
  if (playerOn) { playerHide = !playerHide; sync(); return; }
  saveSettings({ fullscreenApp: state.settings.fullscreenApp !== true }).catch(() => {});
}
