import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpDir } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { installMode, downloadAppImage, createUpdater, verifySums, rollbackCheck, markHealthy, PENDING_FILE } = require('../../src/main/updater.js');
const { demoUpdateHop } = require('../../src/main/demo.js');
const { parseRelease } = require('@lurkbox/core/src/shared/updates.js');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const NEW = Buffer.from('#!/bin/sh\necho new lurkbox\n');
// A test signing key; downloads are given its public half (the app's built-in key is the release workflow's).
const KEYS = crypto.generateKeyPairSync('ed25519');
const PUB = KEYS.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const OTHER = crypto.generateKeyPairSync('ed25519').privateKey;
const signB64 = (data, key = KEYS.privateKey) => crypto.sign(null, data, key).toString('base64');

/** GitHub as one-hop requests: the assets redirect to the asset host, like the real downloads. */
function github({ version = '0.2.0', body = NEW, sums = null, assetHost = 'release-assets.githubusercontent.com', sig = 'good' } = {}) {
  const name = `Lurkbox-${version}-x86_64.AppImage`;
  const base = `https://github.com/lurkbox/lurkbox/releases/download/v${version}/`;
  const files = { [name]: body, 'SHA256SUMS.txt': Buffer.from(sums != null ? sums : `${sha(body)}  ${name}\n${'0'.repeat(64)}  Lurkbox-${version}-android.apk\n`) };
  if (sig === 'good') files['SHA256SUMS.txt.sig'] = Buffer.from(signB64(files['SHA256SUMS.txt']));
  else if (sig === 'other-key') files['SHA256SUMS.txt.sig'] = Buffer.from(signB64(files['SHA256SUMS.txt'], OTHER));
  else if (sig === 'stale') files['SHA256SUMS.txt.sig'] = Buffer.from(signB64(Buffer.from('earlier sums\n')));
  const raw = { tag_name: `v${version}`, html_url: `https://github.com/lurkbox/lurkbox/releases/tag/v${version}`, assets: Object.keys(files).map((n) => ({ name: n, size: files[n].length, browser_download_url: base + n })) };
  const calls = [];
  const hop = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.hostname === 'api.github.com') return new Response(JSON.stringify(raw), { status: 200, headers: { etag: '"a"' } });
    if (u.hostname === 'github.com') return new Response(null, { status: 302, headers: { location: `https://${assetHost}/f/${u.pathname.split('/').pop()}` } });
    const f = files[u.pathname.split('/').pop()];
    return f ? new Response(f, { status: 200, headers: { 'content-length': String(f.length) } }) : new Response('', { status: 404 });
  };
  return { hop, calls, raw, release: parseRelease(raw) };
}

function appImage(dir) {
  const file = path.join(dir, 'Lurkbox.AppImage');
  fs.writeFileSync(file, 'old', { mode: 0o755 });
  return file;
}

test('install mode: Flatpak, a writable AppImage, else manual', () => {
  const dir = tmpDir();
  const file = appImage(dir);
  assert.equal(installMode({ FLATPAK_ID: 'io.github.lurkbox.Lurkbox', APPIMAGE: file }), 'flatpak');
  assert.equal(installMode({ APPIMAGE: file }), 'appimage');
  assert.equal(installMode({}), 'manual');
  assert.equal(installMode({ APPIMAGE: 'relative.AppImage' }), 'manual');
  assert.equal(installMode({ APPIMAGE: path.join(dir, 'missing.AppImage') }), 'manual');
  assert.equal(installMode({ APPIMAGE: file }, { access: () => { throw new Error('EACCES'); }, stat: fs.statSync }), 'manual');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('AppImage download: checked against SHA256SUMS.txt, then moved over the running file (executable), nothing left behind', async () => {
  const dir = tmpDir();
  const target = appImage(dir);
  const gh = github();
  const progress = [];
  const r = await downloadAppImage({ hop: gh.hop, release: gh.release, target, publicKey: PUB, pendingFile: path.join(dir, PENDING_FILE), onProgress: (p) => progress.push(p) });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(target, 'utf8'), NEW.toString());
  assert.equal(fs.statSync(target).mode & 0o777, 0o755);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Lurkbox.AppImage', 'Lurkbox.AppImage.previous', PENDING_FILE]);
  assert.equal(fs.readFileSync(`${target}.previous`, 'utf8'), 'old');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, PENDING_FILE), 'utf8')), { to: '0.2.0', target, previous: `${target}.previous`, starts: 0 });
  assert.deepEqual(progress.at(-1), { received: NEW.length, total: NEW.length });
  assert.ok(gh.calls.some((u) => u.startsWith('https://release-assets.githubusercontent.com/')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('AppImage download: a wrong checksum, a missing one or a redirect off GitHub leave the running file alone', async () => {
  for (const [why, gh, re] of [
    ['wrong checksum', github({ sums: `${'f'.repeat(64)}  Lurkbox-0.2.0-x86_64.AppImage\n` }), /SHA-256/],
    ['no checksum', github({ sums: '' }), /no checksum/],
    ['redirect elsewhere', github({ assetHost: 'evil.example' }), /not followed/],
    ['unsigned release', github({ sig: 'none' }), /not signed/],
    ['signed with another key', github({ sig: 'other-key' }), /signature does not verify/],
    ['signature of other checksums', github({ sig: 'stale' }), /signature does not verify/],
  ]) {
    const dir = tmpDir();
    const target = appImage(dir);
    const r = await downloadAppImage({ hop: gh.hop, release: gh.release, target, publicKey: PUB });
    assert.equal(r.ok, false, why);
    assert.match(r.error, re, why);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old', why);
    assert.deepEqual(fs.readdirSync(dir), ['Lurkbox.AppImage'], why);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('updater: check → Download → ready → Restart relaunches; Flatpak and manual copies never download', async () => {
  const dir = tmpDir();
  const target = appImage(dir);
  const gh = github();
  const states = [];
  let relaunched = 0;
  const u = createUpdater({ hop: gh.hop, publicKey: PUB, current: '0.1.0', cacheFile: path.join(dir, 'update-check.json'), getSettings: () => ({}), onState: (s) => states.push(s), env: { APPIMAGE: target }, relaunch: () => { relaunched++; }, setInterval: () => 0, clearInterval: () => {} });
  assert.equal(u.state().install, 'appimage');
  assert.deepEqual(await u.install(), { ok: false, reason: 'not-ready' });
  let s = await u.check();
  assert.equal(s.available, true);
  assert.ok(fs.existsSync(path.join(dir, 'update-check.json')));
  s = await u.download();
  assert.equal(s.download.status, 'ready');
  assert.ok(states.some((x) => x.download.status === 'downloading'));
  assert.equal(fs.readFileSync(target, 'utf8'), NEW.toString());
  assert.deepEqual(await u.install(), { ok: true });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(relaunched, 1);

  const flat = createUpdater({ hop: gh.hop, current: '0.1.0', cacheFile: path.join(dir, 'f.json'), getSettings: () => ({}), env: { FLATPAK_ID: 'x', APPIMAGE: target }, setInterval: () => 0 });
  await flat.check();
  s = await flat.download();
  assert.equal(s.install, 'flatpak');
  assert.equal(s.note, 'flatpak');
  assert.equal(s.download.status, 'idle');
  const manual = createUpdater({ hop: gh.hop, current: '0.1.0', cacheFile: path.join(dir, 'm.json'), getSettings: () => ({}), env: {}, setInterval: () => 0 });
  await manual.check();
  assert.equal((await manual.download()).download.status, 'idle');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('demo mode GitHub: a release with a verifiable AppImage behind a redirect', async () => {
  const dir = tmpDir();
  const target = appImage(dir);
  const hop = demoUpdateHop({ version: '0.2.0', appImage: NEW, privateKey: KEYS.privateKey });
  const u = createUpdater({ hop, publicKey: PUB, current: '0.1.0', cacheFile: path.join(dir, 'c.json'), getSettings: () => ({}), env: { APPIMAGE: target }, setInterval: () => 0 });
  assert.equal((await u.check()).latest.version, '0.2.0');
  assert.equal((await u.download()).download.status, 'ready');
  assert.equal(fs.readFileSync(target, 'utf8'), NEW.toString());
  fs.rmSync(dir, { recursive: true, force: true });
});

test('signature check: the right key over the exact bytes only', () => {
  const data = Buffer.from('abc  Lurkbox-1.0.0-x86_64.AppImage\n');
  assert.equal(verifySums(data, signB64(data), PUB), true);
  assert.equal(verifySums(Buffer.from('abd  Lurkbox-1.0.0-x86_64.AppImage\n'), signB64(data), PUB), false);
  assert.equal(verifySums(data, signB64(data, OTHER), PUB), false);
  assert.equal(verifySums(data, 'not base64 !!', PUB), false);
  assert.equal(verifySums(data, signB64(data), 'bad key'), false);
  // The built-in key is used by default, and test signatures don't pass it.
  assert.equal(verifySums(data, signB64(data)), false);
});

test('rollback: two starts that never got healthy, then the third goes back to the previous AppImage', () => {
  const dir = tmpDir();
  const target = appImage(dir);
  fs.writeFileSync(`${target}.previous`, 'previous');
  const pending = (p) => fs.writeFileSync(path.join(dir, PENDING_FILE), JSON.stringify(p));
  pending({ to: '0.3.0', target, previous: `${target}.previous`, starts: 0 });
  assert.deepEqual(rollbackCheck({ dir, current: '0.3.0' }), { rolledBack: false, pending: true });
  assert.deepEqual(rollbackCheck({ dir, current: '0.3.0' }), { rolledBack: false, pending: true });
  assert.deepEqual(rollbackCheck({ dir, current: '0.3.0' }), { rolledBack: true, pending: false, target });
  assert.equal(fs.readFileSync(target, 'utf8'), 'previous');
  assert.deepEqual(fs.readdirSync(dir), ['Lurkbox.AppImage']);
  // The previous version then starts normally.
  assert.deepEqual(rollbackCheck({ dir, current: '0.2.0' }), { rolledBack: false, pending: false });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rollback: a healthy start ends it; another version or a bad record just clears it', () => {
  const dir = tmpDir();
  const target = appImage(dir);
  const file = path.join(dir, PENDING_FILE);
  fs.writeFileSync(`${target}.previous`, 'previous');
  fs.writeFileSync(file, JSON.stringify({ to: '0.3.0', target, previous: `${target}.previous`, starts: 0 }));
  assert.equal(rollbackCheck({ dir, current: '0.3.0' }).pending, true);
  assert.equal(markHealthy({ dir }), true);
  assert.deepEqual(fs.readdirSync(dir), ['Lurkbox.AppImage']);
  assert.equal(markHealthy({ dir }), false);
  fs.writeFileSync(file, JSON.stringify({ to: '0.3.0', target, previous: `${target}.previous`, starts: 0 }));
  assert.equal(rollbackCheck({ dir, current: '0.2.5' }).pending, false);
  assert.equal(fs.existsSync(file), false);
  // A record pointing anywhere but <target>.previous is never acted on.
  fs.writeFileSync(file, JSON.stringify({ to: '0.3.0', target, previous: '/etc/passwd', starts: 9 }));
  assert.deepEqual(rollbackCheck({ dir, current: '0.3.0' }), { rolledBack: false, pending: false });
  assert.equal(fs.readFileSync(target, 'utf8'), 'old');
  fs.rmSync(dir, { recursive: true, force: true });
});
