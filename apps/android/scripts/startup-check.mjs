// Android startup check: installs an APK on the connected device or emulator (adb), launches Lurkbox and checks that
// the app actually started: the rail and a screen are drawn, and the WebView logged no uncaught error. Catches startup
// crashes that only happen in a real WebView, like the blank screen of v0.2.0–v0.3.0 (browser timers called as
// methods throw "Illegal invocation" there, not in Node).
//   node apps/android/scripts/startup-check.mjs <app.apk> [screenshot.png]
// Needs a debug APK: the page is read through WebView DevTools, which Capacitor only enables in debuggable builds.
import fs from 'node:fs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';

const APP_ID = 'io.github.lurkbox.Lurkbox';
const PORT = 9333;
const [apk, shot] = process.argv.slice(2);
if (!apk) { console.error('usage: startup-check.mjs <app.apk> [screenshot.png]'); process.exit(2); }

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const adbTry = (...args) => { const r = spawnSync('adb', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); return r.status === 0 ? r.stdout.trim() : ''; };
// Errors that aren't Lurkbox's: Capacitor's own script injects the safe-area variables before the page has an
// element to put them on (harmless: touch.css falls back to env(safe-area-inset-*)).
const KNOWN = [/Error injecting safe area CSS/];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(what, fn, ms) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e.message; }
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (last: ${JSON.stringify(last)})` : ''}`);
}

/** Evaluates an expression in the app's page over the Chrome DevTools Protocol. */
async function evaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('DevTools socket failed')); });
  try {
    return await new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`no answer in 30 s to ${expression.slice(0, 60)}`)), 30_000);
      ws.onclose = () => { clearTimeout(timer); rej(new Error('DevTools socket closed')); };
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id !== 1) return;
        clearTimeout(timer);
        if (msg.error) rej(new Error(msg.error.message));
        else if (msg.result.exceptionDetails) rej(new Error(msg.result.exceptionDetails.text));
        else res(msg.result.result.value);
      };
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
  } finally { ws.close(); }
}

function uncaught() {
  // Capacitor copies the page's console to logcat (tag Capacitor/Console); Chromium logs uncaught errors as chromium.
  const log = adbTry('logcat', '-d', '-s', 'Capacitor/Console:*', 'chromium:*');
  return log.split('\n')
    .filter((l) => /Uncaught|Unhandled|startup failed|TypeError|ReferenceError|SyntaxError/.test(l))
    .filter((l) => !KNOWN.some((re) => re.test(l)));
}

/**
 * The app's page in WebView DevTools, found again on every call: the process, its DevTools socket, the adb forward
 * and the target can change (a restarted process, a reloaded page), and a stale one only fails.
 */
let lastPid = '';
async function findPage() {
  const pid = adbTry('shell', 'pidof', APP_ID);
  if (!pid) throw new Error('the app is not running');
  if (lastPid && pid !== lastPid) console.log(`the app process changed: ${lastPid} → ${pid}`);
  lastPid = pid;
  const unix = adbTry('shell', 'cat', '/proc/net/unix');
  const socket = (unix.match(new RegExp(`@(webview_devtools_remote_${pid})\\b`)) || [])[1];
  if (!socket) throw new Error('no WebView DevTools socket yet');
  adb('forward', `tcp:${PORT}`, `localabstract:${socket}`);
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  const page = list.find((t) => t.type === 'page' && /^https:\/\/localhost\//.test(t.url));
  if (!page) throw new Error(`no app page among ${list.length} target(s)`);
  return page;
}

/** evaluate() in the app's page as it is now. */
const evalPage = async (expression) => evaluate((await findPage()).webSocketDebuggerUrl, expression);

// The whole run's log goes to a file as it happens: the checks below clear logcat, and with it the app's start.
const LOGCAT = shot ? shot.replace(/\.png$/, '') + '-logcat.txt' : '';
let logcat = null;

let failed = '';
try {
  console.log(`installing ${apk}`);
  adb('install', '-r', '-g', apk);
  adbTry('shell', 'am', 'force-stop', APP_ID);
  adb('logcat', '-c');
  if (LOGCAT) logcat = spawn('adb', ['logcat'], { stdio: ['ignore', fs.openSync(LOGCAT, 'w'), 'ignore'] });
  adb('shell', 'am', 'start', '-W', '-n', `${APP_ID}/.MainActivity`);

  const pid = await waitFor('the app process', () => adbTry('shell', 'pidof', APP_ID), 60_000);
  console.log(`running, pid ${pid}`);
  // Right after boot the emulator can still update the WebView package, and that kills apps using it ("stop
  // com.google.android.webview due to start failure"); the process may come back for a broadcast, without the
  // activity. Not Lurkbox's fault: start the activity again.
  let relaunched = 0;
  const page = await waitFor('the app page', async () => {
    try { return await findPage(); } catch (e) {
      const top = adbTry('shell', 'dumpsys', 'activity', 'activities').split('\n').find((l) => /ResumedActivity/.test(l)) || '';
      if (!top.includes(APP_ID) && relaunched < 3) {
        relaunched++;
        console.log(`Lurkbox is not in front (${top.trim() || 'nothing resumed'}): starting it again`);
        adbTry('shell', 'am', 'start', '-W', '-n', `${APP_ID}/.MainActivity`);
      }
      throw e;
    }
  }, 90_000);
  console.log(`page ${page.url}`);

  // Started: main.js ran up to buildRail() (the rail has entries) and a screen was drawn into #content.
  const state = await waitFor('the rail and a screen', async () => {
    const early = uncaught();
    if (early.length) return { error: early };
    const s = await evalPage(`({
      rail: document.querySelectorAll('#rail button, #rail [role="button"], #rail a').length,
      content: document.querySelector('#content') ? document.querySelector('#content').childElementCount : 0,
      modal: document.querySelector('#modal-root') ? document.querySelector('#modal-root').childElementCount : 0,
      app: !!window.__lurkbox,
      title: document.title,
    })`);
    if (s.app && s.rail > 0 && (s.content > 0 || s.modal > 0)) return s;
    throw new Error(JSON.stringify(s)); // not yet: waitFor keeps it as the last state
  }, 90_000);
  if (state.error) throw new Error(`uncaught errors in the WebView:\n${state.error.join('\n')}`);
  console.log(`started: ${JSON.stringify(state)}`);

  await sleep(5000); // let anything scheduled at startup (update check, auth) run before reading the log
  const errors = uncaught();
  if (errors.length) throw new Error(`uncaught errors in the WebView:\n${errors.join('\n')}`);
  if (!adbTry('shell', 'pidof', APP_ID)) throw new Error('the app process exited');
  console.log('no uncaught errors');

  // Go-live notifications: turning them on (the install granted the permission) schedules the job, and a forced run
  // finishes cleanly without a twitch.tv sign-in.
  console.log(`go-live before: ${JSON.stringify(await evalPage('window.lurkbox.goLiveStatus ? window.lurkbox.goLiveStatus() : null'))}`);
  const golive = await evalPage('window.lurkbox.goLiveSet ? window.lurkbox.goLiveSet(true) : null');
  if (!golive || !golive.supported || !golive.enabled) throw new Error(`go-live notifications didn't turn on: ${JSON.stringify(golive)}`);
  console.log(`go-live: ${JSON.stringify(golive)}`);
  await sleep(3000); // the first check runs right away when turned on; only the forced job's line counts
  adb('logcat', '-c');
  adb('shell', 'cmd', 'jobscheduler', 'run', '-f', APP_ID, '4801');
  const ran = await waitFor('the go-live check', () => adbTry('logcat', '-d', '-s', 'Lurkbox:*').split('\n').filter((l) => l.includes('[go-live]')).pop(), 60_000);
  if (/failed/.test(ran)) throw new Error(`the go-live check failed: ${ran}`);
  console.log(`go-live check: ${ran.replace(/^.*\[go-live\]/, '[go-live]')}`);

  // The alarm chain (the default "every few minutes" mode) is set.
  if (!/GOLIVE_ALARM/.test(adbTry('shell', 'dumpsys', 'alarm'))) throw new Error('the go-live alarm is not set');
  console.log('go-live alarm: set');

  // Instant mode: the foreground service starts (no sign-in in CI, so it waits) and stops again with the mode.
  adb('logcat', '-c');
  const instant = await evalPage("window.lurkbox.goLiveSet(true, 'instant')");
  if (!instant || instant.mode !== 'instant') throw new Error(`instant mode didn't turn on: ${JSON.stringify(instant)}`);
  const svc = () => /GoLiveService/.test(adbTry('shell', 'dumpsys', 'activity', 'services', APP_ID));
  await waitFor('the instant go-live service', () => svc(), 20_000);
  const said = await waitFor('the instant service\'s first line', () => adbTry('logcat', '-d', '-s', 'Lurkbox:*').split('\n').filter((l) => l.includes('[go-live] instant:')).pop(), 20_000);
  console.log(`go-live instant: ${said.replace(/^.*\[go-live\]/, '[go-live]')}`);
  await evalPage("window.lurkbox.goLiveSet(true, 'check')");
  await waitFor('the instant service to stop', () => !svc(), 20_000);
  if (!adbTry('shell', 'pidof', APP_ID)) throw new Error('the app process exited');
  console.log('go-live instant: stopped with the mode');

  // Full screen: the bars hide and come back, and the app stays up.
  await evalPage('window.lurkbox.setImmersive ? window.lurkbox.setImmersive(true) : Promise.reject(new Error("no setImmersive"))');
  await sleep(1000);
  await evalPage('window.lurkbox.setImmersive(false)');
  await sleep(500);
  if (!adbTry('shell', 'pidof', APP_ID)) throw new Error('the app process exited after full screen');
  console.log('full screen: on and off');

  // Audio only in the background: the media-playback service starts with its notification and stops again.
  const audioSvc = () => /AudioService/.test(adbTry('shell', 'dumpsys', 'activity', 'services', APP_ID));
  await evalPage("window.Capacitor.Plugins.LurkboxNative.backgroundAudio({ on: true, playing: true, title: 'Test' })");
  await waitFor('the background audio service', () => audioSvc(), 20_000);
  await evalPage("window.Capacitor.Plugins.LurkboxNative.backgroundAudio({ on: false, playing: false, title: '' })");
  await waitFor('the background audio service to stop', () => !audioSvc(), 20_000);
  if (!adbTry('shell', 'pidof', APP_ID)) throw new Error('the app process exited after background audio');
  console.log('background audio: started and stopped');

  // A tapped go-live notification while Lurkbox runs: its intent opens the channel in the player.
  const before = await evalPage('performance.timeOrigin');
  // What opens and closes the player from here on, for the failure report (a flake seen a few times, not reproduced).
  await evalPage(`(() => { const p = window.__lurkbox.player; window.__trace = [];
    const t0 = performance.now(); const log = (what) => window.__trace.push(Math.round(performance.now() - t0) + 'ms ' + what + ' ' + (new Error().stack || '').split('\\n').slice(2, 7).join(' < '));
    for (const k of ['close', 'openLive', 'show']) { const f = p[k].bind(p); p[k] = (...a) => { log(k + ' ' + JSON.stringify(a[0] && a[0].login || '')); return f(...a); }; }
    return true; })()`);
  const started = adb('shell', 'am', 'start', '-W', '-n', `${APP_ID}/.MainActivity`, '-a', 'android.intent.action.VIEW', '--es', 'io.github.lurkbox.Lurkbox.OPEN_LOGIN', 'twitch', '--es', 'io.github.lurkbox.Lurkbox.OPEN_NAME', 'Twitch');
  const opened = await waitFor('the channel from the notification', async () => {
    const p = await evalPage('(() => { const p = window.__lurkbox.player; return p && p.current ? { active: !!p.active, login: p.current.login || null } : null; })()');
    if (p && p.active && p.login === 'twitch') return p;
    throw new Error(JSON.stringify(p));
  }, 30_000).catch(async (e) => {
    console.log(`am start: ${started.replace(/\n/g, ' | ')}`);
    try {
      const now = await evalPage(`(() => { const p = window.__lurkbox && window.__lurkbox.player; return {
        reloaded: performance.timeOrigin !== ${before}, url: location.href, body: document.body.className,
        visible: document.visibilityState, focus: document.hasFocus(),
        player: p ? { active: !!p.active, current: p.current, hidden: p.screen && p.screen.hidden } : null,
        videos: document.querySelectorAll('video').length, iframes: document.querySelectorAll('iframe').length,
        fullscreen: !!document.fullscreenElement, trace: window.__trace }; })()`);
      console.log(`page after the intent: ${JSON.stringify(now)}`);
    } catch (e2) { console.log(`page after the intent: ${e2.message}`); }
    try { console.log(`DevTools targets: ${JSON.stringify((await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).map((t) => `${t.type} ${t.url.slice(0, 60)}`))}`); } catch {}
    console.log(`activity: ${adbTry('shell', 'dumpsys', 'activity', 'activities').split('\n').filter((l) => /mResumedActivity|ResumedActivity:|mFocusedApp|pinned|PIP|isInPictureInPicture/i.test(l)).map((l) => l.trim()).join(' | ')}`);
    console.log(`open lines:\n${adbTry('logcat', '-d').split('\n').filter((l) => /\[open\]|Lurkbox|Capacitor\/Console/.test(l)).slice(-40).join('\n')}`);
    throw e;
  });
  console.log(`opened from a notification: ${JSON.stringify(opened)}`);

  // Picture-in-picture: a video playing in the open player, then Home: Android 12+ moves it to the small window by
  // itself (pip.js tells MainActivity, which sets setAutoEnterEnabled). A canvas stream stands in for the stream.
  const played = await evalPage(`(async () => {
    const c = document.createElement('canvas'); c.width = 160; c.height = 90;
    const g = c.getContext('2d'); let n = 0;
    window.__pipTimer = setInterval(() => { g.fillStyle = n++ % 2 ? '#a33' : '#3a3'; g.fillRect(0, 0, 160, 90); }, 100);
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = c.captureStream(10);
    document.getElementById('player-host').append(v);
    await v.play();
    return !v.paused;
  })()`);
  if (!played) throw new Error('the test video did not play');
  await waitFor('the picture-in-picture request', () => adbTry('logcat', '-d', '-s', 'Lurkbox:*').split('\n').filter((l) => l.includes('[pip]')).pop(), 15_000)
    .then((l) => console.log(`pip: ${l.replace(/^.*\[pip\]/, '[pip]')}`));
  adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
  const pinned = await waitFor('picture-in-picture after Home', () => {
    const tasks = adbTry('shell', 'dumpsys', 'activity', 'activities').split('\n').filter((l) => l.includes(APP_ID) && /mode=|windowingMode|pinned/i.test(l));
    return tasks.find((l) => /pinned/i.test(l)) || (() => { throw new Error(tasks.slice(0, 3).map((l) => l.trim()).join(' | ') || 'no task lines'); })();
  }, 15_000);
  console.log(`picture-in-picture: ${pinned.trim().slice(0, 160)}`);
} catch (e) {
  failed = e.message;
} finally {
  if (shot) {
    try { fs.writeFileSync(shot, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 })); console.log(`screenshot: ${shot}`); } catch {}
  }
  if (logcat) { await sleep(1000); logcat.kill(); }
  adbTry('forward', '--remove', `tcp:${PORT}`);
}

if (failed) {
  console.error(`\nFAIL: ${failed}`);
  const errors = uncaught();
  if (errors.length) console.error(`\nWebView errors:\n${errors.join('\n')}`);
  // The page's start and its native listeners, for the open flake: a notification tapped with no listener left.
  if (logcat) {
    const starts = fs.readFileSync(LOGCAT, 'utf8').split('\n').filter((l) => /\[page\]|\[open\]|methodName: (addListener|removeListener|removeAllListeners|takeOpenRequest)|Loading app/.test(l));
    console.error(`\npage start and listeners:\n${starts.slice(0, 80).join('\n') || '(none)'}`);
  }
  const crash = adbTry('logcat', '-d', '-s', 'AndroidRuntime:E', 'ActivityManager:I', 'ActivityTaskManager:I', 'Lurkbox:*', 'Capacitor:*', 'Capacitor/Plugin:*', 'chromium:*');
  console.error(`\nlogcat (app, activities, crashes):\n${crash.split('\n').slice(-80).join('\n') || '(empty)'}`);
  process.exit(1);
}
console.log('\nPASS: Lurkbox started on Android');
