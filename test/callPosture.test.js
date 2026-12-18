'use strict';

// Calls are their own time. At a sit-stand desk, tiny pop-ups during a call ask whether you sit or stand.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Scheduler } = require('../src/scheduler');
const { normalize } = require('../src/settings');
const { presentation } = require('../src/presentation');
const { addDay, report } = require('../src/history');

const START = new Date(2026, 11, 2, 9, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);
const near = (a, b, msg = '') => assert.ok(Math.abs(a - b) < 0.3, `${msg} ${a}, expected about ${b}`);

function make(over = {}) {
  const s = new Scheduler(
    normalize({
      workHours: { enabled: false }, eyes: { enabled: false }, longBreak: { enabled: false }, workdayNudge: { enabled: false },
      meals: [], water: { enabled: false }, ...over,
    }),
    START,
  );
  s.asksOnScreen = () => true;
  return s;
}
function run(s, from, to) {
  const ev = [];
  for (let m = from; m <= to; m += 0.25) {
    for (const r of s.tick(at(m), 0).reminders) {
      ev.push({ ...r, m });
      s.shown(r, at(m));
    }
  }
  return ev;
}
const kinds = (ev) => ev.map((e) => `${e.m}:${e.kind}`);

test('sit-stand desk: a call asks to stand and to sit, with the posture counted per call', () => {
  const s = make();
  run(s, 0, 10);
  s.setCall({ since: at(10) }, at(10));
  const [stand, ...none] = run(s, 10.25, 25);
  assert.deepEqual([stand.kind, stand.m, stand.mini, none.length], ['stand', 20, true, 0]);
  assert.equal(stand.title, 'Time to stand?');
  assert.deepEqual(stand.lines, ['Sitting for 20m']);
  assert.deepEqual(stand.choices, [{ posture: 'stand', label: 'Standing' }, { posture: 'sit', label: 'Still sitting' }]);
  assert.equal(s.posture(), 'sit', 'until you answer');
  s.setPosture('stand', at(25));
  assert.equal(s.posture(), 'stand');
  const [sit] = run(s, 25.25, 34);
  assert.deepEqual([sit.kind, sit.m, sit.title, sit.lines[0]], ['sit', 33, 'Time to sit?', 'Standing for 8m']);
  assert.deepEqual(sit.choices.map((c) => c.label), ['Sitting', 'Still standing']);
  s.setPosture('sit', at(34));
  run(s, 34.25, 40);
  s.setCall(null, at(40));
  const st = s.state.stats;
  near(st.sitMin, 10, 'sitting, without the call');
  assert.equal(st.standMin, 0);
  near(st.callMin, 30, 'call');
  near(st.callSitMin, 21); // 10 to 25 and 34 to 40
  near(st.callStandMin, 9);
  assert.equal(st.stand, 1);
});

test('"Still sitting" in a call asks again later, as often as needed', () => {
  const s = make({ sitStand: { maxSitMin: 25 } });
  s.setCall({ since: at(0) }, at(0));
  const [first] = run(s, 0.25, 20);
  assert.equal(first.kind, 'stand');
  assert.equal(s.setPosture('sit', at(20)), true);
  const [second] = run(s, 20.25, 31);
  assert.equal(second.m, 30); // continueMin, also past the longest sitting time
  s.setPosture('sit', at(31));
  assert.deepEqual(kinds(run(s, 31.25, 42)), ['41:stand']);
  assert.equal(s.state.stats.stand, 0);
});

test('a call that cuts a break short asks which it is, and nothing is guessed until then', () => {
  for (const over of [{}, { longBreak: { enabled: true, everyMin: 60, durationMin: 15 }, sitStand: { sitMin: 90, maxSitMin: 120 } }]) {
    const s = make(over);
    let m = 0.25;
    while (!s.onBreak() && m < 100) {
      const [r] = run(s, m, m);
      if (r && r.kind === 'stand') s.recordResponse(r, 'done', at(m));
      m += 0.25;
    }
    assert.ok(s.onBreak());
    run(s, m, m + 5);
    const t = m + 5;
    const { sitMin, standMin } = s.state.stats;
    s.setCall({ since: at(t) }, at(t));
    const [ask, ...none] = run(s, t + 0.25, t + 6);
    assert.deepEqual([ask.kind, ask.title, none.length], ['posture', 'Sitting or standing?', 0]);
    assert.deepEqual(ask.choices.map((c) => c.label), ['Sitting', 'Standing']);
    assert.equal(s.posture(), null);
    near(s.state.stats.callOtherMin, 6);
    s.setPosture('stand', at(t + 6));
    run(s, t + 6.25, t + 10);
    near(s.state.stats.callStandMin, 4);
    assert.deepEqual([s.state.stats.sitMin, s.state.stats.standMin], [sitMin, standMin]);
    // Unanswered when the call ends: it still waits, and no other reminder comes up.
    const u = make(over);
    Object.assign(u.state, { call: null });
    u.tick(at(0.25), 0);
    u.ask('long');
    u.shown({ kind: 'long' }, at(0.25));
    u.setCall({ since: at(5) }, at(5));
    run(u, 5.25, 8);
    u.setCall(null, at(8));
    assert.deepEqual(run(u, 8.25, 40), []);
    assert.deepEqual([u.state.stats.sitMin, u.askedKind()], [0.25, 'posture']);
    u.setPosture('sit', at(40));
    run(u, 40.25, 45);
    near(u.state.stats.sitMin, 5.25);
  }
});

test('back-to-back calls: "Sitting or standing?" left open is asked again in the next call, not guessed', () => {
  const s = make({ longBreak: { enabled: true, everyMin: 30, durationMin: 10 }, sitStand: { sitMin: 90, maxSitMin: 120 } });
  run(s, 0.25, 32);
  assert.ok(s.onBreak());
  s.setCall({ since: at(32) }, at(32));
  assert.deepEqual(kinds(run(s, 32.25, 40)), ['32.25:posture']);
  s.setCall(null, at(40));
  run(s, 40.25, 42);
  const { sitMin, standMin } = s.state.stats;
  s.setCall({ since: at(42) }, at(42));
  assert.deepEqual(kinds(run(s, 42.25, 50)), ['42.25:posture']);
  assert.deepEqual([s.state.stats.callSitMin, s.state.stats.callStandMin, s.posture()], [0, 0, null]);
  s.setPosture('stand', at(50));
  run(s, 50.25, 54);
  near(s.state.stats.callStandMin, 4);
  assert.deepEqual([s.state.stats.sitMin, s.state.stats.standMin], [sitMin, standMin]);
});

test('unanswered "Time to stand?" when the call ends becomes the normal reminder', () => {
  const s = make();
  s.setCall({ since: at(0) }, at(0));
  run(s, 0.25, 30);
  s.setCall(null, at(30));
  const [r] = run(s, 30.25, 31);
  assert.deepEqual([r.kind, Boolean(r.mini), r.lines[0]], ['stand', false, 'You were in a call for 30m.']);
  assert.equal(s.posture(), 'sit');
});

test('other setups: nothing comes up in a call, and the posture is the usual one for that setup', () => {
  for (const [setup, key] of [['sitOnly', 'callSitMin'], ['home', 'callSitMin'], ['standOnly', 'callStandMin']]) {
    const s = make({ setup });
    run(s, 0, 5);
    s.setCall({ since: at(5) }, at(5));
    assert.deepEqual(run(s, 5.25, 65), []);
    near(s.state.stats[key], 60, setup);
    near(s.state.stats.callMin, 60);
    near(s.state.stats.sitMin + s.state.stats.standMin, 5);
  }
});

test('switched off, with notifications only, or with the cycle off: no pop-ups in calls', () => {
  const off = make({ calls: { askPosture: false } });
  const notify = make();
  notify.asksOnScreen = () => false;
  const noCycle = make({ sitStand: { enabled: false } });
  for (const s of [off, notify, noCycle]) {
    s.setCall({ since: at(0) }, at(0));
    assert.deepEqual(run(s, 0.25, 60), []);
    near(s.state.stats.callMin, 60);
  }
  near(noCycle.state.stats.callOtherMin, 60);
});

test('meals, eyes and long breaks still wait for the end of the call', () => {
  const s = make({
    eyes: { enabled: true, everyMin: 20 }, water: { enabled: true, everyMin: 30, goal: 8 },
    longBreak: { enabled: true, everyMin: 60, durationMin: 10 }, meals: [{ time: '09:30', label: 'Snack' }],
    workdayNudge: { enabled: true, hours: 1 },
  });
  let glasses = 0;
  s.setCall({ since: at(0) }, at(0));
  for (let m = 0.25; m <= 120; m += 0.25) {
    for (const r of s.tick(at(m), 0).reminders) {
      assert.ok(r.mini && ['stand', 'sit', 'water'].includes(r.kind), r.kind);
      if (r.kind === 'water') glasses++;
      else s.setPosture(r.kind, at(m));
    }
  }
  assert.ok(glasses >= 2, `${glasses} water reminders`);
  s.setCall(null, at(120));
  assert.equal(run(s, 120.25, 121)[0].kind, 'meal'); // its time came during the call
});

test('water shows in a call in every setup: tiny, with Later, and it counts a glass', () => {
  for (const setup of ['sitStand', 'sitOnly', 'standOnly', 'home']) {
    // Longer than the cycle of every setup: a held-back movement break must not hold water back too.
    const s = make({ setup, water: { enabled: true, everyMin: 60, goal: 3 }, calls: { askPosture: false } });
    s.setCall({ since: at(0) }, at(0));
    const [w, ...none] = run(s, 0.25, 62);
    assert.deepEqual([w.kind, w.m, w.mini, w.sticky, none.length], ['water', 60, true, false, 0], setup);
    assert.deepEqual([w.title, w.lines, w.choices.map((c) => c.label)], ['Drink some water', ['0 of 3 today'], ['Drank a glass', 'Later']]);
    s.recordResponse(w, 'snoozed', at(62));
    s.snooze(w, 15, at(62));
    const [back] = run(s, 62.25, 78);
    assert.deepEqual([back.kind, back.m, back.mini], ['water', 77, true]);
    s.recordResponse(back, 'done', at(78));
    assert.equal(s.state.stats.glasses, 1);
    // Snoozed in the call, back after it: the normal reminder, with the count as it is now.
    const [next] = run(s, 78.25, 139);
    assert.deepEqual(next.lines, ['1 of 3 today']);
    s.snooze(next, 15, at(139));
    s.setCall(null, at(140));
    s.state.snoozed = s.state.snoozed.filter((x) => x.reminder.kind === 'water');
    s.settings.sitStand.enabled = false;
    const after = run(s, 140.25, 156).find((r) => r.kind === 'water');
    assert.deepEqual([after.mini, after.doneLabel, after.lines[after.lines.length - 2]], [undefined, 'Drank a glass', '1 of 3 glasses so far today.']);
  }
});

test('water in a call: not with the sit or stand question, nor when switched off, with notifications only, or at the goal', () => {
  const s = make({ water: { enabled: true, everyMin: 20, goal: 8 } });
  s.setCall({ since: at(0) }, at(0));
  assert.deepEqual(kinds(run(s, 0.25, 40)), ['20:stand'], 'water waits for the answer');
  s.setPosture('stand', at(40));
  assert.deepEqual(kinds(run(s, 40.25, 46)), ['43:water'], 'and not right on its heels');

  const off = make({ water: { enabled: true, everyMin: 30, goal: 8 }, calls: { askPosture: false, water: false } });
  const none = make({ water: { enabled: false }, calls: { askPosture: false } });
  const notify = make({ water: { enabled: true, everyMin: 30, goal: 8 } });
  notify.asksOnScreen = () => false;
  const full = make({ water: { enabled: true, everyMin: 30, goal: 1 }, calls: { askPosture: false } });
  full.state.stats.glasses = 1;
  for (const x of [off, none, notify, full]) {
    x.setCall({ since: at(0) }, at(0));
    assert.deepEqual(run(x, 0.25, 100), []);
  }
});

test('a glass counted from the tray drops a snoozed water reminder', () => {
  const s = make({ water: { enabled: true, everyMin: 60, goal: 8 }, sitStand: { enabled: false } });
  const [w] = run(s, 0.25, 60);
  s.snooze(w, 15, at(60));
  s.drankWater(at(65));
  assert.deepEqual(kinds(run(s, 65.25, 126)), ['125:water']);
});

test('"Not in a call": the time goes back to sitting and standing', () => {
  const s = make();
  s.setCall({ since: at(0) }, at(0));
  run(s, 0.25, 20);
  s.setPosture('stand', at(20));
  run(s, 20.25, 25);
  s.cancelCall();
  const st = s.state.stats;
  near(st.sitMin, 20);
  near(st.standMin, 5);
  assert.deepEqual([st.callMin, st.callSitMin, st.callStandMin, st.calls], [0, 0, 0, 0]);
});

test('switched off, or another setup, with a tiny pop-up open: it goes and the time is still counted', () => {
  for (const [change, key] of [[{ calls: { askPosture: false } }, 'callSitMin'], [{ setup: 'standOnly' }, 'callStandMin']]) {
    for (const kind of ['stand', 'posture']) {
      const s = make();
      s.setCall({ since: at(0) }, at(0));
      if (kind === 'posture') s.state.call.askPosture = true;
      run(s, 0.25, 21);
      assert.equal(s.askedKind(), kind);
      const before = s.state.stats[key];
      s.updateSettings(normalize({ ...s.settings, ...change }), at(21));
      assert.equal(s.askedKind(), null);
      assert.deepEqual(run(s, 21.25, 40), []);
      near(s.state.stats[key] - before, 19, `${kind} ${key}`);
    }
  }
});

test('a restart with a tiny pop-up open: the totals are kept and the timers work', () => {
  for (const kind of ['stand', 'sit', 'posture']) {
    const s = make();
    s.setCall({ since: at(0) }, at(0));
    if (kind === 'posture') s.state.call.askPosture = true;
    run(s, 0.25, 21);
    if (kind === 'sit') {
      s.setPosture('stand', at(21));
      run(s, 21.25, 30);
    }
    assert.equal(s.askedKind(), kind);
    const back = Scheduler.restore(s.settings, JSON.parse(JSON.stringify(s.snapshot(at(30)))), at(31));
    back.asksOnScreen = () => true;
    near(back.state.stats.callMin, s.state.stats.callMin);
    let shown = 0;
    for (let m = 31.25; m <= 120; m += 0.25) {
      for (const r of back.tick(at(m), 0).reminders) {
        shown++;
        back.shown(r, at(m));
        back.recordResponse(r, 'done', at(m));
      }
    }
    assert.ok(shown >= 3, `${kind}: ${shown} reminders after the restart`);
    assert.ok(['sit', 'stand', 'move'].includes(back.posture()), `${kind}: ${back.posture()}`);
  }
});

test('the tiny pop-up is never full screen and sends no system notification', () => {
  const settings = normalize({ reminders: { style: 'both' }, fullScreen: { enabled: true, mode: 'lock' } });
  const p = presentation({ kind: 'stand', mini: true }, settings);
  assert.deepEqual([p.popup, p.fullScreen, p.notify], [true, false, false]);
});

test('history: sitting, standing, calls, other and breaks add up and never overlap', () => {
  const day = { date: '2026-12-01', activeMin: 400, sitMin: 200, standMin: 60, callMin: 100, callSitMin: 70, callStandMin: 20, callOtherMin: 10, calls: 2, breakMin: 45 };
  const row = report(addDay([], day), 'week', 0, at(0)).rows.find((d) => d.date === day.date);
  assert.deepEqual([row.sitMin, row.standMin, row.callOwnMin, row.otherMin, row.breakMin], [200, 60, 100, 40, 45]);
  assert.equal(row.sitMin + row.standMin + row.callOwnMin + row.otherMin, row.activeMin);
  // A day from 0.4.0: its calls are inside the sitting time, so they aren't drawn a second time.
  const old = report(addDay([], { date: '2026-12-01', activeMin: 300, sitMin: 300, callMin: 90, calls: 1 }), 'week', 0, at(0));
  const o = old.rows.find((d) => d.activeMin);
  assert.deepEqual([o.sitMin, o.callOwnMin, o.otherMin, o.callMin], [300, 0, 0, 90]);
});
