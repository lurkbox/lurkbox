// Google TV's home screen Continue watching row (the Android TV host publishes it with Google's Engage SDK): the items
// sent to the host, from Following's Continue watching row. Pure; unit-tested.

export const HOME_ROW_MAX = 10; // Google TV's limit
// A video whose thumbnail isn't ready yet (Twitch's own placeholder).
export const HOME_ROW_PLACEHOLDER = 'https://vod-secure.twitch.tv/_404/404_processing_640x360.png';
const DIGITS = /^\d{1,20}$/;

/** A Helix thumbnail at 640x360 (its %{width}/%{height} template filled in), or the placeholder. https only. */
export function homeRowThumb(url) {
  const u = String(url || '').replace(/%\{width\}|\{width\}/g, '640').replace(/%\{height\}|\{height\}/g, '360');
  return /^https:\/\/[^\s"'<>]{1,500}$/.test(u) && !/%\{|\{width|\{height/.test(u) && !/_404\//.test(u) ? u : HOME_ROW_PLACEHOLDER;
}

/**
 * The host's items from loadContinueWatching()'s ({ id, position, duration, at, video }): the newest first, at most 10,
 * [{ id, title, channel, thumb, position, duration, at, created }] with whole seconds (created: when the broadcast was,
 * in ms; Google requires it, so when Twitch's date is unknown it is the last watch). Videos without a title are left out.
 */
export function homeRowItems(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (out.length >= HOME_ROW_MAX) break;
    const v = (r && r.video) || {};
    const id = String((r && r.id) || '');
    const title = String(v.title || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
    const duration = Math.floor(Number(r && r.duration));
    const position = Math.floor(Number(r && r.position));
    const at = Number(r && r.at);
    if (!DIGITS.test(id) || !title || !(duration > 0) || !(position >= 0) || position >= duration || !(at > 0)) continue;
    const created = Date.parse(v.created_at || v.published_at || '');
    out.push({ id, title, channel: String(v.user_name || v.user_login || '').slice(0, 60), thumb: homeRowThumb(v.thumbnail_url), position, duration, at, created: created > 0 && created <= at ? created : at });
  }
  return out;
}
