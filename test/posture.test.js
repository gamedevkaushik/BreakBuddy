'use strict';

// At a sit-stand desk only you change the posture: with a button or from the tray, never a timer, a call or time away.
// And "Take a break now", which lasts until "Back to work".

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler } = require('../src/scheduler');
const { presentation } = require('../src/presentation');
const { normalize, SETUPS } = require('../src/settings');

const START = new Date(2026, 11, 2, 10, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);
const off = { enabled: false };
const cfg = (over = {}) => normalize({ workHours: off, eyes: off, longBreak: off, workdayNudge: off, water: off, meals: [], ...over });

function make(over) {
  const s = new Scheduler(cfg(over), START);
  s.asksOnScreen = () => true;
  return s;
}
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
/** Standing since minute 1. */
function standing(over) {
  const s = make(over);
  run(s, 0, 1);
  s.setPosture('stand', at(1));
  return s;
}

test('switching from the tray starts now, also right after a reminder was answered', () => {
  const s = make();
  const [stand] = run(s, 0, 20);
  s.recordResponse(stand, 'done', at(20));
  run(s, 20.25, 24);
  assert.equal(s.setPosture('sit', at(24)), true);
  assert.deepEqual([s.posture(), s.postureMinutes(at(24)), s.state.stats.stand], ['sit', 0, 1]);
  near(s.state.stats.standMin, 4);
  assert.deepEqual(kinds(run(s, 24.25, 45)), ['44:stand']);
});

test('notifications only: "Switch to" starts now, and a switch the timer made can still be undone', () => {
  for (const undo of [true, false]) {
    const s = new Scheduler(cfg(), START);
    run(s, 0, 25);
    assert.equal(s.posture(), 'stand');
    s.setPosture('sit', at(25), { undo });
    near(s.postureMinutes(at(25)), undo ? 25 : 0);
  }
});

test('standing goes on through time away, sleep, a pause, "I just took a break" and changed times', () => {
  const cases = {
    away: (s) => run(s, 1.25, 30, (m) => (m > 5 && m < 25 ? (m - 5) * 60 : 0)),
    asleep: (s) => s.tick(at(60), 0),
    paused: (s) => {
      s.pause(at(20), at(5));
      run(s, 5.25, 21);
    },
    resumed: (s) => {
      s.pauseForSession(at(5));
      s.resume(at(9));
    },
    tookBreak: (s) => s.tookBreak(at(5)),
    times: (s) => s.updateSettings(cfg({ sitStand: { sitMin: 30 } }), at(5)),
  };
  for (const [name, happens] of Object.entries(cases)) {
    const s = standing();
    happens(s);
    if (s.askedKind()) s.recordResponse({ kind: s.askedKind() }, 'auto', at(61));
    assert.equal(s.posture(), 'stand', name);
  }
});

test('standing through a whole call without typing: still standing afterwards', () => {
  for (const askPosture of [true, false]) {
    const s = standing({ calls: { askPosture } });
    s.setCall({ since: at(3) }, at(3));
    // The small pop-up in the call isn't answered.
    run(s, 3.25, 63, (m) => (m - 3) * 60);
    s.setCall(null, at(63));
    // The keyboard has been quiet for an hour, but that was the call, not time away.
    assert.equal(s.tick(at(63.25), 60 * 60).mode, 'active');
    run(s, 63.5, 67, (m) => (m - 3) * 60);
    assert.equal(s.posture() === 'move' ? 'stand' : s.posture(), 'stand');
    assert.equal(s.state.stats.sitMin < 1.5, true, `sitting ${s.state.stats.sitMin}`);
    if (s.askedKind()) s.recordResponse({ kind: s.askedKind() }, 'done', at(67));
    assert.equal(s.posture(), 'stand');
  }
});

test('away after a call counts from the end of the call', () => {
  const s = standing();
  s.setCall({ since: at(3) }, at(3));
  run(s, 3.25, 10, (m) => (m - 3) * 60);
  s.setCall(null, at(10));
  const modes = [12, 14, 16].map((m) => {
    let mode;
    for (let x = m - 1.75; x <= m; x += 0.25) mode = s.tick(at(x), (x - 3) * 60).mode;
    return mode;
  });
  assert.deepEqual([modes[0], modes[2]], ['active', 'away']);
});

test('after a movement, long or meal break: the button says it, anything else keeps standing', () => {
  const breaks = {
    move: {},
    long: { longBreak: { enabled: true, everyMin: 30, durationMin: 10 }, sitStand: { standMin: 60, maxStandMin: 90 } },
    meal: { meals: [{ time: '10:05', label: 'Tea' }] },
  };
  for (const [kind, over] of Object.entries(breaks)) {
    for (const [outcome, posture, want] of [['done', 'sit', 'sit'], ['done', 'stand', 'stand'], ['done', null, 'stand'], ['skipped', null, 'stand'], ['auto', null, 'stand']]) {
      const s = standing(over);
      const ev = run(s, 1.25, 40);
      const r = ev.find((e) => e.kind === kind);
      assert.ok(r, `${kind}: ${kinds(ev)}`);
      assert.equal(r.back, kind === 'move' ? 'sit' : 'stand', `${kind}: the highlighted button`);
      s.recordResponse(r, outcome, at(40), posture);
      assert.deepEqual([s.posture(), s.postureMinutes(at(40)), s.askedKind()], [want, 0, null], `${kind} ${outcome} ${posture}`);
    }
  }
});

test('closing "Time to stand" is not standing: asked again later', () => {
  const s = make();
  const [stand] = run(s, 0, 20);
  assert.equal(stand.doneLabel, 'Standing');
  s.recordResponse(stand, 'auto', at(21));
  assert.deepEqual([s.posture(), s.state.stats.stand], ['sit', 0]);
  near(s.postureMinutes(at(21)), 21);
  assert.deepEqual(kinds(run(s, 21.25, 32)), ['31:stand']);
});

test('a movement break open at quit: still standing after the restart', () => {
  const s = standing();
  run(s, 1.25, 10);
  assert.equal(s.askedKind(), 'move');
  const back = Scheduler.restore(cfg(), JSON.parse(JSON.stringify(s.snapshot(at(10)))), at(11));
  back.asksOnScreen = () => true;
  run(back, 11, 14);
  assert.equal(back.posture(), 'stand');
});

test('a new working day starts sitting; another setup starts in its own posture', () => {
  const s = standing({ workHours: { enabled: true, days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' } });
  s.tick(at(23 * 60), 0);
  assert.equal(s.posture(), 'sit');
  const t = standing();
  t.updateSettings(cfg({ setup: 'home' }), at(5));
  assert.equal(t.posture(), 'sit');
});

test('take a break now: lasts until "Back to work", and only its time counts', () => {
  for (const setup of SETUPS) {
    const s = make({ setup });
    run(s, 0, 5);
    const work = s.posture();
    const r = s.startBreak(at(5));
    assert.deepEqual([r.kind, r.doneLabel, r.back], ['own', 'Back to work', setup === 'sitStand' ? 'sit' : undefined]);
    s.shown(r, at(5));
    assert.equal(s.startBreak(at(6)), null, 'one at a time');
    assert.deepEqual(run(s, 5.25, 65), [], setup);
    assert.equal(s.trayState('break'), 'break');
    assert.deepEqual(s.status(at(65)), ['On a break for 1h 00m: click Back to work when you return']);
    s.recordResponse(r, 'done', at(65));
    assert.deepEqual([s.onBreak(), s.posture(), s.postureMinutes(at(65)), s.state.stats.away], [false, work, 0, 1]);
    near(s.state.stats.breakMin, 60);
    near(s.state.stats.activeMin, 5);
    assert.ok(!('own' in s.state.stats.responses), 'no reminder in the history');
  }
});

test('a break of your own while standing: back, sitting or standing', () => {
  for (const posture of ['sit', 'stand']) {
    const s = standing();
    const r = s.startBreak(at(4));
    assert.equal(r.back, 'stand');
    s.shown(r, at(4));
    run(s, 4.25, 14);
    s.recordResponse(r, 'done', at(14), posture);
    assert.deepEqual([s.posture(), s.postureMinutes(at(14))], [posture, 0]);
  }
});

test('a break of your own answers nothing: "Time to stand" is asked again when it was a mistake', () => {
  const s = make();
  run(s, 0, 22);
  const r = s.startBreak(at(22));
  assert.equal(s.askedKind(), 'own');
  s.shown(r, at(22));
  s.recordResponse(r, 'done', at(22.25));
  assert.deepEqual([s.posture(), s.state.stats.away, s.state.stats.breakMin], ['sit', 0, 0]);
  near(s.postureMinutes(at(22.25)), 22.25);
  assert.deepEqual(kinds(run(s, 22.5, 24)), ['22.5:stand']);
});

test('a short break of your own leaves the long break and lunch due; a real one stands for them', () => {
  const over = { longBreak: { enabled: true, everyMin: 60, durationMin: 10 }, meals: [{ time: '10:10', label: 'Tea' }], sitStand: { sitMin: 90, maxSitMin: 120 } };
  for (const [min, long, meal] of [[5, true, true], [30, false, false]]) {
    const s = make(over);
    run(s, 0, 8);
    const r = s.startBreak(at(8));
    s.shown(r, at(8));
    run(s, 8.25, 8 + min);
    s.recordResponse(r, 'done', at(8 + min));
    const got = [];
    for (let m = 8.25 + min; m <= 62; m += 0.25) {
      for (const x of s.tick(at(m), 0).reminders) {
        got.push(x.kind);
        s.shown(x, at(m));
        if (x.kind === 'meal') s.recordResponse(x, 'snoozed', at(m)); // still at the desk
      }
    }
    assert.equal(got.includes('meal'), meal, `${min} min: ${got}`);
    assert.equal(got.includes('long'), long, `${min} min: ${got}`);
  }
});

test('a break of your own while paused: Resume, or the end of the pause, does not end it', () => {
  for (const resume of [true, false]) {
    const s = make();
    s.pause(at(10), at(1));
    const r = s.startBreak(at(2));
    s.shown(r, at(2));
    if (resume) s.resume(at(3));
    run(s, 3.25, 20);
    assert.equal(s.askedKind(), 'own');
    s.recordResponse(r, 'done', at(20));
    near(s.state.stats.breakMin, 18);
    assert.equal(s.tick(at(20.25), 0).mode, 'active');
  }
});

test('a break of your own ends with a call, a restart and the working day', () => {
  const s = standing();
  s.shown(s.startBreak(at(4)), at(4));
  run(s, 4.25, 10);
  s.setCall({ since: at(10) }, at(10));
  assert.equal(s.onBreak(), false);
  assert.equal(s.state.stats.away, 1);
  const t = standing();
  t.shown(t.startBreak(at(4)), at(4));
  run(t, 4.25, 10);
  const back = Scheduler.restore(cfg(), JSON.parse(JSON.stringify(t.snapshot(at(10)))), at(11));
  assert.deepEqual([back.onBreak(), back.posture()], [false, 'stand']);
  const u = make({ workHours: { enabled: true, days: [1, 2, 3, 4, 5], start: '09:00', end: '10:30' } });
  u.shown(u.startBreak(at(5)), at(5));
  run(u, 5.25, 40);
  assert.equal(u.onBreak(), false);
});

test('a break of your own is always full screen, never locked, and one click ends it', () => {
  const s = make();
  const r = s.startBreak(START);
  for (const fullScreen of [{ enabled: false }, { enabled: true, mode: 'lock', showDone: false }]) {
    const p = presentation(r, cfg({ fullScreen, reminders: { popup: false, notification: true } }));
    assert.deepEqual([p.fullScreen, p.lock, p.showDone, p.emergency, p.showSnooze, p.headsUpSec, p.countdownSec], [true, false, true, false, false, 0, 0]);
  }
});
