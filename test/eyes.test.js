'use strict';

// Eye breaks join the stand / move / rest reminder that comes soon after them, instead of a pop-up of their own.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler, EYES_TOO } = require('../src/scheduler');
const { normalize } = require('../src/settings');

const START = new Date(2026, 11, 2, 9, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);

/** Only the movement cycle and eye breaks. */
function cfg(setup, over = {}) {
  return normalize({
    setup,
    workHours: { enabled: false },
    longBreak: { enabled: false },
    workdayNudge: { enabled: false },
    meals: [],
    water: { enabled: false },
    ...over,
  });
}

function run(s, fromMin, toMin) {
  const events = [];
  for (let m = fromMin; m <= toMin; m += 0.5) {
    for (const e of s.tick(at(m), 0).reminders) events.push({ ...e, m });
  }
  return events;
}
const kinds = (ev) => ev.map((e) => `${e.m}:${e.kind}`);

for (const [setup, expected] of [
  ['sitOnly', ['30:move', '63:move']],
  ['standOnly', ['30:rest', '65:rest']],
  ['home', ['25:move', '53:move']],
  ['sitStand', ['20:stand', '28:move', '50:stand', '58:move']],
]) {
  test(`${setup}: with the default times no eye break needs its own pop-up`, () => {
    const s = new Scheduler(cfg(setup), START);
    const ev = run(s, 0, 66);
    assert.deepEqual(kinds(ev), expected);
    const withEyes = ev.filter((e) => e.lines.includes(EYES_TOO));
    assert.equal(withEyes.length, 2, 'both eye breaks are in there');
    assert.equal(s.state.stats.eyes, 2);
  });
}

test('the eye line comes before "then sit back down"', () => {
  const [move] = run(new Scheduler(cfg('sitOnly'), START), 0, 30);
  assert.deepEqual(move.lines.slice(1), [EYES_TOO, 'Then sit back down.']);
  const [rest] = run(new Scheduler(cfg('standOnly'), START), 0, 30);
  assert.equal(rest.lines.at(-1), EYES_TOO);
});

test('combine off: every 20 minutes since the eyes last rested, on its own unless the two all but coincide', () => {
  const s = new Scheduler(cfg('sitOnly', { eyes: { combine: false } }), START);
  assert.deepEqual(kinds(run(s, 0, 60)), ['20:eyes', '30:move', '53:eyes']); // the move ends at 33
  const home = new Scheduler(cfg('home', { eyes: { combine: false }, cycles: { home: { workMin: 23 } } }), START);
  assert.deepEqual(kinds(run(home, 0, 24)), ['23:move']);
});

test('an eye break waits for half its interval at most', () => {
  // Moving every 60 min: 20 is too far from 60, 40 is not (20 min away, but at most 10 is waited)
  const s = new Scheduler(cfg('sitOnly', { cycles: { sitOnly: { workMin: 60 } } }), START);
  const ev = run(s, 0, 61);
  assert.deepEqual(kinds(ev), ['20:eyes', '40:eyes', '60:move']);
  assert.ok(ev[2].lines.includes(EYES_TOO));
});

test('keep sitting puts the movement break off, not the eye break', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  assert.deepEqual(run(s, 0, 25), []); // due since 20, waiting for the move at 30
  assert.equal(s.keepGoing(10, at(25)), 10); // the move is at 40 now
  assert.deepEqual(kinds(run(s, 25.5, 40)), ['25.5:eyes', '40:move']);
});

test('an eye break that is already late does not wait again', () => {
  // "Time to stand" waits for its answer from 20 to 60, and the eye break with it.
  const s = new Scheduler(cfg('sitStand', { eyes: { everyMin: 25 } }), START);
  s.asksOnScreen = () => true;
  const [stand] = run(s, 0, 60);
  assert.equal(stand.lines.includes(EYES_TOO), false);
  s.recordResponse(stand, 'done', at(60)); // the move is 8 min away
  assert.deepEqual(kinds(run(s, 60.5, 61)), ['60.5:eyes']);
});

test('"I just moved" rested the eyes too', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  run(s, 0, 15);
  s.didMove(at(15));
  assert.deepEqual(kinds(run(s, 15.5, 45)), ['45:move']);
});

test('the tray says when the eye break really comes', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  run(s, 0, 22);
  assert.deepEqual(s.status(at(22)), ['Move in 8m', 'Eye break in 8m']); // not "0m" since 20
  const off = new Scheduler(cfg('sitOnly', { eyes: { combine: false } }), START);
  run(off, 0, 12);
  assert.deepEqual(off.status(at(12)), ['Move in 18m', 'Eye break in 8m']);
});

test('switching combine does not restart the eye timer; changing its time does', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  run(s, 0, 15);
  s.updateSettings(cfg('sitOnly', { eyes: { combine: false } }), at(15));
  assert.deepEqual(kinds(run(s, 15.5, 25)), ['20:eyes']);
  s.updateSettings(cfg('sitOnly', { eyes: { combine: false, everyMin: 5 } }), at(25));
  assert.equal(s.state.lastEye.getTime(), at(25).getTime());
});
