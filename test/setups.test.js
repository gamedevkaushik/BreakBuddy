'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler } = require('../src/scheduler');
const { normalize, SETUPS } = require('../src/settings');
const { MOVES, TIPS, movesFor, tipsFor } = require('../src/content');

// Wed 2026-12-02 15:00 local
const START = new Date(2026, 11, 2, 15, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);

/** Only the movement cycle: no eye, long or meal reminders in the way. */
function cfg(setup, over = {}) {
  return normalize({
    setup,
    workHours: { enabled: false },
    eyes: { enabled: false },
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

test('sitting desk: move for 3 min every 30 min of sitting', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  assert.equal(s.posture(), 'sit');
  const ev = run(s, 0, 64);
  assert.deepEqual(kinds(ev), ['30:move', '63:move']);
  assert.equal(ev[0].title, 'Stand up and move: 3 min');
  assert.equal(ev[0].countdownSec, 180);
  assert.ok(movesFor('sitOnly').includes(ev[0].lines[0]));
  assert.equal(ev[0].lines.at(-1), 'Then sit back down.');
  assert.equal(s.state.stats.stand, 0);
  assert.equal(s.state.stats.move, 2);
});

test('standing desk: rest your legs for 5 min every 30 min of standing', () => {
  const s = new Scheduler(cfg('standOnly'), START);
  assert.equal(s.posture(), 'stand');
  const ev = run(s, 0, 66);
  assert.deepEqual(kinds(ev), ['30:rest', '65:rest']);
  assert.equal(ev[0].title, 'Rest your legs: 5 min');
  assert.match(ev[0].lines[0], /take the weight off your feet/);
  assert.ok(movesFor('standOnly').includes(ev[0].lines[1]));
  assert.deepEqual(ev[0].keepGoing, { posture: 'stand', minutes: 10 });
  assert.deepEqual(s.status(at(66)).slice(0, 1), ['Stand in 4m']);
});

test('home: move every 25 min and suggest a different position', () => {
  const s = new Scheduler(cfg('home'), START);
  const ev = run(s, 0, 26);
  assert.deepEqual(kinds(ev), ['25:move']);
  assert.equal(ev[0].title, 'Get up and move: 3 min');
  assert.match(ev[0].lines.at(-1), /different spot or position/);
  assert.deepEqual(s.status(at(26)).slice(0, 1), ['Sit in 2m']);
});

test('single-posture setups: "I didn\'t move" undoes the break, even after it ended', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  run(s, 0, 40); // move at 30, back to sitting at 33
  assert.equal(s.undoablePosture(), 'sit');
  assert.equal(s.setPosture('sit', at(40)), true);
  assert.equal(s.state.stats.move, 0);
  assert.equal(Math.round(s.postureMinutes(at(40))), 40);
  const ev = run(s, 40.5, 46);
  assert.deepEqual(kinds(ev), ['45:move']); // 40 + 5 min grace
  assert.equal(ev[0].lines[0], "You've been sitting for 45m.");
});

test('single-posture setups: the other posture is not offered', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  assert.equal(s.setPosture('stand', at(5)), false);
  const t = new Scheduler(cfg('standOnly'), START);
  assert.equal(t.setPosture('sit', at(5)), false);
});

test('"I just moved" counts the break and restarts the sitting time', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  run(s, 0, 20);
  assert.equal(s.didMove(at(20)), true);
  assert.equal(s.state.stats.move, 1);
  assert.deepEqual(kinds(run(s, 20.5, 51)), ['50:move']);
  // during a break it was already counted
  s.didMove(at(51));
  assert.equal(s.state.stats.move, 2);
});

test('keep going in a single-posture setup is capped by its max', () => {
  const s = new Scheduler(cfg('home'), START); // 25 min, max 45
  const [move] = run(s, 0, 25);
  assert.deepEqual(move.keepGoing, { posture: 'sit', minutes: 10 });
  assert.equal(s.continueFrom(move, at(25)), 10);
  assert.equal(s.posture(), 'sit');
  const [again] = run(s, 25.5, 35);
  assert.equal(again.m, 35);
  assert.deepEqual(again.keepGoing, { posture: 'sit', minutes: 10 });
  assert.equal(s.continueFrom(again, at(35)), 10);
  const [last] = run(s, 35.5, 45);
  assert.equal(last.keepGoing, null); // 45 min reached
});

test('switching setup starts that setup\'s working posture; unrelated changes keep the timers', () => {
  const s = new Scheduler(cfg('sitStand'), START);
  run(s, 0, 10);
  s.updateSettings(cfg('standOnly'), at(10));
  assert.equal(s.posture(), 'stand');
  assert.deepEqual(kinds(run(s, 10.5, 41)), ['40:rest']);
  s.updateSettings(cfg('standOnly', { reminders: { style: 'both' } }), at(41));
  assert.equal(s.posture(), 'rest'); // still in the same break
});

test('each setup keeps its own times', () => {
  const n = normalize({ setup: 'home', cycles: { home: { workMin: 40, breakMin: 4 }, sitOnly: { workMin: 'x' } } });
  assert.equal(n.cycles.home.workMin, 40);
  assert.equal(n.cycles.home.breakMin, 4);
  assert.equal(n.cycles.sitOnly.workMin, 30); // junk -> default
  assert.equal(normalize({ setup: 'treadmill' }).setup, 'sitStand');
  assert.equal(normalize({ cycles: { standOnly: { workMin: 90, maxMin: 30 } } }).cycles.standOnly.maxMin, 90);
});

test('movement library: every setup has enough, and each fits its setup', () => {
  for (const setup of SETUPS) {
    assert.ok(movesFor(setup).length >= 15, `${setup} moves`);
    assert.ok(tipsFor(setup).length >= 6, `${setup} tips`);
  }
  for (const m of [...MOVES, ...TIPS]) assert.ok(m.for.length && m.for.every((x) => SETUPS.includes(x)), m.text);
  const stand = movesFor('standOnly').join('\n');
  assert.doesNotMatch(stand, /calf raises|squats|march|lunge/i); // legs need rest, not more load
  const home = movesFor('home').join('\n');
  assert.match(home, /chest/i);
  assert.match(home, /cat-cow/i);
  assert.doesNotMatch(movesFor('sitOnly').join('\n'), /cat-cow|lie on your back/i); // no floor work at the office
});

test('movements rotate without repeats in a round, mixing body areas', () => {
  const s = new Scheduler(cfg('sitOnly'), START);
  const n = movesFor('sitOnly').length;
  const seen = Array.from({ length: n }, () => s.nextMove().text);
  assert.equal(new Set(seen).size, n);
  assert.notEqual(seen[0].split(':')[0], seen[1].split(':')[0]);
});
