# BreakBuddy

Break reminders for long desk days, with first-class support for sit-stand desks.
Runs quietly in the system tray (menu bar on macOS) on **Windows, macOS and Linux**.

![A reminder comes up in the corner of the screen, shows a stretch, and goes when you click Done](docs/images/reminder.gif)

| | |
| --- | --- |
| ![Settings: where you work](docs/images/settings.png) | ![Settings: the movements, each with a picture](docs/images/movements.png) |
| ![History: a month of sitting, standing, calls and breaks](docs/images/history.png) | ![A full-screen break with its timer and the movement to do](docs/images/full-screen.png) |

- **Made for where you work**: pick your place and the cycle, wording, movements and tips follow:
  - **Sit-stand desk**: sit, stand, move (default 20 / 8 / 2 minutes)
  - **Sitting desk**: stand up and move for 3 minutes after every 30 minutes of sitting
  - **Standing desk, no chair**: rest your legs for 5 minutes after every 30 minutes of standing, with leg-relief movements
  - **Sofa, bed or any chair**: get up and move every 25 minutes, with movements and tips that counter slumping
- **More than one place?** Tick them all. BreakBuddy asks where you are at the start of the working day (you can turn that off), and
  the tray menu switches with one click. Each place keeps its own times
- **29 short movements**: neck, shoulders, back, chest, hips, legs, feet, wrists, eyes and walking, each with a small moving picture and matched to the setups it
  suits. Switch off the ones you don't want, and add your own (from a physiotherapist, say): Settings → Breaks → *Movements*
- **Keep going or correct it**: comfortable? *Keep sitting* / *Keep standing* adds 10 minutes (up to a limit you set). Switched on your own? *Switch to sitting* / *Switch to standing* in the tray menu
  starts it right away
- **Never guesses whether you sit or stand**: at a sit-stand desk only you change it, with a button or from the tray menu. A timer, a call,
  a pause or time away never does, and a break ends with *Back, sitting* or *Back, standing*
- **Take a break now** (tray menu): covers the screen and counts the time until you click *Back to work*. Reminders wait
- **Gentle, Balanced or Frequent**: one choice (Settings → Setup → *How often*) sets how often every reminder comes, so you don't have to
  tune each time. Change any time yourself and it becomes *Your own times*
- **20-20-20 eye breaks**: every 20 minutes look about 6 m (20 ft) away for 20 seconds. When it's nearly time to stand, move
  or rest, the eye break is part of that reminder instead of a second pop-up (Settings → Breaks → *Combine with movement breaks*)
- **Long breaks**: a 10-minute break away from the desk every 2.5 hours
- **Meal breaks** at the times you choose
- **Water reminders**: every hour until you reach your daily goal (8 glasses by default). Click *Drank a glass* on the
  reminder, or *I drank a glass of water* in the tray menu, to count one. Esc puts the reminder away without counting
- **Calls and meetings**: while an app is using your microphone or camera (Zoom, Teams, Slack, Discord, a meeting in
  the browser, ...), reminders wait, and one catch-up reminder comes when the call ends. BreakBuddy only asks the system
  whether the microphone or camera is in use; it never hears or sees anything. Settings → Reminders shows what it sees
  right now, so you can check it in a test call. Listening in with both off? Use
  *I'm in a meeting* in the tray menu. Reminders wait 3 hours at most for one call. On Windows and Linux, an app that
  keeps the microphone on (a noise-cancelling tool, say) can be left out with *Never count … as a call*. Calls
  are counted on their own in your history, apart from sitting and standing
- **Two reminders during calls**, as a tiny pop-up without sound, each with its own switch (Settings → Reminders):
  *Sit or stand* at a sit-stand desk (*Standing* / *Still sitting*), so BreakBuddy doesn't have to guess, and *Water*
  (*Drank a glass* / *Later*). Everything else waits until the call ends, the update notice too. They can show up if you
  share your whole screen
- **End-of-day nudge** after a set number of active hours
- **Working hours and days**, including shifts that run past midnight (e.g. 15:00 to 00:30)
- **Knows when you step away**: no keyboard/mouse activity, a locked screen or sleep counts as a break and the timers restart
- **Counts what you really do**: a break lasts until you say you're back, even if you take 25 minutes instead of 15, and
  you're only counted as standing once you say so. One reminder at a time: the next waits until you answer (with system notifications alone, the timers go on by themselves)
- **Pop-up reminders** with a countdown, Done and Snooze (they still show in Do Not Disturb), or system notifications, or both.
  They open on the screen you're using, or always on the main one
- **Snooze for 5, 10, 15 or 30 minutes**: the arrow beside *Snooze* has them all, and Settings → Reminders sets the usual one
- **Keyboard shortcuts** (optional, off by default) to pause, and to answer or snooze the reminder on screen from any app
- **Full-screen breaks** (optional, off by default): movement and long breaks can take over every display, with the
  timer, the movement to do and why it helps. A small pop-up tells you 30 seconds before, so you can finish your sentence,
  start right away or take it 5 minutes later. *Cover the screen* stays on top until you respond (Done and Snooze can be
  hidden so you wait for the timer); *Lock until the timer ends* also comes back if you switch away. There's always an
  emergency exit: hold *Emergency? Hold to skip* (or Esc) for 3 seconds
- **Pause** for 30 min / 1 h / 2 h / the rest of the session from the tray menu
- **See it at a glance**: the tray icon changes to a pause sign when reminders are paused, a phone in a call and a cup on a
  break. On macOS it can also show the time to your next reminder beside it (Settings → General, off by default)
- **Start at sign-in**
- **Remembers your day**: today's totals and timers survive a restart, a crash or an update, and BreakBuddy keeps a
  short summary of each day (active time, sitting, standing, calls, breaks, glasses of water, and what you did with each reminder) for a year by
  default. It's a file on your computer; Settings → General sets how long to keep it or clears it
- **Weekly and monthly reports** (Settings → History): each day's sitting, standing, calls and breaks in one chart, water, and how many
  breaks you did, snoozed or let pass
- **Update check**: once a day BreakBuddy looks for a newer release on GitHub and tells you; you choose when to download it
- Everything stays on your computer: no account, no tracking, no telemetry. Call detection only checks whether the
  microphone or camera is in use, on your computer; nothing is recorded or sent. The only network request is that update
  check, which asks GitHub for the list of releases, sends nothing about you, and can be turned off (Settings → General)

All of it is configurable in the **Settings** window (tray icon → Settings…), in six tabs:
**Setup** (your desk, how often, and the movement cycle), **Schedule** (working hours, stepping away, end of day),
**Breaks** (eyes, long breaks, movements, meals, water), **Reminders** (pop-up, notification or full screen, snooze, chime, calls and meetings), **History** (week and
month reports) and **General** (start at sign-in, keyboard shortcuts, updates, how long to keep history).

## Install

Download the installer for your system from the [Releases](../../releases) page.

| System | File | Notes |
| --- | --- | --- |
| Windows 10/11 | `BreakBuddy-Setup-x.y.z-x64.exe` (or `-arm64`) | Unsigned builds: on the SmartScreen warning click **More info → Run anyway**. |
| macOS 13+ | `BreakBuddy-x.y.z-arm64.dmg` (Apple silicon) or `-x64.dmg` (Intel) | Unsigned builds: open it once with right-click → **Open**, or allow it in System Settings → Privacy & Security. |
| Linux | `BreakBuddy-x.y.z-x86_64.AppImage` or `.deb` | AppImage: `chmod +x` and run. On GNOME, tray icons need the *AppIndicator* extension. |

The first time it starts, BreakBuddy asks three things: where you work, your working hours, and how often to remind you. It then
shows you where its tray icon is, and what a reminder looks like if you want to see one. After that it runs from the tray.
Can't find the icon? Open BreakBuddy again and its settings come up.

## Using it

Click (Windows/Linux) or open (macOS) the tray icon to see what's coming next and today's totals, and to:

- **I just took a break**: restart all timers
- **I drank a glass of water**: count a glass toward today's goal
- **I'm in a meeting** (30 min / 1 h / 2 h): hold reminders when BreakBuddy can't tell; **Not in a call** for a false alarm
- **Pause / Resume reminders**
- **Switch to …** (or **Working at**, unless you work in exactly two places): change where you're working
- **Settings…**
- **Show a test reminder**
- **Check for updates** (and **Update available** when there is one)
- **Quit**

## Development

Requires Node.js 22 or newer. Electron downloads itself the first time you run `npm start`.

```bash
npm install
npm start          # run the app
npm test           # unit tests for the scheduler and settings
npm run icons      # regenerate icons (needs Python + Pillow)
npm run moves      # redraw the movements' pictures
npm run screenshots # retake this page's pictures (on a Mac)
npm run dist       # build installers for the current OS into dist/
```

Code layout:

- `src/scheduler.js`: all reminder timing logic, pure and unit-tested
- `src/settings.js`: settings defaults, validation and storage (`settings.json` in the app's user-data folder)
- `src/content.js`: the movements and tips, and which comes next; their pictures are in `assets/moves`
- `src/shortcuts.js`: keyboard shortcuts: the default keys and which are allowed
- `src/pace.js`: the *How often* choices (Gentle, Balanced, Frequent) and the times they set, unit-tested
- `src/history.js`: daily history (`history.json`) and today's saved state (`today.json`), next to `settings.json`
- `src/presentation.js`: how each reminder is shown (pop-up, notification, full screen; which buttons), unit-tested
- `src/updates.js`: update-check rules (version order, which release to offer), unit-tested
- `src/main.js`: Electron main process (tray, pop-ups, notifications, idle detection, the update request)
- `src/renderer/`: the settings page, the first-run welcome, the pop-up and the full-screen break

## Releasing

Push a version tag and GitHub Actions builds Windows, macOS and Linux installers and attaches them to a draft release.
Check the draft's installers, then publish it. Versions below 1.0 (`v0.x`) are marked as pre-releases.

```bash
npm version 0.2.0
git push --follow-tags
```

Builds are unsigned unless you add code-signing secrets (see `.github/workflows/release.yml`).
Signing removes the Windows SmartScreen and macOS Gatekeeper warnings.

## Health note

BreakBuddy is a reminder tool, not medical advice. The defaults follow common ergonomics guidance
(frequent short movement breaks, the 20-20-20 rule, alternating sitting and standing). If you have pain
that doesn't go away, see a doctor or physiotherapist.

## License

MIT
