// Read-only anonymous Twitch chat over IRC WebSocket (justinfan login), with Twitch emotes and badges, 7TV/BTTV/FFZ
// emotes and 7TV cosmetics. Emote and badge sets are keyed by the channel's room-id (from ROOMSTATE).
import { el } from './ui.js';
import { readableOn } from './color.js';
import { state, onState } from './state.js';
import { helix } from './api.js';
import { EmoteIndex, tokenize, PROVIDERS } from './chat-emotes.js';
import { emoteCache } from './emote-providers.js';
import { emoteIndex } from './emote-index-store.js';
import { BadgeCache, parseBadgesTag, lookupBadge } from './chat-badges.js';
import { SevenTVEvents } from './seventv-events.js';
import { addMention } from './mentions.js';
import { CheermoteCache, cheerParts } from './chat-cheers.js';
import { openMentions, mentionsButton } from './mentions-ui.js';
import { atParts, pinMs } from './chat-meta.js';
import { msgMeta, stripReplyPrefix, noticeEvent, clearEvent, userStateEvent, fmtDuration, mentionsYou, parseHighlightWords } from './chat-meta.js';
import { renderParts, renderBadges, applyPaint, attachChatTips, tipTarget } from './chat-render.js';
import { toast } from './ui.js';
import { hideFromChat } from './social.js';
import { blocks, refreshBlocks } from './social-ui.js';
import {
  NO_MODES, parseRoomState, PendingEchoes, SendGate, buildSendRequest, interpretSendResult, sendAuthState, slowModeExempt,
  waitText, emitChatSent, ECHO_TIMEOUT_MS,
} from './chat-send.js';

const IRC_URL = 'wss://irc-ws.chat.twitch.tv:443';
const MAX_MESSAGES = 150;
const ROOM_MODE_TAGS = ['slow', 'followers-only', 'subs-only', 'emote-only', 'r9k'];

function parseTags(raw) {
  const tags = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    const k = i < 0 ? part : part.slice(0, i);
    const v = i < 0 ? '' : part.slice(i + 1);
    tags[k] = v.replace(/\\s/g, ' ').replace(/\\:/g, ';').replace(/\\\\/g, '\\').replace(/\\r/g, '').replace(/\\n/g, '');
  }
  return tags;
}

export function parseIrc(line) {
  let rest = line;
  let tags = {};
  let prefix = '';
  if (rest.startsWith('@')) {
    const sp = rest.indexOf(' ');
    tags = parseTags(rest.slice(1, sp));
    rest = rest.slice(sp + 1);
  }
  if (rest.startsWith(':')) {
    const sp = rest.indexOf(' ');
    prefix = rest.slice(1, sp);
    rest = rest.slice(sp + 1);
  }
  let trailing = null;
  const ti = rest.indexOf(' :');
  if (ti >= 0) {
    trailing = rest.slice(ti + 2);
    rest = rest.slice(0, ti);
  }
  const [command, ...params] = rest.split(' ').filter(Boolean);
  return { tags, prefix, command, params, trailing };
}

/** Moves every position in an emotes tag ("id:0-4,6-10/id2:…") back by `by` characters, dropping any before 0. */
export function shiftEmotes(tag, by) {
  if (!tag || !by) return tag || '';
  return tag.split('/').map((part) => {
    const [id, ranges] = part.split(':');
    const kept = (ranges || '').split(',').map((r) => r.split('-').map(Number)).filter(([a, b]) => a - by >= 0 && b - by >= 0).map(([a, b]) => `${a - by}-${b - by}`);
    return kept.length ? `${id}:${kept.join(',')}` : null;
  }).filter(Boolean).join('/');
}

/** Converts a parsed IRC line into a chat event (pure; unit-tested). */
export function ircEvent(m) {
  switch (m.command) {
    case 'PING': return { kind: 'ping', reply: `PONG :${m.trailing || 'tmi.twitch.tv'}` };
    case 'RECONNECT': return { kind: 'reconnect' };
    case 'JOIN': return { kind: 'joined' };
    case 'PRIVMSG': {
      let text = m.trailing || '';
      let action = false;
      const am = /^\u0001ACTION (.*)\u0001$/.exec(text);
      if (am) { text = am[1]; action = true; }
      const meta = msgMeta(m.tags);
      if (meta && meta.reply) text = stripReplyPrefix(text, meta.reply);
      const ev = {
        kind: 'msg',
        id: m.tags.id || '',
        nick: m.tags['display-name'] || m.prefix.split('!')[0],
        login: (m.prefix || '').split('!')[0].toLowerCase(),
        color: m.tags.color || '',
        text,
        action,
        userId: m.tags['user-id'] || '',
        roomId: m.tags['room-id'] || '',
        badges: m.tags.badges || '',
        emotes: m.tags.emotes || '',
      };
      // The emotes tag counts characters of the original text: a stripped reply prefix shifts them.
      if (meta && meta.reply && text !== (am ? am[1] : m.trailing || '')) ev.emotes = shiftEmotes(ev.emotes, Array.from((am ? am[1] : m.trailing || '')).length - Array.from(text).length);
      if (meta) ev.meta = meta;
      return ev;
    }
    case 'ROOMSTATE': {
      if (!m.tags['room-id']) return null;
      // Room modes: every tag on join, then only the ones that changed (merged by parseRoomState).
      const modes = {};
      for (const k of ROOM_MODE_TAGS) if (k in m.tags) modes[k] = m.tags[k];
      return { kind: 'room', roomId: m.tags['room-id'], modes };
    }
    case 'USERNOTICE':
      return noticeEvent(m.tags, (m.prefix || '').split('!')[0], m.trailing);
    case 'CLEARCHAT':
      return clearEvent(m.tags, m.trailing);
    case 'USERSTATE':
    case 'GLOBALUSERSTATE':
      return userStateEvent(m.tags, m.command === 'GLOBALUSERSTATE');
    case 'CLEARMSG':
      return m.tags['target-msg-id'] ? { kind: 'delete', id: m.tags['target-msg-id'] } : null;
    case 'NOTICE':
      return m.trailing ? { kind: 'system', text: m.trailing } : null;
    default:
      return null;
  }
}

/** Bounded message list: keeps the newest `cap` entries. */
export class MessageLog {
  constructor(cap = MAX_MESSAGES) {
    this.cap = cap;
    this.items = [];
  }

  /** Adds an item; returns the items evicted to stay within the cap. */
  push(item) {
    this.items.push(item);
    return this.items.length > this.cap ? this.items.splice(0, this.items.length - this.cap) : [];
  }

  remove(pred) {
    const i = this.items.findIndex(pred);
    return i >= 0 ? this.items.splice(i, 1)[0] : null;
  }

  clear() { this.items = []; }
}

/** The chat panel's background from the active theme. */
function chatBg() {
  if (typeof document === 'undefined') return '#000000';
  return getComputedStyle(document.documentElement).getPropertyValue('--chat-bg').trim() || '#000000';
}

const badgeCache = new BadgeCache((path, query) => helix(path, query));
const cheerCache = new CheermoteCache((path, query) => helix(path, query));
const log = (line) => { try { window.lurkbox.log(`[chat] ${line}`); } catch { /* no platform log */ } };

/** The chat-related settings, with defaults for settings saved before they existed. */
export function chatPrefs(s = state.settings || {}) {
  const on = (k) => s[k] !== false;
  return {
    providers: PROVIDERS.filter((p) => on({ '7tv': 'chatEmotes7tv', bttv: 'chatEmotesBttv', ffz: 'chatEmotesFfz' }[p])),
    animated: on('chatAnimatedEmotes'),
    cosmetics: on('chat7tvCosmetics'),
  };
}

/** Not signed in, or the token lacks user:write:chat: offer the TV sign-in (again). */
let signInPrompt = null;
export async function promptChatSignIn(kind) {
  if (signInPrompt && !signInPrompt.closed) return;
  const [{ confirmDialog }, { tvSignIn }] = await Promise.all([import('./modal.js'), import('./auth.js')]);
  const again = kind === 'reauth';
  signInPrompt = confirmDialog({
    title: again ? 'Sign in again to chat' : 'Sign in to chat',
    message: again
      ? 'Lurkbox needs a fresh sign-in to send chat messages for this account (Twitch\'s "send chat messages" permission is missing).'
      : 'Sign in to Twitch to send chat messages.',
    yes: 'Sign in',
    no: 'Not now',
    onYes: () => tvSignIn({ accountId: again ? state.auth.active : null }),
  });
}

const HOVER_PAUSE_MS = 4000; // chat stays paused this long after the mouse last moved over it

export class Chat {
  constructor(panel) {
    this.panel = panel;
    this.list = el('div', { class: 'chat-list' });
    this.titleText = el('span', { class: 'chat-title-text' }, 'Chat');
    // @: the Mentions list (mentions-ui.js); a mention picked from another channel goes to onOpenChannel(login).
    this.onOpenChannel = null;
    this.mentionsBtn = mentionsButton(() => this.openMentions());
    this.title = el('div', { class: 'chat-title' }, this.titleText, this.mentionsBtn.node);
    onState((what) => { if (what === 'settings' || what === 'auth' || what === 'signin') this.mentionsBtn.paint(); });
    // Follow mode: new messages keep the list at the bottom until you scroll up (or pick a line, or hover with the
    // mouse, like twitch.tv). Then the "Jump to latest" button counts what came in since and brings you back.
    this.following = true;
    this.hovering = false;
    this.unseen = 0;
    this.onLatest = null; // the player clears its picked line
    this.jump = el('button', { class: 'chat-jump', type: 'button', tabindex: '-1', hidden: '' });
    this.jump.addEventListener('click', (e) => { e.stopPropagation(); this.jumpToLatest(); });
    panel.replaceChildren(this.title, el('div', { class: 'chat-body' }, this.list, this.jump));
    // Only a scroll *up* away from the bottom pauses: an emote that finishes loading makes a line taller, and Chromium's
    // scroll anchoring then moves the list without anyone scrolling.
    this.lastTop = 0;
    this.list.addEventListener('scroll', () => this.readScroll(), { passive: true });
    // ...and keep the bottom in view while following when those images load.
    this.list.addEventListener('load', () => { this.readScroll(); if (!this.paused()) this.toBottom(); }, true);
    // The mouse pauses chat only while it actually moves over the list (and for a few seconds after): a cursor left
    // parked over chat (Game Mode hides it but it stays there) must not stop chat for good.
    let hoverTimer = null;
    const endHover = () => {
      clearTimeout(hoverTimer);
      if (!this.hovering) return;
      this.hovering = false;
      if (this.following && !this.holdScroll) { this.unseen = 0; this.toBottom(); }
      this.syncJump();
    };
    this.list.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || (!e.movementX && !e.movementY)) return; // Chromium's synthetic moves after a scroll
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(endHover, HOVER_PAUSE_MS);
      if (!this.hovering) { this.hovering = true; this.syncJump(); }
    }, { passive: true });
    this.list.addEventListener('pointerleave', endHover);
    attachChatTips(this.list);
    // A click or tap on a message (or A on a picked line, player.js) opens the user card: Reply, Add to quick chat,
    // View channel, Block. Anywhere on the line, except what has its own action there: an emote or badge (its name
    // tip), the "Replying to" line (jumps to the original), a link, and text being selected with the mouse.
    this.onUser = null;
    this.list.addEventListener('click', (e) => {
      const msg = e.target.closest && e.target.closest('.chat-msg');
      if (!msg || !this.onUser) return;
      if (!e.target.closest('.chat-nick')) {
        // A finger near an emote or badge gets its tip (the same 22 px reach as the tip); a mouse only right on one.
        const onTip = e.pointerType === 'touch' ? tipTarget(msg, e.clientX, e.clientY) : e.target.closest('.emote, .emote-stack, .chat-badge');
        if (e.target.closest('.chat-reply, a') || onTip) return;
        const sel = window.getSelection && window.getSelection();
        if (sel && !sel.isCollapsed && String(sel).trim()) return;
      }
      if (this.openUser(msg)) e.stopPropagation();
    });
    // Blocked users' messages leave the list as soon as you block them (and new ones are dropped in onMessage).
    blocks.subscribe(() => this.dropBlocked());
    this.log = new MessageLog(MAX_MESSAGES);
    this.nameColors = new Map(); // login → Twitch colour, for @name in messages (the newest 500 chatters)
    this.ws = null;
    this.channel = null;
    this.retry = 0;
    this.retryTimer = null;
    this.roomId = null;
    this.index = new EmoteIndex();
    this.badges = null; // { global, channel } for this room
    this.prefs = chatPrefs();
    this.queue = []; // nodes waiting for the next frame (one layout per frame, not per message)
    this.flushing = false;
    // Sending (chat-send.js): the room's modes, messages waiting for their IRC echo, the local send gate, and what
    // your own messages looked like last time (colour and badges, from the echo).
    this.modes = { ...NO_MODES };
    this.modeListeners = new Set();
    this.pending = new PendingEchoes();
    this.gate = new SendGate();
    this.own = { color: '', badges: '', userId: '' };
    this.localSeq = 0;
    this.ownEmotes = new Map(); // your own Twitch emotes (user-emotes.js), for your messages and the pickers
    this.stv = new SevenTVEvents({ log });
    this.stv.onEmotes = ({ setId, add, remove, personal }) => {
      if (personal) this.index.patchPersonal(setId, { add, remove });
      else this.index.patch('7tv', 'channel', { add, remove });
      if (!personal && (add.length || remove.length)) {
        const names = [...add.map((e) => `+${e.name}`), ...remove.map((n) => `-${n}`)].slice(0, 6).join(' ');
        this.system(`7TV emotes updated: ${names}`);
      }
    };
    this.stv.onUserSet = (uid, setId, on) => this.index.setUserSet(uid, setId, on);
    this.stv.onCosmetics = (uids) => this.refreshCosmetics(uids);
    // Re-clamp name colours when the theme changes.
    window.addEventListener('themechange', () => {
      const bg = chatBg();
      for (const n of this.list.querySelectorAll('.chat-nick')) n.style.color = readableOn(n.dataset.color, bg);
    });
    onState((what) => {
      if (what !== 'settings') return;
      const next = chatPrefs();
      const prev = this.prefs;
      this.prefs = next;
      if (JSON.stringify(prev) === JSON.stringify(next)) return;
      this.index.setEnabled(next.providers);
      if (this.roomId) this.loadRoom(this.roomId, { force: true });
    });
  }

  join(login) {
    login = (login || '').toLowerCase();
    if (login === this.channel && this.ws) { this.jumpToLatest(); return; }
    this.leave();
    this.channel = login;
    this.titleText.textContent = `Chat · ${login}`;
    this.list.replaceChildren();
    this.log.clear();
    this.queue = [];
    this.pending.clear();
    this.setModes({ ...NO_MODES });
    this.jumpToLatest(); // a new stream (or a raid into one) always starts at the newest message
    this.system('Connecting to chat…');
    refreshBlocks();
    this.connect();
  }

  /**
   * Chat replay for a video (vod-chat.js): the channel's badges and emotes, no IRC connection; the player hands the
   * comments to replayMessage() as the video reaches them. key: the video it is for (the same key keeps the list).
   */
  joinReplay({ login, roomId, key }) {
    if (this.replayKey === key && this.channel === String(login || '').toLowerCase()) return false;
    this.leave();
    this.replayKey = key;
    this.channel = String(login || '').toLowerCase();
    this.titleText.textContent = `Chat replay · ${this.channel || 'video'}`;
    this.list.replaceChildren();
    this.log.clear();
    this.queue = [];
    this.pending.clear();
    this.setModes({ ...NO_MODES });
    this.jumpToLatest();
    refreshBlocks();
    if (roomId) this.loadRoom(String(roomId));
    return true;
  }

  /** A comment whose time has come (the live chat's message event). */
  replayMessage(ev) {
    if (!this.replayKey || !ev) return;
    if (ev.roomId && !this.roomId) this.loadRoom(ev.roomId);
    this.onMessage(ev);
  }

  /** A seek: the list starts over. */
  clearReplay() {
    this.list.replaceChildren();
    this.log.clear();
    this.queue = [];
    this.jumpToLatest();
  }

  leave() {
    this.unpin();
    this.replayKey = null;
    this.channel = null;
    this.roomId = null;
    this.badges = null;
    this.index.clearChannel();
    this.stv.stop();
    clearTimeout(this.retryTimer);
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onclose = null;
      try { ws.close(); } catch { /* ignore */ }
    }
  }

  connect() {
    const channel = this.channel;
    if (!channel) return;
    const ws = new WebSocket(IRC_URL);
    this.ws = ws;
    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send(`NICK justinfan${10000 + Math.floor(Math.random() * 89999)}`);
      ws.send(`JOIN #${channel}`);
    };
    ws.onmessage = (e) => {
      for (const line of String(e.data).split('\r\n')) if (line) this.onLine(line, ws);
    };
    ws.onclose = () => {
      if (this.ws !== ws || !this.channel) return;
      this.ws = null;
      const delay = Math.min(30000, 1000 * 2 ** this.retry++);
      this.system(`Chat disconnected. Reconnecting in ${Math.round(delay / 1000)}s…`);
      this.retryTimer = setTimeout(() => this.connect(), delay);
    };
  }

  /** Loads badges and third-party emotes for a room (cached), then watches 7TV for live changes. */
  async loadRoom(roomId, { force = false } = {}) {
    if (this.roomId === roomId && !force) return;
    this.roomId = roomId;
    const channel = this.channel;
    const stale = () => this.roomId !== roomId || this.channel !== channel;
    const { providers, animated, cosmetics } = this.prefs;
    this.index.setEnabled(providers);
    badgeCache.forChannel(roomId).then((t) => { if (!stale()) this.badges = t; });
    this.cheers = null;
    cheerCache.forChannel(roomId).then((m) => { if (!stale()) { this.cheers = m; this.redrawCheers(); } });
    let sevenSetId = null;
    const loads = [];
    for (const p of providers) {
      for (const scope of ['global', 'channel']) {
        loads.push(emoteCache.get(p, scope === 'global' ? '' : roomId, { animated }).then((r) => {
          if (stale()) return;
          this.index.set(p, scope, r.emotes);
          if (p === '7tv' && scope === 'channel') sevenSetId = r.setId || null;
          if (scope === 'channel' && r.emotes.length) emoteIndex().record({ id: roomId, login: channel }, p, r.emotes).catch(() => {}); // Emote search → Seen channels
        }).catch((e) => {
          if (!stale()) this.index.set(p, scope, []);
          log(`${p} ${scope} emotes for ${roomId} failed: ${e.message}`);
        }));
      }
    }
    for (const p of PROVIDERS) if (!providers.includes(p)) { this.index.set(p, 'global', []); this.index.set(p, 'channel', []); }
    await Promise.all(loads);
    if (stale()) return;
    const counts = providers.map((p) => `${p} ${(this.index.sets.get(`${p}:global`) || new Map()).size}+${(this.index.sets.get(`${p}:channel`) || new Map()).size}`).join(', ');
    log(`#${channel} (${roomId}) emotes: ${counts || 'third-party emotes off'}`);
    const want7tvLive = providers.includes('7tv') ? sevenSetId : null;
    this.stv.watch(roomId, { setId: want7tvLive, cosmetics, animated });
  }

  onLine(line, ws) {
    const ev = ircEvent(parseIrc(line));
    if (!ev) return;
    switch (ev.kind) {
      case 'ping': ws.send(ev.reply); break;
      case 'reconnect': ws.close(); break;
      case 'joined': this.retry = 0; this.system(`Joined #${this.channel}`); break;
      case 'room':
        this.loadRoom(ev.roomId);
        if (ev.modes) this.setModes(parseRoomState(ev.modes, this.modes));
        break;
      case 'msg': this.onMessage(ev); break;
      case 'notice': this.onNotice(ev); break;
      case 'clear': this.onClear(ev); break;
      case 'userstate': if (ev.color || ev.badges) this.own = { ...this.own, color: ev.color || this.own.color }; break;
      case 'system': this.system(ev.text, ev.notice ? 'notice' : ''); break;
      case 'delete': {
        const gone = this.log.remove((x) => x.id === ev.id);
        if (gone) gone.node.remove();
        else this.queue = this.queue.filter((q) => q.id !== ev.id);
        break;
      }
      default: break;
    }
  }

  /** An incoming message; your own is matched to the copy drawn when you sent it, which it replaces. */
  onMessage(ev) {
    const me = state.auth.user;
    const mine = !!(me && ev.userId && String(ev.userId) === String(me.id));
    if (mine) this.own = { color: ev.color, badges: ev.badges, userId: ev.userId };
    if (!mine && hideFromChat(ev, blocks, state.settings.hideBlockedChat !== false)) return;
    const p = mine ? this.pending.match(ev) : null;
    const node = this.messageNode(ev);
    if (mine) node.classList.add('own');
    else this.noteMention(ev, node);
    if (p && this.replaceItem(p.localId, node, ev.id)) return;
    this.add(node, ev.id);
  }

  /**
   * Subs, gifts, raids, announcements, watch streaks…: a card with Twitch's own line, and the viewer's message under it
   * drawn like any chat message. A mass gift's single gifts that follow it are folded into its card.
   */
  onNotice(ev) {
    if (ev.userId && hideFromChat(ev, blocks, state.settings.hideBlockedChat !== false)) return;
    if (ev.massGift > 1) this.massGift = { gifter: ev.gifter, left: ev.massGift, until: Date.now() + 60000 };
    else if (ev.gifter && this.massGift && this.massGift.gifter === ev.gifter && this.massGift.left > 0 && Date.now() < this.massGift.until) {
      this.massGift.left--;
      return;
    }
    const head = el('div', { class: 'chat-card-head' }, el('span', { class: `chat-card-icon ci-${ev.card}`, 'aria-hidden': 'true' }),
      el('span', { class: 'chat-card-text' }, ev.type === 'announcement' ? 'Announcement' : ev.system));
    const node = el('div', { class: `chat-msg chat-card card-${ev.card}${ev.type === 'announcement' ? ` ann-${ev.color.toLowerCase()}` : ''}`, dataset: { id: ev.id, uid: ev.text ? ev.userId : '', login: ev.login, text: ev.text } }, head);
    if (ev.text) {
      const line = this.messageNode({ ...ev, color: ev.nameColor != null ? ev.nameColor : ev.color });
      line.classList.add('chat-card-body');
      delete line.dataset.uid;
      node.append(line);
      this.noteMention(ev, node);
    }
    this.add(node, ev.id);
  }

  /** A timeout or ban hides that user's messages ("message deleted"); a full clear empties the list. */
  onClear(ev) {
    if (!ev.userId) {
      this.list.replaceChildren();
      this.log.clear();
      this.queue = [];
      this.system('A moderator cleared the chat');
      return;
    }
    let name = ev.login;
    for (const item of [...this.log.items, ...this.queue]) {
      const n = item.node;
      if (n.dataset.uid !== ev.userId || n.classList.contains('cleared')) continue;
      name = (n.querySelector('.chat-nick') || {}).textContent || name;
      n.classList.add('cleared');
      const text = n.querySelector(':scope > .chat-text, :scope > .chat-card-body > .chat-text');
      if (text) text.replaceChildren(el('span', { class: 'chat-deleted' }, 'message deleted'));
      n.dataset.text = '';
    }
    this.system(ev.seconds ? `${name} was timed out for ${fmtDuration(ev.seconds)}` : `${name} was banned`, 'notice');
  }

  /** Highlights a message that mentions you and records it for the @ list. */
  noteMention(ev, node) {
    const me = state.auth.user;
    if (!me || state.settings.chatMentions === false || this.replayKey) return;
    if (!mentionsYou(ev, me, parseHighlightWords(state.settings.chatHighlightWords))) return;
    node.classList.add('mention');
    addMention(me.id, { id: ev.id, channel: this.channel, nick: ev.nick, color: ev.color, text: ev.text });
  }

  openMentions() {
    return openMentions({
      onPick: (it) => {
        if (it.channel === this.channel && this.revealMessage(it.id)) return;
        if (it.channel === this.channel) { toast('That message isn\'t in chat any more', 2000); return; }
        if (this.onOpenChannel && it.channel) this.onOpenChannel(it.channel);
      },
    });
  }

  /** Scrolls to a message still in the list and flashes it (a reply's parent, a mention). Returns false when gone. */
  revealMessage(id) {
    const item = id && this.log.items.find((x) => x.id === id);
    if (!item || !item.node.isConnected) return false;
    this.following = false;
    item.node.scrollIntoView({ block: 'center', behavior: 'instant' });
    this.readScroll();
    this.syncJump();
    item.node.classList.remove('flash');
    void item.node.offsetWidth;
    item.node.classList.add('flash');
    return true;
  }

  /** Swaps the node of a message already in the list (or still queued). Returns false when it is gone. */
  replaceItem(id, node, newId = id) {
    const item = this.log.items.find((x) => x.id === id) || this.queue.find((x) => x.id === id);
    if (!item) return false;
    if (item.node.isConnected) item.node.replaceWith(node);
    item.node = node;
    item.id = newId;
    return true;
  }

  // ---------- sending ----------

  /** fn(modes) whenever the room's modes change (the composer's note). Returns an unsubscribe function. */
  onModes(fn) { this.modeListeners.add(fn); return () => this.modeListeners.delete(fn); }

  setModes(m) {
    const same = JSON.stringify(m) === JSON.stringify(this.modes);
    this.modes = m;
    if (!same) for (const fn of this.modeListeners) { try { fn(m); } catch (e) { console.error(e); } }
  }

  slowExempt() {
    const me = state.auth.user;
    return slowModeExempt({ userId: me && me.id, roomId: this.roomId, badges: this.own.badges });
  }

  /** The local gate for a send now (slow mode, cooldowns): { ok } or { ok: false, waitMs, why }. */
  checkGate(phrase = null) {
    return this.gate.check({ now: Date.now(), slowSec: this.modes.slow, exempt: this.slowExempt(), phrase });
  }

  /**
   * Sends `text` to the channel as the signed-in account (Helix POST /chat/messages). With the IRC panel connected to
   * that room, the message shows at once (dimmed) and is confirmed by its echo; a refusal marks it and shows a toast.
   * opts: { broadcasterId (default: this room), phrase (quick-chat cooldown key), reply ({ id, name, text, userId }: send
   * it as a Twitch reply to that message) }. Resolves interpretSendResult()'s
   * shape, or { ok: false, kind: 'auth'|'cooldown'|<buildSendRequest error> }.
   */
  async send(text, { broadcasterId = null, phrase = null, reply = null } = {}) {
    const auth = sendAuthState(state.auth);
    if (auth !== 'ok') { promptChatSignIn(auth); return { ok: false, kind: 'auth' }; }
    const me = state.auth.user;
    const roomId = String(broadcasterId || this.roomId || '');
    const req = buildSendRequest({ broadcasterId: roomId, senderId: me.id, message: text, replyTo: reply && reply.id });
    if (req.error) {
      if (req.error === 'too-long') toast('That message is over Twitch\'s 500-character limit', 3000, 'warn');
      else if (req.error === 'no-channel') toast('Chat isn\'t connected yet', 2500, 'warn');
      return { ok: false, kind: req.error };
    }
    const now = Date.now();
    const gate = this.gate.check({ now, slowSec: roomId === this.roomId ? this.modes.slow : 0, exempt: this.slowExempt(), phrase });
    if (!gate.ok) { toast(waitText(gate), 2000); return { ok: false, kind: 'cooldown', ...gate }; }
    const undo = this.gate.mark({ now, phrase });
    const localId = this.roomId === roomId && this.ws ? this.addOwn(req.body.message, req.body.reply_parent_message_id ? reply : null) : null;
    let r;
    try { r = await window.lurkbox.helix(req); } catch (e) { r = { ok: false, status: 0, error: e.message, data: null }; }
    const res = interpretSendResult(r);
    if (res.ok) {
      if (localId) this.pending.setId(localId, res.id);
      emitChatSent({ channel: this.roomId === roomId ? this.channel : null, roomId, text: req.body.message, id: res.id, user: me, reply: req.body.reply_parent_message_id ? reply : null });
      log(`sent a message to ${roomId}${res.id ? '' : ' (no id)'}`);
      return res;
    }
    this.gate.undo(undo);
    if (res.kind === 'rate') this.gate.block(res.retryAt);
    if (localId) this.markOwn(localId, 'failed', 'not sent');
    log(`send to ${roomId} failed: ${res.kind}${res.code ? ` ${res.code}` : ''}`);
    if (res.kind === 'auth') promptChatSignIn('reauth');
    else toast(res.reason, 4500, 'warn');
    return res;
  }

  /** Draws your own message right away (pending until its echo). Returns its local id. */
  addOwn(text, reply = null) {
    const me = state.auth.user;
    const localId = `local-${++this.localSeq}`;
    const node = this.messageNode({
      id: localId, nick: me.display_name || me.login, color: this.own.color, text, action: false,
      userId: String(me.id), roomId: this.roomId, badges: this.own.userId === String(me.id) ? this.own.badges : '', emotes: '',
      meta: reply ? { reply: { id: reply.id, name: reply.name, text: reply.text, userId: reply.userId || '', login: '' } } : undefined,
    });
    node.classList.add('own', 'pending');
    this.pending.add({ localId, text, userId: String(me.id), at: Date.now() });
    this.add(node, localId);
    this.scrollToEnd();
    setTimeout(() => {
      for (const gone of this.pending.expire(Date.now())) this.markOwn(gone.localId, 'unconfirmed', 'not seen in chat yet');
    }, ECHO_TIMEOUT_MS + 100);
    return localId;
  }

  /** Marks your own message: 'failed' (Twitch refused it) or 'unconfirmed' (no echo). */
  markOwn(localId, kind, label) {
    if (kind === 'failed') this.pending.remove(localId);
    const item = this.log.items.find((x) => x.id === localId) || this.queue.find((x) => x.id === localId);
    if (!item) return;
    item.node.classList.remove('pending');
    item.node.classList.add(kind);
    if (!item.node.querySelector('.chat-own-state')) item.node.append(el('span', { class: 'chat-own-state' }, ` · ${label}`));
  }

  /** Jumps the list to the newest message (after you send). */
  scrollToEnd() { this.jumpToLatest(); }

  // Instant, not the page's smooth scrolling: mid-animation scroll events would read as "scrolled up".
  toBottom() { this.list.scrollTo({ top: this.list.scrollHeight, behavior: 'instant' }); this.lastTop = this.list.scrollTop; }

  /**
   * Reads where the list is: scrolled up → paused; back at the bottom → following. Also called before every flush and
   * image load, so a scroll that happened in the same frame isn't undone before its scroll event arrives.
   */
  readScroll() {
    const top = this.list.scrollTop;
    const up = top < this.lastTop - 2;
    this.lastTop = top;
    const following = this.nearBottom() ? true : up ? false : this.following;
    if (following === this.following) return;
    this.following = following;
    if (following) this.unseen = 0;
    this.syncJump();
  }

  nearBottom() { return this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 80; }

  /** Back to the newest message, following again: the button, sending, a new channel, a seek. */
  jumpToLatest() {
    this.following = true;
    this.holdScroll = false;
    this.unseen = 0;
    this.toBottom();
    requestAnimationFrame(() => { if (this.following) this.toBottom(); });
    this.syncJump();
    if (this.onLatest) this.onLatest();
  }

  /** True while new messages should not move the list. */
  paused() { return !this.following || this.holdScroll || this.hovering; }

  syncJump() {
    const show = this.paused() && (this.unseen > 0 || !this.following);
    this.jump.hidden = !show;
    if (!show) return;
    const n = this.unseen;
    const what = n ? `${n > 99 ? '99+' : n} new message${n === 1 ? '' : 's'}` : 'Jump to latest';
    this.jump.textContent = this.hovering && this.following ? `Chat paused · ${what}` : `↓ ${what}`;
  }

  /** Your own Twitch emotes (Helix /chat/emotes/user) by name. */
  setOwnEmotes(list) { this.ownEmotes = new Map((list || []).map((e) => [e.name, e])); }

  /** The channel's emotes plus your own Twitch emotes: for your messages, quick-chat phrases and the emote picker. */
  lookup() {
    const base = this.index;
    const own = this.ownEmotes;
    return { enabled: base.enabled, get: (name, userId) => base.get(name, userId) || own.get(name) || null };
  }

  /** Builds one message: badges, name (colour or 7TV paint), then text with emotes. */
  messageNode(ev) {
    if (ev.login && ev.color) {
      this.nameColors.delete(ev.login);
      this.nameColors.set(ev.login, ev.color);
      if (this.nameColors.size > 500) this.nameColors.delete(this.nameColors.keys().next().value);
    }
    if (ev.roomId && ev.roomId !== this.roomId) this.loadRoom(ev.roomId);
    const badges = [];
    for (const key of parseBadgesTag(ev.badges)) { const b = lookupBadge(this.badges, key); if (b) badges.push(b); }
    const cos = this.prefs.cosmetics && ev.userId ? this.stv.cosmeticsFor(ev.userId) : null;
    if (cos && cos.badge) badges.push(cos.badge);
    const nick = el('span', { class: 'chat-nick', style: `color:${readableOn(ev.color, chatBg())}`, dataset: { color: ev.color } }, ev.nick);
    if (cos && cos.paintId) applyPaint(nick, cos.paintId, this.stv.paints.get(cos.paintId));
    const text = el('span', { class: 'chat-text' });
    const me = state.auth.user;
    const index = me && ev.userId && String(ev.userId) === String(me.id) ? this.lookup() : this.index;
    const meta = ev.meta || {};
    text.append(this.textParts(ev, index));
    const cls = ['chat-msg'];
    if (ev.action) cls.push('action');
    if (meta.highlighted) cls.push('hl-msg');
    if (meta.first) cls.push('first-msg');
    if (meta.giant) cls.push('giant-emote');
    if (meta.animated) cls.push('anim-msg', `anim-${String(meta.animated).replace(/[^a-z0-9-]/gi, '').toLowerCase()}`);
    if (meta.paid) cls.push('paid-msg', `paid-l${meta.paidLevel || 1}`);
    if (meta.bits) cls.push('cheer-msg');
    const node = el('div', { class: cls.join(' '), dataset: { id: ev.id, uid: ev.userId, login: ev.login || '', text: ev.text || '' } });
    if (meta.reply) {
      const r = meta.reply;
      node.dataset.replyId = r.id;
      node.append(el('div', { class: 'chat-reply', title: r.text, onclick: (e) => { e.stopPropagation(); if (!this.revealMessage(r.id)) toast('That message isn\'t in chat any more', 2000); } },
        el('span', { class: 'chat-reply-arrow', 'aria-hidden': 'true' }, '↪ '), 'Replying to ',
        el('span', { class: 'chat-at', style: this.nameColors.get(r.login) ? `color:${readableOn(this.nameColors.get(r.login), chatBg())}` : '' }, `@${r.name}`), ': ',
        el('span', { class: 'chat-reply-text' }, r.text)));
    }
    const labels = [];
    if (meta.first) labels.push('First message');
    if (meta.highlighted) labels.push('Highlighted');
    if (meta.reward) labels.push('Channel points reward');
    if (meta.paid) labels.push(`Hype Chat · ${meta.paid} · Level ${meta.paidLevel || 1}`);
    if (meta.sourceRoomId) labels.push('From a shared chat');
    if (labels.length) node.append(el('div', { class: 'chat-label' }, labels.join(' · ')));
    const srcBadge = meta.sourceRoomId ? el('img', { class: 'chat-badge src-badge', alt: '', hidden: true }) : null;
    if (meta.sourceRoomId) this.labelSource(node.lastChild, meta.sourceRoomId, srcBadge);
    node.append(srcBadge || '', renderBadges(badges) || '', nick, ev.action ? ' ' : ': ', text);
    if (meta.paid && !ev.replay) this.pinHype(node, meta.paidLevel || 1);
    if (meta.bits) node.cheerEv = ev; // redrawn when the cheermotes arrive
    return node;
  }

  /** A message's text with its emotes, and its cheers when it carries bits. */
  textParts(ev, index) {
    let parts = tokenize(ev.text, ev.emotes, index, { userId: ev.userId, animated: this.prefs.animated });
    // @name in the chatter's colour (when they've talked here), clamped for the theme like names.
    const bg = chatBg();
    const me = state.auth.user;
    parts = atParts(parts, (login) => { const c = this.nameColors.get(login); return c ? readableOn(c, bg) : ''; }, me && me.login);
    if (ev.meta && ev.meta.bits) {
      parts = cheerParts(parts, this.cheers, { animated: this.prefs.animated });
      for (const p of parts) if (p.t === 'cheer' && p.color) p.color = readableOn(p.color, chatBg());
    }
    return renderParts(parts);
  }

  /** The cheermotes arrived: cheers already drawn as plain text get their images. */
  redrawCheers() {
    if (!this.cheers || !this.cheers.size) return;
    for (const item of [...this.log.items, ...this.queue]) {
      const ev = item.node.cheerEv;
      const text = ev && item.node.querySelector(':scope > .chat-text');
      if (!text || item.node.classList.contains('cleared') || text.querySelector('.cheer')) continue;
      text.replaceChildren(this.textParts(ev, this.index));
    }
  }

  /**
   * Shared Chat: "From a shared chat" → "From <channel>'s chat", and that channel's picture as the message's first
   * badge (like twitch.tv), once the room is known (Helix, cached).
   */
  labelSource(label, roomId, badge) {
    if (!this.roomNames) this.roomNames = new Map();
    const set = (room) => {
      if (!room || !room.name) return;
      label.textContent = label.textContent.replace('From a shared chat', `From ${room.name}'s chat`);
      if (badge && room.avatar) { badge.src = room.avatar; badge.title = room.name; badge.hidden = false; }
    };
    const known = this.roomNames.get(roomId);
    if (known && !(known instanceof Promise)) { set(known); return; }
    if (!known) {
      this.roomNames.set(roomId, helix('/users', { id: roomId }).then((r) => {
        const u = (r && r.data && r.data[0]) || {};
        const room = { name: u.display_name || '', avatar: u.profile_image_url || '' };
        this.roomNames.set(roomId, room);
        return room;
      }).catch(() => { this.roomNames.delete(roomId); return null; }));
    }
    Promise.resolve(this.roomNames.get(roomId)).then(set);
  }

  /**
   * A Hype Chat stays pinned at the top of chat for as long as Twitch pins it (by its level); a newer one replaces
   * it. Its ✕ unpins it for you.
   */
  pinHype(node, level) {
    if (!this.pinned) {
      this.pinned = el('div', { class: 'chat-pinned', hidden: true });
      this.list.parentElement.insertBefore(this.pinned, this.list);
    }
    clearTimeout(this.pinTimer);
    const copy = node.cloneNode(true);
    copy.classList.remove('flash');
    copy.removeAttribute('data-id');
    this.pinned.replaceChildren(copy, el('button', { class: 'chat-pinned-close', type: 'button', tabindex: '-1', 'aria-label': 'Unpin', onclick: (e) => { e.stopPropagation(); this.unpin(); } }, '\u2715'));
    this.pinned.hidden = false;
    this.pinTimer = setTimeout(() => this.unpin(), pinMs(level));
  }

  unpin() {
    clearTimeout(this.pinTimer);
    if (this.pinned) { this.pinned.hidden = true; this.pinned.replaceChildren(); }
  }

  /** 7TV cosmetics arrived for some users: repaint their names already on screen. */
  refreshCosmetics(uids) {
    if (!this.prefs.cosmetics || !uids || !uids.length) return;
    const want = new Set(uids);
    for (const item of this.log.items) {
      const node = item.node;
      const uid = node.dataset && node.dataset.uid;
      if (!uid || !want.has(uid)) continue;
      const cos = this.stv.cosmeticsFor(uid);
      const nick = node.querySelector('.chat-nick');
      if (nick) applyPaint(nick, cos.paintId, cos.paintId && this.stv.paints.get(cos.paintId));
      if (cos.badge && !node.querySelector('.chat-badge.stv')) {
        let holder = node.querySelector('.chat-badges');
        if (!holder) { holder = renderBadges([]) || el('span', { class: 'chat-badges' }); node.prepend(holder); }
        const b = renderBadges([cos.badge]).firstChild;
        b.classList.add('stv');
        holder.append(b);
      }
    }
  }

  /**
   * What replying to a message node needs ({ id, name, text, userId }), or null when it can't be replied to: a replay,
   * your own copy that Twitch hasn't confirmed yet, or a line without a user (a notice).
   */
  replyFor(msg) {
    const nick = msg && msg.querySelector('.chat-nick');
    const id = (msg && msg.dataset.id) || '';
    if (!nick || !msg.dataset.uid || this.replayKey || !id || id.startsWith('local-')) return null;
    return { id, name: nick.textContent, text: msg.dataset.text || '', userId: msg.dataset.uid };
  }

  /** The user of a message node → the user card (onUser). */
  openUser(msg) {
    const nick = msg.querySelector('.chat-nick');
    if (!nick || !msg.dataset.uid || !this.onUser) return false;
    const user = { id: msg.dataset.uid, login: msg.dataset.login || '', name: nick.textContent, color: nick.style.color || '' };
    // The message itself, for Reply and Add to quick chat (not in a replay, and not your own unsent copy).
    const id = msg.dataset.id || '';
    const message = { id: this.replayKey || id.startsWith('local-') ? '' : id, text: msg.dataset.text || '', live: !this.replayKey, roomId: this.roomId, channel: this.channel };
    this.onUser(user, message);
    return true;
  }

  /** Removes the messages of blocked users (when hiding them is on). */
  dropBlocked() {
    if (state.settings.hideBlockedChat === false) return;
    for (const item of [...this.log.items]) {
      if (!blocks.has(item.node.dataset && item.node.dataset.uid) || item.node.classList.contains('own')) continue;
      this.log.remove((x) => x === item);
      item.node.remove();
    }
    this.queue = this.queue.filter((q) => !blocks.has(q.node.dataset && q.node.dataset.uid) || q.node.classList.contains('own'));
  }

  system(text, kind = '') {
    this.add(el('div', { class: `chat-msg system ${kind}`.trim() }, text));
  }

  /** Queues a node; the list is updated once per animation frame (read scroll position, append, trim, scroll). */
  add(node, id = '') {
    this.queue.push({ id, node });
    if (this.queue.length > 2 * MAX_MESSAGES) this.queue.splice(0, this.queue.length - MAX_MESSAGES);
    if (this.flushing) return;
    this.flushing = true;
    // rAF normally; the timer covers a hidden window, where frames stop.
    const run = () => { if (this.flushing) this.flush(); };
    requestAnimationFrame(run);
    setTimeout(run, 250);
  }

  flush() {
    this.flushing = false;
    if (!this.queue.length) return;
    const batch = this.queue.length > MAX_MESSAGES ? this.queue.slice(-MAX_MESSAGES) : this.queue;
    this.queue = [];
    this.readScroll();
    const frag = document.createDocumentFragment();
    let fresh = 0;
    for (const item of batch) {
      frag.append(item.node);
      if (!item.node.classList.contains('system')) fresh++;
      for (const old of this.log.push(item)) old.node.remove();
    }
    this.list.append(frag);
    if (this.onFlush) this.onFlush(batch.map((b) => b.node)); // the one-line ticker (chat-ticker.js)
    // Following: stay at the bottom (also after emotes made the list taller). Paused (scrolled up, a picked line in
    // player.js, the mouse over the list): count them for the Jump to latest button.
    if (!this.paused()) this.toBottom();
    else if (fresh) { this.unseen += fresh; this.syncJump(); }
  }
}
