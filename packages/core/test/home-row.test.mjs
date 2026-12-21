import test from 'node:test';
import assert from 'node:assert/strict';
import { homeRowItems, homeRowThumb, HOME_ROW_PLACEHOLDER } from '../src/shared/home-row.js';

const row = (id, extra = {}) => ({
  id, position: 600.7, duration: 3600, at: 1797460000000 + Number(id),
  video: { title: `Video ${id}`, user_name: 'Foxy', user_login: 'foxy', thumbnail_url: 'https://static-cdn.jtvnw.net/cf_vods/x/thumb/thumb0-%{width}x%{height}.jpg' },
  ...extra,
});

test('homeRowThumb: the template at 640x360, https only, the placeholder otherwise', () => {
  assert.equal(homeRowThumb('https://a.b/thumb0-%{width}x%{height}.jpg'), 'https://a.b/thumb0-640x360.jpg');
  assert.equal(homeRowThumb(''), HOME_ROW_PLACEHOLDER);
  assert.equal(homeRowThumb('http://a.b/x.jpg'), HOME_ROW_PLACEHOLDER);
  assert.equal(homeRowThumb('lbhls://demo/x.png'), HOME_ROW_PLACEHOLDER);
  assert.equal(homeRowThumb('https://vod-secure.twitch.tv/_404/404_processing_%{width}x%{height}.png'), HOME_ROW_PLACEHOLDER);
});

test('homeRowItems: whole seconds, the channel, at most 10, bad ones left out', () => {
  const items = homeRowItems([row('1'), row('2')]);
  assert.deepEqual(items[0], { id: '1', title: 'Video 1', channel: 'Foxy', thumb: 'https://static-cdn.jtvnw.net/cf_vods/x/thumb/thumb0-640x360.jpg', position: 600, duration: 3600, at: 1797460000001, created: 1797460000001 });
  const dated = row('7');
  dated.video.created_at = '2026-12-15T20:00:00Z';
  assert.equal(homeRowItems([dated])[0].created, Date.parse('2026-12-15T20:00:00Z'), "Twitch's date");
  assert.equal(homeRowItems(Array.from({ length: 15 }, (_, i) => row(String(i + 1)))).length, 10);
  assert.deepEqual(homeRowItems([
    row('x'), row('3', { video: { title: '' } }), row('4', { position: 4000 }), row('5', { duration: 0 }), row('6', { at: 0 }), null,
  ]), []);
  assert.deepEqual(homeRowItems(null), []);
});
