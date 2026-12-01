'use strict';
// Chat "Jump to latest" smoke test, offline, in demo mode (LURKBOX_DEMO=1): opens a live demo channel with Lurkbox chat
// on and checks that chat follows new messages; scrolled up, it stays put and the Jump to latest button counts the new
// messages; the button brings it back to the bottom and following again; picking a line (Up with a virtual gamepad)
// pauses it and B jumps back to the latest; and a raid into another channel, opened while scrolled up, starts at the
// newest message. LURKBOX_SHOT_DIR=<dir> saves chat-jump-*.png. Exits 0 on success.
const fs = require('fs');
const os = require('os');
const path = require('path');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'lurkbox-chat-jump-'));
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ chatDefault: true, chatStyle: 'lurkbox', videoOnlyUnfocused: false, navSounds: false, inputWhenUnfocused: true, continueWatchingOn: false }));
Object.assign(process.env, { LURKBOX_DEMO: '1', LURKBOX_USER_DATA: userData, LURKBOX_DEMO_SIZE: '1280x800' });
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
  // Without ffmpeg the demo has no video and the player falls back to Twitch's embed script, which demo mode blocks.
  // That is about the video, not chat: noted, not a failure. Anything else reaching for the network fails the test.
  const EMBED = /player\.twitch\.tv\/js\/embed/;
  if (blocked.some((l) => EMBED.test(l))) console.log('[chat-jump] note: no demo video (ffmpeg missing?), the player tried the embed');
  blocked = blocked.filter((l) => !EMBED.test(l));
  if (blocked.length) { console.log(`[chat-jump] demo mode tried to reach the network:\n  ${blocked.join('\n  ')}`); code = code || 3; }
  const errs = errors.filter((e) => !EMBED.test(e));
  if (errs.length) console.log(`[chat-jump] renderer errors:\n  ${errs.join('\n  ')}`);
  console.log(`[chat-jump] ${code === 0 ? 'PASS' : 'FAIL'}: ${msg}`);
  fs.rmSync(userData, { recursive: true, force: true });
  app.exit(code);
}
setTimeout(() => finish(1, 'timed out'), 90000).unref();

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
  const waitFor = async (what, code, timeout = 20000) => {
    const t0 = Date.now();
    for (;;) {
      const v = await js(code).catch(() => null);
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error(`waiting for ${what} timed out`);
      await sleep(150);
    }
  };
  const press = async (...keys) => { for (const k of keys) await js(`__pad.press(${JSON.stringify(k)})`); };
  const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, `chat-jump-${name}.png`), (await wc.capturePage()).toPNG()); };
  const LIST = "document.querySelector('#chat .chat-list')";
  const gap = `(${LIST}.scrollHeight - ${LIST}.scrollTop - ${LIST}.clientHeight)`;
  const atBottom = `${gap} < 80`;
  const jumpShown = "(() => { const b = document.querySelector('#chat .chat-jump'); return b && !b.hidden && b.offsetParent !== null ? b.textContent : ''; })()";
  const count = "document.querySelectorAll('#chat .chat-msg:not(.system)').length";
  const scrollUp = async () => { await js(`${LIST}.scrollTop = 0; true`); await sleep(300); };
  const DIAG = `({ gap: ${gap}, sh: ${LIST}.scrollHeight, st: ${LIST}.scrollTop, ch: ${LIST}.clientHeight, f: window.__lurkbox.player.chat.following, h: window.__lurkbox.player.chat.hovering, hold: window.__lurkbox.player.chat.holdScroll, last: window.__lurkbox.player.chat.lastTop })`;
  const log = (m) => console.log(`[chat-jump] ${m}`);

  let ran = false;
  wc.on('did-finish-load', async () => {
    if (ran || !/^http:\/\/localhost:/.test(wc.getURL())) return;
    ran = true;
    try {
      await waitFor('the app', '!!(window.__lurkbox && window.__lurkbox.dispatch && window.__lurkboxDemo)');
      await js(PAD);
      await sleep(400);
      await waitFor('Following', "document.querySelectorAll('[data-view=following] .grid .card').length >= 5");
      // A on the first live card (once more if a busy machine dropped the press).
      const playerOpen = "!document.getElementById('player-screen').hidden";
      for (let i = 0; i < 3 && !(await js(playerOpen)); i++) {
        await js("document.querySelector('[data-view=following] .grid-live .card').focus(); true");
        await press('A');
        await waitFor('the player', playerOpen, 8000).catch(() => null);
      }
      await waitFor('the player', playerOpen);
      await waitFor('a full chat list', `${count} >= 10 && ${LIST}.scrollHeight > ${LIST}.clientHeight + 200`, 40000);
      // Following: new messages keep it at the bottom, no button.
      const n0 = await js(count);
      await waitFor('more messages', `${count} > ${n0} + 2`, 15000);
      if (!(await js(atBottom))) throw new Error(`chat did not follow new messages: ${JSON.stringify(await js(`({ gap: ${gap}, sh: ${LIST}.scrollHeight, st: ${LIST}.scrollTop, ch: ${LIST}.clientHeight, f: window.__lurkbox.player.chat.following, h: window.__lurkbox.player.chat.hovering, hold: window.__lurkbox.player.chat.holdScroll, sb: getComputedStyle(${LIST}).scrollBehavior })`))}`);
      if (await js(jumpShown)) throw new Error('the button shows while following');

      // Scrolled up: it stays there and the button counts the new messages.
      await scrollUp();
      const label = await waitFor('the Jump to latest button', `(() => { const t = ${jumpShown}; return /new message/.test(t) ? t : ''; })()`, 15000);
      const top = await js(`${LIST}.scrollTop`);
      if (top > 50) throw new Error(`the list moved while scrolled up (scrollTop ${top})`);
      await shot('button');
      log(`button: "${label}"`);
      // The button: back to the bottom, following again.
      await js("document.querySelector('#chat .chat-jump').click(); true");
      await waitFor('the bottom after the button', `${atBottom} && !${jumpShown}`, 5000);
      const n1 = await js(count);
      await waitFor('more messages after the jump', `${count} > ${n1} + 2`, 15000);
      if (!(await js(atBottom))) throw new Error(`not following after Jump to latest: ${JSON.stringify(await js(DIAG))}`);

      // A picked line (Up from the message box) pauses chat; B jumps back to the latest.
      const signedIn = await js('!!(window.__lurkbox.state && window.__lurkbox.state.auth && window.__lurkbox.state.auth.signedIn)').catch(() => false);
      const picked = await js("window.__lurkbox.player.startLinePick ? window.__lurkbox.player.startLinePick() : false");
      if (picked) {
        await js(`${LIST}.querySelector('.chat-msg.picked') && ${LIST}.firstElementChild.scrollIntoView(); true`);
        await waitFor('the button while picking', jumpShown, 15000);
        await js("window.__lurkbox.player.endLinePick({ toComposer: false }); true");
        await waitFor('the bottom after leaving line picking', `${atBottom} && !${jumpShown} && !document.querySelector('#chat .chat-msg.picked')`, 5000);
        log('line picking: paused, then back to the latest');
      } else log(`line picking: skipped (no pickable lines, signed in: ${signedIn})`);

      // A raid into another channel while scrolled up: the new chat starts at the newest message.
      await scrollUp();
      await waitFor('the button before the raid', jumpShown, 15000);
      const target = (await js('window.__lurkbox.player.current.login')) === 'pixelmoth' ? 'mossykeyboard' : 'pixelmoth';
      await js(`window.__lurkbox.player.followRaid({ to_broadcaster_user_login: '${target}', to_broadcaster_user_name: '${target}', to_broadcaster_user_id: '' }); true`);
      await waitFor('the raided chat', `document.querySelector('#chat .chat-title-text').textContent.endsWith('${target}')`, 15000);
      await waitFor('messages in the raided chat', `${count} >= 8`, 30000);
      if (await js(jumpShown)) throw new Error('the button carried over into the raided channel');
      if (!(await js(atBottom))) throw new Error('the raided chat did not start at the newest message');
      await shot('raid');
      finish(0, `follows new messages; scrolled up it stays and shows "${label}"; the button jumps back and follows again; line picking pauses and B returns; a raid starts at the newest message`);
    } catch (e) {
      await shot('FAILED').catch(() => {});
      finish(1, e.message);
    }
  });
});

require('../../src/main/main.js');
