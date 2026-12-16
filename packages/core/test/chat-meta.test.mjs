import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIrc, ircEvent, shiftEmotes } from '../src/js/chat.js';
import { mentionsYou, parseHighlightWords, fmtDuration, paidAmount, atParts, paidLevel, pinMs } from '../src/js/chat-meta.js';
import { buildSendRequest } from '../src/js/chat-send.js';

const ev = (line) => ircEvent(parseIrc(line));

test('replies: the parent from the tags, the "@parent " prefix dropped and the emote positions shifted', () => {
  const e = ev('@reply-parent-msg-id=p-1234567;reply-parent-user-id=42;reply-parent-user-login=alice;reply-parent-display-name=Alice;reply-parent-msg-body=hi\\sthere;reply-thread-parent-msg-id=t-1234567;emotes=25:13-17;id=m-1;room-id=7 :bob!bob@bob.tmi.twitch.tv PRIVMSG #chan :@alice hello Kappa');
  assert.equal(e.text, 'hello Kappa');
  assert.deepEqual(e.meta.reply, { id: 'p-1234567', userId: '42', login: 'alice', name: 'Alice', text: 'hi there', thread: 't-1234567' });
  assert.equal(e.emotes, '25:6-10');
  assert.equal(shiftEmotes('1:0-3,8-9/2:12-14', 7), '1:1-2/2:5-7', 'positions before the cut are dropped');
});

test('a plain message has no meta (the old shape)', () => {
  assert.equal(ev(':bob!bob@bob.tmi.twitch.tv PRIVMSG #chan :hi').meta, undefined);
});

test('cheers, first messages, highlights, rewards, Power-ups, Hype Chat and Shared Chat', () => {
  const m = ev('@bits=100;first-msg=1;msg-id=highlighted-message;custom-reward-id=abc;room-id=1;source-room-id=2;pinned-chat-paid-amount=500;pinned-chat-paid-exponent=2;pinned-chat-paid-currency=USD :x!x@x PRIVMSG #c :Cheer100 hi').meta;
  assert.deepEqual(m, { bits: 100, first: true, highlighted: true, reward: true, paid: '$5.00', paidLevel: 1, sourceRoomId: '2' });
  assert.equal(ev('@msg-id=gigantified-emote-message :x!x@x PRIVMSG #c :Kappa').meta.giant, true);
  assert.equal(ev('@msg-id=animated-message;animation-id=rainbow-eclipse :x!x@x PRIVMSG #c :wow').meta.animated, 'rainbow-eclipse');
  assert.equal(ev('@room-id=1;source-room-id=1 :x!x@x PRIVMSG #c :same room').meta, undefined, 'its own room is not "shared"');
  assert.equal(paidAmount({}), '');
});

test('USERNOTICE cards: subs, watch streaks, announcements, mass gifts, shared chat', () => {
  const sub = ev('@msg-id=resub;system-msg=Bob\\ssubscribed\\sfor\\s5\\smonths!;display-name=Bob;login=bob;user-id=9;color=#FF0000;emotes=;id=n1 :tmi.twitch.tv USERNOTICE #c :love it');
  assert.equal(sub.kind, 'notice');
  assert.equal(sub.card, 'sub');
  assert.equal(sub.system, 'Bob subscribed for 5 months!');
  assert.equal(sub.text, 'love it');
  assert.equal(sub.nick, 'Bob');
  const streak = ev('@msg-id=viewermilestone;msg-param-category=watch-streak;msg-param-value=5;system-msg=Bob\\swatched\\s5\\sconsecutive\\sstreams :tmi.twitch.tv USERNOTICE #c :yay');
  assert.equal(streak.card, 'streak');
  assert.equal(streak.streak, 5);
  const ann = ev('@msg-id=announcement;msg-param-color=GREEN;system-msg=;display-name=Mod;color=#00FF00 :tmi.twitch.tv USERNOTICE #c :Be nice');
  assert.equal(ann.card, 'announcement');
  assert.equal(ann.color, 'GREEN');
  assert.equal(ann.nameColor, '#00FF00');
  assert.equal(ev('@msg-id=announcement;msg-param-color=PINK :tmi.twitch.tv USERNOTICE #c :x').color, 'PRIMARY');
  const mass = ev('@msg-id=submysterygift;msg-param-mass-gift-count=20;login=gifter;system-msg=gifter\\sis\\sgifting\\s20 :tmi.twitch.tv USERNOTICE #c');
  assert.equal(mass.massGift, 20);
  assert.equal(mass.gifter, 'gifter');
  const shared = ev('@msg-id=sharedchatnotice;source-msg-id=raid;system-msg=raid :tmi.twitch.tv USERNOTICE #c');
  assert.equal(shared.type, 'raid');
  assert.equal(ev('@msg-id=sub :tmi.twitch.tv USERNOTICE #c'), null, 'nothing to show');
});

test('CLEARCHAT and USERSTATE', () => {
  assert.deepEqual(ev('@ban-duration=600;target-user-id=5 :tmi.twitch.tv CLEARCHAT #c :Troll'), { kind: 'clear', userId: '5', login: 'troll', seconds: 600 });
  assert.deepEqual(ev('@target-user-id=5 :tmi.twitch.tv CLEARCHAT #c :troll'), { kind: 'clear', userId: '5', login: 'troll', seconds: 0 });
  assert.deepEqual(ev(':tmi.twitch.tv CLEARCHAT #c'), { kind: 'clear', userId: '', login: '', seconds: 0 });
  const us = ev('@badges=broadcaster/1;color=#123456;display-name=Me;mod=0 :tmi.twitch.tv USERSTATE #c');
  assert.equal(us.kind, 'userstate');
  assert.equal(us.mod, true);
  assert.equal(fmtDuration(600), '10m');
  assert.equal(fmtDuration(3900), '1h 5m');
  assert.equal(fmtDuration(30), '30s');
});

test('mentions: @name, the name as a word, replies to you, extra words; never your own or part of a word', () => {
  const me = { id: '1', login: 'lurker', display_name: 'Lurker' };
  assert.equal(mentionsYou({ text: 'hey @Lurker!' }, me), true);
  assert.equal(mentionsYou({ text: 'lurker you there' }, me), true);
  assert.equal(mentionsYou({ text: 'lurkers unite' }, me), false);
  assert.equal(mentionsYou({ text: 'hey @lurker', userId: '1' }, me), false);
  assert.equal(mentionsYou({ text: 'sure', meta: { reply: { userId: '1' } } }, me), true);
  assert.equal(mentionsYou({ text: 'ramen time' }, me, ['Ramen']), true);
  assert.equal(mentionsYou({ text: 'hi' }, null), false);
  assert.deepEqual(parseHighlightWords('ramen, , a, Lurkbox\ngg, ramen'), ['ramen', 'Lurkbox', 'gg']);
});

test('sending a reply adds reply_parent_message_id (and only a sane id)', () => {
  const r = buildSendRequest({ broadcasterId: '1', senderId: '2', message: 'hi', replyTo: 'abcd-1234-ef' });
  assert.equal(r.body.reply_parent_message_id, 'abcd-1234-ef');
  assert.equal(buildSendRequest({ broadcasterId: '1', senderId: '2', message: 'hi', replyTo: 'bad id!' }).body.reply_parent_message_id, undefined);
  assert.equal(buildSendRequest({ broadcasterId: '1', senderId: '2', message: 'hi' }).body.reply_parent_message_id, undefined);
});

test('@names split out with the chatter\'s colour; you are marked; emails and partial words are left alone', () => {
  const colors = { alice: '#ff0000' };
  const parts = atParts([{ t: 'text', s: '@Alice hi, @bob and @lurker! mail me@x.com' }, { t: 'emote', emote: {} }, { t: 'text', s: ' (@alice)' }], (l) => colors[l] || '', 'Lurker');
  assert.deepEqual(parts.map((p) => p.t), ['at', 'text', 'at', 'text', 'at', 'text', 'emote', 'text', 'at', 'text']);
  assert.deepEqual(parts[0], { t: 'at', name: '@Alice', login: 'alice', color: '#ff0000', me: false });
  assert.equal(parts[2].color, '');
  assert.equal(parts[4].me, true);
  assert.equal(parts[5].s, '! mail me@x.com');
  assert.equal(parts[7].s, ' (');
  assert.deepEqual(atParts([{ t: 'text', s: 'no at here' }], () => ''), [{ t: 'text', s: 'no at here' }]);
});

test('Hype Chat: its level (1–10) and how long it stays pinned', () => {
  assert.equal(paidLevel({ 'pinned-chat-paid-level': 'THREE' }), 3);
  assert.equal(paidLevel({ 'pinned-chat-paid-level': 'TEN' }), 10);
  assert.equal(paidLevel({}), 1);
  assert.equal(paidLevel({ 'pinned-chat-paid-level': 'ELEVEN' }), 1);
  assert.equal(pinMs(1), 30000);
  assert.equal(pinMs(5), 1800000);
  assert.equal(pinMs(10), 18000000);
  assert.equal(pinMs(99), 18000000);
});
