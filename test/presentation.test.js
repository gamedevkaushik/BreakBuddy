'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { presentation, headsUpCard, TEST_MAX_SEC, HEADS_UP_SEC } = require('../src/presentation');
const { normalize } = require('../src/settings');

const cfg = (fullScreen = {}, reminders = {}) => normalize({ fullScreen, reminders });
const move = { kind: 'move', title: 'Move', lines: [], countdownSec: 120, keepGoing: { posture: 'stand', minutes: 10 } };
const stand = { kind: 'stand', title: 'Time to stand', lines: [], sticky: true };

test('full screen is off by default: reminders use the chosen style', () => {
  const n = normalize({});
  assert.equal(n.fullScreen.enabled, false);
  assert.deepEqual(presentation(move, n), { fullScreen: false, popup: true, notify: false, countdownSec: 120 });
  const both = presentation(move, cfg({}, { style: 'both' }));
  assert.equal(both.popup && both.notify, true);
});

test('only the chosen kinds go full screen, never the end-of-day nudge', () => {
  const c = cfg({ enabled: true }); // default kinds: movement cycle and long breaks
  assert.equal(presentation(move, c).fullScreen, true);
  assert.equal(presentation({ ...move, kind: 'rest' }, c).fullScreen, true);
  assert.equal(presentation({ kind: 'long', countdownSec: 600, lines: [] }, c).fullScreen, true);
  assert.equal(presentation({ kind: 'eyes', countdownSec: 20, lines: [] }, c).fullScreen, false);
  assert.equal(presentation({ kind: 'wrap', lines: [] }, cfg({ enabled: true, kinds: { meal: true, eyes: true } })).fullScreen, false);
});

test('cover mode: Done and Snooze follow their switches; Done always shows once the timer has nothing to wait for', () => {
  const open = presentation(move, cfg({ enabled: true }));
  assert.deepEqual([open.lock, open.showDone, open.showSnooze, open.showKeep, open.emergency], [false, true, true, true, false]);
  const wait = presentation(move, cfg({ enabled: true, showDone: false, showSnooze: false }));
  assert.deepEqual([wait.showDone, wait.showSnooze, wait.showKeep, wait.emergency], [false, false, false, true]);
  const noTimer = presentation(stand, cfg({ enabled: true, showDone: false }));
  assert.equal(noTimer.showDone, true); // nothing to wait for
  assert.equal(noTimer.emergency, false);
});

test('lock mode: no early exits while the timer runs, but always an emergency exit', () => {
  const p = presentation(move, cfg({ enabled: true, mode: 'lock', showDone: true, showSnooze: true }));
  assert.deepEqual([p.lock, p.showDone, p.showSnooze, p.showKeep, p.emergency], [true, false, false, false, true]);
  // A reminder without a timer can't lock: it just covers the screen with Done.
  const s = presentation(stand, cfg({ enabled: true, mode: 'lock' }));
  assert.deepEqual([s.lock, s.showDone], [false, true]);
});

test('"Try one" samples lock the screen for 15 s at most', () => {
  const c = cfg({ enabled: true, mode: 'lock' });
  assert.equal(presentation({ ...move, countdownSec: 600, test: true }, c).countdownSec, TEST_MAX_SEC);
  assert.equal(presentation({ ...move, countdownSec: 600 }, c).countdownSec, 600);
  // "Try full screen" works even before full screen is switched on
  const t = presentation({ ...move, test: true, forceFullScreen: true }, cfg());
  assert.equal(t.fullScreen, true);
});

test('full-screen settings are validated', () => {
  const n = normalize({ fullScreen: { enabled: 'yes', mode: 'forever', kinds: { eyes: true, bogus: true }, showDone: 0 } });
  assert.equal(n.fullScreen.enabled, false);
  assert.equal(n.fullScreen.mode, 'cover');
  assert.deepEqual(n.fullScreen.kinds, { cycle: true, eyes: true, long: true, meal: false });
  assert.equal(n.fullScreen.showDone, true);
});

test('a full-screen break is announced, unless switched off or a sample', () => {
  assert.equal(presentation(move, cfg({ enabled: true })).headsUpSec, HEADS_UP_SEC);
  assert.equal(presentation(move, cfg({ enabled: true, headsUp: false })).headsUpSec, 0);
  assert.equal(presentation({ ...move, test: true }, cfg({ enabled: true })).headsUpSec, 0);
  assert.equal(presentation(move, cfg()).headsUpSec, undefined); // a pop-up needs none
});

test('the announced break can be delayed; when there are no early exits, only once', () => {
  const choices = (fs, r) => headsUpCard(r, presentation(r, cfg({ enabled: true, ...fs })), 0).choices.map((c) => c.action);
  const again = { ...move, snoozed: true };
  assert.deepEqual(choices({}, again), ['start', 'snooze']);
  for (const strict of [{ mode: 'lock' }, { showSnooze: false }]) {
    assert.deepEqual(choices(strict, move), ['start', 'snooze']);
    assert.deepEqual(choices(strict, again), ['start']);
  }
  const card = headsUpCard(move, presentation(move, cfg({ enabled: true })), 123);
  assert.deepEqual([card.title, card.until, card.mini, card.sticky], ['Movement break', 123, true, true]);
});
