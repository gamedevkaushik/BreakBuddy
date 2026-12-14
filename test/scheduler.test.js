'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler, isWorkingTime, shiftDayKey } = require('../src/scheduler');
const { normalize } = require('../src/settings');

// Wed 2026-12-02 15:00 local
const START = new Date(2026, 11, 2, 15, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);

function cfg(over = {}) {
  return normalize({
    workHours: { enabled: true, days: [1, 2, 3, 4, 5], start: '15:00', end: '00:30' },
    meals: [{ time: '19:00', label: 'Dinner' }],
    ...over,
  });
}

/** Simulate an active user from START for `minutes`, ticking every 30 s. */
function run(s, fromMin, toMin, idleFn = () => 0) {
  const events = [];
  for (let m = fromMin; m <= toMin; m += 0.5) {
    const r = s.tick(at(m), idleFn(m));
    for (const e of r.reminders) events.push({ ...e, m });
  }
  return events;
}

test('working hours: overnight shift', () => {
  const c = cfg();
  assert.equal(isWorkingTime(c, new Date(2026, 11, 2, 14, 59)), false);
  assert.equal(isWorkingTime(c, new Date(2026, 11, 2, 15, 0)), true);
  assert.equal(isWorkingTime(c, new Date(2026, 11, 2, 23, 59)), true);
  assert.equal(isWorkingTime(c, new Date(2026, 11, 3, 0, 15)), true); // Thu 00:15, shift from Wed
  assert.equal(isWorkingTime(c, new Date(2026, 11, 3, 0, 30)), false);
  // Sunday 00:15 belongs to Saturday, which is not a work day
  assert.equal(isWorkingTime(c, new Date(2026, 11, 6, 0, 15)), false);
  // Saturday 00:15 belongs to Friday shift
  assert.equal(isWorkingTime(c, new Date(2026, 11, 5, 0, 15)), true);
});

test('working hours: same-day and disabled', () => {
  const c = cfg({ workHours: { enabled: true, days: [3], start: '09:00', end: '18:00' } });
  assert.equal(isWorkingTime(c, new Date(2026, 11, 2, 9, 0)), true);
  assert.equal(isWorkingTime(c, new Date(2026, 11, 2, 18, 0)), false);
  assert.equal(isWorkingTime(c, new Date(2026, 11, 3, 10, 0)), false); // Thursday
  const off = cfg({ workHours: { enabled: false } });
  assert.equal(isWorkingTime(off, new Date(2026, 11, 6, 3, 0)), true);
});

test('sit-stand cycle: stand at 20, move at 28, repeats every 30', () => {
  const s = new Scheduler(cfg({ longBreak: { enabled: false } }), START);
  const ev = run(s, 0, 61);
  const kinds = ev.map((e) => `${e.m}:${e.kind}`);
  assert.deepEqual(kinds, ['20:stand', '28:move', '50:stand', '58:move']);
  // eye break folded into the stand reminder
  assert.ok(ev[0].lines.some((l) => l.startsWith('Eyes too')));
  assert.equal(ev[1].countdownSec, 120);
});

test('eye breaks alone every 20 min when sit-stand is off', () => {
  const s = new Scheduler(cfg({ sitStand: { enabled: false }, longBreak: { enabled: false } }), START);
  const ev = run(s, 0, 61);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['20:eyes', '40:eyes', '60:eyes']);
  assert.equal(ev[0].countdownSec, 20);
});

test('long break resets everything', () => {
  const s = new Scheduler(cfg({ longBreak: { enabled: true, everyMin: 60, durationMin: 10 } }), START);
  const ev = run(s, 0, 61);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['20:stand', '28:move', '50:stand', '58:move', '60:long']);
  const next = run(s, 61.5, 81);
  assert.deepEqual(next.map((e) => `${e.m}:${e.kind}`), ['80:stand']);
});

test('being away resets the timers and counts as a break', () => {
  const s = new Scheduler(cfg({ longBreak: { enabled: false } }), START);
  // idle from minute 10 to 18 (8 min)
  const ev = run(s, 0, 40, (m) => (m >= 10 && m < 18 ? (m - 10) * 60 : 0));
  // returns at 18 -> stand due at 38
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['38:stand']);
  assert.equal(s.state.stats.away, 1);
});

test('sleep gap resets timers', () => {
  const s = new Scheduler(cfg({ longBreak: { enabled: true, everyMin: 60, durationMin: 10 } }), START);
  run(s, 0, 15);
  s.tick(at(45)); // 30 min gap
  const ev = run(s, 45.5, 66);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['65:stand']);
});

test('meal reminder once per shift, inside its 30 min window', () => {
  const s = new Scheduler(cfg({ sitStand: { enabled: false }, eyes: { enabled: false }, longBreak: { enabled: false } }), START);
  const ev = run(s, 0, 300); // 15:00 -> 20:00
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['240:meal']);
});

test('nothing outside working hours, new shift resets stats', () => {
  const s = new Scheduler(cfg(), new Date(2026, 11, 2, 13, 0));
  const before = [];
  const t0 = new Date(2026, 11, 2, 13, 0).getTime();
  for (let m = 0; m <= 121; m += 0.5) {
    const r = s.tick(new Date(t0 + m * 60000));
    before.push(...r.reminders);
    if (m < 120) assert.equal(r.mode, 'off-hours');
    else assert.equal(r.mode, 'active');
  }
  assert.equal(before.length, 0);
  assert.equal(s.state.shiftId, 1);
});

test('pause and resume', () => {
  const s = new Scheduler(cfg({ longBreak: { enabled: false } }), START);
  s.pause(at(30), at(0));
  const ev = run(s, 0, 49);
  assert.equal(ev.length, 0);
  const ev2 = run(s, 49.5, 51);
  assert.deepEqual(ev2.map((e) => `${e.m}:${e.kind}`), ['50:stand']); // resumed at 30
});

test('pause for session ends at off-hours', () => {
  const s = new Scheduler(cfg(), new Date(2026, 11, 2, 23, 0));
  s.pauseForSession(new Date(2026, 11, 2, 23, 0));
  assert.equal(s.tick(new Date(2026, 11, 2, 23, 30)).mode, 'paused');
  assert.equal(s.tick(new Date(2026, 11, 3, 0, 31)).mode, 'off-hours');
  assert.equal(s.isPaused(), false);
});

test('snooze brings the reminder back', () => {
  const s = new Scheduler(cfg({ longBreak: { enabled: false } }), START);
  const ev = run(s, 0, 20);
  s.snooze(ev[0], 5, at(20));
  const again = run(s, 20.5, 26);
  assert.deepEqual(again.map((e) => `${e.m}:${e.kind}:${Boolean(e.snoozed)}`), ['25:stand:true']);
});

test('workday nudge after N active hours', () => {
  const s = new Scheduler(
    cfg({ workdayNudge: { enabled: true, hours: 2 }, sitStand: { enabled: false }, eyes: { enabled: false }, longBreak: { enabled: false }, meals: [] }),
    START,
  );
  const ev = run(s, 0, 130);
  assert.deepEqual(ev.map((e) => e.kind), ['wrap']);
  assert.ok(ev[0].m >= 120 && ev[0].m <= 121);
});

test('status lines', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 5);
  assert.deepEqual(s.status(at(5)), ['Stand in 15m', 'Eye break in 15m', 'Long break in 2h 25m']);
});

test('changing an unrelated setting keeps the timers running', () => {
  const s = new Scheduler(cfg({ longBreak: { enabled: false } }), START);
  run(s, 0, 15);
  s.updateSettings(cfg({ longBreak: { enabled: false }, reminders: { style: 'both', sound: false } }), at(15));
  const ev = run(s, 15.5, 21);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['20:stand']);
});

test('changing the sit-stand timing restarts only that cycle', () => {
  const s = new Scheduler(cfg({ longBreak: { enabled: false }, eyes: { enabled: false } }), START);
  run(s, 0, 15);
  s.updateSettings(cfg({ longBreak: { enabled: false }, eyes: { enabled: false }, sitStand: { enabled: true, sitMin: 25, standMin: 8, moveMin: 2 } }), at(15));
  const ev = run(s, 15.5, 41);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['40:stand']);
});

test('shift day key: overnight tail belongs to the start day', () => {
  const c = cfg();
  assert.equal(shiftDayKey(c, new Date(2026, 11, 2, 23, 0)), '2026-12-2');
  assert.equal(shiftDayKey(c, new Date(2026, 11, 3, 0, 15)), '2026-12-2');
  assert.equal(shiftDayKey(cfg({ workHours: { enabled: false } }), new Date(2026, 11, 3, 0, 15)), '2026-12-3');
});

test('overnight shift stays one session across midnight', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 569); // 15:00 -> 00:29
  assert.equal(s.state.shiftId, 0);
});

function onlyMeals(over) {
  return cfg({ sitStand: { enabled: false }, eyes: { enabled: false }, longBreak: { enabled: false }, workdayNudge: { enabled: false }, ...over });
}

test('meals repeat every day when working hours are off', () => {
  const s = new Scheduler(onlyMeals({ workHours: { enabled: false } }), START);
  const ev = run(s, 0, 1440 + 300); // to 20:00 next day
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['240:meal', '1680:meal']);
  assert.equal(s.state.shiftId, 1);
  assert.equal(s.state.stats.meal, 1); // totals restarted at midnight
});

test('meals repeat every day for all-day working hours on consecutive days', () => {
  const s = new Scheduler(onlyMeals({ workHours: { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:00' } }), START);
  const ev = run(s, 0, 1440 + 300);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['240:meal', '1680:meal']);
});
