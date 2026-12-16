// Follow/unfollow on Android: the shared runFollow (shared/follow.js) with the channel's twitch.tv page in a hidden
// WebView of the web session (hidden-pages.js, 'follow'): it presses Twitch's own button once, only after the user's
// press (Unfollow only after Lurkbox's confirmation), and confirms the button flipped. The fallback, "Open on
// twitch.tv", is the channel page in the in-app twitch.tv window with the controller navigation.
// Categories the same way (shared/follow-category.js), in the hidden 'category' page; the followed list is Twitch's
// public web GQL over native HTTP.
import { runFollow, channelUrl } from '@lurkbox/core/src/shared/follow.js';
import { runCategoryFollow, categoryUrl, validSlug, fetchFollowedCategories, fetchCategorySlug } from '@lurkbox/core/src/shared/follow-category.js';

/**
 * @param {object} d
 * @param {ReturnType<import('./hidden-pages.js').createHiddenPages>} d.pages
 * @param {ReturnType<import('./web-session.js').createWebSession>} d.web
 * @param {(line: string) => void} d.log
 */
export function createFollow({ pages, web, log, fetch, run = runFollow, runCategory = runCategoryFollow }) {
  let busy = false;
  const slugOf = async (req) => (validSlug(req && req.slug) ? req.slug : fetchCategorySlug({ fetch, id: String((req && req.id) || '') }).catch(() => null));
  const hidden = (kind) => async (url, timeoutMs) => {
    const p = await pages.open(kind, url, { timeoutMs });
    return { eval: (src) => p.eval(src, { timeoutMs: 20000 }), close: () => p.close() };
  };
  return {
    /** platform.followChannel */
    follow: async (req = {}) => {
      if (busy) return { ok: false, reason: 'busy' };
      busy = true;
      try {
        return await run({
          login: String((req && req.login) || ''), name: String((req && req.name) || '').slice(0, 60),
          action: req && req.action, confirmed: !!req && req.confirmed === true,
          hasSession: async () => (await web.status()).signedIn,
          // The page's sources are async (they wait for the button to flip): eval waits for their answer.
          openPage: hidden('follow'),
          log,
        });
      } finally { busy = false; }
    },
    /** platform.openChannelPage: resolves when the window closes. */
    openPage: async (login) => {
      const url = channelUrl(String(login || ''));
      if (!url) return false;
      const win = web.openWindow();
      win.load(url);
      await win.closed;
      return true;
    },
    /** platform.followedCategories */
    followedCategories: async (login) => {
      try { return { ok: true, items: await fetchFollowedCategories({ fetch, login: String(login || '') }) }; } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
    },
    /** platform.followCategory */
    followCategory: async (req = {}) => {
      if (busy) return { ok: false, reason: 'busy' };
      busy = true;
      try {
        const slug = await slugOf(req || {});
        if (!slug) return { ok: false, reason: 'invalid' };
        return await runCategory({
          slug, action: req && req.action, confirmed: !!req && req.confirmed === true,
          hasSession: async () => (await web.status()).signedIn,
          openPage: hidden('category'),
          log,
        });
      } finally { busy = false; }
    },
    /** platform.openCategoryPage: resolves when the window closes. */
    openCategoryPage: async (req = {}) => {
      const url = categoryUrl(await slugOf(req || {}));
      if (!url) return false;
      const win = web.openWindow();
      win.load(url);
      await win.closed;
      return true;
    },
  };
}
