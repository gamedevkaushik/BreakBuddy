'use strict';

// Snoozing for longer than a few minutes: what comes back is still right, and nothing comes twice.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler, EYES_TOO } = require('../src/scheduler');
const { normalize } = require('../src/settings');

const START = new Date(2026, 11, 2, 9, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);
const cfg = (over = {}) =>
  normalize({ workHours: { enabled: false }, longBreak: { enabled: false }, workdayNudge: { enabled: false }, meals: [], water: { enabled: false }, ...over });

function make(over) {
  const s = new Scheduler(cfg(over), START);
  s.asksOnScreen = () => true;
  return s;
}
function run(s, fromMin, toMin) {
  const events = [];
  for (let m = fromMin; m <= toMin; m += 0.5) for (const e of s.tick(at(m), 0).reminders) events.push({ ...e, m });
  return events;
}
function snooze(s, r, minutes, m) {
  s.recordResponse(r, 'snoozed', at(m));
  s.snooze(r, minutes, at(m));
}

test('a stand reminder snoozed for 30 min says how long you have really been sitting, and offers only what is left', () => {
  const s = make({ eyes: { enabled: false } });
  const [stand] = run(s, 0, 20);
  assert.equal(stand.keepGoing.minutes, 10);
  snooze(s, stand, 30, 20);
  const [back] = run(s, 20.5, 50);
  assert.deepEqual([back.m, back.kind, back.snoozed, back.lines[0]], [50, 'stand', true, "You've been sitting for 50m."]);
  assert.equal(back.lines.filter((l) => l.startsWith("You've been")).length, 1);
  assert.equal(back.keepGoing.minutes, 10); // 60 at most
  snooze(s, back, 30, 50);
  const [late] = run(s, 50.5, 80);
  assert.equal(late.lines[0], "You've been sitting for 1h 20m.");
  assert.equal(late.keepGoing, null);
});

test('an eye break snoozed for 30 min comes back alone, and the next one an interval later', () => {
  const s = make({ sitStand: { enabled: false } });
  const [eyes] = run(s, 0, 20);
  snooze(s, eyes, 30, 20);
  assert.equal(s.status(at(21))[0], 'Eye break in 29m');
  const ev = run(s, 20.5, 75);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['50:eyes', '70:eyes']);
});

test('a snoozed eye break goes when a cycle reminder includes one', () => {
  const s = make({ setup: 'sitOnly', eyes: { combine: false } });
  const [eyes] = run(s, 0, 20);
  snooze(s, eyes, 30, 20); // back at 50
  s.keepGoing(10, at(21)); // the move is at 40, when another eye break would be due
  const [move] = run(s, 21.5, 40);
  assert.ok(move.kind === 'move' && move.lines.includes(EYES_TOO));
  s.recordResponse(move, 'done', at(43));
  assert.deepEqual(run(s, 43.5, 55), []);
});

test('the snooze time and the screen for pop-ups are validated', () => {
  const r = (over) => normalize({ reminders: over }).reminders;
  assert.deepEqual([r({}).snoozeMin, r({}).screen], [5, 'active']);
  assert.equal(r({ snoozeMin: '15' }).snoozeMin, 15);
  assert.equal(r({ snoozeMin: 22 }).snoozeMin, 15);
  assert.equal(r({ snoozeMin: 'x' }).snoozeMin, 5);
  assert.deepEqual([r({ screen: 'main' }).screen, r({ screen: 'tv' }).screen], ['main', 'active']);
});
