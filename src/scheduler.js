'use strict';

/*
 * Pure reminder logic: no Electron, no timers. The app calls tick(now, idleSeconds)
 * every few seconds and shows whatever reminders it returns.
 */

const { STRETCHES, POSTURE_TIPS } = require('./content');

const MIN = 60 * 1000;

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
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function sameJSON(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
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
    };
    this.enterPhase('sit', now);
  }

  static emptyStats() {
    return { activeMin: 0, stand: 0, move: 0, eyes: 0, long: 0, meal: 0, away: 0 };
  }

  /** Apply new settings. Only the timers whose own settings changed restart. */
  updateSettings(settings, now = new Date()) {
    const prev = this.settings;
    const st = this.state;
    this.settings = settings;
    const cycleKeys = (ss) => [ss.enabled, ss.sitMin, ss.standMin, ss.moveMin];
    if (!sameJSON(cycleKeys(prev.sitStand), cycleKeys(settings.sitStand))) {
      this.enterPhase('sit', now);
      st.autoFrom = null;
    }
    if (!sameJSON(prev.eyes, settings.eyes)) st.lastEye = now;
    if (prev.longBreak.enabled !== settings.longBreak.enabled || prev.longBreak.everyMin !== settings.longBreak.everyMin) {
      st.lastLong = now;
    }
  }

  phaseLen(phase) {
    const ss = this.settings.sitStand;
    return { sit: ss.sitMin, stand: ss.standMin, move: ss.moveMin }[phase];
  }

  phaseMax(phase) {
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
    this.enterPhase('sit', now);
    st.autoFrom = null;
    st.lastEye = now;
    if (includeLong) st.lastLong = now;
  }

  newShift(now, resetTimers = true) {
    const st = this.state;
    st.shiftId += 1;
    st.mealsShown = new Set();
    st.wrapShown = false;
    st.pausedForSession = false;
    st.stats = Scheduler.emptyStats();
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

  isPaused() {
    return Boolean(this.state.pausedUntil || this.state.pausedForSession);
  }

  /** Returns { reminders: [...], mode } */
  tick(now = new Date(), idleSeconds = 0) {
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

    st.stats.activeMin += Math.min(Math.max(gapMin, 0), 1.5);

    // Snoozed reminders come back first.
    const due = st.snoozed.filter((s) => s.due <= now);
    if (due.length) {
      st.snoozed = st.snoozed.filter((s) => s.due > now);
      out.push(...due.map((s) => ({ ...s.reminder, snoozed: true })));
      return { reminders: out, mode: 'active' };
    }

    // Meals
    for (const meal of cfg.meals) {
      const key = meal.time;
      const t = parseHM(meal.time);
      const m = minuteOfDay(now);
      const inWindow = m >= t && m < t + 30;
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
      const ss = cfg.sitStand;
      const spent = (now - st.phaseStart) / MIN;
      if (st.phase === 'sit') {
        const from = { phase: 'sit', start: st.phaseStart };
        this.enterPhase('stand', now);
        st.autoFrom = from;
        st.stats.stand += 1;
        const lines = [`Raise the desk and stand for ${ss.standMin} minutes.`];
        if (spent >= ss.sitMin + 2) lines.unshift(`You've been sitting for ${fmtMin(spent)}.`);
        cycle = { kind: 'stand', title: 'Time to stand', lines, sticky: true, keepGoing: this.keepGoingOffer(from, now) };
      } else if (st.phase === 'stand') {
        const from = { phase: 'stand', start: st.phaseStart };
        this.enterPhase('move', now);
        st.autoFrom = from;
        st.stats.move += 1;
        st.lastEye = now; // moving around rests the eyes too
        const lines = [this.nextStretch(), 'Then lower the desk and sit.'];
        if (spent >= ss.standMin + 2) lines.unshift(`You've been standing for ${fmtMin(spent)}.`);
        cycle = {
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
      }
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

    return { reminders: out, mode: 'active' };
  }

  cycleReminderWithin(now, minutes) {
    const st = this.state;
    if (!this.settings.sitStand.enabled || st.phase === 'move') return false;
    return (st.phaseDue - now) / MIN <= minutes;
  }

  /** What a stand/move pop-up offers: keep the posture you were in for a few more minutes, within the limit. */
  keepGoingOffer(from, now) {
    const room = Math.floor((from.start.getTime() + this.phaseMax(from.phase) * MIN - now.getTime()) / MIN);
    if (room < 1) return null;
    return { posture: from.phase, minutes: Math.min(this.settings.sitStand.continueMin, room) };
  }

  /** Current posture as BreakBuddy believes it: 'sit' | 'stand' | 'move', or null when the cycle is off. */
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
    if (!cfg.sitStand.enabled || (posture !== 'sit' && posture !== 'stand') || st.phase === posture) return false;
    this.dropSnoozedCycle();
    if (st.autoFrom && st.autoFrom.phase === posture) {
      // Undo the counts for the switch that didn't happen.
      if (posture === 'sit') st.stats.stand = Math.max(0, st.stats.stand - 1);
      else st.stats.move = Math.max(0, st.stats.move - 1);
      this.enterPhase(posture, now, st.autoFrom.start);
      const graceDue = new Date(now.getTime() + cfg.sitStand.graceMin * MIN);
      if (st.phaseDue < graceDue) st.phaseDue = graceDue;
    } else {
      if (posture === 'stand') st.stats.stand += 1;
      this.enterPhase(posture, now);
    }
    st.autoFrom = null;
    return true;
  }

  /** Minutes "keep going" can add to the current posture right now (0 if none). */
  keepGoingRoom(now = new Date()) {
    const st = this.state;
    if (!this.settings.sitStand.enabled || st.phase === 'move') return 0;
    const cap = st.phaseStart.getTime() + this.phaseMax(st.phase) * MIN;
    const base = Math.max(st.phaseDue.getTime(), now.getTime());
    return Math.max(0, Math.min(this.settings.sitStand.continueMin, Math.floor((cap - base) / MIN)));
  }

  /** Stay in the current posture for up to `minutes` more, within the max limit. Returns the minutes added. */
  keepGoing(minutes = this.settings.sitStand.continueMin, now = new Date()) {
    const st = this.state;
    if (!this.settings.sitStand.enabled || st.phase === 'move') return 0;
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
    this.state.snoozed = this.state.snoozed.filter((s) => s.reminder.kind !== 'stand' && s.reminder.kind !== 'move');
  }

  nextStretch() {
    const s = STRETCHES[this.state.stretchIdx % STRETCHES.length];
    this.state.stretchIdx += 1;
    return s;
  }

  nextTip() {
    const s = POSTURE_TIPS[this.state.tipIdx % POSTURE_TIPS.length];
    this.state.tipIdx += 1;
    return s;
  }

  /** Human-readable "what's next" lines for the tray menu. */
  status(now = new Date(), mode = 'active') {
    const cfg = this.settings;
    const st = this.state;
    if (mode === 'paused' || this.isPaused()) {
      if (st.pausedForSession) return ['Paused until the end of this session'];
      const t = st.pausedUntil;
      return [`Paused until ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`];
    }
    if (mode === 'off-hours') return ['Outside working hours'];
    if (mode === 'away') return ['Away: timers restart when you return'];
    const lines = [];
    if (cfg.sitStand.enabled) {
      const next = { sit: 'Stand', stand: 'Move', move: 'Sit' }[st.phase];
      lines.push(`${next} in ${fmtMin((st.phaseDue - now) / MIN)}`);
    }
    if (cfg.eyes.enabled) lines.push(`Eye break in ${fmtMin(cfg.eyes.everyMin - (now - st.lastEye) / MIN)}`);
    if (cfg.longBreak.enabled) lines.push(`Long break in ${fmtMin(cfg.longBreak.everyMin - (now - st.lastLong) / MIN)}`);
    return lines;
  }
}

module.exports = { Scheduler, isWorkingTime, shiftDayKey, fmtMin, parseHM };
