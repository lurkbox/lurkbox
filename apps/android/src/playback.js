// Playback glue: keep the screen (and the TV) on while a video plays in the page, and let it sleep otherwise.
// Media events don't bubble, so they are caught on the way down (capture) at the document.

export function anyVideoPlaying(doc) {
  if (doc.body && doc.body.classList.contains('player-playing')) return true; // the Twitch player (its own frame)
  return [...doc.querySelectorAll('video')].some((v) => !v.paused && !v.ended);
}

export function installKeepScreenOn(doc, native) {
  if (!native || !native.keepScreenOn) return () => {};
  let on = null;
  const update = () => {
    const playing = anyVideoPlaying(doc);
    if (playing === on) return;
    on = playing;
    Promise.resolve(native.keepScreenOn({ on: playing })).catch(() => {});
  };
  const events = ['playing', 'play', 'pause', 'ended', 'emptied', 'abort', 'error'];
  for (const e of events) doc.addEventListener(e, update, true);
  // The Twitch player plays in its own frame: its playback is the body's player-playing class.
  const MO = doc.defaultView && doc.defaultView.MutationObserver;
  const observer = MO && doc.body ? new MO(update) : null;
  if (observer) observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
  return () => { for (const e of events) doc.removeEventListener(e, update, true); if (observer) observer.disconnect(); };
}
