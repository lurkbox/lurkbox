import { el, button, toast } from '../ui.js';
import { mascotEl } from '../mascot.js';
import { hint } from '../input.js';
import { state, saveSettings, onAccountRemoved } from '../state.js';
import { tw, setFollowedCache, followedChannels, followsAge, usersByIds, lastLive, lastLiveKnown, ApiError, followedCategories, onCategoryFollowsChanged } from '../api.js';
import { KeyedGrid, streamCard, gameCard, continueCard, errorState, listSort, sortChip, withGameHeaders, gameHeader } from '../grid.js';
import { pickFromList } from '../modal.js';
import { focusEl, scrollToFocus } from '../focus.js';
import { loadContinueWatching, scheduleRemoval, undoRemoval, UNDO_MS } from '../continue-watching.js';
import { LIVE_SORTS, sortStreams } from '../../shared/sorts.js';
import { mergeFollows, sortOffline, SORTS, fmtAgo } from '../follows.js';
import { Poller } from '../refresher.js';
import { checkSubs, paintSubBadge, paintSubBadges } from '../social-ui.js';
import { categoryStreamsView } from './categories.js';

// Last data shown, per account, so coming back to Following paints instantly instead of flashing "Loading…".
let lastShown = null;
let lastCw = null;
const INITIAL_FOCUS_CAP_MS = 3000;
onAccountRemoved(() => { lastShown = null; lastCw = null; });

export function welcome(nav) {
  return el('div', { class: 'welcome' },
    mascotEl('welcome-mascot'),
    el('h1', { class: 'welcome-title' }, 'Lurkbox'),
    el('p', { class: 'welcome-sub' }, state.auth.needsReauth
      ? 'Lurkbox now asks for a few more permissions. Please sign in again.'
      : 'A couch and controller client for Twitch'),
    el('div', { class: 'welcome-actions' },
      button('Sign in with Twitch', () => nav.signIn(), { class: 'primary big welcome-signin' }),
      window.lurkbox.tvSignIn ? button('Sign in with your phone instead', () => nav.phoneSignIn()) : null,
      button('Watch a channel by name', () => nav.goTop('search')),
      button('Settings', () => nav.openSettings('account'))),
    el('p', { class: 'hint' }, window.lurkbox.tvSignIn
      ? 'You sign in once, here on the TV: the twitch.tv login, then Authorize for Lurkbox. That covers your follows, raids, and your subs and Turbo in the player.'
      : 'You sign in with your phone: scan the code, then Authorize for Lurkbox. That covers your follows, raids and chat.'));
}

function offlineTile(f, user, onSelect, onFocus) {
  const last = f.lastLive ? `Last live ${fmtAgo(f.lastLive)}` : 'Offline';
  return el('button', { class: 'card card-offline focusable', type: 'button', onclick: () => onSelect(f), onfocus: () => onFocus(f) },
    el('div', { class: 'card-avatar' }, el('img', { src: (user && user.profile_image_url) || '', alt: '', loading: 'lazy' })),
    el('div', { class: 'card-body' },
      el('div', { class: 'card-title' }, (user && user.display_name) || f.broadcaster_name || f.broadcaster_login),
      el('div', { class: 'card-meta last-live' }, last)));
}

export function followingView() {
  let poller = null;
  return {
    id: 'following',
    title: 'Following',
    destroy() {
      if (poller) { poller.stop(); this.nav && this.nav.unregisterPoller(poller); }
      if (this.offCats) this.offCats();
      if (this.finishInitial) this.finishInitial();
    },
    onPlayerClosed() { if (this.refreshCw) this.refreshCw(); },
    onAction(action) {
      if (action === 'X' && this.cwRemove && this.cwRemove()) return true; // X on a Continue watching card: remove it
      if (action === 'Y' && this.cwUndo && this.cwUndo()) return true; // while the Undo toast shows
      if (action === 'Y' && this.inCw && this.inCw()) return true; // the row has no sort (most recent first)
      if (action !== 'Y' || !this.cycleSort) return false;
      this.cycleSort();
      return true;
    },
    mount(host, nav) {
      this.nav = nav;
      if (!state.auth.hasClientId) { host.append(errorState(new ApiError('NO_CLIENT_ID'), nav)); return; }
      if (!state.auth.signedIn) { host.append(welcome(nav)); return; }

      let sort = state.settings.followSort || 'recent';
      const offChip = sortChip(() => cycleOffline());
      const liveSort = listSort({ key: 'liveSort', sorts: LIVE_SORTS, onChange: () => paintLive({ keepPosition: true }) });
      const status = el('span', { class: 'refresh-status' });
      const liveGridEl = el('div', { class: 'grid grid-live' });
      const offGridEl = el('div', { class: 'grid grid-offline' });
      const liveEmpty = el('p', { class: 'empty', hidden: true }, 'Nobody you follow is live right now.');
      // Continue watching: above Live, only when there is something to continue.
      // The header's chip says how to remove (like the sort chips); a tap or click removes the focused card, else explains.
      const cwChip = el('button', { class: 'sort-chip cw-chip', type: 'button', tabindex: '-1', 'aria-label': 'Remove from Continue watching', onclick: () => { if (!this.cwRemove()) toast(document.body.classList.contains('touch-ui') ? 'Tap ✕ on a card, or long-press it' : 'Press X on a card, or click its ✕', 2500); } },
        hint('{X} remove'), el('span', { class: 'cw-chip-touch' }, '✕ remove'));
      const cwTitle = el('h2', { class: 'section-title cw-title', hidden: true }, 'Continue watching ', cwChip);
      const cwGridEl = el('div', { class: 'grid cw-row hscroll', hidden: true });
      // Followed categories (twitch.tv's own list): one sideways row under Live, only when there are some.
      const catTitle = el('h2', { class: 'section-title cat-title', hidden: true }, 'Categories');
      const catGridEl = el('div', { class: 'grid cat-row hscroll', hidden: true });
      host.append(
        el('header', { class: 'view-header' }, el('h1', {}, 'Following'), hint('{X} channel page'), status),
        cwTitle, cwGridEl,
        el('h2', { class: 'section-title live-title' }, 'Live ', liveSort.chip),
        liveGridEl, liveEmpty,
        catTitle, catGridEl,
        el('h2', { class: 'section-title offline-title' }, 'Offline ', offChip.el),
        offGridEl);
      const cached = lastShown && lastShown.account === state.auth.active ? lastShown : null;
      if (!cached) liveGridEl.append(el('div', { class: 'loading' }, 'Loading…'));

      let liveList = [];
      let follows = [];
      let users = new Map();
      // The player's next/previous channel follows the order on screen.
      let liveSorted = [];
      const live = new KeyedGrid(liveGridEl, {
        key: (s) => (s.header ? s.id : s.user_id),
        render: (s) => (s.header ? gameHeader(s) : streamCard(s, (x) => nav.playStream(x, liveSorted))),
      });
      const paintLive = (opts) => {
        liveSorted = sortStreams(liveList, liveSort.value);
        live.set(liveSort.value === 'game' ? withGameHeaders(liveList) : liveSorted, opts);
        paintSubBadges(liveGridEl);
      };
      let cwItems = new Map();
      const cwPlay = (it) => {
        const cur = cwItems.get(it.id) || it; // the newest position (a refreshed card keeps its first click handler)
        nav.playVideo(cur.video, { startAt: cur.position }); // Continue: no "Resume?" question
      };
      const cwMenu = (it) => {
        const cur = cwItems.get(it.id) || it;
        const v = cur.video;
        const items = [{ value: 'remove', label: 'Remove from Continue watching' }];
        if (v.user_login) items.push({ value: 'channel', label: `${v.user_name || v.user_login}'s channel page` });
        pickFromList({
          title: v.title || 'Continue watching',
          items,
          onPick: (what) => {
            if (what === 'channel') { nav.openChannel({ login: v.user_login, id: v.user_id, name: v.user_name }); return; }
            cwRemoveItem(cur);
          },
        });
      };
      // Remove (X, the card's ✕, or the long-press menu): the card goes at once; an Undo toast (Y, or its button)
      // brings it back for a few seconds before the position is forgotten (continue-watching.js scheduleRemoval).
      let undoable = null; // { item, toast }
      const cwRemoveItem = (it) => {
        const cur = cwItems.get(it.id) || it;
        cwGen++;
        scheduleRemoval(cur.id);
        cwItems.delete(cur.id);
        paintCw([...cwItems.values()], { keepPosition: true });
        if (undoable && undoable.toast) undoable.toast.remove();
        const t = toast(el('span', { class: 'undo-toast-body' },
          `Removed “${cur.video.title || 'video'}” from Continue watching`,
          el('button', { class: 'undo-toast-btn', type: 'button', tabindex: '-1', onclick: () => this.cwUndo() }, hint('{Y} '), 'Undo')), UNDO_MS - 400, 'undo-toast');
        undoable = { item: cur, toast: t };
        setTimeout(() => { if (undoable && undoable.item === cur) undoable = null; }, UNDO_MS - 400);
      };
      this.cwUndo = () => {
        if (!undoable) return false;
        const { item, toast: t } = undoable;
        undoable = null;
        if (t) t.remove();
        if (!undoRemoval(item.id)) return true;
        cwGen++;
        paintCw([...cwItems.values(), item].sort((a, b) => b.at - a.at));
        const back = cwGridEl.querySelector(`[data-cw-id="${item.id}"]`);
        if (back && document.body.classList.contains('input-pad')) focusEl(back, { instant: true });
        toast('Back in Continue watching', 1500);
        return true;
      };
      const cw = new KeyedGrid(cwGridEl, { key: (it) => it.id, render: (it) => continueCard(it, cwPlay, cwMenu, cwRemoveItem) });
      const paintCw = (items, opts) => {
        lastCw = { account: state.auth.active, items };
        cwItems = new Map(items.map((it) => [it.id, it]));
        const empty = !items.length;
        // Leaving the row empty with focus in it: focus goes to the first live card (or whatever is first).
        const hadFocus = cwGridEl.contains(document.activeElement);
        cw.set(items, opts);
        cwTitle.hidden = empty;
        cwGridEl.hidden = empty;
        if (empty && hadFocus) { const n = host.querySelector('.grid:not([hidden]) .focusable'); if (n) focusEl(n, { instant: true }); }
        else if (hadFocus && cwGridEl.contains(document.activeElement)) scrollToFocus(document.activeElement, true); // the card moved (just watched: first)
      };
      // One load at a time; a refresh asked for meanwhile runs after it. A load that started before a Remove is
      // thrown away (it may still have the removed VOD) and done again.
      let cwLoading = false;
      let cwAgain = false;
      let cwGen = 0;
      const refreshCw = async () => {
        if (cwLoading) { cwAgain = true; return; }
        cwLoading = true;
        try {
          do {
            cwAgain = false;
            const gen = cwGen;
            const items = await loadContinueWatching();
            if (gen !== cwGen) cwAgain = true;
            else if (host.isConnected) paintCw(items);
          } while (cwAgain && host.isConnected);
        } catch (e) { console.warn('[cw] load failed', e); } finally { cwLoading = false; }
      };
      this.cwRemove = () => { const c = document.activeElement && cwGridEl.contains(document.activeElement) ? document.activeElement.closest('[data-cw-id]') : null; if (c && cwItems.has(c.dataset.cwId)) cwRemoveItem(cwItems.get(c.dataset.cwId)); return !!c; };
      this.refreshCw = refreshCw;
      this.inCw = () => cwGridEl.contains(document.activeElement);
      const cachedCw = lastCw && lastCw.account === state.auth.active ? lastCw : null;
      if (cachedCw) paintCw(cachedCw.items);
      const initialCw = refreshCw();

      const cats = new KeyedGrid(catGridEl, { key: (g) => g.id, render: (g) => gameCard(g, (x) => nav.push(categoryStreamsView(x))) });
      const paintCats = (items) => {
        const list = items || [];
        const hadFocus = catGridEl.contains(document.activeElement);
        cats.set(list, { keepPosition: true });
        catTitle.hidden = catGridEl.hidden = !list.length;
        if (!list.length && hadFocus) { const n = host.querySelector('.grid:not([hidden]) .focusable'); if (n) focusEl(n, { instant: true }); }
      };
      const loadCats = () => followedCategories().then((items) => { if (host.isConnected) paintCats(items); }).catch(() => {});
      this.offCats = onCategoryFollowsChanged(loadCats);
      const initialCats = loadCats();

      // Hold initial focus until every section has finished its first load so a fast Categories
      // row does not take the cursor before Continue watching or Live paint above it.
      let finishChannels = null;
      let capTimer = null;
      let cappedBeforeChannels = false;
      let userMoved = false;
      const onHostFocus = (e) => {
        if (!cappedBeforeChannels) return;
        if (e.target !== catGridEl.querySelector('.focusable')) userMoved = true;
      };
      const stopCapTracking = () => {
        cappedBeforeChannels = false;
        host.removeEventListener('focusin', onHostFocus);
        host.removeEventListener('lurkbox-focus', onHostFocus);
      };
      if (!cached) {
        host.setAttribute('aria-busy', 'true');
        const channels = new Promise((resolve) => { finishChannels = resolve; });
        const settled = Promise.allSettled([initialCw, initialCats, channels]);
        const cap = new Promise((resolve) => {
          capTimer = setTimeout(() => {
            capTimer = null;
            if (finishChannels) {
              cappedBeforeChannels = true;
              host.addEventListener('focusin', onHostFocus);
              host.addEventListener('lurkbox-focus', onHostFocus);
            }
            resolve();
          }, INITIAL_FOCUS_CAP_MS);
        });
        Promise.race([settled, cap]).then(() => {
          clearTimeout(capTimer);
          capTimer = null;
          host.removeAttribute('aria-busy');
        });
      }
      this.finishInitial = () => {
        clearTimeout(capTimer);
        capTimer = null;
        stopCapTracking();
        if (finishChannels) { finishChannels(); finishChannels = null; }
      };

      let focusTimer = null;
      const onTileFocus = (f) => {
        clearTimeout(focusTimer);
        if (f.lastLive !== undefined) return;
        focusTimer = setTimeout(async () => { // lazy: only the focused tile, debounced
          try {
            f.lastLive = await lastLive(f.broadcaster_id);
            const n = offGridEl.querySelector(`[data-k="${f.broadcaster_id}"] .last-live`);
            if (n) n.textContent = f.lastLive ? `Last live ${fmtAgo(f.lastLive)}` : 'Offline';
          } catch { /* ignore */ }
        }, 350);
      };
      const offline = new KeyedGrid(offGridEl, {
        key: (f) => f.broadcaster_id,
        render: (f) => offlineTile(f, users.get(f.broadcaster_id), (x) => nav.openChannel({ login: x.broadcaster_login, id: x.broadcaster_id, name: x.broadcaster_name }), onTileFocus),
      });

      const paintOffline = (offList, opts) => {
        const known = lastLiveKnown();
        for (const f of offList) if (known.has(f.broadcaster_id)) f.lastLive = known.get(f.broadcaster_id);
        offChip.set((SORTS.find((s) => s.value === sort) || SORTS[0]).label);
        offline.set(sortOffline(offList, sort, known), opts);
        paintSubBadges(offGridEl);
      };
      // Sub badges: one check per followed channel (Helix has no list), cached for an hour (social.js SubChecker).
      let subsRunning = false;
      const checkSubBadges = () => {
        if (subsRunning) return;
        subsRunning = true;
        checkSubs(follows.map((f) => f.broadcaster_id), {
          cancelled: () => !host.isConnected,
          onResult: (id, sub) => { for (const c of host.querySelectorAll(`.grid [data-k="${CSS.escape(id)}"]`)) paintSubBadge(c, sub); },
        }).catch(() => {}).finally(() => { subsRunning = false; });
      };
      const cycleOffline = () => {
        const i = SORTS.findIndex((s) => s.value === sort);
        sort = SORTS[(i + 1) % SORTS.length].value;
        saveSettings({ followSort: sort });
        toast(`Sorted: ${SORTS.find((s) => s.value === sort).label}`, 1500);
        paintOffline(mergeFollows(follows, liveList).offline, { keepPosition: true }); // stay where you are
      };
      // Y sorts the section that has focus: Offline when on an offline channel, else Live.
      this.cycleSort = () => (offGridEl.contains(document.activeElement) ? cycleOffline() : liveSort.cycle());

      const applyResult = (r) => {
        const firstCat = cappedBeforeChannels ? catGridEl.querySelector('.focusable') : null;
        const moveFromAutoCat = cappedBeforeChannels && !userMoved && firstCat && document.activeElement === firstCat;
        stopCapTracking();
        lastShown = { account: state.auth.active, streams: r.streams, follows: r.follows, users: r.users };
        liveGridEl.querySelector('.loading')?.remove();
        liveList = r.streams;
        follows = r.follows;
        users = r.users;
        setFollowedCache(liveList);
        paintLive();
        liveEmpty.hidden = liveList.length > 0;
        paintOffline(mergeFollows(follows, liveList).offline);
        if (moveFromAutoCat && liveList.length && host.isConnected && !host.hidden) {
          const firstLive = liveGridEl.querySelector('.focusable');
          if (firstLive) focusEl(firstLive, { instant: true });
        }
        checkSubBadges();
        if (finishChannels) { finishChannels(); finishChannels = null; }
        else refreshCw(); // also after the player: a finished VOD drops off, a new one comes in
      };
      let first = true;
      poller = new Poller({
        intervalMs: (Number(state.settings.refreshInterval) || 15) * 1000,
        canRun: () => nav.canPoll(),
        isBusy: (idleMs) => nav.isNavigating(idleMs),
        onStatus: (s) => {
          if (s !== 'ok') {
            stopCapTracking();
            if (finishChannels) { finishChannels(); finishChannels = null; }
          }
          status.textContent = s === 'offline' ? 'Offline, retrying…' : s === 'ratelimited' ? 'Rate limited, waiting…' : '';
        },
        load: async () => {
          // follows: at most every 10 min, or when entering if older than 2 min
          const maxAge = first ? 2 * 60 * 1000 : 10 * 60 * 1000;
          const [streams, fl] = await Promise.all([tw.followedStreams(), followsAge() > maxAge ? followedChannels({ maxAgeMs: 0 }) : followedChannels()]);
          first = false;
          const merged = mergeFollows(fl, streams.items);
          const u = await usersByIds(merged.offline.map((f) => f.broadcaster_id)).catch(() => users);
          return { streams: streams.items, follows: fl, users: u };
        },
        apply: applyResult,
      });
      if (cached) applyResult(cached);
      nav.registerPoller(poller);
      poller.start({ shown: !!cached });
    },
  };
}
