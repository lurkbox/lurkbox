'use strict';
// Channel page smoke test, offline, in demo mode (LURKBOX_DEMO=1: made-up data, no network): X on a live card in
// Following opens the channel page; its header (followers, LIVE card, Follow), then every tab with the virtual gamepad:
// Home (live, next stream, highlights, clips), Videos (the Highlights filter, Y sort), Clips (a period filter, Y sort),
// Schedule (times in the local zone), Emotes (7TV grid, detail, A to the draft, Y to quick chat, search, empty
// states) and About; a clip plays in the player (qualities, seek bar, next-clip
// autoplay, "Watch from here" opens its broadcast at vod_offset); RB wraps around, B goes back to Following with the focus where it was.
// LURKBOX_SHOT_DIR=<dir> saves channel-*.png. Exits 0 on success.
const fs = require('fs');
const os = require('os');
const path = require('path');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'lurkbox-channel-'));
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ videoOnlyUnfocused: false, navSounds: false, inputWhenUnfocused: true, dockOnBack: false, continueWatchingOn: false }));
Object.assign(process.env, { TZ: 'UTC', LURKBOX_DEMO: '1', LURKBOX_USER_DATA: userData, LURKBOX_DEMO_SIZE: '1280x800' });
if (!process.argv.includes('--windowed')) process.argv.push('--windowed');

const { app } = require('electron');
const SHOTS = process.env.LURKBOX_SHOT_DIR || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
let finished = false;
function finish(code, msg) {
  if (finished) return;
  finished = true;
  let blocked = [];
  try { blocked = fs.readFileSync(path.join(userData, 'demo-blocked.log'), 'utf8').trim().split('\n').filter(Boolean); } catch { /* none */ }
  const EMBED = /player\.twitch\.tv\/js\/embed|clips\.twitch\.tv\/embed/; // no demo video (ffmpeg missing): the player tried the embed
  if (blocked.some((l) => EMBED.test(l))) console.log('[channel] note: no demo video (ffmpeg missing?), the player tried the embed');
  blocked = blocked.filter((l) => !EMBED.test(l));
  if (blocked.length) { console.log(`[channel] demo mode tried to reach the network:\n  ${blocked.join('\n  ')}`); code = code || 3; }
  const errs = errors.filter((e) => !EMBED.test(e));
  if (errs.length) console.log(`[channel] renderer errors:\n  ${errs.join('\n  ')}`);
  console.log(`[channel] ${code === 0 ? 'PASS' : 'FAIL'}: ${msg}`);
  fs.rmSync(userData, { recursive: true, force: true });
  app.exit(code);
}
setTimeout(() => finish(1, 'timed out'), 120000).unref();

// A virtual standard gamepad (the same as the screenshot scenes), so presses take Lurkbox's real input path.
const PAD = `(() => {
  if (window.__pad) return true;
  const BUTTON = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
  const pad = { id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', index: 0, connected: true, mapping: 'standard', timestamp: 1, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })), vibrationActuator: null };
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad, null, null, null] });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__pad = { async press(a) { const b = pad.buttons[BUTTON[a]]; b.pressed = true; b.value = 1; pad.timestamp++; await wait(70); b.pressed = false; b.value = 0; pad.timestamp++; await wait(110); return true; } };
  return true;
})()`;

app.on('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message.slice(0, 300)); });
  const js = (code) => wc.executeJavaScript(code);
  const waitFor = async (what, code, timeout = 15000) => {
    const t0 = Date.now();
    for (;;) {
      const v = await js(code).catch(() => null);
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error(`waiting for ${what} timed out`);
      await sleep(150);
    }
  };
  const press = async (...keys) => { for (const k of keys) await js(`__pad.press(${JSON.stringify(k)})`); };
  const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, `channel-${name}.png`), (await wc.capturePage()).toPNG()); };
  const tab = () => js("document.querySelector('.channel-body') && document.querySelector('.channel-body').dataset.tab");
  const focusKey = () => js('document.activeElement && document.activeElement.dataset.focusKey');
  const log = (m) => console.log(`[channel] ${m}`);

  let ran = false;
  wc.on('did-finish-load', async () => {
    if (ran || !/^http:\/\/localhost:/.test(wc.getURL())) return;
    ran = true;
    try {
      await waitFor('the app', '!!(window.__lurkbox && window.__lurkbox.dispatch && window.__lurkboxDemo)');
      await js(PAD);
      await sleep(400);
      await waitFor('Following', "document.querySelectorAll('[data-view=following] .grid .card').length >= 5");
      // X on the second live card: Channel page (focused) or Watch with… (multi-view); A opens its channel page.
      await js("document.querySelectorAll('[data-view=following] .grid-live .card')[1].focus(); true");
      const login = await js("document.activeElement.dataset.channelLogin");
      await press('X');
      await waitFor('the live card menu', "!!document.querySelector('.modal .pick-item.selected')", 5000);
      await js("document.querySelector('.modal .pick-item.selected').focus(); true"); // (the modal focuses it on the next frame)
      await press('A');
      await waitFor('the channel page', `!!document.querySelector('[data-view="channel:${login}"] .channel-tab.selected')`).catch(async (e) => {
        const d = await js("({ active: document.activeElement && document.activeElement.outerHTML.slice(0, 160), views: [...document.querySelectorAll('#content [data-view]')].map((n) => n.dataset.view + (n.hidden ? '(hidden)' : '')), modal: !!document.querySelector('.modal'), player: !document.getElementById('player-screen').hidden, toasts: [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent.slice(0, 60)) })").catch((x) => String(x));
        throw new Error(`${e.message} (login ${login}): ${JSON.stringify(d)}`);
      });
      if (await tab() !== 'home') throw new Error(`opened on ${await tab()}`);
      await waitFor('the header', "/followers/.test(document.querySelector('.channel-sub').textContent) && !!document.querySelector('.channel-live-card .watch-live') && !!document.querySelector('.channel-avatar img')");
      await waitFor('the home tab', "!!document.querySelector('.channel-body [data-focus-key=home-live]') && document.querySelectorAll('.channel-body .card-clip').length >= 1 && !!document.querySelector('.channel-next')");
      if (await focusKey() !== 'channel-watch') throw new Error(`first focus on ${await focusKey()}, not Watch`);
      log(`home: ${await js("document.querySelectorAll('.channel-body .card').length")} cards, next stream: ${await js("document.querySelector('.channel-next').textContent.replace(/\\s+/g, ' ').slice(0, 80)")}`);
      await shot('home');

      // Watch → the live player; the scissors make a clip (the demo echoes it): a toast with a QR code and the link.
      await press('A');
      await waitFor('the live player', "!document.getElementById('player-screen').hidden && window.__lurkbox.player.current && window.__lurkbox.player.current.kind === 'live'");
      await press('A');
      await waitFor('the overlay', "!document.getElementById('player-overlay').hidden && !!document.querySelector('#player-overlay [data-key=clip]:not([hidden])')", 8000);
      for (let i = 0; i < 12 && !(await js("document.activeElement && document.activeElement.dataset.key === 'clip'")); i++) await press('RIGHT');
      if (!(await js("document.activeElement && document.activeElement.dataset.key === 'clip'"))) throw new Error('no Clip control on the live overlay');
      await press('A');
      await waitFor('the clip toast', "(() => { const t = document.querySelector('#toasts .toast.clip-made'); return t && /Clip created/.test(t.textContent) && /clips\\.twitch\\.tv\\/Demo/.test(t.textContent) && !!t.querySelector('.clip-toast-qr svg'); })()", 8000);
      const made = await js("(() => { const s = window.__lurkbox.state; return ((s.settings.myClips || {})[s.auth.user.id] || [])[0] || null; })()");
      if (!made || !/^Demo/.test(made.id) || made.login !== login) throw new Error(`My clips: ${JSON.stringify(made)}`);
      log(`clip created: ${made.id}`);
      await shot('clip-created');
      for (let i = 0; i < 3 && !(await js("document.getElementById('player-screen').hidden")); i++) await press('B');
      await waitFor('back on the channel page', "document.getElementById('player-screen').hidden && document.querySelector('.channel-body').dataset.tab === 'home'", 5000);

      // RB → Videos: Past broadcasts by default; the Highlights pill filters; Y sorts.
      await press('RB');
      await waitFor('the videos tab', "document.querySelector('.channel-body').dataset.tab === 'videos' && document.querySelectorAll('.channel-body .grid .card').length >= 3");
      if (await focusKey() !== 'tab-videos') throw new Error(`RB left focus on ${await focusKey()}`);
      if (!(await js("document.querySelector('[data-focus-key=vf-archive]').classList.contains('on')"))) throw new Error('Past broadcasts is not the default filter');
      await js("document.querySelector('[data-focus-key=vf-highlight]').focus(); true");
      await press('A');
      await waitFor('highlights only', "(() => { const t = [...document.querySelectorAll('.channel-body .grid .card .card-title')].map((n) => n.textContent); return t.length >= 1 && t.every((x) => /best bits/.test(x)); })()");
      await press('Y');
      await waitFor('the video sort', "/Oldest/.test(document.querySelector('.channel-toolbar .sort-chip').textContent)", 3000);
      if (await js("window.__lurkbox.state.settings.videoFilter") !== 'highlight') throw new Error('the video filter was not saved');
      await shot('videos');

      // RB → Clips: the period pills and the sort.
      await press('RB');
      await waitFor('the clips tab', "document.querySelector('.channel-body').dataset.tab === 'clips' && !!document.querySelector('[data-focus-key=cp-7d].on')");
      await js("document.querySelector('[data-focus-key=cp-all]').focus(); true");
      await press('A');
      await waitFor('all-time clips', "document.querySelectorAll('.channel-body .card-clip').length >= 6");
      await waitFor('My clips with the new clip', `(() => { const g = document.querySelector('.channel-body .my-clips'); return g && !!g.querySelector('[data-focus-key="clip-${made.id}"]'); })()`, 5000);
      const views = await js("[...document.querySelectorAll('.channel-body .card-clip .badge.clip-views')].map((n) => n.textContent)");
      log(`clips (most viewed): ${views.join(', ')}`);
      await press('Y');
      await waitFor('the clip sort', "/Newest/.test(document.querySelector('.channel-toolbar .sort-chip').textContent)", 3000);
      await shot('clips');

      // A on a clip plays it in the player: the overlay's CLIP line, qualities, next-clip autoplay, "Watch from here".
      await js("document.querySelector('.channel-body .grid:not(.my-clips) .card-clip').focus(); true");
      const firstClip = await js("document.activeElement.dataset.focusKey.replace(/^clip-/, '')");
      await press('A');
      await waitFor('the clip in the player', `!document.getElementById('player-screen').hidden && window.__lurkbox.player.current && window.__lurkbox.player.current.kind === 'clip' && window.__lurkbox.player.current.clip.id === ${JSON.stringify(firstClip)}`);
      await waitFor('the clip engine', '!!window.__lurkbox.player.embed', 8000);
      const direct = await js('!!(window.__lurkbox.player.embed && window.__lurkbox.player.embed.isDirect)');
      if (direct) {
        await waitFor('the clip playing', "(() => { const v = document.querySelector('#player-host video'); return !!(v && v.readyState >= 3 && !v.paused && v.currentTime > 1); })()", 20000);
        if (!/clip\d+\.mp4/.test(await js("document.querySelector('#player-host video').currentSrc"))) throw new Error('not the clip MP4');
      } else log('note: no demo video (ffmpeg missing?), the clip embed was used');
      await press('A');
      await waitFor('the overlay with the clip line', "(() => { const c = document.querySelector('#player-overlay .po-clip'); return !document.getElementById('player-overlay').hidden && c && !c.hidden && /CLIP/.test(c.textContent) && /Clipped by .* views/.test(c.textContent); })()");
      const controls = await js("[...document.querySelectorAll('#player-overlay .po-icon')].filter((b) => !b.hidden).map((b) => b.dataset.key).join(',')");
      log(`clip controls: ${controls}`);
      if (!/^play,volume,quality,chat,next,vod,/.test(controls)) // chat: the clip's moment of its broadcast's chat replay
        throw new Error(`clip controls: ${controls}`);
      if (direct) {
        for (let i = 0; i < 6 && !(await js("document.activeElement && document.activeElement.dataset.key === 'quality'")); i++) await press('RIGHT');
        await press('A');
        await waitFor('the clip qualities', "document.querySelectorAll('#player-overlay .pop-quality .po-item').length === 5 && /1080p60/.test(document.querySelector('#player-overlay .pop-quality').textContent)", 5000);
        await shot('clip-quality');
        await press('B');
        // The seek bar works on a clip; near the end, the next clip of the list starts by itself.
        if (!(await js("!!document.querySelector('#player-overlay [data-key=seek]')"))) throw new Error('no seek bar on the clip');
        await js('(() => { const e = window.__lurkbox.player.embed; e.seek(e.getDuration() - 1.5); return true; })()');
        await waitFor('the next clip', `window.__lurkbox.player.current && window.__lurkbox.player.current.kind === 'clip' && window.__lurkbox.player.current.clip.id !== ${JSON.stringify(firstClip)}`, 15000);
        log(`autoplay: next clip ${await js('window.__lurkbox.player.current.clip.id')}`);
      }
      // "Watch from here": the clip's broadcast at vod_offset.
      const offset = await js('window.__lurkbox.player.current.clip.vod_offset');
      if (!(await js("!document.getElementById('player-overlay').hidden"))) await press('A');
      for (let i = 0; i < 8 && !(await js("document.activeElement && document.activeElement.dataset.key === 'vod'")); i++) await press('RIGHT');
      if (!(await js("document.activeElement && document.activeElement.dataset.key === 'vod'"))) throw new Error('no "Watch from here" control');
      await press('A');
      await waitFor('the broadcast', "window.__lurkbox.player.current && window.__lurkbox.player.current.kind === 'video'", 8000);
      if (direct) {
        await waitFor('the broadcast at the clip', `(() => { const v = document.querySelector('#player-host video'); return !!(v && v.readyState >= 2 && Math.abs(v.currentTime - ${Number(offset) || 0}) < 15); })()`, 20000);
        log(`watch from here: at ${await js("Math.round(document.querySelector('#player-host video').currentTime)")} s (clip vod_offset ${offset})`);
      }
      for (let i = 0; i < 3 && !(await js("document.getElementById('player-screen').hidden")); i++) await press('B'); // the overlay, then the player
      await waitFor('back on the channel page', "document.getElementById('player-screen').hidden && document.querySelector('.channel-body').dataset.tab === 'clips'", 5000);

      // RB → Schedule.
      await press('RB');
      await waitFor('the schedule', "document.querySelector('.channel-body').dataset.tab === 'schedule' && document.querySelectorAll('.channel-body .schedule-row').length >= 1 || !!document.querySelector('.channel-body .schedule-list .empty')");
      log(`schedule: ${await js("(document.querySelector('.channel-body .schedule-row') || document.querySelector('.channel-body .schedule-list')).textContent.replace(/\\s+/g, ' ').slice(0, 80)")}`);
      await shot('schedule');

      // RB → Emotes: the 7TV grid with counts, the detail panel, A adds to the chat draft (the player takes it), Y adds a
      // quick-chat phrase, the search filters, BTTV's empty state and the Twitch channel emotes.
      await press('RB');
      await waitFor('the emotes tab', "document.querySelector('.channel-body').dataset.tab === 'emotes' && document.querySelectorAll('.channel-body .eb-emote').length >= 15 && /^7TV \\d+$/.test(document.querySelector('[data-focus-key=eb-7tv]').textContent)");
      if (!(await js("!!document.querySelector('.eb-emote.overlay .eb-badge')"))) throw new Error('no zero-width badge');
      await js("document.querySelector('.channel-body .eb-emote').focus(); true");
      const emote = await js("document.activeElement.querySelector('.eb-name').textContent");
      await waitFor('the detail panel', `document.querySelector('.eb-detail-name') && document.querySelector('.eb-detail-name').textContent === ${JSON.stringify(emote)} && /Provider7TV/.test(document.querySelector('.eb-facts').textContent)`);
      await press('A');
      await waitFor('the draft toast', "[...document.querySelectorAll('#toasts .toast')].some((t) => t.textContent === 'Added to message')", 5000);
      await press('Y');
      await waitFor('the quick-chat phrase', `(() => { const q = window.__lurkbox.state.settings.quickChat; return Object.values(q.channels || {}).some((c) => c.login === ${JSON.stringify(login)} && c.phrases.includes(${JSON.stringify(emote)})); })()`, 5000);
      await shot('emotes');
      await js("(() => { const i = document.querySelector('.eb-search'); i.value = 'blob'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
      await waitFor('the search', "(() => { const n = [...document.querySelectorAll('.eb-emote .eb-name')].map((x) => x.textContent); return n.length >= 2 && n.every((x) => /blob/i.test(x)); })()", 5000);
      await js("document.querySelector('[data-focus-key=eb-bttv]').click(); true");
      await waitFor('the BTTV empty state', "/has no BetterTTV emote set/.test(document.querySelector('.eb-grid').textContent) && document.querySelector('[data-focus-key=eb-bttv]').textContent === 'BTTV 0'", 5000);
      await js("(() => { const i = document.querySelector('.eb-search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
      await waitFor('the search cleared', "/has no BetterTTV emote set/.test(document.querySelector('.eb-grid').textContent)", 5000);
      await sleep(300); // the box's 150 ms debounce
      await js("document.querySelector('[data-focus-key=eb-twitch]').click(); true");
      await waitFor('the Twitch emotes', "document.querySelectorAll('.eb-emote').length === 3 && /TypeFollower/.test(document.querySelector('.eb-facts').textContent)", 5000);
      await js("document.querySelector('[data-focus-key=eb-twitch-lurkerGG]').focus(); true");
      await press('RIGHT'); // the D-pad moves the detail panel along (lurkerHi)
      await waitFor('a subscriber tier', "/TypeSubscriber · Tier 1/.test(document.querySelector('.eb-facts').textContent)", 5000);
      await js("document.querySelector('[data-focus-key=channel-watch]').focus(); true");
      await press('A');
      await waitFor('the draft in the player', `!document.getElementById('player-screen').hidden && window.__lurkbox.player.composer.input.value.trim() === ${JSON.stringify(emote)}`, 8000);
      for (let i = 0; i < 3 && !(await js("document.getElementById('player-screen').hidden")); i++) await press('B');
      await waitFor('back on the channel page', "document.getElementById('player-screen').hidden && document.querySelector('.channel-body').dataset.tab === 'emotes'", 5000);
      log(`emotes: ${emote} added to the message and to quick chat`);

      // RB → About; RB again wraps to Home.
      await press('RB');
      await waitFor('about', "document.querySelector('.channel-body').dataset.tab === 'about' && /made-up channel/.test(document.querySelector('.about-desc').textContent)");
      await waitFor('the category fact', "/Category/.test(document.querySelector('.about-facts').textContent)", 5000);
      await press('RB');
      if (await tab() !== 'home') throw new Error('RB did not wrap to Home');
      await press('LB');
      if (await tab() !== 'about') throw new Error('LB did not wrap to About');

      // B → Following, focus back on the card.
      await press('B');
      await waitFor('Following again', "!document.querySelector('[data-view^=\"channel:\"]') && document.activeElement && document.activeElement.dataset.channelLogin === " + JSON.stringify(login));
      finish(0, `channel page of ${login}: header, all six tabs, filters, sorts, a clip made from the live player and listed in My clips, a clip played (qualities, autoplay, watch from here), LB/RB wrap, back to the same card`);
    } catch (e) {
      await shot('FAILED').catch(() => {});
      finish(1, e.message);
    }
  });
});

require('../../src/main/main.js');
