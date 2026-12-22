'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalize, DEFAULTS, SettingsStore } = require('../src/settings');

test('normalize fills defaults', () => {
  const n = normalize(null);
  assert.deepEqual(n.sitStand, DEFAULTS.sitStand);
  assert.equal(n.reminders.style, 'popup');
});

test('normalize clamps and rejects junk', () => {
  const n = normalize({
    sitStand: { sitMin: 1000, standMin: -5, moveMin: 'x' },
    workHours: { days: [1, 1, 9, 'a', 3], start: '25:00', end: '07:30' },
    meals: [{ time: '19:00', label: 'Dinner' }, { time: 'nope' }],
    reminders: { style: 'shout' },
  });
  assert.equal(n.sitStand.sitMin, 120);
  assert.equal(n.sitStand.standMin, 1);
  assert.equal(n.sitStand.moveMin, DEFAULTS.sitStand.moveMin);
  assert.deepEqual(n.workHours.days, [1, 3]);
  assert.equal(n.workHours.start, DEFAULTS.workHours.start);
  assert.equal(n.workHours.end, '07:30');
  assert.deepEqual(n.meals, [{ time: '19:00', label: 'Dinner' }]);
  assert.equal(n.reminders.style, 'popup');
});

test('store round-trips and survives a corrupt file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-'));
  const s = new SettingsStore(dir);
  s.save({ ...DEFAULTS, eyes: { enabled: false, everyMin: 30, combine: false } });
  const s2 = new SettingsStore(dir);
  assert.deepEqual(s2.load().eyes, { enabled: false, everyMin: 30, combine: false });
  fs.writeFileSync(path.join(dir, 'settings.json'), '{oops');
  assert.deepEqual(s2.load(), normalize(null));
});

test('eyes.combine: on by default, also for settings saved before it existed', () => {
  assert.deepEqual(normalize({ eyes: { enabled: true, everyMin: 25 } }).eyes, { enabled: true, everyMin: 25, combine: true });
  assert.equal(normalize({ eyes: { combine: false } }).eyes.combine, false);
  assert.equal(normalize({ eyes: { combine: 'no' } }).eyes.combine, true);
});

test('history.keepDays: defaults to a year, snaps to an offered choice', () => {
  assert.equal(normalize(null).history.keepDays, 365);
  assert.equal(normalize({ history: { keepDays: '730' } }).history.keepDays, 730);
  assert.equal(normalize({ history: { keepDays: 400 } }).history.keepDays, 365);
  assert.equal(normalize({ history: { keepDays: 5 } }).history.keepDays, 90);
  assert.equal(normalize({ history: { keepDays: 99999 } }).history.keepDays, 1825);
  assert.equal(normalize({ history: 'x' }).history.keepDays, 365);
});
