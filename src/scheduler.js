'use strict';

/*
 * Pure reminder logic: no Electron, no timers. The app calls tick(now, idleSeconds)
 * every few seconds and shows whatever reminders it returns.
 */

const { movesFor, tipsFor } = require('./content');
const { OUTCOMES, KINDS, emptyShown, emptyResponses, dayString } = require('./history');

const MIN = 60 * 1000;
/** Reminders wait at most this long for one call: an app that keeps the microphone on all day mustn't stop them for good. */
const CALL_MAX_MIN = 180;

function parseHM(s) {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
}

function minuteOfDay(d) {
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

function isWorkingTime(settings, now) {
  const wh = settings.workHours;
  if (!wh.enabled) return true;
  const t = minuteOfDay(now);
  const s = parseHM(wh.start);
  const e = parseHM(wh.end);
  const day = now.getDay();
  const prev = (day + 6) % 7;
  if (s === e) return wh.days.includes(day); // whole day
  if (s < e) return wh.days.includes(day) && t >= s && t < e;
  // overnight shift, e.g. 15:00 -> 00:30: belongs to the day it started
  return (wh.days.includes(day) && t >= s) || (wh.days.includes(prev) && t < e);
}

/** The calendar day a working session belongs to; an overnight shift belongs to the day it started. */
function shiftDayKey(settings, now) {
  const wh = settings.workHours;
  const d = new Date(now.getTime());
  if (wh.enabled) {
    const s = parseHM(wh.start);
    const e = parseHM(wh.end);
    const prev = (now.getDay() + 6) % 7;
    if (s > e && minuteOfDay(now) < e && wh.days.includes(prev)) d.setDate(d.getDate() - 1);
  }
  return dayString(d);
}

function sameJSON(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Item n of a list, stepping through it with a stride that visits every item once per round,
 * so movements for the same body part (listed together) don't come back to back.
 */
function rotate(list, n) {
  const len = list.length;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const stride = [7, 5, 3, 1].find((k) => gcd(k, len) === 1);
  return list[(n * stride) % len];
}

/** Wording of the break reminder in the single-posture setups. */
function breakCopy(setup, breakMin) {
  return {
    sitOnly: { title: `Stand up and move: ${breakMin} min`, after: 'Then sit back down.' },
    home: { title: `Get up and move: ${breakMin} min`, after: 'When you sit back down, try a different spot or position.' },
    standOnly: { title: `Rest your legs: ${breakMin} min`, before: 'Sit or perch if you can, or walk: take the weight off your feet.' },
  }[setup];
}

function fmtMin(m) {
  const v = Math.max(0, Math.ceil(m));
  if (v >= 60) return `${Math.floor(v / 60)}h ${String(v % 60).padStart(2, '0')}m`;
  return `${v}m`;
}

class Scheduler {
  constructor(settings, now = new Date()) {
    this.settings = settings;
    this.state = {
      phase: 'sit',
      phaseStart: now,
      phaseDue: now,
      autoFrom: null, // the posture the last automatic switch left, so "I kept sitting/standing" can undo it
      lastEye: now,
      lastLong: now,
      lastWater: now,
      lastOther: null, // when a reminder other than water last went on screen
      call: null, // { since, app, countedMin }: in a call or meeting, reminders wait
      lastCall: null, // { start, end, min, tooLong }: the call that just ended, for the catch-up reminder
      callCapped: null, // start time (ms) of the call that reached CALL_MAX_MIN: no longer held for
      lastTick: now,
      pausedUntil: null,
      pausedForSession: false,
      offHours: false,
      awaySince: null,
      snoozed: [],
      shiftId: 0,
      shiftKey: null,
      mealsShown: new Set(),
      wrapShown: false,
      stretchIdx: 0,
      tipIdx: 0,
      stats: Scheduler.emptyStats(),
      closedDays: [], // finished days waiting to go into the history
    };
    this.enterPhase(this.workPosture(), now);
  }

  static emptyStats() {
    // Counts are reminders shown; responses say what happened to them (see history.js).
    return {
      activeMin: 0,
      sitMin: 0,
      standMin: 0,
      callMin: 0,
      calls: 0,
      stand: 0,
      move: 0,
      eyes: 0,
      long: 0,
      meal: 0,
      glasses: 0,
      away: 0,
      shown: emptyShown(),
      responses: emptyResponses(),
    };
  }

  /** What the user did with a reminder on screen: done | snoozed | kept | skipped | auto. "Try one" samples don't count. */
  recordResponse(reminder, outcome, now = new Date()) {
    if (!reminder || reminder.test || !OUTCOMES.includes(outcome)) return false;
    const r = this.state.stats.responses[reminder.kind];
    if (!r) return false;
    r[outcome] += 1;
    if (reminder.kind === 'water' && outcome === 'done') this.drankWater(now);
    return true;
  }

  /** A glass of water, from the pop-up's "Drank a glass" or the tray. The next reminder is a full interval away. */
  drankWater(now = new Date()) {
    this.state.stats.glasses += 1;
    this.state.lastWater = now;
  }

  /** Glasses so far today and the goal, or null when water reminders are off. */
  water() {
    const w = this.settings.water;
    return w.enabled ? { glasses: this.state.stats.glasses, goal: w.goal } : null;
  }

  /** Today's record for the history, or null if nothing happened. */
  dayRecord() {
    const st = this.state;
    const s = st.stats;
    if (!st.shiftKey || s.activeMin < 1) return null;
    return { date: st.shiftKey, setup: this.settings.setup, ...s, wrap: st.wrapShown ? 1 : 0 };
  }

  /** Days that ended since the last call, for the history. */
  takeClosedDays() {
    const days = this.state.closedDays;
    this.state.closedDays = [];
    return days;
  }

  /** "Clear history": today's totals start again from zero. Timers are left alone. */
  clearToday() {
    this.state.stats = Scheduler.emptyStats();
    this.state.closedDays = [];
  }

  /** Everything needed to carry on after a restart, crash or update, as plain JSON. */
  snapshot(now = new Date()) {
    const st = this.state;
    const t = (d) => (d ? d.toISOString() : null);
    return {
      version: 1,
      savedAt: now.toISOString(),
      state: {
        ...st,
        phaseStart: t(st.phaseStart),
        phaseDue: t(st.phaseDue),
        autoFrom: st.autoFrom ? { ...st.autoFrom, start: t(st.autoFrom.start) } : null,
        lastEye: t(st.lastEye),
        lastLong: t(st.lastLong),
        lastWater: t(st.lastWater),
        lastOther: t(st.lastOther),
        lastTick: t(st.lastTick),
        pausedUntil: t(st.pausedUntil),
        awaySince: t(st.awaySince),
        snoozed: st.snoozed.map((s) => ({ due: t(s.due), reminder: s.reminder })),
        mealsShown: [...st.mealsShown],
      },
    };
  }

  /**
   * A scheduler that carries on from a snapshot. The time the app wasn't running counts like time
   * asleep: a short gap (an update) keeps the timers, a long one restarts them, and a new day closes
   * the old one into the history. Anything unreadable starts fresh.
   */
  static restore(settings, snap, now = new Date()) {
    const fresh = new Scheduler(settings, now);
    try {
      if (!snap || snap.version !== 1 || !snap.state || typeof snap.state !== 'object') return fresh;
      const s = snap.state;
      const date = (v, def) => {
        const d = v ? new Date(v) : null;
        return d && !Number.isNaN(d.getTime()) ? d : def;
      };
      const st = fresh.state;
      const phases = ['sit', 'stand', 'move', 'rest'];
      if (phases.includes(s.phase)) st.phase = s.phase;
      st.phaseStart = date(s.phaseStart, now);
      st.phaseDue = date(s.phaseDue, now);
      st.autoFrom = s.autoFrom && phases.includes(s.autoFrom.phase) && date(s.autoFrom.start, null)
        ? { phase: s.autoFrom.phase, start: date(s.autoFrom.start), counted: s.autoFrom.counted === 'stand' ? 'stand' : 'move' }
        : null;
      st.lastEye = date(s.lastEye, now);
      st.lastLong = date(s.lastLong, now);
      st.lastWater = date(s.lastWater, now);
      st.lastOther = date(s.lastOther, null);
      st.call = null; // detection starts again after a restart
      st.lastCall = null;
      st.callCapped = null;
      st.lastTick = date(s.lastTick, now) > now ? now : date(s.lastTick, now);
      st.pausedUntil = date(s.pausedUntil, null);
      st.pausedForSession = s.pausedForSession === true;
      st.offHours = s.offHours === true;
      st.awaySince = date(s.awaySince, null);
      st.snoozed = Array.isArray(s.snoozed)
        ? s.snoozed.filter((x) => x && x.reminder && date(x.due, null)).map((x) => ({ due: date(x.due), reminder: x.reminder }))
        : [];
      st.shiftId = Number.isInteger(s.shiftId) ? s.shiftId : 0;
      st.shiftKey = typeof s.shiftKey === 'string' ? s.shiftKey : null;
      st.mealsShown = new Set(Array.isArray(s.mealsShown) ? s.mealsShown.filter((m) => typeof m === 'string') : []);
      st.wrapShown = s.wrapShown === true;
      st.stretchIdx = Number.isInteger(s.stretchIdx) ? s.stretchIdx : 0;
      st.tipIdx = Number.isInteger(s.tipIdx) ? s.tipIdx : 0;
      const stats = Scheduler.emptyStats();
      const old = s.stats && typeof s.stats === 'object' ? s.stats : {};
      for (const k of Object.keys(stats)) {
        if (k !== 'responses' && k !== 'shown' && Number.isFinite(old[k]) && old[k] >= 0) stats[k] = old[k];
      }
      for (const kind of KINDS) {
        const v = old.shown && old.shown[kind];
        if (Number.isInteger(v) && v >= 0) stats.shown[kind] = v;
      }
      for (const kind of Object.keys(stats.responses)) {
        for (const o of OUTCOMES) {
          const v = old.responses && old.responses[kind] && old.responses[kind][o];
          if (Number.isInteger(v) && v >= 0) stats.responses[kind][o] = v;
        }
      }
      st.stats = stats;
      st.closedDays = Array.isArray(s.closedDays) ? s.closedDays : [];
      // The setup may have changed in the meantime (a hand-edited settings file): its cycle starts again.
      const allowed = fresh.isSingle() ? [fresh.workPosture(), fresh.breakPhase()] : ['sit', 'stand', 'move'];
      if (!allowed.includes(st.phase)) {
        fresh.enterPhase(fresh.workPosture(), now);
        st.autoFrom = null;
      }
      return fresh;
    } catch {
      return new Scheduler(settings, now);
    }
  }

  /** Apply new settings. Only the timers whose own settings changed restart. */
  updateSettings(settings, now = new Date()) {
    const prev = this.settings;
    const st = this.state;
    this.settings = settings;
    const cycleKeys = (c) => {
      const ss = c.sitStand;
      const single = c.setup === 'sitStand' ? null : [c.cycles[c.setup].workMin, c.cycles[c.setup].breakMin];
      return [c.setup, ss.enabled, ss.sitMin, ss.standMin, ss.moveMin, single];
    };
    if (!sameJSON(cycleKeys(prev), cycleKeys(settings))) {
      this.enterPhase(this.workPosture(), now);
      st.autoFrom = null;
      this.dropSnoozedCycle();
    }
    if (!sameJSON(prev.eyes, settings.eyes)) st.lastEye = now;
    if (prev.longBreak.enabled !== settings.longBreak.enabled || prev.longBreak.everyMin !== settings.longBreak.everyMin) {
      st.lastLong = now;
    }
    if (prev.water.enabled !== settings.water.enabled || prev.water.everyMin !== settings.water.everyMin) st.lastWater = now;
  }

  /** True for the setups with one working posture (sitting desk, standing desk, home). */
  isSingle() {
    return this.settings.setup !== 'sitStand';
  }

  /** The posture you work in between breaks. Sit-stand alternates and starts sitting. */
  workPosture() {
    return this.settings.setup === 'standOnly' ? 'stand' : 'sit';
  }

  /** Break phase of the single-posture setups. */
  breakPhase() {
    return this.settings.setup === 'standOnly' ? 'rest' : 'move';
  }

  isBreakPhase(phase = this.state.phase) {
    return phase === 'move' || phase === 'rest';
  }

  singleCycle() {
    return this.settings.cycles[this.settings.setup];
  }

  continueMin() {
    return this.isSingle() ? this.singleCycle().continueMin : this.settings.sitStand.continueMin;
  }

  phaseLen(phase) {
    if (this.isSingle()) {
      const c = this.singleCycle();
      return phase === this.workPosture() ? c.workMin : c.breakMin;
    }
    const ss = this.settings.sitStand;
    return { sit: ss.sitMin, stand: ss.standMin, move: ss.moveMin }[phase];
  }

  phaseMax(phase) {
    if (this.isSingle()) {
      const c = this.singleCycle();
      return phase === this.workPosture() ? c.maxMin : c.breakMin;
    }
    const ss = this.settings.sitStand;
    return { sit: ss.maxSitMin, stand: ss.maxStandMin, move: ss.moveMin }[phase];
  }

  enterPhase(phase, now, start = now) {
    const st = this.state;
    st.phase = phase;
    st.phaseStart = start;
    st.phaseDue = new Date(start.getTime() + this.phaseLen(phase) * MIN);
  }

  reset(now, includeLong = false) {
    const st = this.state;
    this.enterPhase(this.workPosture(), now);
    st.autoFrom = null;
    st.lastEye = now;
    if (includeLong) {
      st.lastLong = now;
      st.lastWater = now; // a long break or meal is a chance to drink too
    }
  }

  newShift(now, resetTimers = true) {
    const st = this.state;
    const record = this.dayRecord();
    if (record) st.closedDays.push(record);
    st.shiftId += 1;
    st.mealsShown = new Set();
    st.wrapShown = false;
    st.pausedForSession = false;
    st.stats = Scheduler.emptyStats();
    st.lastWater = now;
    if (resetTimers) this.reset(now, true);
  }

  pause(until, now = new Date()) {
    this.state.pausedUntil = until;
    this.state.pausedForSession = false;
    this.state.snoozed = [];
    this.state.lastTick = now;
  }

  pauseForSession(now = new Date()) {
    this.state.pausedUntil = null;
    this.state.pausedForSession = true;
    this.state.snoozed = [];
    this.state.lastTick = now;
  }

  resume(now = new Date()) {
    this.state.pausedUntil = null;
    this.state.pausedForSession = false;
    this.reset(now, false);
  }

  tookBreak(now = new Date()) {
    this.state.stats.away += 1;
    this.reset(now, true);
  }

  snooze(reminder, minutes, now = new Date()) {
    this.state.snoozed.push({ due: new Date(now.getTime() + minutes * MIN), reminder });
  }

  /**
   * From call detection (main.js): the call now ({ since, app }) or null. While in a call no reminder
   * shows and time without typing isn't time away. When it ends, the next reminder says how long it was.
   */
  setCall(call, now = new Date(), endedAt = now) {
    const st = this.state;
    if (call) {
      const since = call.since || now;
      if (st.callCapped === since.getTime()) return; // this call already reached the limit
      if (!st.call) st.call = { since, app: call.app || null, countedMin: 0 };
      else if (call.app && !st.call.app) st.call.app = call.app;
      if ((now - st.call.since) / MIN >= CALL_MAX_MIN) {
        // Reminders come back; the next one says why.
        st.callCapped = st.call.since.getTime();
        this.endCall(now, true);
      }
      return;
    }
    st.callCapped = null;
    if (st.call) this.endCall(endedAt instanceof Date && endedAt <= now ? endedAt : now, false);
  }

  endCall(end, tooLong) {
    const st = this.state;
    if (st.call.countedMin > 0) {
      st.stats.calls += 1;
      st.lastCall = { start: st.call.since, end, min: Math.max(0, (end - st.call.since) / MIN), tooLong };
    }
    st.call = null;
  }

  /** "Not in a call" (a false alarm): it never happened. */
  cancelCall() {
    const st = this.state;
    if (!st.call) return false;
    st.stats.callMin = Math.max(0, st.stats.callMin - st.call.countedMin);
    st.call = null;
    return true;
  }

  inCall() {
    return Boolean(this.state.call);
  }

  isPaused() {
    return Boolean(this.state.pausedUntil || this.state.pausedForSession);
  }

  /** Returns { reminders: [...], mode } */
  tick(now = new Date(), idleSeconds = 0) {
    const result = this.step(now, idleSeconds);
    // After a call: the first reminder says how long it was. Nothing came due within 5 minutes: forget it.
    const lc = this.state.lastCall;
    if (lc && result.reminders.length) {
      const r = result.reminders[0];
      const intro = lc.tooLong
        ? [
            `Reminders waited ${fmtMin(lc.min)} for a call, the most they wait.`,
            'Not in a call? An app may be keeping your microphone or camera on: see Settings → Reminders.',
          ]
        : [`You were in a call for ${fmtMin(lc.min)}.`];
      result.reminders[0] = { ...r, lines: [...intro, ...r.lines] };
      this.state.lastCall = null;
    } else if (lc && (now - lc.end) / MIN > 5) {
      this.state.lastCall = null;
    }
    // Count what goes on screen; a snoozed reminder coming back was already counted.
    for (const r of result.reminders) {
      if (!r.snoozed && r.kind in this.state.stats.shown) this.state.stats.shown[r.kind] += 1;
      if (r.kind !== 'water') this.state.lastOther = now;
    }
    return result;
  }

  step(now, idleSeconds) {
    const cfg = this.settings;
    const st = this.state;
    const out = [];

    const gapMin = (now - st.lastTick) / MIN;
    st.lastTick = now;
    // Computer slept, or the app was frozen: treat it as time away.
    if (gapMin >= 3) {
      if (gapMin >= cfg.idle.resetMin) st.stats.away += 1;
      this.reset(now, gapMin >= cfg.idle.longBreakMin);
    }

    if (st.pausedUntil && now >= st.pausedUntil) this.resume(now);

    const working = isWorkingTime(cfg, now);
    if (!working) {
      st.offHours = true;
      st.pausedForSession = false;
      st.snoozed = [];
      return { reminders: out, mode: 'off-hours' };
    }
    // A new day starts after off-hours, or at the day boundary when there are none
    // (working hours off, or all-day on consecutive days).
    const key = shiftDayKey(cfg, now);
    if (st.offHours) {
      st.offHours = false;
      this.newShift(now, true);
    } else if (st.shiftKey !== null && st.shiftKey !== key) {
      this.newShift(now, false);
    }
    st.shiftKey = key;

    if (this.isPaused()) return { reminders: out, mode: 'paused' };

    // In a call or meeting: at the desk (not typing isn't being away), and every reminder waits.
    if (st.call) {
      st.awaySince = null;
      const g = this.countActive(gapMin);
      st.stats.callMin += g;
      st.call.countedMin += g;
      return { reminders: out, mode: 'call' };
    }

    // Away from the keyboard: that is a break, restart the clocks when they return.
    const idleMin = idleSeconds / 60;
    if (idleMin >= cfg.idle.resetMin) {
      if (!st.awaySince) st.awaySince = new Date(now.getTime() - idleSeconds * 1000);
      return { reminders: out, mode: 'away' };
    }
    if (st.awaySince) {
      const away = (now - st.awaySince) / MIN;
      st.awaySince = null;
      st.stats.away += 1;
      this.reset(now, away >= cfg.idle.longBreakMin);
    }

    this.countActive(gapMin);

    // Snoozed reminders come back first.
    const due = st.snoozed.filter((s) => s.due <= now);
    if (due.length) {
      st.snoozed = st.snoozed.filter((s) => s.due > now);
      out.push(...due.map((s) => ({ ...s.reminder, snoozed: true })));
      if (due.some((s) => s.reminder.kind === 'water')) st.lastWater = now; // the next one is an interval after this
      return { reminders: out, mode: 'active' };
    }

    // Meals
    for (const meal of cfg.meals) {
      const key = meal.time;
      const t = parseHM(meal.time);
      const m = minuteOfDay(now);
      // A meal time that fell in a call still gets its reminder when the call ends.
      const lc = st.lastCall;
      const afterCall = lc && (now - lc.end) / MIN < 5 && m >= t && m < t + 30 + lc.min;
      const inWindow = (m >= t && m < t + 30) || afterCall;
      if (inWindow && !st.mealsShown.has(key)) {
        st.mealsShown.add(key);
        st.stats.meal += 1;
        out.push({
          kind: 'meal',
          title: `${meal.label} break`,
          lines: ['Step away from the desk for 30 minutes or more.', 'Eat away from the screen if you can.'],
          sticky: true,
        });
        this.reset(now, true);
        return { reminders: out, mode: 'active' };
      }
    }

    // Long break
    if (cfg.longBreak.enabled && (now - st.lastLong) / MIN >= cfg.longBreak.everyMin) {
      st.stats.long += 1;
      out.push({
        kind: 'long',
        title: `Long break: ${cfg.longBreak.durationMin} minutes`,
        lines: [
          `About ${fmtMin(cfg.longBreak.everyMin)} since your last real break.`,
          'Leave the desk: walk (outside if you can), drink water, look far away.',
        ],
        sticky: true,
        countdownSec: cfg.longBreak.durationMin * 60,
      });
      this.reset(now, true);
      return { reminders: out, mode: 'active' };
    }

    // End-of-day nudge
    if (cfg.workdayNudge.enabled && !st.wrapShown && st.stats.activeMin >= cfg.workdayNudge.hours * 60) {
      st.wrapShown = true;
      out.push({
        kind: 'wrap',
        title: `${cfg.workdayNudge.hours} hours at the desk today`,
        lines: ['Time to start wrapping up.', 'Try to fit in 30 minutes of walking or exercise later.'],
        sticky: true,
      });
    }

    // Sit / stand / move cycle
    let cycle = null;
    if (cfg.sitStand.enabled && now >= st.phaseDue) {
      cycle = this.isSingle() ? this.advanceSingle(now) : this.advanceSitStand(now);
    }

    // 20-20-20, folded into a cycle reminder when they coincide
    if (cfg.eyes.enabled && (now - st.lastEye) / MIN >= cfg.eyes.everyMin) {
      if (cycle) {
        cycle.lines.push('Eyes too: look about 6 m (20 ft) away for 20 seconds.');
        st.lastEye = now;
        st.stats.eyes += 1;
      } else if (!this.cycleReminderWithin(now, 3)) {
        out.push({
          kind: 'eyes',
          title: '20-20-20 eye break',
          lines: ['Look at something about 6 m (20 ft) away for 20 seconds.', this.nextTip()],
          sticky: false,
          countdownSec: 20,
        });
        st.lastEye = now;
        st.stats.eyes += 1;
      }
    } else if (cycle && cycle.kind === 'stand') {
      cycle.lines.push('Shift your weight now and then, and don\'t lock your knees.');
    }
    if (cycle) out.push(cycle);

    const water = this.waterReminder(now, out.length > 0);
    if (water) out.push(water);

    return { reminders: out, mode: 'active' };
  }

  /** Time at the desk since the last tick, into today's totals. A gap of 3 min or more was time away, not desk time. */
  countActive(gapMin) {
    const cfg = this.settings;
    const st = this.state;
    const g = gapMin >= 3 ? 0 : Math.min(Math.max(gapMin, 0), 1.5);
    st.stats.activeMin += g;
    if (cfg.sitStand.enabled && st.phase === 'sit') st.stats.sitMin += g;
    if (cfg.sitStand.enabled && st.phase === 'stand') st.stats.standMin += g;
    return g;
  }

  /**
   * Water, every water.everyMin until the day's goal is reached. It waits rather than pile onto
   * another reminder: not with one, within 3 minutes after one, or 3 minutes before a cycle reminder
   * or during a movement break. Not while a snoozed one is still to come back.
   */
  waterReminder(now, othersNow) {
    const w = this.settings.water;
    const st = this.state;
    if (!w.enabled || st.stats.glasses >= w.goal) return null;
    if ((now - st.lastWater) / MIN < w.everyMin) return null;
    if (st.snoozed.some((s) => s.reminder.kind === 'water')) return null; // a snoozed one is coming back
    if (othersNow || (st.lastOther && (now - st.lastOther) / MIN < 3)) return null;
    if (this.settings.sitStand.enabled && (this.isBreakPhase() || this.cycleReminderWithin(now, 3))) return null;
    st.lastWater = now;
    const left = w.goal - st.stats.glasses;
    return {
      kind: 'water',
      title: 'Drink some water',
      lines: [
        st.stats.glasses ? `${st.stats.glasses} of ${w.goal} glasses so far today.` : `Your goal is ${w.goal} glasses today.`,
        left === 1 ? 'One more for your goal.' : 'Keep a glass or bottle on the desk to make it easy.',
      ],
      sticky: false,
      doneLabel: 'Drank a glass',
      snoozeMin: 15,
    };
  }

  /** Sit-stand desk: sit -> stand -> move -> sit. Returns the reminder to show, if any. */
  advanceSitStand(now) {
    const st = this.state;
    const ss = this.settings.sitStand;
    const spent = (now - st.phaseStart) / MIN;
    if (st.phase === 'sit') {
      const from = { phase: 'sit', start: st.phaseStart, counted: 'stand' };
      this.enterPhase('stand', now);
      st.autoFrom = from;
      st.stats.stand += 1;
      const lines = [`Raise the desk and stand for ${ss.standMin} minutes.`];
      if (spent >= ss.sitMin + 2) lines.unshift(`You've been sitting for ${fmtMin(spent)}.`);
      return { kind: 'stand', title: 'Time to stand', lines, sticky: true, keepGoing: this.keepGoingOffer(from, now) };
    } else if (st.phase === 'stand') {
      const from = { phase: 'stand', start: st.phaseStart, counted: 'move' };
      this.enterPhase('move', now);
      st.autoFrom = from;
      st.stats.move += 1;
      st.lastEye = now; // moving around rests the eyes too
      const lines = [this.nextStretch(), 'Then lower the desk and sit.'];
      if (spent >= ss.standMin + 2) lines.unshift(`You've been standing for ${fmtMin(spent)}.`);
      return {
        kind: 'move',
        title: `Move for ${ss.moveMin} minutes`,
        lines,
        sticky: false,
        countdownSec: ss.moveMin * 60,
        keepGoing: this.keepGoingOffer(from, now),
      };
    } else {
      // move -> sit. autoFrom stays 'stand', so "I kept standing" still works after the move.
      this.enterPhase('sit', now);
      return null;
    }
  }

  /** Single-posture setups: work posture -> break (move or rest) -> work posture. */
  advanceSingle(now) {
    const st = this.state;
    const setup = this.settings.setup;
    const c = this.singleCycle();
    const work = this.workPosture();
    if (st.phase !== work) {
      // Break over. autoFrom stays, so "I didn't move" still works afterwards.
      this.enterPhase(work, now);
      return null;
    }
    const spent = (now - st.phaseStart) / MIN;
    const from = { phase: work, start: st.phaseStart, counted: 'move' };
    const brk = this.breakPhase();
    this.enterPhase(brk, now);
    st.autoFrom = from;
    st.stats.move += 1;
    st.lastEye = now; // moving around rests the eyes too
    const text = breakCopy(setup, c.breakMin);
    const lines = [];
    if (spent >= c.workMin + 2) lines.push(`You've been ${work === 'sit' ? 'sitting' : 'standing'} for ${fmtMin(spent)}.`);
    if (text.before) lines.push(text.before);
    lines.push(this.nextStretch());
    if (text.after) lines.push(text.after);
    return {
      kind: brk,
      title: text.title,
      lines,
      sticky: false,
      countdownSec: c.breakMin * 60,
      keepGoing: this.keepGoingOffer(from, now),
    };
  }

  cycleReminderWithin(now, minutes) {
    const st = this.state;
    if (!this.settings.sitStand.enabled || this.isBreakPhase()) return false;
    return (st.phaseDue - now) / MIN <= minutes;
  }

  /** What a stand/move pop-up offers: keep the posture you were in for a few more minutes, within the limit. */
  keepGoingOffer(from, now) {
    const room = Math.floor((from.start.getTime() + this.phaseMax(from.phase) * MIN - now.getTime()) / MIN);
    if (room < 1) return null;
    return { posture: from.phase, minutes: Math.min(this.continueMin(), room) };
  }

  /** Current posture as BreakBuddy believes it: 'sit' | 'stand' | 'move' | 'rest', or null when the cycle is off. */
  posture() {
    return this.settings.sitStand.enabled ? this.state.phase : null;
  }

  /** Minutes in the current posture. */
  postureMinutes(now = new Date()) {
    return (now - this.state.phaseStart) / MIN;
  }

  /**
   * The user says they are sitting or standing. If they never followed the last automatic
   * switch, undo it: the posture counts from when they really started, and the next reminder
   * comes when it normally would, but at least graceMin from now. Otherwise they switched
   * just now. Returns true if anything changed.
   */
  setPosture(posture, now = new Date()) {
    const cfg = this.settings;
    const st = this.state;
    if (!cfg.sitStand.enabled) return false;
    const allowed = this.isSingle() ? [this.workPosture()] : ['sit', 'stand'];
    if (!allowed.includes(posture)) return false;
    if (st.autoFrom && st.autoFrom.phase === posture) {
      // Undo the switch that didn't happen, and its count.
      const from = st.autoFrom;
      this.dropSnoozedCycle();
      st.stats[from.counted] = Math.max(0, st.stats[from.counted] - 1);
      this.enterPhase(posture, now, from.start);
      const graceDue = new Date(now.getTime() + cfg.sitStand.graceMin * MIN);
      if (st.phaseDue < graceDue) st.phaseDue = graceDue;
      st.autoFrom = null;
      return true;
    }
    if (st.phase === posture) return false;
    this.dropSnoozedCycle();
    if (posture === 'stand' && !this.isSingle()) st.stats.stand += 1;
    this.enterPhase(posture, now);
    st.autoFrom = null;
    return true;
  }

  /** The posture the last automatic switch or break interrupted, if it can still be undone. */
  undoablePosture() {
    return this.state.autoFrom ? this.state.autoFrom.phase : null;
  }

  /** Single-posture setups, "I just moved / rested": count it and start the working posture again now. */
  didMove(now = new Date()) {
    const st = this.state;
    if (!this.settings.sitStand.enabled) return false;
    this.dropSnoozedCycle();
    if (!this.isBreakPhase()) st.stats.move += 1; // a break in progress was already counted
    this.enterPhase(this.workPosture(), now);
    st.autoFrom = null;
    return true;
  }

  /** Minutes "keep going" can add to the current posture right now (0 if none). */
  keepGoingRoom(now = new Date()) {
    const st = this.state;
    if (!this.settings.sitStand.enabled || this.isBreakPhase()) return 0;
    const cap = st.phaseStart.getTime() + this.phaseMax(st.phase) * MIN;
    const base = Math.max(st.phaseDue.getTime(), now.getTime());
    return Math.max(0, Math.min(this.continueMin(), Math.floor((cap - base) / MIN)));
  }

  /** Stay in the current posture for up to `minutes` more, within the max limit. Returns the minutes added. */
  keepGoing(minutes = this.continueMin(), now = new Date()) {
    const st = this.state;
    if (!this.settings.sitStand.enabled || this.isBreakPhase()) return 0;
    const cap = st.phaseStart.getTime() + this.phaseMax(st.phase) * MIN;
    const base = Math.max(st.phaseDue.getTime(), now.getTime());
    const due = Math.min(base + minutes * MIN, cap);
    if (due - base < MIN / 2) return 0;
    st.phaseDue = new Date(due);
    this.dropSnoozedCycle();
    return Math.round((due - base) / MIN);
  }

  /** "Keep sitting / Keep standing" on a pop-up: undo the switch it asked for, then add the offered minutes. */
  continueFrom(reminder, now = new Date()) {
    const offer = reminder && reminder.keepGoing;
    if (!offer) return 0;
    if (this.state.phase !== offer.posture) {
      if (!this.setPosture(offer.posture, now)) return 0;
      this.state.phaseDue = now; // the extension below starts now, not after the grace period
    }
    return this.keepGoing(offer.minutes, now);
  }

  dropSnoozedCycle() {
    this.state.snoozed = this.state.snoozed.filter((s) => !['stand', 'move', 'rest'].includes(s.reminder.kind));
  }

  nextStretch() {
    const s = rotate(movesFor(this.settings.setup), this.state.stretchIdx);
    this.state.stretchIdx += 1;
    return s;
  }

  nextTip() {
    const s = rotate(tipsFor(this.settings.setup), this.state.tipIdx);
    this.state.tipIdx += 1;
    return s;
  }

  /** Human-readable "what's next" lines for the tray menu. */
  status(now = new Date(), mode = 'active') {
    const cfg = this.settings;
    const st = this.state;
    // Our own pause state, not `mode`: right after Resume the caller's mode is still 'paused' until the next tick.
    if (this.isPaused()) {
      if (st.pausedForSession || !st.pausedUntil) return ['Paused until the end of this session'];
      const t = st.pausedUntil;
      return [`Paused until ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`];
    }
    if (mode === 'off-hours') return ['Outside working hours'];
    if (mode === 'away') return ['Away: timers restart when you return'];
    if (st.call) {
      const t = st.call.since;
      const at = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      return [`In a call since ${at}${st.call.app ? ` (${st.call.app})` : ''}: reminders wait`];
    }
    const lines = [];
    if (cfg.sitStand.enabled) {
      const next = this.isSingle()
        ? { sit: 'Move', stand: 'Rest', move: 'Sit', rest: 'Stand' }[st.phase]
        : { sit: 'Stand', stand: 'Move', move: 'Sit' }[st.phase];
      lines.push(`${next} in ${fmtMin((st.phaseDue - now) / MIN)}`);
    }
    if (cfg.eyes.enabled) lines.push(`Eye break in ${fmtMin(cfg.eyes.everyMin - (now - st.lastEye) / MIN)}`);
    if (cfg.longBreak.enabled) lines.push(`Long break in ${fmtMin(cfg.longBreak.everyMin - (now - st.lastLong) / MIN)}`);
    if (cfg.water.enabled) {
      lines.push(
        st.stats.glasses >= cfg.water.goal
          ? `Water: goal reached, ${st.stats.glasses} glasses`
          : `Water in ${fmtMin(cfg.water.everyMin - (now - st.lastWater) / MIN)}`,
      );
    }
    return lines;
  }
}

module.exports = { Scheduler, CALL_MAX_MIN, isWorkingTime, shiftDayKey, fmtMin, parseHM, breakCopy };
