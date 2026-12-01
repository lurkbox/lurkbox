// The Mentions list: messages that mentioned you (mentions.js), newest first. Opened from the chat title's @ button
// or the player's More menu. A picks one: the message in this chat (scrolled to and flashed), or that channel's stream.
import { el, button, toast } from './ui.js';
import { openModal, confirmDialog } from './modal.js';
import { state } from './state.js';
import { mentionList, markMentionsSeen, clearMentions, unreadMentions, onMentions } from './mentions.js';

function ago(at, now = Date.now()) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** onPick(item) → true when it was handled (shown in the open chat); otherwise the caller opens item.channel. */
export function openMentions({ onPick }) {
  const me = state.auth.user;
  if (!me) { toast('Sign in to see your mentions', 2500); return null; }
  const items = mentionList(me.id);
  markMentionsSeen(me.id);
  const list = el('div', { class: 'pick-list mentions-list' });
  if (!items.length) list.append(el('p', { class: 'hint' }, 'No mentions yet. Messages that mention you in chats Lurkbox has open show up here.'));
  for (const it of items) {
    list.append(button([
      el('div', { class: 'mention-meta' }, `#${it.channel} · ${ago(it.at)}`),
      el('div', { class: 'mention-line' }, el('span', { class: 'chat-nick', style: it.color ? `color:${it.color}` : '' }, it.nick), ': ', it.text),
    ], () => { m.close(); onPick(it); }, { class: 'pick-item mention-item', dataset: { focusKey: `mention-${it.id || it.at}` } }));
  }
  const content = el('div', { class: 'mentions' }, list,
    items.length ? el('div', { class: 'row' }, button('Clear all', () => confirmDialog({
      title: 'Clear mentions?', message: 'Forgets the mentions saved on this device for this account.', yes: 'Clear',
      onYes: () => { clearMentions(me.id); m.close(); },
    }))) : null);
  const m = openModal({ title: 'Mentions', class: 'mentions-modal', content });
  return m;
}

/** The chat title's @ button: shows the unread count; hidden when signed out or mentions are off. */
export function mentionsButton(onClick) {
  const count = el('span', { class: 'mention-count', hidden: true });
  const b = el('button', { type: 'button', class: 'chat-mentions', title: 'Mentions', 'aria-label': 'Mentions', tabindex: '-1', onclick: (e) => { e.stopPropagation(); onClick(); } }, '@', count);
  const paint = () => {
    const me = state.auth.user;
    b.hidden = !me || state.settings.chatMentions === false;
    const n = me ? unreadMentions(me.id) : 0;
    count.hidden = !n;
    count.textContent = n > 99 ? '99+' : String(n);
  };
  onMentions(paint);
  paint();
  return { node: b, paint };
}
