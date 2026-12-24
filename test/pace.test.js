'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PACES, paceOf, applyPace } = require('../src/pace');
const { DEFAULTS, SETUPS, normalize } = require('../src/settings');
const { Scheduler } = require('../src/scheduler');

/** Reminders in a 9 to 18 day at the computer, each answered when its timer ends. */
function remindersInADay(settings) {
  const start = new Date(2026, 11, 2, 9, 0, 0);
  const s = new Scheduler(settings, start);
  s.asksOnScreen = () => true;
  let open = null;
  let count = 0;
  for (let sec = 0; sec < 9 * 3600; sec += 15) {
    const now = new Date(start.getTime() + sec * 1000);
    if (open && sec >= open.until) {
      s.recordResponse(open.r, 'done', now, open.r.back); // the highlighted button
      open = null;
    }
    for (const r of s.tick(now, 0).reminders) {
      s.shown(r, now);
      count += 1;
      open = { r, until: sec + (r.kind === 'meal' ? 1800 : r.countdownSec || 15) };
    }
  }
  return count;
}

test('balanced is the defaults: nobody\'s times change by updating', () => {
  assert.equal(paceOf(normalize(null)), 'balanced');
  assert.deepEqual(applyPace(normalize(null), 'balanced'), normalize(null));
  assert.equal(PACES.balanced['sitStand.sitMin'], DEFAULTS.sitStand.sitMin);
});

test('every choice sets the same times, all within the limits of Settings', () => {
  const paths = Object.keys(PACES.balanced).sort();
  for (const [name, times] of Object.entries(PACES)) {
    assert.deepEqual(Object.keys(times).sort(), paths, name);
    const applied = applyPace(normalize(null), name);
    assert.deepEqual(normalize(applied), applied, `${name} is not clamped`);
  }
});

for (const setup of SETUPS) {
  test(`${setup}: the choice shows as picked, and gentle interrupts less than balanced, frequent more`, () => {
    const day = {};
    for (const pace of ['gentle', 'balanced', 'frequent']) {
      const s = applyPace(normalize({ setup }), pace);
      assert.equal(paceOf(s), pace);
      day[pace] = remindersInADay(s);
    }
    assert.ok(day.gentle * 1.25 < day.balanced && day.balanced * 1.1 < day.frequent, JSON.stringify(day));
  });
}

test('changing a time makes it your own; times of something switched off do not count', () => {
  assert.equal(paceOf(normalize({ sitStand: { sitMin: 21 } })), 'custom');
  assert.equal(paceOf(normalize({ water: { everyMin: 50 } })), 'custom');
  assert.equal(paceOf(normalize({ water: { enabled: false, everyMin: 50 } })), 'balanced');
  assert.equal(paceOf(normalize({ setup: 'home', sitStand: { sitMin: 21 } })), 'balanced'); // another setup's time
  assert.equal(paceOf(normalize({ water: { goal: 5 }, longBreak: { durationMin: 15 } })), 'balanced'); // not a pace
});

test('the choice shows as picked with everything switched off too', () => {
  const off = normalize({ sitStand: { enabled: false }, longBreak: { enabled: false }, water: { enabled: false } });
  for (const pace of Object.keys(PACES)) assert.equal(paceOf(applyPace(off, pace)), pace);
  for (const eyes of [true, false]) assert.equal(paceOf({ ...off, eyes: { ...off.eyes, enabled: eyes } }), 'balanced');
});

test('a choice changes only the times: switches, limits and goals stay', () => {
  const mine = normalize({ eyes: { enabled: false }, water: { goal: 5 }, longBreak: { durationMin: 15 }, sitStand: { maxSitMin: 90 } });
  const next = applyPace(mine, 'gentle');
  assert.equal(next.eyes.enabled, false);
  assert.equal(next.water.goal, 5);
  assert.equal(next.longBreak.durationMin, 15);
  assert.equal(next.sitStand.maxSitMin, 90);
  assert.equal(mine.sitStand.sitMin, 20, 'the settings passed in are left alone');
});

test('it goes with you to other setups, but not over times you set yourself there', () => {
  const mine = normalize({ setup: 'sitStand', cycles: { home: { workMin: 33 } } });
  const next = applyPace(mine, 'gentle');
  assert.equal(paceOf({ ...next, setup: 'sitOnly' }), 'gentle');
  assert.equal(next.cycles.home.workMin, 33);
  assert.equal(paceOf({ ...next, setup: 'home' }), 'custom');
  // Picked while at home, it does replace them.
  assert.equal(applyPace({ ...mine, setup: 'home' }, 'gentle').cycles.home.workMin, 35);
});

test('an unknown choice changes nothing', () => {
  for (const bad of ['custom', 'constructor', undefined]) assert.deepEqual(applyPace(normalize(null), bad), normalize(null));
});
