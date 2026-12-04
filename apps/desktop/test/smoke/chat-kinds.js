'use strict';
// Chat message kinds smoke test, offline, in demo mode (LURKBOX_DEMO=1): the demo chat sends every kind in turn. Checks
// a reply's "Replying to" line (and that choosing it reaches the parent), a watch streak card, a mention highlighted and
// listed under the chat title's @ button, a blue announcement, a first-time chatter, a resub card, a channel-points
// highlight, a cheer (its cheermote and amount) and a raid card. Then the user card from a message: Reply puts "Replying to @name" on the message
// box and the sent message comes back as a reply; Add to quick chat saves the message for this channel. A timeout
// (CLEARCHAT) greys out that chatter's messages. LURKBOX_SHOT_DIR=<dir> saves chat-kinds-*.png. Exits 0 on success.
const fs = require('fs');
const os = require('os');
const path = require('path');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'lurkbox-chat-kinds-'));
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
  if (blocked.some((l) => EMBED.test(l))) console.log('[chat-kinds] note: no demo video (ffmpeg missing?), the player tried the embed');
  blocked = blocked.filter((l) => !EMBED.test(l));
  if (blocked.length) { console.log(`[chat-kinds] demo mode tried to reach the network:\n  ${blocked.join('\n  ')}`); code = code || 3; }
  const errs = errors.filter((e) => !EMBED.test(e));
  if (errs.length) console.log(`[chat-kinds] renderer errors:\n  ${errs.join('\n  ')}`);
  console.log(`[chat-kinds] ${code === 0 ? 'PASS' : 'FAIL'}: ${msg}`);
  fs.rmSync(userData, { recursive: true, force: true });
  app.exit(code);
}
setTimeout(() => finish(1, 'timed out'), 200000).unref();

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
  const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, `chat-kinds-${name}.png`), (await wc.capturePage()).toPNG()); };
  const T0 = Date.now();
  const log = (m) => console.log(`[chat-kinds] ${Math.round((Date.now() - T0) / 1000)}s ${m}`);
  const has = (sel) => `!!document.querySelector('#chat ${sel}')`;

  let ran = false;
  wc.on('did-finish-load', async () => {
    if (ran || !/^http:\/\/localhost:/.test(wc.getURL())) return;
    ran = true;
    try {
      await waitFor('the app', '!!(window.__lurkbox && window.__lurkbox.dispatch && window.__lurkboxDemo)');
      await js(PAD);
      await waitFor('Following', "document.querySelectorAll('[data-view=following] .grid .card').length >= 5");
      // A on the first live card (once more if a busy machine dropped the press).
      const playerOpen = "!document.getElementById('player-screen').hidden";
      for (let i = 0; i < 3 && !(await js(playerOpen)); i++) {
        await js("document.querySelector('[data-view=following] .grid-live .card').focus(); true");
        await js('__pad.press("A")');
        await waitFor('the player', playerOpen, 8000).catch(() => null);
      }
      await waitFor('the player', playerOpen);
      // The backlog has a reply, a watch streak, a mention and an announcement; live messages bring the rest.
      const kinds = {
        reply: has('.chat-msg .chat-reply'),
        streak: has('.chat-card.card-streak .chat-card-body .chat-nick'),
        mention: has('.chat-msg.mention'),
        announcement: has('.chat-card.card-announcement.ann-blue'),
        first: has('.chat-msg.first-msg .chat-label'),
        resub: has('.chat-card.card-sub .chat-card-body'),
        highlighted: has('.chat-msg.hl-msg'),
        cheer: "[...document.querySelectorAll('#chat .chat-msg.cheer-msg .cheer')].some((c) => c.querySelector('img.emote[data-provider=cheer]') && c.querySelector('.cheer-amt').textContent === '100')",
        at: has('.chat-msg.mention .chat-at.me'),
        raid: has('.chat-card.card-raid'),
      };
      for (const [k, code] of Object.entries(kinds)) { await waitFor(`a ${k} message`, code, 90000); log(k); }
      log(`seen: ${Object.keys(kinds).join(', ')}`);
      await shot('kinds');
      if (SHOTS) { await js("document.querySelector('#chat .chat-msg.cheer-msg').scrollIntoView({ block: 'center' }); true"); await sleep(400); await shot('cheer'); await js('window.__lurkbox.player.chat.jumpToLatest(); true'); }
      // The reply line names the parent and, chosen, reaches it (still in the list) without a toast.
      const parentId = await js("document.querySelector('#chat .chat-msg[data-reply-id]').dataset.replyId");
      if (!(await js(`!!document.querySelector('#chat .chat-msg[data-id="${parentId}"]')`))) throw new Error('the reply\'s parent is not in the list');
      await js("document.querySelector('#chat .chat-msg[data-reply-id] .chat-reply').click(); true");
      await waitFor('the parent flashed', `document.querySelector('#chat .chat-msg[data-id="${parentId}"]').classList.contains('flash')`, 3000);
      // The mention is counted on the @ button and listed.
      await waitFor('the @ count', "(() => { const c = document.querySelector('#chat .chat-mentions .mention-count'); return c && !c.hidden && Number(c.textContent) >= 1; })()", 5000);
      await js("document.querySelector('#chat .chat-mentions').click(); true");
      await waitFor('the Mentions list', "[...document.querySelectorAll('.mentions-modal .mention-item')].some((n) => /are you watching this/.test(n.textContent))", 5000);
      await shot('mentions');
      await js('__pad.press("B")');
      await waitFor('the list closed', "!document.querySelector('.mentions-modal')", 5000);
      if (await js("!document.querySelector('#chat .chat-mentions .mention-count').hidden")) throw new Error('the @ count stayed after opening the list');

      // Reply from the user card.
      await js("window.__lurkbox.player.chat.openUser([...document.querySelectorAll('#chat .chat-list > .chat-msg[data-uid]')].filter((n) => n.dataset.uid && !n.classList.contains('own') && /^demo-/.test(n.dataset.id)).pop()); true");
      await waitFor('the user card with Reply', "!!document.querySelector('.user-card-modal [data-focus-key=uc-reply]')", 5000);
      const target = await js("document.querySelector('.user-card-modal .modal-title, .user-card-modal h2') ? document.querySelector('.user-card-modal .modal-title, .user-card-modal h2').textContent : ''");
      await js("document.querySelector('.user-card-modal [data-focus-key=uc-reply]').click(); true");
      await waitFor('the reply bar', "(() => { const r = document.querySelector('#chat .cm-reply'); return r && !r.hidden && /Replying to @/.test(r.textContent); })()", 5000);
      await js("window.__lurkbox.player.composer.setDraft('agreed!'); window.__lurkbox.player.composer.send(); true");
      await waitFor('the reply echoed', "[...document.querySelectorAll('#chat .chat-msg.own')].some((n) => /^demo-msg-/.test(n.dataset.id || '') && n.querySelector('.chat-reply') && /agreed!/.test(n.textContent))", 10000);
      if (await js("!document.querySelector('#chat .cm-reply').hidden")) throw new Error('the reply bar stayed after sending');
      log(`replied to ${target || 'a chatter'}`);

      // Easier to find: a click on the message's text (not only the name) opens the same card.
      const other = "[...document.querySelectorAll('#chat .chat-list > .chat-msg[data-uid]:not(.chat-card)')].filter((n) => n.dataset.uid && !n.classList.contains('own') && /^demo-/.test(n.dataset.id) && n.querySelector(':scope > .chat-text') && n.querySelector('.chat-nick')).pop()";
      await js(`(() => { const t = ${other}.querySelector(':scope > .chat-text'); const r = t.getBoundingClientRect(); t.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })); return true; })()`);
      await waitFor('the user card from the text', "!!document.querySelector('.user-card-modal [data-focus-key=uc-reply]')", 5000);
      await js('__pad.press("B")');
      await waitFor('the card closed', "!document.querySelector('.user-card-modal')", 5000);
      // A controller: Up from the message box picks a line, which says X replies; X opens the reply straight away.
      // (The on-screen keyboard from typing the reply may still be up: B closes it first.)
      for (let i = 0; i < 3 && (await js("!!document.querySelector('.osk-key')")); i++) { await js('__pad.press("B")'); await new Promise((r) => setTimeout(r, 300)); }
      if (!(await js('window.__lurkbox.player.startLinePick()'))) throw new Error('no line to pick');
      await waitFor('the pick hint', "(() => { const h = document.querySelector('#chat .chat-msg.picked .pick-hint'); return !!h && /reply/.test(h.textContent); })()", 5000);
      await js('__pad.press("X")');
      await waitFor('the reply bar from X', "(() => { const r = document.querySelector('#chat .cm-reply'); return r && !r.hidden && /Replying to @/.test(r.textContent); })()", 5000);
      if (await js("!!document.querySelector('#chat .chat-msg.picked')")) throw new Error('the line stayed picked after X');
      await js('window.__lurkbox.player.composer.setReply(null); true');
      log('a click on the text opens the card; X on a picked line replies');

      // Add to quick chat (this channel).
      const before = await js('JSON.stringify(window.__lurkbox.state.settings.quickChat.channels)');
      await js("window.__lurkbox.player.chat.openUser([...document.querySelectorAll('#chat .chat-list > .chat-msg[data-uid]')].filter((n) => n.dataset.uid && !n.classList.contains('own') && n.dataset.text).pop()); true");
      await waitFor('Add to quick chat', "!!document.querySelector('.user-card-modal [data-focus-key=uc-quick]')", 5000);
      const phrase = await js("document.querySelector('.user-card-modal .user-card-msg').textContent");
      await js("document.querySelector('.user-card-modal [data-focus-key=uc-quick]').click(); true");
      await waitFor('the scope picker', "document.querySelectorAll('.pick-item').length >= 2", 5000);
      await js("[...document.querySelectorAll('.pick-item')].find((n) => / only$/.test(n.textContent)).click(); true");
      await waitFor('the phrase saved for this channel', `Object.values(window.__lurkbox.state.settings.quickChat.channels || {}).some((c) => (c.phrases || []).includes(${JSON.stringify(phrase)}))`, 5000);
      if (before === (await js('JSON.stringify(window.__lurkbox.state.settings.quickChat.channels)'))) throw new Error('quick chat did not change');
      log(`quick chat: "${phrase}"`);

      // A timeout greys out that chatter's messages.
      const uid = await js("[...document.querySelectorAll('#chat .chat-list > .chat-msg[data-uid]')].filter((n) => n.dataset.uid && !n.classList.contains('own') && n.querySelector(':scope > .chat-text')).pop().dataset.uid");
      // (Demo chatters keep talking after it; on Twitch a timed-out user can't, so only the messages already there count.)
      await js(`window.__cleared = [...document.querySelectorAll('#chat .chat-msg[data-uid="${uid}"]')]; window.__lurkbox.player.chat.onLine('@ban-duration=600;target-user-id=${uid} :tmi.twitch.tv CLEARCHAT #x :someone', { send() {} }); true`);
      await waitFor('the timed-out messages greyed', `window.__cleared.length && window.__cleared.every((n) => n.classList.contains('cleared') && /message deleted/.test(n.textContent)) && [...document.querySelectorAll('#chat .chat-msg.system')].some((n) => /timed out for 10m/.test(n.textContent))`, 5000);
      await shot('done');
      finish(0, 'reply, watch streak, mention (+ @ list), announcement, first message, resub, highlight, cheer and raid shown; Reply sends a Twitch reply; Add to quick chat saves for the channel; a timeout greys out messages');
    } catch (e) {
      console.log('[chat-kinds] cheers:', await js("JSON.stringify([...document.querySelectorAll('#chat .chat-label')].filter((n) => /Cheered/.test(n.textContent)).map((n) => n.parentNode.innerHTML.slice(0, 600)))").catch((x) => String(x)));
      console.log('[chat-kinds] cleared:', await js("window.__cleared ? JSON.stringify(window.__cleared.map((n) => [n.className, n.textContent.slice(0, 60), n.isConnected])) + ' sys:' + JSON.stringify([...document.querySelectorAll('#chat .chat-msg.system')].map((n) => n.textContent).slice(-3)) : 'none'").catch((x) => String(x)));
      console.log('[chat-kinds] modal:', await js("(document.querySelector('.modal') || {}).outerHTML || 'none'").catch(() => '?'));
      await shot('FAILED').catch(() => {});
      finish(1, e.message);
    }
  });
});

require('../../src/main/main.js');
