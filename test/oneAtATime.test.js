'use strict';

// The rule: while a reminder waits for an answer, no other reminder comes up and no new time starts; what you were
// doing goes on until you accept the new state. Checked for every reminder against every other, and on random days.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler } = require('../src/scheduler');
const { enqueue } = require('../src/popupQueue');
const { normalize, SETUPS } = require('../src/settings');

const START = new Date(2026, 11, 2, 9, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);
const ALL = ['stand', 'move', 'rest', 'eyes', 'long', 'meal', 'water', 'wrap'];
const CHANGES = ['stand', 'move', 'rest', 'long', 'meal'];
const IN_SETUP = { sitStand: ['stand', 'move'], sitOnly: ['move'], standOnly: ['rest'], home: ['move'] };

function cfg(setup, over = {}) {
  return normalize({
    setup,
    workHours: { enabled: false },
    meals: [{ time: '11:00', label: 'Lunch' }],
    eyes: { enabled: true, everyMin: 20 },
    longBreak: { enabled: true, everyMin: 150, durationMin: 15 },
    water: { enabled: true, everyMin: 60, goal: 20 },
    workdayNudge: { enabled: true, hours: 8 },
    ...over,
  });
}

/** Make a reminder of this kind due at `now`; nothing else is. */
function makeDue(s, kind, now) {
  const st = s.state;
  const ago = (min) => new Date(now.getTime() - min * 60000);
  if (kind === 'stand' || kind === 'move' || kind === 'rest') st.phaseDue = ago(1);
  if (kind === 'eyes') st.lastEye = ago(500);
  if (kind === 'long') st.lastLong = ago(500);
  if (kind === 'water') st.lastWater = ago(500);
  if (kind === 'wrap') st.stats.activeMin = 500;
  // meal: comes by the clock (see below)
}

/** A scheduler where nothing is due, in the posture that `kind` interrupts. */
function quiet(setup, kind, now) {
  const s = new Scheduler(cfg(setup, { meals: [] }), now);
  s.asksOnScreen = () => true;
  s.tick(now, 0);
  if (setup === 'sitStand' && kind === 'move') s.setPosture('stand', now);
  return s;
}
const setMeal = (s, time) => {
  s.settings = { ...s.settings, meals: [{ time, label: 'Lunch' }] };
};

/** The reminder `kind` comes up at 11:00 and goes on screen. */
function bringUp(setup, kind) {
  const now = at(120);
  const s = quiet(setup, kind, at(119.75));
  if (kind === 'meal') setMeal(s, '11:00');
  else makeDue(s, kind, now);
  const { reminders } = s.tick(now, 0);
  const r = reminders.find((x) => x.kind === kind);
  assert.ok(r, `${setup}: ${kind} came up (${reminders.map((x) => x.kind)})`);
  s.shown(r, now);
  return { s, r };
}

let pairs = 0;
for (const setup of SETUPS) {
  for (const first of [...IN_SETUP[setup], 'long', 'meal']) {
    for (const second of ALL.filter((k) => k !== first && (!['stand', 'move', 'rest'].includes(k) || IN_SETUP[setup].includes(k)))) {
      pairs += 1;
      test(`${setup}: ${second} due while ${first} is unanswered waits, and starts nothing`, () => {
        for (const [name, idle] of [['at the computer', () => 0], ['away', (m) => m * 60]]) {
          const { s, r } = bringUp(setup, first);
          const posture = s.posture();
          const isBreak = first !== 'stand';
          const before = { ...s.state.stats };
          for (let m = 0.25; m <= 45; m += 0.25) {
            if (m === 5) {
              if (second === 'meal') setMeal(s, '11:05');
              else makeDue(s, second, at(120 + m));
            }
            const out = s.tick(at(120 + m), idle(m));
            assert.deepEqual(out.reminders, [], `${name}, minute ${m}`);
            assert.equal(s.askedKind(), first);
            assert.equal(s.posture(), posture);
          }
          const st = s.state.stats;
          const added = (k) => st[k] - before[k];
          if (isBreak) {
            assert.ok(Math.abs(added('breakMin') - 45) < 0.01, `${name}: break ${added('breakMin')}`);
            assert.deepEqual([added('sitMin'), added('standMin')], [0, 0]);
          } else {
            assert.equal(added('breakMin'), 0);
            assert.equal(added('standMin'), 0, 'not standing until Done');
            if (!idle(1)) assert.ok(Math.abs(added('sitMin') - 45) < 0.01, `sitting ${added('sitMin')}`);
          }
          // Answered: the new state starts at this moment, and the reminder that waited isn't lost.
          s.recordResponse(r, 'done', at(165));
          assert.equal(s.askedKind(), null);
          assert.equal(s.postureMinutes(at(165)), 0);
          assert.equal(s.posture(), first === 'stand' || (first === 'move' && setup === 'sitStand') ? 'stand' : s.workPosture());
          const rested = first !== 'stand' || idle(1); // a break, or time away, already rested the eyes and so on
          if (second === 'meal' || second === 'wrap' || !rested) {
            const got = [];
            for (let m = 165.25; m <= 170 && !got.includes(second); m += 0.25) got.push(...s.tick(at(m), 0).reminders.map((x) => x.kind));
            if (second !== 'move') assert.ok(got.includes(second), `${second} comes after the answer, got ${got}`);
          }
        }
      });
    }
  }
}

test('every pair was covered', () => {
  // sitStand: stand, move, long, meal against the 6 others each; the others: 3 against 5 others.
  assert.equal(pairs, 4 * 6 + 3 * 3 * 5);
});

test('eyes, water and the end-of-day nudge never change the posture, answered or not', () => {
  for (const setup of SETUPS) {
    for (const kind of ['eyes', 'water', 'wrap']) {
      for (const answer of ['done', 'auto', null]) {
        const { s, r } = bringUp(setup, kind);
        const { phase, phaseStart, phaseDue } = s.state;
        s.tick(at(121), 0);
        if (answer) s.recordResponse(r, answer, at(121));
        s.tick(at(122), 0);
        assert.deepEqual([s.state.phase, s.state.phaseStart, s.state.phaseDue, s.state.stats.breakMin], [phase, phaseStart, phaseDue, 0]);
        assert.equal(s.askedKind(), null);
      }
    }
  }
});

/** Small seeded random numbers, so a failure can be repeated. */
function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('random days: the state only changes when a reminder is answered, and every minute counts once', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 400; seed += 1) {
    const rand = rng(seed);
    const setup = SETUPS[seed % SETUPS.length];
    const s = new Scheduler(cfg(setup), START);
    s.asksOnScreen = () => true;
    let queue = [];
    let current = null;
    let idle = 0;
    let minutes = 0; // at the computer or on a break, by the clock
    let unanswered = 0;
    let unknown = 0.25; // "Sitting or standing?" still open after the call
    let call = null; // { since, until }
    const clear = () => {
      queue = [];
      current = null;
    };
    const why = (m) => `seed ${seed}, ${setup}, minute ${m}`;
    const next = (now) => {
      current = queue.shift() || null;
      if (current) s.shown(current, now);
    };
    for (let m = 0.25; m <= 600; m += 0.25) {
      const now = at(m);
      // Sometimes they walk away for a while.
      if (idle > 0 || rand() < 0.003) idle = idle > 0 && rand() < 0.02 ? 0 : idle + 15;
      // Calls come and go, also in the middle of a break or with a reminder on screen.
      if (!call && idle === 0 && rand() < 0.004) {
        call = { since: now, until: m + 10 + rand() * 60 };
        s.setCall(call, now);
        clear();
      } else if (call && m >= call.until) {
        call = null;
        const before = s.askedKind();
        s.setCall(null, now);
        if (before && !s.askedKind()) clear();
      }
      if (call) idle = 0;
      const asked = s.askedKind();
      const onBreak = s.onBreak();
      const posture = s.posture();
      const start = s.state.phaseStart;
      const { reminders, mode } = s.tick(now, idle);
      if (mode === 'active' || mode === 'break' || mode === 'call') minutes += 0.25;
      if (asked) {
        assert.deepEqual(reminders, [], `${why(m)}: ${asked} is waiting`);
        assert.equal(s.askedKind(), asked, why(m));
        assert.equal(s.posture(), posture, why(m));
        // Only time away from the desk may move the start (it isn't sitting or standing time).
        if (onBreak) assert.equal(s.state.phaseStart.getTime(), start.getTime(), why(m));
        assert.equal(mode === 'break', onBreak, why(m));
      }
      if (mode === 'call') assert.ok(reminders.every((r) => r.mini && (r.kind === 'water' || setup === 'sitStand')), `${why(m)}: ${reminders.map((r) => r.kind)} in a call`);
      else assert.ok(!reminders.some((r) => r.mini), why(m));
      assert.ok(reminders.filter((r) => CHANGES.includes(r.kind)).length <= 1, why(m));
      for (const r of reminders) {
        seen.add(r.kind);
        const q = enqueue(queue, current, r);
        // Nothing that waits for an answer is ever replaced or dropped.
        const waiting = [current, ...queue].filter((x) => x && CHANGES.includes(x.kind));
        const left = [q.replaceCurrent ? r : current, ...q.queue];
        assert.ok(waiting.every((w) => left.includes(w)), `${why(m)}: ${r.kind} pushed out ${waiting.map((w) => w.kind)}`);
        queue = q.queue;
        if (q.replaceCurrent) current = r;
        else if (!current) next(now);
      }
      // Someone at the computer answers, sooner or later, in some way.
      if (current && idle === 0 && rand() < 0.06) {
        const r = current;
        const x = rand();
        if (r.mini && r.kind !== 'water') {
          const posture = x < 0.5 ? 'sit' : 'stand';
          assert.equal(s.setPosture(posture, now), true, why(m));
          assert.equal(s.posture(), posture, why(m));
          s.recordResponse(r, 'done', now);
        } else if (x < 0.2) {
          s.recordResponse(r, 'snoozed', now);
          s.snooze(r, 5, now);
        } else if (x < 0.35 && r.keepGoing) {
          s.recordResponse(r, 'kept', now);
          s.continueFrom(r, now);
        } else {
          s.recordResponse(r, 'done', now);
        }
        next(now);
      }
      const onScreen = [current, ...queue].some((r) => r && r.kind === s.askedKind());
      if (s.askedKind()) assert.ok(onScreen, `${why(m)}: waiting for ${s.askedKind()}, which is not on screen`);
      unanswered = s.askedKind() ? unanswered + 1 : 0;
      const { activeMin, sitMin, standMin, breakMin, callMin, callSitMin, callStandMin, callOtherMin } = s.state.stats;
      assert.ok(Math.abs(callMin - callSitMin - callStandMin - callOtherMin) < 1e-6, `${why(m)}: call ${callMin}`);
      // Every active minute is sitting, standing or in a call (or, right after a call, not known yet).
      const rest = activeMin - sitMin - standMin - callMin;
      assert.ok(rest > -1e-6 && rest <= unknown + 1e-6, `${why(m)}: ${rest} minutes unaccounted for, ${unknown} not known yet`);
      if (mode !== 'call' && (asked === 'posture' || s.askedKind() === 'posture')) unknown += 0.25;
      assert.ok(activeMin + breakMin <= minutes + 1e-6, `${why(m)}: counted ${activeMin + breakMin} of ${minutes} minutes`);
      assert.ok(activeMin + breakMin >= minutes - 1e-6, `${why(m)}: counted only ${activeMin + breakMin} of ${minutes} minutes`);
    }
    assert.ok(unanswered < 2400, why(600));
  }
  assert.deepEqual([...seen].sort(), [...ALL, 'sit', 'posture'].sort(), 'every kind of reminder came up');
});
