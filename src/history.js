'use strict';

/*
 * Daily history, pure: one record per working day, kept in history.json next to settings.json.
 * Nothing here leaves the computer.
 */

const fs = require('fs');
const path = require('path');

/** What can happen to a reminder on screen. 'auto': it closed by itself when its time was up. */
const OUTCOMES = ['done', 'snoozed', 'kept', 'skipped', 'auto'];
const KINDS = ['stand', 'move', 'rest', 'eyes', 'long', 'meal', 'wrap'];
// Counts of reminders shown (move also counts the standing desk's rest breaks), minutes, and wrap: the end-of-day nudge (0 or 1).
const STAT_KEYS = ['activeMin', 'sitMin', 'standMin', 'stand', 'move', 'eyes', 'long', 'meal', 'away', 'wrap'];

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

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
  return out;
}

/** Add a day; a second record for the same date is added onto the first. Keeps the list sorted by date. */
function addDay(days, record) {
  const rec = normalizeDay(record);
  if (!rec) return days;
  const i = days.findIndex((d) => d.date === rec.date);
  if (i < 0) return [...days, rec].sort((a, b) => (a.date < b.date ? -1 : 1));
  const old = days[i];
  const merged = { ...old, setup: rec.setup || old.setup, responses: emptyResponses() };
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

module.exports = { OUTCOMES, KINDS, emptyResponses, normalizeDay, addDay, prune, dayString, HistoryStore, TodayStore };
