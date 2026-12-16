'use strict';
// Follow and unfollow through Twitch's own channel page: shared with the other hosts, see
// packages/core/src/shared/follow.js (main.js gives runFollow a hidden BrowserWindow as its page).
// Categories the same way: packages/core/src/shared/follow-category.js.
const { SELECTORS, FOLLOW_TEXT, UNFOLLOW_TEXT, CONFIRM_TEXT, validLogin, channelUrl, pageSource, runFollow } = require('@lurkbox/core/src/shared/follow.js');
const { validSlug, categoryUrl, categoryPageSource, runCategoryFollow, fetchFollowedCategories, fetchCategorySlug } = require('@lurkbox/core/src/shared/follow-category.js');

module.exports = {
  SELECTORS, FOLLOW_TEXT, UNFOLLOW_TEXT, CONFIRM_TEXT, validLogin, channelUrl, pageSource, runFollow,
  validSlug, categoryUrl, categoryPageSource, runCategoryFollow, fetchFollowedCategories, fetchCategorySlug,
};
