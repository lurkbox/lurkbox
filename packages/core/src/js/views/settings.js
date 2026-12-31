import { whispers } from '../whispers.js';
import { t, LANGUAGES } from '../i18n.js';
import { el, button, toast } from '../ui.js';
import { state, saveSettings, QUALITY_OPTIONS, RAID_DELAYS, THEMES, applyTheme, SCREEN_MARGINS, UI_SCALES } from '../state.js';
import { pickFromList, confirmDialog } from '../modal.js';
import { openKeyboard } from '../osk.js';
import { customThemeView } from './custom-theme.js';
import { playerSignIn } from '../player-login.js';
import { switchTo, addAccount, avatar } from '../accounts.js';
import { tvSignIn } from '../auth.js';
import { scheduleSteamArt, restoreSteamArt } from '../steam-art.js';
import { SORTS } from '../follows.js';
import { LIVE_SORTS } from '../../shared/sorts.js';
import { clearSearches, searchesFor } from '../../shared/search-history.js';
import { chatSettingsRows } from './settings-chat.js';
import { LAYOUT_MODES, LAYOUT_LABELS } from '../../shared/layout-mode.js';
import { subscriptionsView, blockedView } from '../social-ui.js';
import { hasUpdates, updateRow } from '../updates.js';
import { showAlert } from '../live-alerts.js';
import { LIVE_POSITIONS, LIVE_DURATIONS } from '../../shared/settings.js';
import { goLiveRows } from './settings-golive.js';
import { LT, RT, hint } from '../input.js';
import { focusEl } from '../focus.js';
import { fuzzyScore } from '../../shared/fuzzy.js';

function row(label, control, help) {
  return el('div', { class: 'setting-row' },
    el('div', { class: 'setting-label' }, el('div', {}, label), help ? el('div', { class: 'setting-help' }, help) : null),
    el('div', { class: 'setting-control' }, control));
}

const TAB_IDS = ['account', 'appearance', 'player', 'chat', 'general', 'about'];
function settingsTabs() {
  const labels = { account: t('Account'), appearance: t('Appearance'), player: t('Player'), chat: t('Chat'), general: t('General'), about: t('About') };
  return TAB_IDS.map((value) => ({ value, label: labels[value] }));
}
const validTab = (v) => (TAB_IDS.includes(v) ? v : 'account');
let lastTab = 'account';
let lastQuery = ''; // Settings search, kept while the view re-renders (a toggle redraws the whole view)

/** The tab Settings opens on next (nav.openSettings: Manage accounts, Settings → About). */
export function setSettingsTab(tab) { lastTab = validTab(tab); }

export function settingsView() {
  return {
    id: 'settings',
    title: t('Settings'),
    tab: lastTab,
    initialFocus: '.settings-tabs .channel-tab.selected', // the tab it opens on, so LT/RT and Down start there
    onAction(action) {
      if ((action === LT || action === RT) && this.showTab) { this.stepTab(action === RT ? 1 : -1); return true; }
      return false;
    },
    /** The next or previous tab (LT/RT, a swipe). */
    stepTab(dir) {
      const i = TAB_IDS.indexOf(this.tab);
      // A swipe doesn't move the focus ring onto the tab (the ring is the controller's cursor).
      this.showTab(TAB_IDS[(i + dir + TAB_IDS.length) % TAB_IDS.length], { focusTab: !document.body.classList.contains('input-touch') });
    },
    mount(host, nav) {
      const s = state.settings;
      const defaults = state.info.defaults || {};
      const rerender = () => nav.refresh();

      // Google TV's Continue watching row (Android TV): filled in once the host says whether it's a TV.
      const homeRowSetting = () => {
        const lb = window.lurkbox;
        if (!lb.homeRowStatus) return null;
        const box = el('div', { class: 'setting-group home-row-setting' });
        lb.homeRowStatus().then((st) => {
          if (!st || !st.supported || !box.isConnected) return;
          box.replaceChildren(row(t('Google TV home screen'), toggle('homeRowOn'), st.available
            ? t('Your Continue watching videos also show in Google TV\'s own Continue watching row. Picking one opens it in Lurkbox where you left off.')
            : t('Google TV doesn\'t take Lurkbox\'s videos on this TV yet: it only shows apps Google has approved. Lurkbox keeps offering them.')));
        }).catch(() => {});
        return box;
      };
      const toggle = (key) => button(s[key] ? t('On') : t('Off'), async () => {
        await saveSettings({ [key]: !state.settings[key] });
        rerender();
      }, { class: `toggle ${s[key] ? 'on' : ''}`, dataset: { setting: key } });

      // ---- Client ID ----
      const idInput = el('input', {
        class: 'text-input focusable client-id-input',
        type: 'text',
        value: s.clientId || '',
        placeholder: t('Twitch Client ID'),
        spellcheck: 'false',
        autocomplete: 'off',
        'data-osk': t('Twitch Client ID'),
      });
      const saveId = async () => {
        const v = idInput.value.trim();
        if (v === (state.settings.clientId || '')) return;
        await saveSettings({ clientId: v });
        toast(v ? t('Client ID saved') : t('Client ID cleared'), 3000, v ? 'ok' : 'warn');
        rerender();
      };
      idInput.addEventListener('change', saveId);
      idInput.addEventListener('osk-done', saveId);
      idInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); saveId(); } });
      const idControls = el('div', { class: 'row' },
        idInput,
        button(t('Keyboard'), () => openKeyboard({ title: t('Twitch Client ID'), value: idInput.value, onDone: (v) => { idInput.value = v; saveId(); } }), { class: 'osk-btn' }),
        defaults.clientId && s.clientId !== defaults.clientId
          ? button(t('Use built-in'), () => { idInput.value = defaults.clientId; saveId(); })
          : null);

      // ---- Account: one sign-in covers Lurkbox (API) and the player (twitch.tv web session) ----
      const a = state.auth;
      let account = null;
      if (!a.hasClientId) {
        account = el('div', { class: 'setting-value warn' }, t('Set a Client ID first'));
      } else if (!a.signedIn) {
        account = el('div', { class: 'row' },
          el('div', { class: 'setting-value' }, a.needsReauth ? t('New permissions needed') : t('Not signed in')),
          button(t('Sign in'), () => nav.signIn(), { class: 'primary sign-in' }),
          window.lurkbox.tvSignIn ? button(t('Sign in with your phone instead'), () => nav.phoneSignIn(), { dataset: { setting: 'phoneSignIn' } }) : null);
      }

      const fixPlayer = async (x) => {
        if (x.id !== state.auth.active) await switchTo(x.id);
        await playerSignIn();
        rerender();
      };
      const accountRow = (x) => {
        const name = x.display_name || x.login;
        const detail = el('div', { class: 'account-detail' });
        const row = el('div', { class: 'account-row' },
          el('div', { class: 'row' },
            avatar(x),
            el('div', { class: 'setting-value' }, (x.needsSignin ? t('{name}: needs sign-in', { name }) : t('Signed in as {name}', { name })) + (x.id === a.active ? t(' (active)') : '')),
            x.id !== a.active ? button(t('Switch'), () => switchTo(x.id).then(rerender), { dataset: { key: `switch-${x.id}` } }) : null,
            x.needsSignin
              ? button(t('Sign in again'), () => tvSignIn({ accountId: x.id, onSuccess: rerender }), { class: 'primary' })
              : button(t('Sign out'), () => confirmDialog({ title: t('Sign out {login}?', { login: x.login }), message: t('This removes {name}\'s data from this device: the sign-in, the video player\'s twitch.tv session, watch history, searches, whispers and the emote index. Sign in again any time.', { name }), yes: t('Sign out'), onYes: async () => { await window.lurkbox.signOut(x.id); toast(t('Signed out')); rerender(); } }), { class: 'sign-out' }),
            x.needsSignin ? button(t('Remove'), () => confirmDialog({ title: t('Remove {login}?', { login: x.login }), message: t('This removes {name}\'s data from this device.', { name }), yes: t('Remove'), onYes: async () => { await window.lurkbox.removeAccount(x.id); toast(t('Account removed')); rerender(); } })) : null),
          detail);
        // Only one half broken? Say which, with a Fix button.
        statusP.then((list) => {
          const st = list.find((y) => y.id === x.id);
          if (!st || x.needsSignin) return;
          if (!st.api) {
            detail.replaceChildren(el('div', { class: 'setting-help warn' }, t('Lurkbox\'s access needs renewing.')), button(t('Fix'), () => tvSignIn({ accountId: x.id, onSuccess: rerender })));
          } else if (!st.player && window.lurkbox.playerSessionLogin) {
            const why = st.playerLogin ? t('The player is signed in as {login}, so subs and Turbo apply to them.', { login: st.playerLogin }) : t('The player isn\'t signed in, so your subs and Turbo don\'t apply.');
            detail.replaceChildren(el('div', { class: 'setting-help warn' }, why), button(t('Fix'), () => fixPlayer(x), { dataset: { setting: `fixPlayer-${x.id}` } }));
          }
        }).catch(() => {});
        return row;
      };
      const statusP = (a.accounts || []).length ? window.lurkbox.accountsStatus() : Promise.resolve([]);
      const accountsList = el('div', { class: 'accounts-list' },
        (a.accounts || []).map(accountRow),
        a.hasClientId ? button(t('Add account'), () => addAccount(), { dataset: { setting: 'addAccount' } }) : null);

      const qLabel = (QUALITY_OPTIONS.find((q) => q.value === s.defaultQuality) || { label: s.defaultQuality }).label;
      const qualityBtn = button(qLabel, () => pickFromList({
        title: t('Default quality'),
        items: QUALITY_OPTIONS,
        current: state.settings.defaultQuality,
        onPick: async (v) => { await saveSettings({ defaultQuality: v }); rerender(); },
      }), { dataset: { setting: 'defaultQuality' } });

      const delayBtn = button(`${s.raidDelay} s`, () => pickFromList({
        title: t('Raid cancel delay'),
        items: RAID_DELAYS.map((d) => ({ value: d, label: d === 0 ? t('Follow immediately') : t('{n} seconds', { n: d }) })),
        current: state.settings.raidDelay,
        onPick: async (v) => { await saveSettings({ raidDelay: v }); rerender(); },
      }), { dataset: { setting: 'raidDelay' } });

      const themeLabel = (THEMES.find((t) => t.value === s.theme) || THEMES[0]).label;
      const themeBtn = button(themeLabel, () => pickFromList({
        title: t('Theme'),
        items: THEMES,
        current: state.settings.theme || 'lurkbox',
        onPreview: (v) => applyTheme(v), // live preview while moving focus
        onPick: async (v) => {
          if (v === 'custom') { nav.push(customThemeView()); return; } // saved from the editor
          applyTheme(v);
          await saveSettings({ theme: v });
          scheduleSteamArt(); // committed with A; never during the live preview
          rerender();
        },
        onCancel: () => applyTheme(state.settings.theme), // B reverts
      }), { dataset: { setting: 'theme' } });

      const steamArtBtn = button(s.steamArtSync ? t('On') : t('Off'), async () => {
        const on = !state.settings.steamArtSync;
        await saveSettings({ steamArtSync: on });
        if (on) scheduleSteamArt();
        rerender();
      }, { class: `toggle ${s.steamArtSync ? 'on' : ''}`, dataset: { setting: 'steamArtSync' } });
      const restoreArtBtn = button(t('Restore'), () => confirmDialog({
        title: t('Restore original Lurkbox art?'),
        message: t('Puts back the library art Lurkbox had before it recoloured it.'),
        yes: t('Restore'),
        onYes: async () => {
          if (state.settings.steamArtSync) await saveSettings({ steamArtSync: false });
          await restoreSteamArt();
          rerender();
        },
      }), { dataset: { setting: 'steamArtRestore' } });

      const pickRow = (key, title, items) => {
        const cur = items.find((i) => String(i.value) === String(s[key])) || items[0];
        return button(cur.label, () => pickFromList({
          title, items, current: s[key],
          onPick: async (v) => { await saveSettings({ [key]: v }); rerender(); },
        }), { dataset: { setting: key } });
      };

      const banner = !a.hasClientId
        ? el('div', { class: 'banner warn' }, t('Lurkbox needs a Twitch Client ID before it can sign in or load anything. Enter one below, or select "Use built-in".'))
        : null;

      const H = (title) => el('h2', { class: 'section-title settings-section' }, title);
      // Rows only the desktop needs (VA-API, Floater and windows without focus); Android hosts say touch.
      const desktop = !state.info.touch;
      const SECTIONS = {
        account: () => [
          account ? row(t('Account'), account, t('One sign-in, here on the TV, covers Lurkbox and the video player (your subs and Turbo).')) : '',
          (a.accounts || []).length ? row(t('Accounts'), accountsList) : '',
          a.signedIn ? row(t('Subscriptions'), button(t('Show'), () => nav.push(subscriptionsView()), { dataset: { setting: 'subscriptions' } }), t('The channels you follow that you\'re subscribed to, with the tier and who gifted it.')) : '',
          a.signedIn ? row(t('Blocked users'), button(t('Manage'), () => nav.push(blockedView()), { dataset: { setting: 'blockedUsers' } }), t('Everyone you\'ve blocked on Twitch, with Unblock. Block someone from their name in chat or their channel page.')) : '',
          a.signedIn ? row(t('Hide messages from blocked users'), toggle('hideBlockedChat'), t('Lurkbox chat leaves out what blocked users write.')) : '',
          row(t('At startup'), pickRow('profilePicker', t('At startup'), [{ value: 'remember', label: t('Remember last account') }, { value: 'ask', label: t('Always ask who\'s watching') }])),
          row(t('Client ID'), idControls, t('From your app at dev.twitch.tv (public client). Not a secret.')),
        ],
        appearance: () => [
          row(t('Theme'), themeBtn, t('Previews as you move. A keeps it, B reverts.')),
          row(t('Custom colours'), button(t('Edit'), () => nav.push(customThemeView()), { dataset: { setting: 'customEdit' } }), t('Pick your own background, surface, accent and text colours.')),
          window.lurkbox.steamArtApply ? row(t('Match Steam library artwork to theme'), steamArtBtn, t('Recolours Lurkbox\'s capsule, hero, logo and icon in the Steam library when you pick a theme. This uses Steam\'s internal, undocumented client interface (enabled by Decky Loader) and may break with Steam updates. Without it, the art changes the next time Steam restarts.')) : '',
          window.lurkbox.steamArtRestore ? row(t('Restore original Lurkbox art'), restoreArtBtn, t('Puts the original library art back and turns the setting above off.')) : '',
          row(t('Language'), pickRow('language', t('Language'), [{ value: 'auto', label: t('Same as the system') }, ...LANGUAGES.map((l) => ({ value: l.code, label: l.label }))]), t('Other screens are still in English while their translation is done.')),
          window.lurkbox.setImmersive ? row(t('Full screen everywhere'), toggle('fullscreenApp'), t('Hides the status and navigation bars in the whole app; swipe from an edge to see them for a moment. The player is always full screen (its menu\'s Fullscreen brings the bars back).')) : null,
          row(t('Layout'), pickRow('layoutMode', t('Layout'), LAYOUT_MODES.map((v) => ({ value: v, label: v === 'auto' ? 'Auto (default)' : LAYOUT_LABELS[v] }))), t('Auto picks the TV layout for a remote or controller, and the tablet or phone layout on a touchscreen.')),
          row(t('UI scale'), pickRow('uiScale', t('UI scale'), UI_SCALES)),
          row(t('Screen margin'), pickRow('screenMargin', t('Screen margin'), SCREEN_MARGINS), t('Space around the edges for TVs that crop the picture (overscan).')),
          H(t('Accessibility')),
          row(t('Stronger focus ring'), toggle('strongFocus'), t('A thicker ring with a dark edge around the selected item, in every theme. The High Contrast theme goes further.')),
          row(t('Reduce motion'), toggle('reduceMotion'), t('No zooming, sliding or animations; long titles wrap instead of scrolling.')),
        ],
        player: () => [
          row(t('Player'), pickRow('playerEngine', t('Player'), [{ value: 'direct', label: t('Direct (default)') }, { value: 'embed', label: t('Twitch player') }]), t('Direct plays the stream itself; the official Twitch player is the automatic fallback.')),
          row(t('Default quality'), qualityBtn),
          row(t('Latency'), pickRow('lowLatency', t('Latency'), [{ value: true, label: t('Low latency') }, { value: false, label: t('Normal') }])),
          row(t('Catch up automatically'), toggle('autoCatchUp'), t('Plays slightly faster to stay at the live edge. Far behind? Press X to jump to live.')),
          row(t('Next clip'), pickRow('clipAutoplay', t('Next clip'), [{ value: true, label: t('Play automatically') }, { value: false, label: t('Stop after each clip') }]), t('When a clip ends, the next one of the list plays.')),
          row(t('Skip content warnings'), toggle('skipContentGate'), t('Click through the player\'s "Start watching" gate.')),
          row(t('Back keeps playing in a corner'), toggle('dockOnBack'), t('Back from the player shrinks the video to a corner window over the lists. Tap it (Y with a controller) to make it big again; its ✕ stops it. Off: Back closes the player.')),
          state.info.pip ? row(t('Picture-in-picture when leaving the app'), toggle('pipOnLeave'), t('While a video plays, going home or switching apps keeps it playing in a small window.')) : null,
          H(t('Quality and performance')),
          row(t('Video codec'), pickRow('videoCodec', t('Video codec'), [{ value: 'h264', label: t('H.264 (smoothest)') }, { value: 'best', label: t('Best available') }]), t('H.264 decodes cheaply everywhere. Best available also allows AV1 and H.265 when this device decodes them in hardware. Applies to the next stream you open.')),
          row(t('Quality while in the background'), pickRow('backgroundQuality', t('Quality while in the background'), [{ value: 'same', label: t('Same') }, { value: '720', label: t('720p (default)') }, { value: '480', label: t('480p') }]), t('After 3 s without focus (e.g. Floater over a game), drop to this quality to leave the game more CPU and GPU. Restores when Lurkbox gets focus.')),
          row(t('Multi-view quality for other tiles'), pickRow('multiQuality', t('Multi-view quality for other tiles'), [{ value: '480', label: t('480p (default)') }, { value: '720', label: t('720p') }, { value: 'same', label: t('Same') }]), t('In multi-view, the tiles without the sound play at most this quality; the one with the sound uses the normal quality.')),
          desktop ? row(t('Hardware video decoding'), toggle('hwDecode'), t('VA-API. Takes effect after restarting Lurkbox.')) : null,
          H(t('Channel points, drops and raids')),
          row(t('Earn channel points while watching'), toggle('earnWatchPoints'), t('With the Direct player, reports the stream you\'re watching once a minute the way Twitch\'s own player does, so watch time earns points. Only while it plays on screen; never for other streams.')),
          row(t('Auto-claim bonus points'), toggle('autoClaimPoints'), t('Claims the channel-points bonus as soon as it appears, through Twitch\'s chat page in the background. Needs the TV sign-in.')),
          row(t('Auto-claim drops'), toggle('autoClaimDrops'), t('Every 15 minutes, Lurkbox opens Twitch\'s Drops inventory page in the background and presses its Claim button for drops you have finished. Needs the TV sign-in.')),
          window.lurkbox.predictionsWatch ? row(t('Predictions and polls in the player'), toggle('showPredictions'), t('Shows the channel\'s prediction or poll on the video with live results, and lets you predict and vote with the controller (through Twitch\'s own chat page, which needs the TV sign-in).')) : null,
          row(t('Follow raids'), toggle('raidFollow'), t('Switch to the raided channel when the streamer raids.')),
          row(t('Raid cancel delay'), delayBtn, t('Time to press B before Lurkbox follows a raid.')),
        ],
        // The chat rows start with their own "Chat" heading; the tab says it already.
        chat: () => chatSettingsRows({ row, rerender, pickRow }).filter((n, i) => !(i === 0 && n && n.tagName === 'H2')),
        general: () => [
          goLiveRows({ row }),
          ...(desktop ? [
            H('Go-live notifications'),
            row('Followed channels', toggle('liveAlerts'), 'Check for new streams every 30 seconds while Lurkbox is open.'),
            row('Notification position', pickRow('livePosition', 'Notification position', LIVE_POSITIONS.map(value => ({ value, label: value })))),
            row('Display duration', pickRow('liveDuration', 'Display duration', LIVE_DURATIONS.map(value => ({ value, label: value + ' seconds' })))),
            row('Test notification', button('Preview', () => showAlert({ user_name: 'Lurkbox', game_name: 'Just Chatting', title: 'Notification preview' }, state.auth.user?.profile_image_url), { dataset: { setting: 'livePreview' } })),
          ] : []),
          H(t('Lists')),
          row(t('Live channels sort'), pickRow('liveSort', t('Live channels sort'), LIVE_SORTS.map((x) => (x.value === 'viewers' ? { ...x, label: t('{label} (default)', { label: x.label }) } : x))), t('Order of the Live section on Following. Y there cycles it too.')),
          row(t('Offline channels sort'), pickRow('followSort', t('Offline channels sort'), SORTS.map((x) => (x.value === 'recent' ? { ...x, label: t('{label} (default)', { label: x.label }) } : x))), t('Order of the Offline section on Following. Y there cycles it too.')),
          row(t('Refresh live lists'), pickRow('refreshInterval', t('Refresh live lists every'), [10, 15, 30, 60].map((v) => ({ value: v, label: `${v} s` })))),
          row(t('Continue watching row'), toggle('continueWatchingOn'), t('Videos you started but didn\'t finish, at the top of Following (per account). Off hides the row; the player still offers to resume.')),
          homeRowSetting(),
          H(t('History')),
          row(t('Search history'), toggle('searchHistoryOn'), t('Remember your searches (per account) and show them when you open Search. Off stops remembering; what is already saved stays until you clear it.')),
          row(t('Clear search history'), button(t('Clear'), () => {
            const id = state.auth.user && state.auth.user.id;
            const n = searchesFor(s.searchHistory, id).length;
            if (!n) { toast(t('No search history for this account')); return; }
            confirmDialog({ title: t('Clear search history?'), message: n === 1 ? t('1 recent search of this account.') : t('{n} recent searches of this account.', { n }), yes: t('Clear'), onYes: async () => { await saveSettings({ searchHistory: clearSearches(state.settings.searchHistory, id) }); toast(t('Search history cleared')); } });
          }, { class: 'clear-search-history' }), t('Removes the recent searches of the account you are signed in with.')),
          window.lurkbox.resumeClear ? row(t('Clear watch history'), button(t('Clear'), () => {
            confirmDialog({ title: t('Clear watch history?'), message: t('Forgets where you stopped in every video, for this account. Continue watching starts empty.'), yes: t('Clear'), onYes: async () => { await window.lurkbox.resumeClear().catch(() => false); toast(t('Watch history cleared')); } });
          }, { class: 'clear-watch-history' }), t('Removes the saved positions of the account you are signed in with.')) : null,
          window.lurkbox.whispersLoad && state.auth.signedIn ? row(t('Clear whispers'), button(t('Clear'), () => {
            confirmDialog({ title: t('Clear whispers?'), message: t('Deletes every whisper Lurkbox has kept on this device for this account. Twitch keeps its own copy.'), yes: t('Clear'), onYes: async () => { await whispers().clear(); toast(t('Whispers cleared')); } });
          }, { class: 'clear-whispers' }), t('Whispers are kept on this device only (at most 50 conversations of 200 messages), per account.')) : null,
          H(t('Controller and sounds')),
          row(t('Navigation sounds'), toggle('navSounds'), t('Quiet ticks when you move, select and go back with the controller.')),
          row(t('Sound volume'), pickRow('navSoundVolume', t('Sound volume'), [{ value: 30, label: t('Subtle') }, { value: 60, label: t('Normal') }, { value: 90, label: t('Loud') }])),
          row(t('Confirm before exiting'), toggle('confirmExit'), t('B on the home screen exits Lurkbox.')),
          desktop ? row(t('Hide chat and controls when Lurkbox isn\'t focused'), toggle('videoOnlyUnfocused'), t('Shows just the video while another app (e.g. a game under Floater) has focus.')) : null,
          desktop ? row(t('Controller input when unfocused'), toggle('inputWhenUnfocused'), t('Leave off so a game under Floater does not also drive Lurkbox.')) : null,
          row(t('Quit Lurkbox'), button(t('Quit'), () => confirmDialog({ title: t('Quit Lurkbox?'), message: '', yes: t('Quit'), onYes: () => window.lurkbox.quit() }))),
        ],
        about: () => [
          el('span', { id: 'settings-about' }),
          row(t('Version'), el('div', { class: 'setting-value version' }, `Lurkbox ${state.info.version}`)),
          hasUpdates() ? row(t('Check for updates'), toggle('checkUpdates'), t('Looks for a newer Lurkbox on GitHub when it starts and once a day. No account or device details are sent.')) : null,
          hasUpdates() ? row(t('Updates'), updateRow()) : null,
        ],
      };

      // Tabs: the same strip as the channel page. LT/RT (LB/RB switch the top sections here), a swipe on a phone, or
      // the tabs themselves; the last tab is kept for the session.
      const tabs = el('div', { class: 'channel-tabs settings-tabs', role: 'tablist', 'aria-label': t('Settings') });
      const body = el('div', { class: 'settings', role: 'tabpanel' });
      const tabButtons = new Map();
      for (const tb of settingsTabs()) {
        const b = button(tb.label, () => view.showTab(tb.value), { class: 'channel-tab', role: 'tab', dataset: { focusKey: `settings-tab-${tb.value}`, tab: tb.value } });
        tabButtons.set(tb.value, b);
        tabs.append(b);
      }
      const view = this;
      let shown = null;

      // ---- search: every tab's rows at once, filtered with fuzzy matching (typos, word order, missing spaces) ----
      const searchInput = el('input', {
        class: 'text-input focusable settings-search-input',
        type: 'text',
        value: lastQuery,
        placeholder: t('Search settings'),
        'aria-label': t('Search settings'),
        spellcheck: 'false',
        autocomplete: 'off',
        enterkeyhint: 'search',
        'data-osk': t('Search settings'),
        'data-focus-key': 'settings-search',
      });
      const clearBtn = button(t('Clear'), () => { searchInput.value = ''; runSearch(); focusEl(searchInput); }, { class: 'settings-search-clear', dataset: { focusKey: 'settings-search-clear' } });
      const emptyNote = el('p', { class: 'settings-empty' });
      let searching = false;
      let groups = [];
      let observer = null;
      let refilter = 0;
      // Headings, and what a row says (its label and help first, then its control's text, then its section).
      const filter = (q) => {
        let any = false;
        for (const g of groups) {
          let best = 0;
          let section = '';
          for (const n of g.querySelectorAll('.settings-section:not(.settings-result-tab), .settings-subsection, .setting-row')) {
            if (!n.classList.contains('setting-row')) { section = n.textContent; continue; }
            const label = n.querySelector('.setting-label');
            const control = n.querySelector('.setting-control');
            const score = Math.max(
              fuzzyScore(q, label ? label.textContent : ''),
              0.8 * fuzzyScore(q, control ? control.textContent : ''),
              0.6 * fuzzyScore(q, section));
            n.classList.toggle('search-miss', !score);
            if (score > best) best = score;
          }
          // Anything that isn't a row (an anchor, a note, a wrapper) shows only around a matching row.
          for (const c of g.children) {
            if (c.classList.contains('settings-result-tab')) continue;
            const hit = c.matches('.setting-row') ? !c.classList.contains('search-miss') : !!c.querySelector('.setting-row:not(.search-miss)');
            c.classList.toggle('search-hide', !hit);
          }
          g.hidden = !best;
          g.style.order = String(Math.round(-best * 100)); // the best matching tab first
          if (best) any = true;
        }
        emptyNote.textContent = any ? '' : t('No settings match "{q}"', { q });
        emptyNote.hidden = any;
      };
      const stopSearch = () => {
        searching = false;
        if (observer) { observer.disconnect(); observer = null; }
        groups = [];
      };
      const runSearch = () => {
        const q = searchInput.value.trim();
        lastQuery = q;
        clearBtn.hidden = !q;
        tabs.classList.toggle('searching', !!q);
        if (!q) { if (searching) { stopSearch(); view.showTab(view.tab); } return; }
        if (!searching) {
          searching = true;
          groups = settingsTabs().map((tb) => el('section', { class: 'settings-result-group', dataset: { tab: tb.value } },
            el('h2', { class: 'section-title settings-section settings-result-tab' }, tb.label),
            ...SECTIONS[tb.value]().filter(Boolean)));
          for (const b of tabButtons.values()) { b.classList.remove('selected'); b.setAttribute('aria-selected', 'false'); }
          body.dataset.tab = 'search';
          body.replaceChildren(...groups, emptyNote);
          // Rows that fill in later (go-live asks the host first) or redraw themselves are filtered too.
          const MO = window.MutationObserver;
          if (MO) {
            observer = new MO(() => { cancelAnimationFrame(refilter); refilter = requestAnimationFrame(() => { if (searching) filter(lastQuery); }); });
            observer.observe(body, { childList: true, subtree: true });
          }
        }
        filter(q);
      };
      searchInput.addEventListener('input', runSearch);
      searchInput.addEventListener('osk-done', runSearch);
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); runSearch(); }
        if (e.key === 'Escape' && searchInput.value) { e.preventDefault(); e.stopPropagation(); searchInput.value = ''; runSearch(); }
      });

      view.showTab = (value, { focusTab = false } = {}) => {
        if (searching || searchInput.value) { searchInput.value = ''; lastQuery = ''; clearBtn.hidden = true; tabs.classList.remove('searching'); stopSearch(); }
        view.tab = validTab(value);
        lastTab = view.tab;
        for (const [k, b] of tabButtons) {
          b.classList.toggle('selected', k === view.tab);
          b.setAttribute('aria-selected', k === view.tab ? 'true' : 'false');
        }
        body.dataset.tab = view.tab;
        body.replaceChildren(...SECTIONS[view.tab]().filter(Boolean));
        if (shown && shown !== view.tab) {
          // Another tab starts at its top (the strip stays in view).
          const scroller = host.closest('#content');
          if (scroller) scroller.scrollTop = 0;
        }
        shown = view.tab;
        if (focusTab) focusEl(tabButtons.get(view.tab), { instant: true });
      };
      host.append(
        el('header', { class: 'view-header' }, el('h1', {}, t('Settings')), hint(t('{LT}/{RT} tabs'), 'hint settings-hint')),
        banner || '',
        el('div', { class: 'settings-search' }, searchInput, clearBtn),
        tabs,
        body);
      view.showTab(view.tab);
      if (lastQuery) { searchInput.value = lastQuery; runSearch(); } else clearBtn.hidden = true;
    },
  };
}
