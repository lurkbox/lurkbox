// What a chat message carries beyond its text (pure; unit-tested): replies, cheers, first messages, channel-point
// highlights and rewards, Power-ups, Hype Chat, Shared Chat; the USERNOTICE kinds (subs, gifts, raids, announcements,
// watch streaks…); and whether a message mentions you.

/** Twitch's reply tags → { id, userId, login, name, text } or null. */
export function replyOf(tags) {
  const id = tags['reply-parent-msg-id'];
  if (!id) return null;
  return {
    id,
    userId: tags['reply-parent-user-id'] || '',
    login: (tags['reply-parent-user-login'] || '').toLowerCase(),
    name: tags['reply-parent-display-name'] || tags['reply-parent-user-login'] || '',
    text: tags['reply-parent-msg-body'] || '',
    thread: tags['reply-thread-parent-msg-id'] || id,
  };
}

/** Twitch prefixes a reply with "@parent "; the reply line above the message already says who it answers. */
export function stripReplyPrefix(text, reply) {
  if (!reply || !reply.login) return text;
  const m = /^@(\S+)\s+/.exec(text);
  return m && m[1].toLowerCase() === reply.login ? text.slice(m[0].length) : text;
}

/** "12.34 USD"-style amount from Twitch's value/exponent/currency tags; '' when absent. */
export function paidAmount(tags) {
  const v = Number(tags['pinned-chat-paid-amount']);
  if (!Number.isFinite(v) || v <= 0) return '';
  const exp = Number(tags['pinned-chat-paid-exponent']) || 0;
  const cur = tags['pinned-chat-paid-currency'] || '';
  const n = v / 10 ** exp;
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur || 'USD' }).format(n); } catch { return `${n.toFixed(exp)} ${cur}`.trim(); }
}

const PAID_LEVELS = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN'];
// How long Twitch pins a Hype Chat at the top of chat, by level (seconds).
const PIN_SECONDS = [30, 150, 300, 600, 1800, 3600, 7200, 10800, 14400, 18000];

/** A Hype Chat's level (1–10) from pinned-chat-paid-level; 1 when the tag is missing or unknown. */
export function paidLevel(tags) {
  const i = PAID_LEVELS.indexOf(String(tags['pinned-chat-paid-level'] || '').toUpperCase());
  return i >= 0 ? i + 1 : 1;
}

/** How long a Hype Chat of this level stays pinned (ms). */
export function pinMs(level) { return PIN_SECONDS[Math.min(10, Math.max(1, level)) - 1] * 1000; }

/** Extras of a PRIVMSG: an object with only the keys that apply, or null. */
export function msgMeta(tags) {
  const meta = {};
  const reply = replyOf(tags);
  if (reply) meta.reply = reply;
  const bits = Number(tags.bits);
  if (bits > 0) meta.bits = bits;
  if (tags['first-msg'] === '1') meta.first = true;
  const kind = tags['msg-id'] || '';
  if (kind === 'highlighted-message') meta.highlighted = true;
  if (kind === 'gigantified-emote-message') meta.giant = true;
  if (kind === 'animated-message') meta.animated = tags['animation-id'] || 'animated';
  if (tags['custom-reward-id']) meta.reward = true;
  const paid = paidAmount(tags);
  if (paid) { meta.paid = paid; meta.paidLevel = paidLevel(tags); }
  const src = tags['source-room-id'];
  if (src && tags['room-id'] && src !== tags['room-id']) meta.sourceRoomId = src;
  return Object.keys(meta).length ? meta : null;
}

// USERNOTICE msg-id → the card's kind (its icon and colour).
const NOTICE_KINDS = {
  sub: 'sub', resub: 'sub', subgift: 'gift', submysterygift: 'gift', anonsubgift: 'gift', anonsubmysterygift: 'gift',
  giftpaidupgrade: 'sub', anongiftpaidupgrade: 'sub', primepaidupgrade: 'sub', communitypayforward: 'gift', standardpayforward: 'gift',
  raid: 'raid', unraid: 'raid', announcement: 'announcement', viewermilestone: 'streak', bitsbadgetier: 'bits',
  charitydonation: 'charity', onetapgiftredeemed: 'bits', sharedchatnotice: 'shared',
};
const ANNOUNCE_COLORS = new Set(['PRIMARY', 'BLUE', 'GREEN', 'ORANGE', 'PURPLE']);

/** A USERNOTICE → { kind: 'notice', type, card, system, color?, massGift?, gifter? } plus the viewer's message fields. */
export function noticeEvent(tags, prefixLogin, trailing) {
  let type = tags['msg-id'] || '';
  // Shared Chat repeats the other channel's notices as "sharedchatnotice" with the real kind in source-msg-id.
  if (type === 'sharedchatnotice' && tags['source-msg-id']) type = tags['source-msg-id'];
  const system = tags['system-msg'] || '';
  const text = trailing || '';
  if (!system && !text) return null;
  const ev = {
    kind: 'notice', type, card: NOTICE_KINDS[type] || 'other', system,
    id: tags.id || '', nick: tags['display-name'] || tags.login || prefixLogin || '', login: (tags.login || prefixLogin || '').toLowerCase(),
    color: tags.color || '', text, action: false, userId: tags['user-id'] || '', roomId: tags['room-id'] || '',
    badges: tags.badges || '', emotes: tags.emotes || '',
  };
  if (type === 'announcement') ev.color = ANNOUNCE_COLORS.has(tags['msg-param-color']) ? tags['msg-param-color'] : 'PRIMARY';
  if (type === 'announcement') ev.nameColor = tags.color || '';
  if (type === 'submysterygift' || type === 'anonsubmysterygift') ev.massGift = Number(tags['msg-param-mass-gift-count']) || 0;
  if (type === 'subgift' || type === 'anonsubgift') ev.gifter = ev.login || 'anonymous';
  if (type === 'submysterygift' || type === 'anonsubmysterygift') ev.gifter = ev.login || 'anonymous';
  if (type === 'viewermilestone') ev.streak = Number(tags['msg-param-value']) || 0;
  return ev;
}

/** CLEARCHAT → { kind: 'clear', userId, login, seconds } (no userId: the whole chat was cleared). */
export function clearEvent(tags, trailing) {
  const seconds = tags['ban-duration'] ? Number(tags['ban-duration']) || 0 : 0;
  return { kind: 'clear', userId: tags['target-user-id'] || '', login: (trailing || '').toLowerCase(), seconds };
}

/** USERSTATE / GLOBALUSERSTATE → your colour, badges and whether you moderate this room. */
export function userStateEvent(tags, global) {
  const badges = tags.badges || '';
  return {
    kind: 'userstate', global, color: tags.color || '', badges, name: tags['display-name'] || '',
    mod: tags.mod === '1' || /(^|,)broadcaster\//.test(badges), userId: tags['user-id'] || '',
  };
}

/** "10m", "1h 5m", "2d" for a timeout's length. */
export function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ') || `${s}s`;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a message should be highlighted for you: @login (or your login / display name as a whole word), a reply to
 * one of your messages, or one of your extra words. Never your own messages.
 */
export function mentionsYou(ev, me, words = []) {
  if (!me || !ev) return false;
  const myId = String(me.id || '');
  if (myId && String(ev.userId || '') === myId) return false;
  const reply = ev.meta && ev.meta.reply;
  if (reply && myId && reply.userId === myId) return true;
  const text = String(ev.text || '');
  if (!text) return false;
  const names = [me.login, me.display_name].filter(Boolean).map((n) => String(n).toLowerCase());
  const terms = [...new Set([...names, ...words.map((w) => String(w).trim().toLowerCase()).filter((w) => w.length >= 2)])];
  return terms.some((t) => new RegExp(`(^|[^\\p{L}\\p{N}_])@?${escapeRe(t)}($|[^\\p{L}\\p{N}_])`, 'iu').test(text));
}

/**
 * Splits "@name" out of text parts as { t: 'at', name, login, color, me } (colorOf(login) → the chatter's colour or '').
 * Pure; unit-tested.
 */
export function atParts(parts, colorOf, myLogin = '') {
  const me = String(myLogin || '').toLowerCase();
  const out = [];
  const pushText = (s) => { if (!s) return; const prev = out[out.length - 1]; if (prev && prev.t === 'text') prev.s += s; else out.push({ t: 'text', s }); };
  for (const p of parts) {
    if (p.t !== 'text' || !p.s.includes('@')) { out.push(p); continue; }
    let last = 0;
    for (const m of p.s.matchAll(/(^|[^\w@])@([A-Za-z0-9_]{1,25})(?![\w])/g)) {
      const start = m.index + m[1].length;
      pushText(p.s.slice(last, start));
      const login = m[2].toLowerCase();
      out.push({ t: 'at', name: `@${m[2]}`, login, color: (colorOf && colorOf(login)) || '', me: !!me && login === me });
      last = start + 1 + m[2].length;
    }
    pushText(p.s.slice(last));
  }
  return out;
}

/** Settings → Chat → highlight words: comma- or newline-separated, trimmed, at most 20 of up to 40 characters. */
export function parseHighlightWords(s) {
  return [...new Set(String(s || '').split(/[,\n]/).map((w) => w.trim().slice(0, 40)).filter((w) => w.length >= 2))].slice(0, 20);
}
