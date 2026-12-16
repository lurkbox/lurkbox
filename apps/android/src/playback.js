// Playback glue: keep the screen (and the TV) on while a video plays in the page, and let it sleep otherwise.
// Media events don't bubble, so they are caught on the way down (capture) at the document.

export function anyVideoPlaying(doc) {
  const b = doc.body;
  if (b && b.classList.contains('player-audio-only')) return false; // audio only: the screen may sleep, no small window
  if (b && b.classList.contains('player-playing')) return true; // the Twitch player (its own frame)
  return [...doc.querySelectorAll('video')].some((v) => !v.paused && !v.ended && !(v.classList && v.classList.contains('audio-only')));
}

/** The player's audio only: { on, playing } (on while the player is open with it, playing or paused). */
export function audioOnlyState(doc) {
  const b = doc.body;
  const open = !!(b && (b.classList.contains('player-active') || b.classList.contains('player-docked')));
  const v = doc.querySelector('video.audio-only');
  const on = open && !!v;
  return { on, playing: on && !v.paused && !v.ended };
}

/**
 * Audio only keeps playing in the background (AudioService.java, a media-playback foreground service with Pause and
 * Stop in its notification); the screen may sleep.
 */
export function installBackgroundAudio(doc, native) {
  if (!native || !native.backgroundAudio) return () => {};
  let sent = null;
  const update = () => {
    const s = audioOnlyState(doc);
    const title = s.on ? ((doc.querySelector('.audio-name') || {}).textContent || '') : '';
    const key = `${s.on}|${s.playing}|${title}`;
    if (key === sent) return;
    sent = key;
    Promise.resolve(native.backgroundAudio({ on: s.on, playing: s.playing, title })).catch(() => {});
  };
  const events = ['playing', 'play', 'pause', 'ended', 'emptied', 'abort', 'error'];
  for (const e of events) doc.addEventListener(e, update, true);
  const MO = doc.defaultView && doc.defaultView.MutationObserver;
  const observer = MO && doc.body ? new MO(update) : null;
  if (observer) observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
  return () => { for (const e of events) doc.removeEventListener(e, update, true); if (observer) observer.disconnect(); };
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
