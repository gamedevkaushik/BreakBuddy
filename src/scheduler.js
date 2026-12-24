'use strict';

/*
 * Pure reminder logic: no Electron, no timers. The app calls tick(now, idleSeconds)
 * every few seconds and shows whatever reminders it returns.
 */

const { tipsFor, rotate, moveAt } = require('./content');
const { OUTCOMES, KINDS, emptyShown, emptyResponses, dayString } = require('./history');

const MIN = 60 * 1000;
/** Reminders wait at most this long for one call: an app that keeps the microphone on all day mustn't stop them for good. */
const CALL_MAX_MIN = 180;
/** A break left open longer than this (you went home) isn't counted as break time any further. */
const BREAK_MAX_MIN = 180;
/** Reminders that ask you to change what you're doing. On screen, the change happens when you answer, not before. */
const CYCLE_KINDS = ['stand', 'move', 'rest'];
/** 'own': "Take a break now" from the tray. It isn't a reminder: it lasts until "Back to work". */
const BIG_BREAKS = ['long', 'meal', 'own'];
/** A break of your own this long at a meal time was the meal. */
const OWN_MEAL_MIN = 20;
/** The day's count a break belongs to. */
const statKey = (kind) => ({ rest: 'move', own: 'away' })[kind] || kind;
/** The tiny pop-ups in a call at a sit-stand desk: "Time to sit?" and "Sitting or standing?" ("Time to stand?" is 'stand'). */
const CALL_ASKS = ['sit', 'posture'];
/** Short names of the places to work, for the tray and the question at the start of the day. */
const PLACES = { sitStand: 'Sit-stand desk', sitOnly: 'Sitting desk', standOnly: 'Standing desk', home: 'Sofa or chair' };
/** "Where are you working today?" stays this long without an answer, then the last place counts. */
const ASK_PLACE_SEC = 300;
/** The line an eye break becomes when it joins a stand / move / rest reminder. */
const EYES_TOO = 'Eyes too: look about 6 m (20 ft) away for 20 seconds.';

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
    /**
     * Does a reminder of this kind go on screen with buttons to answer it (set by main.js)? Then BreakBuddy
     * waits for the answer. A system notification can't be answered: those go by their timers alone.
     */
    this.asksOnScreen = () => false;
    this.state = {
      // The stand / move / rest / long / meal reminder waiting for an answer: { kind, shownAt, min, deskMin, before, mealKey }.
      // Until then the posture before it goes on and every other reminder waits its turn. Once a break is on screen (shownAt) you're on that break until you answer.
      asked: null,
      phase: 'sit',
      phaseStart: now,
      phaseDue: now,
      autoFrom: null, // the posture the last automatic switch left, so "I kept sitting/standing" can undo it
      lastEye: now,
      lastLong: now,
      lastWater: now,
      lastOther: null, // when a reminder other than water last went on screen
      call: null, // { since, app, countedMin, sit, stand, other, askPosture }: in a call or meeting, reminders wait
      lastCall: null, // { start, end, min, tooLong }: the call that just ended, for the catch-up reminder
      callCapped: null, // start time (ms) of the call that reached CALL_MAX_MIN: no longer held for
      lastTick: now,
      pausedUntil: null,
      pausedForSession: false,
      offHours: false,
      awaySince: null,
      seenAt: null, // the end of the last call: at the desk until then, however long the keyboard was quiet
      snoozed: [],
      // "Where are you working today?": 'now' (asked as soon as they're at the computer), 'back' (a day that began at midnight,
      // perhaps in the middle of work: once they come back from time away) or null.
      placeDue: null,
      shiftId: 0,
      shiftKey: null,
      mealsShown: new Set(),
      mealsHeld: new Set(), // meal times that came while another reminder waited for an answer: shown after it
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
      callMin: 0, // all time in calls: callSitMin + callStandMin + callOtherMin, which are not in sitMin and standMin
      callSitMin: 0,
      callStandMin: 0,
      callOtherMin: 0,
      breakMin: 0, // on a break that was on screen, until it was answered; not part of activeMin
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

  /**
   * What the user did with a reminder on screen: done | snoozed | kept | skipped | auto. "Try one" samples don't count.
   * posture: "Back, sitting" / "Back, standing" on a break at a sit-stand desk says which it is now.
   */
  recordResponse(reminder, outcome, now = new Date(), posture = null) {
    if (!reminder || reminder.test || !OUTCOMES.includes(outcome)) return false;
    if (reminder.kind === 'own') {
      this.answer('own', outcome, now, posture);
      return true; // not a reminder: only its time and the number of breaks are counted
    }
    if (reminder.kind === 'place') {
      if (this.askedKind() === 'place') this.state.asked = null; // no answer: the last place counts
      return false; // about the app, not a break: not in the history
    }
    const r = this.state.stats.responses[reminder.kind];
    if (!r) return false;
    r[outcome] += 1;
    if (reminder.kind === 'water' && outcome === 'done') this.drankWater(now);
    this.answer(reminder.kind, outcome, now, posture);
    return true;
  }

  /** The reminder waiting for an answer got one: this is when the next posture starts. */
  answer(kind, outcome, now, posture) {
    const a = this.state.asked;
    if (!a || a.kind !== kind) return;
    if (outcome === 'snoozed') this.takeBack(now);
    else if (outcome === 'kept') return; // continueFrom() follows
    else if (CALL_ASKS.includes(kind)) return; // setPosture() is the answer
    else if (kind !== 'stand') this.finishBreak(now, posture);
    else if (outcome === 'done') this.stoodUp(now);
    else {
      // Closed or skipped: that doesn't say you stood up. Still sitting, and asked again later.
      this.state.asked = null;
      this.state.phaseDue = new Date(now.getTime() + this.continueMin() * MIN);
    }
  }

  /** Wait for an answer to this reminder. The state stays as it is until then. */
  ask(kind, extra = {}) {
    this.state.asked = { kind, shownAt: null, min: 0, deskMin: 0, before: null, mealKey: null, ...extra };
  }

  /** Kind of the reminder waiting for an answer, or null. */
  askedKind() {
    return this.state.asked ? this.state.asked.kind : null;
  }

  /** On a break that is on screen and not answered yet. */
  onBreak() {
    const a = this.state.asked;
    return Boolean(a && a.shownAt);
  }

  /** On a long or meal break on screen (not a movement break of the cycle). */
  onBigBreak() {
    return this.onBreak() && BIG_BREAKS.includes(this.state.asked.kind);
  }

  /** From main.js: this reminder is on screen now. A break starts here; "Time to stand" waits for Done. */
  shown(reminder, now = new Date()) {
    const st = this.state;
    const a = st.asked;
    if (!a || reminder.test || reminder.kind !== a.kind || a.kind === 'stand' || a.kind === 'place' || CALL_ASKS.includes(a.kind) || a.shownAt) return;
    a.before = { phase: st.phase, phaseStart: st.phaseStart, phaseDue: st.phaseDue, autoFrom: st.autoFrom };
    if (CYCLE_KINDS.includes(a.kind)) {
      const from = this.cycleFrom(a.kind);
      this.enterPhase(a.kind, now);
      st.autoFrom = from;
    }
    a.shownAt = now;
    st.asked = a;
    st.stats[statKey(a.kind)] += 1;
  }

  /** Time since the last tick goes to the break on screen. Time asleep counts too: you were on the break. */
  countBreak(now, gapMin, atDesk = true) {
    const a = this.state.asked;
    const g = Math.min(Math.max(gapMin, 0), Math.max(0, (now - a.shownAt) / MIN), BREAK_MAX_MIN - a.min);
    a.min += g;
    if (atDesk && gapMin < 3) a.deskMin += g;
    this.state.stats.breakMin += g;
  }

  /** Count the last bit of the break, up to the moment it was answered. */
  settleBreak(now) {
    const st = this.state;
    this.countBreak(now, (now - st.lastTick) / MIN);
    if (now > st.lastTick) st.lastTick = now;
  }

  /**
   * "Take a break now": the reminder to put on screen, or null when a break is on already. The break starts when it's
   * shown, and lasts until it's answered, like any other.
   */
  startBreak(now = new Date()) {
    if (this.onBreak()) return null;
    this.unask(now);
    this.ask('own');
    return {
      kind: 'own',
      title: "You're on a break",
      lines: ['Step away from the screen: walk, stretch, drink some water.'],
      sticky: true,
      doneLabel: 'Back to work',
      ...this.backChoice('own'),
    };
  }

  /** A break at a sit-stand desk ends with "Back, sitting" or "Back, standing": only you know. The first is highlighted. */
  backChoice(kind, first = this.keptPosture()) {
    return !this.isSingle() && this.settings.sitStand.enabled && this.asksOnScreen(kind) ? { back: first } : {};
  }

  /**
   * The posture that goes on until the user says otherwise. At a sit-stand desk the desk stays where it was, also after a
   * break, time away or a pause: never assume they sat down.
   */
  keptPosture() {
    const { phase } = this.state;
    if (this.isSingle()) return this.workPosture();
    if (this.isBreakPhase(phase)) return this.asksOnScreen('move') ? 'stand' : 'sit'; // the move comes after standing
    return phase;
  }

  /** Back from a break: work goes on from now, in this posture if they said which. */
  finishBreak(now, posture = null) {
    const st = this.state;
    const { kind, shownAt } = st.asked;
    const big = BIG_BREAKS.includes(kind);
    if (shownAt) this.settleBreak(now);
    const { min } = st.asked;
    if (kind === 'own' && min < 1) {
      // Clicked by mistake: as if it never happened.
      this.takeBack(now);
      if (posture && posture !== st.phase) this.setPosture(posture, now);
      return;
    }
    const kept = this.keptPosture();
    const next = this.isSingle() ? kept : posture || kept;
    if (next === 'stand' && kept === 'sit') st.stats.stand += 1;
    st.asked = null;
    st.awaySince = null;
    st.lastOther = now; // don't follow it with a water reminder at once
    if (big) {
      // Whatever was snoozed before a real break is out of date.
      const long = kind !== 'own' || min >= this.settings.idle.longBreakMin; // a short one of your own is no long break
      st.snoozed = st.snoozed.filter((s) => !CYCLE_KINDS.includes(s.reminder.kind) && !(long && BIG_BREAKS.includes(s.reminder.kind)));
      if (kind === 'own' && min >= OWN_MEAL_MIN) {
        for (const time of st.mealsHeld) st.mealsShown.add(time);
        st.mealsHeld.clear();
      }
      this.reset(now, long, next);
    } else {
      // In the single-posture setups autoFrom stays, so "I didn't move" still works afterwards.
      this.enterPhase(next, now);
      if (!this.isSingle()) st.autoFrom = null;
      st.lastEye = now; // moving around rests the eyes too
    }
  }

  /** "Standing" on "Time to stand": it starts now. They said so, so there's nothing to undo: sitting again is a new start. */
  stoodUp(now) {
    const st = this.state;
    this.enterPhase('stand', now);
    st.autoFrom = null;
    st.stats.stand += 1;
  }

  /** Snoozed, or kept going: the break didn't happen. The time at the desk meanwhile goes back to the posture before it. */
  takeBack(now) {
    const st = this.state;
    const a = st.asked;
    if (a.shownAt) {
      this.settleBreak(now);
      const key = statKey(a.kind);
      st.stats[key] = Math.max(0, st.stats[key] - 1);
      st.stats.breakMin = Math.max(0, st.stats.breakMin - a.deskMin);
      Object.assign(st, a.before);
      this.addActive(a.deskMin);
    }
    st.asked = null;
  }

  /** The reminder left the screen without an answer (a call, a pause, replaced by a sample): don't wait for one. */
  unask(now = new Date()) {
    const st = this.state;
    const a = st.asked;
    if (!a) return;
    if (a.shownAt) {
      this.finishBreak(now);
      return;
    }
    if (a.mealKey) st.mealsShown.delete(a.mealKey);
    if (a.kind === 'posture' && st.call) st.call.askPosture = true;
    if (a.kind === 'place') st.placeDue = 'now';
    st.asked = null; // still due, so it's asked again
  }

  snoozedKind(kinds) {
    return this.state.snoozed.some((s) => kinds.includes(s.reminder.kind));
  }

  /** A glass of water, from the pop-up's "Drank a glass" or the tray. The next reminder is a full interval away. */
  drankWater(now = new Date()) {
    this.state.stats.glasses += 1;
    this.state.lastWater = now;
    this.state.snoozed = this.state.snoozed.filter((s) => s.reminder.kind !== 'water');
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
        asked: st.asked ? { kind: st.asked.kind, onBreak: Boolean(st.asked.shownAt), mealKey: st.asked.mealKey } : null,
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
        mealsHeld: [...st.mealsHeld],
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
      st.placeDue = s.asked && s.asked.kind === 'place' ? 'now' : ['now', 'back'].includes(s.placeDue) ? s.placeDue : null;
      st.shiftId = Number.isInteger(s.shiftId) ? s.shiftId : 0;
      st.shiftKey = typeof s.shiftKey === 'string' ? s.shiftKey : null;
      st.mealsShown = new Set(Array.isArray(s.mealsShown) ? s.mealsShown.filter((m) => typeof m === 'string') : []);
      st.mealsHeld = new Set(Array.isArray(s.mealsHeld) ? s.mealsHeld.filter((m) => typeof m === 'string') : []);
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
      // The pop-up is gone, so nobody can answer it. The break ends here (a movement break in the other setups ends
      // by its timer); a reminder that was still waiting is due, so it's asked again.
      if (s.asked && s.asked.onBreak === true && BIG_BREAKS.includes(s.asked.kind)) fresh.reset(now, true);
      else if (s.asked && s.asked.onBreak === true && !fresh.isSingle()) fresh.enterPhase('stand', now); // was standing before it
      else if (s.asked && !s.asked.onBreak && s.asked.mealKey) st.mealsShown.delete(s.asked.mealKey);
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
      this.enterPhase(prev.setup === settings.setup ? this.keptPosture() : this.workPosture(), now);
      st.autoFrom = null;
      this.dropSnoozedCycle();
    }
    if (prev.setup !== settings.setup) st.placeDue = null; // they just said where they are
    if (this.askedKind() === 'place' && !this.asksPlace()) st.asked = null;
    if (st.call && !this.asksInCall()) {
      // Pop-ups in calls switched off (or another setup) with one open: it goes, and the usual posture counts.
      st.call.askPosture = false;
      if (this.askedKind() === 'posture') this.enterPhase(this.keptPosture(), now);
      else if (st.asked && !BIG_BREAKS.includes(st.asked.kind)) st.asked = null;
    }
    if (prev.eyes.enabled !== settings.eyes.enabled || prev.eyes.everyMin !== settings.eyes.everyMin) st.lastEye = now;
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
    if (st.asked && !BIG_BREAKS.includes(st.asked.kind)) st.asked = null;
    st.phase = phase;
    st.phaseStart = start;
    st.phaseDue = new Date(start.getTime() + this.phaseLen(phase) * MIN);
  }

  /** The timers start again. The posture doesn't change unless it's given. */
  reset(now, includeLong = false, posture = this.keptPosture()) {
    const st = this.state;
    st.asked = null;
    this.enterPhase(posture, now);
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
    st.mealsHeld = new Set();
    st.wrapShown = false;
    st.pausedForSession = false;
    st.stats = Scheduler.emptyStats();
    st.lastWater = now;
    if (resetTimers) this.reset(now, true, this.workPosture()); // a new day at the desk starts sitting
    st.placeDue = resetTimers ? 'now' : 'back';
  }

  /** Someone who works in more than one place is asked which, at the start of the working day. */
  asksPlace() {
    const { places, askPlace } = this.settings;
    return askPlace && places.length > 1 && this.asksOnScreen('place');
  }

  /** The question: a tiny pop-up with a button per place, the last one highlighted. */
  placeCard() {
    const { places, setup } = this.settings;
    return {
      kind: 'place',
      title: 'Where are you working today?',
      lines: [],
      mini: true,
      sticky: false,
      closeSec: ASK_PLACE_SEC,
      choices: places.map((p) => ({ label: PLACES[p], place: p, primary: p === setup })),
    };
  }

  pause(until, now = new Date()) {
    this.unask(now);
    this.state.pausedUntil = until;
    this.state.pausedForSession = false;
    this.state.snoozed = [];
    this.state.lastTick = now;
  }

  pauseForSession(now = new Date()) {
    this.unask(now);
    this.state.pausedUntil = null;
    this.state.pausedForSession = true;
    this.state.snoozed = [];
    this.state.lastTick = now;
  }

  resume(now = new Date()) {
    this.state.pausedUntil = null;
    this.state.pausedForSession = false;
    if (!this.onBreak()) this.reset(now, false); // a break you're taking goes on
  }

  tookBreak(now = new Date()) {
    if (this.onBreak()) this.finishBreak(now); // the one on screen: already counted
    else this.state.stats.away += 1;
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
      if (!st.call) {
        // The screen is cleared for the call. It cut a break short (or the question after the last call is still open):
        // nobody knows yet whether they sit or stand now.
        const askPosture = (this.onBreak() || this.askedKind() === 'posture') && this.asksInCall();
        this.unask(now);
        st.call = { since, app: call.app || null, countedMin: 0, sit: 0, stand: 0, other: 0, askPosture };
      } else if (call.app && !st.call.app) st.call.app = call.app;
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
    this.leaveCall(end);
  }

  /** The call is over. An unanswered "Time to stand / sit?" becomes a normal reminder; "Sitting or standing?" still waits. */
  leaveCall(end = this.state.lastTick) {
    const st = this.state;
    st.seenAt = end;
    if (st.asked && st.asked.kind !== 'posture') st.asked = null;
    else if (st.call.askPosture && !st.asked) this.enterPhase(this.keptPosture(), st.lastTick);
    st.call = null;
  }

  /** During a call, sit-stand desks are asked whether you sit or stand. Other setups have one working posture. */
  asksInCall() {
    const c = this.settings;
    return !this.isSingle() && c.sitStand.enabled && c.calls.askPosture && this.asksOnScreen('stand');
  }

  /** During a call, water reminders show too (tiny), in every setup. */
  waterInCall() {
    const c = this.settings;
    return c.water.enabled && c.calls.water && this.asksOnScreen('water');
  }

  /** The tiny pop-up that is due during a call, if any. Every other reminder waits until after the call. */
  callReminder(now) {
    const st = this.state;
    if (!this.asksInCall()) st.call.askPosture = false;
    if (st.asked) return null;
    const posture = this.asksInCall() ? this.postureReminder(now) : null;
    if (posture || !this.waterInCall()) return posture;
    const back = st.snoozed.find((s) => s.reminder.kind === 'water' && s.due <= now);
    if (!back) return this.waterReminder(now, false);
    if (this.waterWaits(now)) return null;
    st.snoozed = st.snoozed.filter((s) => s !== back);
    st.lastWater = now;
    return { ...this.waterCard(), snoozed: true };
  }

  /** In a call at a sit-stand desk: "Time to stand?", "Time to sit?" or "Sitting or standing?" when one is due. */
  postureReminder(now) {
    const st = this.state;
    const ask = (kind, title, first, line) => {
      this.dropSnoozedCycle();
      this.ask(kind);
      const label = { sit: 'Sitting', stand: 'Standing' };
      const second = first === 'sit' ? 'stand' : 'sit';
      const still = kind === 'posture' ? label[second] : `Still ${label[second].toLowerCase()}`;
      return {
        kind,
        mini: true,
        title,
        lines: line ? [line] : [],
        sticky: true,
        choices: [{ posture: first, label: label[first] }, { posture: second, label: still }],
      };
    };
    if (st.call.askPosture || this.isBreakPhase()) {
      st.call.askPosture = false;
      return ask('posture', 'Sitting or standing?', 'sit');
    }
    if (now < st.phaseDue || st.snoozed.some((s) => CYCLE_KINDS.includes(s.reminder.kind) && s.due > now)) return null;
    const spent = fmtMin(Math.floor((now - st.phaseStart) / MIN));
    return st.phase === 'sit' ? ask('stand', 'Time to stand?', 'stand', `Sitting for ${spent}`) : ask('sit', 'Time to sit?', 'sit', `Standing for ${spent}`);
  }

  /** "Not in a call" (a false alarm): it never happened. */
  cancelCall() {
    const st = this.state;
    if (!st.call) return false;
    // Back into the normal sitting and standing time.
    const { countedMin, sit, stand, other } = st.call;
    const minus = (key, min) => {
      st.stats[key] = Math.max(0, st.stats[key] - min);
    };
    minus('callMin', countedMin);
    minus('callSitMin', sit);
    minus('callStandMin', stand);
    minus('callOtherMin', other);
    st.stats.sitMin += sit;
    st.stats.standMin += stand;
    this.leaveCall();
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
    if (lc && result.reminders.length && !result.reminders[0].mini) {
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
    const sameDay = isWorkingTime(cfg, now) && st.shiftKey === shiftDayKey(cfg, now);
    // Computer slept, or the app was frozen: treat it as time away. On a break, that's still the break.
    if (gapMin >= 3 && !(this.onBreak() && sameDay)) {
      if (gapMin >= cfg.idle.resetMin) st.stats.away += 1;
      if (st.asked && sameDay) this.cameBack(now, gapMin);
      else this.reset(now, gapMin >= cfg.idle.longBreakMin, sameDay ? this.keptPosture() : this.workPosture()); // asleep overnight: a new day
    }

    if (st.pausedUntil && now >= st.pausedUntil && !this.onBreak()) this.resume(now);

    const working = isWorkingTime(cfg, now);
    if (!working) {
      st.offHours = true;
      st.pausedForSession = false;
      st.snoozed = [];
      st.asked = null;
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

    if (this.isPaused() && !this.onBreak()) return { reminders: out, mode: 'paused' }; // a break you take while paused still counts

    // In a call or meeting: at the desk (not typing isn't being away), and reminders wait. Only a sit-stand desk
    // gets tiny pop-ups, so it's known whether they sit or stand.
    if (st.call) {
      st.awaySince = null;
      this.countActive(gapMin);
      this.holdMeals(now);
      const mini = this.callReminder(now);
      if (mini) out.push(mini);
      return { reminders: out, mode: 'call' };
    }

    // Listening in a call without typing wasn't being away, so that's not where the time away starts.
    const idleMin = Math.min(idleSeconds / 60, st.seenAt ? Math.max(0, (now - st.seenAt) / MIN) : Infinity);

    // A break on screen lasts until it's answered, however long that takes: no other reminders, no new sitting time.
    if (this.onBreak()) {
      st.awaySince = null;
      this.countBreak(now, gapMin, idleMin < cfg.idle.resetMin);
      this.holdMeals(now);
      return { reminders: out, mode: 'break' };
    }

    // Away from the keyboard: that is a break, restart the clocks when they return.
    if (idleMin >= cfg.idle.resetMin) {
      if (!st.awaySince) st.awaySince = new Date(now.getTime() - idleMin * MIN);
      if (st.asked) this.holdMeals(now);
      return { reminders: out, mode: 'away' };
    }
    if (st.placeDue === 'back' && (st.awaySince || gapMin >= cfg.idle.resetMin)) st.placeDue = 'now';
    if (st.awaySince) {
      const away = (now - st.awaySince) / MIN;
      st.awaySince = null;
      st.stats.away += 1;
      if (st.asked) this.cameBack(now, away);
      else this.reset(now, away >= cfg.idle.longBreakMin);
    }

    this.countActive(gapMin);

    // One at a time: while a reminder waits for an answer, the current posture goes on and the others wait.
    if (st.asked) {
      this.holdMeals(now);
      return { reminders: out, mode: 'active' };
    }

    // The start of the working day, for someone who works in more than one place.
    if (st.placeDue === 'now') {
      st.placeDue = null;
      if (this.asksPlace()) {
        this.ask('place');
        return { reminders: [this.placeCard()], mode: 'active' };
      }
    }

    // Snoozed reminders come back first.
    let due = st.snoozed.filter((s) => s.due <= now);
    if (due.length) {
      // Only one that needs an answer at a time; another one comes back after it.
      const asks = due.find((s) => this.needsAnswer(s.reminder.kind));
      if (asks) {
        due = due.filter((s) => s === asks || !this.needsAnswer(s.reminder.kind));
        this.ask(asks.reminder.kind);
      }
      st.snoozed = st.snoozed.filter((s) => !due.includes(s));
      // Water is worded anew: the count may have changed, and it may have been snoozed in a call.
      out.push(...due.map((s) => ({ ...(s.reminder.kind === 'water' ? this.waterCard() : this.upToDate(s.reminder, now)), snoozed: true })));
      // The next one is an interval after this
      if (due.some((s) => s.reminder.kind === 'water')) st.lastWater = now;
      if (due.some((s) => s.reminder.kind === 'eyes')) st.lastEye = now;
      return { reminders: out, mode: 'active' };
    }

    // Meals
    for (const meal of cfg.meals) {
      const key = meal.time;
      const t = parseHM(meal.time);
      const m = minuteOfDay(now);
      // A meal time that fell in a call, or behind a reminder that waited for its answer, still gets its reminder.
      const inWindow = (m >= t && m < t + 30) || st.mealsHeld.has(key);
      if (inWindow && !st.mealsShown.has(key)) {
        st.mealsHeld.delete(key);
        st.mealsShown.add(key);
        out.push({
          kind: 'meal',
          title: `${meal.label} break`,
          lines: ['Step away from the desk for 30 minutes or more.', 'Eat away from the screen if you can.'],
          sticky: true,
          ...this.backChoice('meal'),
        });
        this.startBigBreak('meal', now, { mealKey: key });
        return { reminders: out, mode: 'active' };
      }
    }

    // Long break
    const longDue = cfg.longBreak.enabled && (now - st.lastLong) / MIN >= cfg.longBreak.everyMin;
    if (longDue && !this.snoozedKind(BIG_BREAKS)) {
      out.push({
        kind: 'long',
        title: `Long break: ${cfg.longBreak.durationMin} minutes`,
        lines: [
          `About ${fmtMin(cfg.longBreak.everyMin)} since your last real break.`,
          'Leave the desk: walk (outside if you can), drink water, look far away.',
        ],
        sticky: true,
        countdownSec: cfg.longBreak.durationMin * 60,
        ...this.backChoice('long'),
      });
      this.startBigBreak('long', now);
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
    if (cfg.sitStand.enabled && now >= st.phaseDue && !this.snoozedKind(CYCLE_KINDS)) {
      cycle = this.isSingle() ? this.advanceSingle(now) : this.advanceSitStand(now);
    }

    // 20-20-20 on its own, unless it's part of a cycle reminder: this one (foldEyes) or one that comes soon
    if (!cycle && this.eyesDue(now) && !this.eyesJoinCycle(now) && !this.snoozedKind(['eyes'])) {
      out.push({
        kind: 'eyes',
        title: '20-20-20 eye break',
        lines: ['Look at something about 6 m (20 ft) away for 20 seconds.', this.nextTip()],
        sticky: false,
        countdownSec: 20,
        pic: 'look-far',
      });
      st.lastEye = now;
      st.stats.eyes += 1;
    }
    if (cycle) out.push(cycle);

    const water = this.waterReminder(now, out.length > 0);
    if (water) out.push(water);

    return { reminders: out, mode: 'active' };
  }

  /** A stand / move / rest reminder that was snoozed: how long you've been sitting or standing, and what it can still offer. */
  upToDate(reminder, now) {
    const st = this.state;
    const from = this.isSingle() ? this.workPosture() : { stand: 'sit', move: 'stand' }[reminder.kind];
    if (BIG_BREAKS.includes(reminder.kind)) return { ...reminder, ...this.backChoice(reminder.kind) };
    if (!CYCLE_KINDS.includes(reminder.kind) || st.phase !== from) return reminder;
    const spent = `You've been ${st.phase === 'sit' ? 'sitting' : 'standing'} for ${fmtMin(this.postureMinutes(now))}.`;
    return {
      ...reminder,
      lines: [spent, ...reminder.lines.filter((l) => !/^You('ve been (sitting|standing)| were in a call) for /.test(l))],
      keepGoing: this.keepGoingOffer({ phase: st.phase, start: st.phaseStart }, now),
    };
  }

  /** Time at the desk since the last tick, into today's totals. A gap of 3 min or more was time away, not desk time. */
  countActive(gapMin) {
    const g = gapMin >= 3 ? 0 : Math.min(Math.max(gapMin, 0), 1.5);
    this.addActive(g);
    return g;
  }

  addActive(min) {
    const st = this.state;
    const posture = this.settings.sitStand.enabled && !this.postureUnknown() ? st.phase : null;
    st.stats.activeMin += min;
    if (st.call) {
      // A call is its own time, with the posture noted.
      const key = posture === 'sit' || posture === 'stand' ? posture : 'other';
      st.stats.callMin += min;
      st.stats[{ sit: 'callSitMin', stand: 'callStandMin', other: 'callOtherMin' }[key]] += min;
      st.call.countedMin += min;
      st.call[key] += min;
      return;
    }
    if (posture === 'sit') st.stats.sitMin += min;
    if (posture === 'stand') st.stats.standMin += min;
  }

  /** "Sitting or standing?" isn't answered yet (a call cut a break short): don't guess. */
  postureUnknown() {
    const st = this.state;
    return Boolean((st.asked && st.asked.kind === 'posture') || (st.call && st.call.askPosture));
  }

  /** This reminder changes what you're doing, and it's on screen with buttons: it needs an answer. */
  needsAnswer(kind) {
    return (CYCLE_KINDS.includes(kind) || BIG_BREAKS.includes(kind)) && this.asksOnScreen(kind);
  }

  /** Remember a meal time that comes during a call or while another reminder waits for an answer, even if that takes past its window. */
  holdMeals(now) {
    const m = minuteOfDay(now);
    for (const { time } of this.settings.meals) {
      const t = parseHM(time);
      if (m >= t && m < t + 30 && !this.state.mealsShown.has(time)) this.state.mealsHeld.add(time);
    }
  }

  /**
   * Back at the desk with a reminder still waiting: it stays, and so does the posture before it. The time
   * away isn't added to that posture. It did rest the eyes, and a longer one was a real break.
   */
  cameBack(now, awayMin) {
    const st = this.state;
    st.phaseStart = new Date(Math.min(now.getTime(), st.phaseStart.getTime() + awayMin * MIN));
    st.lastEye = now;
    if (awayMin >= this.settings.idle.longBreakMin) {
      st.lastLong = now;
      st.lastWater = now;
    }
  }

  /** A long or meal break is due: wait for it on screen, or (a notification only) just restart the timers. */
  startBigBreak(kind, now, extra) {
    if (this.asksOnScreen(kind)) {
      this.ask(kind, extra);
      return;
    }
    this.state.stats[kind] += 1;
    this.reset(now, true);
  }

  /** What a cycle reminder interrupts, so it can be undone. null for the others. */
  cycleFrom(kind) {
    if (!CYCLE_KINDS.includes(kind)) return null;
    const st = this.state;
    return { phase: st.phase, start: st.phaseStart, counted: kind === 'stand' ? 'stand' : 'move' };
  }

  /** A stand / move / rest reminder is due: wait for it on screen, or (a notification only) switch now. */
  startCycle(kind, from, now) {
    if (this.asksOnScreen(kind)) {
      this.ask(kind);
      return;
    }
    this.enterPhase(kind, now);
    this.state.autoFrom = from;
    this.state.stats[from.counted] += 1;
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
    if (othersNow || this.waterWaits(now)) return null;
    st.lastWater = now;
    return this.waterCard();
  }

  /** Too close to another reminder, or in a movement break. */
  waterWaits(now) {
    const st = this.state;
    if (st.lastOther && (now - st.lastOther) / MIN < 3) return true;
    // In a call that holds the cycle reminder back there is nothing to keep clear of.
    if (!this.settings.sitStand.enabled || (st.call && !this.asksInCall())) return false;
    return this.isBreakPhase() || this.cycleReminderWithin(now, 3);
  }

  /** The water reminder; tiny in a call. */
  waterCard() {
    const w = this.settings.water;
    const st = this.state;
    if (st.call) {
      return {
        kind: 'water',
        mini: true,
        title: 'Drink some water',
        lines: [`${st.stats.glasses} of ${w.goal} today`],
        sticky: false,
        choices: [{ action: 'done', label: 'Drank a glass' }, { action: 'snooze', label: 'Later', minutes: 15 }],
      };
    }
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
      const from = this.cycleFrom('stand');
      this.startCycle('stand', from, now);
      const lines = [
        `Raise the desk and stand for ${ss.standMin} minutes.`,
        this.foldEyes(now) || "Shift your weight now and then, and don't lock your knees.",
      ];
      if (spent >= ss.sitMin + 2) lines.unshift(`You've been sitting for ${fmtMin(spent)}.`);
      return { kind: 'stand', title: 'Time to stand', lines, sticky: true, doneLabel: 'Standing', keepGoing: this.keepGoingOffer(from, now) };
    } else if (st.phase === 'stand') {
      const from = this.cycleFrom('move');
      this.startCycle('move', from, now);
      const move = this.nextMove();
      const lines = [move.text, this.foldEyes(now), 'Then lower the desk and sit.'].filter(Boolean);
      st.lastEye = now; // moving around rests the eyes too
      if (spent >= ss.standMin + 2) lines.unshift(`You've been standing for ${fmtMin(spent)}.`);
      return {
        kind: 'move',
        title: `Move for ${ss.moveMin} minutes`,
        lines,
        sticky: this.asksOnScreen('move'), // stays until you're back
        countdownSec: ss.moveMin * 60,
        pic: move.pic,
        ...this.backChoice('move', 'sit'), // as the last line says
        keepGoing: this.keepGoingOffer(from, now),
      };
    } else {
      // Only a system notification, which can't be answered: move -> sit by the timer. autoFrom stays 'stand', so it can be undone.
      this.enterPhase('sit', now);
      st.lastEye = now; // as with Done (finishBreak)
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
      st.lastEye = now; // as with Done (finishBreak)
      return null;
    }
    const spent = (now - st.phaseStart) / MIN;
    const brk = this.breakPhase();
    const from = this.cycleFrom(brk);
    this.startCycle(brk, from, now);
    const eyes = this.foldEyes(now);
    st.lastEye = now; // moving around rests the eyes too
    const text = breakCopy(setup, c.breakMin);
    const lines = [];
    if (spent >= c.workMin + 2) lines.push(`You've been ${work === 'sit' ? 'sitting' : 'standing'} for ${fmtMin(spent)}.`);
    if (text.before) lines.push(text.before);
    const move = this.nextMove();
    lines.push(move.text);
    if (eyes) lines.push(eyes);
    if (text.after) lines.push(text.after);
    return {
      kind: brk,
      title: text.title,
      lines,
      sticky: this.asksOnScreen(brk), // stays until you're back
      countdownSec: c.breakMin * 60,
      pic: move.pic,
      keepGoing: this.keepGoingOffer(from, now),
    };
  }

  eyesDue(now) {
    const { eyes } = this.settings;
    return eyes.enabled && (now - this.state.lastEye) / MIN >= eyes.everyMin;
  }

  /** The eye break that is due becomes a line of the cycle reminder coming up now. null when none is due. */
  foldEyes(now) {
    if (!this.eyesDue(now)) return null;
    this.state.lastEye = now;
    this.state.stats.eyes += 1;
    this.state.snoozed = this.state.snoozed.filter((s) => s.reminder.kind !== 'eyes'); // a snoozed one is part of this
    return EYES_TOO;
  }

  /**
   * Does the next eye break wait for the next cycle reminder, instead of a pop-up of its own shortly before it?
   * With eyes.combine it waits up to half its interval (every 20 min: 10 min), counted from when it's due, so one that
   * is already late, or a posture you keep for longer, doesn't put it off. Without, only when the two all but coincide.
   */
  eyesJoinCycle(now) {
    if (this.cycleReminderWithin(now, 3)) return true;
    const { eyes, sitStand } = this.settings;
    if (!eyes.combine || !sitStand.enabled || this.isBreakPhase()) return false;
    return (this.state.phaseDue - this.state.lastEye) / MIN <= eyes.everyMin * 1.5;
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

  /** Current posture as BreakBuddy believes it: 'sit' | 'stand' | 'move' | 'rest', or null when the cycle is off or it's asking. */
  posture() {
    return this.settings.sitStand.enabled && !this.postureUnknown() ? this.state.phase : null;
  }

  /** Minutes in the current posture. */
  postureMinutes(now = new Date()) {
    return (now - this.state.phaseStart) / MIN;
  }

  /**
   * The user says they are sitting or standing. If they never followed the last automatic
   * switch (notifications only: those can't be answered), undo it: the posture counts from when
   * they really started, and the next reminder comes when it normally would, but at least graceMin
   * from now. Otherwise, or with undo: false ("Switch to sitting"), they switched just now.
   * Returns true if anything changed.
   */
  setPosture(posture, now = new Date(), { undo = true } = {}) {
    const cfg = this.settings;
    const st = this.state;
    if (!cfg.sitStand.enabled) return false;
    const allowed = this.isSingle() ? [this.workPosture()] : ['sit', 'stand'];
    if (!allowed.includes(posture)) return false;
    // A reminder is waiting for an answer, and this is one.
    if (this.onBigBreak()) {
      this.finishBreak(now, posture);
      return true;
    }
    const a = st.asked;
    if (a) st.lastOther = now; // just answered: water keeps its distance
    if (a && a.kind === 'posture') {
      this.enterPhase(posture, now);
      st.autoFrom = null;
      return true;
    }
    if (a && st.call && posture === st.phase) {
      // "Still sitting / standing" in a call: asked again a little later. The usual limits don't apply there.
      st.asked = null;
      st.phaseDue = new Date(now.getTime() + cfg.sitStand.continueMin * MIN);
      return true;
    }
    if (a && a.kind === 'sit') {
      this.enterPhase('sit', now);
      st.autoFrom = null;
      return true;
    }
    if (a && a.shownAt && !this.isSingle()) {
      this.finishBreak(now, posture); // back from the movement break
      return true;
    }
    if (a && CYCLE_KINDS.includes(a.kind)) {
      if ((a.before || st).phase === posture) {
        // Still sitting / standing: it didn't happen.
        this.takeBack(now);
        this.dropSnoozedCycle();
        this.graceFrom(now);
        st.autoFrom = null;
        return true;
      }
      if (a.kind === 'stand') {
        this.stoodUp(now);
        return true;
      }
    }
    if (undo && st.autoFrom && st.autoFrom.phase === posture) {
      // Undo the switch that didn't happen, and its count.
      const from = st.autoFrom;
      this.dropSnoozedCycle();
      st.stats[from.counted] = Math.max(0, st.stats[from.counted] - 1);
      this.enterPhase(posture, now, from.start);
      this.graceFrom(now);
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

  /** The next cycle reminder comes no sooner than graceMin from now. */
  graceFrom(now) {
    const graceDue = new Date(now.getTime() + this.settings.sitStand.graceMin * MIN);
    if (this.state.phaseDue < graceDue) this.state.phaseDue = graceDue;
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
    if (this.onBreak()) {
      this.finishBreak(now);
      st.autoFrom = null;
      return true;
    }
    if (!this.isBreakPhase()) st.stats.move += 1; // a break in progress was already counted
    this.enterPhase(this.workPosture(), now);
    st.lastEye = now; // moving around rests the eyes too
    st.autoFrom = null;
    return true;
  }

  /** Minutes "keep going" can add to the current posture right now (0 if none). */
  keepGoingRoom(now = new Date()) {
    const st = this.state;
    if (!this.settings.sitStand.enabled || this.isBreakPhase() || this.postureUnknown()) return 0;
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
    if (st.asked && !BIG_BREAKS.includes(st.asked.kind)) st.asked = null;
    this.dropSnoozedCycle();
    return Math.round((due - base) / MIN);
  }

  /** "Keep sitting / Keep standing" on a pop-up: undo the switch it asked for, then add the offered minutes. */
  continueFrom(reminder, now = new Date()) {
    const offer = reminder && reminder.keepGoing;
    if (!offer) return 0;
    if (this.state.asked && this.state.asked.kind === reminder.kind) {
      // It waited for this answer, and nothing has switched yet.
      this.takeBack(now);
      const added = this.keepGoing(offer.minutes, now);
      if (!added) this.graceFrom(now); // answered late, past the limit: don't ask again this instant
      return added;
    }
    if (this.state.phase !== offer.posture) {
      if (!this.setPosture(offer.posture, now)) return 0;
      this.state.phaseDue = now; // the extension below starts now, not after the grace period
    }
    return this.keepGoing(offer.minutes, now);
  }

  dropSnoozedCycle() {
    this.state.snoozed = this.state.snoozed.filter((s) => !['stand', 'move', 'rest'].includes(s.reminder.kind));
  }

  /** The next movement: { text, pic }. */
  nextMove() {
    const m = moveAt(this.settings, this.state.stretchIdx);
    this.state.stretchIdx += 1;
    return m;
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
    if (this.isPaused() && !this.onBreak()) {
      if (st.pausedForSession || !st.pausedUntil) return ['Paused until the end of this session'];
      const t = st.pausedUntil;
      return [`Paused until ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`];
    }
    if (mode === 'off-hours') return ['Outside working hours'];
    if (mode === 'away') return [st.asked ? 'Away: your reminder is still waiting' : 'Away: timers restart when you return'];
    if (st.call) {
      const t = st.call.since;
      const at = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      const lines = [`In a call since ${at}${st.call.app ? ` (${st.call.app})` : ''}: ${this.asksInCall() || this.waterInCall() ? 'other reminders wait' : 'reminders wait'}`];
      if (this.asksInCall() && !this.postureUnknown()) {
        const next = st.phase === 'sit' ? 'stand' : 'sit';
        lines.push(this.askedKind() ? `Time to ${next}?` : `${next === 'sit' ? 'Sit' : 'Stand'} in ${fmtMin((st.phaseDue - now) / MIN)}`);
      }
      if (this.waterInCall()) lines.push(this.waterStatus(now));
      return lines;
    }
    if (this.askedKind() === 'posture') return ['Are you sitting or standing? See the small pop-up'];
    if (this.onBreak()) {
      const button = this.askedKind() === 'own' ? 'Back to work' : 'back' in this.backChoice(this.askedKind()) ? 'Back' : 'Done';
      return [`On a break for ${fmtMin(Math.floor((now - st.asked.shownAt) / MIN))}: click ${button} when you return`];
    }
    const lines = this.upcoming(now).map((u) => `${u.label} in ${fmtMin((u.due - now) / MIN)}`);
    if (cfg.sitStand.enabled && this.askedKind() === 'stand') lines.unshift('Time to stand: click Standing once you do');
    if (this.askedKind() === 'place') lines.unshift('Where are you working today? See the small pop-up');
    if (cfg.water.enabled) lines.push(this.waterStatus(now));
    return lines;
  }

  /** The timers that are running, as { label, due }: the movement cycle first, then eyes and the long break. */
  upcoming(now) {
    const cfg = this.settings;
    const st = this.state;
    const list = [];
    const snoozedCycle = st.snoozed.find((s) => CYCLE_KINDS.includes(s.reminder.kind));
    if (cfg.sitStand.enabled && this.askedKind() !== 'stand') {
      const next = this.isSingle()
        ? { sit: 'Move', stand: 'Rest', move: 'Sit', rest: 'Stand' }[st.phase]
        : { sit: 'Stand', stand: 'Move', move: 'Sit' }[st.phase];
      const due = snoozedCycle ? Math.max(snoozedCycle.due, st.phaseDue) : st.phaseDue;
      list.push({ label: next, due: Number(due) });
    }
    if (cfg.eyes.enabled) {
      // One that joins the next cycle reminder comes when that does.
      const own = st.lastEye.getTime() + cfg.eyes.everyMin * MIN;
      const snoozedEyes = st.snoozed.find((s) => s.reminder.kind === 'eyes');
      const joined = this.eyesJoinCycle(now) ? Math.max(own, st.phaseDue, snoozedCycle ? snoozedCycle.due : 0) : own;
      const due = snoozedEyes ? snoozedEyes.due : joined;
      list.push({ label: 'Eye break', due: Number(due) });
    }
    if (cfg.longBreak.enabled) list.push({ label: 'Long break', due: st.lastLong.getTime() + cfg.longBreak.everyMin * MIN });
    return list;
  }

  /** Which icon the tray shows: 'paused', 'call', 'break' or 'normal'. Checked in the same order as status(), so they agree. */
  trayState(mode = 'active') {
    if (this.isPaused() && !this.onBreak()) return 'paused';
    if (mode === 'off-hours' || mode === 'away') return 'normal';
    if (this.inCall()) return 'call';
    // A movement break shown as a notification only: nothing to answer, its timer ends it.
    return this.onBreak() || ['move', 'rest'].includes(this.posture()) ? 'break' : 'normal';
  }

  /** The countdown in the macOS menu bar: the time in the first line of status(), or '' when nothing is counting down. */
  countdown(now = new Date(), mode = 'active') {
    if (this.trayState(mode) !== 'normal' || mode === 'off-hours' || mode === 'away' || this.askedKind()) return '';
    const [next] = this.upcoming(now);
    return next ? fmtMin((next.due - now) / MIN) : '';
  }

  waterStatus(now) {
    const w = this.settings.water;
    const { stats, lastWater } = this.state;
    return stats.glasses >= w.goal ? `Water: goal reached, ${stats.glasses} glasses` : `Water in ${fmtMin(w.everyMin - (now - lastWater) / MIN)}`;
  }
}

module.exports = { Scheduler, PLACES, CALL_MAX_MIN, BREAK_MAX_MIN, EYES_TOO, isWorkingTime, shiftDayKey, fmtMin, parseHM, breakCopy };
