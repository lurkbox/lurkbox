// Full screen on Android (window.lurkbox.setImmersive: the status and navigation bars hidden; a swipe from an edge
// shows them for a moment). The player is always full screen. Its menu's Fullscreen (or F11): held upright, it turns
// the screen sideways (landscape, the video filling it) and again turns it back; held sideways, it brings the bars
// back for that playback. Elsewhere Settings → Appearance → "Full screen everywhere" decides. Hosts without setImmersive (the
// desktop) keep their own window fullscreen (toggleFullscreen).
import { state, onState, saveSettings } from './state.js';

let playerOn = false;
let playerHide = true; // this playback's choice (the player's Fullscreen item)
let rotated = false; // the player's Fullscreen turned the screen sideways
let applied = null;

/** Whether the bars should be hidden now (pure; unit-tested). */
export function wantImmersive({ playerOn: p, playerHide: h, appFullscreen }) {
  return p ? !!h : !!appFullscreen;
}

/**
 * What the player's Fullscreen does (pure; unit-tested): 'rotate' (upright: turn sideways), 'unrotate' (turn back),
 * or 'bars' (show or hide the bars).
 */
export function fullscreenAction({ rotated: r, portrait }) {
  if (r) return 'unrotate';
  return portrait ? 'rotate' : 'bars';
}

function sync() {
  const lb = window.lurkbox;
  if (!lb || !lb.setImmersive) return;
  const want = wantImmersive({ playerOn, playerHide, appFullscreen: state.settings.fullscreenApp === true });
  const landscape = playerOn && rotated;
  const key = `${want}|${landscape}`;
  if (key === applied) return;
  applied = key;
  lb.setImmersive(want, { landscape }).catch(() => { applied = null; });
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
    else rotated = false; // the player closed: the screen turns back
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
  if (playerOn) {
    const action = fullscreenAction({ rotated, portrait: window.innerHeight > window.innerWidth });
    if (action === 'rotate') { rotated = true; playerHide = true; }
    else if (action === 'unrotate') rotated = false;
    else playerHide = !playerHide;
    sync();
    return;
  }
  saveSettings({ fullscreenApp: state.settings.fullscreenApp !== true }).catch(() => {});
}

/** The player's Fullscreen turned the screen sideways (its menu item then says "Exit full screen"). */
export function isRotated() { return playerOn && rotated; }
