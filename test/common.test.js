'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describeShift, describeTimes } = require('../src/renderer/common');
const { PACES } = require('../src/pace');
const { normalize } = require('../src/settings');

const text = (over, pace) => describeTimes(normalize(over), (p) => PACES[pace][p]);

test('a pace is described with the times of the setup you use', () => {
  assert.equal(text({}, 'gentle'), 'Sit 45 min, stand 15, move 3. Long break every 3 h, water every 1 h 15 min.');
  assert.equal(text({ setup: 'sitOnly' }, 'balanced'), 'Move 3 min after every 30 min of sitting. Long break every 2 h 30 min, water every 1 h.');
  assert.equal(text({ setup: 'standOnly' }, 'frequent'), 'Rest 4 min after every 20 min of standing. Long break every 2 h, water every 45 min.');
  assert.match(text({ setup: 'home' }, 'gentle'), /^Move 5 min after every 35 min of sitting\. /);
});

test('what is switched off is not mentioned, and eye breaks only when they come on their own', () => {
  assert.equal(text({ water: { enabled: false }, longBreak: { enabled: false } }, 'balanced'), 'Sit 20 min, stand 8, move 2. ');
  assert.match(text({ eyes: { combine: false } }, 'balanced'), /\. Eyes every 20 min, long break/);
  assert.match(text({ sitStand: { enabled: false } }, 'balanced'), /^Eyes every 20 min, long break/);
  assert.equal(text({ sitStand: { enabled: false }, eyes: { enabled: false }, water: { enabled: false }, longBreak: { enabled: false } }, 'balanced'), '');
});

test('working hours are described, overnight and all day too', () => {
  assert.equal(describeShift({ start: '09:00', end: '18:00' }), '9 h session.');
  assert.equal(describeShift({ start: '15:00', end: '00:30' }), '9 h 30 min session, ending after midnight.');
  assert.match(describeShift({ start: '08:00', end: '08:00' }), /all day/);
});
