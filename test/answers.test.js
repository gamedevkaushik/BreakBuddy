'use strict';

// Reminders on screen wait for an answer: the next posture starts when you respond, not when a timer ends.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler, BREAK_MAX_MIN } = require('../src/scheduler');
const { normalize } = require('../src/settings');
const { addDay, report } = require('../src/history');

// Wed 2026-12-02 15:00 local
const START = new Date(2026, 11, 2, 15, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);

function cfg(over = {}) {
  return normalize({
    workHours: { enabled: false },
    eyes: { enabled: false },
    longBreak: { enabled: false },
    workdayNudge: { enabled: false },
    meals: [],
    water: { enabled: false },
    ...over,
  });
}

function make(over) {
  const s = new Scheduler(cfg(over), START);
  s.asksOnScreen = () => true;
  return s;
}

/** Tick every 15 s; what comes up goes on screen at once, as in main.js. */
function run(s, from, to, idle = () => 0) {
  const ev = [];
  for (let m = from; m <= to; m += 0.25) {
    for (const r of s.tick(at(m), idle(m)).reminders) {
      ev.push({ ...r, m });
      s.shown(r, at(m));
    }
  }
  return ev;
}
const kinds = (ev) => ev.map((e) => `${e.m}:${e.kind}`);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.3, `${msg || ''} ${a}, expected about ${b}`);
const LONG = { longBreak: { enabled: true, everyMin: 60, durationMin: 15 }, sitStand: { enabled: true, sitMin: 90, maxSitMin: 120 } };

for (const [name, idle] of [
  ['away from the computer', (m) => Math.max(0, (m - 60) * 60)],
  ['with the computer not idle (a video playing)', () => 0],
]) {
  test(`a 15 min break answered after 25 counts 25 min of break and no sitting, ${name}`, () => {
    const s = make(LONG);
    const [long] = run(s, 0, 60);
    assert.equal(long.kind, 'long');
    const { sitMin, activeMin } = s.state.stats;
    assert.deepEqual(kinds(run(s, 60.25, 85, idle)), [], 'nothing else comes up during the break');
    assert.equal(s.tick(at(85), idle(85)).mode, 'break');
    assert.deepEqual(s.status(at(85)), ['On a break for 25m: click Back when you return']);
    s.recordResponse(long, 'done', at(85));
    near(s.state.stats.breakMin, 25);
    assert.equal(s.state.stats.sitMin, sitMin);
    assert.equal(s.state.stats.activeMin, activeMin);
    assert.equal(s.state.stats.long, 1);
    assert.equal(s.state.stats.away, 0, 'one break, not two');
    assert.equal(s.postureMinutes(at(85)), 0, 'sitting starts at Done');
    run(s, 85.25, 90);
    near(s.state.stats.sitMin, sitMin + 5);
    assert.deepEqual(kinds(run(s, 90.25, 146)), ['145:long'], 'the next one is an hour after Done');
  });
}

test('the computer sleeping during a break is still the break', () => {
  const s = make(LONG);
  const [long] = run(s, 0, 60);
  s.tick(at(62), 0);
  assert.equal(s.tick(at(85), 0).mode, 'break'); // asleep for 23 minutes
  s.recordResponse(long, 'done', at(85));
  near(s.state.stats.breakMin, 25);
  near(s.state.stats.sitMin, 60);
});

test('a movement break lasts until Done, past its timer', () => {
  const s = make({ setup: 'sitOnly' });
  const [move] = run(s, 0, 30);
  assert.equal(move.kind, 'move');
  assert.equal(move.sticky, true, 'the pop-up stays');
  run(s, 30.25, 42);
  assert.equal(s.posture(), 'move');
  s.recordResponse(move, 'done', at(42));
  assert.equal(s.posture(), 'sit');
  near(s.state.stats.breakMin, 12);
  near(s.state.stats.sitMin, 30);
  assert.deepEqual(kinds(run(s, 42.25, 73)), ['72:move']);
});

test('"Time to stand" unanswered: still sitting; standing starts at Done', () => {
  const s = make();
  const [stand] = run(s, 0, 20);
  assert.equal(stand.kind, 'stand');
  assert.deepEqual(kinds(run(s, 20.25, 35)), [], 'asked once');
  assert.equal(s.posture(), 'sit');
  assert.equal(s.state.stats.stand, 0);
  assert.equal(s.status(at(35))[0], 'Time to stand: click Standing once you do');
  s.recordResponse(stand, 'done', at(35));
  assert.equal(s.posture(), 'stand');
  assert.equal(s.state.stats.stand, 1);
  near(s.state.stats.sitMin, 35);
  assert.deepEqual(kinds(run(s, 35.25, 44)), ['43:move']);
  near(s.state.stats.standMin, 8);
});

test('the tray answers for the pop-up: Standing, or still sitting', () => {
  const s = make();
  run(s, 0, 25);
  assert.equal(s.setPosture('stand', at(25)), true);
  assert.deepEqual([s.posture(), s.askedKind(), s.state.stats.stand], ['stand', null, 1]);
  const t = make();
  run(t, 0, 25);
  assert.equal(t.setPosture('sit', at(25)), true);
  assert.deepEqual([t.posture(), t.askedKind(), t.state.stats.stand], ['sit', null, 0]);
  const [again] = run(t, 25.25, 30);
  assert.equal(again.m, 30); // 5 min grace
  assert.equal(again.lines[0], "You've been sitting for 30m.");
});

test('"I didn\'t move" gives the time back to sitting', () => {
  const s = make({ setup: 'sitOnly' });
  run(s, 0, 34);
  assert.equal(s.undoablePosture(), 'sit');
  assert.equal(s.setPosture('sit', at(34)), true);
  assert.equal(s.state.stats.move, 0);
  assert.equal(s.state.stats.breakMin, 0);
  near(s.state.stats.sitMin, 34);
  near(s.postureMinutes(at(34)), 34);
});

test('snoozing: the posture before it goes on, and the reminder comes back once', () => {
  const s = make();
  const [stand] = run(s, 0, 20);
  s.recordResponse(stand, 'snoozed', at(21));
  s.snooze(stand, 5, at(21));
  assert.equal(s.status(at(21))[0], 'Stand in 5m');
  const ev = run(s, 21.25, 40);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}:${Boolean(e.snoozed)}`), ['26:stand:true']);
  assert.equal(s.posture(), 'sit');
  near(s.state.stats.sitMin, 40);
  // A long break snoozed while still at the desk: that minute was sitting.
  const t = make(LONG);
  const [long] = run(t, 0, 61);
  t.recordResponse(long, 'snoozed', at(61));
  t.snooze(long, 5, at(61));
  assert.deepEqual([t.state.stats.long, t.state.stats.breakMin], [0, 0]);
  near(t.state.stats.sitMin, 61);
  assert.deepEqual(kinds(run(t, 61.25, 70)), ['66:long']);
  t.recordResponse(long, 'done', at(76));
  assert.equal(t.state.stats.long, 1);
  near(t.state.stats.breakMin, 10);
});

test('keep going from the pop-up, also when answered late', () => {
  const s = make();
  const [stand] = run(s, 0, 20);
  s.recordResponse(stand, 'kept', at(22));
  assert.equal(s.continueFrom(stand, at(22)), 10);
  assert.deepEqual(kinds(run(s, 22.25, 33)), ['32:stand']);
  // Past the longest sitting time: not asked again at once, but after the grace period.
  const t = make({ sitStand: { maxSitMin: 25 } });
  const [late] = run(t, 0, 40);
  t.recordResponse(late, 'kept', at(40));
  assert.equal(t.continueFrom(late, at(40)), 0);
  assert.deepEqual(kinds(run(t, 40.25, 46)), ['45:stand']);
  // Keep standing from a movement break: the break didn't happen.
  const u = make();
  const [first] = run(u, 0, 20);
  u.recordResponse(first, 'done', at(20));
  const [move] = run(u, 20.25, 29);
  assert.deepEqual([move.kind, move.m], ['move', 28]);
  u.recordResponse(move, 'kept', at(29));
  assert.equal(u.continueFrom(move, at(29)), 10);
  assert.equal(u.posture(), 'stand');
  assert.deepEqual([u.state.stats.move, u.state.stats.breakMin], [0, 0]);
  near(u.state.stats.standMin, 9);
});

test('a long break due behind an unanswered stand reminder waits for that answer', () => {
  const s = make({ longBreak: { enabled: true, everyMin: 60, durationMin: 10 } });
  const [stand, ...more] = run(s, 0, 75);
  assert.equal(stand.m, 20);
  assert.deepEqual(more, []);
  near(s.state.stats.sitMin, 75);
  s.recordResponse({ kind: 'long' }, 'done', at(75)); // an answer to something else changes nothing
  assert.deepEqual([s.askedKind(), s.posture()], ['stand', 'sit']);
  s.recordResponse(stand, 'done', at(75));
  assert.equal(s.posture(), 'stand');
  assert.deepEqual(kinds(run(s, 75.25, 80)), ['75.25:long']);
});

test('walking away from an unanswered stand reminder: it is still there, and so is the sitting', () => {
  for (const asleep of [false, true]) {
    const s = make();
    const [stand] = run(s, 0, 22);
    if (asleep) s.tick(at(52), 0);
    else run(s, 22.25, 52, (m) => (m < 52 ? (m - 22) * 60 : 0));
    assert.deepEqual([s.askedKind(), s.posture()], ['stand', 'sit']);
    near(s.postureMinutes(at(52)), 22, 'sitting, without the time away');
    assert.ok(s.state.stats.sitMin < 27.5, s.state.stats.sitMin); // the first 5 idle minutes still count
    assert.deepEqual(kinds(run(s, 52.25, 60)), []);
    s.recordResponse(stand, 'done', at(60));
    assert.equal(s.posture(), 'stand');
  }
});

test('a break waiting behind another pop-up starts when it goes on screen', () => {
  const s = make(LONG);
  let long;
  for (let m = 0; m <= 70; m += 0.25) for (const r of s.tick(at(m), 0).reminders) long = r;
  assert.equal(s.onBreak(), false);
  near(s.state.stats.sitMin, 70);
  s.shown(long, at(70));
  run(s, 70.25, 80);
  s.recordResponse(long, 'done', at(80));
  near(s.state.stats.breakMin, 10);
  near(s.state.stats.sitMin, 70);
});

test('a meal lasts until Done', () => {
  const s = make({ meals: [{ time: '16:00', label: 'Tea' }], sitStand: { enabled: true, sitMin: 90, maxSitMin: 120 } });
  const [meal] = run(s, 0, 110);
  assert.deepEqual([meal.kind, meal.m], ['meal', 60]);
  s.recordResponse(meal, 'done', at(110));
  near(s.state.stats.breakMin, 50);
  assert.deepEqual(kinds(run(s, 110.25, 120)), []);
});

test('a pop-up that goes away without an answer never blocks reminders', () => {
  // A call clears the screen (no pop-ups in calls here): the stand reminder is asked again after it.
  const s = make({ calls: { askPosture: false } });
  run(s, 0, 22);
  s.setCall({ since: at(22) }, at(22));
  assert.equal(s.askedKind(), null);
  assert.deepEqual(run(s, 22.25, 40), []);
  s.setCall(null, at(40));
  const [again] = run(s, 40.25, 41);
  assert.deepEqual([again.kind, again.lines[0]], ['stand', 'You were in a call for 18m.']);
  // A call during a break ends the break.
  const t = make(LONG);
  run(t, 0, 70);
  t.setCall({ since: at(70) }, at(70));
  assert.equal(t.onBreak(), false);
  near(t.state.stats.breakMin, 10);
  // Pausing too.
  const u = make();
  run(u, 0, 22);
  u.pause(at(50), at(22));
  assert.equal(u.askedKind(), null);
  // "I just took a break" during one: the same break.
  const v = make(LONG);
  run(v, 0, 70);
  v.tookBreak(at(70));
  assert.deepEqual([v.onBreak(), v.state.stats.long, v.state.stats.away], [false, 1, 0]);
});

test('left open when you go home: capped, and the working day ends it', () => {
  const s = make(LONG);
  run(s, 0, 60 + BREAK_MAX_MIN + 60);
  assert.equal(s.onBreak(), true);
  assert.equal(Math.round(s.state.stats.breakMin), BREAK_MAX_MIN);
  const t = make({ ...LONG, workHours: { enabled: true, days: [1, 2, 3, 4, 5], start: '15:00', end: '16:30' } });
  run(t, 0, 95);
  assert.equal(t.onBreak(), false);
  near(t.state.stats.breakMin, 30);
  // Asleep overnight with the pop-up open: a new day, not one long break.
  const u = make(LONG);
  run(u, 0, 65);
  u.tick(at(18 * 60), 0);
  assert.equal(u.onBreak(), false);
  assert.equal(u.state.stats.breakMin, 0);
  assert.equal(u.state.closedDays.length, 1);
});

test('a restart: an unanswered reminder is asked again, a break ends', () => {
  const s = make();
  run(s, 0, 25);
  const snap = JSON.parse(JSON.stringify(s.snapshot(at(25))));
  const back = Scheduler.restore(cfg(), snap, at(26));
  back.asksOnScreen = () => true;
  assert.deepEqual(kinds(run(back, 26, 27)), ['26:stand']);
  const t = make(LONG);
  run(t, 0, 70);
  const after = Scheduler.restore(cfg(LONG), JSON.parse(JSON.stringify(t.snapshot(at(70)))), at(71));
  assert.equal(after.onBreak(), false);
  assert.equal(after.postureMinutes(at(71)), 0);
  near(after.state.stats.breakMin, 10);
});

test('notifications only: nothing to click, so the timers go on by themselves', () => {
  const s = new Scheduler(cfg({ setup: 'sitOnly' }), START);
  const ev = run(s, 0, 64);
  assert.deepEqual(kinds(ev), ['30:move', '63:move']);
  assert.equal(ev[0].sticky, false);
  assert.equal(s.state.stats.breakMin, 0);
});

test('"Try one" samples never start or end a break', () => {
  const s = make(LONG);
  s.shown({ kind: 'long', test: true }, at(1));
  assert.equal(s.onBreak(), false);
  run(s, 0, 65);
  s.recordResponse({ kind: 'long', test: true }, 'done', at(65));
  assert.equal(s.onBreak(), true);
});

test('break time goes into the history, next to the active time', () => {
  const s = make(LONG);
  const [long] = run(s, 0, 85);
  s.recordResponse(long, 'done', at(85));
  const r = report(addDay([], s.dayRecord()), 'week', 0, at(90));
  near(r.totals.breakMin, 25);
  near(r.totals.activeMin, 60);
  near(r.rows.find((d) => d.breakMin).breakMin, 25);
  // Days from before 0.4.1 have none.
  assert.equal(report(addDay([], { date: '2026-12-01', activeMin: 60 }), 'week', 0, at(0)).totals.breakMin, 0);
});
