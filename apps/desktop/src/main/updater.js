'use strict';
// Update notifications on the desktop (the shared checker: @lurkbox/core/src/shared/updates.js).
//
// How this copy updates (installMode): a Flatpak (FLATPAK_ID) updates through Discover or `flatpak update`; an AppImage
// whose file ($APPIMAGE) and folder are writable downloads the release's AppImage, checks it against SHA256SUMS.txt
// (itself verified with the Ed25519 update-signing key built into the app, so a changed release can't pass), keeps the
// running file as <AppImage>.previous, and replaces the file atomically (a temporary file in the same folder, then rename), so the next start is the new
// version ("Restart to update"); anything else (a development run, a read-only AppImage) shows the release page.
// Requests carry no cookies (netHop, like the HLS proxy) and reach only GitHub's hosts.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const shared = require('@lurkbox/core/src/shared/updates.js');

const MAX_APPIMAGE = 1024 * 1024 * 1024; // 1 GB
const MAX_SUMS = 64 * 1024;
const MAX_SIG = 1024;
const PENDING_FILE = 'update-pending.json';
const MAX_FAILED_STARTS = 2; // the third start of a new version that never got healthy goes back to the previous one

/** 'flatpak' | 'appimage' | 'manual' for this launch. */
function installMode(env = process.env, { access = fs.accessSync, stat = fs.statSync } = {}) {
  if (env.FLATPAK_ID) return 'flatpak';
  const file = env.APPIMAGE;
  if (!file || !path.isAbsolute(file)) return 'manual';
  try {
    if (!stat(file).isFile()) return 'manual';
    access(file, fs.constants.W_OK);
    access(path.dirname(file), fs.constants.W_OK);
    return 'appimage';
  } catch { return 'manual'; }
}

/** Reads a Response body (web stream or arrayBuffer()) into a Buffer of at most `max` bytes. */
async function readBytes(res, max) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const b = Buffer.from(await res.arrayBuffer());
    if (b.length > max) throw new Error('response too large');
    return b;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { reader.cancel().catch(() => {}); throw new Error('response too large'); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** Reads a Response body into a string of at most `max` bytes. */
async function readText(res, max) {
  return (await readBytes(res, max)).toString('utf8');
}

/** True when `sig` (base64 text) is the Ed25519 signature of `data` by `publicKey` (SPKI DER, base64). */
function verifySums(data, sig, publicKey = shared.UPDATE_PUBLIC_KEY) {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    const raw = Buffer.from(String(sig).trim(), 'base64');
    return raw.length === 64 && crypto.verify(null, data, key, raw);
  } catch { return false; }
}

async function fetchAsset(hop, asset, max, what) {
  const res = await shared.fetchChecked(hop, asset.url, { headers: { 'User-Agent': 'Lurkbox-updater' } });
  if (res.status !== 200) throw new Error(`${what}: HTTP ${res.status}`);
  return readBytes(res, max);
}

/** The expected SHA-256 of an asset, from the release's SHA256SUMS.txt once its signature verifies. */
async function expectedSha(hop, release, name, publicKey) {
  const sums = shared.sumsAsset(release);
  if (!sums) throw new Error('the release has no SHA256SUMS.txt');
  const sigAsset = shared.sigAsset(release);
  if (!sigAsset) throw new Error('the release is not signed');
  const data = await fetchAsset(hop, sums, MAX_SUMS, 'checksums');
  const sig = await fetchAsset(hop, sigAsset, MAX_SIG, 'signature');
  if (!verifySums(data, sig.toString('utf8'), publicKey)) throw new Error('the release signature does not verify');
  const sha = shared.parseSums(data.toString('utf8')).get(name);
  if (!sha) throw new Error(`no checksum for ${name}`);
  return sha;
}

/**
 * Downloads the release's AppImage next to `target`, checks its SHA-256 and moves it over `target` (atomic rename on
 * the same file system; the running copy keeps its open file). Resolves { ok: true, sha256 } or { ok: false, error };
 * the temporary file never stays behind.
 */
async function downloadAppImage({ hop, release, target, publicKey, pendingFile = null, onProgress = () => {}, log = () => {} }) {
  const asset = shared.pickAsset(release, 'appimage');
  if (!asset) return { ok: false, error: 'the release has no AppImage' };
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.update-${crypto.randomBytes(4).toString('hex')}`);
  let fh = null;
  try {
    const sha = await expectedSha(hop, release, asset.name, publicKey);
    const res = await shared.fetchChecked(hop, asset.url, { headers: { 'User-Agent': 'Lurkbox-updater', Accept: 'application/octet-stream' } });
    if (res.status !== 200 || !res.body) throw new Error(`download: HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || asset.size || 0;
    if (total > MAX_APPIMAGE) throw new Error('the AppImage is too large');
    fh = await fs.promises.open(tmp, 'wx', 0o600);
    const hash = crypto.createHash('sha256');
    const reader = res.body.getReader();
    let received = 0;
    let last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > MAX_APPIMAGE) { reader.cancel().catch(() => {}); throw new Error('the AppImage is too large'); }
      hash.update(value);
      await fh.write(value);
      if (received - last >= 1024 * 1024) { last = received; onProgress({ received, total }); }
    }
    await fh.sync();
    await fh.close();
    fh = null;
    onProgress({ received, total });
    const got = hash.digest('hex');
    if (got !== sha) throw new Error('the download does not match its SHA-256 checksum');
    await fs.promises.chmod(tmp, 0o755);
    // The running file stays as <target>.previous (a hard link: no copy) until the new version starts up fine.
    const previous = `${target}.previous`;
    await fs.promises.rm(previous, { force: true });
    await fs.promises.link(target, previous).catch(() => fs.promises.copyFile(target, previous));
    await fs.promises.rename(tmp, target);
    if (pendingFile) writeJson(pendingFile, { to: release.version, target, previous, starts: 0 });
    log(`[update] ${asset.name} (${received} bytes, signature and sha256 ok) replaced ${target}; previous kept`);
    return { ok: true, sha256: got };
  } catch (e) {
    if (fh) await fh.close().catch(() => {});
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    log(`[update] download failed: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

function writeJson(file, v) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v));
  fs.renameSync(tmp, file);
}

/**
 * Rollback, at startup before any window. After an update, <userData>/update-pending.json names the new version and the
 * kept previous file. Each start of that version counts; markHealthy() (the UI loaded and stayed up) ends it and deletes
 * the previous file. A version that started MAX_FAILED_STARTS times without getting healthy is put back: the previous
 * file is renamed over the AppImage and Lurkbox restarts into it ({ rolledBack: true }). Any other version running
 * (already rolled back, or started by hand) just clears the record.
 */
function rollbackCheck({ dir, current, log = () => {}, fsx = fs }) {
  const file = path.join(dir, PENDING_FILE);
  let p;
  try { p = JSON.parse(fsx.readFileSync(file, 'utf8')); } catch { return { rolledBack: false, pending: false }; }
  const clear = () => { try { fsx.rmSync(file, { force: true }); } catch { /* gone */ } };
  if (!p || typeof p !== 'object' || typeof p.target !== 'string' || typeof p.previous !== 'string' || p.previous !== `${p.target}.previous`) { clear(); return { rolledBack: false, pending: false }; }
  if (p.to !== current) { clear(); return { rolledBack: false, pending: false }; }
  const starts = (Number(p.starts) || 0) + 1;
  if (starts > MAX_FAILED_STARTS) {
    clear();
    try {
      fsx.renameSync(p.previous, p.target);
      log(`[update] ${current} failed to start ${starts - 1} times: went back to the previous version`);
      return { rolledBack: true, pending: false, target: p.target };
    } catch (e) {
      log(`[update] rollback failed: ${e.message}`);
      return { rolledBack: false, pending: false };
    }
  }
  try { writeJson(file, { ...p, starts }); } catch { /* read-only: no rollback */ }
  log(`[update] first starts of ${current} after an update (${starts}/${MAX_FAILED_STARTS} before going back)`);
  return { rolledBack: false, pending: true };
}

/** The new version works: forget the pending update and delete the kept previous file. */
function markHealthy({ dir, log = () => {}, fsx = fs }) {
  const file = path.join(dir, PENDING_FILE);
  let p;
  try { p = JSON.parse(fsx.readFileSync(file, 'utf8')); } catch { return false; }
  try { fsx.rmSync(file, { force: true }); } catch { /* gone */ }
  if (p && typeof p.target === 'string' && p.previous === `${p.target}.previous`) {
    try { fsx.rmSync(p.previous, { force: true }); } catch { /* gone */ }
  }
  log(`[update] ${p && p.to} started fine; the previous version was removed`);
  return true;
}

/**
 * The desktop's updater: the shared checker plus the AppImage download and restart.
 * @param {object} o
 * @param {Function} o.hop  one request, no cookies, redirects returned (hls-proxy netHop(net))
 * @param {string} o.cacheFile  <userData>/update-check.json
 * @param {() => object} o.getSettings
 * @param {(state) => void} o.onState
 * @param {() => void} o.relaunch  restart into $APPIMAGE
 */
function createUpdater({ hop, current, cacheFile, publicKey, getSettings, onState = () => {}, log = () => {}, env = process.env, install = installMode(env), relaunch = () => {}, now, setInterval: every, clearInterval: stop, startDelay }) {
  const cache = {
    get() { try { return JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { return null; } },
    set(v) {
      try {
        const tmp = `${cacheFile}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(v));
        fs.renameSync(tmp, cacheFile);
      } catch (e) { log(`[update] could not save the check: ${e.message}`); }
    },
  };
  const checker = new shared.UpdateChecker({
    hop, current, install, cache, log, onChange: onState,
    enabled: () => getSettings().checkUpdates !== false,
    ...(now ? { now } : {}), ...(startDelay != null ? { startDelay } : {}), ...(every ? { setInterval: every } : {}), ...(stop ? { clearInterval: stop } : {}),
  });
  if (install === 'flatpak') checker.note = 'flatpak';
  let downloading = null;

  async function download() {
    const st = checker.state();
    if (install !== 'appimage' || !st.available || !checker.release) return st;
    if (st.download.status === 'ready') return st;
    if (downloading) return downloading;
    const version = checker.release.version;
    checker.setDownload({ status: 'downloading', version, received: 0, total: 0 });
    downloading = downloadAppImage({
      hop, release: checker.release, target: env.APPIMAGE, publicKey, log,
      pendingFile: path.join(path.dirname(cacheFile), PENDING_FILE),
      onProgress: (p) => checker.setDownload({ status: 'downloading', version, ...p }),
    }).then((r) => {
      checker.setDownload(r.ok ? { status: 'ready', version } : { status: 'failed', version, error: r.error });
      return checker.state();
    }).finally(() => { downloading = null; });
    return downloading;
  }

  async function install_() {
    const st = checker.state();
    if (install !== 'appimage' || st.download.status !== 'ready') return { ok: false, reason: 'not-ready' };
    log('[update] restarting into the new AppImage');
    setTimeout(() => relaunch(), 50); // after the answer reached the page
    return { ok: true };
  }

  return {
    checker,
    start: () => checker.start(),
    shutdown: () => checker.shutdown(),
    state: () => checker.state(),
    check: () => checker.check({ force: true }),
    download,
    install: install_,
  };
}

module.exports = { installMode, downloadAppImage, createUpdater, readText, verifySums, rollbackCheck, markHealthy, PENDING_FILE, MAX_FAILED_STARTS };
