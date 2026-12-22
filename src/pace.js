'use strict';

/*
 * "How often": one choice that sets the reminder times together, so nobody has to tune each number.
 * Pure (no Electron), tested in test/pace.test.js.
 *
 * It isn't stored: the numbers are the settings, and paceOf() tells which choice they match. Balanced is the
 * defaults. What is switched on or off, the length of long breaks and the "keep going" limits are left alone.
 */

const { DEFAULTS, SETUPS } = require('./settings');

const SETUP_PATHS = {
  sitStand: ['sitStand.sitMin', 'sitStand.standMin', 'sitStand.moveMin'],
  sitOnly: ['cycles.sitOnly.workMin', 'cycles.sitOnly.breakMin'],
  standOnly: ['cycles.standOnly.workMin', 'cycles.standOnly.breakMin'],
  home: ['cycles.home.workMin', 'cycles.home.breakMin'],
};
const SHARED_PATHS = ['eyes.everyMin', 'longBreak.everyMin', 'water.everyMin'];

const get = (o, p) => p.split('.').reduce((x, k) => x[k], o);
function set(o, p, v) {
  const keys = p.split('.');
  const last = keys.pop();
  keys.reduce((x, k) => x[k], o)[last] = v;
}

const PACES = {
  gentle: {
    'sitStand.sitMin': 45,
    'sitStand.standMin': 15,
    'sitStand.moveMin': 3,
    'cycles.sitOnly.workMin': 45,
    'cycles.sitOnly.breakMin': 5,
    'cycles.standOnly.workMin': 45,
    'cycles.standOnly.breakMin': 5,
    'cycles.home.workMin': 35,
    'cycles.home.breakMin': 5,
    'eyes.everyMin': 30,
    'longBreak.everyMin': 180,
    'water.everyMin': 75,
  },
  balanced: Object.fromEntries([...Object.values(SETUP_PATHS).flat(), ...SHARED_PATHS].map((p) => [p, get(DEFAULTS, p)])),
  frequent: {
    'sitStand.sitMin': 15,
    'sitStand.standMin': 6,
    'sitStand.moveMin': 2,
    'cycles.sitOnly.workMin': 20,
    'cycles.sitOnly.breakMin': 2,
    'cycles.standOnly.workMin': 20,
    'cycles.standOnly.breakMin': 4,
    'cycles.home.workMin': 20,
    'cycles.home.breakMin': 3,
    'eyes.everyMin': 20,
    'longBreak.everyMin': 120,
    'water.everyMin': 45,
  },
};

const matches = (settings, pace, paths) => paths.every((p) => get(settings, p) === PACES[pace][p]);

/** 'gentle' | 'balanced' | 'frequent', or 'custom' when the times of the current setup are the user's own. */
function paceOf(settings) {
  const all = [...SETUP_PATHS[settings.setup], ...SHARED_PATHS];
  // Times of something that's switched off don't make it 'custom'. Two choices can then look the same, so every
  // time is compared first: the choice you clicked is the one that shows.
  const on = [
    ...(settings.sitStand.enabled ? SETUP_PATHS[settings.setup] : []),
    ...SHARED_PATHS.filter((p) => settings[p.split('.')[0]].enabled),
  ];
  const names = ['balanced', 'gentle', 'frequent'];
  return names.find((pace) => matches(settings, pace, all)) || names.find((pace) => matches(settings, pace, on)) || 'custom';
}

/**
 * The settings with this pace. It applies to every setup, so it stays when you switch desks, except another
 * setup whose times the user set themselves: those are kept.
 */
function applyPace(settings, pace) {
  const next = structuredClone(settings);
  if (!Object.hasOwn(PACES, pace)) return next;
  const own = (setup) => !Object.keys(PACES).some((p) => matches(settings, p, SETUP_PATHS[setup]));
  const setups = SETUPS.filter((s) => s === settings.setup || !own(s));
  for (const p of [...setups.flatMap((s) => SETUP_PATHS[s]), ...SHARED_PATHS]) set(next, p, PACES[pace][p]);
  return next;
}

module.exports = { PACES, paceOf, applyPace };
