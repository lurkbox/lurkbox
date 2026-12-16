// Follow / unfollow a channel (the channel page's Follow button and the player's heart icon). Twitch's public API has
// no follow/unfollow any more, so the host presses Twitch's own button on the channel's twitch.tv page in the user's
// web session (window.lurkbox.followChannel). Whether the user follows a channel comes from Helix (isFollowing).
// Unfollow always asks first, in a Lurkbox dialog; only a "Yes" sends it. The flow is unit-tested with fakes.
import { el, button, toast as uiToast } from './ui.js';
import { confirmDialog } from './modal.js';
import { invalidateFollows, isFollowing, isFollowingCategory, noteCategoryFollow } from './api.js';
import { icon } from './icons.js';

/** The channel page button's text. */
export function followButtonLabel(following) { return following ? 'Following' : 'Follow'; }

/**
 * What a press on Follow/Following does. channel: { login, id, name }; following: what Lurkbox shows now (true,
 * false, or null when unknown). Resolves the new state (true/false), or the old one when nothing changed.
 * deps (for tests): api (window.lurkbox), confirm (confirmDialog), toast, signIn, openPage, recheck (isFollowing),
 * invalidate.
 */
export function pressFollow(channel, following, deps = {}) {
  const api = deps.api || window.lurkbox;
  const name = channel.name || channel.login;
  return pressFlow({
    name, following, deps,
    available: !!(api && api.followChannel),
    send: (action) => api.followChannel({ login: channel.login, name, action, confirmed: action === 'unfollow' }),
    openPage: deps.openPage || ((login) => (window.lurkbox.openChannelPage ? window.lurkbox.openChannelPage(login) : Promise.resolve(false))),
    pageArg: channel.login,
    recheck: () => (deps.recheck || isFollowing)(channel.id),
    invalidate: deps.invalidate || invalidateFollows,
    unfollowMessage: `You’ll stop seeing ${name} in Following.`,
  });
}

/**
 * The same for a category (Twitch's own Follow button on its twitch.tv page): game { id, name, slug? }. deps as
 * pressFollow's, plus onChange(following) (the followed-categories list), recheck (isFollowingCategory).
 */
export function pressFollowCategory(game, following, deps = {}) {
  const api = deps.api || window.lurkbox;
  const name = game.name || 'this category';
  const req = { id: String(game.id), ...(game.slug ? { slug: game.slug } : {}) };
  return pressFlow({
    what: 'category', name, following, deps,
    available: !!(api && api.followCategory),
    send: (action) => api.followCategory({ ...req, name, action, confirmed: action === 'unfollow' }),
    openPage: deps.openPage || ((r) => (window.lurkbox.openCategoryPage ? window.lurkbox.openCategoryPage(r) : Promise.resolve(false))),
    pageArg: req,
    recheck: () => (deps.recheck || ((id) => isFollowingCategory(id, { fresh: true })))(game.id),
    invalidate: deps.invalidate || (() => {}),
    onChange: (f) => (deps.onChange || ((x) => noteCategoryFollow(game, x)))(f),
    unfollowMessage: `You’ll stop seeing ${name} in Following.`,
  });
}

let busy = false;

function pressFlow({ what = 'channel', name, following, deps, available, send, openPage, pageArg, recheck, invalidate, onChange = () => {}, unfollowMessage }) {
  const confirm = deps.confirm || confirmDialog;
  const toast = deps.toast || uiToast;
  const signIn = deps.signIn || (() => {});
  if (!available) { toast('Following isn’t available in this version of Lurkbox', 3500, 'warn'); return Promise.resolve(following); }
  if (busy) { toast('Still working on the last follow…', 2500); return Promise.resolve(following); }

  const run = async (action) => {
    busy = true;
    let r;
    try {
      r = await send(action);
    } catch (e) {
      r = { ok: false, reason: 'load' };
    } finally { busy = false; }
    if (r && r.ok) {
      invalidate();
      onChange(!!r.following);
      toast(r.following ? `Followed ${name}` : `Unfollowed ${name}`, 3000);
      return !!r.following;
    }
    const reason = (r && r.reason) || 'load';
    if (reason === 'no-session' || reason === 'signed-out') {
      return new Promise((resolve) => confirm({
        title: action === 'follow' ? 'Sign in to follow' : 'Sign in to unfollow',
        message: `Following uses your twitch.tv sign-in on this TV. Sign in once and Lurkbox can follow and unfollow ${what === 'channel' ? 'channels' : 'categories'} for you.`,
        yes: 'Sign in with Twitch', no: 'Not now',
        onYes: () => { signIn(); resolve(following); }, onNo: () => resolve(following),
      }));
    }
    if (reason === 'busy') { toast('Still working on the last follow…', 2500); return following; }
    if (reason === 'invalid') { toast(`Can’t follow this ${what}`, 3000, 'warn'); return following; }
    // A challenge (captcha), a page that never showed the button or never flipped: let the user press it themselves.
    return new Promise((resolve) => confirm({
      title: action === 'follow' ? 'Couldn’t follow, open on twitch.tv' : 'Couldn’t unfollow, open on twitch.tv',
      message: reason === 'challenge'
        ? `Twitch wants to check it’s you. Open ${name} on twitch.tv and press ${action === 'follow' ? 'Follow' : 'Unfollow'} there.`
        : `Twitch’s page didn’t take it. Open ${name} on twitch.tv and press ${action === 'follow' ? 'Follow' : 'Unfollow'} there.`,
      yes: 'Open on twitch.tv', no: 'Cancel',
      onYes: async () => {
        await Promise.resolve().then(() => openPage(pageArg)).catch(() => {});
        invalidate();
        const now = await recheck();
        if (now != null) onChange(now);
        resolve(now == null ? following : now);
      },
      onNo: () => resolve(following),
    }));
  };

  if (following === true) {
    // Never without a "Yes": even a stale "Following" only ever opens this dialog.
    return new Promise((resolve) => confirm({
      title: `Unfollow ${name}?`,
      message: unfollowMessage,
      yes: 'Unfollow', no: 'Cancel',
      onYes: () => { run('unfollow').then(resolve); },
      onNo: () => resolve(following),
    }));
  }
  // Not following, or unknown: the host only ever presses Twitch's Follow button for this (an already-followed one
  // is reported as followed, never unfollowed).
  return run('follow');
}

/** Test hook: forget a stuck busy flag. */
export function resetFollowBusy() { busy = false; }

/**
 * The channel page's Follow/Following button (heart icon). Loads the state from Helix; hidden when it can't follow
 * (no API sign-in). nav.signIn() is the sign-in prompt's action.
 */
export function followButton(channel, nav) {
  let following = null;
  const label = el('span', {}, 'Follow');
  const b = button([icon('heart', 'po-item-icon follow-icon'), label], () => press(), { class: 'follow-btn', dataset: { focusKey: 'channel-follow' } });
  const paint = () => {
    b.classList.toggle('following', following === true);
    label.textContent = followButtonLabel(following === true);
    b.firstElementChild.replaceWith(icon(following === true ? 'heart-filled' : 'heart', 'po-item-icon follow-icon'));
    b.setAttribute('aria-label', following === true ? `Following ${channel.name || channel.login}, press to unfollow` : `Follow ${channel.name || channel.login}`);
  };
  const press = async () => {
    following = await pressFollow(channel, following, { signIn: () => nav.signIn() });
    paint();
  };
  paint();
  isFollowing(channel.id).then((f) => { if (f != null) { following = f; paint(); } });
  return b;
}

/** A category's Follow/Following button (its view's header): the state from the followed-categories list. */
export function categoryFollowButton(game, nav) {
  let following = null;
  const label = el('span', {}, 'Follow');
  const b = button([icon('heart', 'po-item-icon follow-icon'), label], () => press(), { class: 'follow-btn category-follow', dataset: { focusKey: 'category-follow' } });
  const paint = () => {
    b.classList.toggle('following', following === true);
    label.textContent = followButtonLabel(following === true);
    b.firstElementChild.replaceWith(icon(following === true ? 'heart-filled' : 'heart', 'po-item-icon follow-icon'));
    b.setAttribute('aria-label', following === true ? `Following ${game.name}, press to unfollow` : `Follow ${game.name}`);
  };
  const press = async () => {
    following = await pressFollowCategory(game, following, { signIn: () => nav.signIn() });
    paint();
  };
  paint();
  isFollowingCategory(game.id).then((f) => { if (f != null) { following = f; paint(); } });
  return b;
}
