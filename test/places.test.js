'use strict';

// Working in more than one place: the settings, and "Where are you working today?" at the start of the working day.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler } = require('../src/scheduler');
const { normalize, DEFAULTS } = require('../src/settings');

const day = (d, h, m = 0) => new Date(2026, 11, d, h, m, 0); // Wed 2 December 2026 and on
const plus = (t, min) => new Date(t.getTime() + min * 60000);
const HOURS = { enabled: true, days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' };
const off = { enabled: false };
const BASE = { workHours: HOURS, eyes: off, longBreak: off, workdayNudge: off, water: off, meals: [] };
const TWO = { setup: 'sitStand', places: ['sitStand', 'home'] };

function make(over, now, onScreen = true) {
  const s = new Scheduler(normalize({ ...BASE, ...over }), now);
  s.asksOnScreen = () => onScreen;
  return s;
}

/** Tick every 15 s for `min` minutes from `from`; returns [minute, kind] of what came up. */
function run(s, from, min, idle = 0) {
  const got = [];
  for (let m = 0; m <= min; m += 0.25) {
    const now = plus(from, m);
    for (const r of s.tick(now, typeof idle === 'function' ? idle(m) : idle).reminders) {
      s.shown(r, now);
      got.push([m, r.kind, r]);
    }
  }
  return got;
}
const kinds = (got) => got.map(([m, k]) => `${m}:${k}`);

/** A day at work that ended, so the next one starts at 9. */
function nextMorning(over = TWO, onScreen = true) {
  const s = make(over, day(2, 17), onScreen);
  run(s, day(2, 17), 5);
  s.tick(day(2, 18, 1), 0);
  return s;
}

test('settings: the place you are at is always one of your places', () => {
  assert.deepEqual([DEFAULTS.places, DEFAULTS.askPlace], [['sitStand'], true]);
  assert.deepEqual(normalize({ setup: 'home' }).places, ['home']); // settings from before there were places
  assert.deepEqual(normalize({ setup: 'home', places: ['sitOnly'] }).places, ['sitOnly', 'home']);
  assert.deepEqual(normalize({ setup: 'sitStand', places: ['home', 'moon', 'home', 7] }).places, ['sitStand', 'home']);
  assert.deepEqual(normalize({ places: 'home' }).places, ['sitStand']);
  assert.equal(normalize({ askPlace: false }).askPlace, false);
});

test('asked at the start of the working day, with the last place highlighted', () => {
  const s = nextMorning();
  const got = run(s, day(3, 9), 3);
  assert.deepEqual(kinds(got), ['0:place']);
  const [, , card] = got[0];
  assert.equal(card.title, 'Where are you working today?');
  assert.deepEqual(card.choices.map((c) => [c.label, c.place, c.primary]), [['Sit-stand desk', 'sitStand', true], ['Sofa or chair', 'home', false]]);
  assert.equal(s.status(day(3, 9, 3))[0], 'Where are you working today? See the small pop-up');
  assert.equal(s.trayState('active'), 'normal');
  assert.equal(s.state.stats.breakMin, 0);
  assert.ok(Math.abs(s.state.stats.sitMin - 3) <= 0.25, 'sitting counts meanwhile');
});

test('once a day: answered or not, it is not asked again until the next one', () => {
  for (const how of ['done', 'auto']) {
    const s = nextMorning();
    const [[, , card]] = run(s, day(3, 9), 1);
    s.recordResponse(card, how, day(3, 9, 1));
    assert.equal(s.askedKind(), null);
    assert.ok(!run(s, day(3, 9, 2), 15).some(([, k]) => k === 'place'), how);
    s.tick(day(3, 18, 1), 0);
    assert.deepEqual(kinds(run(s, day(4, 9), 1)), ['0:place'], how);
  }
});

test('another place: its cycle starts at the answer', () => {
  const s = nextMorning();
  const [[, , card]] = run(s, day(3, 9), 2);
  s.recordResponse(card, 'done', day(3, 9, 2));
  s.updateSettings(normalize({ ...BASE, ...TWO, setup: 'home' }), day(3, 9, 2));
  assert.deepEqual(kinds(run(s, day(3, 9, 2), 25)), ['25:move']);
});

test('not asked with one place, when switched off, or with notifications only', () => {
  for (const s of [nextMorning({ setup: 'home' }), nextMorning({ ...TWO, askPlace: false }), nextMorning(TWO, false)]) {
    assert.deepEqual(kinds(run(s, day(3, 9), 3)), []);
    assert.equal(s.askedKind(), null);
  }
});

test('not on the first day: the welcome just asked', () => {
  const s = make({ setup: 'sitStand' }, day(2, 10));
  run(s, day(2, 10), 2);
  s.updateSettings(normalize({ ...BASE, ...TWO }), day(2, 10, 2));
  assert.deepEqual(kinds(run(s, day(2, 10, 2), 10)), []);
});

test('it waits until they are at the computer', () => {
  const s = nextMorning();
  assert.deepEqual(kinds(run(s, day(3, 9), 40, 3000)), []);
  assert.deepEqual(kinds(run(s, day(3, 9, 40), 2)), ['0:place']);
});

test('it waits for a call or a pause, and comes back if one interrupts it', () => {
  const call = nextMorning();
  run(call, day(3, 9), 1);
  assert.equal(call.askedKind(), 'place');
  call.setCall({ app: 'Zoom' }, day(3, 9, 1));
  assert.deepEqual(kinds(run(call, day(3, 9, 1), 10)), []);
  call.setCall(null, day(3, 9, 11));
  assert.deepEqual(kinds(run(call, day(3, 9, 11), 1)), ['0:place']);

  const paused = nextMorning();
  run(paused, day(3, 9), 1);
  paused.pause(day(3, 9, 30), day(3, 9, 1));
  assert.deepEqual(kinds(run(paused, day(3, 9, 1), 28)), []);
  assert.deepEqual(kinds(run(paused, day(3, 9, 30), 1)), ['0:place']);
});

test('switching from the tray answers it, before or after it comes up', () => {
  const home = normalize({ ...BASE, ...TWO, setup: 'home' });
  const open = nextMorning();
  run(open, day(3, 9), 1);
  open.updateSettings(home, day(3, 9, 1));
  assert.equal(open.askedKind(), null);
  const waiting = nextMorning();
  run(waiting, day(3, 9), 10, 900); // away
  waiting.updateSettings(home, day(3, 9, 10));
  assert.ok(![...run(open, day(3, 9, 1), 5), ...run(waiting, day(3, 9, 10), 5)].some(([, k]) => k === 'place'));
});

test('unticking a place while it is open closes it', () => {
  const s = nextMorning();
  run(s, day(3, 9), 1);
  s.updateSettings(normalize({ ...BASE, setup: 'sitStand' }), day(3, 9, 1));
  assert.equal(s.askedKind(), null);
});

test('no fixed hours: never in the middle of work at midnight, but after the night', () => {
  const s = make({ ...TWO, workHours: off }, day(2, 23));
  const places = (got) => got.filter(([, k]) => k === 'place').map(([m]) => m);
  const answer = (from, min) => {
    const got = [];
    for (let m = 0; m <= min; m += 0.25) {
      for (const r of s.tick(plus(from, m), 0).reminders) {
        s.shown(r, plus(from, m));
        got.push([m, r.kind]);
        s.recordResponse(r, 'done', plus(from, m));
      }
    }
    return places(got);
  };
  assert.deepEqual(answer(day(2, 23), 120), []); // working past midnight
  assert.deepEqual(answer(day(3, 8), 5), [0]); // the computer slept
  assert.deepEqual(answer(day(3, 8, 6), 30), []);
});

test('a restart keeps it: still to be asked, on screen, or answered', () => {
  const settings = normalize({ ...BASE, ...TWO });
  const again = (s, now) => {
    const back = Scheduler.restore(settings, JSON.parse(JSON.stringify(s.snapshot(now))), now);
    back.asksOnScreen = () => true;
    return kinds(run(back, now, 2));
  };
  // Quit in the evening, started in the morning.
  const closed = make(TWO, day(2, 17));
  run(closed, day(2, 17), 5);
  const morning = Scheduler.restore(settings, JSON.parse(JSON.stringify(closed.snapshot(day(2, 17, 5)))), day(3, 9, 10));
  morning.asksOnScreen = () => true;
  assert.deepEqual(kinds(run(morning, day(3, 9, 10), 2)), ['0:place']);

  const open = nextMorning();
  const [[, , card]] = run(open, day(3, 9), 1);
  assert.deepEqual(again(open, day(3, 9, 1)), ['0:place']);
  open.recordResponse(card, 'done', day(3, 9, 1));
  assert.deepEqual(again(open, day(3, 9, 2)), []);
});

test('one at a time: everything else waits while it is open, and is not lost', () => {
  const all = {
    eyes: { enabled: true, everyMin: 20 },
    longBreak: { enabled: true, everyMin: 150 },
    water: { enabled: true, everyMin: 60, goal: 20 },
    meals: [{ time: '09:01', label: 'Breakfast' }],
  };
  const s = nextMorning({ ...TWO, ...all });
  const [[, , card]] = run(s, day(3, 9), 0);
  s.state.phaseDue = s.state.lastEye = s.state.lastLong = s.state.lastWater = day(3, 1);
  const { phase, phaseStart } = s.state;
  assert.deepEqual(kinds(run(s, day(3, 9, 0.25), 4.5)), []);
  assert.deepEqual([s.state.phase, s.state.phaseStart, s.askedKind()], [phase, phaseStart, 'place']);
  s.recordResponse(card, 'auto', day(3, 9, 5));
  assert.deepEqual(kinds(run(s, day(3, 9, 5), 1)), ['0:meal']);
});

test('it is not in the history', () => {
  const s = nextMorning();
  const [[, , card]] = run(s, day(3, 9), 2);
  s.recordResponse(card, 'done', day(3, 9, 2));
  run(s, day(3, 9, 2), 2);
  const rec = s.dayRecord();
  assert.ok(!('place' in rec.shown) && !('place' in rec.responses));
});
