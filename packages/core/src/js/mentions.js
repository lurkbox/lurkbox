// Messages that mention you, from every chat Lurkbox has open (Twitch has no mentions feed for apps), kept on this
// device: the newest 100, with an unread count for the chat title's @ button. Per account.
const KEY = 'lurkbox.mentions.v1';
const MAX = 100;
const listeners = new Set();
let cache = null;

function load() {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { cache = {}; }
  return cache;
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* storage off: kept for this session */ }
  for (const fn of listeners) { try { fn(); } catch { /* ignore */ } }
}
function bucket(userId) {
  const all = load();
  const k = String(userId || '');
  if (!all[k]) all[k] = { items: [], seen: 0 };
  return all[k];
}

/** Records a mention for the signed-in user `userId`. item: { id, channel, nick, color, text, at }. */
export function addMention(userId, item) {
  if (!userId || !item) return;
  const b = bucket(userId);
  if (item.id && b.items.some((x) => x.id === item.id)) return;
  b.items.unshift({ id: item.id || '', channel: item.channel || '', nick: item.nick || '', color: item.color || '', text: String(item.text || '').slice(0, 500), at: item.at || Date.now() });
  b.items.length = Math.min(b.items.length, MAX);
  save();
}

export function mentionList(userId) { return userId ? bucket(userId).items.slice() : []; }
export function unreadMentions(userId) { if (!userId) return 0; const b = bucket(userId); return b.items.filter((x) => x.at > b.seen).length; }
export function markMentionsSeen(userId) { if (!userId) return; const b = bucket(userId); b.seen = Date.now(); save(); }
export function clearMentions(userId) { if (!userId) return; const b = bucket(userId); b.items = []; b.seen = Date.now(); save(); }
export function onMentions(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** Tests: forget the in-memory copy. */
export function resetMentionsCache() { cache = null; }
