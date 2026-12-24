# BreakBuddy: notes for Claude

Cross-platform (Windows / macOS / Linux) tray app that reminds people to take breaks during long desk days,
with first-class support for sit-stand desks. Electron, plain JavaScript (CommonJS), no frontend framework.
Intended to be published as an open-source (MIT) app on GitHub. Background and history: `docs/chat-archive.md`.

## Commands

```bash
npm install
npm start                 # run the app (Linux as root: npx electron --no-sandbox .)
npm test                  # node:test unit tests (scheduler + settings), must stay green
npm run icons             # regenerate icons from scripts/make_icons.py (Python + Pillow)
npm run moves             # redraw assets/moves/*.svg from scripts/make_moves.js (a test fails when they differ)
npm run screenshots       # retake docs/images for the README, with made-up data (Mac only: the GIF is written with Swift)
npm run dist:mac          # build .dmg on a Mac; dist:win / dist:linux on those systems
```

Headless smoke test (used in CI on Linux): `BREAKBUDDY_SELFTEST=/tmp/bbtest xvfb-run -a npx electron --no-sandbox --disable-gpu .`
It opens the tray, a pop-up and the settings window, edits a setting, switches the setup and picks a pace ("How often") through the UI, clicks through the first-run welcome, checks the tray icon for paused (and the macOS countdown), answers "Where are you working today?" and switches between two places, then for each
setup switches from the tray, shows its cycle reminder in the real pop-up and undoes it from the tray, clicks every
Settings tab, sets a water goal and counts glasses from the water pop-up and the tray, fakes a call (reminders wait, the
pop-up is put away, the tiny sit or stand and water pop-ups are answered, an update notice waits, the catch-up comes after; a call during a break asks which it is) and asks the real microphone/camera check once, answers a 15-minute break
after 25 (made-up clock; it must count as 25 min of break and no sitting), brings up every kind of reminder with all the others due behind it (only its Done click
may start anything), runs a full-screen break in cover mode (left with the real emergency hold) and in lock mode (can't be
closed, unlocks when its timer ends), the heads-up before one, the snooze choices, own and hidden movements, keyboard shortcuts, and feeds a made-up release list to the update check (it never goes online). It writes `report.json`
and screenshots into that folder, then exits 0/1 (fails itself after 2 min).
It takes over a minute: `BREAKBUDDY_SELFTEST_PARTS=popup,headsup` runs only those parts (`SELFTEST_PARTS` in main.js), so parts with their own
folders can run side by side. It keeps its settings in `<folder>/userdata`,
never the real install's, with working hours and meal reminders off so it passes at any time of day. Only screenshot visible windows:
on Linux `capturePage()` of a hidden window never settles.

## Layout

- `src/scheduler.js`: **all timing logic**, pure (no Electron, no timers). `tick(now, idleSeconds)` returns the reminders to show.
  Movement cycle depends on `settings.setup`: `sitStand` sit -> stand -> move (`advanceSitStand`); the single-posture
  setups `sitOnly` (sit -> move), `standOnly` (stand -> rest) and `home` (sit -> move) use `cycles.<setup>` (`advanceSingle`).
  `sitStand.enabled` switches the cycle on/off for every setup; `sitStand.graceMin` is shared. Sit-stand cycle, 20-20-20 eye breaks (`eyes.combine`, default on: one that is due waits for a cycle reminder that comes within
  half its interval of when it was due and becomes its `EYES_TOO` line, `eyesJoinCycle()` / `foldEyes()`; off: only within 3 min. Tested in `test/eyes.test.js`), long breaks, meals (once per working session, 30-min window), water (`waterReminder`:
  every `water.everyMin` until `water.goal` glasses; it waits rather than pile onto another reminder: not with one, within
  3 min after one, during a movement break or 3 min before a cycle reminder; Done = "Drank a glass" = `drankWater()`,
  also in the tray; never full screen), end-of-day nudge, working
  hours incl. overnight shifts (a shift belongs to the day it started), idle/sleep gaps reset timers, pause / pause for
  session / snooze. A new day (meals, nudge, totals) starts after off-hours, or at midnight when there are none.
  Changing settings restarts only the timers whose own settings changed.
  Waiting for an answer: main.js sets `scheduler.asksOnScreen(kind)` (true when the reminder has buttons: pop-up or full
  screen). Then stand / move / rest / long / meal reminders change nothing when they come due: `ask()` puts them in
  `state.asked`, and the posture before them goes on until `recordResponse()` -> `answer()`. One at a time: meanwhile no other reminder comes
  up (they come after the answer; a meal time that passes is kept in `mealsHeld`), and coming back from time away
  (`cameBack()`) leaves the reminder and the posture in place, without counting the time away. "Time to stand" unanswered is
  still sitting. A break starts when it goes on screen (`shown()`, from `present()`) and lasts until it's answered, past
  its timer, through idle and sleep: mode `break`, no other reminders, time in `stats.breakMin` (not `activeMin`; at most
  `BREAK_MAX_MIN`, 3 h, per break). Snooze / keep going take the break back (`takeBack()`). A pop-up that goes away without
  an answer must never leave it waiting: `unask()` (call, pause, main.js `tick()`), and `keepInStep()` in main.js closes a
  pop-up the scheduler no longer waits for. Notifications alone can't be answered, so there the timers switch by
  themselves (also the default in tests). Tested in `test/answers.test.js`, and in `test/oneAtATime.test.js` for every
  reminder against every other in every setup plus random days: keep that one green whatever you change here.
  **Only the user changes the posture at a sit-stand desk** (owner's rule): every path that restarts the timers (time away, sleep, pause,
  call, changed times, restart, a break skipped or cut short) goes on with `keptPosture()`; only a new working day, another setup or
  an answer changes it. Breaks end with `reminder.back` (`backChoice()`: "Back, sitting" / "Back, standing", IPC `popup:back`,
  `recordResponse(..., posture)`); Done from the keyboard, closing or skipping says nothing, so the posture stays. Notifications alone are the
  exception. After a call, idle time counts from its end (`seenAt`). Tray: "Switch to sitting / standing" = `setPosture(p, now, { undo: false })`.
  Your own break ("Take a break now", kind `own`, `startBreak()`): always full screen in cover mode, counts up, ends with "Back to work";
  counted in `stats.away` and `breakMin`, not in the responses; under a minute it never happened. Tested in `test/posture.test.js`.
  Posture: `phase`/`phaseStart`/`phaseDue` hold what the user is doing and when the next cycle reminder is due.
  `keepGoing()` / `continueFrom()` extend the current posture (capped by `maxSitMin`/`maxStandMin`);
  `setPosture()` corrects it: if the user ignored the last automatic switch (`autoFrom`), it is undone and the
  posture counts from its real start (next reminder no sooner than `graceMin`), otherwise the switch starts now. Test anything here in `test/scheduler.test.js` with simulated time.
  Tray: `status()` is the text; `trayState(mode)` (normal / paused / call / break) picks the icon and must agree with it, so both check in
  the same order; `countdown()` is the first timer of `upcoming()`. Tested in `test/trayState.test.js`.
  Places: `settings.places` is every setup the user works in and always includes `setup`, the one now. With more than one,
  `placeCard()` ("Where are you working today?", kind `place`, `mini`) comes at the start of the working day (`state.placeDue`; with no working
  hours only after time away, never at midnight in the middle of work). It waits through `ask()` like the others, for 5 min; no answer = the last place. Not
  in the history. main.js: `popup:place`, `placeItems()` in the tray. Tested in `test/places.test.js`.
- `src/settings.js`: defaults, `normalize()` (merges, clamps, rejects junk; always run user input through it), and
  `SettingsStore` (atomic write to `settings.json` in Electron's userData folder).
- `src/pace.js`: "How often" in Settings, pure: `PACES` (gentle / balanced / frequent: the times of every setup's cycle, eyes, long
  breaks and water; balanced = `DEFAULTS`), `paceOf(settings)` (which one the times match, else `custom`) and `applyPace()` (all setups,
  except another setup's own times). Never stored: the numbers are the settings. A new time that sets how often something comes belongs in
  every pace. IPC `pace:of` / `pace:apply`. Tested in `test/pace.test.js`, with a simulated day per setup.
- `src/shortcuts.js`: keyboard shortcuts, pure: `ACTIONS` (pause / done / snooze), `defaultKeys(platform)`, `validKeys()`. Off by default: a global
  shortcut takes its keys from every other app. main.js `applyShortcuts()` registers them (state per action: on / taken / same / off) and lets go while
  new keys are typed in Settings (`shortcuts:hold`); done / snooze make the page click its own button (`button:press`), so a hidden one can't be pressed.
  `keysOf()` / `showKeys()` in `renderer/common.js`. Tested in `test/shortcuts.test.js`.
- `src/history.js`: daily history, pure: one record per working day (`normalizeDay`, `addDay` merges a date, `prune` by
  `history.keepDays`), `HistoryStore` (`history.json`) and `TodayStore` (`today.json`). The scheduler keeps today's
  totals in `state.stats` (`sitMin`/`standMin`, `glasses`, counts of reminders shown, `responses[kind][done|snoozed|kept|skipped|auto]`),
  closes a day into `state.closedDays` at `newShift()`, and `snapshot()` / `Scheduler.restore()` carry today across a
  restart: the time the app wasn't running counts like sleep (short gap: timers carry on; long: they restart). main.js
  saves `today.json` once a minute, on response, suspend and quit, and records responses from the pop-up / full-screen
  buttons ('auto' = closed by itself). "Try one" samples (`test: true`) are never recorded. `stats.shown[kind]` counts what
  went on screen (never undone; snoozed returns not counted again). `period()` / `report()` build the History tab's week
  (Monday to Sunday) and month reports, today included live (`history:report` IPC); the chart is plain SVG built in
  settings.js (sitting, standing, calls, other, with breaks on top; series colours `--sit` / `--stand` / `--call` / `--brk` / `--other` in settings.css, every pair checked for colour blindness in both themes). Tested in
  `test/history.test.js`.
- `src/calls.js`: call and meeting detection, pure: parses what the system reports about microphone and camera use
  (`parseWindowsHelper`, `parseWindowsConsent` for `reg query ...\ConsentStore\microphone|webcam /s`, `parsePactl`,
  `parseMacHelper`) and `CallDetector` (a call starts after 30 s of mic or camera use, ends after 60 s of neither; `ignore()`
  for "Not in a call"; each app is followed on its own, so one that keeps the microphone on, or was ignored, can't hide a
  meeting in another), `withoutIgnored()` (`calls.ignoreApps`, from the tray's "Never count X as a call"; Windows and Linux name
  the app, macOS can't), and on Linux recordings of a `.monitor` source (the computer's own sound) don't count.
  `src/callProbe.js` runs the commands. On Windows it runs `native/win/CallProbe.cs` (Core Audio recording sessions, Media
  Foundation camera activity; C# 5, built with the .NET Framework compiler that is part of Windows, shipped via
  `win.extraResources`). The registry's privacy log is only the fallback (`unreliable`, said in Settings): Windows 11 stopped
  updating it in autumn 2026 (builds 26200 and 26300, switched on gradually), so v0.4.0 and v0.4.1 miss every call there.
  Teams records in `msedgewebview2.exe`; the helper prints the parent processes so it's counted as `MSTeams`. On macOS it runs `native/mac/mic-in-use.c`, built as a universal binary
  by `scripts/build-helpers.js` (`prestart` and electron-builder's `beforePack`) and shipped via `mac.extraResources`.
  Checked on a real Mac with a meeting in a browser: muted mic still reads as in use, camera on/off seen. Scheduler:
  `setCall()` / `cancelCall()`; in a call reminders wait and idle isn't time away (mode `call`), for at most
  `CALL_MAX_MIN` (3 h: an app that keeps the microphone on mustn't stop reminders for good); the first reminder
  after it starts "You were in a call for ..."; a meal time inside the call shows when it ends; `stats.callMin` / `calls`.
  Call time is its own: `callSitMin` + `callStandMin` + `callOtherMin` = `callMin`, never also in `sitMin` / `standMin`
  (0.4.0 days have only `callMin`, inside sit / stand; `report()` gives the calls' own share as `callOwnMin`). `cancelCall()` moves it back.
  Sit-stand desks only (`asksInCall()`, `calls.askPosture`): `callReminder()` asks with `mini: true` reminders (kinds `stand`, `sit`,
  `posture`, two `choices`; popup IPC `popup:posture` -> `setPosture()`): sit and stand alternate, no move breaks, no sound, never
  full screen or a notification. `posture` ("Sitting or standing?") comes when a call cuts a break short: until it's answered
  the posture is unknown (`postureUnknown()`), counted as neither, also after the call. Tested in `test/callPosture.test.js`.
  Water is the only other reminder in a call (`waterInCall()`, `calls.water`, every setup; `waterCard()` words it, `mini` in a call,
  closes by itself after a minute). The owner wants only these two in calls: everything else waits, the update notice too (`notifyUpdate()`).
  main.js: probe every tick, a call start clears the pop-up and any full-screen break, tray "I'm in a meeting"
  (manual, timed) / "Meeting over" / "Not in a call" / "Never count X as a call". Tested in `test/calls.test.js`;
  CI also runs the real check (`scripts/check-call-probe.js`) on each system against stand-ins: a PulseAudio null
  source recorded by `parecord` and a stand-in `/dev/video9` on Linux, the helper on macOS, and on Windows the privacy-log
  fallback plus (job `test-windows-audio`) the helper with a virtual sound card that `native/win/FakeMeeting.cs` records from.
  Not yet tried during a live call on Windows or Linux.
- `assets/tray*.png`: one icon per state (`TRAY_ICONS` in main.js; `...Template` = black, for the macOS menu bar), drawn by
  `scripts/make_icons.py`. The call sign is a handset on purpose: a camera or microphone would look as if BreakBuddy were recording.
- `src/main.js`: Electron main process: tray + menu (rebuilt every 15 s tick; `showTrayState()` changes the icon only when the state does, and on macOS
  shows the countdown if `tray.countdown` is on), pop-up window queue, system notifications,
  idle via `powerMonitor.getSystemIdleTime()` plus lock-screen events, IPC handlers, first run opens the welcome (`openWelcome()`), self-test. Opening the app again
  while it runs (`second-instance`; `activate` on macOS) brings up Settings (`openAgain()`): the way in when the tray icon can't be found.
- `src/popupQueue.js`: pure pop-up queue rules: a newer reminder replaces an older one of the same kind
  (stand/move share a slot), so ignored pop-ups never pile up. A "Try one" sample shows in front of a real one, which comes back after it. Tested in `test/popupQueue.test.js`.
- `src/presentation.js`: how a reminder is shown, pure: `presentation(reminder, settings)` -> pop-up / notification, or
  full screen (`settings.fullScreen`: opt-in per kind group cycle/eyes/long/meal, mode `cover` or `lock`, `showDone` /
  `showSnooze`). Lock only applies to reminders with a timer; Done always shows once there is nothing to wait for; the
  emergency exit (hold 3 s) shows whenever Done is hidden and must never be removed; "Try one" samples lock for 15 s max.
  Heads-up (`fullScreen.headsUp`, default on): `headsUpCard()`, a tiny pop-up 30 s before ("Start now" / "In 5 min"; the delay only once when there are
  no early exits). main.js `present()` shows it first; the break hasn't started, so `shown()` comes when it goes on screen (`startAnnounced()`).
  main.js `showFullScreen` opens one window per display (`renderer/break.*`, buttons on the display with the mouse),
  always on top at screen-saver level; lock mode refocuses on blur until the timer ends; window close is ignored, quitting
  the app always ends a break (don't block quit: it would block shutdown). Tested in `test/presentation.test.js`.
- `src/updates.js`: update check rules, pure: `compareVersions` (semver), `newerRelease(releases, current)` (pre-releases
  only while the app is 0.x or itself a pre-release), `safeReleaseUrl` (only this repo's release pages open). main.js fetches
  `RELEASES_API` with `net.fetch` once a day (`updates.autoCheck`, default on) or on "Check now"; notify only, never downloads.
  Tested in `test/updates.test.js`.
- `src/autostart.js`: start at login (`setLoginItemSettings` on Windows/macOS, `~/.config/autostart/*.desktop` on Linux).
- `src/preload.js`: the only bridge to renderers (`window.bb`), contextIsolation + sandbox on.
- `src/renderer/`: `break.*` (full-screen break: timer ring, movement, why it matters, hold-to-skip), `settings.*` (auto-saves on change, 400 ms debounce; six tabs: setup, schedule, breaks, reminders, history, general;
  last tab kept in localStorage, `openSettings(tab)` opens on a given one), `welcome.*` (first run: setup, hours, pace, each saved with Next, then
  the tray icon and a sample; shown once, also when closed halfway), `common.js` (shared by those two, tested in `test/common.test.js`) and `popup.*` (countdown, Done, Snooze, chime via Web Audio),
  `reminder.js` (shared by the pop-up and the full-screen break: the picture, Snooze with its row of choices).
  The pop-up opens on the display with the mouse (`reminders.screen`), and grows from its bottom right corner (`popupAnchor`), also after it was dragged.
- `src/content.js`: movement and tip library, each item tagged with the setups it suits (`movesFor(setup)`,
  `tipsFor(setup)`); rotated with a stride so the same body area doesn't repeat back to back. `moveAt(settings, n)` -> `{ text, pic }`: without `moves.hidden`, and every
  other one from `moves.own`. Each has an `id` (saved in settings: never rename one) and a picture, `assets/moves/<id>.svg` (light figures: show them on a
  dark tile; `#still` stops the movement). Tested in `test/moves.test.js`. Standing-desk
  movements give the legs a rest (no calf raises, squats, marching, lunges); floor movements are home-only.
- `.github/workflows/`: `ci.yml` (tests on 3 OSes + Linux smoke test), `release.yml` (tag `v*` -> build all installers via
  `build.yml` -> draft release). macOS runs first on an Apple silicon runner (`macos-latest`); GitHub often has none free, so
  if that job doesn't succeed a fallback job runs the same thing on `macos-15-intel` (it still builds both Mac apps). Test the
  fallback with Actions -> Release -> Run workflow, "Skip the Apple silicon Mac build" (a run by hand never makes a release).

## Conventions

- Keep scheduler logic pure and covered by tests; Electron code stays thin.
- Renderer code never uses innerHTML with data; use textContent. Keep the CSP meta tags. Every renderer stylesheet keeps
  `[hidden] { display: none !important; }`: without it a `display` rule wins over `hidden` (the pop-up showed a stale timer bar).
- No telemetry: everything stays on the user's machine. This is a selling point. Call detection only asks whether a
  microphone or camera is in use: never open either device, and never ask for the microphone, camera or screen permission. The one network request is the update
  check (GitHub's public release list, no user data, can be switched off); don't add others without asking.
- Settings schema changes: add the default in `DEFAULTS`, handle it in `normalize()`, add a control in
  `settings.html`/`settings.js` (bind with `data-path="section.key"`), add a test.
- `appId` is `io.github.breakbuddy` (also used as the Windows AppUserModelID in main.js; keep them in sync).

## Status (v0.4.7, Dec 2026)

Pre-1.0: versions stay 0.x (GitHub pre-releases) until the owner decides it's ready for a public 1.0.

Done: everything above; 296 unit tests passing; smoke test passing on Linux.
**macOS:** runs from source and packaged (Apple silicon, Dec 2026; the self-test passes in both). Not yet checked on a Mac:
opening a downloaded copy past Gatekeeper, the notifications permission, start at sign-in.
Mac builds are signed ad hoc (`mac.identity: "-"`), not with an Apple certificate. Don't remove it without a real one:
Electron's own signature breaks when the app is packaged, and macOS then calls a downloaded copy "damaged" (v0.1.0 and the
unpublished v0.2.0 had this). `release.yml` runs `codesign --verify` on both apps and fails the release if it's broken.
**Windows:** the installed v0.2.1 runs on a real Windows machine (Dec 2026, reported by the owner); it hit the Resume crash fixed in 0.2.2.

Electron 45: needs macOS 13 or newer. It has no install script any more: it downloads on the first `npx electron`, or with `npx install-electron --no`.
Node 22 or newer (tried on 22 in CI and 26 on a Mac). On macOS a notification that can't be shown (not allowed, or an app without a valid
signature) gives a `failed` event: the reminder then comes as a pop-up.

## Open items / ideas

- Code signing: Windows certificate and Apple Developer ID + notarization (secrets go in `release.yml`) to remove
  SmartScreen / Gatekeeper warnings.
- Auto-update (electron-updater against GitHub Releases).
- Localization.
- GNOME needs the AppIndicator extension for tray icons; consider documenting a fallback.
