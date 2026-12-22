'use strict';

// Movements: every built-in one has a picture, your own come every other time, and the ones you switched off stay away.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { MOVES, ANY_MOVE, movesFor, moveAt } = require('../src/content');
const { DRAWINGS, svg } = require('../scripts/make_moves');
const { Scheduler } = require('../src/scheduler');
const { normalize, SETUPS } = require('../src/settings');

const PICTURES = path.join(__dirname, '..', 'assets', 'moves');
const own = (text, place = 'all') => ({ text, place });
const first = (settings, n) => Array.from({ length: n }, (_, i) => moveAt(settings, i));

test('every movement has its own id and an up-to-date picture', () => {
  const ids = MOVES.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ids, 'look-far'].sort(), Object.keys(DRAWINGS).sort());
  assert.deepEqual(fs.readdirSync(PICTURES).sort(), Object.keys(DRAWINGS).map((id) => `${id}.svg`).sort());
  for (const id of Object.keys(DRAWINGS)) {
    const file = fs.readFileSync(path.join(PICTURES, `${id}.svg`), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(file, svg(id), `${id}: run npm run moves`);
    assert.doesNotMatch(file, /undefined|NaN/);
  }
});

test('without your own, every built-in one for the place comes once a round', () => {
  for (const setup of SETUPS) {
    const all = movesFor(setup);
    const round = first(normalize({ setup }), all.length);
    assert.deepEqual(round.map((m) => m.text).sort(), [...all].sort());
    assert.ok(round.every((m) => m.pic));
  }
});

test('every other movement is one of yours, for the place you are in', () => {
  const c = normalize({ setup: 'sitOnly', moves: { own: [own('A'), own('B'), own('Floor work', 'home')] } });
  const got = first(c, 2 * movesFor('sitOnly').length);
  assert.deepEqual(got.filter((_, i) => i % 2 === 0).slice(0, 4), [{ text: 'A', pic: null }, { text: 'B', pic: null }, { text: 'A', pic: null }, { text: 'B', pic: null }]);
  assert.equal(new Set(got.filter((_, i) => i % 2).map((m) => m.text)).size, movesFor('sitOnly').length, 'and the built-in ones still all come');
  assert.ok(!got.some((m) => m.text === 'Floor work'));
  assert.ok(first(normalize({ ...c, setup: 'home' }), 6).some((m) => m.text === 'Floor work'));
});

test('switched off means never; with everything off the break still says something', () => {
  const off = first(normalize({ moves: { hidden: ['squats', 'calf-raises'] } }), 60);
  assert.ok(!off.some((m) => ['squats', 'calf-raises'].includes(m.pic)));
  const hidden = MOVES.map((m) => m.id);
  assert.deepEqual(first(normalize({ moves: { hidden } }), 2), [{ text: ANY_MOVE, pic: null }, { text: ANY_MOVE, pic: null }]);
  assert.deepEqual(first(normalize({ moves: { hidden, own: [own('A')] } }), 2), [{ text: 'A', pic: null }, { text: 'A', pic: null }]);
});

test('the reminder brings the picture; changing the movements restarts no timer', () => {
  const start = new Date(2026, 11, 2, 9, 0, 0);
  const at = (min) => new Date(start.getTime() + min * 60000);
  const base = { setup: 'sitOnly', workHours: { enabled: false }, eyes: { enabled: false }, water: { enabled: false } };
  const s = new Scheduler(normalize(base), start);
  for (let m = 1; m < 30; m += 1) assert.deepEqual(s.tick(at(m), 0).reminders, []);
  s.updateSettings(normalize({ ...base, moves: { own: [own('Band pulls')] } }), at(29));
  const [mine] = s.tick(at(30), 0).reminders;
  assert.equal(mine.pic, null);
  assert.ok(mine.lines.includes('Band pulls'));
  let next = null;
  for (let m = 31; !next; m += 1) [next] = s.tick(at(m), 0).reminders;
  assert.ok(MOVES.some((m) => m.id === next.pic && next.lines.includes(m.text)));
});

test('settings: your movements are tidied, unknown ids and places dropped', () => {
  const n = normalize({ moves: { own: [own('  Band   pulls '), own(''), { text: 5 }, null, own('x'.repeat(500), 'moon')], hidden: ['walk', 'nope', 'walk'] } });
  assert.deepEqual(n.moves.own, [own('Band pulls'), own('x'.repeat(120))]);
  assert.deepEqual(n.moves.hidden, ['walk']);
  assert.equal(normalize({ moves: { own: Array(50).fill(own('A')) } }).moves.own.length, 30);
  assert.deepEqual(normalize({ moves: 'x' }).moves, { own: [], hidden: [] });
});
