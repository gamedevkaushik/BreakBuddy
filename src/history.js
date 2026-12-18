'use strict';

/*
 * Daily history, pure: one record per working day, kept in history.json next to settings.json.
 * Nothing here leaves the computer.
 */

const fs = require('fs');
const path = require('path');

/** What can happen to a reminder on screen. 'auto': it closed by itself when its time was up. */
const OUTCOMES = ['done', 'snoozed', 'kept', 'skipped', 'auto'];
// 'sit' and 'posture' are the tiny pop-ups in a call: "Time to sit?" and "Sitting or standing?".
const KINDS = ['stand', 'move', 'rest', 'eyes', 'long', 'meal', 'water', 'wrap', 'sit', 'posture'];
// Counts of reminders shown (move also counts the standing desk's rest breaks), minutes, glasses of water drunk,
// and wrap: the end-of-day nudge (0 or 1). Time in calls has its own minutes (callSit + callStand + callOther), apart from
// sitMin and standMin. callMin is all of it; days from 0.4.0 have only callMin, with the calls inside sitMin and standMin.
const STAT_KEYS = ['activeMin', 'sitMin', 'standMin', 'callMin', 'callSitMin', 'callStandMin', 'callOtherMin', 'breakMin', 'stand', 'move', 'eyes', 'long', 'meal', 'glasses', 'calls', 'away', 'wrap'];

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Reminders put on screen per kind (snoozed ones coming back aren't counted again). */
function emptyShown() {
  return Object.fromEntries(KINDS.map((k) => [k, 0]));
}

function emptyResponses() {
  return Object.fromEntries(KINDS.map((k) => [k, Object.fromEntries(OUTCOMES.map((o) => [o, 0]))]));
}

const count = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const round1 = (v) => Math.round(v * 10) / 10;

/** Clean one day record (possibly old, partial or hand-edited). Returns null if it isn't one. */
function normalizeDay(d) {
  if (!d || typeof d !== 'object' || typeof d.date !== 'string' || !DAY_RE.test(d.date)) return null;
  const out = { date: d.date, setup: typeof d.setup === 'string' ? d.setup.slice(0, 20) : null };
  for (const k of STAT_KEYS) out[k] = k.endsWith('Min') ? round1(count(d[k])) : Math.round(count(d[k]));
  const r = d.responses && typeof d.responses === 'object' ? d.responses : {};
  out.responses = emptyResponses();
  for (const k of KINDS) for (const o of OUTCOMES) out.responses[k][o] = Math.round(count(r[k] && r[k][o]));
  const sh = d.shown && typeof d.shown === 'object' ? d.shown : {};
  out.shown = emptyShown();
  for (const k of KINDS) out.shown[k] = Math.round(count(sh[k]));
  return out;
}

/** Add a day; a second record for the same date is added onto the first. Keeps the list sorted by date. */
function addDay(days, record) {
  const rec = normalizeDay(record);
  if (!rec) return days;
  const i = days.findIndex((d) => d.date === rec.date);
  if (i < 0) return [...days, rec].sort((a, b) => (a.date < b.date ? -1 : 1));
  const old = days[i];
  const merged = { ...old, setup: rec.setup || old.setup, responses: emptyResponses(), shown: emptyShown() };
  for (const k of KINDS) merged.shown[k] = old.shown[k] + rec.shown[k];
  for (const k of STAT_KEYS) merged[k] = k.endsWith('Min') ? round1(old[k] + rec[k]) : old[k] + rec[k];
  for (const k of KINDS) for (const o of OUTCOMES) merged.responses[k][o] = old.responses[k][o] + rec.responses[k][o];
  return days.map((d, j) => (j === i ? merged : d));
}

/** Local calendar date as YYYY-MM-DD. */
function dayString(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Drop days older than keepDays before today. */
function prune(days, keepDays, today = new Date()) {
  const cut = new Date(today.getFullYear(), today.getMonth(), today.getDate() - keepDays);
  const cutStr = dayString(cut);
  return days.filter((d) => d.date > cutStr);
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** history.json: { version: 1, days: [...] } */
class HistoryStore {
  constructor(dir) {
    this.file = path.join(dir, 'history.json');
    this.days = [];
  }

  load() {
    const data = readJson(this.file);
    const list = data && Array.isArray(data.days) ? data.days : [];
    this.days = list.reduce((acc, d) => addDay(acc, d), []);
    return this.days;
  }

  add(records, keepDays, today = new Date()) {
    if (!records.length) return this.days;
    let days = this.days;
    for (const r of records) days = addDay(days, r);
    this.days = prune(days, keepDays, today);
    this.save();
    return this.days;
  }

  clear() {
    this.days = [];
    this.save();
  }

  save() {
    writeJsonAtomic(this.file, { version: 1, days: this.days });
  }
}

/** today.json: the scheduler's state, so a restart, crash or update doesn't lose the day so far. */
class TodayStore {
  constructor(dir) {
    this.file = path.join(dir, 'today.json');
  }

  load() {
    return readJson(this.file);
  }

  save(snapshot) {
    writeJsonAtomic(this.file, snapshot);
  }
}

// ------------------------------------------------------------------ reports

/** Parse YYYY-MM-DD as a local date (noon, so DST changes never move it to another day). */
function parseDay(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n, 12);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = MONTHS.map((m) => m.slice(0, 3));

/**
 * The dates of a report period. kind 'week' (Monday to Sunday) or 'month'; offset 0 is the
 * current one, -1 the one before, and so on.
 */
function period(kind, offset, today = new Date()) {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
  let from;
  let to;
  let label;
  if (kind === 'month') {
    from = new Date(t.getFullYear(), t.getMonth() + offset, 1, 12);
    to = new Date(from.getFullYear(), from.getMonth() + 1, 0, 12);
    label = `${MONTHS[from.getMonth()]} ${from.getFullYear()}`;
  } else {
    const monday = addDays(t, -((t.getDay() + 6) % 7));
    from = addDays(monday, offset * 7);
    to = addDays(from, 6);
    const range =
      from.getMonth() === to.getMonth()
        ? `${SHORT[from.getMonth()]} ${from.getDate()} – ${to.getDate()}`
        : `${SHORT[from.getMonth()]} ${from.getDate()} – ${SHORT[to.getMonth()]} ${to.getDate()}`;
    label = offset === 0 ? `This week, ${range}` : offset === -1 ? `Last week, ${range}` : range;
  }
  const dates = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(dayString(d));
  return { kind: kind === 'month' ? 'month' : 'week', offset, label, from: dates[0], to: dates[dates.length - 1], dates };
}

/** The rows of the "What you did with your reminders" table, in this order. */
const REPORT_GROUPS = [
  { id: 'stand', label: 'Stand-ups', kinds: ['stand'] },
  { id: 'move', label: 'Movement breaks', kinds: ['move', 'rest'] },
  { id: 'eyes', label: 'Eye breaks', kinds: ['eyes'] },
  { id: 'long', label: 'Long breaks', kinds: ['long'] },
  { id: 'meal', label: 'Meal breaks', kinds: ['meal'] },
  { id: 'water', label: 'Water', kinds: ['water'] },
  { id: 'posture', label: 'Sit or stand, in calls', kinds: ['sit', 'posture'] },
];

/**
 * Everything the History tab shows for one period: a row per date (days without a record are zero),
 * totals, and per kind of reminder how many were shown and what happened to them. "No answer" is
 * what's left: reminders that were replaced by a newer one, came as a notification only, or were
 * still open when the app quit. A snoozed reminder comes back, so it counts as shown once more.
 */
function report(days, kind, offset, today = new Date()) {
  const p = period(kind, offset, today);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const todayStr = dayString(today);
  const rows = p.dates.map((date) => {
    const d = byDate.get(date);
    const activeMin = d ? d.activeMin : 0;
    const sitMin = d ? Math.min(d.sitMin, activeMin) : 0;
    const standMin = d ? Math.min(d.standMin, activeMin - sitMin) : 0;
    // The calls' own share of the day: next to sitting and standing, not part of them.
    const callOwnMin = d ? round1(Math.min(d.callSitMin + d.callStandMin + d.callOtherMin, activeMin - sitMin - standMin)) : 0;
    return {
      date,
      future: date > todayStr,
      activeMin,
      sitMin,
      standMin,
      otherMin: round1(Math.max(0, activeMin - sitMin - standMin - callOwnMin)),
      callOwnMin,
      callSitMin: d ? d.callSitMin : 0,
      callStandMin: d ? d.callStandMin : 0,
      glasses: d ? d.glasses : 0,
      callMin: d ? Math.min(d.callMin, activeMin) : 0,
      calls: d ? d.calls : 0,
      breakMin: d ? d.breakMin : 0, // on breaks, next to (not part of) the active time
    };
  });
  const inPeriod = p.dates.map((date) => byDate.get(date)).filter(Boolean);
  const sum = (f) => inPeriod.reduce((a, d) => a + f(d), 0);
  const daysActive = inPeriod.filter((d) => d.activeMin >= 1).length;
  const totals = {
    activeMin: round1(sum((d) => d.activeMin)),
    sitMin: round1(sum((d) => d.sitMin)),
    standMin: round1(sum((d) => d.standMin)),
    daysActive,
    avgActiveMin: daysActive ? round1(sum((d) => d.activeMin) / daysActive) : 0,
    away: sum((d) => d.away),
    glasses: sum((d) => d.glasses),
    avgGlasses: daysActive ? round1(sum((d) => d.glasses) / daysActive) : 0,
    callMin: round1(sum((d) => d.callMin)),
    callSitMin: round1(sum((d) => d.callSitMin)),
    callStandMin: round1(sum((d) => d.callStandMin)),
    calls: sum((d) => d.calls),
    breakMin: round1(sum((d) => d.breakMin)),
  };
  const groups = REPORT_GROUPS.map((g) => {
    const row = { id: g.id, label: g.label, shown: 0 };
    for (const o of OUTCOMES) row[o] = 0;
    for (const d of inPeriod) {
      for (const k of g.kinds) {
        row.shown += d.shown[k];
        for (const o of OUTCOMES) row[o] += d.responses[k][o];
      }
    }
    const answered = OUTCOMES.reduce((a, o) => a + row[o], 0);
    row.noAnswer = Math.max(0, row.shown + row.snoozed - answered);
    return row;
  });
  // Breaks: movement, long and meal breaks put on screen, and how many were marked Done.
  const breakGroups = groups.filter((g) => ['move', 'long', 'meal'].includes(g.id));
  totals.breaksShown = breakGroups.reduce((a, g) => a + g.shown, 0);
  totals.breaksDone = breakGroups.reduce((a, g) => a + g.done, 0);
  const earliest = days.length ? days[0].date : null;
  return {
    ...p,
    rows,
    totals,
    groups,
    hasEarlier: Boolean(earliest && earliest < p.from),
    hasLater: offset < 0,
  };
}

module.exports = {
  OUTCOMES,
  KINDS,
  REPORT_GROUPS,
  emptyShown,
  emptyResponses,
  normalizeDay,
  addDay,
  prune,
  dayString,
  parseDay,
  period,
  report,
  HistoryStore,
  TodayStore,
};
