import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseLaunch, parseTarget } = require('../../src/main/cli.js');

test('command line: a channel name, a twitch.tv link, or the flags', () => {
  assert.deepEqual(parseLaunch(['somechannel']), { channel: 'somechannel', vod: null, windowed: false });
  assert.deepEqual(parseLaunch(['https://www.twitch.tv/SomeChannel?sr=a']), { channel: 'somechannel', vod: null, windowed: false });
  assert.deepEqual(parseLaunch(['twitch.tv/videos/123456789']), { channel: null, vod: '123456789', windowed: false });
  assert.deepEqual(parseLaunch(['--windowed', '--channel=Other']), { channel: 'other', vod: null, windowed: true });
  assert.equal(parseLaunch(['first', '--channel=flag']).channel, 'flag');
  assert.equal(parseLaunch(['--vod=42']).vod, '42');
});

test('command line: switches, paths and junk are not channels', () => {
  assert.deepEqual(parseLaunch(['.', '--ozone-platform=x11', '--no-sandbox', '/home/u/Lurkbox.AppImage']), { channel: null, vod: null, windowed: false });
  assert.equal(parseTarget('twitch.tv/directory'), null);
  assert.equal(parseTarget('https://evil.example/x'), null);
  assert.equal(parseTarget('bad name'), null);
  assert.equal(parseTarget('a'.repeat(26)), null);
  assert.equal(parseLaunch(['--channel=../x']).channel, null);
  assert.equal(parseLaunch(['--vod=12a']).vod, null);
});
