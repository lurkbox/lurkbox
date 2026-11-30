'use strict';
// The command line: `lurkbox <channel>` (or a twitch.tv link), `--channel=<login>`, `--vod=<id>` (or a twitch.tv/videos
// link), `--windowed`. Everything else (Chromium and Electron switches, the app path in development) is ignored here.

const LOGIN = /^[a-z0-9_]{1,25}$/;
const RESERVED = new Set(['videos', 'directory', 'search', 'settings', 'subscriptions', 'inventory', 'drops', 'p', 'downloads', 'jobs', 'turbo', 'prime', 'friends', 'messages', 'wallet', 'login', 'signup', 'activate']);

/** A Twitch link or a bare word → { channel } or { vod }, else null. */
function parseTarget(arg) {
  const s = String(arg || '').trim();
  if (!s || s.startsWith('-')) return null;
  const m = /^(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/([^?#]*)/i.exec(s);
  if (m) {
    const parts = m[1].split('/').filter(Boolean);
    if (parts[0] === 'videos' && /^\d{1,15}$/.test(parts[1] || '')) return { vod: parts[1] };
    const login = (parts[0] || '').toLowerCase();
    return LOGIN.test(login) && !RESERVED.has(login) ? { channel: login } : null;
  }
  if (s.includes('/') || s.includes('.')) return null; // a path (the app folder in development), not a channel
  const login = s.toLowerCase();
  return LOGIN.test(login) ? { channel: login } : null;
}

/** argv without the executable → { channel, vod, windowed }. Flags win over a positional target. */
function parseLaunch(argv) {
  const value = (name) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null; };
  let channel = null;
  let vod = null;
  for (const a of argv) {
    const t = parseTarget(a);
    if (t && t.channel && !channel) channel = t.channel;
    if (t && t.vod && !vod) vod = t.vod;
  }
  const flagChannel = (value('channel') || '').toLowerCase();
  if (LOGIN.test(flagChannel)) channel = flagChannel;
  const flagVod = value('vod') || '';
  if (/^\d{1,15}$/.test(flagVod)) vod = flagVod;
  return { channel, vod, windowed: argv.includes('--windowed') };
}

module.exports = { parseLaunch, parseTarget };
