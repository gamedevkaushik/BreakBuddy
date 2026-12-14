'use strict';

/*
 * Pure pop-up queue rules (no Electron). A newer reminder replaces an older one of the
 * same kind instead of queueing behind it, so ignored pop-ups never pile up.
 * Stand, move and rest are steps of the same cycle: the newer one supersedes the other.
 */

const SLOT = { stand: 'cycle', move: 'cycle', rest: 'cycle' };

function slot(reminder) {
  return SLOT[reminder.kind] || reminder.kind;
}

/**
 * Decide where a new reminder goes.
 * Returns { queue, replaceCurrent }: when replaceCurrent is true, show `reminder` in place
 * of the pop-up on screen; otherwise it was added to the end of `queue`.
 */
function enqueue(queue, current, reminder) {
  const rest = queue.filter((r) => slot(r) !== slot(reminder));
  if (current && slot(current) === slot(reminder)) return { queue: rest, replaceCurrent: true };
  return { queue: [...rest, reminder], replaceCurrent: false };
}

module.exports = { enqueue, slot };
