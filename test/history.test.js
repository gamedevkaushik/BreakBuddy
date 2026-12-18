'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Scheduler } = require('../src/scheduler');
const { normalize } = require('../src/settings');
const { addDay, prune, normalizeDay, HistoryStore, TodayStore } = require('../src/history');

// Wed 2026-12-02 09:00 local, working hours 09:00-18:00
const START = new Date(2026, 11, 2, 9, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);
const cfg = (over = {}) => normalize({ workHours: { enabled: true, days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' }, meals: [], ...over });

function run(s, fromMin, toMin) {
  const events = [];
  for (let m = fromMin; m <= toMin; m += 0.5) for (const e of s.tick(at(m), 0).reminders) events.push({ ...e, m });
  return events;
}

/** Save and load as the app does, through JSON. */
const roundTrip = (s, now) => JSON.parse(JSON.stringify(s.snapshot(now)));

test('addDay: merges the same date, keeps dates sorted, ignores junk', () => {
  let days = [];
  days = addDay(days, { date: '2026-12-03', activeMin: 60, stand: 2, responses: { stand: { done: 1 } } });
  days = addDay(days, { date: '2026-12-01', activeMin: 30 });
  days = addDay(days, { date: '2026-12-03', activeMin: 15.25, stand: 1, responses: { stand: { done: 2, snoozed: 1 } } });
  days = addDay(days, { date: 'yesterday', activeMin: 5 });
  days = addDay(days, null);
  assert.deepEqual(days.map((d) => d.date), ['2026-12-01', '2026-12-03']);
  assert.equal(days[1].activeMin, 75.3);
  assert.equal(days[1].stand, 3);
  assert.deepEqual(days[1].responses.stand, { done: 3, snoozed: 1, kept: 0, skipped: 0, auto: 0 });
  assert.equal(normalizeDay({ date: '2026-12-01', activeMin: -5, move: 'lots' }).activeMin, 0);
});

test('prune: keeps the last keepDays days', () => {
  const days = ['2025-12-01', '2025-12-02', '2026-06-01', '2026-12-01'].map((date) => normalizeDay({ date }));
  const kept = prune(days, 365, new Date(2026, 11, 2));
  assert.deepEqual(kept.map((d) => d.date), ['2026-06-01', '2026-12-01']);
});

test('HistoryStore and TodayStore: save, load, clear', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-history-'));
  const h = new HistoryStore(dir);
  assert.deepEqual(h.load(), []); // no file yet
  h.add([{ date: '2026-12-01', activeMin: 100 }, { date: '2026-12-02', activeMin: 50 }], 365, new Date(2026, 11, 3));
  const again = new HistoryStore(dir);
  assert.deepEqual(again.load().map((d) => d.activeMin), [100, 50]);
  again.clear();
  assert.deepEqual(new HistoryStore(dir).load(), []);
  fs.writeFileSync(h.file, '{ not json');
  assert.deepEqual(new HistoryStore(dir).load(), []); // a damaged file starts again, it doesn't crash
  const t = new TodayStore(dir);
  assert.equal(t.load(), null);
  t.save({ version: 1, x: 2 });
  assert.deepEqual(t.load(), { version: 1, x: 2 });
});

test('responses: counted per kind, "Try one" samples and unknown outcomes ignored', () => {
  const s = new Scheduler(cfg(), START);
  assert.equal(s.recordResponse({ kind: 'stand' }, 'done'), true);
  s.recordResponse({ kind: 'stand' }, 'kept');
  s.recordResponse({ kind: 'move' }, 'auto');
  s.recordResponse({ kind: 'long' }, 'skipped');
  assert.equal(s.recordResponse({ kind: 'stand', test: true }, 'done'), false);
  assert.equal(s.recordResponse({ kind: 'stand' }, 'ignored'), false);
  assert.equal(s.recordResponse({ kind: 'nope' }, 'done'), false);
  const r = s.state.stats.responses;
  assert.deepEqual([r.stand.done, r.stand.kept, r.move.auto, r.long.skipped], [1, 1, 1, 1]);
});

test('a finished day becomes one history record with sitting and standing time', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 120);
  s.recordResponse({ kind: 'stand' }, 'done');
  assert.deepEqual(s.takeClosedDays(), []); // still today
  s.tick(new Date(2026, 11, 3, 9, 0), 0); // next morning, after off-hours
  const [day, ...rest] = s.takeClosedDays();
  assert.equal(rest.length, 0);
  assert.equal(day.date, '2026-12-02');
  assert.equal(day.setup, 'sitStand');
  assert.ok(Math.abs(day.activeMin - 120) < 1, String(day.activeMin));
  assert.ok(day.sitMin > 70 && day.standMin > 20, `${day.sitMin} / ${day.standMin}`);
  assert.ok(day.sitMin + day.standMin <= day.activeMin);
  assert.ok(day.stand >= 3);
  assert.equal(day.responses.stand.done, 1);
  assert.equal(s.state.stats.activeMin, 0); // the new day starts from zero
  assert.deepEqual(s.takeClosedDays(), []);
});

test('restore after a short restart (an update): the day and the timers carry on', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 15); // sitting, stand reminder due at 20
  s.recordResponse({ kind: 'eyes' }, 'auto');
  const snap = roundTrip(s, at(15));
  const r = Scheduler.restore(cfg(), snap, at(16));
  assert.equal(r.state.phase, 'sit');
  assert.equal(r.state.phaseDue.getTime(), s.state.phaseDue.getTime());
  assert.equal(r.state.stats.responses.eyes.auto, 1);
  const before = r.state.stats.activeMin;
  const ev = run(r, 16, 21);
  assert.ok(r.state.stats.activeMin > before);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['20:stand']); // on time, as if never restarted
  assert.equal(r.state.stats.away, 0);
});

test('restore after a long gap: totals kept, timers restart, counted as time away', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 15);
  const r = Scheduler.restore(cfg(), roundTrip(s, at(15)), at(45));
  const active = r.state.stats.activeMin;
  r.tick(at(45), 0);
  assert.ok(Math.abs(r.state.stats.activeMin - active) < 0.01); // the gap isn't active time
  assert.equal(r.state.stats.away, 1);
  assert.equal(r.state.phaseStart.getTime(), at(45).getTime()); // sitting counts from now
});

test('restore on a new day: yesterday goes into the history', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 60);
  const r = Scheduler.restore(cfg(), roundTrip(s, at(60)), new Date(2026, 11, 3, 9, 30));
  r.tick(new Date(2026, 11, 3, 9, 30), 0);
  const days = r.takeClosedDays();
  assert.deepEqual(days.map((d) => d.date), ['2026-12-02']);
  assert.ok(Math.abs(days[0].activeMin - 60) < 1);
});

test('restore keeps a pause, snoozed reminders and meals already shown', () => {
  const s = new Scheduler(cfg({ meals: [{ time: '09:10', label: 'Tea' }] }), START);
  run(s, 0, 12);
  assert.ok(s.state.mealsShown.has('09:10'));
  s.snooze({ kind: 'stand', title: 'Time to stand', lines: [] }, 5, at(12));
  s.pause(at(40), at(12));
  const r = Scheduler.restore(cfg({ meals: [{ time: '09:10', label: 'Tea' }] }), roundTrip(s, at(12)), at(13));
  assert.equal(r.isPaused(), true);
  assert.equal(r.state.pausedUntil.getTime(), at(40).getTime());
  assert.equal(r.state.snoozed.length, 0); // pausing drops snoozes, as before
  assert.ok(r.state.mealsShown.has('09:10'));
});

test('restore: junk, other versions and a changed setup are handled', () => {
  for (const junk of [null, 'x', { version: 2, state: {} }, { version: 1 }, { version: 1, state: { phase: 'fly', stats: 'x' } }]) {
    const r = Scheduler.restore(cfg(), junk, START);
    assert.equal(r.state.phase, 'sit');
    assert.equal(r.state.stats.activeMin, 0);
  }
  const s = new Scheduler(cfg(), START);
  run(s, 0, 22); // standing
  assert.equal(s.state.phase, 'stand');
  const r = Scheduler.restore(cfg({ setup: 'sitOnly' }), roundTrip(s, at(22)), at(23));
  assert.equal(r.state.phase, 'sit'); // a sitting desk has no standing phase
});

test('clearToday: totals start again, timers untouched', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 30);
  const due = s.state.phaseDue.getTime();
  s.clearToday();
  assert.equal(s.state.stats.activeMin, 0);
  assert.equal(s.state.phaseDue.getTime(), due);
});

// ------------------------------------------------------------------ reports

const { period, report } = require('../src/history');

test('shown: counts what goes on screen, not snoozed reminders coming back', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 21); // the first stand reminder at 20
  assert.equal(s.state.stats.shown.stand, 1);
  const [standUp] = run(s, 21, 21);
  assert.equal(standUp, undefined);
  s.snooze({ kind: 'stand', title: 'Time to stand', lines: [] }, 5, at(21));
  const back = run(s, 21.5, 27).filter((e) => e.snoozed);
  assert.equal(back.length, 1);
  assert.equal(s.state.stats.shown.stand, 1);
  const r = Scheduler.restore(cfg(), roundTrip(s, at(27)), at(27.5));
  assert.equal(r.state.stats.shown.stand, 1);
});

test('period: weeks run Monday to Sunday, months are calendar months', () => {
  const wed = new Date(2026, 11, 2, 15); // Wed 2 Dec 2026
  const w = period('week', 0, wed);
  assert.equal(w.from, '2026-11-30');
  assert.equal(w.to, '2026-12-06');
  assert.equal(w.dates.length, 7);
  assert.equal(w.label, 'This week, Nov 30 – Dec 6');
  assert.equal(period('week', -1, wed).label, 'Last week, Nov 23 – 29');
  assert.equal(period('week', 0, new Date(2026, 11, 6, 23)).from, '2026-11-30'); // Sunday is the last day
  const m = period('month', 0, wed);
  assert.deepEqual([m.from, m.to, m.dates.length, m.label], ['2026-12-01', '2026-12-31', 31, 'December 2026']);
  assert.deepEqual([period('month', -10, wed).from, period('month', -10, wed).to], ['2026-02-01', '2026-02-28']);
  assert.equal(period('month', -12, wed).label, 'December 2025');
});

test('report: per-day rows, totals and what happened to each kind of reminder', () => {
  const days = [
    { date: '2026-11-20', activeMin: 100 }, // an earlier week
    {
      date: '2026-11-30',
      activeMin: 400,
      sitMin: 250,
      standMin: 100,
      away: 3,
      shown: { stand: 10, move: 6, eyes: 8, long: 2 },
      responses: { stand: { done: 6, kept: 2, snoozed: 1 }, move: { auto: 4, done: 1 }, eyes: { auto: 5 }, long: { done: 1, skipped: 1 } },
    },
    { date: '2026-12-01', activeMin: 200, sitMin: 300, standMin: 50, shown: { rest: 2 }, responses: { rest: { done: 2 } } },
  ].map((d) => normalizeDay(d));
  const r = report(days, 'week', 0, new Date(2026, 11, 2, 15));
  assert.equal(r.rows.length, 7);
  assert.deepEqual(r.rows[0], { date: '2026-11-30', future: false, activeMin: 400, sitMin: 250, standMin: 100, otherMin: 50, callOwnMin: 0, callSitMin: 0, callStandMin: 0, glasses: 0, callMin: 0, calls: 0, breakMin: 0 });
  assert.deepEqual(r.rows[1], { date: '2026-12-01', future: false, activeMin: 200, sitMin: 200, standMin: 0, otherMin: 0, callOwnMin: 0, callSitMin: 0, callStandMin: 0, glasses: 0, callMin: 0, calls: 0, breakMin: 0 }); // never more than active
  assert.equal(r.rows[2].activeMin, 0); // today, nothing yet
  assert.equal(r.rows[3].future, true);
  assert.equal(r.totals.activeMin, 600);
  assert.equal(r.totals.daysActive, 2);
  assert.equal(r.totals.avgActiveMin, 300);
  assert.equal(r.totals.away, 3);
  const g = Object.fromEntries(r.groups.map((x) => [x.id, x]));
  assert.deepEqual([g.stand.shown, g.stand.done, g.stand.kept, g.stand.snoozed, g.stand.noAnswer], [10, 6, 2, 1, 2]);
  assert.deepEqual([g.move.shown, g.move.auto, g.move.done, g.move.noAnswer], [8, 4, 3, 1]); // move + rest
  assert.equal(g.eyes.noAnswer, 3);
  assert.deepEqual([g.long.done, g.long.skipped, g.long.noAnswer], [1, 1, 0]);
  assert.deepEqual([r.totals.breaksShown, r.totals.breaksDone], [10, 4]);
  assert.equal(r.hasEarlier, true);
  assert.equal(r.hasLater, false);
  const empty = report([], 'month', -1, new Date(2026, 11, 2));
  assert.deepEqual([empty.totals.activeMin, empty.totals.avgActiveMin, empty.hasEarlier, empty.hasLater], [0, 0, false, true]);
});
