'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { enqueue } = require('../src/popupQueue');

const r = (kind, n = 0) => ({ kind, n });

test('first reminder is queued when nothing is on screen', () => {
  assert.deepEqual(enqueue([], null, r('stand')), { queue: [r('stand')], replaceCurrent: false });
});

test('same kind replaces the pop-up on screen', () => {
  assert.deepEqual(enqueue([], r('stand', 1), r('stand', 2)), { queue: [], replaceCurrent: true });
});

test('move supersedes a stand on screen (same cycle)', () => {
  assert.equal(enqueue([], r('stand'), r('move')).replaceCurrent, true);
});

test('a different kind waits, and replaces any older queued one of its kind', () => {
  const q = [r('eyes', 1), r('meal')];
  const out = enqueue(q, r('long'), r('eyes', 2));
  assert.equal(out.replaceCurrent, false);
  assert.deepEqual(out.queue, [r('meal'), r('eyes', 2)]);
});

test('ignored reminders never pile up', () => {
  let queue = [];
  const current = r('long');
  for (let i = 0; i < 20; i += 1) {
    queue = enqueue(queue, current, r(i % 2 ? 'stand' : 'move', i)).queue;
    queue = enqueue(queue, current, r('eyes', i)).queue;
  }
  assert.equal(queue.length, 2);
});
