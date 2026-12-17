import test from 'node:test';
import assert from 'node:assert/strict';
import { fuzzyScore, normalize, editDistance } from '../src/shared/fuzzy.js';

test('normalize: case, accents and punctuation', () => {
  assert.equal(normalize('  Pantalla  COMPLETA — ¡sí! '), 'pantalla completa si');
});

test('editDistance: swaps count once; gives up past the limit', () => {
  assert.equal(editDistance('chat', 'caht'), 1);
  assert.equal(editDistance('volume', 'volme'), 1);
  assert.ok(editDistance('quality', 'emotes', 2) > 2);
});

test('fuzzyScore: exact, prefix, typo, missing spaces, word order, accents', () => {
  const label = 'Go-live notifications';
  assert.ok(fuzzyScore('go-live notifications', label) > 1, 'the phrase as typed');
  assert.ok(fuzzyScore('notif', label) > 0, 'prefix');
  assert.ok(fuzzyScore('notifcations', label) > 0, 'a letter left out');
  assert.ok(fuzzyScore('notifcat', label) > 0, 'a typo in the part typed so far');
  assert.ok(fuzzyScore('golive', label) > 0, 'no hyphen');
  assert.ok(fuzzyScore('notifications live', label) > 0, 'any order');
  assert.ok(fuzzyScore('fullscreen', 'Full screen everywhere') > 0, 'spaces left out');
  assert.ok(fuzzyScore('fullscren', 'Full screen everywhere') > 0, 'spaces left out and a typo');
  assert.ok(fuzzyScore('langauge', 'Language') > 0, 'swapped letters');
  assert.ok(fuzzyScore('pantalla', 'Pantálla completa') > 0, 'accents');
  assert.ok(fuzzyScore('chta', 'Chat text size') > 0, 'swapped letters');
});

test('fuzzyScore: no match, and better matches score higher', () => {
  assert.equal(fuzzyScore('volume', 'Go-live notifications'), 0);
  assert.equal(fuzzyScore('', 'anything'), 0);
  assert.equal(fuzzyScore('chat zzzz', 'Chat text size'), 0, 'every word has to match');
  assert.equal(fuzzyScore('bo', 'Above the video'), 0, 'two letters only match a word start');
  assert.ok(fuzzyScore('theme', 'Theme') > fuzzyScore('theme', 'Match Steam library artwork to theme'));
  assert.ok(fuzzyScore('quality', 'Default quality') > fuzzyScore('qualty', 'Default quality'));
});
