'use strict';

const fs = require('fs');
const path = require('path');
const { MOVES } = require('./content');
const { ACTIONS, defaultKeys, validKeys } = require('./shortcuts');

const DEFAULTS = Object.freeze({
  version: 1,
  firstRunDone: false,
  // Where the user is working now: sitStand (sit-stand desk), sitOnly, standOnly, home (sofa, bed, any chair).
  setup: 'sitStand',
  // Every place they work (always includes `setup`). With more than one, askPlace asks which at the start of the working day.
  places: ['sitStand'],
  askPlace: true,
  workHours: { enabled: true, days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' },
  sitStand: { enabled: true, sitMin: 20, standMin: 8, moveMin: 2, continueMin: 10, graceMin: 5, maxSitMin: 60, maxStandMin: 45 },
  // Cycle for the single-posture setups: work posture for workMin, then a break of breakMin.
  cycles: {
    sitOnly: { workMin: 30, breakMin: 3, continueMin: 10, maxMin: 60 },
    standOnly: { workMin: 30, breakMin: 5, continueMin: 10, maxMin: 60 },
    home: { workMin: 25, breakMin: 3, continueMin: 10, maxMin: 45 },
  },
  // combine: an eye break waits for a stand / move / rest reminder that comes soon and is part of it.
  eyes: { enabled: true, everyMin: 20, combine: true },
  longBreak: { enabled: true, everyMin: 150, durationMin: 10 },
  meals: [{ time: '13:00', label: 'Lunch' }],
  // Water: a reminder every everyMin until the day's goal (glasses) is reached.
  water: { enabled: true, everyMin: 60, goal: 8 },
  // Calls and meetings: reminders wait while an app is using the microphone (nothing is recorded).
  // ignoreApps: apps never counted as a call (Windows and Linux name the app; e.g. a noise-cancelling tool).
  // Tiny pop-ups during a call: askPosture (sit-stand desk: do you sit or stand?) and water. Everything else waits.
  calls: { enabled: true, askPosture: true, water: true, ignoreApps: [] },
  idle: { resetMin: 5, longBreakMin: 10 },
  workdayNudge: { enabled: true, hours: 9 },
  // screen: where the pop-up shows, 'active' (the display with the mouse) or 'main'. snoozeMin: the Snooze button.
  reminders: { style: 'popup', sound: true, screen: 'active', snoozeMin: 5 },
  // Movements (content.js): yours ({ text, place: 'all' or a setup }), and the ids of built-in ones you don't want.
  moves: { own: [], hidden: [] },
  // Opt-in full-screen breaks. headsUp: a small pop-up 30 s before one, to finish what you're doing or delay it. mode: 'cover' (stays on top until you respond) or 'lock' (until the timer ends).
  fullScreen: {
    enabled: false,
    mode: 'cover',
    kinds: { cycle: true, eyes: false, long: true, meal: false },
    showDone: true,
    showSnooze: true,
    headsUp: true,
  },
  // Keyboard shortcuts that work in every app (shortcuts.js); '' = none.
  shortcuts: { enabled: false, ...defaultKeys() },
  startAtLogin: true,
  // macOS only: the time to the next reminder beside the menu bar icon.
  tray: { countdown: false },
  // Daily check for a newer release on GitHub (notify only; nothing is downloaded or sent about you).
  updates: { autoCheck: true },
  // Daily history (history.json, on this computer only): days older than keepDays are removed.
  history: { keepDays: 365 },
});

/** The choices offered in Settings; anything else is moved to the nearest one. */
const KEEP_DAYS = [90, 180, 365, 730, 1825];

const SETUPS = ['sitStand', 'sitOnly', 'standOnly', 'home'];

/** Minutes offered for Snooze. */
const SNOOZE_CHOICES = [5, 10, 15, 30];

const MAX_OWN_MOVES = 30;
const MAX_MOVE_LENGTH = 120;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

function num(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function bool(v, def) {
  return typeof v === 'boolean' ? v : def;
}

function nearest(list, v) {
  return list.reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) ? x : best), list[0]);
}

function time(v, def) {
  return typeof v === 'string' && TIME_RE.test(v) ? v : def;
}

/** Merge anything (possibly old, partial or hand-edited) onto the defaults and clamp it. */
function normalize(input) {
  const d = DEFAULTS;
  const i = input && typeof input === 'object' ? input : {};
  const g = (k) => (i[k] && typeof i[k] === 'object' ? i[k] : {});

  const wh = g('workHours');
  const days = Array.isArray(wh.days)
    ? [...new Set(wh.days.map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort()
    : d.workHours.days.slice();

  const meals = Array.isArray(i.meals)
    ? i.meals
        .filter((m) => m && TIME_RE.test(m.time))
        .slice(0, 8)
        .map((m) => ({ time: m.time, label: String(m.label || 'Meal').slice(0, 40) }))
    : clone(d.meals);

  const setup = SETUPS.includes(i.setup) ? i.setup : d.setup;

  const style = ['popup', 'notification', 'both'].includes(g('reminders').style)
    ? g('reminders').style
    : d.reminders.style;

  const ss = g('sitStand');
  const sitStand = {
    enabled: bool(ss.enabled, d.sitStand.enabled),
    sitMin: num(ss.sitMin, d.sitStand.sitMin, 5, 120),
    standMin: num(ss.standMin, d.sitStand.standMin, 1, 60),
    moveMin: num(ss.moveMin, d.sitStand.moveMin, 1, 15),
    continueMin: num(ss.continueMin, d.sitStand.continueMin, 5, 30),
    graceMin: num(ss.graceMin, d.sitStand.graceMin, 1, 30),
  };
  // The limits can never be shorter than the normal sit / stand time.
  sitStand.maxSitMin = Math.max(sitStand.sitMin, num(ss.maxSitMin, d.sitStand.maxSitMin, 10, 240));
  sitStand.maxStandMin = Math.max(sitStand.standMin, num(ss.maxStandMin, d.sitStand.maxStandMin, 5, 120));

  const cycles = {};
  for (const name of ['sitOnly', 'standOnly', 'home']) {
    const c = g('cycles')[name] && typeof g('cycles')[name] === 'object' ? g('cycles')[name] : {};
    const dc = d.cycles[name];
    const workMin = num(c.workMin, dc.workMin, 10, 120);
    cycles[name] = {
      workMin,
      breakMin: num(c.breakMin, dc.breakMin, 1, 15),
      continueMin: num(c.continueMin, dc.continueMin, 5, 30),
      maxMin: Math.max(workMin, num(c.maxMin, dc.maxMin, 10, 240)),
    };
  }

  return {
    version: 1,
    firstRunDone: bool(i.firstRunDone, false),
    setup,
    places: SETUPS.filter((p) => p === setup || (Array.isArray(i.places) && i.places.includes(p))),
    askPlace: bool(i.askPlace, d.askPlace),
    workHours: {
      enabled: bool(wh.enabled, d.workHours.enabled),
      days,
      start: time(wh.start, d.workHours.start),
      end: time(wh.end, d.workHours.end),
    },
    sitStand,
    cycles,
    eyes: {
      enabled: bool(g('eyes').enabled, d.eyes.enabled),
      everyMin: num(g('eyes').everyMin, d.eyes.everyMin, 5, 120),
      combine: bool(g('eyes').combine, d.eyes.combine),
    },
    longBreak: {
      enabled: bool(g('longBreak').enabled, d.longBreak.enabled),
      everyMin: num(g('longBreak').everyMin, d.longBreak.everyMin, 30, 480),
      durationMin: num(g('longBreak').durationMin, d.longBreak.durationMin, 1, 60),
    },
    meals,
    water: {
      enabled: bool(g('water').enabled, d.water.enabled),
      everyMin: num(g('water').everyMin, d.water.everyMin, 15, 240),
      goal: num(g('water').goal, d.water.goal, 1, 20),
    },
    calls: {
      enabled: bool(g('calls').enabled, d.calls.enabled),
      askPosture: bool(g('calls').askPosture, d.calls.askPosture),
      water: bool(g('calls').water, d.calls.water),
      ignoreApps: Array.isArray(g('calls').ignoreApps)
        ? g('calls')
            .ignoreApps.filter((a) => typeof a === 'string' && a.trim())
            .map((a) => a.trim().slice(0, 60))
            .filter((a, i, all) => all.findIndex((b) => b.toLowerCase() === a.toLowerCase()) === i)
            .slice(0, 20)
        : [],
    },
    idle: {
      resetMin: num(g('idle').resetMin, d.idle.resetMin, 1, 60),
      longBreakMin: num(g('idle').longBreakMin, d.idle.longBreakMin, 1, 120),
    },
    workdayNudge: {
      enabled: bool(g('workdayNudge').enabled, d.workdayNudge.enabled),
      hours: num(g('workdayNudge').hours, d.workdayNudge.hours, 1, 16),
    },
    reminders: {
      style,
      sound: bool(g('reminders').sound, d.reminders.sound),
      screen: ['active', 'main'].includes(g('reminders').screen) ? g('reminders').screen : d.reminders.screen,
      snoozeMin: nearest(SNOOZE_CHOICES, num(g('reminders').snoozeMin, d.reminders.snoozeMin, 1, 60)),
    },
    moves: {
      own: (Array.isArray(g('moves').own) ? g('moves').own : [])
        .filter((m) => m && typeof m.text === 'string' && m.text.trim())
        .slice(0, MAX_OWN_MOVES)
        .map((m) => ({ text: m.text.trim().replace(/\s+/g, ' ').slice(0, MAX_MOVE_LENGTH), place: SETUPS.includes(m.place) ? m.place : 'all' })),
      hidden: MOVES.map((m) => m.id).filter((id) => Array.isArray(g('moves').hidden) && g('moves').hidden.includes(id)),
    },
    fullScreen: {
      enabled: bool(g('fullScreen').enabled, d.fullScreen.enabled),
      mode: ['cover', 'lock'].includes(g('fullScreen').mode) ? g('fullScreen').mode : d.fullScreen.mode,
      kinds: Object.fromEntries(
        Object.keys(d.fullScreen.kinds).map((k) => {
          const kinds = g('fullScreen').kinds;
          return [k, bool(kinds && typeof kinds === 'object' ? kinds[k] : undefined, d.fullScreen.kinds[k])];
        }),
      ),
      showDone: bool(g('fullScreen').showDone, d.fullScreen.showDone),
      showSnooze: bool(g('fullScreen').showSnooze, d.fullScreen.showSnooze),
      headsUp: bool(g('fullScreen').headsUp, d.fullScreen.headsUp),
    },
    shortcuts: {
      enabled: bool(g('shortcuts').enabled, d.shortcuts.enabled),
      ...Object.fromEntries(ACTIONS.map((a) => [a, g('shortcuts')[a] === '' || validKeys(g('shortcuts')[a]) ? g('shortcuts')[a] : d.shortcuts[a]])),
    },
    startAtLogin: bool(i.startAtLogin, d.startAtLogin),
    tray: { countdown: bool(g('tray').countdown, d.tray.countdown) },
    updates: { autoCheck: bool(g('updates').autoCheck, d.updates.autoCheck) },
    history: { keepDays: nearest(KEEP_DAYS, num(g('history').keepDays, d.history.keepDays, 1, 100000)) },
  };
}

class SettingsStore {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    this.data = normalize(null);
  }

  load() {
    try {
      this.data = normalize(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      this.data = normalize(null);
    }
    return this.data;
  }

  save(next) {
    this.data = normalize(next);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    return this.data;
  }
}

module.exports = { DEFAULTS, SETUPS, KEEP_DAYS, SNOOZE_CHOICES, normalize, SettingsStore };
