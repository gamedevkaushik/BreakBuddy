'use strict';

const path = require('path');
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  globalShortcut,
  Notification,
  Tray,
  ipcMain,
  nativeImage,
  net,
  powerMonitor,
  nativeTheme,
  screen,
  shell,
} = require('electron');

const { Scheduler, PLACES, EYES_TOO, fmtMin, breakCopy } = require('./scheduler');
const { MOVES, tipsFor, moveAt } = require('./content');
const { SettingsStore, DEFAULTS, SETUPS, SNOOZE_CHOICES, normalize } = require('./settings');
const { ACTIONS } = require('./shortcuts');
const { PACES, paceOf, applyPace } = require('./pace');
const { HistoryStore, TodayStore, addDay, report } = require('./history');
const { applyStartAtLogin } = require('./autostart');
const { enqueue, slot } = require('./popupQueue');
const { presentation, headsUpCard, EMERGENCY_HOLD_MS } = require('./presentation');
const { RELEASES_API, RELEASES_PAGE, DAY_MS, newerRelease, safeReleaseUrl, checkDue } = require('./updates');
const { CallDetector, withoutIgnored } = require('./calls');
const { createProbe } = require('./callProbe');

const TICK_MS = 15 * 1000;
const PROJECT_URL = 'https://github.com/gamedevkaushik/BreakBuddy';
const ASSETS = path.join(__dirname, '..', 'assets');
const isMac = process.platform === 'darwin';

// Smoke-test hook used in CI: start, run a few ticks, write a report, quit.
const SELFTEST = process.env.BREAKBUDDY_SELFTEST || '';
// The self-test gets its own settings folder, so it never changes (or clashes with) a real install.
if (SELFTEST) app.setPath('userData', path.join(SELFTEST, 'userdata'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

if (process.platform === 'win32') app.setAppUserModelId('io.github.breakbuddy');

let store;
let scheduler;
let history;
let todayStore;
let lastTodaySave = 0;
let selfTestBoot = null; // what the self-test found at start-up (today.json from an earlier run)
const TODAY_SAVE_MS = 60 * 1000;
let tray = null;
let settingsWin = null;
let welcomeWin = null;
let popupWin = null;
let popupReady = false;
let popupQueue = [];
let currentReminder = null;
let popupCard = null; // what the pop-up window shows: the current reminder, the heads-up before its full-screen break, or a note
let popupAnchor = null; // where the pop-up's bottom right corner is: { display, right, bottom }
// Calls and meetings (see calls.js). The self-test feeds made-up samples and starts and ends calls at once.
const callDetector = new CallDetector(SELFTEST ? { startSec: 0, endSec: 0 } : undefined);
let callProbe = null;
let callProbing = false;
let callSample; // the last answer from the probe: { inUse, mic, camera, apps }, null if it can't tell, undefined before the first
let selfTestSample = { inUse: false, mic: false, camera: false, apps: [] };
let manualMeeting = null; // "I'm in a meeting": { since, until }
let selfTestRealProbe; // what the real check answered in the self-test
let lastMode = 'active';
let quitting = false;
let lockedAt = null;
let timer = null;

// ---------------------------------------------------------------- reminders

function idleSeconds() {
  // The self-test acts as someone at the computer: on a machine nobody is touching, the real idle time
  // would put BreakBuddy in "away" mode and hide the tray items it checks.
  if (SELFTEST) return 0;
  if (lockedAt) return (Date.now() - lockedAt) / 1000;
  try {
    return powerMonitor.getSystemIdleTime();
  } catch {
    return 0;
  }
}

function tick() {
  if (!SELFTEST && checkDue(store.data.updates.autoCheck, lastUpdateAttempt, Date.now())) checkForUpdates(false);
  const now = new Date();
  checkCalls();
  applyCall(now);
  // Never wait for an answer to a reminder that is no longer on screen or in the queue.
  const asked = scheduler.askedKind();
  if (asked && ![currentReminder, ...popupQueue].some((r) => r && r.kind === asked && !r.test)) scheduler.unask(now);
  const { reminders, mode } = keepInStep(() => scheduler.tick(now, idleSeconds()));
  lastMode = mode;
  saveHistory(now);
  for (const r of reminders) showReminder(r);
  notifyUpdate();
  refreshTray();
}

/**
 * Run something that may settle the reminder waiting for an answer (timers restarted after time away, the
 * working day ended, a tray item): its pop-up then no longer applies and closes.
 */
function keepInStep(fn) {
  const before = scheduler.askedKind();
  const result = fn();
  if (before && scheduler.askedKind() !== before) {
    const stale = (r) => r.kind === before && !r.test;
    popupQueue = popupQueue.filter((r) => !stale(r));
    if (currentReminder && stale(currentReminder)) nextPopup();
  }
  return result;
}

/** Reminders on screen have buttons, so the scheduler waits for the answer. A system notification alone has none. */
function asksOnScreen(kind) {
  const pres = presentation({ kind }, store.data);
  return pres.popup || pres.fullScreen;
}

// ------------------------------------------------------------------- calls

/** Ask the system whether a microphone or camera is in use; the answer is applied when it comes. */
function checkCalls() {
  if (!store.data.calls.enabled || callProbing) return;
  callProbing = true;
  const sample = SELFTEST ? Promise.resolve(selfTestSample) : (callProbe || (callProbe = createProbe(app))).check();
  sample
    .then((s) => {
      callSample = s;
      const now = new Date();
      const r = callDetector.update(withoutIgnored(s, store.data.calls.ignoreApps), now);
      // One call ended and another goes on (an app that keeps the microphone on reached the limit): two calls.
      if (r.ended && r.call) keepInStep(() => scheduler.setCall(null, now, r.ended.until));
      applyCall(now, r.ended ? r.ended.until : undefined);
    })
    .catch(() => {})
    .finally(() => {
      callProbing = false;
    });
}

/** The call now: detected, or marked with "I'm in a meeting". */
function currentCall(now) {
  if (store.data.calls.enabled && callDetector.call) return callDetector.call;
  if (manualMeeting && now < manualMeeting.until) return { since: manualMeeting.since, app: null };
  return null;
}

function applyCall(now = new Date(), endedAt = undefined) {
  if (manualMeeting && now >= manualMeeting.until) manualMeeting = null;
  const was = scheduler.inCall();
  keepInStep(() => scheduler.setCall(currentCall(now), now, endedAt));
  if (!was && scheduler.inCall()) clearScreenForCall();
  if (was !== scheduler.inCall()) callsChanged();
}

/** The tray and an open Settings window show whether a call is on. */
function callsChanged() {
  refreshTray();
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('calls:changed');
}

/** A call started: put away the pop-up and any full-screen break. They aren't answered; the catch-up comes after. */
function clearScreenForCall() {
  popupQueue = [];
  currentReminder = null;
  clearHeadsUp();
  if (popupWin && !popupWin.isDestroyed()) popupWin.hide();
  closeBreakWindows();
}

function startMeeting(minutes) {
  const now = new Date();
  manualMeeting = { since: now, until: new Date(now.getTime() + minutes * 60000) };
  applyCall(now);
  refreshTray();
}

function endCall() {
  if (manualMeeting) {
    manualMeeting = null; // "Meeting over": a real meeting, counted
    applyCall(new Date());
  } else if (callDetector.call) {
    callDetector.ignore(); // "Not in a call": a false alarm, not counted
    keepInStep(() => scheduler.cancelCall());
  }
  callsChanged();
}

/** "Never count Krisp as a call": for an app that keeps the microphone or camera on (Windows and Linux name it). */
function ignoreCallApp(name) {
  const ignoreApps = [...store.data.calls.ignoreApps, name];
  const saved = store.save({ ...store.data, calls: { ...store.data.calls, ignoreApps } });
  scheduler.updateSettings(saved, new Date());
  pushSettingsToWindow(saved);
  if (!callDetector.leaveOut(name)) keepInStep(() => scheduler.cancelCall());
  callsChanged();
}

function callItems() {
  if (scheduler.inCall()) {
    const apps = !manualMeeting && callDetector.call ? callDetector.call.apps.slice(0, 3) : [];
    return [
      { label: manualMeeting ? 'Meeting over' : 'Not in a call', click: () => endCall() },
      ...apps.map((name) => ({ label: `Never count ${name} as a call`, click: () => ignoreCallApp(name) })),
    ];
  }
  return [
    {
      label: "I'm in a meeting",
      submenu: [
        { label: '30 minutes', click: () => startMeeting(30) },
        { label: '1 hour', click: () => startMeeting(60) },
        { label: '2 hours', click: () => startMeeting(120) },
      ],
    },
  ];
}

/** For Settings: whether detection works on this computer. */
function callInfo() {
  return {
    enabled: store.data.calls.enabled,
    checked: callSample !== undefined,
    available: Boolean(callSample),
    unreliable: Boolean(callSample && callSample.unreliable),
    detail: (callSample && callSample.detail) || '',
    inCall: scheduler.inCall(),
    how: (callProbe || (callProbe = createProbe(app))).name,
  };
}

ipcMain.handle('calls:info', () => callInfo());

// ------------------------------------------------------------------ history

/** Finished days go into history.json; today's state is saved about once a minute and on quit. */
function saveHistory(now = new Date(), force = false) {
  try {
    const closed = scheduler.takeClosedDays();
    if (closed.length) history.add(closed, store.data.history.keepDays, now);
    if (force || closed.length || Date.now() - lastTodaySave >= TODAY_SAVE_MS) {
      todayStore.save(scheduler.snapshot(now));
      lastTodaySave = Date.now();
    }
  } catch (err) {
    console.error('Could not save the history:', err.message);
  }
}

/** What the user did with the reminder on screen (not "Try one" samples). */
function recordResponse(reminder, outcome, posture = null) {
  if (scheduler.recordResponse(reminder, outcome, new Date(), posture)) saveHistory(new Date(), true);
}

function historyInfo() {
  const days = history.days;
  return { days: days.length, since: days.length ? days[0].date : null };
}

/** "Clear history": past days and today's totals. Asks first, unless the self-test calls it. */
async function clearHistory(ask = true) {
  if (ask) {
    const { response } = await dialog.showMessageBox(settingsWin && !settingsWin.isDestroyed() ? settingsWin : undefined, {
      type: 'warning',
      buttons: ['Cancel', 'Clear history'],
      defaultId: 0,
      cancelId: 0,
      message: 'Clear your BreakBuddy history?',
      detail: "This deletes every saved day and today's totals from this computer. It can't be undone.",
    });
    if (response !== 1) return historyInfo();
  }
  history.clear();
  scheduler.clearToday();
  saveHistory(new Date(), true);
  refreshTray();
  return historyInfo();
}

ipcMain.handle('history:info', () => historyInfo());
// A week or month report; today's numbers so far are included.
ipcMain.handle('history:report', (_e, kind, offset) => {
  const today = scheduler.dayRecord();
  const days = today ? addDay(history.days, today) : history.days;
  const off = Math.max(-1000, Math.min(0, Math.round(Number(offset) || 0)));
  return { ...report(days, kind === 'month' ? 'month' : 'week', off, new Date()), setup: store.data.setup };
});
ipcMain.handle('history:clear', () => clearHistory(true));

// ------------------------------------------------------------------ updates

// state: idle | checking | current | available | error
let update = { state: 'idle', latest: null, checkedAt: null };
let lastUpdateAttempt = 0;
let notifiedVersion = null;
let updateNoticeDue = false; // found by the daily check; told once, and not during a call

function updateState() {
  return { ...update, current: app.getVersion() };
}

function setUpdate(next) {
  update = { ...update, ...next };
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('updates:state', updateState());
  refreshTray();
}

/** Apply a release list from GitHub (also used by the self-test, which never goes online). */
function applyReleases(releases, manual) {
  const latest = newerRelease(releases, app.getVersion());
  setUpdate({ state: latest ? 'available' : 'current', latest, checkedAt: Date.now() });
  // An automatic check tells you once per version; a manual one already shows it in Settings.
  updateNoticeDue = Boolean(latest) && (updateNoticeDue || !manual) && notifiedVersion !== latest.version;
  notifyUpdate();
}

/** "BreakBuddy x is available": waits until a call is over (tick() tries again). */
function notifyUpdate() {
  const { latest } = update;
  if (!updateNoticeDue || !latest || scheduler.inCall()) return;
  updateNoticeDue = false;
  notifiedVersion = latest.version;
  if (!SELFTEST && Notification.isSupported()) {
    const n = new Notification({
      title: `BreakBuddy ${latest.version} is available`,
      body: `You have ${app.getVersion()}. Click to open the download page.`,
      icon: isMac ? undefined : path.join(ASSETS, 'icon.png'),
    });
    n.on('click', () => openUpdatePage());
    n.show();
  }
}

/** Ask GitHub for the release list. Only this request leaves the machine; it carries nothing about the user. */
async function checkForUpdates(manual) {
  if (update.state === 'checking') return updateState();
  lastUpdateAttempt = Date.now();
  setUpdate({ state: 'checking' });
  try {
    const res = await net.fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `BreakBuddy/${app.getVersion()}` },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    applyReleases(await res.json(), manual);
  } catch (err) {
    console.warn('Update check failed:', err && err.message);
    setUpdate({ state: 'error' });
  }
  return updateState();
}

function openUpdatePage() {
  shell.openExternal(update.latest ? safeReleaseUrl(update.latest.url) : RELEASES_PAGE);
}

ipcMain.handle('updates:check', () => checkForUpdates(true));
ipcMain.handle('updates:open', () => openUpdatePage());

function showReminder(reminder) {
  const pres = presentation(reminder, store.data);
  if (pres.notify) showNotification(reminder);
  // Pop-ups and full-screen breaks share one queue: one reminder on screen at a time.
  if (pres.popup || pres.fullScreen) queueReminder(reminder);
}

function queueReminder(reminder) {
  const next = enqueue(popupQueue, currentReminder, reminder);
  popupQueue = next.queue;
  if (next.replaceCurrent) {
    currentReminder = reminder;
    present(reminder);
  } else if (!currentReminder) {
    nextPopup();
  }
}

/** Put a reminder on screen: the corner pop-up, or a full-screen break. */
function present(reminder) {
  const pres = presentation(reminder, store.data);
  if (headsUp && headsUp.reminder !== reminder) clearHeadsUp();
  if (pres.headsUpSec && !announced.has(reminder)) {
    showHeadsUp(reminder, pres);
    return;
  }
  scheduler.shown(reminder, new Date()); // a break starts now, and lasts until it's answered
  if (pres.fullScreen) {
    if (popupWin && !popupWin.isDestroyed()) popupWin.hide();
    showFullScreen(reminder, pres);
    return;
  }
  closeBreakWindows();
  ensurePopup();
  if (popupReady) sendToPopup(reminder);
}

// ------------------------------------------- heads-up before a full-screen break

let headsUp = null; // { reminder, card, timer }: the break it announces hasn't started, so the scheduler still waits
let headsUpSec = null; // the self-test's shorter one
const announced = new WeakSet(); // reminders whose heads-up is over: these go on screen

function showHeadsUp(reminder, pres) {
  closeBreakWindows();
  if (!headsUp) {
    const ms = (headsUpSec || pres.headsUpSec) * 1000;
    headsUp = { reminder, card: headsUpCard(reminder, pres, Date.now() + ms), timer: setTimeout(startAnnounced, ms) };
  }
  ensurePopup();
  if (popupReady) sendToPopup(headsUp.card);
}

/** Its time is up, or "Start now". */
function startAnnounced() {
  if (!headsUp) return;
  const { reminder } = headsUp;
  clearHeadsUp();
  announced.add(reminder);
  if (currentReminder === reminder) present(reminder);
}

function clearHeadsUp() {
  if (headsUp) clearTimeout(headsUp.timer);
  headsUp = null;
}

/** Paused, or a break taken meanwhile: a break that was only announced doesn't start. */
function dropAnnounced() {
  if (headsUp) nextPopup();
}

ipcMain.on('popup:start', () => startAnnounced());

/** Seconds this break has been going on: its timer carries on when the pop-up comes back (after a sample). */
function breakElapsed(reminder) {
  const a = scheduler.state.asked;
  return a && a.shownAt && a.kind === reminder.kind && !reminder.test ? Math.max(0, (Date.now() - a.shownAt) / 1000) : 0;
}

// ------------------------------------------------------- full-screen breaks

let breakWins = []; // [{ win, primary }]
let breakLocked = false;
let breakUnlockTimer = null;

/**
 * Cover every display. The display with the mouse gets the buttons. In lock mode the break takes the
 * focus back whenever you switch away, until its timer ends. Closing the window (Cmd+W, Alt+F4) is
 * ignored; quitting BreakBuddy or the emergency exit always ends it.
 */
function showFullScreen(reminder, pres) {
  closeBreakWindows();
  const endsAt = pres.countdownSec > 0 ? Date.now() + (pres.countdownSec - breakElapsed(reminder)) * 1000 : null;
  const active = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  for (const display of screen.getAllDisplays()) {
    const primary = display.id === active.id;
    const win = new BrowserWindow({
      ...display.bounds,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      roundedCorners: false, // or the desktop shows in the corners
      enableLargerThanScreen: true,
      backgroundColor: '#0f131a',
      title: 'BreakBuddy break',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.on('close', (e) => e.preventDefault());
    if (primary) win.on('blur', onBreakBlur);
    win.loadFile(path.join(__dirname, 'renderer', 'break.html'));
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      win.webContents.send('break:show', {
        reminder,
        pres,
        primary,
        sound: primary && store.data.reminders.sound,
        endsAt,
        elapsedSec: breakElapsed(reminder),
        snooze: snoozeOffer(reminder),
        holdMs: EMERGENCY_HOLD_MS,
      });
      win.setBounds(display.bounds);
      if (primary) {
        win.show();
        win.focus();
        if (isMac) app.focus({ steal: true });
      } else {
        win.showInactive();
      }
    });
    breakWins.push({ win, primary });
  }
  breakLocked = pres.lock;
  if (pres.lock && endsAt) {
    breakUnlockTimer = setTimeout(() => {
      breakLocked = false;
    }, endsAt - Date.now());
  }
}

/** Lock mode: switching to another app brings the break straight back. */
function onBreakBlur() {
  if (!breakLocked) return;
  setTimeout(() => {
    const main = breakWins.find((b) => b.primary);
    if (!breakLocked || !main || main.win.isDestroyed()) return;
    if (isMac) app.focus({ steal: true });
    main.win.show();
    main.win.moveTop();
    main.win.focus();
  }, 100);
}

function closeBreakWindows() {
  clearTimeout(breakUnlockTimer);
  breakLocked = false;
  for (const { win } of breakWins) if (!win.isDestroyed()) win.destroy();
  breakWins = [];
}

ipcMain.on('break:skip', () => {
  console.log('Break skipped with the emergency exit');
  recordResponse(currentReminder, 'skipped');
  afterAnswer();
});

function showNotification(reminder) {
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: reminder.title,
    body: reminder.lines.join('\n'),
    silent: !store.data.reminders.sound,
    icon: isMac ? undefined : path.join(ASSETS, 'icon.png'),
    timeoutType: reminder.sticky ? 'never' : 'default',
  });
  n.on('click', () => openSettings());
  // macOS can refuse to show it (notifications not allowed): then the pop-up does, or nobody would know.
  n.on('failed', (_e, error) => {
    console.warn('Notification not shown:', error);
    notificationFailed(reminder);
  });
  n.show();
}

function notificationFailed(reminder) {
  const pres = presentation(reminder, store.data);
  if (!pres.popup && !pres.fullScreen && !scheduler.inCall()) queueReminder(reminder); // else it's on screen already
}

/** One line in the pop-up window for a moment, with nothing to answer. Never in the way of a reminder. */
function showNote(title) {
  if (currentReminder) return;
  const card = { kind: 'note', mini: true, sticky: true, title, lines: [], choices: [] };
  popupCard = card;
  ensurePopup();
  if (popupReady) sendToPopup(card);
  setTimeout(() => {
    if (popupCard === card && !currentReminder && popupWin && !popupWin.isDestroyed()) popupWin.hide();
  }, 2500);
}

function ensurePopup() {
  if (popupWin && !popupWin.isDestroyed()) return popupWin;
  popupReady = false;
  popupWin = new BrowserWindow({
    width: 432,
    height: 200,
    show: false,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: false,
    backgroundColor: '#1f2430',
    title: 'BreakBuddy',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  popupWin.setAlwaysOnTop(true, 'floating');
  if (isMac) popupWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  popupWin.loadFile(path.join(__dirname, 'renderer', 'popup.html'));
  popupWin.webContents.once('did-finish-load', () => {
    popupReady = true;
    if (currentReminder) present(currentReminder);
    else if (popupCard && popupCard.kind === 'note') sendToPopup(popupCard);
  });
  popupWin.on('moved', keepAnchor); // dragged away: it stays there when it gets taller or shorter
  popupWin.on('closed', () => {
    popupWin = null;
    popupReady = false;
    // Closed with the keyboard (Cmd+W, Alt+F4) instead of a button: the same as Done.
    if (quitting || !currentReminder || breakWins.length || headsUp) return; // the heads-up is gone, its break still comes
    if (currentReminder.mini && currentReminder.sticky && !currentReminder.test) {
      present(currentReminder); // closing it doesn't say whether you sit or stand
      return;
    }
    recordResponse(currentReminder, currentReminder.doneLabel ? 'auto' : 'done'); // nor that you stood up, or drank a glass
    afterAnswer();
  });
  return popupWin;
}

/** Where a new pop-up goes: the bottom right of the display you're using (the one with the mouse), or always the main one. */
function setAnchor() {
  const display = store.data.reminders.screen === 'main' ? screen.getPrimaryDisplay() : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { workArea } = display;
  popupAnchor = { display: display.id, right: workArea.x + workArea.width - 16, bottom: workArea.y + workArea.height - 16 };
}

function keepAnchor() {
  if (!popupWin || popupWin.isDestroyed() || !popupAnchor) return;
  const b = popupWin.getBounds();
  popupAnchor = { display: screen.getDisplayMatching(b).id, right: b.x + b.width, bottom: b.y + b.height };
}

function placePopup(height) {
  if (!popupWin || popupWin.isDestroyed()) return;
  if (!popupAnchor || !screen.getAllDisplays().some((d) => d.id === popupAnchor.display)) setAnchor(); // or that display was unplugged
  const { workArea } = screen.getAllDisplays().find((d) => d.id === popupAnchor.display);
  const mini = Boolean(popupCard && popupCard.mini);
  // Fonts differ: Linux's default needs more room for "Where are you working today?".
  const w = !mini ? 432 : ['place', 'note'].includes(popupCard.kind) ? 300 : 250;
  const h = Math.max(mini ? 34 : 150, Math.min(420, Math.round(height)));
  const x = Math.max(workArea.x, Math.min(popupAnchor.right, workArea.x + workArea.width) - w);
  const y = Math.max(workArea.y, Math.min(popupAnchor.bottom, workArea.y + workArea.height) - h);
  popupWin.setBounds({ x, y, width: w, height: h });
  // Windows sizes a window for the display it comes from: once more when it moved to one with another scale.
  const now = popupWin.getBounds();
  if (process.platform === 'win32' && (now.width !== w || now.height !== h)) popupWin.setBounds({ x, y, width: w, height: h });
}

/** The Snooze button's time, and the other choices behind its arrow. */
function snoozeOffer(reminder) {
  return { min: reminder.snoozeMin || store.data.reminders.snoozeMin, choices: SNOOZE_CHOICES };
}

function sendToPopup(reminder) {
  popupCard = reminder;
  setAnchor();
  popupWin.webContents.send('popup:show', { reminder, sound: store.data.reminders.sound && !reminder.mini, elapsedSec: breakElapsed(reminder), snooze: snoozeOffer(reminder) });
  placePopup(reminder.mini ? 60 : 200);
  popupWin.showInactive();
}

function nextPopup() {
  currentReminder = popupQueue.shift() || null;
  if (!currentReminder) {
    clearHeadsUp();
    if (popupWin && !popupWin.isDestroyed()) popupWin.hide();
    closeBreakWindows();
    return;
  }
  present(currentReminder);
}

/** A reminder was answered: show the next one, and the tray is up to date at once (not at the next tick). */
function afterAnswer() {
  nextPopup();
  if (lastMode === 'break' && !scheduler.onBreak()) lastMode = 'active';
  refreshTray();
}

ipcMain.on('popup:done', (_e, how) => {
  recordResponse(currentReminder, how === 'auto' ? 'auto' : 'done');
  afterAnswer();
});
/** "Back, sitting" / "Back, standing" on a break at a sit-stand desk. */
ipcMain.on('popup:back', (_e, posture) => {
  if (!currentReminder || !currentReminder.back || !['sit', 'stand'].includes(posture)) return;
  recordResponse(currentReminder, 'done', posture);
  afterAnswer();
});
ipcMain.on('popup:snooze', (_e, minutes) => {
  if (currentReminder) {
    recordResponse(currentReminder, 'snoozed');
    const { snoozed, ...rest } = currentReminder;
    scheduler.snooze(rest, Math.min(60, Math.max(1, Number(minutes) || 5)), new Date());
  }
  afterAnswer();
});
ipcMain.on('popup:keep', () => {
  if (currentReminder) {
    recordResponse(currentReminder, 'kept');
    scheduler.continueFrom(currentReminder, new Date());
  }
  afterAnswer();
});
/** The tiny pop-up in a call: you're sitting or standing. */
ipcMain.on('popup:posture', (_e, posture) => {
  const r = currentReminder;
  if (!r || !r.mini || r.kind === 'water' || !['sit', 'stand'].includes(posture)) return;
  if (!r.test) {
    scheduler.setPosture(posture, new Date());
    recordResponse(r, r.kind === 'posture' || r.kind === posture ? 'done' : 'kept');
  }
  afterAnswer();
});
/** "Where are you working today?" */
ipcMain.on('popup:place', (_e, setup) => {
  const r = currentReminder;
  if (!r || r.kind !== 'place' || !store.data.places.includes(setup)) return;
  recordResponse(r, 'done'); // answered first: switching mustn't close it a second time
  switchSetup(setup);
  afterAnswer();
});
ipcMain.on('popup:resize', (_e, height) => placePopup(Number(height) || 200));

// -------------------------------------------------------- keyboard shortcuts

let shortcutState = {}; // per action: 'on', 'taken' (another app has these keys), 'same' (as another action's) or 'off'
let shortcutsHeld = false; // while new keys are being typed in Settings

const SHORTCUTS = {
  pause: () => {
    if (scheduler.isPaused()) resumeReminders();
    else pauseFor(30);
    showNote(scheduler.isPaused() ? 'Reminders paused for 30 minutes' : 'Reminders are back on');
  },
  done: () => pressButton('done'),
  snooze: () => pressButton('snooze'),
};

function applyShortcuts() {
  globalShortcut.unregisterAll();
  const { enabled, ...keys } = store.data.shortcuts;
  const used = new Set();
  shortcutState = {};
  for (const action of ACTIONS) {
    const key = keys[action];
    if (!enabled || !key || shortcutsHeld) shortcutState[action] = 'off';
    else if (used.has(key)) shortcutState[action] = 'same';
    else {
      used.add(key);
      let ok = false;
      try {
        ok = globalShortcut.register(key, SHORTCUTS[action]);
      } catch {
        /* a key this system doesn't know */
      }
      shortcutState[action] = ok ? 'on' : 'taken';
    }
  }
}

/** Done or Snooze from the keyboard: the page clicks its own button, so one that is hidden can't be pressed. */
function pressButton(name) {
  const main = breakWins.find((b) => b.primary);
  const win = main ? main.win : popupWin;
  if (currentReminder && win && !win.isDestroyed() && win.isVisible()) win.webContents.send('button:press', name);
}

ipcMain.handle('shortcuts:info', () => shortcutState);
ipcMain.on('shortcuts:hold', (_e, held) => {
  shortcutsHeld = held === true;
  applyShortcuts();
});

// --------------------------------------------------------------------- tray

const TRAY_ICONS = { normal: 'tray', paused: 'trayPaused', call: 'trayCall', break: 'trayBreak' };
let trayShows = { state: null, countdown: '' }; // what is in the tray now: only changes are sent, so it never flickers

function trayIcon(state) {
  const img = nativeImage.createFromPath(path.join(ASSETS, `${TRAY_ICONS[state]}${isMac ? 'Template' : ''}.png`));
  if (isMac) img.setTemplateImage(true);
  return img;
}

/** The icon says when you're paused, in a call or on a break; on macOS, optionally with the time to the next reminder. */
function showTrayState(now) {
  const state = scheduler.trayState(lastMode);
  if (state !== trayShows.state) tray.setImage(trayIcon(state));
  const countdown = isMac && store.data.tray.countdown ? scheduler.countdown(now, lastMode) : '';
  if (countdown !== trayShows.countdown) tray.setTitle(countdown && ` ${countdown}`, { fontType: 'monospacedDigit' });
  trayShows = { state, countdown };
}

/** Close stand/move pop-ups that no longer match what the user is doing. */
function dropCyclePopups() {
  popupQueue = popupQueue.filter((r) => slot(r) !== 'cycle');
  if (currentReminder && slot(currentReminder) === 'cycle') nextPopup();
}

function correctPosture(posture, options) {
  if (keepInStep(() => scheduler.setPosture(posture, new Date(), options))) dropCyclePopups();
  if (lastMode === 'break' && !scheduler.onBreak()) lastMode = 'active';
  refreshTray();
}

/** "Take a break now": a full-screen break that lasts until "Back to work". */
function takeBreakNow() {
  if (scheduler.onBreak()) return;
  // What was on screen gives way: a reminder that needs an answer comes back if it's still due after the break.
  const later = [currentReminder, ...popupQueue].filter((r) => r && r.kind === 'wrap' && !r.test);
  popupQueue = [];
  const reminder = keepInStep(() => scheduler.startBreak(new Date()));
  popupQueue = later;
  clearHeadsUp();
  currentReminder = reminder;
  present(reminder);
  lastMode = 'break';
  refreshTray();
}

/** Not in a call (that clears the screen), nor outside working hours (nothing is counted then). */
function breakItems() {
  if (scheduler.onBreak() || lastMode === 'off-hours') return [];
  return [{ label: 'Take a break now', enabled: !scheduler.inCall(), click: () => takeBreakNow() }];
}

const SETUP_LABELS = {
  sitStand: 'Sit-stand desk',
  sitOnly: 'Sitting desk',
  standOnly: 'Standing desk',
  home: 'Sofa, bed or any chair',
};
const WORD = { sit: 'Sitting', stand: 'Standing', move: 'Moving', rest: 'Resting' };

function postureItems() {
  const single = scheduler.isSingle();
  if (scheduler.isPaused() || !(['active', 'break', 'away'].includes(lastMode) || (lastMode === 'call' && !single))) return [];
  const say = (label, p, options) => ({ label, click: () => correctPosture(p, options) });
  if (!single && store.data.sitStand.enabled) {
    if (scheduler.onBreak()) return [say('Back, sitting', 'sit'), say('Back, standing', 'stand'), { type: 'separator' }];
    if (scheduler.postureUnknown()) return [say("I'm sitting", 'sit'), say("I'm standing", 'stand'), { type: 'separator' }];
  }
  const posture = scheduler.posture();
  if (!posture || scheduler.onBigBreak()) return [];
  const now = new Date();
  const mins = fmtMin(scheduler.postureMinutes(now));
  const items = [];
  if (!single) {
    // Sit-stand desk: switch now, whatever the timers say. Only a switch BreakBuddy made by itself can be undone.
    items.push({ label: `${WORD[posture]} · ${mins}`, enabled: false });
    for (const p of ['sit', 'stand']) if (p !== posture) items.push(say(`Switch to ${WORD[p].toLowerCase()}`, p, { undo: false }));
    if (['stand', 'sit'].includes(scheduler.askedKind())) items.push(say(`Still ${WORD[posture].toLowerCase()}`, posture)); // the answer to "Time to stand"
    const before = scheduler.undoablePosture();
    if (before && before !== posture) items.push(say(before === 'sit' ? "I didn't stand up: still sitting" : "I didn't sit down: still standing", before));
  } else {
    // One working posture: show it, undo an ignored break, or record a break taken early.
    const work = scheduler.workPosture();
    const brk = work === 'stand' ? 'rest' : 'move';
    items.push({ label: `${WORD[posture]} · ${mins}`, enabled: false });
    if (scheduler.undoablePosture() === work) {
      items.push({ label: `I didn't ${brk}: still ${WORD[work].toLowerCase()}`, click: () => correctPosture(work) });
    }
    items.push({
      label: work === 'stand' ? 'I just rested my legs' : 'I just moved',
      click: () => {
        if (scheduler.didMove(new Date())) dropCyclePopups();
        refreshTray();
      },
    });
  }
  if (!scheduler.isBreakPhase()) {
    const room = scheduler.keepGoingRoom(now);
    const word = WORD[posture].toLowerCase();
    items.push({
      label: room > 0 ? `Keep ${word} +${room} min` : `Max ${word} time reached`,
      enabled: room > 0,
      click: () => {
        if (scheduler.keepGoing(room, new Date())) dropCyclePopups();
        refreshTray();
      },
    });
  }
  return [...items, { type: 'separator' }];
}

/** Settings changed outside the settings window: keep its copy in step. */
function pushSettingsToWindow(saved) {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings:changed', saved);
}

function switchSetup(setup) {
  if (store.data.setup === setup) return;
  const { places } = store.data;
  // One place: this is the new one. More: moving between them.
  const saved = store.save({ ...store.data, setup, places: places.includes(setup) ? places : [setup] });
  keepInStep(() => scheduler.updateSettings(saved, new Date()));
  dropCyclePopups();
  pushSettingsToWindow(saved);
  refreshTray();
}

function pauseFor(minutes) {
  keepInStep(() => scheduler.pause(new Date(Date.now() + minutes * 60000), new Date()));
  dropAnnounced();
  refreshTray();
}

function resumeReminders() {
  keepInStep(() => scheduler.resume(new Date()));
  tick(); // updates the mode (no longer 'paused') and the tray
}

function todayMoves(s) {
  const setup = store.data.setup;
  if (setup === 'sitStand') return `${s.stand} stands`;
  return `${s.move} ${setup === 'standOnly' ? 'rests' : 'moves'}`;
}

function waterToday() {
  const w = scheduler.water();
  return w ? `, ${w.glasses} of ${w.goal} glasses` : '';
}

/** "I drank a glass of water": counts a glass and drops a water pop-up that is waiting or on screen. */
function waterItems() {
  if (!scheduler.water()) return [];
  return [{ label: 'I drank a glass of water', click: () => drankWater() }];
}

function drankWater() {
  const now = new Date();
  popupQueue = popupQueue.filter((r) => r.kind !== 'water');
  if (currentReminder && currentReminder.kind === 'water' && !currentReminder.test) {
    // The water pop-up on screen, answered from the tray: the same as its "Drank a glass".
    scheduler.recordResponse(currentReminder, 'done', now);
    nextPopup();
  } else {
    scheduler.drankWater(now);
  }
  saveHistory(now, true);
  refreshTray();
}

/** Two places: one click to the other. More: choose among them. One: all setups, as it may have changed. */
function placeItems() {
  const { setup, places } = store.data;
  if (places.length === 2) {
    const other = places.find((p) => p !== setup);
    return [{ label: `Switch to ${PLACES[other].toLowerCase()}`, click: () => switchSetup(other) }];
  }
  const one = places.length === 1;
  const choice = (id) => ({ label: SETUP_LABELS[id], type: 'radio', checked: setup === id, click: () => switchSetup(id) });
  return [
    {
      label: `Working at: ${SETUP_LABELS[setup]}`,
      submenu: [
        ...(one ? SETUPS : places).map(choice),
        ...(one ? [{ type: 'separator' }, { label: 'More than one place…', click: () => openSettings('setup') }] : []),
      ],
    },
  ];
}

function buildMenu() {
  const lines = scheduler.status(new Date(), lastMode);
  const s = scheduler.state.stats;
  const breaks = s.move + s.long + s.meal + s.away;
  const paused = scheduler.isPaused();
  return Menu.buildFromTemplate([
    ...lines.map((label) => ({ label, enabled: false })),
    { type: 'separator' },
    ...(update.state === 'available'
      ? [{ label: `Update available: ${update.latest.version}…`, click: () => openUpdatePage() }, { type: 'separator' }]
      : []),
    { label: `Today: ${fmtMin(s.activeMin)} active${s.callMin >= 1 ? ` (${fmtMin(s.callMin)} in calls)` : ''}, ${todayMoves(s)}, ${breaks} breaks${s.breakMin >= 1 ? ` (${fmtMin(s.breakMin)})` : ''}${waterToday()}`, enabled: false },
    { type: 'separator' },
    ...postureItems(),
    ...waterItems(),
    ...callItems(),
    ...breakItems(),
    {
      label: 'I just took a break',
      click: () => {
        keepInStep(() => scheduler.tookBreak(new Date()));
        dropAnnounced();
        refreshTray();
      },
    },
    paused
      ? {
          label: 'Resume reminders',
          click: () => resumeReminders(),
        }
      : {
          label: 'Pause',
          submenu: [
            { label: '30 minutes', click: () => pauseFor(30) },
            { label: '1 hour', click: () => pauseFor(60) },
            { label: '2 hours', click: () => pauseFor(120) },
            {
              label: 'Until the end of this session',
              click: () => {
                keepInStep(() => scheduler.pauseForSession(new Date()));
                dropAnnounced();
                refreshTray();
              },
            },
          ],
        },
    { type: 'separator' },
    ...placeItems(),
    { label: 'Settings…', click: () => openSettings() },
    { label: 'Show a test reminder', click: () => showReminder(sampleReminder('stand')) },
    {
      label: update.state === 'checking' ? 'Checking for updates…' : 'Check for updates',
      enabled: update.state !== 'checking',
      click: () => {
        openSettings('general');
        checkForUpdates(true);
      },
    },
    { type: 'separator' },
    { label: 'Quit BreakBuddy', click: () => app.quit() },
  ]);
}

function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  const now = new Date();
  const lines = scheduler.status(now, lastMode);
  showTrayState(now);
  tray.setToolTip(`BreakBuddy: ${lines[0] || ''}`.slice(0, 120));
  tray.setContextMenu(buildMenu());
}

function createTray() {
  tray = new Tray(trayIcon('normal'));
  trayShows = { state: 'normal', countdown: '' };
  tray.on('click', () => {
    if (!isMac) tray.popUpContextMenu();
  });
  refreshTray();
}

// ----------------------------------------------------------------- settings

/** Open Settings, optionally on a tab (setup, schedule, breaks, reminders, general). */
function openSettings(tab) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (tab) settingsWin.webContents.send('settings:tab', tab);
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  settingsWin = pageWindow('settings.html', { width: 760, height: 760, title: 'BreakBuddy Settings' }, tab ? { query: { tab } } : undefined);
  settingsWin.on('closed', () => {
    settingsWin = null;
    if (shortcutsHeld) {
      shortcutsHeld = false; // closed while typing new keys
      applyShortcuts();
    }
  });
}

/** First run: three questions, where the tray icon is and a sample reminder (renderer/welcome.*). */
function openWelcome() {
  if (welcomeWin && !welcomeWin.isDestroyed()) {
    welcomeWin.show();
    welcomeWin.focus();
    return;
  }
  welcomeWin = pageWindow('welcome.html', { width: 620, height: 600, title: 'Welcome to BreakBuddy' });
  welcomeWin.on('closed', () => {
    welcomeWin = null;
  });
}

/** BreakBuddy was opened again while it's running, perhaps because its tray icon is hard to find. */
function openAgain() {
  if (!store) return; // still starting
  if (welcomeWin) openWelcome();
  else openSettings();
}

/** A normal window with one of the pages in renderer/. */
function pageWindow(file, options, load) {
  const win = new BrowserWindow({
    minWidth: 560,
    minHeight: 500,
    ...options,
    icon: isMac ? undefined : path.join(ASSETS, 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', file), load);
  win.once('ready-to-show', () => {
    win.show();
    if (isMac) app.focus({ steal: true });
  });
  return win;
}

/** "Try one" in Settings: a sample of each reminder, worded for the current setup. */
function sampleReminder(kind) {
  const c = store.data;
  const move = moveAt(c, 0);
  const back = (posture) => (c.setup === 'sitStand' && c.sitStand.enabled ? { back: posture } : {});
  const tip = tipsFor(c.setup).find((t) => t.startsWith('Posture')) || tipsFor(c.setup)[0];
  let cycleBreak = { kind: 'move', title: `Move for ${c.sitStand.moveMin} minutes`, lines: [move.text, 'Then lower the desk and sit.'], sticky: false, countdownSec: c.sitStand.moveMin * 60, pic: move.pic, ...back('sit') };
  if (c.setup !== 'sitStand') {
    const { breakMin } = c.cycles[c.setup];
    const text = breakCopy(c.setup, breakMin);
    cycleBreak = {
      kind: c.setup === 'standOnly' ? 'rest' : 'move',
      title: text.title,
      lines: [text.before, move.text, c.eyes.enabled && c.eyes.combine && EYES_TOO, text.after].filter(Boolean),
      sticky: false,
      countdownSec: breakMin * 60,
      pic: move.pic,
    };
  }
  const samples = {
    stand: { kind, title: 'Time to stand', lines: [`Raise the desk and stand for ${c.sitStand.standMin} minutes.`, EYES_TOO], sticky: true, doneLabel: 'Standing' },
    move: cycleBreak,
    eyes: { kind, title: '20-20-20 eye break', lines: ['Look at something about 6 m (20 ft) away for 20 seconds.', tip], sticky: false, countdownSec: 20, pic: 'look-far' },
    long: { kind, title: `Long break: ${c.longBreak.durationMin} minutes`, lines: ['Leave the desk: walk (outside if you can), drink water, look far away.'], sticky: true, countdownSec: c.longBreak.durationMin * 60, ...back('sit') },
    meal: { kind, title: `${(c.meals[0] && c.meals[0].label) || 'Meal'} break`, lines: ['Step away from the desk for 30 minutes or more.'], sticky: true, ...back('sit') },
    water: { kind, title: 'Drink some water', lines: [`Your goal is ${c.water.goal} glasses today.`, 'Keep a glass or bottle on the desk to make it easy.'], sticky: false, doneLabel: 'Drank a glass', snoozeMin: 15 },
  };
  if (kind === 'call' && !(c.setup === 'sitStand' && c.calls.askPosture)) {
    return {
      kind: 'water', mini: true, title: 'Drink some water', lines: [`0 of ${c.water.goal} today`], sticky: false, test: true,
      choices: [{ action: 'done', label: 'Drank a glass' }, { action: 'snooze', label: 'Later', minutes: 15 }],
    };
  }
  if (kind === 'call') {
    return {
      kind: 'stand', mini: true, title: 'Time to stand?', lines: [`Sitting for ${c.sitStand.sitMin}m`], sticky: true, test: true,
      choices: [{ posture: 'stand', label: 'Standing' }, { posture: 'sit', label: 'Still sitting' }],
    };
  }
  if (kind === 'fullscreen') return { ...cycleBreak, test: true, forceFullScreen: true };
  return { ...(samples[kind] || samples.stand), test: true };
}

ipcMain.handle('settings:get', () => ({
  settings: store.data,
  updates: updateState(),
  defaults: DEFAULTS,
  paces: PACES,
  moves: MOVES,
  platform: process.platform,
  version: app.getVersion(),
  isPackaged: app.isPackaged,
  projectUrl: PROJECT_URL,
}));

ipcMain.handle('settings:open', () => openSettings());

ipcMain.handle('settings:save', (e, next) => {
  const before = store.data.setup;
  const saved = store.save({ ...next, firstRunDone: true });
  keepInStep(() => scheduler.updateSettings(saved, new Date()));
  if (saved.setup !== before) dropCyclePopups();
  applyStartAtLogin(app, saved.startAtLogin);
  applyShortcuts();
  if (settingsWin && !settingsWin.isDestroyed() && e.sender !== settingsWin.webContents) pushSettingsToWindow(saved); // from the welcome window
  lastMode = 'active';
  tick();
  return saved;
});

// "How often": which choice these settings (possibly not saved yet) match, and the settings with another one.
ipcMain.handle('pace:of', (_e, settings) => paceOf(normalize(settings)));
ipcMain.handle('pace:apply', (_e, settings, pace) => applyPace(normalize(settings), String(pace)));

ipcMain.handle('reminder:test', (_e, kind) => {
  showReminder(sampleReminder(String(kind)));
  return true;
});

ipcMain.handle('link:open', (_e, url) => {
  if (typeof url === 'string' && url.startsWith('https://')) shell.openExternal(url);
});

// --------------------------------------------------------------------- boot

app.on('second-instance', () => openAgain());
app.on('activate', () => openAgain()); // macOS: opened again from Finder, Spotlight or the Dock
app.on('window-all-closed', (e) => e.preventDefault()); // keep running in the tray

app.whenReady().then(() => {
  if (isMac && app.dock) app.dock.hide();

  store = new SettingsStore(app.getPath('userData'));
  store.load();
  // The self-test must behave the same whenever CI runs: no working-hours limit and no meal reminders, set before the
  // first tick (a run in the default 13:00 lunch window used to get the lunch pop-up in the middle of its checks).
  if (SELFTEST) store.save({ ...store.data, workHours: { ...store.data.workHours, enabled: false }, meals: [] });
  history = new HistoryStore(app.getPath('userData'));
  history.load();
  todayStore = new TodayStore(app.getPath('userData'));
  // Carry on with today after a restart, crash or update.
  const saved = todayStore.load();
  scheduler = Scheduler.restore(store.data, saved, new Date());
  scheduler.asksOnScreen = asksOnScreen;
  if (SELFTEST) selfTestBoot = { todayFound: Boolean(saved), savedAt: saved && saved.savedAt, shiftKey: scheduler.state.shiftKey };
  applyStartAtLogin(app, store.data.startAtLogin);

  powerMonitor.on('lock-screen', () => {
    lockedAt = Date.now();
  });
  powerMonitor.on('unlock-screen', () => {
    lockedAt = null;
    tick();
  });
  powerMonitor.on('resume', () => tick());
  powerMonitor.on('suspend', () => saveHistory(new Date(), true));
  powerMonitor.on('shutdown', () => saveHistory(new Date(), true));

  createTray();
  applyShortcuts();
  tick();
  if (!SELFTEST) timer = setInterval(tick, TICK_MS); // the self-test ticks by hand, or one lands in the middle of a step

  // First automatic update check a minute after start, then daily.
  lastUpdateAttempt = Date.now() - DAY_MS + 60 * 1000;

  if (!store.data.firstRunDone && !SELFTEST) {
    openWelcome();
    store.save({ ...store.data, firstRunDone: true });
  }

  if (SELFTEST) runSelfTest();
});

app.on('before-quit', () => {
  quitting = true;
  if (timer) clearInterval(timer);
  if (scheduler && todayStore) saveHistory(new Date(), true);
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait for something the self-test caused: Settings saves late when its window is in the background. Gives up after 8 s. */
async function waitUntil(ok) {
  for (let t = 0; t < 8000 && !ok(); t += 100) await wait(100);
}

/**
 * Screenshot a window into shots. Hidden windows are skipped: on Linux, capturePage() of a hidden
 * window never settles, which used to hang the CI smoke test. Gives up after 5 s either way.
 */
function capture(win, name, shots) {
  if (!win || win.isDestroyed() || !win.isVisible()) return Promise.resolve();
  return Promise.race([win.webContents.capturePage().then((img) => shots.push([name, img])), wait(5000)]);
}
const menuLabels = () => buildMenu().items.map((i) => i.label).filter(Boolean);
/** Click a tray menu item, given by its label and those of the menus it's in. */
const clickMenu = (...labels) => labels.reduce((menu, label) => {
  const item = menu.items.find((i) => i.label === label);
  return item.submenu || item.click();
}, buildMenu());

// What each setup should do when its cycle reminder comes up, and how to say "I didn't".
const SELFTEST_SETUPS = [
  { setup: 'sitOnly', work: 'sit', kind: 'move', title: /^Stand up and move: 3 min$/, undo: "I didn't move: still sitting", early: 'I just moved' },
  { setup: 'standOnly', work: 'stand', kind: 'rest', title: /^Rest your legs: 5 min$/, undo: "I didn't rest: still standing", early: 'I just rested my legs' },
  { setup: 'home', work: 'sit', kind: 'move', title: /^Get up and move: 3 min$/, undo: "I didn't move: still sitting", early: 'I just moved' },
  { setup: 'sitStand', work: 'sit', kind: 'stand', title: /^Time to stand$/, undo: 'Still sitting' }, // still sitting until "Standing"
];

/** Switch to a setup from the tray, bring its cycle reminder up in the real pop-up, then undo it from the tray. */
function selfTestSetup(t, step, shots) {
  const name = `setup ${t.setup}`;
  switchSetup(t.setup);
  step(`${name}: tray switch`, () => {
    if (store.data.setup !== t.setup) throw new Error(`setup is ${store.data.setup}`);
    if (scheduler.posture() !== t.work) throw new Error(`posture is ${scheduler.posture()}`);
    if (!menuLabels().includes(`Working at: ${SETUP_LABELS[t.setup]}`)) throw new Error('tray does not show the setup');
  });
  // Bring the cycle reminder forward instead of waiting for it (timing is covered by the unit tests).
  scheduler.state.phaseDue = new Date(Date.now() - 1000);
  scheduler.state.lastEye = new Date(Date.now() - 60 * 60000); // an eye break is due too: it's part of this reminder
  const now = new Date();
  showReminder(scheduler.isSingle() ? scheduler.advanceSingle(now) : scheduler.advanceSitStand(now));
  return wait(800)
    .then(() => {
      step(`${name}: reminder`, () => {
        if (!currentReminder || currentReminder.kind !== t.kind) throw new Error(`pop-up shows ${currentReminder && currentReminder.kind}`);
        if (!t.title.test(currentReminder.title)) throw new Error(`title "${currentReminder.title}"`);
        if (!currentReminder.keepGoing) throw new Error('no keep-going offer');
        if (!popupWin.isVisible()) throw new Error('pop-up hidden');
      });
      return popupWin.webContents
        .executeJavaScript(`[getComputedStyle(document.getElementById('timer')).display, document.getElementById('lines').textContent]`)
        .then(([display, lines]) => {
          step(`${name}: the eye break is part of it`, () => {
            if (!lines.includes(EYES_TOO)) throw new Error(lines);
          });
          step(`${name}: timer bar only with a timer`, () => {
            const want = currentReminder.countdownSec > 0 ? 'flex' : 'none';
            if (display !== want) throw new Error(`timer bar display ${display}, expected ${want}`);
          });
          return capture(popupWin, `popup-${t.setup}`, shots);
        });
    })
    .then(() => {
      const labels = menuLabels();
      step(`${name}: tray offers undo`, () => {
        if (!labels.some((l) => (t.undo instanceof RegExp ? t.undo.test(l) : l === t.undo))) throw new Error(`no "${t.undo}" in ${JSON.stringify(labels)}`);
        if (t.early && !labels.includes(t.early)) throw new Error(`no "${t.early}"`);
      });
      correctPosture(t.work);
      step(`${name}: undo`, () => {
        if (scheduler.posture() !== t.work) throw new Error(`posture is ${scheduler.posture()}`);
        if (currentReminder && slot(currentReminder) === 'cycle') throw new Error('cycle pop-up still showing');
      });
    });
}

const SELFTEST_TABS = ['setup', 'schedule', 'breaks', 'reminders', 'history', 'general'];

/** Click a Settings tab: only its panel shows. */
function selfTestTab(tab, step, shots) {
  return settingsWin.webContents
    .executeJavaScript(
      `(() => { document.querySelector('[data-tab="${tab}"]').click();
        return [...document.querySelectorAll('[role="tabpanel"]')].filter((p) => !p.hidden).map((p) => p.id); })()`,
    )
    .then((shown) => {
      step(`tab ${tab}`, () => {
        if (shown.length !== 1 || shown[0] !== `panel-${tab}`) throw new Error(`showing ${JSON.stringify(shown)}`);
      });
      return wait(300).then(() => capture(settingsWin, `settings-${tab}`, shots));
    });
}

/** "How often" in Settings: your own times (sitting 25 min, set earlier), Gentle, and back again. */
async function selfTestPace(step, shots) {
  const read = () =>
    settingsWin.webContents.executeJavaScript(
      `(() => { const on = document.querySelector('input[name="pace"]:checked');
        return { on: on && on.value, own: !document.getElementById('ownPace').hidden, text: document.querySelector('[data-pace="gentle"]').textContent,
          sit: document.querySelector('[data-path="sitStand.sitMin"]').value }; })()`,
    );
  const choose = (name) => settingsWin.webContents.executeJavaScript(`document.querySelector('input[name="pace"][value="${name}"]').click(); true`);
  openSettings('setup');
  await wait(500);
  const own = await read();
  await capture(settingsWin, 'settings-pace-own', shots);
  await choose('gentle');
  await waitUntil(() => store.data.sitStand.sitMin === 45);
  await wait(300);
  const gentle = await read();
  await capture(settingsWin, 'settings-pace-gentle', shots);
  step('pace: Gentle sets the times', () => {
    if (own.on !== 'custom' || !own.own || own.sit !== '25') throw new Error(JSON.stringify(own));
    if (gentle.on !== 'gentle' || gentle.sit !== '45' || !/Sit 45 min, stand 15, move 3\. Long break every 3 h, water every 1 h 15 min\.$/.test(gentle.text)) throw new Error(JSON.stringify(gentle));
    if (paceOf(store.data) !== 'gentle' || scheduler.settings.water.everyMin !== PACES.gentle['water.everyMin']) throw new Error('not saved');
  });
  await choose('custom');
  await waitUntil(() => store.data.sitStand.sitMin === 25);
  await wait(300);
  const back = await read();
  step('pace: Your own times brings them back', () => {
    if (back.on !== 'custom' || back.sit !== '25' || store.data.water.everyMin !== DEFAULTS.water.everyMin) throw new Error(JSON.stringify(back));
  });
}

/** The tray icon: every state has its picture, pausing changes it at once, and on macOS the countdown takes its place beside it. */
async function selfTestTray(step) {
  step('tray: an icon for every state', () => {
    for (const state of Object.keys(TRAY_ICONS)) {
      const img = trayIcon(state);
      const { width, height } = img.getSize();
      if (img.isEmpty() || width !== 16 || height !== 16 || !img.getScaleFactors().includes(2) || img.isTemplateImage() !== isMac) throw new Error(state);
    }
  });
  const seen = [trayShows.state];
  clickMenu('Pause', '30 minutes');
  seen.push(trayShows.state);
  clickMenu('Resume reminders');
  seen.push(trayShows.state);
  step('tray: paused shows at once, and goes again', () => {
    if (seen.join() !== 'normal,paused,normal') throw new Error(seen.join());
  });
  const set = (on) => settingsWin.webContents.executeJavaScript(`(() => { const el = document.querySelector('[data-path="tray.countdown"]');
    if (el.checked !== ${on}) el.click(); return !document.getElementById('menuBar').hidden; })()`);
  const plain = tray.getBounds().width;
  const offered = await set(true);
  await waitUntil(() => store.data.tray.countdown);
  await wait(300);
  const wide = tray.getBounds().width;
  const { countdown } = trayShows;
  await set(false);
  await waitUntil(() => !store.data.tray.countdown);
  await wait(300);
  step('tray: the countdown, on macOS only', () => {
    if (offered !== isMac || trayShows.countdown !== '') throw new Error(JSON.stringify({ offered, after: trayShows }));
    if (isMac ? !/^\d+m$/.test(countdown) || wide <= plain : countdown) throw new Error(JSON.stringify({ countdown, plain, wide }));
  });
}

/** Two places: the question at the start of the day, one click in the tray to switch, and unticking one in Settings. */
async function selfTestPlaces(step, shots) {
  const normal = store.data;
  const use = (over) => {
    const saved = store.save({ ...store.data, ...over });
    scheduler.updateSettings(saved, new Date());
    pushSettingsToWindow(saved);
  };
  const ask = async () => {
    scheduler.reset(new Date(), true);
    scheduler.state.placeDue = 'now';
    tick();
    await wait(700);
    return popupWin.webContents.executeJavaScript(
      `({ title: document.getElementById('title').textContent, buttons: [...document.querySelectorAll('#choices button')].map((b) => b.textContent + (b.className === 'primary' ? '*' : '')),
        fits: document.getElementById('card').scrollWidth <= innerWidth && document.getElementById('card').scrollHeight <= innerHeight })`,
    );
  };
  const press = async (place) => {
    await popupWin.webContents.executeJavaScript(`document.querySelector('[data-choice="${place}"]').click(); true`);
    await wait(300);
  };
  use({ setup: 'sitStand', places: ['sitStand', 'home'] });
  const two = await ask();
  await capture(popupWin, 'popup-place', shots);
  await press('home');
  step('places: the question at the start of the day', () => {
    const want = { title: 'Where are you working today?', buttons: ['Sit-stand desk*', 'Sofa or chair'], fits: true };
    if (JSON.stringify(two) !== JSON.stringify(want)) throw new Error(JSON.stringify(two));
    if (store.data.setup !== 'home' || store.data.places.length !== 2 || !scheduler.isSingle()) throw new Error(`at ${store.data.setup}`);
    if (popupWin.isVisible() || scheduler.askedKind()) throw new Error('still open');
  });
  clickMenu('Switch to sit-stand desk');
  step('places: one click in the tray', () => {
    if (store.data.setup !== 'sitStand' || !menuLabels().includes('Switch to sofa or chair')) throw new Error(`at ${store.data.setup}`);
  });
  await ask();
  clickMenu('Switch to sofa or chair');
  await wait(300);
  step('places: the tray answers the question too', () => {
    if (store.data.setup !== 'home' || popupWin.isVisible() || scheduler.askedKind()) throw new Error('still open');
  });
  const box = (place) => settingsWin.webContents.executeJavaScript(`(() => { document.querySelector('[name="place"][value="${place}"]').click();
    return { hint: document.getElementById('placeHint').textContent, now: !document.getElementById('now').hidden }; })()`);
  openSettings('setup');
  await wait(300);
  await capture(settingsWin, 'settings-places', shots);
  const unticked = await box('home');
  await waitUntil(() => store.data.places.length === 1);
  const last = await box('sitStand');
  await wait(600);
  step('places: Settings', () => {
    if (store.data.setup !== 'sitStand' || store.data.places.join() !== 'sitStand') throw new Error(JSON.stringify(store.data.places));
    if (unticked.now || !last.hint) throw new Error(JSON.stringify({ unticked, last }));
  });
  use({ places: ['sitStand', 'sitOnly', 'standOnly', 'home'] });
  const four = await ask();
  await capture(popupWin, 'popup-place-four', shots);
  await press('sitStand');
  step('places: all four fit', () => {
    if (four.buttons.length !== 4 || !four.fits || popupWin.isVisible()) throw new Error(JSON.stringify(four));
  });
  use(normal);
}

/** The first-run welcome, clicked through: every answer is saved, Settings (open behind it) follows, the sample shows. */
async function selfTestWelcome(step, shots) {
  const normal = store.data;
  openWelcome();
  await waitUntil(() => welcomeWin.isVisible());
  await wait(500);
  const js = (code) => welcomeWin.webContents.executeJavaScript(`(() => { ${code} })()`);
  const look = () =>
    js(`return { step: document.querySelector('[data-step]:not([hidden])').dataset.step, next: document.getElementById('next').textContent,
      gentle: document.querySelector('[data-pace="gentle"]').textContent, where: document.getElementById('where').textContent,
      waits: document.getElementById('next').disabled, now: !document.getElementById('now').hidden,
      icon: document.getElementById('trayIcon').naturalWidth, fits: document.documentElement.scrollHeight <= innerHeight };`);
  const next = async (change) => {
    await js(`${change} document.getElementById('next').click(); return true;`);
    await wait(400);
    return look();
  };
  const seen = [await look()];
  await js(`document.querySelector('[name="place"][value="home"]').click(); return true;`);
  const one = await look();
  await js(`document.querySelector('[name="place"][value="standOnly"]').click(); document.querySelector('[name="setup"][value="standOnly"]').click(); return true;`);
  const two = await look();
  await capture(welcomeWin, 'welcome-setup', shots);
  step('welcome: asks where you are now only with more than one place', () => {
    if (!seen[0].waits || one.waits || one.now || two.waits || !two.now || !two.fits) throw new Error(JSON.stringify([seen[0], one, two]));
  });
  seen.push(await next(''));
  await capture(welcomeWin, 'welcome-hours', shots);
  seen.push(await next(`const el = document.getElementById('start'); el.value = '07:30'; el.dispatchEvent(new Event('change'));`));
  await capture(welcomeWin, 'welcome-pace', shots);
  seen.push(await next(`document.querySelector('[value="gentle"]').click();`));
  step('welcome: three questions, then where to find it', () => {
    if (seen.map((s) => s.step).join() !== 'setup,hours,pace,done' || !seen.every((s) => s.fits)) throw new Error(JSON.stringify(seen));
    if (!seen[2].gentle.includes('Rest 5 min after every 45 min of standing')) throw new Error(seen[2].gentle);
    if (seen[3].next !== 'Done' || !seen[3].where || seen[3].icon !== 32) throw new Error(JSON.stringify(seen[3]));
  });
  step('welcome: the answers are saved', () => {
    const { setup, places, workHours } = store.data;
    if (setup !== 'standOnly' || places.join() !== 'standOnly,home' || workHours.start !== '07:30' || paceOf(store.data) !== 'gentle') throw new Error(JSON.stringify({ setup, places, workHours }));
    if (scheduler.posture() !== 'stand') throw new Error(`posture ${scheduler.posture()}`);
  });
  const behind = await settingsWin.webContents.executeJavaScript(`document.querySelector('[name="setup"]:checked').value + ' ' + document.querySelector('[data-path="workHours.start"]').value`);
  await js(`document.getElementById('try').click(); return true;`);
  await wait(800);
  await capture(welcomeWin, 'welcome-done', shots);
  step('welcome: Settings follows and the sample shows', () => {
    if (behind !== 'standOnly 07:30') throw new Error(`Settings shows ${behind}`);
    if (!popupWin.isVisible() || !currentReminder || !currentReminder.test || currentReminder.kind !== 'rest') throw new Error(`pop-up shows ${currentReminder && currentReminder.kind}`);
  });
  await popupWin.webContents.executeJavaScript(`document.getElementById('done').click()`);
  openAgain(); // opened again meanwhile: it stays in front instead of Settings
  js(`document.getElementById('next').click(); return true;`).catch(() => {}); // Done closes the window
  await waitUntil(() => !welcomeWin);
  step('welcome: Done closes it', () => {
    if (welcomeWin) throw new Error('still open');
  });
  const saved = store.save(normal);
  scheduler.updateSettings(saved, new Date());
  pushSettingsToWindow(saved);
}

/** A newer release shows in the tray and Settings. Uses a made-up release list: the self-test never goes online. */
function selfTestUpdate(step, shots) {
  applyReleases([{ tag_name: 'v9.9.9', html_url: `${RELEASES_PAGE}/tag/v9.9.9`, name: 'v9.9.9', draft: false, prerelease: false }], true);
  return wait(400)
    .then(() => settingsWin.webContents.executeJavaScript(`[document.getElementById('updateStatus').textContent, document.getElementById('getUpdate').hidden]`))
    .then(([text, hidden]) => {
      step('update shows', () => {
        if (!menuLabels().includes('Update available: 9.9.9…')) throw new Error('not in the tray');
        if (!/9\.9\.9 is available/.test(text) || hidden) throw new Error(`settings says "${text}"`);
      });
      return capture(settingsWin, 'settings-update', shots);
    })
    .then(() => {
      applyReleases([], true);
      step('up to date shows', () => {
        if (menuLabels().some((l) => l.startsWith('Update available'))) throw new Error('tray still offers an update');
      });
    });
}

/** What the main full-screen break window shows: which buttons, the note. */
function readBreak() {
  const main = breakWins.find((b) => b.primary);
  if (!main || main.win.isDestroyed()) return Promise.resolve(null);
  return main.win.webContents.executeJavaScript(
    `(() => { const h = (id) => document.getElementById(id).hidden;
      return { done: !h('done'), snooze: !h('snoozeBox'), keep: !h('keep'), emergency: !h('emergency'),
        title: document.getElementById('title').textContent, note: document.getElementById('note').textContent }; })()`,
  );
}

/**
 * Full-screen breaks: cover mode without early exits (left with the real 3 s emergency hold),
 * then lock mode with a 2 s timer (can't be closed, then Done appears and ends it).
 */
function selfTestFullScreen(step, shots) {
  const setFs = (fs) =>
    scheduler.updateSettings(store.save({ ...store.data, fullScreen: { ...store.data.fullScreen, ...fs } }), new Date());
  const move = {
    kind: 'move',
    title: 'Stand up and move: 3 min',
    lines: ['Neck: slowly tilt ear to shoulder, 15 s each side.', 'Then sit back down.'],
    sticky: false,
    countdownSec: 180,
    keepGoing: { posture: 'sit', minutes: 10 },
  };
  const main = () => breakWins.find((b) => b.primary);

  setFs({ enabled: true, mode: 'cover', showDone: false, showSnooze: false, headsUp: false }); // selfTestHeadsUp has that
  showReminder(move);
  return wait(1500)
    .then(readBreak)
    .then((ui) => {
      step('full screen: covers every display', () => {
        const n = screen.getAllDisplays().length;
        if (breakWins.length !== n) throw new Error(`${breakWins.length} windows for ${n} displays`);
        if (!breakWins.every((b) => b.win.isVisible() && b.win.isAlwaysOnTop())) throw new Error('not visible on top');
        if (popupWin && !popupWin.isDestroyed() && popupWin.isVisible()) throw new Error('corner pop-up also showing');
      });
      step('full screen: cover without early exits', () => {
        if (!ui || ui.done || ui.snooze || ui.keep || !ui.emergency) throw new Error(JSON.stringify(ui));
        if (ui.title !== 'Stand up and move') throw new Error(`title "${ui.title}"`);
      });
      return capture(main().win, 'break-cover', shots);
    })
    .then(() =>
      main().win.webContents.executeJavaScript(
        `document.getElementById('emergency').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); true`,
      ),
    )
    .then(() => wait(EMERGENCY_HOLD_MS + 600))
    .then(() => {
      step('full screen: emergency hold ends it', () => {
        if (breakWins.length) throw new Error('still on screen');
      });
      setFs({ mode: 'lock', showDone: true, showSnooze: true });
      showReminder({ ...move, countdownSec: 2 });
      return wait(900);
    })
    .then(readBreak)
    .then((ui) => {
      step('full screen: lock hides every early exit', () => {
        if (!breakLocked) throw new Error('not locked');
        if (!ui || ui.done || ui.snooze || !ui.emergency) throw new Error(JSON.stringify(ui));
      });
      main().win.close(); // Cmd+W / Alt+F4
      step('full screen: lock ignores closing', () => {
        if (!main() || main().win.isDestroyed()) throw new Error('window closed');
      });
      return capture(main().win, 'break-lock', shots).then(() => wait(2000));
    })
    .then(readBreak)
    .then((ui) => {
      step('full screen: unlocks when the timer ends', () => {
        if (breakLocked) throw new Error('still locked');
        if (!ui || !ui.done || ui.emergency) throw new Error(JSON.stringify(ui));
      });
      return capture(main().win, 'break-finished', shots);
    })
    .then(() => main().win.webContents.executeJavaScript(`document.getElementById('done').click(); true`))
    .then(() => wait(500))
    .then(() => {
      step('full screen: Done ends it', () => {
        if (breakWins.length) throw new Error('still on screen');
      });
      setFs({ enabled: false, headsUp: true });
    });
}

const inPopup = (code) => popupWin.webContents.executeJavaScript(`(() => { ${code} })()`);
const inSettings = (code) => settingsWin.webContents.executeJavaScript(`(() => { ${code} })()`);

/** The pop-up: the movement's picture, where it opens, Snooze with a choice of times, and the time set in Settings. */
async function selfTestPopup(step, shots) {
  const st = scheduler.state;
  const fits = `const c = document.getElementById('card'); return { fits: c.scrollWidth <= innerWidth && c.scrollHeight <= innerHeight, `;
  const bringUp = async () => {
    scheduler.reset(new Date(), true);
    st.snoozed = [];
    scheduler.setPosture('stand', new Date());
    st.phaseDue = new Date(Date.now() - 1000);
    tick();
    await wait(700);
  };
  switchSetup('sitStand');
  await bringUp();
  const pic = await inPopup(`const p = document.getElementById('pic'); ${fits} shown: !p.hidden && p.naturalWidth > 0, src: p.src.split('/').pop() };`);
  await capture(popupWin, 'popup-picture', shots);
  const before = popupWin.getBounds();
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  step('pop-up: the movement has its picture', () => {
    if (!pic.shown || !pic.fits || pic.src !== `${currentReminder.pic}.svg`) throw new Error(JSON.stringify({ pic, want: currentReminder.pic }));
  });
  step("pop-up: in the corner of the screen you're using", () => {
    if (before.x + before.width !== workArea.x + workArea.width - 16 || before.y + before.height !== workArea.y + workArea.height - 16) throw new Error(JSON.stringify({ before, workArea }));
  });
  const row = await inPopup(`document.getElementById('more').click(); const r = document.getElementById('snoozeRow'); return [...r.querySelectorAll('button')].map((b) => b.textContent);`);
  await wait(300);
  const opened = await inPopup(`${fits} open: !document.getElementById('snoozeRow').hidden };`);
  const after = popupWin.getBounds();
  await capture(popupWin, 'popup-snooze', shots);
  await inPopup(`document.querySelector('#snoozeRow [data-min="30"]').click();`);
  await wait(200);
  step('pop-up: snooze for 30 minutes', () => {
    if (row.join() !== '5 min,10 min,15 min,30 min' || !opened.open || !opened.fits) throw new Error(JSON.stringify({ row, opened }));
    if (after.y + after.height !== before.y + before.height || after.height <= before.height) throw new Error(JSON.stringify({ before, after }));
    const s = st.snoozed[0];
    if (!s || s.reminder.kind !== 'move' || Math.abs((s.due - Date.now()) / 60000 - 30) > 0.1 || currentReminder) throw new Error(JSON.stringify(st.snoozed));
    if (scheduler.posture() !== 'stand') throw new Error(`posture ${scheduler.posture()}`);
  });
  openSettings('reminders');
  await wait(400);
  await inSettings(`const s = document.querySelector('[data-path="reminders.snoozeMin"]'); s.value = '10'; s.dispatchEvent(new Event('input'));`);
  await waitUntil(() => store.data.reminders.snoozeMin === 10);
  await bringUp();
  const label = await inPopup(`const b = document.getElementById('snooze'); const text = b.textContent; b.click(); return text;`);
  await wait(200);
  step('pop-up: the Snooze time from Settings', () => {
    const s = st.snoozed[0];
    if (label !== 'Snooze 10 min' || !s || Math.abs((s.due - Date.now()) / 60000 - 10) > 0.1) throw new Error(`${label} ${JSON.stringify(st.snoozed)}`);
  });
  const setStyle = (style) => scheduler.updateSettings(store.save({ ...store.data, reminders: { ...store.data.reminders, snoozeMin: 5, style } }), new Date());
  setStyle('notification');
  notificationFailed(sampleReminder('stand'));
  await wait(500);
  const instead = popupWin.isVisible() && currentReminder && currentReminder.kind;
  await inPopup(`document.getElementById('done').click();`);
  await wait(200);
  setStyle('popup');
  step('pop-up: shown when the system refuses a notification', () => {
    if (instead !== 'stand' || currentReminder) throw new Error(`${instead}, ${currentReminder && currentReminder.kind}`);
  });
  st.snoozed = [];
  scheduler.reset(new Date(), true);
}

/** Before a full-screen break: the small pop-up, "Start now", the delay (once, without early exits), its own end, and a pause. */
async function selfTestHeadsUp(step, shots) {
  const normal = store.data;
  const st = scheduler.state;
  const setFs = (fs) => scheduler.updateSettings(store.save({ ...store.data, fullScreen: { ...store.data.fullScreen, ...fs } }), new Date());
  const bringUp = async (snoozed) => {
    scheduler.reset(new Date(), true);
    st.lastLong = new Date(Date.now() - 500 * 60000);
    if (snoozed) st.snoozed[0].due = new Date(Date.now() - 1000);
    tick();
    await wait(600);
    return inPopup(`return { title: document.getElementById('title').textContent, info: document.getElementById('info').textContent,
      buttons: [...document.querySelectorAll('#choices button')].map((b) => b.textContent), fits: document.getElementById('card').scrollWidth <= innerWidth && document.getElementById('card').scrollHeight <= innerHeight };`);
  };
  const press = (choice) => inPopup(`document.querySelector('[data-choice="${choice}"]').click();`).then(() => wait(700));
  switchSetup('sitStand');
  st.snoozed = [];
  setFs({ enabled: true, mode: 'cover', kinds: { cycle: true, eyes: true, long: true, meal: true }, showDone: true, showSnooze: false, headsUp: true });
  const first = await bringUp();
  const waiting = [popupWin.isVisible(), breakWins.length, scheduler.onBreak(), popupWin.getSize()[1] < 100];
  await capture(popupWin, 'popup-heads-up', shots);
  step('heads-up: a small pop-up first, the break has not started', () => {
    if (first.title !== 'Long break' || !/^in 0:(2\d|30)$/.test(first.info) || first.buttons.join() !== 'Start now,In 5 min' || !first.fits) throw new Error(JSON.stringify(first));
    if (waiting.join() !== 'true,0,false,true') throw new Error(waiting.join());
  });
  await press('snooze');
  const delayed = [popupWin.isVisible(), st.snoozed.length, breakWins.length, headsUp];
  const second = await bringUp(true);
  await press('start');
  const started = [breakWins.length > 0, scheduler.onBreak(), popupWin.isVisible()];
  step('heads-up: delayed once, then Start now', () => {
    if (delayed.join() !== 'false,1,0,') throw new Error(delayed.join());
    if (second.buttons.join() !== 'Start now') throw new Error(JSON.stringify(second));
    if (started.join() !== 'true,true,false') throw new Error(started.join());
  });
  SHORTCUTS.done();
  await wait(400);
  step('shortcuts: Done ends the full-screen break', () => {
    if (breakWins.length || currentReminder || scheduler.onBreak()) throw new Error('still on screen');
  });
  headsUpSec = 1;
  await bringUp();
  await wait(1200);
  const byItself = breakWins.length;
  scheduler.recordResponse(currentReminder, 'done');
  afterAnswer();
  scheduler.reset(new Date(), true);
  st.lastEye = new Date(Date.now() - 500 * 60000);
  tick(); // an eye break: nothing waits for its answer
  await wait(300);
  const announcedEyes = headsUp && headsUp.reminder.kind;
  pauseFor(30);
  await wait(1200);
  step('heads-up: the break comes by itself, and not after a pause', () => {
    if (!byItself) throw new Error('no break');
    if (announcedEyes !== 'eyes' || breakWins.length || popupWin.isVisible() || currentReminder) throw new Error(`${announcedEyes}, ${breakWins.length} windows`);
  });
  headsUpSec = null;
  resumeReminders();
  scheduler.updateSettings(store.save(normal), new Date());
  st.snoozed = [];
  scheduler.reset(new Date(), true);
}

/** Your own movements and the built-in ones, in Settings; keyboard shortcuts: typed in Settings, registered, and what they do. */
async function selfTestMovesAndKeys(step, shots) {
  const normal = store.data;
  openSettings('breaks');
  await wait(500);
  const list = await inSettings(`document.getElementById('moveText').value = '  Band pulls:  15 times '; document.querySelector('#addMove button').click();
    document.querySelector('#moveList [value="squats"]').click(); document.getElementById('builtIn').open = true;
    document.getElementById('ownMoves').scrollIntoView(); scrollBy(0, -110);
    return { summary: document.querySelector('#builtIn summary').textContent, own: document.getElementById('ownMoves').textContent, pictures: document.querySelectorAll('#moveList img').length };`);
  await waitUntil(() => store.data.moves.own.length === 1);
  await wait(400);
  await capture(settingsWin, 'settings-moves', shots);
  showReminder(sampleReminder('move'));
  await wait(600);
  const sample = await inPopup(`return { lines: document.getElementById('lines').textContent, pic: !document.getElementById('pic').hidden };`);
  await inPopup(`document.getElementById('done').click();`);
  step('movements: yours is added and suggested, a built-in one is off', () => {
    if (JSON.stringify(store.data.moves) !== JSON.stringify({ own: [{ text: 'Band pulls: 15 times', place: 'all' }], hidden: ['squats'] })) throw new Error(JSON.stringify(store.data.moves));
    if (!/^Built-in movements: \d+ of \d+ in use$/.test(list.summary) || !list.own.includes('Every place') || list.pictures < 15) throw new Error(JSON.stringify(list));
    if (!sample.lines.includes('Band pulls: 15 times') || sample.pic) throw new Error(JSON.stringify(sample));
  });
  openSettings('general');
  await wait(300);
  // Unusual keys, so they are free on any computer that runs this.
  const keys = { pause: 'F13', done: 'F14', snooze: 'F13' };
  await inSettings(`document.querySelector('[data-path="shortcuts.enabled"]').click(); return true;`);
  await waitUntil(() => store.data.shortcuts.enabled);
  for (const [action, code] of Object.entries(keys)) {
    await inSettings(`const i = document.querySelector('[data-keys="${action}"]'); i.dispatchEvent(new Event('focus'));
      i.dispatchEvent(new KeyboardEvent('keydown', { key: '${code}', code: '${code}', ctrlKey: true, altKey: true })); i.dispatchEvent(new Event('blur')); return true;`);
  }
  await waitUntil(() => store.data.shortcuts.snooze === 'Control+Alt+F13');
  await wait(400);
  const noted = await inSettings(`document.querySelector('.keys').scrollIntoView({ block: 'center' });
    return { shown: document.querySelector('[data-keys="done"]').value, notes: [...document.querySelectorAll('[data-keys-note]')].map((n) => n.textContent) };`);
  await wait(200);
  await capture(settingsWin, 'settings-shortcuts', shots);
  step('shortcuts: typed in Settings, and two the same are noticed', () => {
    if (store.data.shortcuts.done !== 'Control+Alt+F14' || noted.shown !== (isMac ? '⌃⌥F14' : 'Ctrl+Alt+F14') || noted.notes[2] !== 'Same as another one here') throw new Error(JSON.stringify({ noted, saved: store.data.shortcuts }));
    if (process.platform !== 'linux' && (shortcutState.pause !== 'on' || !globalShortcut.isRegistered('Control+Alt+F14'))) throw new Error(JSON.stringify(shortcutState));
  });
  SHORTCUTS.pause();
  await wait(500);
  const paused = [scheduler.isPaused(), popupWin.isVisible(), await inPopup(`return document.getElementById('title').textContent;`)];
  await capture(popupWin, 'popup-note', shots);
  SHORTCUTS.pause();
  showReminder(sampleReminder('stand'));
  await wait(600);
  const shown = popupWin.isVisible() && currentReminder.kind;
  SHORTCUTS.done();
  await wait(300);
  step('shortcuts: pause says so, Done presses the button', () => {
    if (paused.join() !== 'true,true,Reminders paused for 30 minutes' || scheduler.isPaused()) throw new Error(paused.join());
    if (shown !== 'stand' || currentReminder) throw new Error(`${shown}, then ${currentReminder && currentReminder.kind}`);
  });
  const saved = store.save(normal);
  scheduler.updateSettings(saved, new Date());
  pushSettingsToWindow(saved);
  applyShortcuts();
  step('shortcuts: off lets the keys go', () => {
    if (globalShortcut.isRegistered('Control+Alt+F14')) throw new Error('still taken');
  });
}

/** Water: a goal set in Settings, the real reminder in the pop-up, its "Drank a glass", and the tray item. */
async function selfTestWater(step, shots) {
  openSettings('breaks');
  await wait(800);
  await settingsWin.webContents.executeJavaScript(
    `(() => { const el = document.querySelector('[data-path="water.goal"]'); el.value = '6'; el.dispatchEvent(new Event('input')); return true; })()`,
  );
  await waitUntil(() => store.data.water.goal === 6);
  step('water: Settings saves the goal', () => {
    if (store.data.water.goal !== 6 || scheduler.settings.water.goal !== 6) throw new Error(`goal ${store.data.water.goal}`);
    if (!store.data.water.enabled) throw new Error('water reminders are off');
  });
  // Bring the reminder forward (its timing is covered by the unit tests), away from the movement cycle.
  const now = new Date();
  scheduler.enterPhase(scheduler.workPosture(), now);
  scheduler.state.lastWater = new Date(now.getTime() - 61 * 60000);
  scheduler.state.lastOther = null;
  const glasses = scheduler.state.stats.glasses;
  const reminder = scheduler.waterReminder(now, false);
  step('water: reminder due', () => {
    if (!reminder || reminder.kind !== 'water') throw new Error(JSON.stringify(reminder));
  });
  if (!reminder) return;
  showReminder(reminder);
  await wait(800);
  const buttons = await popupWin.webContents.executeJavaScript(
    `({ done: document.getElementById('done').textContent, snooze: document.getElementById('snooze').textContent, title: document.getElementById('title').textContent,
      timer: getComputedStyle(document.getElementById('timer')).display })`,
  );
  step('water: pop-up shows Drank a glass', () => {
    if (!popupWin.isVisible()) throw new Error('pop-up hidden');
    if (buttons.done !== 'Drank a glass' || buttons.snooze !== 'Snooze 15 min' || buttons.title !== 'Drink some water') throw new Error(JSON.stringify(buttons));
    // No timer on this reminder: the bar left from an earlier pop-up must not show.
    if (buttons.timer !== 'none') throw new Error(`timer bar shown (${buttons.timer})`);
  });
  await capture(popupWin, 'popup-water', shots);
  await popupWin.webContents.executeJavaScript(`document.getElementById('done').click()`);
  await wait(500);
  step('water: Drank a glass counts one', () => {
    if (scheduler.state.stats.glasses !== glasses + 1) throw new Error(`glasses ${glasses} -> ${scheduler.state.stats.glasses}`);
    if (currentReminder && currentReminder.kind === 'water') throw new Error('water pop-up still showing');
  });
  // Esc, or closing the window with the keyboard: put away, but nobody said they drank.
  for (const [how, dismiss] of [
    ['Esc', () => popupWin.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`)],
    ['closing the window', () => popupWin.destroy()],
  ]) {
    showReminder(scheduler.waterCard());
    await wait(800);
    const shown = popupWin.isVisible() && currentReminder && currentReminder.kind === 'water';
    const { auto } = scheduler.state.stats.responses.water;
    await dismiss();
    await wait(300);
    step(`water: ${how} is not a glass`, () => {
      if (!shown) throw new Error('the pop-up did not show');
      if (scheduler.state.stats.glasses !== glasses + 1) throw new Error(`glasses ${glasses + 1} -> ${scheduler.state.stats.glasses}`);
      if (scheduler.state.stats.responses.water.auto !== auto + 1) throw new Error('not recorded as closed without an answer');
      if (currentReminder) throw new Error('water pop-up still showing');
    });
  }
  const item = buildMenu().items.find((i) => i.label === 'I drank a glass of water');
  step('water: tray item counts one', () => {
    if (!item) throw new Error(`no tray item in ${JSON.stringify(menuLabels())}`);
    item.click();
    if (scheduler.state.stats.glasses !== glasses + 2) throw new Error(`glasses ${scheduler.state.stats.glasses}`);
    const today = menuLabels().find((l) => l.startsWith('Today:'));
    if (!today.endsWith(`, ${glasses + 2} of 6 glasses`)) throw new Error(today);
    if (!scheduler.status(new Date()).some((l) => /^Water in (59m|1h 00m)$/.test(l))) throw new Error(JSON.stringify(scheduler.status(new Date())));
  });
}

/** A 15-minute long break answered after 25: the pop-up waits, nothing counts as sitting, Done starts the sitting time. */
async function selfTestBreak(step, shots) {
  switchSetup('sitStand');
  const saved = store.save({
    ...store.data,
    fullScreen: { ...store.data.fullScreen, enabled: false },
    longBreak: { ...store.data.longBreak, enabled: true, durationMin: 15 },
  });
  scheduler.updateSettings(saved, new Date());
  popupQueue = [];
  currentReminder = null;
  const st = scheduler.state;
  st.lastLong = new Date(Date.now() - saved.longBreak.everyMin * 60000);
  tick();
  await wait(800);
  const { sitMin, breakMin } = st.stats;
  step('break: starts when the pop-up shows', () => {
    if (!currentReminder || currentReminder.kind !== 'long') throw new Error(`pop-up shows ${currentReminder && currentReminder.kind}`);
    if (!scheduler.onBreak()) throw new Error('not on a break');
  });
  // 25 minutes later, nobody having touched the computer (its timer ended 10 minutes ago).
  const back = 25 * 60000;
  st.asked.shownAt = new Date(st.asked.shownAt - back);
  st.lastTick = new Date(st.lastTick - back);
  st.phaseDue = new Date(Date.now() - 1000);
  tick();
  popupWin.webContents.send('popup:show', { reminder: { ...currentReminder, countdownSec: 1 }, sound: false });
  await wait(2500);
  const ui = await popupWin.webContents.executeJavaScript(
    `({ left: document.getElementById('left').textContent, title: document.getElementById('title').textContent })`,
  );
  await capture(popupWin, 'popup-break-over', shots);
  step('break: still the break until Back', () => {
    if (lastMode !== 'break' || !currentReminder || currentReminder.kind !== 'long' || !popupWin.isVisible()) throw new Error(`mode ${lastMode}`);
    if (!/^\+0:0\d$/.test(ui.left)) throw new Error(`timer shows ${ui.left}`);
    if (menuLabels()[0] !== 'On a break for 25m: click Back when you return') throw new Error(menuLabels()[0]);
    if (popupQueue.length) throw new Error(`${popupQueue[0].kind} waiting behind it`);
    if (trayShows.state !== 'break') throw new Error(`the tray shows ${trayShows.state}`);
  });
  await popupWin.webContents.executeJavaScript(`document.querySelector('[data-back="sit"]').click()`);
  await wait(400);
  step('break: "Back, sitting" counts 25 min of break, and sitting starts now', () => {
    if (trayShows.state !== 'normal') throw new Error(`the tray still shows ${trayShows.state}`);
    const got = st.stats.breakMin - breakMin;
    if (Math.abs(got - 25) > 0.5) throw new Error(`break ${got} min`);
    if (st.stats.sitMin - sitMin > 0.1) throw new Error(`sitting +${st.stats.sitMin - sitMin} min`);
    if (scheduler.onBreak() || scheduler.postureMinutes(new Date()) > 0.1) throw new Error(`posture since ${st.phaseStart}`);
    if (currentReminder || popupWin.isVisible()) throw new Error('pop-up still showing');
    if (!menuLabels().some((l) => /^Today: .* breaks \(2[56]m\)/.test(l))) throw new Error(JSON.stringify(menuLabels()));
  });
  // Closed with the keyboard instead of Done: the break ends as well, nothing waits for it.
  st.lastLong = new Date(Date.now() - saved.longBreak.everyMin * 60000);
  tick();
  await wait(800);
  step('break: closing the window ends it too', () => {
    if (!scheduler.onBreak()) throw new Error('not on a break');
    popupWin.destroy();
    if (scheduler.askedKind() || currentReminder) throw new Error(`still waiting for ${scheduler.askedKind()}`);
  });
  await selfTestOwnBreak(step, shots);
}

/** Sitting and standing from the tray, and "Take a break now". */
async function selfTestOwnBreak(step, shots) {
  const st = scheduler.state;
  const ago = (min) => new Date(Date.now() - min * 60000);
  const main = () => breakWins.find((b) => b.primary);
  const buttons = () => main().win.webContents.executeJavaScript(
    `[...document.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => b.textContent)`,
  );
  const press = (selector) => main().win.webContents.executeJavaScript(`document.querySelector('${selector}').click(); true`);
  popupQueue = [];
  currentReminder = null;
  scheduler.reset(new Date(), true, 'sit');
  tick();
  st.phaseStart = ago(12);
  step('switch: standing and sitting again each start now', () => {
    clickMenu('Switch to standing');
    if (scheduler.posture() !== 'stand' || scheduler.postureMinutes(new Date()) > 0.1) throw new Error(`${scheduler.posture()} since ${st.phaseStart}`);
    st.phaseStart = ago(3);
    clickMenu('Switch to sitting');
    if (scheduler.posture() !== 'sit' || scheduler.postureMinutes(new Date()) > 0.1) throw new Error(`${scheduler.posture()} since ${st.phaseStart}`);
    if (menuLabels().includes('Switch to sitting')) throw new Error(JSON.stringify(menuLabels()));
  });
  clickMenu('Switch to standing');
  const { away, breakMin } = st.stats;
  clickMenu('Take a break now');
  await wait(1500);
  const shown = main() ? await buttons() : [];
  step('own break: full screen, with the ways back', () => {
    if (breakWins.length !== screen.getAllDisplays().length || !breakWins.every((b) => b.win.isVisible())) throw new Error(`${breakWins.length} windows`);
    if (shown.join() !== 'Back to work, sitting,Back to work, standing') throw new Error(JSON.stringify(shown));
    if (breakLocked || trayShows.state !== 'break' || lastMode !== 'break') throw new Error(`mode ${lastMode}, tray ${trayShows.state}`);
    if (menuLabels().includes('Take a break now') || !menuLabels().includes('Back, sitting')) throw new Error(JSON.stringify(menuLabels()));
  });
  st.asked.shownAt = new Date(st.asked.shownAt - 25 * 60000);
  st.lastTick = new Date(st.lastTick - 25 * 60000);
  st.phaseDue = ago(1);
  tick();
  present(currentReminder);
  await wait(1200);
  const up = await main().win.webContents.executeJavaScript(`document.getElementById('left').textContent`);
  await capture(main().win, 'break-own', shots);
  step('own break: goes on until the button, counting up', () => {
    if (!/^25:0\d$/.test(up)) throw new Error(`shows ${up}`);
    if (popupQueue.length || menuLabels()[0] !== 'On a break for 25m: click Back to work when you return') throw new Error(menuLabels()[0]);
  });
  await press('[data-back="stand"]');
  await wait(500);
  step('own break: back to work, still standing', () => {
    if (breakWins.length || currentReminder) throw new Error('still on screen');
    if (scheduler.posture() !== 'stand' || scheduler.postureMinutes(new Date()) > 0.1) throw new Error(`${scheduler.posture()} since ${st.phaseStart}`);
    if (st.stats.away !== away + 1 || Math.abs(st.stats.breakMin - breakMin - 25) > 0.5) throw new Error(`${st.stats.away - away} breaks, ${st.stats.breakMin - breakMin} min`);
    if (trayShows.state !== 'normal') throw new Error(`the tray shows ${trayShows.state}`);
  });
  switchSetup('home');
  tick();
  clickMenu('Take a break now');
  await wait(1500);
  const one = main() ? await buttons() : [];
  await press('#done');
  await wait(500);
  step('own break: one button at a desk without standing', () => {
    if (one.join() !== 'Back to work') throw new Error(JSON.stringify(one));
    if (breakWins.length || scheduler.onBreak()) throw new Error('still on a break');
  });
  switchSetup('sitStand');
}

/**
 * Every kind of reminder in the real pop-up, one after the other. Those that need an answer are left alone while all the
 * others come due behind them: nothing else shows, the posture stays, and only the Done click starts the next one.
 */
async function selfTestEveryReminder(step, shots) {
  const normal = store.data;
  const stats = structuredClone(scheduler.state.stats);
  const click = (id) => popupWin.webContents.executeJavaScript(`document.getElementById('${id}').click()`);
  const clock = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const setMeals = (meals) => scheduler.updateSettings(store.save({ ...store.data, meals }), new Date());
  const ago = (min) => new Date(Date.now() - min * 60000);
  const st = scheduler.state;
  const due = {
    cycle: () => { st.phaseDue = ago(1); },
    eyes: () => { st.lastEye = ago(500); },
    long: () => { st.lastLong = ago(500); },
    water: () => { st.lastWater = ago(500); st.lastOther = null; },
    wrap: () => { st.wrapShown = false; st.stats.activeMin = 1000; },
    meal: () => { st.mealsShown.clear(); st.mealsHeld.clear(); setMeals([{ time: clock(new Date()), label: 'Lunch' }]); },
  };
  const cases = [
    ['stand', 'sitStand', 'cycle', 'sit', 'stand'],
    ['move', 'sitStand', 'cycle', 'move', 'sit'],
    ['rest', 'standOnly', 'cycle', 'rest', 'stand'],
    ['long', 'sitStand', 'long', 'sit', 'sit'],
    ['meal', 'sitStand', 'meal', 'sit', 'sit'],
    ['eyes', 'sitStand', 'eyes', 'sit', 'sit'],
    ['water', 'sitStand', 'water', 'sit', 'sit'],
    ['wrap', 'sitStand', 'wrap', 'sit', 'sit'],
  ];
  for (const [kind, setup, trigger, during, after] of cases) {
    const needsAnswer = !['eyes', 'water', 'wrap'].includes(kind);
    popupQueue = [];
    currentReminder = null;
    const on = { ...store.data, setup, meals: [], eyes: { ...store.data.eyes, enabled: true }, longBreak: { ...store.data.longBreak, enabled: true } };
    scheduler.updateSettings(store.save({ ...on, water: { ...on.water, enabled: true }, workdayNudge: { enabled: true, hours: 8 } }), new Date());
    st.snoozed = [];
    scheduler.reset(new Date(), true, scheduler.workPosture());
    st.wrapShown = true;
    st.stats.activeMin = 10;
    if (kind === 'move') scheduler.setPosture('stand', new Date());
    due[trigger]();
    tick();
    await wait(500);
    const phaseStart = st.phaseStart;
    const { sitMin, standMin } = st.stats;
    if (needsAnswer) {
      for (const other of Object.keys(due)) if (other !== trigger) due[other]();
      tick();
      tick();
      await wait(200);
    }
    step(`every reminder: ${kind} stays alone, nothing new starts`, () => {
      if (!currentReminder || currentReminder.kind !== kind) throw new Error(`pop-up shows ${currentReminder && currentReminder.kind}`);
      if (!popupWin.isVisible()) throw new Error('pop-up hidden');
      if (popupQueue.length) throw new Error(`${popupQueue.map((r) => r.kind)} came up behind it`);
      if (scheduler.askedKind() !== (needsAnswer ? kind : null)) throw new Error(`waiting for ${scheduler.askedKind()}`);
      if (scheduler.posture() !== during || st.phaseStart.getTime() !== phaseStart.getTime()) throw new Error(`posture ${scheduler.posture()}`);
      const other = during === 'stand' ? st.stats.sitMin - sitMin : st.stats.standMin - standMin;
      if (other > 0) throw new Error(`${other} min of the wrong posture`);
    });
    if (kind === 'long') {
      // "Try one" during a real break: the sample shows, then the real one is back and the break never stopped.
      showReminder(sampleReminder('long'));
      await wait(300);
      const sample = currentReminder.test;
      await click('done');
      await wait(300);
      step('every reminder: a sample leaves the real one alone', () => {
        if (!sample) throw new Error('the sample did not show');
        if (!currentReminder || currentReminder.kind !== 'long' || currentReminder.test || !scheduler.onBreak()) throw new Error('the real break is gone');
      });
    }
    // Only this reminder's own answer is being checked: what waited behind it would come up at the next tick.
    if (kind === 'move' && currentReminder.back) {
      const rows = await popupWin.webContents.executeJavaScript(
        `new Set([...document.querySelectorAll('footer button')].filter((x) => x.offsetParent).map((x) => Math.round(x.getBoundingClientRect().top))).size`,
      );
      await capture(popupWin, 'popup-move', shots);
      await popupWin.webContents.executeJavaScript(`document.querySelector('[data-back="sit"]').click()`);
      step('every reminder: the move break says how you are back, on two rows at most', () => {
        if (rows > 2) throw new Error(`${rows} rows of buttons`);
      });
    } else await click('done');
    await wait(250);
    step(`every reminder: Done on ${kind}`, () => {
      if (scheduler.askedKind() || currentReminder) throw new Error(`still waiting for ${scheduler.askedKind()}`);
      if (scheduler.posture() !== after) throw new Error(`posture ${scheduler.posture()}, expected ${after}`);
      const restarted = st.phaseStart.getTime() !== phaseStart.getTime();
      if (restarted !== needsAnswer) throw new Error(restarted ? 'it restarted the posture' : 'the next posture did not start');
    });
  }
  scheduler.updateSettings(store.save(normal), new Date());
  st.snoozed = [];
  scheduler.reset(new Date(), true, scheduler.workPosture());
  st.wrapShown = true;
  st.stats = stats; // without the made-up numbers
}

/** Calls: a made-up "microphone in use" starts a call, reminders wait, the catch-up comes after; the tray's meeting items. */
async function selfTestCalls(step, shots) {
  scheduler.updateSettings(store.save({ ...store.data, fullScreen: { ...store.data.fullScreen, enabled: false } }), new Date());
  switchSetup('sitStand');
  showReminder({ kind: 'eyes', title: '20-20-20 eye break', lines: ['Calls self-test'], sticky: true });
  await wait(600);
  selfTestSample = { inUse: true, mic: true, camera: false, apps: ['Zoom'] };
  checkCalls();
  await wait(500);
  step('calls: a call puts the pop-up away', () => {
    if (!scheduler.inCall()) throw new Error('not in a call');
    if (currentReminder || popupWin.isVisible()) throw new Error('pop-up still showing');
    const status = menuLabels()[0];
    if (!/^In a call since \d\d:\d\d \(Zoom\): other reminders wait$/.test(status)) throw new Error(status);
    if (!menuLabels().includes('Not in a call')) throw new Error(JSON.stringify(menuLabels()));
  });
  // Everything else comes due during the call: it waits. Only the tiny sit or stand pop-up shows.
  const st = scheduler.state;
  const press = (posture) => popupWin.webContents.executeJavaScript(`document.querySelector('#choices [data-choice="${posture}"]').click()`);
  const look = () => popupWin.webContents.executeJavaScript(
    `({ title: document.getElementById('title').textContent, info: document.getElementById('info').textContent,
      buttons: [...document.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => b.textContent),
      fits: document.getElementById('card').scrollWidth <= innerWidth && document.getElementById('card').scrollHeight <= innerHeight })`,
  );
  scheduler.reset(new Date(), true);
  st.phaseStart = new Date(Date.now() - 25 * 60000 - 5000);
  st.phaseDue = new Date(Date.now() - 1000);
  st.lastEye = st.lastLong = st.lastWater = new Date(Date.now() - 500 * 60000);
  tick();
  await wait(700);
  const standAsk = await look();
  const [miniW, miniH] = popupWin.getSize();
  step('calls: a tiny sit or stand pop-up in a call, everything else waits', () => {
    if (!currentReminder || !currentReminder.mini || !popupWin.isVisible() || popupQueue.length) throw new Error(`pop-up shows ${currentReminder && currentReminder.kind}`);
    if (lastMode !== 'call' || trayShows.state !== 'call') throw new Error(`mode ${lastMode}, the tray shows ${trayShows.state}`);
    if (JSON.stringify(standAsk) !== JSON.stringify({ title: 'Time to stand?', info: 'Sitting for 25m', buttons: ['Standing', 'Still sitting'], fits: true })) throw new Error(JSON.stringify(standAsk));
    if (miniW > 260 || miniH > 90) throw new Error(`${miniW} x ${miniH}`);
    if (scheduler.posture() !== 'sit') throw new Error(`posture ${scheduler.posture()} before the answer`);
  });
  // Measured in a window still as tall as the pop-up before it, it must not stay that tall.
  popupWin.setSize(250, 300);
  await wait(400);
  const [, shrunk] = popupWin.getSize();
  step('calls: the tiny pop-up is as tall as its content, not as the window before it', () => {
    if (shrunk > 90) throw new Error(`${shrunk} px tall`);
  });
  await capture(popupWin, 'popup-call-stand', shots);
  await press('stand');
  await wait(300);
  step('calls: Standing is the answer', () => {
    if (currentReminder || popupWin.isVisible()) throw new Error('pop-up still showing');
    if (scheduler.posture() !== 'stand') throw new Error(`posture ${scheduler.posture()}`);
  });
  st.phaseDue = new Date(Date.now() - 1000);
  tick();
  await wait(500);
  const sitAsk = await look();
  await press('stand');
  await wait(300);
  step('calls: Time to sit, and Still standing', () => {
    if (sitAsk.title !== 'Time to sit?' || sitAsk.buttons.join() !== 'Sitting,Still standing') throw new Error(JSON.stringify(sitAsk));
    if (scheduler.posture() !== 'stand' || scheduler.askedKind()) throw new Error(`posture ${scheduler.posture()}`);
    if (!menuLabels().some((l) => /^Standing · /.test(l))) throw new Error(JSON.stringify(menuLabels()));
  });
  scheduler.setPosture('sit', new Date());
  // Water: the other tiny pop-up. A real reminder, "Later", then "Drank a glass".
  const { glasses } = st.stats;
  st.lastWater = new Date(Date.now() - 500 * 60000);
  st.lastOther = null;
  tick();
  await wait(500);
  const waterAsk = await look();
  await capture(popupWin, 'popup-call-water', shots);
  await press('snooze');
  await wait(300);
  const later = st.snoozed.find((s) => s.reminder.kind === 'water');
  const afterLater = [Boolean(currentReminder), st.stats.glasses];
  if (later) later.due = new Date(Date.now() - 1000);
  tick();
  await wait(500);
  const again = await look();
  await press('done');
  await wait(300);
  step('calls: water shows tiny, comes back after Later, and counts a glass', () => {
    if (waterAsk.title !== 'Drink some water' || waterAsk.buttons.join() !== 'Drank a glass,Later' || !waterAsk.fits) throw new Error(JSON.stringify(waterAsk));
    if (!later || afterLater[0] || afterLater[1] !== glasses) throw new Error(`after Later: ${JSON.stringify(afterLater)}`);
    if (again.title !== 'Drink some water') throw new Error(JSON.stringify(again));
    if (st.stats.glasses !== glasses + 1 || currentReminder) throw new Error(`${st.stats.glasses} glasses, pop-up ${currentReminder && currentReminder.kind}`);
  });
  // A new version found during the call: told afterwards.
  applyReleases([{ tag_name: 'v9.9.8', html_url: `${RELEASES_PAGE}/tag/v9.9.8`, name: 'v9.9.8', draft: false, prerelease: false }], false);
  tick();
  step('calls: the update notice waits', () => {
    if (!updateNoticeDue || notifiedVersion === '9.9.8') throw new Error('told during the call');
  });
  st.lastEye = st.lastLong = st.lastWater = new Date();
  openSettings('reminders');
  await wait(800);
  const callText = await settingsWin.webContents.executeJavaScript(`refreshCalls().then(() => document.getElementById('callStatus').textContent)`);
  await wait(400); // let it repaint, or the screenshot shows the text from before
  await capture(settingsWin, 'settings-calls', shots);
  step('calls: Settings says reminders are waiting', () => {
    if (callText !== 'In a call now: reminders are waiting.') throw new Error(callText);
  });
  // Make the call last a minute so it's counted, then end it.
  scheduler.state.call.since = new Date(Date.now() - 25 * 60000);
  scheduler.state.call.countedMin = 25;
  scheduler.state.phaseDue = new Date(Date.now() - 1000);
  const calls = scheduler.state.stats.calls;
  selfTestSample = { inUse: false, mic: false, camera: false, apps: [] };
  checkCalls();
  await wait(300);
  tick();
  await wait(800);
  step('calls: the update notice comes after the call', () => {
    if (updateNoticeDue || notifiedVersion !== '9.9.8') throw new Error(`told about ${notifiedVersion}`);
  });
  applyReleases([], true);
  step('calls: one catch-up reminder after the call', () => {
    if (scheduler.inCall()) throw new Error('still in a call');
    if (scheduler.state.stats.calls !== calls + 1) throw new Error(`calls ${scheduler.state.stats.calls}`);
    if (!currentReminder || currentReminder.kind !== 'stand') throw new Error(`pop-up shows ${currentReminder && currentReminder.kind}`);
    if (!/^You were in a call for 2[56]m\.$/.test(currentReminder.lines[0])) throw new Error(currentReminder.lines[0]);
    if (!popupWin.isVisible()) throw new Error('pop-up hidden');
  });
  await capture(popupWin, 'popup-after-call', shots);
  step('calls: still sitting until Done', () => {
    if (scheduler.posture() !== 'sit') throw new Error(`posture ${scheduler.posture()}`);
  });
  await popupWin.webContents.executeJavaScript(`document.getElementById('done').click()`);
  await wait(300);
  step('calls: Done on the stand reminder starts standing', () => {
    if (scheduler.posture() !== 'stand' || scheduler.askedKind()) throw new Error(`posture ${scheduler.posture()}, waiting for ${scheduler.askedKind()}`);
  });
  // A meeting in the middle of a break: the break pop-up goes, and it asks which it is now.
  scheduler.reset(new Date(), true);
  st.lastLong = new Date(Date.now() - 500 * 60000);
  tick();
  await wait(500);
  const onBreakBefore = scheduler.onBreak();
  startMeeting(30);
  tick();
  await wait(700);
  const which = await look();
  await capture(popupWin, 'popup-call-posture', shots);
  const unknown = scheduler.posture();
  await press('sit');
  await wait(300);
  step('calls: a call during a break asks sitting or standing', () => {
    if (!onBreakBefore) throw new Error('no break to begin with');
    if (which.title !== 'Sitting or standing?' || which.buttons.join() !== 'Sitting,Standing' || !which.fits) throw new Error(JSON.stringify(which));
    if (unknown !== null || scheduler.posture() !== 'sit' || currentReminder) throw new Error(`posture ${unknown} then ${scheduler.posture()}`);
  });
  endCall();
  // "I'm in a meeting" for listening in with the microphone and camera off.
  const meeting = buildMenu().items.find((i) => i.label === "I'm in a meeting");
  step("calls: I'm in a meeting from the tray", () => {
    if (!meeting) throw new Error(JSON.stringify(menuLabels()));
    meeting.submenu.items.find((i) => i.label === '1 hour').click();
    if (!scheduler.inCall()) throw new Error('not in a meeting');
    const over = buildMenu().items.find((i) => i.label === 'Meeting over');
    if (!over) throw new Error(JSON.stringify(menuLabels()));
    over.click();
    if (scheduler.inCall()) throw new Error('meeting not over');
  });
  // An app that keeps the microphone on (Windows and Linux name it): "Never count Krisp as a call".
  selfTestSample = { inUse: true, mic: true, camera: false, apps: ['Krisp'], unnamed: false };
  checkCalls();
  await wait(400);
  const never = buildMenu().items.find((i) => i.label === 'Never count Krisp as a call');
  step('calls: Never count an app as a call', () => {
    if (!scheduler.inCall() || !never) throw new Error(JSON.stringify(menuLabels()));
    const calls = scheduler.state.stats.calls;
    never.click();
    if (scheduler.inCall()) throw new Error('still in a call');
    if (!store.data.calls.ignoreApps.includes('Krisp')) throw new Error(JSON.stringify(store.data.calls));
    if (scheduler.state.stats.calls !== calls) throw new Error('the false alarm was counted');
  });
  await wait(100);
  checkCalls();
  await wait(400);
  step('calls: an ignored app no longer starts a call', () => {
    if (scheduler.inCall()) throw new Error('in a call');
  });
  openSettings('reminders');
  await wait(600);
  const ignoredShown = await settingsWin.webContents.executeJavaScript(
    `({ list: !document.getElementById('ignoredApps').hidden && document.getElementById('ignoredList').textContent, status: document.getElementById('callStatus').textContent })`,
  );
  step('calls: Settings lists the ignored app', () => {
    if (!ignoredShown.list || !ignoredShown.list.includes('Krisp')) throw new Error(JSON.stringify(ignoredShown));
    if (ignoredShown.status.startsWith('In a call')) throw new Error(`status still says: ${ignoredShown.status}`);
  });
  await capture(settingsWin, 'settings-calls-ignored', shots);
  selfTestSample = { inUse: false, mic: false, camera: false, apps: [] };
  checkCalls();
  await wait(300);
  // The real check on this computer (Linux CI usually has no pactl: then it can't tell, which is allowed there).
  const real = await createProbe(app).check();
  step('calls: the real microphone and camera check answers', () => {
    if (real === null && process.platform !== 'linux') throw new Error('no answer');
    if (real !== null && typeof real.inUse !== 'boolean') throw new Error(JSON.stringify(real));
  });
  selfTestRealProbe = real;
}

/** History: a real Done click is recorded, today.json restores, a finished day reaches history.json, Settings shows it, Clear empties it. */
async function selfTestHistory(step, shots) {
  const fs = require('fs');
  const dir = app.getPath('userData');
  scheduler.updateSettings(store.save({ ...store.data, fullScreen: { ...store.data.fullScreen, enabled: false } }), new Date());
  const before = scheduler.state.stats.responses.stand.done;
  showReminder({ kind: 'stand', title: 'Time to stand', lines: ['History self-test'], sticky: true });
  await wait(800);
  await popupWin.webContents.executeJavaScript(`document.getElementById('done').click()`);
  await wait(500);
  step('history: Done click recorded', () => {
    const now = scheduler.state.stats.responses.stand.done;
    if (now !== before + 1) throw new Error(`stand done ${before} -> ${now}`);
  });
  step('history: today.json restores today', () => {
    const snap = JSON.parse(fs.readFileSync(path.join(dir, 'today.json'), 'utf8'));
    const again = Scheduler.restore(store.data, snap, new Date());
    if (again.state.stats.responses.stand.done !== before + 1) throw new Error('response not in today.json');
    if (Math.abs(again.state.stats.activeMin - scheduler.state.stats.activeMin) > 1) throw new Error('active time not restored');
  });
  // Made-up days (in the self-test's own folder) so the report has something to draw.
  const ago = (n) => {
    const y = new Date(Date.now() - n * 86400000);
    return `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  };
  const date = ago(1);
  scheduler.state.closedDays.push({ date, setup: 'home', activeMin: 300, responses: { move: { done: 4 } } });
  for (let n = 2; n <= 12; n += 1) {
    const active = 240 + ((n * 47) % 200);
    scheduler.state.closedDays.push({
      date: ago(n),
      setup: 'sitStand',
      activeMin: active,
      sitMin: Math.round(active * 0.5),
      standMin: Math.round(active * 0.2),
      glasses: 3 + (n % 5),
      breakMin: 30 + ((n * 13) % 40),
      callMin: n % 3 ? 20 + n * 3 : 0,
      callSitMin: n % 3 ? 12 + n * 2 : 0,
      callStandMin: n % 3 ? 8 + n : 0,
      calls: n % 3,
      shown: { stand: 9, move: 7, eyes: 10, long: 2, meal: 1, water: 6 },
      responses: { stand: { done: 6, kept: 2 }, move: { done: 3, auto: 3 }, eyes: { auto: 7 }, long: { done: 1, snoozed: 1 }, meal: { done: 1 }, water: { done: 3, auto: 2 } },
    });
  }
  tick();
  step('history: a finished day is saved', () => {
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'history.json'), 'utf8'));
    const day = file.days.find((d) => d.date === date);
    if (!day || day.activeMin !== 300 || day.responses.move.done !== 4) throw new Error(JSON.stringify(file.days));
  });
  openSettings('general');
  await wait(800);
  const status = await settingsWin.webContents.executeJavaScript(
    `(async () => { renderHistory(await window.bb.historyInfo()); const s = document.querySelector('[data-path="history.keepDays"]'); s.value = '90'; s.dispatchEvent(new Event('input')); return document.getElementById('historyStatus').textContent; })()`,
  );
  await wait(1000);
  step('history: Settings shows it and saves Keep', () => {
    if (!status.startsWith('12 days saved')) throw new Error(`status: ${status}`);
    if (store.data.history.keepDays !== 90) throw new Error(`keepDays ${store.data.history.keepDays}`);
  });
  const shown = await settingsWin.webContents.executeJavaScript(
    `(async () => { document.querySelector('[data-tab="history"]').click(); await new Promise((r) => setTimeout(r, 600));
      document.getElementById('prevPeriod').click(); await new Promise((r) => setTimeout(r, 400)); // on a Monday this week is still empty
      const hit = document.querySelector('#chart .hit:last-of-type'); hit.dispatchEvent(new MouseEvent('mouseenter'));
      return { tiles: [...document.querySelectorAll('.tile')].map((t) => t.innerText.replace(/\\s+/g, ' ')),
        days: document.querySelectorAll('#chart .hit').length, bars: document.querySelectorAll('#chart .bar').length,
        tip: document.getElementById('chartTip').innerText, rows: document.querySelectorAll('#respTable tbody tr').length }; })()`,
  );
  await capture(settingsWin, 'history-week', shots);
  const month = await settingsWin.webContents.executeJavaScript(
    `(async () => { document.querySelector('.seg [data-kind="month"]').click(); await new Promise((r) => setTimeout(r, 600));
      if (new Date().getDate() < 3) { document.getElementById('prevPeriod').click(); await new Promise((r) => setTimeout(r, 400)); }
      document.activeElement.blur();
      return { label: document.getElementById('periodLabel').textContent, columns: document.querySelectorAll('#chart .hit').length }; })()`,
  );
  await capture(settingsWin, 'history-month', shots);
  // Hover a column (the tooltip), and the same view in light mode.
  const tip = await settingsWin.webContents.executeJavaScript(
    `(async () => { const hits = document.querySelectorAll('#chart .hit'); hits[hits.length - 2].dispatchEvent(new MouseEvent('mouseenter'));
      await new Promise((r) => setTimeout(r, 200)); const t = document.getElementById('chartTip'); return { hidden: t.hidden, text: t.innerText }; })()`,
  );
  await capture(settingsWin, 'history-tooltip', shots);
  nativeTheme.themeSource = 'light';
  await wait(500);
  await capture(settingsWin, 'history-month-light', shots);
  nativeTheme.themeSource = 'system';
  step('history: hovering a day shows its numbers', () => {
    if (tip.hidden || !/Sitting \d/.test(tip.text)) throw new Error(JSON.stringify(tip));
  });
  step('history: the History tab shows a report', () => {
    if (shown.tiles.length !== 6 || !/^Breaks \d/.test(shown.tiles[3]) || !/^Calls and meetings .* sitting, .* standing$/.test(shown.tiles[5]) || !shown.tiles[0].startsWith('Active time') || !/^Water \d+ /.test(shown.tiles[4])) throw new Error(JSON.stringify(shown.tiles));
    if (shown.days < 1 || shown.bars < 1) throw new Error(`days ${shown.days}, bars ${shown.bars}`);
    if (!/Active \d/.test(shown.tip)) throw new Error(`tooltip: ${shown.tip}`);
    if (shown.rows < 1) throw new Error('no reminder rows');
    if (!/\d{4}$/.test(month.label) || month.columns < 1) throw new Error(JSON.stringify(month));
  });
  await clearHistory(false);
  step('history: Clear empties it', () => {
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'history.json'), 'utf8'));
    if (file.days.length || scheduler.state.stats.responses.stand.done) throw new Error('not cleared');
  });
}

/** BREAKBUDDY_SELFTEST_PARTS=popup,calls runs only those (after the start every run has), so two halves can run side by side. */
const SELFTEST_PARTS = [
  ['setups', (step, shots) => SELFTEST_SETUPS.reduce((p, t) => p.then(() => selfTestSetup(t, step, shots)), Promise.resolve())],
  ['tabs', (step, shots) => SELFTEST_TABS.reduce((p, tab) => p.then(() => selfTestTab(tab, step, shots)), Promise.resolve())],
  ['pace', selfTestPace],
  ['welcome', selfTestWelcome],
  ['tray', selfTestTray],
  ['places', selfTestPlaces],
  ['update', selfTestUpdate],
  ['fullscreen', selfTestFullScreen],
  ['popup', selfTestPopup],
  ['headsup', selfTestHeadsUp],
  ['moves', selfTestMovesAndKeys],
  ['water', selfTestWater],
  ['break', selfTestBreak],
  ['every', selfTestEveryReminder],
  ['calls', selfTestCalls],
  ['history', selfTestHistory],
];

function runSelfTest() {
  const fs = require('fs');
  const only = process.env.BREAKBUDDY_SELFTEST_PARTS && process.env.BREAKBUDDY_SELFTEST_PARTS.split(',');
  const report = { ok: false, steps: [] };
  let finished = false;
  const finish = (shots) => {
    if (finished) return;
    finished = true;
    for (const [name, img] of shots) fs.writeFileSync(path.join(SELFTEST, `${name}.png`), img.toPNG());
    report.status = scheduler.status(new Date(), lastMode);
    report.boot = selfTestBoot;
    report.callProbe = selfTestRealProbe;
    report.ok = report.steps.every((s) => s.ok);
    fs.writeFileSync(path.join(SELFTEST, 'report.json'), JSON.stringify(report, null, 2));
    app.exit(report.ok ? 0 : 1);
  };
  const shots = [];
  // Never hang: whatever is still pending after 2 minutes fails the test.
  setTimeout(() => {
    report.steps.push({ name: 'finished within 2 minutes', ok: false, error: 'self-test timed out' });
    finish(shots);
  }, 120000).unref();
  const step = (name, fn) => {
    try {
      fn();
      report.steps.push({ name, ok: true });
    } catch (err) {
      report.steps.push({ name, ok: false, error: String(err && err.stack ? err.stack : err) });
    }
  };
  tick();
  step('tray', () => {
    if (!tray) throw new Error('no tray');
    buildMenu();
  });
  step('popup', () => showReminder(sampleReminder('move')));
  step('settings', () => openSettings());
  setTimeout(() => {
    step('popup visible', () => {
      if (!popupWin || !popupWin.isVisible()) throw new Error('popup not visible');
    });
    step('settings visible', () => {
      if (!settingsWin || !settingsWin.isVisible()) throw new Error('settings not visible');
    });
    capture(popupWin, 'popup', shots)
      .then(() =>
        settingsWin.webContents.executeJavaScript(
          `(() => { const el = document.querySelector('[data-path="sitStand.sitMin"]'); el.value = '25'; el.dispatchEvent(new Event('input')); window.scrollTo(0, document.body.scrollHeight); return true; })()`,
        ),
      )
      .then(() => waitUntil(() => store.data.sitStand.sitMin === 25))
      .then(() => {
        step('settings save applies', () => {
          if (store.data.sitStand.sitMin !== 25) throw new Error(`sitMin is ${store.data.sitStand.sitMin}`);
          if (scheduler.settings.sitStand.sitMin !== 25) throw new Error('scheduler not updated');
        });
      })
      .then(() => capture(settingsWin, 'settings-bottom', shots))
      .then(() =>
        settingsWin.webContents.executeJavaScript(
          `(() => { document.querySelector('[name="place"][value="home"]').click(); document.querySelector('[name="setup"][value="home"]').click(); window.scrollTo(0, 0); return true; })()`,
        ),
      )
      .then(() => waitUntil(() => store.data.setup === 'home'))
      .then(() => {
        step('setup switch applies', () => {
          if (store.data.setup !== 'home' || store.data.places.join() !== 'sitStand,home') throw new Error(`setup is ${store.data.setup} of ${store.data.places}`);
          if (!scheduler.isSingle() || scheduler.posture() !== 'sit') throw new Error('scheduler not on the home cycle');
          if (!buildMenu().items.some((i) => i.label === 'I just moved')) throw new Error('tray has no "I just moved"');
        });
      })
      .then(() => capture(settingsWin, 'settings-top-home', shots))
      .then(() => SELFTEST_PARTS.filter(([name]) => !only || only.includes(name)).reduce((p, [, run]) => p.then(() => run(step, shots)), Promise.resolve()))
      .catch((err) => report.steps.push({ name: 'settings interaction', ok: false, error: String(err) }))
      .then(() => capture(settingsWin, 'settings', shots))
      .catch((err) => report.steps.push({ name: 'capture', ok: false, error: String(err) }))
      .finally(() => finish(shots));
  }, 4000);
}
