'use strict';

/*
 * How a reminder is shown: corner pop-up, system notification, or a full-screen break.
 * Pure rules (no Electron), tested in test/presentation.test.js.
 *
 * Full-screen breaks are opt-in (settings.fullScreen):
 * - mode 'cover': covers every display and stays on top until you respond. Done and Snooze can be hidden
 *   (fullScreen.showDone / showSnooze) to make you wait for the timer.
 * - mode 'lock': also takes the focus back if you switch away, and no Done or Snooze until the timer ends.
 * Either way an emergency exit (hold for 3 s) is always there while early exits are hidden, and a reminder
 * without a timer (stand, meal) always shows Done: there is nothing to wait for.
 */

/** Which full-screen switch a reminder kind belongs to. The end-of-day nudge and water are never full screen. */
const GROUP = { stand: 'cycle', move: 'cycle', rest: 'cycle', eyes: 'eyes', long: 'long', meal: 'meal' };

/** Longest timer a "Try one" sample may lock the screen for. */
const TEST_MAX_SEC = 15;

/** A full-screen break is announced this long before it starts (fullScreen.headsUp). */
const HEADS_UP_SEC = 30;

/** The delay offered then. */
const HEADS_UP_DELAY_MIN = 5;

/** Hold the emergency exit this long to skip a break. */
const EMERGENCY_HOLD_MS = 3000;

/** Shown under the timer in a full-screen break: why this break matters. */
const WHY = {
  stand: 'Changing position through the day eases the load on your back and keeps you alert.',
  move: 'A few minutes of movement every half hour helps your back, circulation and focus.',
  rest: 'Standing still for a long time strains legs, feet and lower back. Take the weight off.',
  eyes: 'Relaxing your focus on something far away eases eye strain from the screen.',
  long: "Step away properly: walk, drink water, look outside. You'll come back sharper.",
  meal: 'Eat away from the screen and give your eyes and mind a real pause.',
  own: 'Reminders wait. Take the time you need.',
};

const LABEL = {
  stand: 'Posture change',
  move: 'Movement break',
  rest: 'Leg rest',
  eyes: 'Eye break',
  long: 'Long break',
  meal: 'Meal break',
  own: 'Your break',
  water: 'Water',
  wrap: 'End of day',
};

/** The small pop-up before a full-screen break; until (ms) is when the break starts. */
function headsUpCard(reminder, pres, until) {
  return {
    kind: reminder.kind,
    mini: true,
    sticky: true,
    title: pres.label,
    lines: [],
    until,
    choices: [
      { action: 'start', label: 'Start now' },
      ...(pres.headsUpDelay ? [{ action: 'snooze', label: `In ${HEADS_UP_DELAY_MIN} min`, minutes: HEADS_UP_DELAY_MIN }] : []),
    ],
  };
}

function presentation(reminder, settings) {
  // The tiny pop-ups in a call: never full screen, no system notification.
  if (reminder.mini) return { fullScreen: false, popup: true, notify: false, countdownSec: 0 };
  // "Take a break now": always full screen, whatever the settings say about reminders, and one click ends it.
  if (reminder.kind === 'own') {
    return {
      fullScreen: true, popup: false, notify: false, countdownSec: 0, lock: false, showDone: true, showSnooze: false, showKeep: false,
      emergency: false, headsUpSec: 0, headsUpDelay: false, label: LABEL.own, why: WHY.own,
    };
  }
  const fs = settings.fullScreen;
  const style = settings.reminders.style;
  const group = GROUP[reminder.kind];
  const fullScreen = Boolean(group && (fs.enabled ? fs.kinds[group] : false)) || Boolean(reminder.test && reminder.forceFullScreen && group);

  let countdownSec = Number(reminder.countdownSec) || 0;
  if (fullScreen && reminder.test) countdownSec = Math.min(countdownSec, TEST_MAX_SEC);
  const hasTimer = countdownSec > 0;

  if (!fullScreen) {
    return {
      fullScreen: false,
      popup: style === 'popup' || style === 'both',
      notify: style === 'notification' || style === 'both',
      countdownSec,
    };
  }

  const lock = fs.mode === 'lock' && hasTimer;
  // Early exits: what shows while the timer runs. Once it ends, Done always shows.
  const showDone = !hasTimer || (!lock && fs.showDone);
  const showSnooze = !lock && fs.showSnooze;
  return {
    fullScreen: true,
    popup: false,
    notify: false, // the screen is already covered
    countdownSec,
    lock,
    showDone,
    showSnooze,
    showKeep: showSnooze && Boolean(reminder.keepGoing),
    emergency: !showDone, // a way out whenever Done is hidden
    // Samples start at once. Without early exits (or locked) the break can be delayed only once, or it never has to come.
    headsUpSec: fs.headsUp && !reminder.test ? HEADS_UP_SEC : 0,
    headsUpDelay: showSnooze || !reminder.snoozed,
    label: LABEL[reminder.kind] || 'Break',
    why: WHY[reminder.kind] || '',
  };
}

module.exports = { GROUP, TEST_MAX_SEC, EMERGENCY_HOLD_MS, HEADS_UP_SEC, presentation, headsUpCard };
