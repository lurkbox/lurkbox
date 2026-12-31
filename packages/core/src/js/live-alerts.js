import { state, onState } from './state.js';
import { tw, usersByIds } from './api.js';
import { fetchAllPages } from './follows.js';
import { el, toast } from './ui.js';

let host;

export function showAlert(stream, avatar) {
  if (!host) {
    host = el('div', { id: 'live-alerts', 'aria-live': 'polite' });
    document.body.append(host);
  }
  host.dataset.position = state.settings.livePosition;
  const name = stream.user_name || stream.user_login;
  const detail = [stream.game_name, stream.title].filter(Boolean).join(' · ');
  const image = avatar ? el('img', { src: avatar, alt: '', onerror: (e) => e.target.remove() }) : null;
  const content = el('div', { class: 'live-content' }, image,
    el('div', {}, el('strong', {}, name + ' is live'), el('div', { class: 'live-detail' }, detail)));
  toast(content, state.settings.liveDuration * 1000, '', host);
}

export function startAlerts() {
  let account;
  let seen;
  let timer;
  let next;
  const queue = [];

  function display() {
    next = null;
    if (!queue.length) return;
    showAlert(...queue.shift());
    next = setTimeout(display, state.settings.liveDuration * 1000 + 400);
  }

  async function poll(session) {
    try {
      const streams = await fetchAllPages(tw.followedStreams);
      if (session !== seen) return;
      const fresh = [];
      for (const stream of streams) {
        if (!stream.id || session.ids.has(stream.id)) continue;
        session.ids.add(stream.id);
        if (session.ready) fresh.push(stream);
      }
      session.ready = true;
      if (!fresh.length) return;
      const profiles = await usersByIds(fresh.map(s => s.user_id)).catch(() => new Map());
      if (session !== seen) return;
      for (const stream of fresh) queue.push([stream, profiles.get(stream.user_id)?.profile_image_url]);
      if (!next) display();
    } catch (error) {
      console.warn('Live channel check failed', error.status);
    } finally {
      if (session === seen) timer = setTimeout(() => poll(session), 30000);
    }
  }

  function sync() {
    const id = state.settings.liveAlerts && state.auth.signedIn ? state.auth.user?.id : null;
    if (id === account) return;
    account = id;
    clearTimeout(timer);
    clearTimeout(next);
    next = null;
    queue.length = 0;
    host?.replaceChildren();
    seen = { ids: new Set(), ready: false };
    if (id) poll(seen);
  }
  onState(sync);
  sync();
}
