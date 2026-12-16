// Chat as a one-line ticker along the top or bottom edge of the video (Settings → Chat → Ticker, the chat pop-over):
// names and messages scroll right to left like a stock ticker, read-only, so the stream stays visible (issue #99).
// The Lurkbox chat panel keeps running hidden behind it; the ticker shows a copy of each new message.
import { el } from './ui.js';

/** Base speed in px per second at 100% text size; the ticker speeds up while a backlog waits (tickerSpeed). */
export const TICKER_PX_PER_S = 110;
/** At most this many messages wait; older waiting ones are dropped (the panel still has them). */
export const TICKER_MAX_WAITING = 40;

/**
 * Pixels per second for a backlog: the base speed until the waiting text is longer than two screens, then faster in
 * proportion, at most 4× (pure; unit-tested).
 */
export function tickerSpeed({ base = TICKER_PX_PER_S, scale = 1, waitingPx = 0, viewPx = 1000 }) {
  const b = base * (Number(scale) || 1);
  const over = waitingPx / Math.max(1, 2 * viewPx);
  return over > 1 ? b * Math.min(4, over) : b;
}

export class ChatTicker {
  /** host: the element the ticker strip goes into (the player stage). */
  constructor(host) {
    this.track = el('div', { class: 'ticker-track' });
    this.node = el('div', { class: 'ticker-strip', hidden: true, 'aria-hidden': 'true' }, this.track);
    host.append(this.node);
    this.offset = 0; // the track's translateX, px (it moves left)
    this.last = 0;
    this.raf = 0;
    this.on = false;
    this.scale = 1;
  }

  /** Shown or hidden; hidden it stops (and forgets what was waiting). */
  setOn(on) {
    on = !!on;
    if (on === this.on) return;
    this.on = on;
    this.node.hidden = !on;
    if (!on) { cancelAnimationFrame(this.raf); this.raf = 0; this.clear(); }
  }

  setScale(scale) { this.scale = Number(scale) || 1; }

  clear() {
    this.track.replaceChildren();
    this.offset = 0;
    this.track.style.transform = '';
  }

  /** New message nodes from the chat panel: copies go on the end of the line. */
  push(nodes) {
    if (!this.on) return;
    const view = this.node.clientWidth || 1000;
    if (!this.track.childElementCount) this.offset = view; // an empty line starts at the right edge
    for (const n of nodes) {
      if (!n || n.classList.contains('system') || !n.querySelector('.chat-nick')) continue;
      const copy = n.cloneNode(true);
      copy.removeAttribute('id');
      for (const x of copy.querySelectorAll('.chat-reply, .pick-hint, .chat-label')) x.remove();
      copy.classList.remove('picked', 'flash');
      copy.classList.add('ticker-item');
      this.track.append(copy);
    }
    while (this.track.childElementCount > TICKER_MAX_WAITING) this.track.firstElementChild.remove();
    if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame((t) => this.frame(t)); }
  }

  frame(t) {
    this.raf = 0;
    if (!this.on) return;
    const dt = Math.min(0.1, Math.max(0, (t - this.last) / 1000));
    this.last = t;
    const view = this.node.clientWidth || 1000;
    const trackPx = this.track.scrollWidth;
    const waitingPx = Math.max(0, this.offset + trackPx - view);
    this.offset -= tickerSpeed({ scale: this.scale, waitingPx, viewPx: view }) * dt;
    // Messages that went off the left edge leave the line; the rest keep their place.
    let first = this.track.firstElementChild;
    while (first && this.offset + first.offsetWidth < 0) {
      this.offset += first.offsetWidth;
      first.remove();
      first = this.track.firstElementChild;
    }
    this.track.style.transform = `translateX(${Math.round(this.offset)}px)`;
    if (this.track.childElementCount) this.raf = requestAnimationFrame((n) => this.frame(n));
  }
}
