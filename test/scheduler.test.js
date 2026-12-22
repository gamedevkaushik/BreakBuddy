'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler, EYES_TOO, isWorkingTime, shiftDayKey } = require('../src/scheduler');
const { normalize } = require('../src/settings');

// Wed 2026-12-02 15:00 local
const START = new Date(2026, 11, 2, 15, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);

function cfg(over = {}) {
  return normalize({
    workHours: { enabled: true, days: [1, 2, 3, 4, 5], start: '15:00', end: '00:30' },
    meals: [{ time: '19:00', label: 'Dinner' }],
    water: { enabled: false }, // tested on its own in water.test.js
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
  assert.equal(shiftDayKey(c, new Date(2026, 11, 2, 23, 0)), '2026-12-02');
  assert.equal(shiftDayKey(c, new Date(2026, 11, 3, 0, 15)), '2026-12-02');
  assert.equal(shiftDayKey(cfg({ workHours: { enabled: false } }), new Date(2026, 11, 3, 0, 15)), '2026-12-03');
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

// ---- keep going and posture correction

const noLong = (over = {}) => cfg({ longBreak: { enabled: false }, ...over });

test('kept sitting through the stand reminder: counts from the real start, short grace', () => {
  const s = new Scheduler(noLong(), START);
  run(s, 0, 25); // stand reminder at 20, user stays seated
  assert.equal(s.setPosture('sit', at(25)), true);
  assert.equal(s.posture(), 'sit');
  assert.equal(s.state.stats.stand, 0); // the stand that didn't happen is not counted
  assert.equal(Math.round(s.postureMinutes(at(25))), 25);
  const ev = run(s, 25.5, 31);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['30:stand']); // 25 + 5 min grace
  assert.equal(ev[0].lines[0], "You've been sitting for 30m.");
});

test('kept standing through the move reminder, even after the move ended', () => {
  const s = new Scheduler(noLong(), START);
  run(s, 0, 35); // stand 20, move 28, back to sit 30
  assert.equal(s.setPosture('stand', at(35)), true);
  assert.equal(s.state.stats.move, 0);
  assert.equal(Math.round(s.postureMinutes(at(35))), 15); // standing since 20
  const ev = run(s, 35.5, 41);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['40:move']);
});

test('switching early starts the new posture now', () => {
  const s = new Scheduler(noLong(), START);
  run(s, 0, 10);
  assert.equal(s.setPosture('stand', at(10)), true);
  assert.equal(s.state.stats.stand, 1);
  const ev = run(s, 10.5, 41);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['18:move', '40:stand']);
  assert.equal(s.setPosture('stand', at(41)), false); // the app already has you standing: nothing to do
});

test('keep sitting from the stand pop-up adds the offered minutes', () => {
  const s = new Scheduler(noLong(), START);
  const [stand] = run(s, 0, 20);
  assert.deepEqual(stand.keepGoing, { posture: 'sit', minutes: 10 });
  assert.equal(s.continueFrom(stand, at(20)), 10);
  assert.equal(s.posture(), 'sit');
  const ev = run(s, 20.5, 31);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['30:stand']);
});

test('keep standing from the move pop-up', () => {
  const s = new Scheduler(noLong(), START);
  const ev = run(s, 0, 28);
  const move = ev.find((e) => e.kind === 'move');
  assert.deepEqual(move.keepGoing, { posture: 'stand', minutes: 10 });
  assert.equal(s.continueFrom(move, at(28)), 10);
  assert.equal(s.posture(), 'stand');
  assert.deepEqual(run(s, 28.5, 39).map((e) => `${e.m}:${e.kind}`), ['38:move']);
});

test('keep going stops at the max sitting time', () => {
  const s = new Scheduler(noLong({ sitStand: { maxSitMin: 30 } }), START);
  const [first] = run(s, 0, 20);
  assert.equal(s.continueFrom(first, at(20)), 10);
  const [second] = run(s, 20.5, 30);
  assert.equal(second.kind, 'stand');
  assert.equal(second.keepGoing, null); // 30 min reached: no more "keep sitting"
  s.setPosture('sit', at(31));
  assert.equal(s.keepGoingRoom(at(31)), 0);
  assert.equal(s.keepGoing(10, at(31)), 0);
});

test('keep going from the tray adds to the current posture', () => {
  const s = new Scheduler(noLong(), START);
  run(s, 0, 22); // standing since 20, move due at 28
  assert.equal(s.keepGoingRoom(at(22)), 10);
  assert.equal(s.keepGoing(10, at(22)), 10);
  assert.equal(s.keepGoing(10, at(23)), 10); // max standing 45: up to 65
  assert.deepEqual(s.status(at(23)).slice(0, 1), ['Move in 25m']);
  // the eye break due at 40 is part of the move reminder at 48
  const ev = run(s, 23.5, 49);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['48:move']);
  assert.ok(ev[0].lines.includes(EYES_TOO));
});

test('correcting the posture drops a snoozed stand reminder', () => {
  const s = new Scheduler(noLong(), START);
  const [stand] = run(s, 0, 20);
  s.snooze(stand, 5, at(20));
  s.setPosture('sit', at(21));
  assert.equal(s.state.snoozed.length, 0);
});

test('limits are never shorter than the normal sit and stand time', () => {
  const n = normalize({ sitStand: { sitMin: 90, standMin: 30, maxSitMin: 20, maxStandMin: 10 } });
  assert.equal(n.sitStand.maxSitMin, 90);
  assert.equal(n.sitStand.maxStandMin, 30);
});

test('status after Resume, before the next tick, does not crash and shows the schedule', () => {
  // The tray passes the mode from its last tick; right after Resume that is still 'paused'.
  for (const pauseIt of [(s, at) => s.pause(new Date(at.getTime() + 30 * 60000), at), (s, at) => s.pauseForSession(at)]) {
    const s = new Scheduler(normalize({ workHours: { enabled: false } }), START);
    pauseIt(s, START);
    assert.equal(s.tick(START, 0).mode, 'paused');
    s.resume(START);
    let lines;
    assert.doesNotThrow(() => {
      lines = s.status(START, 'paused');
    });
    assert.ok(!lines.some((l) => l.startsWith('Paused')), JSON.stringify(lines));
  }
});
