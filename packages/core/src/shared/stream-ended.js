// When the live channel being watched goes offline without a raid: what to offer next. Pure, so it is testable.

/** How long after the broadcast ended its archive still counts as "this broadcast" (and is worth offering). */
export const LAST_BROADCAST_MS = 36 * 3600 * 1000;
/** How many live channels the card offers. */
export const ENDED_LIVE_MAX = 4;

/**
 * current: { login, userId } of the channel that went offline. followed: Helix streams you follow that are live now.
 * category: live streams in the category it was streaming. lastVideo: its newest archive (Helix /videos) or null.
 * → { video, live: [{ stream, why: 'followed'|'category' }] }: the archive when it is recent, then up to max live
 * channels: the ones you follow first (most viewers first), then the same category, never the channel itself.
 */
export function endedSuggestions({ current = {}, followed = [], category = [], lastVideo = null, now = Date.now(), max = ENDED_LIVE_MAX } = {}) {
  const self = (s) => (current.userId && s.user_id === current.userId) || (current.login && String(s.user_login || '').toLowerCase() === String(current.login).toLowerCase());
  const seen = new Set();
  const live = [];
  const add = (list, why) => {
    for (const s of list) {
      if (live.length >= max) return;
      if (!s || !s.user_login || self(s)) continue;
      const key = s.user_id || s.user_login.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      live.push({ stream: s, why });
    }
  };
  add([...(followed || [])].sort((a, b) => (b.viewer_count || 0) - (a.viewer_count || 0)), 'followed');
  add(category || [], 'category');
  const created = lastVideo && Date.parse(lastVideo.created_at);
  const recent = lastVideo && lastVideo.id && Number.isFinite(created) && now - created < LAST_BROADCAST_MS;
  return { video: recent ? lastVideo : null, live };
}
