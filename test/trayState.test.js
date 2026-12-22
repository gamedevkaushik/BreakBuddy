'use strict';

// What the tray icon shows (paused, in a call, on a break) and the countdown in the macOS menu bar.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Scheduler } = require('../src/scheduler');
const { normalize } = require('../src/settings');

// Wed 2026-12-02 10:00 local
const START = new Date(2026, 11, 2, 10, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);

function make(over = {}, onScreen = true) {
  const off = { enabled: false };
  const s = new Scheduler(normalize({ workHours: off, eyes: off, longBreak: off, workdayNudge: off, water: off, meals: [], ...over }), START);
  s.asksOnScreen = () => onScreen;
  return s;
}

/** Tick every 15 s; what comes up goes on screen at once, as in main.js. Returns the last mode. */
function run(s, from, to, idle = 0) {
  let mode;
  for (let m = from; m <= to; m += 0.25) {
    const r = s.tick(at(m), idle);
    r.reminders.forEach((x) => s.shown(x, at(m)));
    mode = r.mode;
  }
  return mode;
}

test('every state has its icons, at both sizes', () => {
  for (const name of ['tray', 'trayPaused', 'trayCall', 'trayBreak']) {
    for (const kind of ['', 'Template']) {
      for (const [suffix, size] of [['', 16], ['@2x', 32]]) {
        const png = fs.readFileSync(path.join(__dirname, '..', 'assets', `${name}${kind}${suffix}.png`));
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size], `${name}${kind}${suffix}`);
      }
    }
  }
});

test('working: the usual icon, counting down to the next reminder', () => {
  const s = make({ setup: 'sitStand', sitStand: { enabled: true, sitMin: 40 } });
  const mode = run(s, 0, 10);
  assert.equal(s.trayState(mode), 'normal');
  assert.equal(s.countdown(at(10), mode), '30m');
  assert.equal(s.status(at(10), mode)[0], 'Stand in 30m');
});

test('paused, for a time or for the session, until Resume', () => {
  const s = make();
  s.pause(at(30), START);
  // Right after the click the mode is still the last tick's.
  assert.equal(s.trayState('active'), 'paused');
  assert.equal(s.countdown(START, 'active'), '');
  s.resume(at(5));
  assert.equal(s.trayState('paused'), 'normal');
  s.pauseForSession(at(6));
  assert.equal(s.trayState('active'), 'paused');
});

test('a call shows as a call, and paused wins over it', () => {
  const s = make();
  run(s, 0, 5);
  s.setCall({ app: 'Zoom' }, at(5));
  const mode = run(s, 5.25, 8);
  assert.equal(mode, 'call');
  assert.equal(s.trayState(mode), 'call');
  assert.equal(s.countdown(at(8), mode), '');
  s.pause(at(60), at(8));
  assert.equal(s.trayState(mode), 'paused');
});

test('a break shows until it is answered', () => {
  const s = make({ setup: 'sitOnly' });
  const mode = run(s, 0, 30);
  assert.equal(s.askedKind(), 'move');
  assert.equal(s.trayState(mode), 'break');
  assert.equal(s.countdown(at(30), mode), '');
  assert.equal(s.trayState(run(s, 30.25, 40)), 'break');
  s.recordResponse({ kind: 'move' }, 'done', at(40));
  // The mode is the last tick's until the next one.
  assert.equal(s.trayState('active'), 'normal');
  assert.equal(s.countdown(at(40), 'active'), '30m');
});

test('"Time to stand" is a question, not a break', () => {
  const s = make({ setup: 'sitStand', sitStand: { enabled: true, sitMin: 40 } });
  const mode = run(s, 0, 40);
  assert.equal(s.askedKind(), 'stand');
  assert.equal(s.trayState(mode), 'normal');
  assert.equal(s.countdown(at(40), mode), '');
});

test('notifications only: a movement break shows until its timer ends', () => {
  for (const setup of ['sitOnly', 'standOnly']) {
    const s = make({ setup }, false);
    assert.equal(s.trayState(run(s, 0, 31)), 'break', setup);
    assert.equal(s.trayState(run(s, 31.25, 36)), 'normal', setup);
  }
});

test('away and outside working hours: the usual icon and no countdown', () => {
  const s = make();
  run(s, 0, 5);
  const mode = run(s, 5.25, 5.25, 600);
  assert.equal(mode, 'away');
  assert.equal(s.trayState(mode), 'normal');
  assert.equal(s.countdown(at(6), mode), '');
  assert.equal(s.trayState('off-hours'), 'normal');
  assert.equal(s.countdown(at(6), 'off-hours'), '');
});

test('the countdown follows the first line of the menu, whatever is switched on', () => {
  const off = { enabled: false };
  const eyes = make({ sitStand: off, eyes: { enabled: true, everyMin: 20 } });
  assert.equal(eyes.countdown(at(5), 'active'), '15m');
  const long = make({ sitStand: off, longBreak: { enabled: true, everyMin: 150 } });
  assert.equal(long.countdown(at(5), 'active'), '2h 25m');
  assert.equal(make({ sitStand: off }).countdown(at(5), 'active'), '');
});

test('the countdown setting: off unless switched on', () => {
  assert.equal(normalize({}).tray.countdown, false);
  assert.equal(normalize({ tray: { countdown: true } }).tray.countdown, true);
  assert.equal(normalize({ tray: 'yes' }).tray.countdown, false);
});
