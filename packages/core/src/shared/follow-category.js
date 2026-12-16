// Followed categories, synced with twitch.tv. Reading: the user's followed categories are public on Twitch's web GQL
// (User.followedGames, no sign-in needed, by login). Following and unfollowing: like channels (follow.js), Twitch's
// own category page (www.twitch.tv/directory/category/<slug>) in a hidden window of the user's twitch.tv session, and
// its own Follow button, pressed once, only after the user's press (Unfollow only after Lurkbox's confirmation). No
// GQL mutations. Shared by the hosts (desktop main process, Android platform), which give it fetch and openPage.
//
// Selectors, checked on the live page signed out (2026-12): the category header's button is
//   <button aria-label="Follow" data-a-target="game-directory-follow-button" data-test-selector="follow-game-button-component">
// and the header's <h1> is the category name. Signed in and following, the same button reads "Unfollow"/"Following";
// kept tolerant (an unfollow-button attribute, the aria-label, the text), and a confirm dialog is pressed if one opens.
import { GQL_URL, WEB_CLIENT_ID } from './direct.js';
import { runPageFollow, validLogin } from './follow.js';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const ID_RE = /^[0-9]{1,20}$/;

export function validSlug(slug) { return typeof slug === 'string' && SLUG_RE.test(slug); }

/** The category's twitch.tv page (only valid slugs; null otherwise). */
export function categoryUrl(slug) { return validSlug(slug) ? `https://www.twitch.tv/directory/category/${slug}` : null; }

export const CATEGORY_SELECTORS = Object.freeze({
  button: ['button[data-a-target="game-directory-follow-button"]', 'button[data-test-selector="follow-game-button-component"]', 'button[data-test-selector="unfollow-game-button-component"]', 'button[data-a-target="game-directory-unfollow-button"]'],
  confirm: ['button[data-a-target="modal-unfollow-button"]', '[role="dialog"] button[data-a-target*="unfollow" i]', '[role="dialog"] button[aria-label^="Unfollow" i]'],
  dialog: ['[role="dialog"]', '[data-a-target="tw-dialog-layer"]', '.ReactModal__Content'],
  challenge: ['iframe[src*="arkoselabs" i]', 'iframe[src*="captcha" i]', 'iframe[title*="challenge" i]', '[data-a-target*="captcha" i]', '[id*="captcha" i]', '[class*="captcha" i]', '[data-a-target*="challenge" i]'],
  signedOut: ['[data-a-target="passport-modal"]', 'button[data-a-target="login-button"]'],
  signedIn: ['[data-a-target="user-menu-toggle"]', 'button[data-a-target="user-menu-toggle"]'],
});

/** The button's label (aria-label, else its text): following or not. */
export const CAT_FOLLOWING = /^\s*(unfollow|following)\b/i;
export const CAT_FOLLOW = /^\s*follow\b/i;

export const FOLLOWED_GAMES_QUERY = 'query LurkboxFollowedGames($login: String!) { user(login: $login) { id followedGames(first: 100, type: ALL) { nodes { id name displayName slug boxArtURL(width: 285, height: 380) } } } }';

/**
 * The user's followed categories on twitch.tv: [{ id, name, slug, box_art_url }] (Helix's game shape plus the slug),
 * in Twitch's order. Throws on a network or GQL error.
 */
export async function fetchFollowedCategories({ fetch, login }) {
  if (!validLogin(login)) return [];
  const res = await fetch(GQL_URL, {
    method: 'POST', headers: { 'Client-ID': WEB_CLIENT_ID, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ operationName: 'LurkboxFollowedGames', query: FOLLOWED_GAMES_QUERY, variables: { login: login.toLowerCase() } }),
  });
  if (!res.ok) throw new Error(`GQL ${res.status}`);
  const j = await res.json();
  if (j && j.errors && j.errors.length && !(j.data && j.data.user)) throw new Error(String(j.errors[0].message || 'GQL error'));
  const nodes = (j && j.data && j.data.user && j.data.user.followedGames && j.data.user.followedGames.nodes) || [];
  return nodes.filter((g) => g && ID_RE.test(String(g.id)) && validSlug(g.slug)).map((g) => ({
    id: String(g.id), name: String(g.displayName || g.name || ''), slug: g.slug,
    // Helix's {width}x{height} template, so the grid's cards size it like the other categories.
    box_art_url: String(g.boxArtURL || '').replace(/-\d+x\d+(\.\w+)$/, '-{width}x{height}$1'),
  }));
}

/** A category's slug by id (Twitch's web GQL), or null. */
export async function fetchCategorySlug({ fetch, id }) {
  if (!ID_RE.test(String(id || ''))) return null;
  const res = await fetch(GQL_URL, {
    method: 'POST', headers: { 'Client-ID': WEB_CLIENT_ID, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ operationName: 'LurkboxGameSlug', query: 'query LurkboxGameSlug($id: ID!) { game(id: $id) { id slug } }', variables: { id: String(id) } }),
  });
  if (!res.ok) return null;
  const j = await res.json();
  const slug = j && j.data && j.data.game && j.data.game.slug;
  return validSlug(slug) ? slug : null;
}

/**
 * Source run inside the category page; like follow.js pageSource: resolves { state, ... } with state
 *   'loading' | 'wrong-channel' (another page) | 'signed-out' | 'challenge' | 'following' | 'not-following'
 * and, with act, presses the button once (Unfollow only with confirmed, then a confirm dialog's button if one opens)
 * and waits for it to flip.
 */
export function categoryPageSource({ slug, act = null, confirmed = false, waitMs = 8000, dialogMs = 3000 }) {
  if (!validSlug(slug)) throw new Error('invalid category');
  if (act === 'unfollow' && confirmed !== true) throw new Error('unfollow needs the user\'s confirmation');
  if (act !== null && act !== 'follow' && act !== 'unfollow') throw new Error('bad action');
  return `(async () => {
    const S = ${JSON.stringify(CATEGORY_SELECTORS)};
    const FOLLOWING = ${CAT_FOLLOWING.toString()}, FOLLOW = ${CAT_FOLLOW.toString()};
    const SLUG = ${JSON.stringify(slug)}, ACT = ${JSON.stringify(act)};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const shown = (n) => { if (!n) return false; const r = n.getBoundingClientRect(); const cs = getComputedStyle(n); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    const all = (list, root = document) => { const out = []; for (const s of list) { try { root.querySelectorAll(s).forEach((n) => { if (!out.includes(n)) out.push(n); }); } catch (e) {} } return out; };
    const text = (n) => (n.innerText || n.textContent || '').replace(/\\s+/g, ' ').trim();
    const usable = (b) => b && b.tagName === 'BUTTON' && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && shown(b);
    const label = (b) => (b.getAttribute('aria-label') || text(b) || '').trim();
    const btn = () => all(S.button).find(usable) || null;
    const challenge = () => all(S.challenge).some(shown);
    const onPage = () => {
      if (location.hostname !== 'www.twitch.tv' && location.hostname !== 'twitch.tv') return false;
      const p = location.pathname.toLowerCase().split('/').filter(Boolean);
      return p[0] === 'directory' && p[1] === 'category' && p[2] === SLUG;
    };
    const state = () => {
      if (!onPage()) return 'wrong-channel';
      if (challenge()) return 'challenge';
      const b = btn();
      if (b && FOLLOWING.test(label(b))) return 'following';
      if (all(S.signedOut).some(shown) && !all(S.signedIn).some(shown)) return 'signed-out';
      if (b && FOLLOW.test(label(b))) return 'not-following';
      return 'loading';
    };
    let s = state();
    if (!ACT || s === 'loading' || s === 'wrong-channel' || s === 'challenge' || s === 'signed-out') return { state: s, clicked: false, flipped: false };
    const want = ACT === 'follow' ? 'following' : 'not-following';
    if (s === want) return { state: s, clicked: false, flipped: false, already: true };
    btn().click();
    for (let t = 0; t < ${Math.max(0, Number(waitMs) || 0)}; t += 100) {
      await sleep(100);
      if (ACT === 'unfollow' && t < ${Math.max(0, Number(dialogMs) || 0)}) {
        const c = all(S.confirm).find(usable) || all(S.dialog).filter(shown).map((d) => Array.from(d.querySelectorAll('button')).find((b) => usable(b) && /^\\s*unfollow\\s*$/i.test(text(b)))).find(Boolean);
        if (c) c.click();
      }
      s = state();
      if (s === want) return { state: s, clicked: true, flipped: true };
      if (s === 'challenge' || s === 'signed-out' || s === 'wrong-channel') return { state: s, clicked: true, flipped: false };
    }
    return { state: s, clicked: true, flipped: false, reason: 'timeout' };
  })()`;
}

/**
 * One follow/unfollow of the category the user chose (follow.js runPageFollow on its page). Resolves
 * { ok, following, already?, reason? } like runFollow.
 */
export async function runCategoryFollow({ slug, action, confirmed = false, ...rest }) {
  if (!validSlug(slug)) return { ok: false, reason: 'invalid' };
  return runPageFollow({ ...rest, action, confirmed, key: `category ${slug}`, url: categoryUrl(slug), source: (o) => categoryPageSource({ slug, ...o }) });
}
