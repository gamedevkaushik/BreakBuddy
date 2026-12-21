'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseWindowsConsent, parseWindowsHelper, parsePactl, parseMacHelper, videoDeviceOpen, combine, withoutIgnored, windowsAppName, CallDetector } = require('../src/calls');
const { createProbe } = require('../src/callProbe');
const { Scheduler } = require('../src/scheduler');
const { normalize } = require('../src/settings');
const { addDay, report } = require('../src/history');

// Wed 2026-12-02 09:00 local
const START = new Date(2026, 11, 2, 9, 0, 0);
const at = (min) => new Date(START.getTime() + min * 60000);

// ---- what the systems report

const WIN = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone
    Value    REG_SZ    Allow

HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\MSTeams_8wekyb3d8bbwe
    Value    REG_SZ    Allow
    LastUsedTimeStart    REG_QWORD    0x1db5e3a2b7c1234
    LastUsedTimeStop    REG_QWORD    0x0

HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged
    Value    REG_SZ    Allow

HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Program Files#Zoom#bin#Zoom.exe
    LastUsedTimeStart    REG_QWORD    0x1db5e3a2b7c1234
    LastUsedTimeStop    REG_QWORD    0x1db5e3a2b7c9999

HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged\\C:#Users#me#AppData#Local#Discord#app-1.0#Discord.exe
    LastUsedTimeStart    REG_QWORD    0x1db5e3a2b7c5555
    LastUsedTimeStop    REG_QWORD    0x0
`;

test('Windows: apps with no stop time are using the device now', () => {
  assert.deepEqual(parseWindowsConsent(WIN), { inUse: true, apps: ['MSTeams', 'Discord'] });
  assert.deepEqual(parseWindowsConsent(WIN.replace(/0x0\n/g, '0x1db5e3a2b7c7777\n')), { inUse: false, apps: [] });
  assert.deepEqual(parseWindowsConsent(''), { inUse: false, apps: [] });
  // Never used: no start time. The camera app and BreakBuddy itself aren't calls.
  const other = `HKEY_CURRENT_USER\\x\\webcam\\Microsoft.WindowsCamera_8wekyb3d8bbwe\r\n    LastUsedTimeStart    REG_QWORD    0x1\r\n    LastUsedTimeStop    REG_QWORD    0x0\r\n`;
  assert.deepEqual(parseWindowsConsent(other), { inUse: false, apps: [] });
  assert.equal(windowsAppName('HKEY\\x\\NonPackaged\\C:#Program Files#Slack#slack.exe'), 'slack');
});

// The helper, as Teams looks: it records in WebView2, which Teams started.
const TEAMS = 'mic=1 camera=0\r\nmic\tmsedgewebview2.exe<msedgewebview2.exe<ms-teams.exe<explorer.exe\r\n';

test('Windows helper: which apps use the microphone and camera', () => {
  assert.deepEqual(parseWindowsHelper(TEAMS), { mic: { inUse: true, apps: ['MSTeams'] }, camera: { inUse: false, apps: [] } });
  assert.deepEqual(parseWindowsHelper('mic=1 camera=1\nmic\tZoom.exe<explorer.exe\nmic\tchrome.exe<chrome.exe\ncamera\tZoom.exe<explorer.exe\n'), {
    mic: { inUse: true, apps: ['Zoom', 'chrome'] },
    camera: { inUse: true, apps: ['Zoom'] },
  });
  // WebView2 with no known owner, a process that is gone, and programs that are never a call.
  assert.deepEqual(parseWindowsHelper('mic=1 camera=?\nmic\tmsedgewebview2.exe\nmic\t\n'), { mic: { inUse: true, apps: ['msedgewebview2', 'Unknown app'] }, camera: null });
  assert.equal(parseWindowsHelper('mic=1 camera=0\nmic\tsvchost.exe<services.exe\nmic\tSystemSettings.exe\n').mic.inUse, false);
  assert.equal(parseWindowsHelper(''), null);
  assert.equal(parseWindowsHelper(null), null);
  assert.equal(parseWindowsHelper('Unhandled exception'), null);
});

test('Windows: the helper decides; the privacy log is only the fallback', async () => {
  const probe = (helper, log) => {
    const asked = [];
    const exec = async (cmd, args) => {
      if (cmd !== 'reg') return helper;
      asked.push(/(microphone|webcam)$/.exec(args[1])[1]);
      return log;
    };
    return createProbe(null, 'win32', exec)
      .check()
      .then((r) => ({ r, asked }));
  };
  // Windows 11 since autumn 2026: Teams records, the log says nothing is in use.
  const stopped = WIN.replace(/0x0\n/g, '0x1db5e3a2b7c7777\n');
  const teams = await probe(TEAMS, stopped);
  assert.deepEqual([teams.r.inUse, teams.r.apps, teams.r.unreliable, teams.asked], [true, ['MSTeams'], undefined, []]);
  assert.equal(teams.r.detail, 'Microphone in use by MSTeams, camera not in use.');
  // A crashed app left "in use" in the log: not a call.
  assert.equal((await probe('mic=0 camera=0\n', WIN)).r.inUse, false);
  // No camera answer: only that comes from the log.
  assert.deepEqual((await probe('mic=0 camera=?\n', stopped)).asked, ['webcam']);
  // The helper can't run: the log, marked as unreliable. Nothing answers: unknown.
  const old = await probe(null, WIN);
  assert.deepEqual([old.r.apps, old.r.unreliable], [['MSTeams', 'Discord'], true]);
  assert.equal((await probe(null, null)).r, null);
});

const PACTL = `Source Output #41
	Driver: protocol-native.c
	Owner Module: 10
	Source: 2
	Properties:
		media.name = "Peak detect"
		application.name = "PulseAudio Volume Control"
		application.process.binary = "pavucontrol"
Source Output #57
	Driver: protocol-native.c
	Source: 2
	Properties:
		media.name = "WebRTC VoiceEngine"
		application.name = "Firefox"
		application.process.binary = "firefox"
`;

test('Linux: recording streams, without level meters', () => {
  assert.deepEqual(parsePactl(PACTL), { inUse: true, apps: ['Firefox'] });
  assert.deepEqual(parsePactl(PACTL.split('Source Output #57')[0]), { inUse: false, apps: [] });
  assert.deepEqual(parsePactl(''), { inUse: false, apps: [] });
  // Recording the computer's own sound (a .monitor source) isn't a call; a microphone source is.
  const sources = '1\talsa_output.pci.analog-stereo.monitor\tmodule-alsa-card.c\ts16le 2ch 44100Hz\tRUNNING\n2\talsa_input.pci.analog-stereo\tmodule-alsa-card.c\ts16le 2ch 44100Hz\tRUNNING\n';
  assert.deepEqual(parsePactl(PACTL, sources), { inUse: true, apps: ['Firefox'] });
  assert.deepEqual(parsePactl(PACTL.replace(/Source: 2/g, 'Source: 1'), sources), { inUse: false, apps: [] });
  assert.equal(videoDeviceOpen(['/dev/null', 'socket:[123]', '/dev/video0']), true);
  assert.equal(videoDeviceOpen(['/dev/null', '/dev/video-loopback-config']), false);
});

test('macOS helper output, and microphone and camera combined', () => {
  assert.deepEqual(parseMacHelper('mic=0 camera=1\n'), { inUse: true, mic: false, camera: true, apps: [], unnamed: true });
  assert.deepEqual(parseMacHelper('mic=0 camera=0'), { inUse: false, mic: false, camera: false, apps: [], unnamed: false });
  assert.equal(parseMacHelper('error'), null);
  assert.equal(parseMacHelper(''), null);
  assert.deepEqual(combine({ inUse: false, apps: [] }, { inUse: true, apps: ['Teams'] }), { inUse: true, mic: false, camera: true, apps: ['Teams'], unnamed: false });
  assert.deepEqual(combine(null, { inUse: false, apps: [] }), { inUse: false, mic: false, camera: false, apps: [], unnamed: false });
  // Linux camera: in use, but no app name.
  assert.equal(combine({ inUse: false, apps: [] }, { inUse: true, apps: [] }).unnamed, true);
  assert.equal(combine(null, null), null);
});

test('apps the user said never to count are left out (by name, any case)', () => {
  const krispOnly = { inUse: true, mic: true, camera: false, apps: ['Krisp'], unnamed: false };
  assert.deepEqual(withoutIgnored(krispOnly, ['krisp']), { ...krispOnly, apps: [], inUse: false });
  const both = { inUse: true, mic: true, camera: false, apps: ['Krisp', 'Zoom'], unnamed: false };
  assert.deepEqual(withoutIgnored(both, ['Krisp']), { ...both, apps: ['Zoom'], inUse: true });
  // A device in use by an app with no name (macOS, the Linux camera) still counts.
  const unnamed = { inUse: true, mic: false, camera: true, apps: ['Krisp'], unnamed: true };
  assert.equal(withoutIgnored(unnamed, ['Krisp']).inUse, true);
  assert.equal(withoutIgnored(null, ['Krisp']), null);
  assert.equal(withoutIgnored(both, []), both);
  // The setting: trimmed, no duplicates (any case), at most 20.
  assert.deepEqual(normalize({ calls: { ignoreApps: [' Krisp ', 'krisp', '', 42, 'OBS'] } }).calls.ignoreApps, ['Krisp', 'OBS']);
  assert.deepEqual(normalize({ calls: { ignoreApps: 'Krisp' } }).calls.ignoreApps, []);
  assert.equal(normalize({ calls: { ignoreApps: Array.from({ length: 30 }, (_, i) => `App${i}`) } }).calls.ignoreApps.length, 20);
});

// ---- when a call starts and ends

const on = (apps = []) => ({ inUse: true, apps });
const off = { inUse: false, apps: [] };
const sec = (s) => new Date(START.getTime() + s * 1000);

test('a call starts after 30 s of use, counted from the start, and ends after 60 s without', () => {
  const d = new CallDetector();
  assert.equal(d.update(on(), sec(0)).call, null);
  assert.equal(d.update(on(), sec(15)).call, null);
  const r = d.update(on(['Zoom']), sec(30));
  assert.deepEqual(r.started, { since: sec(0), app: 'Zoom', apps: ['Zoom'] });
  // A brief release (one sample off) doesn't end or split it.
  assert.ok(d.update(off, sec(45)).call);
  assert.ok(d.update(on(), sec(60)).call);
  assert.equal(d.update(off, sec(75)).ended, null);
  assert.equal(d.update(off, sec(105)).ended, null);
  const end = d.update(off, sec(120));
  assert.deepEqual(end.ended, { since: sec(0), app: 'Zoom', apps: ['Zoom'], until: sec(60) });
  assert.equal(end.call, null);
});

test('short dictation is not a call; unknown samples change nothing', () => {
  const d = new CallDetector();
  d.update(on(), sec(0));
  d.update(on(), sec(15));
  assert.equal(d.update(off, sec(30)).call, null);
  assert.equal(d.update(null, sec(45)).call, null);
  d.update(on(), sec(60));
  assert.ok(d.update(on(), sec(90)).started);
  assert.ok(d.update(null, sec(300)).call, 'a call goes on while detection cannot tell');
});

test('"Not in a call" ignores the microphone until it goes off', () => {
  const d = new CallDetector();
  d.update(on(), sec(0));
  d.update(on(), sec(30));
  assert.ok(d.ignore());
  assert.equal(d.update(on(), sec(300)).call, null);
  d.update(off, sec(315));
  d.update(on(), sec(330));
  assert.ok(d.update(on(), sec(360)).started);
});

test('an app that keeps the microphone on does not hide a meeting in another app', () => {
  // Krisp all day from 0, Teams from 300 to 360 (minutes).
  const day = (d, from, to, apps, calls) => {
    for (let m = from; m < to; m += 0.25) {
      const r = d.update(apps(m).length ? on(apps(m)) : off, at(m));
      if (r.ended) calls.push(`${Math.round((r.ended.since - START) / 60000)}-${Math.round((r.ended.until - START) / 60000)} ${r.ended.app}`);
    }
  };
  const meeting = (m) => (m >= 300 && m < 360 ? ['Krisp', 'MSTeams'] : ['Krisp']);
  const d = new CallDetector();
  const calls = [];
  day(d, 0, 400, meeting, calls);
  assert.deepEqual(calls, ['0-180 Krisp', '300-360 MSTeams']);
  // The same after "Not in a call" for Krisp.
  const d2 = new CallDetector();
  const calls2 = [];
  day(d2, 0, 10, meeting, calls2);
  assert.ok(d2.ignore());
  day(d2, 10, 400, meeting, calls2);
  assert.deepEqual(calls2, ['300-360 MSTeams']);
  // A meeting going on when Krisp reaches the limit: it goes on as its own call.
  const d3 = new CallDetector();
  const calls3 = [];
  day(d3, 0, 250, (m) => (m >= 150 && m < 200 ? ['Krisp', 'MSTeams'] : ['Krisp']), calls3);
  assert.deepEqual(calls3, ['0-180 Krisp, MSTeams', '180-200 MSTeams']);
});

test('"Never count ... as a call" keeps a call that another app is in', () => {
  const d = new CallDetector();
  d.update(on(['Krisp', 'Zoom']), sec(0));
  d.update(on(['Krisp', 'Zoom']), sec(30));
  assert.equal(d.leaveOut('krisp'), true);
  assert.equal(d.call.app, 'Zoom');
  assert.ok(d.update(on(['Zoom']), sec(45)).call);
  assert.equal(d.leaveOut('Zoom'), false);
  assert.equal(d.call, null);
});

// ---- what the reminders do

function cfg(over = {}) {
  return normalize({ workHours: { enabled: false }, water: { enabled: false }, longBreak: { enabled: false }, workdayNudge: { enabled: false }, meals: [], ...over });
}

/** Tick every 30 s; `callFrom`-`callTo` is a call (min). */
function run(s, fromMin, toMin, { callFrom = Infinity, callTo = -Infinity, idle = () => 0 } = {}) {
  const events = [];
  for (let m = fromMin; m <= toMin; m += 0.5) {
    s.setCall(m >= callFrom && m < callTo ? { since: at(callFrom), app: 'Zoom' } : null, at(m));
    const r = s.tick(at(m), idle(m));
    for (const e of r.reminders) events.push({ ...e, m, mode: r.mode });
    if (m === Math.floor(callFrom) + 1 && m < callTo) assert.equal(r.mode, 'call');
  }
  return events;
}

test('reminders wait during a call; one catch-up after it says how long it was', () => {
  // Sit-stand with eyes: stand would be at 20, eyes at 20 too. Call from 10 to 50.
  const s = new Scheduler(cfg(), START);
  const ev = run(s, 0, 60, { callFrom: 10, callTo: 50, idle: (m) => (m > 10 && m < 50 ? 1800 : 0) });
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['50:stand', '58:move']);
  assert.equal(ev[0].lines[0], 'You were in a call for 40m.');
  assert.ok(!ev[1].lines[0].startsWith('You were in a call'), 'only the first reminder after the call says so');
  assert.ok(ev[0].lines.some((l) => /You've been sitting for 50m/.test(l)), JSON.stringify(ev[0].lines));
  assert.ok(ev[0].lines.some((l) => /Eyes too/.test(l)), 'the eye break is folded in, not a second pop-up');
  // Not typing in the call wasn't time away: the timers kept going, and it counts as active, sitting time.
  assert.equal(s.state.stats.away, 0);
  assert.equal(s.state.stats.calls, 1);
  assert.ok(Math.abs(s.state.stats.callMin - 40) <= 1, s.state.stats.callMin);
  assert.ok(Math.abs(s.state.stats.activeMin - 60) <= 1, s.state.stats.activeMin);
  assert.equal(s.dayRecord().calls, 1);
});

test('a short call with nothing due leaves no catch-up line behind', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 15, { callFrom: 2, callTo: 8 });
  assert.equal(s.state.stats.calls, 1);
  assert.equal(s.state.lastCall, null, 'forgotten 5 minutes after the call');
  const ev = run(s, 15.5, 21);
  assert.deepEqual(ev.map((e) => e.kind), ['stand']);
  assert.ok(!ev[0].lines[0].startsWith('You were in a call'));
});

test('a meal time that falls in a call shows when the call ends', () => {
  const s = new Scheduler(cfg({ sitStand: { enabled: false }, eyes: { enabled: false }, meals: [{ time: '09:30', label: 'Lunch' }] }), START);
  const ev = run(s, 0, 90, { callFrom: 20, callTo: 80 });
  assert.deepEqual(ev.map((e) => `${e.m}:${e.kind}`), ['80:meal']);
  assert.equal(ev[0].lines[0], 'You were in a call for 1h 00m.');
  // An hour later it's too late.
  const s2 = new Scheduler(cfg({ sitStand: { enabled: false }, eyes: { enabled: false }, meals: [{ time: '09:30', label: 'Lunch' }] }), START);
  assert.deepEqual(run(s2, 0, 140, { callFrom: 20, callTo: 80 }).map((e) => e.m), [80]);
  const s3 = new Scheduler(cfg({ sitStand: { enabled: false }, eyes: { enabled: false }, meals: [{ time: '09:30', label: 'Lunch' }] }), START);
  assert.deepEqual(run(s3, 0, 140, { callFrom: 20, callTo: 50 }).map((e) => e.m), [50]);
});

test('a false alarm cancelled from the tray never happened', () => {
  const s = new Scheduler(cfg(), START);
  run(s, 0, 5);
  s.setCall({ since: at(5) }, at(5));
  run(s, 5, 12, { callFrom: 5, callTo: 13 });
  assert.ok(s.inCall());
  assert.ok(s.cancelCall());
  assert.equal(s.inCall(), false);
  assert.equal(s.state.stats.calls, 0);
  assert.equal(s.state.stats.callMin, 0);
  assert.equal(s.state.lastCall, null);
  assert.deepEqual(run(s, 12.5, 21).map((e) => e.kind), ['stand']);
});

test('reminders wait 3 hours at most for one call (an app that keeps the microphone on)', () => {
  const s = new Scheduler(cfg({ sitStand: { enabled: false }, eyes: { enabled: true, everyMin: 20 } }), START);
  const ev = run(s, 0, 230, { callFrom: 0, callTo: 1000 });
  assert.equal(ev[0].m, 180);
  assert.equal(ev[0].kind, 'eyes');
  assert.equal(ev[0].lines[0], 'Reminders waited 3h 00m for a call, the most they wait.');
  assert.match(ev[0].lines[1], /keeping your microphone or camera on/);
  assert.deepEqual(ev.map((e) => e.m), [180, 200, 220], 'reminders as usual after that, though the microphone stays on');
  assert.equal(s.inCall(), false);
  assert.equal(s.state.stats.calls, 1);
  // Once the microphone goes off, the next call is held for again.
  s.setCall(null, at(231));
  s.setCall({ since: at(232) }, at(232));
  assert.equal(s.inCall(), true);
});

test('tray status in a call, and a call is never carried across a restart', () => {
  const s = new Scheduler(cfg(), START);
  s.setCall({ since: at(0), app: 'Teams' }, at(0));
  s.tick(at(1), 0);
  assert.deepEqual(s.status(at(1), 'call'), ['In a call since 09:00 (Teams): reminders wait']);
  const back = Scheduler.restore(cfg(), JSON.parse(JSON.stringify(s.snapshot(at(2)))), at(3));
  assert.equal(back.inCall(), false);
  assert.ok(back.state.stats.callMin > 0, 'the call time so far is kept');
});

test('calls setting, and call time in the history and reports', () => {
  assert.deepEqual(normalize(null).calls, { enabled: true, askPosture: true, water: true, ignoreApps: [] });
  assert.deepEqual(normalize({ calls: { enabled: 'yes' } }).calls, { enabled: true, askPosture: true, water: true, ignoreApps: [] });
  assert.deepEqual(normalize({ calls: { enabled: false } }).calls, { enabled: false, askPosture: true, water: true, ignoreApps: [] });
  let days = addDay([], { date: '2026-12-01', activeMin: 300, callMin: 90, calls: 3 });
  days = addDay(days, { date: '2026-12-01', activeMin: 60, callMin: 30, calls: 1 });
  days = addDay(days, { date: '2026-12-02', activeMin: 20, callMin: 45, calls: 1 }); // never more than active in a row
  const r = report(days, 'week', 0, new Date(2026, 11, 2, 18));
  assert.deepEqual([r.totals.callMin, r.totals.calls], [165, 5]);
  assert.deepEqual(r.rows.filter((d) => d.calls).map((d) => [d.date, d.callMin, d.calls]), [
    ['2026-12-01', 120, 4],
    ['2026-12-02', 20, 1],
  ]);
});
