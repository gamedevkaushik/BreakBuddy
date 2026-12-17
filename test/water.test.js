'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler } = require('../src/scheduler');
const { normalize } = require('../src/settings');
const { addDay, normalizeDay, report } = require('../src/history');

// Wed 2026-12-02 09:00 local
const START = new Date(2026, 11, 2, 9, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);

/** Only water reminders, unless `over` turns something else on. */
function cfg(over = {}) {
  return normalize({
    workHours: { enabled: false },
    sitStand: { enabled: false },
    eyes: { enabled: false },
    longBreak: { enabled: false },
    workdayNudge: { enabled: false },
    meals: [],
    ...over,
  });
}

function run(s, fromMin, toMin, onReminder = () => {}) {
  const events = [];
  for (let m = fromMin; m <= toMin; m += 0.5) {
    for (const r of s.tick(at(m), 0).reminders) {
      events.push({ ...r, m });
      onReminder(r, m);
    }
  }
  return events;
}

test('water settings: defaults and limits', () => {
  assert.deepEqual(normalize(null).water, { enabled: true, everyMin: 60, goal: 8 });
  assert.deepEqual(normalize({ water: { enabled: false, everyMin: 5, goal: 99 } }).water, { enabled: false, everyMin: 15, goal: 20 });
  assert.deepEqual(normalize({ water: { everyMin: 'x', goal: 0 } }).water, { enabled: true, everyMin: 60, goal: 1 });
});

test('water: a reminder every interval with a "Drank a glass" button', () => {
  const s = new Scheduler(cfg(), START);
  const ev = run(s, 0, 190);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['60:water', '120:water', '180:water']);
  assert.equal(ev[0].doneLabel, 'Drank a glass');
  assert.equal(ev[0].sticky, false);
  assert.match(ev[0].lines[0], /goal is 8 glasses/);
  assert.equal(s.state.stats.shown.water, 3);
});

test('water: Done counts a glass and the next reminder is a full interval later', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 60, (r, m) => s.recordResponse(r, 'done', at(m)));
  assert.equal(s.state.stats.glasses, 1);
  assert.equal(s.state.stats.responses.water.done, 1);
  // Drinking from the tray at 90 moves the next reminder to 150.
  s.drankWater(at(90));
  const ev = run(s, 60.5, 160);
  assert.deepEqual(ev.map((e) => e.m), [150]);
  assert.match(ev[0].lines[0], /2 of 8 glasses/);
  // "Closed by itself" is not a glass.
  s.recordResponse(ev[0], 'auto', at(151));
  assert.equal(s.state.stats.glasses, 2);
  // A "Try one" sample never counts.
  assert.equal(s.recordResponse({ kind: 'water', test: true }, 'done', at(152)), false);
  assert.equal(s.state.stats.glasses, 2);
});

test('water: no more reminders once the goal is reached', () => {
  const s = new Scheduler(cfg({ water: { everyMin: 15, goal: 2 } }), START);
  const ev = run(s, 0, 120, (r, m) => s.recordResponse(r, 'done', at(m)));
  assert.deepEqual(ev.map((e) => e.m), [15, 30]);
  assert.match(ev[1].lines[1], /One more/);
  assert.equal(s.status(at(120))[0], 'Water: goal reached, 2 glasses');
});

test('water: a snoozed reminder that comes back counts as the latest one', () => {
  // Snoozed at 15, back at 30 and left unanswered: the next one is a full interval after it, not right behind it.
  const s = new Scheduler(cfg({ water: { everyMin: 15 } }), START);
  const ev = run(s, 0, 50, (r, m) => {
    if (m === 15) s.snooze(r, 15, at(m));
  });
  assert.deepEqual(ev.map((e) => `${e.m}:${e.snoozed ? 'snoozed' : 'new'}`), ['15:new', '30:snoozed', '45:new']);
  assert.equal(s.state.stats.shown.water, 2);
});

test('water waits instead of piling onto other reminders', () => {
  // Eye breaks every 20 min and water every 60: at 60 the eye break goes first, water 3 min later.
  const s = new Scheduler(cfg({ eyes: { enabled: true, everyMin: 20 } }), START);
  const ev = run(s, 0, 70).filter((e) => e.m >= 55);
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['60:eyes', '63:water']);
});

test('water: not in a movement break or just before a cycle reminder', () => {
  // Sit-stand: stand at 20, move at 28, sit at 30, stand at 50, move at 58, sit at 60. Water every 15 min.
  const s = new Scheduler(cfg({ sitStand: { enabled: true }, water: { everyMin: 15 } }), START);
  const ev = run(s, 0, 61);
  // Due at 15: fine. Due at 30: the move pop-up was at 28, so it waits until 31. Due at 46: fine (stand is at 50). Due at 61: 3 min after the move at 58.
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['15:water', '20:stand', '28:move', '31:water', '46:water', '50:stand', '58:move', '61:water']);
});

test('water: a long break or long time away restarts the water timer', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 50);
  assert.equal(s.tick(at(51), 11 * 60).mode, 'away'); // 11 min idle
  const ev = run(s, 52, 120);
  assert.deepEqual(ev.map((e) => e.m), [112]);
});

test('water: changing its settings restarts its timer; other changes do not', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 40);
  s.updateSettings(cfg({ eyes: { enabled: false } }), at(40));
  assert.deepEqual(run(s, 40.5, 61).map((e) => e.m), [60]);
  s.updateSettings(cfg({ water: { everyMin: 30 } }), at(70));
  assert.deepEqual(run(s, 70.5, 101).map((e) => e.m), [100]);
});

test('water: glasses survive a restart and go into the history', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 60, (r, m) => s.recordResponse(r, 'done', at(m)));
  s.drankWater(at(70));
  const back = Scheduler.restore(cfg(), JSON.parse(JSON.stringify(s.snapshot(at(71)))), at(72));
  assert.equal(back.state.stats.glasses, 2);
  assert.equal(back.state.lastWater.getTime(), at(70).getTime());
  const rec = back.dayRecord();
  assert.equal(rec.glasses, 2);
  assert.equal(normalizeDay(rec).shown.water, 1);
  assert.equal(normalizeDay(rec).responses.water.done, 1);
  // Two records for the same day add up; days before water existed read as 0.
  const days = addDay(addDay(addDay([], { date: '2026-12-01', activeMin: 300 }), rec), { ...rec, glasses: 3 });
  assert.equal(days.find((d) => d.date === '2026-12-02').glasses, 5);
  assert.equal(days.find((d) => d.date === '2026-12-01').glasses, 0);
  const r = report(days, 'week', 0, new Date(2026, 11, 2, 18));
  assert.equal(r.totals.glasses, 5);
  assert.equal(r.totals.avgGlasses, 2.5);
  assert.equal(r.rows.find((d) => d.date === '2026-12-02').glasses, 5);
  assert.deepEqual(
    r.groups.find((g) => g.id === 'water'),
    { id: 'water', label: 'Water', shown: 2, done: 2, snoozed: 0, kept: 0, skipped: 0, auto: 0, noAnswer: 0 },
  );
});

test('water: the tray status and a new day', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 10);
  assert.deepEqual(s.status(at(10)), ['Water in 50m']);
  s.drankWater(at(10));
  assert.deepEqual(s.water(), { glasses: 1, goal: 8 });
  run(s, 10.5, 24 * 60 + 5); // into the next day: totals start again
  assert.equal(s.state.stats.glasses, 0);
  assert.equal(new Scheduler(cfg({ water: { enabled: false } }), START).water(), null);
});
