// Google TV's home screen Continue watching row: the videos of Following's Continue watching row, sent to the host
// (window.lurkbox.homeRowPublish; the Android TV host uses Google's Engage SDK) when Lurkbox starts, when it goes to the
// background (leaving for the home screen), when the account or the settings change, and cleared when signing out.
import { state, onState, onAccountRemoved } from './state.js';
import { loadContinueWatching } from './continue-watching.js';
import { homeRowItems } from '../shared/home-row.js';

let last = null; // what was sent last ("<account>|<json>", or "clear")
let timer = 0;
let started = false;


const wanted = () => state.settings.homeRowOn !== false && state.settings.continueWatchingOn !== false && state.auth.signedIn && !!state.auth.active;

/** Sends the row now (or clears it when it's off or signed out); the same row isn't sent twice. */
export async function syncHomeRow() {
  const lb = window.lurkbox;
  if (!lb || !lb.homeRowPublish) return null;
  if (!wanted()) {
    if (last === 'clear') return null;
    last = 'clear';
    return lb.homeRowClear ? lb.homeRowClear(state.auth.active || null).catch(() => null) : null;
  }
  const account = String(state.auth.active);
  const items = homeRowItems(await loadContinueWatching().catch(() => []));
  const key = `${account}|${JSON.stringify(items)}`;
  if (key === last) return null;
  last = key;
  const r = await lb.homeRowPublish(account, items).catch(() => null);
  if (!r || !r.ok) last = null; // try again next time
  return r;
}

/** A sync a little later (several changes in a row send once). */
export function scheduleHomeRow(ms = 3000) {
  clearTimeout(timer);
  timer = setTimeout(() => { syncHomeRow().catch(() => {}); }, ms);
}

/** Starts the syncing (main.js, once the app is ready); does nothing without the host's support. */
export async function startHomeRow() {
  const lb = window.lurkbox;
  if (started || !lb || !lb.homeRowPublish) return;
  started = true;
  // Only on a TV (a phone or tablet has no Google TV home screen).
  if (lb.homeRowStatus) {
    const st = await lb.homeRowStatus().catch(() => null);
    if (!st || !st.supported) return;
  }
  scheduleHomeRow(5000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { clearTimeout(timer); syncHomeRow().catch(() => {}); } });
  onState((what) => { if (what === 'account' || what === 'settings' || what === 'signin' || what === 'auth') scheduleHomeRow(); });
  onAccountRemoved((id) => { last = null; if (lb.homeRowClear) lb.homeRowClear(id).catch(() => {}); });
}

/** Tests: forget what was sent. */
export function resetHomeRow() { last = null; clearTimeout(timer); started = false; }
