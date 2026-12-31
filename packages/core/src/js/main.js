// Renderer entry: router, left rail, input dispatch and startup routing.
import { initState, state, onState, applyTheme, applyDisplay, flushSettings } from './state.js';
import { startAlerts } from './live-alerts.js';
import { startHomeRow } from './home-row.js';
import { flushRemovals } from './continue-watching.js';
import { handleSliderAction } from './slider.js';
import { Input, A, B, X, Y, LB, RB, LEFT, RIGHT, DIRECTIONS } from './input.js';
import { moveFocus, focusFirst, focusEl, focusables } from './focus.js';
import { snapshotFocus, restoreFocus, focusKey as stableFocusKey } from './focus-keep.js';
import { hasModal, handleModalAction } from './modal.js';
import { openKeyboard } from './osk.js';
import { openSignIn, tvSignIn } from './auth.js';
import { Player } from './player.js';
import { RaidWatcher } from './eventsub.js';
import { el, toast } from './ui.js';
import { tw, followedLive } from './api.js';
import { channelOfCard, setChannelOpener } from './grid.js';
import { installMarquee } from './marquee.js';
import { keepFocusOutOfFrames } from './frame-focus.js';
import { mascotEl, iconDataUrl } from './mascot.js';
import { UnfocusedMode, resolveBack, quitWithCleanup } from './lifecycle.js';
import { onPlayerLogin } from './player-login.js';
import { accountMenu, whosWatching, avatar } from './accounts.js';
import { openModal, pickFromList } from './modal.js';
import { button } from './ui.js';
import { followingView } from './views/following.js';
import { browseView } from './views/browse.js';
import { categoriesView } from './views/categories.js';
import { searchView } from './views/search.js';
import { dropsView } from './views/drops.js';
import { settingsView, setSettingsTab } from './views/settings.js';
import { installImmersive } from './immersive.js';
import { channelView } from './views/channel.js';
import { whispersView, whisperThreadView } from './views/whispers.js';
import { whispers } from './whispers.js';
import { startUpdates } from './updates.js';
import { hint } from './input.js';
import { emoteSearchView } from './views/emote-search.js';
import { installLayout, applyLayout, isTouchLayout, isPhoneLayout, gamepadConnected } from './layout.js';
import { MultiView, pickLiveChannels, tileChannel } from './multiview.js';
import { resumableSet } from '../shared/multiview.js';
import { bindTouchSwipe, bindPullToRefresh } from './touch.js';
import { tabStepForSwipe } from '../shared/gestures.js';
import { t, setLanguage, resolveLanguage, currentLanguage } from './i18n.js';

const TOP = {
  following: followingView,
  browse: browseView,
  categories: categoriesView,
  search: searchView,
  whispers: whispersView,
  drops: dropsView,
  settings: settingsView,
};
// Drops is Twitch's own inventory page in the host's twitch.tv session; hosts without it (dropsStatus) don't show it.
const TOP_ORDER = Object.keys(TOP).filter((id) => id !== 'drops' || !window.lurkbox || window.lurkbox.dropsStatus);

const appEl = document.getElementById('app');
const rail = document.getElementById('rail');
const appbar = document.getElementById('appbar'); // phone layout: brand, section title, account
const content = document.getElementById('content');

/** Stack of { view, host, focus } for the current top-level section. */
let stack = [];
let currentTop = null;
let lastContentFocus = null;
let pendingFocus = null; // { key, index } to restore when content appears
let playerReturnFocus = null;

// ---------- focus helpers ----------

function focusKey(node) { return stableFocusKey(node); }

function topEntry() { return stack[stack.length - 1]; }

function railButton(id) { return rail.querySelector(`[data-view="${id}"]`); }

/** When async content renders, put focus on it if nothing useful is focused. */
function tryPendingFocus() {
  if (!pendingFocus || hasModal() || playerInFront() || (multi && multi.isOpen)) return;
  const host = topEntry() && topEntry().host;
  if (!host || host.getAttribute('aria-busy') === 'true') return;
  const active = document.activeElement;
  if (active && host.contains(active)) { pendingFocus = null; return; }
  const lost = !active || active === document.body || !active.isConnected || (host.contains(active) === false && !rail.contains(active));
  if (!lost && !pendingFocus.force) return;
  const list = focusables(host);
  if (!list.length) return;
  let target = null;
  if (pendingFocus.key) target = list.find((n) => focusKey(n) === pendingFocus.key);
  if (!target && pendingFocus.selector) target = list.find((n) => n.matches(pendingFocus.selector));
  if (!target && Number.isInteger(pendingFocus.index)) target = list[Math.min(pendingFocus.index, list.length - 1)];
  if (!target && pendingFocus.fallbackRail) return; // keep focus on the rail
  target = target || list[0];
  focusEl(target, { instant: true });
  pendingFocus = null;
}

new MutationObserver(() => tryPendingFocus()).observe(content, { childList: true, subtree: true, attributeFilter: ['aria-busy'] });

// ---------- views ----------

function mount(view) {
  const host = el('section', { class: 'view', dataset: { view: view.id } });
  content.append(host);
  const entry = { view, host, focus: null };
  try {
    const r = view.mount(host, nav);
    if (r && r.catch) r.catch((e) => console.error('[view] mount failed', e));
  } catch (e) {
    console.error('[view] mount failed', e);
    host.append(el('div', { class: 'empty' }, el('p', {}, `This screen failed to load: ${e.message}`)));
  }
  return entry;
}

function markRail() {
  for (const b of rail.querySelectorAll('[data-view]')) {
    b.classList.toggle('current', b.dataset.view === currentTop);
    if (b.dataset.view !== 'account') b.setAttribute('aria-current', b.dataset.view === currentTop ? 'page' : 'false');
  }
  const t = appbar.querySelector('.appbar-title');
  if (t) t.textContent = labels()[currentTop] || 'Lurkbox';
}

const pollers = new Set();
let blurredAt = null;

const nav = {
  registerPoller(p) { pollers.add(p); },
  unregisterPoller(p) { pollers.delete(p); },
  /** Live lists poll only when visible and in use. */
  canPoll() {
    if (playerInFront() || (multi && multi.isOpen)) return false;
    if (hasModal()) return false;
    if (document.visibilityState === 'hidden') return false;
    if (blurredAt && Date.now() - blurredAt > 60000) return false;
    return true;
  },
  isNavigating() { return !!(input && input.lastDirAt && performance.now() - input.lastDirAt < 300); },
  pokePollers() { for (const p of pollers) p.poke(); },

  goTop(id, { focusContent = true } = {}) {
    if (!TOP[id]) return;
    currentTop = id;
    for (const e of stack) { if (e.view.destroy) e.view.destroy(); e.host.remove(); }
    stack = [mount(TOP[id]())];
    lastContentFocus = null;
    markRail();
    content.scrollTop = 0;
    pendingFocus = focusContent ? { index: 0, force: true, selector: stack[0].view.initialFocus || null } : { fallbackRail: true };
    if (!focusContent) focusEl(railButton(id), { instant: true });
    tryPendingFocus();
  },

  push(view) {
    const cur = topEntry();
    if (cur) {
      cur.focus = document.activeElement;
      cur.scroll = content.scrollTop;
      cur.host.hidden = true;
    }
    stack.push(mount(view));
    content.scrollTop = 0;
    pendingFocus = { index: 0, force: true, selector: view.initialFocus || null }; // initialFocus: e.g. the channel's Watch
    tryPendingFocus();
  },

  pop() {
    if (stack.length <= 1) return false;
    const gone = stack.pop();
    if (gone.view.destroy) gone.view.destroy();
    gone.host.remove();
    const cur = topEntry();
    cur.host.hidden = false;
    content.scrollTop = cur.scroll || 0;
    if (cur.focus && cur.focus.isConnected) focusEl(cur.focus, { instant: true });
    else { pendingFocus = { index: 0, force: true }; tryPendingFocus(); }
    return true;
  },

  /** Re-mounts the current view, keeping focus on the same control when possible. */
  refresh() {
    const cur = topEntry();
    if (!cur) return;
    const snap = snapshotFocus(cur.host, focusables(cur.host), content);
    const fresh = mount(cur.view);
    cur.host.replaceWith(fresh.host);
    stack[stack.length - 1] = fresh;
    // Same control (or its nearest neighbour) and the same scroll position, with no animation.
    const back = restoreFocus(fresh.host, snap, focusables(fresh.host), (n) => focusEl(n, { instant: true }), content);
    pendingFocus = snap.had && !back ? { index: Math.max(0, snap.index), force: true } : null;
    tryPendingFocus();
  },

  playStream(s, list) {
    if (nav.bigAgainIfDocked('live', s.user_login)) return;
    nav.openPlayer(() => player.openLive({ login: s.user_login, name: s.user_name, userId: s.user_id, stream: s }, list));
  },
  playChannel({ login, name, userId }) {
    if (nav.bigAgainIfDocked('live', login)) return;
    nav.openPlayer(() => player.openLive({ login, name, userId }, []));
  },
  /** opts.startAt: seconds into the video (a clip's "Watch from here"); no resume question then. */
  playVideo(v, opts = {}) {
    if (!opts.startAt && nav.bigAgainIfDocked('video', v.id)) return;
    nav.openPlayer(() => player.openVideo(v, opts));
  },
  /** A clip; list: the clips around it (next/previous, autoplay); channel: { login, name } of the broadcaster. */
  playClip(clip, list = [], channel = {}) {
    if (nav.bigAgainIfDocked('clip', clip.id)) return;
    nav.openPlayer(() => player.openClip(clip, list, channel));
  },
  /**
   * Opening what the corner window already plays (the same channel, video or clip): it gets big again and keeps
   * playing instead of loading again from the start. True when that happened.
   */
  bigAgainIfDocked(kind, id) {
    const c = player.active && player.docked ? player.current : null;
    if (!c || c.kind !== kind || id == null) return false;
    const cur = kind === 'live' ? c.login : kind === 'video' ? c.videoId : c.clip && c.clip.id;
    if (cur == null || String(cur).toLowerCase() !== String(id).toLowerCase()) return false;
    nav.undockPlayer();
    return true;
  },
  openPlayer(start) {
    if (!playerInFront()) playerReturnFocus = document.activeElement;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    start();
  },
  /** Back from the player (Settings → Player "Back keeps playing in a corner"): the corner window over the lists. */
  dockPlayer() {
    player.dock();
    setTimeout(() => nav.pokePollers(), 0);
    if (playerReturnFocus && playerReturnFocus.isConnected) focusEl(playerReturnFocus, { instant: true });
    else { pendingFocus = { index: 0, force: true }; tryPendingFocus(); }
    if (pendingReturnToSignIn) { pendingReturnToSignIn = false; nav.goTop('following'); }
  },
  /** The corner window big again (a tap, Y). */
  undockPlayer() {
    if (!player.docked) return;
    playerReturnFocus = document.activeElement;
    player.undock();
  },
  closePlayer() {
    player.close();
    setTimeout(() => nav.pokePollers(), 0); // back from the player: refresh right away
    // Views that show what was watched (Following's Continue watching) refresh now, after the player saved its position.
    for (const e of stack) if (e.view.onPlayerClosed) setTimeout(() => e.view.onPlayerClosed(), 150);
    if (playerReturnFocus && playerReturnFocus.isConnected) focusEl(playerReturnFocus, { instant: true });
    else { pendingFocus = { index: 0, force: true }; tryPendingFocus(); }
    playerReturnFocus = null;
    if (pendingReturnToSignIn) {
      pendingReturnToSignIn = false;
      nav.goTop('following');
    }
  },

  /**
   * Multi-view with these channels (2–4; from the player's More or "Watch with…" on a live card). Phones get a toast.
   */
  openMulti(channels) {
    if (isPhoneLayout()) { toast('Multi-view needs a bigger screen', 3000); return; }
    if (player.active) { const back = playerReturnFocus; player.close(); playerReturnFocus = back; }
    else playerReturnFocus = document.activeElement;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    multi.open(channels);
  },
  /** Pick followed live channels (up to three) to watch next to c (then multi-view). */
  watchWith(c) {
    if (isPhoneLayout()) { toast('Multi-view needs a bigger screen', 3000); return; }
    const first = tileChannel(c);
    pickLiveChannels({ tiles: [first], onPick: (list) => nav.openMulti([first, ...list]) });
  },
  /** The account's last multi-view set, as the streams of its channels that are live now ([] below two). */
  async resumableMulti() {
    if (isPhoneLayout() || !state.auth.signedIn || !state.auth.user) return [];
    try { return resumableSet(state.settings.multiSets, state.auth.user.id, await followedLive()); } catch { return []; }
  },
  /** "Resume multi-view" (player More, a live card's X menu). */
  async resumeMulti() {
    const list = await nav.resumableMulti();
    if (list.length < 2) { toast('Fewer than two of your last multi-view channels are live', 3000); return; }
    nav.openMulti(list);
  },
  /** B in multi-view (or one tile left): the single player on that channel; back from it returns to the list. */
  leaveMulti(ch) {
    const back = playerReturnFocus;
    multi.close();
    playerReturnFocus = back;
    player.openLive({ login: ch.login, name: ch.name, userId: ch.userId, stream: ch.stream || undefined }, []);
  },
  /** X or a long-press on a card: a live card offers "Watch with…" (TV and tablet); others open the channel page. */
  async cardAction(c) {
    if (!c.live || isPhoneLayout()) { nav.openChannel(c); return; }
    const resume = await nav.resumableMulti();
    const items = [{ label: 'Channel page', value: 'channel' }, { label: 'Watch with… (multi-view)', value: 'multi' }];
    if (resume.length >= 2) items.push({ label: `Resume multi-view (${resume.map((s) => s.user_name || s.user_login).join(', ')})`, value: 'resume' });
    if (hasModal()) return; // something else opened meanwhile
    pickFromList({
      title: c.name,
      items,
      current: 'channel',
      onPick: (v) => {
        if (v === 'multi') nav.watchWith({ login: c.login, name: c.name, userId: c.id });
        else if (v === 'resume') nav.openMulti(resume);
        else nav.openChannel(c);
      },
    });
  },

  /** A channel page (the same channel's page on top is reused). */
  openChannel(c) {
    const top = topEntry();
    if (top && c && c.login && top.view.id === `channel:${String(c.login).toLowerCase()}`) return;
    nav.push(channelView(c));
  },
  /** Whispers → the thread with this person (from the incoming toast; closes the player first). */
  openWhisper(peer) {
    if (player.active) nav.closePlayer();
    if (currentTop !== 'whispers' || stack.length > 1) nav.goTop('whispers');
    if (peer) nav.push(whisperThreadView(peer));
  },
  /** Emote search (o: { query, channel, scope }; see views/emote-search.js). */
  openEmoteSearch(o = {}) { nav.push(emoteSearchView(o)); },
  /** Focus the current section's rail button (B out of a view that keeps the controller, like Drops). */
  focusRail() { focusEl(railButton(currentTop)); },

  /** One sign-in on the TV (covers the player too). */
  signIn() {
    tvSignIn({ onSuccess: () => { if (!playerInFront()) nav.goTop('following'); } });
  },
  /** Fallback: code + QR on another device; the player stays signed out. */
  /** Settings on one of its tabs (account, appearance, player, chat, general, about). */
  openSettings(tab) {
    setSettingsTab(tab);
    nav.goTop('settings');
  },
  phoneSignIn() {
    openSignIn({ onSuccess: () => { if (!playerInFront()) nav.goTop('following'); } });
  },
};

// ---------- input dispatch ----------

function dispatch(action, source) {
  if (hasModal()) { handleModalAction(action, source); return; }

  // Y while an incoming whisper's toast shows: reply (not while typing in the chat composer).
  if (action === Y && whisperReply && Date.now() < whisperReply.until && !document.body.classList.contains('composing')) {
    const { peer, toast: t } = whisperReply;
    whisperReply = null;
    t.remove();
    nav.openWhisper(peer);
    return;
  }
  if (player.docked && action === Y) { nav.undockPlayer(); return; } // the corner window: big again
  if (playerInFront()) { player.handle(action, source); return; }
  if (multi.isOpen) { multi.handle(action, source); return; }

  const entry = topEntry();
  if (entry && entry.view.onAction && entry.view.onAction(action, source)) return;
  if (handleSliderAction(action)) return; // LEFT/RIGHT on a focused slider (Settings → Chat)
  const active = document.activeElement;
  const inRail = rail.contains(active);
  const inContent = entry && entry.host.contains(active);

  if (DIRECTIONS.includes(action)) {
    if (!inRail && !inContent) {
      if (!focusFirst(entry ? entry.host : content)) focusEl(railButton(currentTop), { instant: true });
      return;
    }
    if (inRail && action === RIGHT) {
      if (lastContentFocus && lastContentFocus.isConnected && entry.host.contains(lastContentFocus) && focusables(entry.host).includes(lastContentFocus)) {
        focusEl(lastContentFocus);
      } else {
        focusFirst(entry.host);
      }
      return;
    }
    const scope = inRail ? rail : appEl;
    const next = moveFocus(action, scope);
    if (next && inContent && rail.contains(next)) {
      // Entering the rail always lands on the current section.
      lastContentFocus = active;
      focusEl(railButton(currentTop));
    }
    if (!next && inContent && action === LEFT) {
      lastContentFocus = active;
      focusEl(railButton(currentTop));
    }
    return;
  }

  switch (action) {
    case A: {
      if (!active || active === document.body) { tryPendingFocus(); return; }
      if (active.tagName === 'INPUT' && active.type !== 'range') {
        if (source === 'key') {
          // Physical Enter submits the field.
          active.dispatchEvent(new Event('osk-done'));
          return;
        }
        openKeyboard({
          title: active.dataset.osk || 'Enter text',
          value: active.value,
          onDone: (v) => { active.value = v; active.dispatchEvent(new Event('osk-done')); },
        });
        return;
      }
      active.click();
      return;
    }
    case B: {
      // Touch layouts have no focus to move to the rail: Back goes straight home, then asks to exit.
      const what = resolveBack({ stackDepth: stack.length, inRail: inRail || isTouchLayout(), currentTop });
      if (what === 'pop') nav.pop();
      else if (what === 'to-rail') { if (inContent) lastContentFocus = active; focusEl(railButton(currentTop)); }
      else if (what === 'home') nav.goTop('following', { focusContent: false });
      else if (what === 'exit') askExit();
      return;
    }
    case X: {
      // X on a channel's card opens its channel page (a live one asks first: channel page or multi-view).
      const c = inContent ? channelOfCard(active) : null;
      if (c) nav.cardAction(c);
      return;
    }
    case Y:
      if (['following', 'browse', 'categories'].includes(currentTop) && stack.length === 1) nav.refresh();
      return;
    case LB:
    case RB: {
      const i = TOP_ORDER.indexOf(currentTop);
      const next = TOP_ORDER[(i + (action === RB ? 1 : -1) + TOP_ORDER.length) % TOP_ORDER.length];
      nav.goTop(next);
      return;
    }
    default:
      return;
  }
}

// ---------- touch: swipe between a channel's tabs, pull to refresh ----------

const isChannelPage = (e) => !!(e && String(e.view.id || '').startsWith('channel:'));
/** Lists that refresh: the sections Y refreshes, and a channel page. */
const refreshable = () => {
  const e = topEntry();
  if (!e || playerInFront() || hasModal()) return false;
  if (e.view.canRefresh) return e.view.canRefresh(); // Search: only with results
  return (stack.length === 1 && ['following', 'browse', 'categories'].includes(currentTop)) || isChannelPage(e);
};
function installTouchGestures() {
  bindTouchSwipe(content, {
    // Sideways scrollers (the tab strip on a phone, filter pills) keep their own swipes.
    skip: (e) => !!(e.target.closest && e.target.closest('.channel-tabs, .pills, .po-row, .cw-row, input, .slider')),
    onSwipe: (dir) => {
      const e = topEntry();
      const step = tabStepForSwipe(dir);
      if (!step || !e || playerInFront() || hasModal()) return;
      // A view with tabs (a channel page, Settings) steps through them.
      if (e.view.stepTab && e.view.showTab) { e.view.stepTab(step > 0 ? 1 : -1); return; }
      // A phone's top sections (Following, Browse, ...): the next or previous one of the bottom tab bar, no wrap.
      if (isPhoneLayout() && stack.length === 1) {
        const order = [...rail.querySelectorAll('.rail-items [data-view]')].filter((b) => b.offsetParent !== null).map((b) => b.dataset.view);
        const i = order.indexOf(currentTop);
        const next = i >= 0 ? order[i + step] : null; // Whispers (from the avatar menu) isn't in the bar
        if (next) nav.goTop(next);
      }
    },
  });
  const pull = el('div', { id: 'pull-refresh', 'aria-hidden': 'true' }, el('span', { class: 'pull-refresh-icon' }, '\u21BB'));
  appEl.append(pull);
  bindPullToRefresh(content, pull, {
    enabled: refreshable,
    onRefresh: () => {
      if (!refreshable()) return;
      const e = topEntry();
      if (e.view.refreshNow) e.view.refreshNow(); else nav.refresh();
      toast('Refreshed', 1200);
    },
  });
}

// ---------- exit ----------

let exiting = false;
function exitNow() {
  if (exiting) return;
  exiting = true;
  quitWithCleanup([
    () => player && player.watcher.shutdown(), // delete the EventSub subscription
    () => whispers().watcher.shutdown(), // and the whispers one
    () => player && player.chat.leave(),
    () => player && player.saveResume(), // where this VOD was, for next time
    () => flushRemovals(), // Continue watching removals still waiting out their Undo toast
    () => flushSettings(), // a slider moved in the last moment
  ], () => window.lurkbox.quit(), 500);
}

function askExit() {
  if (!state.settings.confirmExit) { exitNow(); return; }
  const m = openModal({
    title: 'Exit Lurkbox?',
    class: 'exit-modal',
    content: el('div', { class: 'row' },
      button('Exit', () => { m.close(); exitNow(); }, { class: 'primary exit-yes' }),
      button('Cancel', () => m.close(), { class: 'exit-no' })),
    focus: '.exit-yes',
    onAction(action) {
      if (action === B) { m.close(); exitNow(); return true; } // B, B exits quickly
      return false;
    },
  });
}

// ---------- rail ----------

const ICONS = {
  following: '<path d="M12 21s-7.5-4.6-9.5-9.2C1 8.3 3.2 4.5 6.9 4.5c2.1 0 3.6 1.2 5.1 3 1.5-1.8 3-3 5.1-3 3.7 0 5.9 3.8 4.4 7.3C19.5 16.4 12 21 12 21z"/>',
  browse: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
  categories: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="9" rx="1"/><rect x="3" y="15" width="7" height="6" rx="1"/><rect x="14" y="15" width="7" height="6" rx="1"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>',
  // A speech bubble with three dots (a private message).
  whispers: '<path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/><path d="M8 11h.01M12 11h.01M16 11h.01"/>',
  // A gift box (a drop reward).
  drops: '<rect x="4" y="11" width="16" height="10" rx="1.5"/><path d="M12 11v10M4 15h16M12 11c-1.5-3-5-4-5-1.5S10 11 12 11zM12 11c1.5-3 5-4 5-1.5S14 11 12 11z"/>',
  // Gear (Feather "settings" icon, MIT licence).
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
};
const labels = () => ({ following: t('Following'), browse: t('Browse'), categories: t('Categories'), search: t('Search'), whispers: t('Whispers'), drops: t('Drops'), settings: t('Settings') });

function buildRail() {
  rail.replaceChildren(
    el('div', { class: 'brand' }, mascotEl('brand-mark'), el('span', { class: 'brand-name' }, 'Lurkbox')),
    el('button', { class: 'rail-item rail-account focusable', type: 'button', dataset: { view: 'account' }, onclick: () => accountMenu(nav) }),
    el('div', { class: 'rail-items' }, TOP_ORDER.map((id) => el('button', {
      class: 'rail-item focusable',
      type: 'button',
      dataset: { view: id },
      onclick: () => nav.goTop(id),
    },
    el('span', { class: 'rail-icon', html: `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>` }),
    el('span', { class: 'rail-label' }, labels()[id])))),
    el('div', { class: 'rail-user' }));
  appbar.replaceChildren(
    mascotEl('brand-mark'),
    el('h1', { class: 'appbar-title' }, labels()[currentTop] || 'Lurkbox'),
    el('button', { class: 'appbar-account focusable', type: 'button', 'aria-label': 'Account', onclick: () => accountMenu(nav) }));
  updateRailUser();
}

function updateRailUser() {
  const u = rail.querySelector('.rail-user');
  if (u) u.textContent = '';
  const b = rail.querySelector('.rail-account');
  if (!b) return;
  const me = state.auth.accounts && state.auth.accounts.find((a) => a.id === state.auth.active);
  b.hidden = !(state.auth.accounts && state.auth.accounts.length);
  b.replaceChildren(avatar(me), el('span', { class: 'rail-label' }, me ? (me.display_name || me.login) : 'Sign in'));
  const ab = appbar.querySelector('.appbar-account');
  if (ab) { ab.hidden = b.hidden; ab.replaceChildren(avatar(me)); }
  updateWhisperBadge();
}

/** The unread dot: on the rail's Whispers item, and on the phone's account button (Whispers is in its menu there). */
function updateWhisperBadge() {
  const n = whispers().unread();
  for (const node of [railButton('whispers'), appbar.querySelector('.appbar-account')]) {
    if (!node) continue;
    node.classList.toggle('has-unread', n > 0);
    if (node.dataset.view === 'whispers') node.setAttribute('aria-label', n ? `Whispers, ${n} unread` : 'Whispers');
  }
}

// ---------- whispers: the incoming toast ----------

let whisperReply = null; // { peer, until, toast } while the toast offers Y to reply

function onIncomingWhisper({ peer, message, open }) {
  if (open && !playerInFront()) return; // its thread is on screen
  // "Video only when unfocused": no toast over the video while another app has focus (the dot still shows).
  if (playerInFront() && blurredAt !== null && state.settings.videoOnlyUnfocused !== false) return;
  const ms = 6000;
  const preview = Array.from(message.text).slice(0, 90).join('') + (Array.from(message.text).length > 90 ? '…' : '');
  const reply = () => { if (whisperReply) { whisperReply.toast.remove(); whisperReply = null; } nav.openWhisper(peer); };
  const t = toast(el('span', { class: 'whisper-toast-body' },
    el('span', { class: 'whisper-toast-from' }, `Whisper from ${peer.name}`),
    el('span', { class: 'whisper-toast-text' }, preview),
    el('button', { class: 'undo-toast-btn', type: 'button', tabindex: '-1', onclick: reply }, hint('{Y} '), 'Reply')), ms, 'whisper-toast');
  whisperReply = { peer, until: Date.now() + ms, toast: t };
}

// ---------- startup ----------

let input;
let player;
/** The player on screen (open and not the corner window): it takes the input. */
function playerInFront() { return !!(player && player.active && !player.docked); }
let multi;

// Window/taskbar icon follows the theme (desktop mode; Gamescope ignores it).
let iconTimer = null;
window.addEventListener('themechange', () => {
  clearTimeout(iconTimer);
  iconTimer = setTimeout(async () => {
    try {
      if (window.lurkbox.setWindowIcon) await window.lurkbox.setWindowIcon(await iconDataUrl(256));
    } catch (e) {
      console.warn('[icon] could not render the themed icon', e.message);
    }
  }, 300);
});

keepFocusOutOfFrames({ isMouse: () => !!input && input.mode.mode === 'mouse' });
let pendingReturnToSignIn = false;

async function start() {
  await initState();
  if (!state.info.touch) startAlerts();
  // Demo mode (README screenshots; desktop LURKBOX_DEMO=1): fake clock, chat and emote APIs, no network. See demo/.
  if (state.info.demo) (await import('./demo/install.js')).installDemo(window, state.info.demo);
  setLanguage(resolveLanguage(state.settings.language));
  applyTheme(state.settings.theme);
  applyDisplay();
  installLayout(); // TV, tablet or phone (Settings → Layout; Auto is TV on the desktop)
  window.addEventListener('resize', applyDisplay); // the Twitch chat panel width depends on the window width
  document.body.classList.toggle('windowed', !!state.info.windowed);
  const watcher = new RaidWatcher();
  player = new Player({ nav, watcher });
  multi = new MultiView({ watcher, onExit: (ch) => nav.leaveMulti(ch), signIn: () => nav.signIn() });
  window.__lurkbox = { nav, player, multi, watcher, state, dispatch }; // for debugging from DevTools

  input = new Input(dispatch);
  // The touch layouts start (and switch) in touch mode: no focus ring until a key or D-pad is pressed.
  if (isTouchLayout()) input.mode.set('touch');
  window.addEventListener('layoutchange', (e) => { if (e.detail !== 'tv' && input.mode.mode === 'pad' && !gamepadConnected()) input.mode.set('touch'); });
  input.onRelease = (a) => { if (playerInFront() && !hasModal()) player.release(a); };
  installMarquee();
  installImmersive(); // Android: full screen in the player, and everywhere with the setting
  input.allowUnfocused = !!state.settings.inputWhenUnfocused;

  buildRail();
  installTouchGestures();
  // Whispers: their own EventSub connection while signed in, for as long as Lurkbox runs.
  const ws = whispers();
  ws.addEventListener('change', updateWhisperBadge);
  ws.addEventListener('incoming', (e) => onIncomingWhisper(e.detail));
  ws.sync();
  setChannelOpener((c) => nav.cardAction(c)); // a long-press on a stream card

  // After a player sign-in, reload the embed so it picks up the twitch.tv session.
  onPlayerLogin(() => {
    const c = player.current;
    if (!player.active || !c) return;
    player.embed = null;
    if (c.kind === 'live') player.openLive({ login: c.login, name: c.name, userId: c.userId, stream: c.stream });
    else if (c.video) player.openVideo(c.video);
  });

  // Video only while unfocused (player screen only); focus events come from the main process.
  const unfocused = new UnfocusedMode({ onChange: (on) => document.body.classList.toggle('video-only', on) });
  unfocused.setEnabled(state.settings.videoOnlyUnfocused !== false);
  // Quality while in the background: after 3 s unfocused, the direct engine drops to the chosen cap.
  const background = new UnfocusedMode({ delay: 3000, onChange: (on) => { player.setBackground(on); multi.setBackground(on); } });
  window.lurkbox.onWindowFocus((f) => { unfocused.setFocus(f); background.setFocus(f); blurredAt = f ? null : Date.now(); if (f) nav.pokePollers(); });
  // The host's media buttons (Android's picture-in-picture window, the desktop's media keys): play/pause the open player.
  if (window.lurkbox.onMediaAction) {
    window.lurkbox.onMediaAction((action) => {
      if (multi.isOpen) { multi.mediaAction(action); return; }
      if (!player.active || !player.embed) return;
      if (action === 'stop') { nav.closePlayer(); return; } // the audio-only notification's Stop
      const paused = !!player.embed.isPaused();
      if (action === 'toggle-pause' || (action === 'pause' && !paused) || (action === 'play' && paused)) player.togglePause();
    });
  }
  setInterval(() => nav.pokePollers(), 5000); // re-check pause conditions (modal, player, long blur)
  onState(() => {
    unfocused.setEnabled(state.settings.videoOnlyUnfocused !== false);
    player.applyBackground(); // the setting may have changed
    if (multi.isOpen) multi.applyAll();
  });

  let hadClientId = state.auth.hasClientId;
  onState((what) => {
    if (input) input.allowUnfocused = !!state.settings.inputWhenUnfocused;
    applyDisplay();
    applyLayout();
    if (resolveLanguage(state.settings.language) !== currentLanguage()) { setLanguage(resolveLanguage(state.settings.language)); buildRail(); }
    updateRailUser();
    if (what === 'account') {
      player.watcher.kick(); // move the raid subscription to the new account
      if (!playerInFront()) nav.goTop('following');
      return;
    }
    if (what === 'signin') {
      if (state.auth.signedIn) {
        if (!playerInFront()) nav.goTop('following');
      } else if (currentTop === 'settings') {
        nav.refresh();
      } else {
        toast('Signed out. Please sign in again.', 5000, 'warn');
        if (playerInFront()) pendingReturnToSignIn = true;
        else nav.goTop('following');
      }
    } else if (what === 'settings' && hadClientId !== state.auth.hasClientId) {
      hadClientId = state.auth.hasClientId;
      if (currentTop !== 'settings') nav.refresh();
    }
  });

  if (state.auth.accounts && state.auth.accounts.length >= 2 && state.settings.profilePicker === 'ask' && !state.info.startChannel && !state.info.startVod) {
    nav.goTop('following');
    await whosWatching();
  } else if (!state.auth.hasClientId) {
    nav.openSettings('account');
    toast('Add a Twitch Client ID to get started', 6000, 'warn');
  } else {
    nav.goTop('following');
  }

  if (state.info.startChannel) nav.playChannel({ login: state.info.startChannel, name: state.info.startChannel });
  if (state.info.startVod) {
    let v = { id: state.info.startVod, title: '', user_login: '', user_name: '', user_id: null };
    if (state.auth.signedIn) { try { v = (await tw.videoById(state.info.startVod)) || v; } catch { /* keep the stub */ } }
    nav.playVideo(v);
  }
  // Channels opened from the Lurkbox Decky plugin (a clicked go-live toast; src/main/open-request.js).
  const openRequested = (r) => {
    // A video from Google TV's Continue watching row (home-row.js): from where it was left.
    if (r && r.video) {
      console.info(`[open] video ${r.video}`);
      (async () => {
        let v = { id: r.video, title: '', user_login: '', user_name: '', user_id: null };
        if (state.auth.signedIn) { try { v = (await tw.videoById(r.video)) || v; } catch { /* keep the stub */ } }
        nav.playVideo(v, r.t > 0 ? { startAt: r.t } : {});
      })();
      return;
    }
    if (!r || !r.channel) return;
    console.info(`[open] ${r.channel}`);
    if (player.active && player.current && player.current.kind === 'live' && player.current.login === r.channel) { nav.bigAgainIfDocked('live', r.channel); return; }
    nav.playChannel({ login: r.channel, name: r.name || r.channel });
  };
  window.lurkbox.onOpenChannel(openRequested);
  // Drops auto-claim (the host checks Twitch's inventory page in the background).
  if (window.lurkbox.onDropsEvent) window.lurkbox.onDropsEvent((ev) => { if (ev && ev.type === 'claimed') toast(`Drop claimed: ${ev.name}`, 5000); });
  window.lurkbox.openReady().then(openRequested).catch(() => {});
  startHomeRow().catch(() => {}); // Google TV's Continue watching row (Android TV)
  startUpdates(); // a newer Lurkbox on GitHub: a toast once per version, and Settings → About
  console.log(`[lurkbox] ready (signedIn=${state.auth.signedIn}, clientId=${state.auth.hasClientId})`);
}

start().catch((e) => {
  console.error('[lurkbox] startup failed', e);
  document.body.append(el('pre', { class: 'fatal' }, `Lurkbox failed to start:\n${e.stack || e}`));
});
