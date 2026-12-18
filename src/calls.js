'use strict';

/*
 * Call and meeting detection, pure (no Electron, no child processes): read what the system reports
 * about microphone and camera use, and decide when a call starts and ends. callProbe.js runs the
 * system commands.
 *
 * A call is a microphone or camera in use by any app (Zoom, Teams, Slack, Discord, Meet in a browser,
 * ...). Muting usually keeps the microphone open (checked with a meeting in a browser: muted, camera
 * on or off, still "in use"), and the camera covers a call with the microphone really off. Listening
 * only, with neither, can't be seen: the tray has "I'm in a meeting" for that.
 * BreakBuddy never opens the microphone or camera, hears or sees anything: it only asks whether some
 * app is using them.
 */

/** Mic or camera in use this long before it counts as a call (short dictation or a voice note doesn't). */
const START_SEC = 30;
/** Both off this long before a call ends (a call app briefly releasing the mic doesn't split the call). */
const END_SEC = 60;

/** Windows' privacy log entries for apps that aren't calls (recorders, the camera app). */
const WINDOWS_IGNORE = /^(breakbuddy|soundrecorder|voicerecorder|windowssoundrecorder|windowscamera)$/i;
/** Linux recording streams that are level meters and audio plumbing, not calls. */
const LINUX_IGNORE = /pavucontrol|volume control|pulseaudio volume|gnome-control-center|gnome settings|cinnamon-settings|plasma-pa|kmix|pipewire|wireplumber|easyeffects|speech-dispatcher|breakbuddy/i;

/** A readable app name from a Windows ConsentStore key: a path with # for \, or a package family name. */
function windowsAppName(key) {
  const last = key.split('\\').pop();
  if (last.includes('#')) return last.split('#').pop().replace(/\.exe$/i, '');
  return last.split('_')[0].replace(/^Microsoft\.?/i, '') || last;
}

/**
 * `reg query HKCU\...\CapabilityAccessManager\ConsentStore\microphone /s` (or ...\webcam): every
 * app that used the device has a key with LastUsedTimeStart and LastUsedTimeStop; a stop time of 0
 * means in use now. Returns { inUse, apps } (apps: names of the apps using it).
 */
function parseWindowsConsent(output) {
  const apps = [];
  let key = null;
  let start = null;
  let stop = null;
  const flush = () => {
    if (key && start && start !== '0x0' && stop === '0x0') {
      const name = windowsAppName(key);
      if (!WINDOWS_IGNORE.test(name) && !apps.includes(name)) apps.push(name);
    }
  };
  for (const raw of String(output || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (/^HKEY_/i.test(line)) {
      flush();
      key = line;
      start = null;
      stop = null;
      continue;
    }
    const m = /^(LastUsedTimeStart|LastUsedTimeStop)\s+REG_QWORD\s+(0x[0-9a-f]+)$/i.exec(line);
    if (m) {
      if (m[1] === 'LastUsedTimeStart') start = m[2].toLowerCase();
      else stop = m[2].toLowerCase();
    }
  }
  flush();
  return { inUse: apps.length > 0, apps };
}

/**
 * `pactl list source-outputs` (PulseAudio, or PipeWire's PulseAudio layer, with LANG=C): one block
 * per app recording from an input. `sourcesShort` (`pactl list sources short`) names the inputs:
 * recordings of a ".monitor" source capture the computer's own sound (a screen recorder), not a
 * microphone, so they don't count. Returns { inUse, apps }.
 */
function parsePactl(output, sourcesShort = '') {
  const monitors = new Set(
    String(sourcesShort || '')
      .split(/\r?\n/)
      .map((l) => l.split('\t'))
      .filter((f) => f.length > 1 && /\.monitor$/.test(f[1]))
      .map((f) => f[0].trim()),
  );
  const apps = [];
  const blocks = String(output || '').split(/^Source Output #\d+/m).slice(1);
  for (const b of blocks) {
    const source = /^\s*Source: (\d+)/m.exec(b);
    if (source && monitors.has(source[1])) continue;
    const name = /application\.name = "([^"]*)"/.exec(b);
    const binary = /application\.process\.binary = "([^"]*)"/.exec(b);
    const label = (name && name[1]) || (binary && binary[1]) || 'Unknown app';
    if (LINUX_IGNORE.test(label) || (binary && LINUX_IGNORE.test(binary[1]))) continue;
    if (!apps.includes(label)) apps.push(label);
  }
  return { inUse: apps.length > 0, apps };
}

/** The macOS helper prints "mic=1 camera=0"; it can't tell which app (unnamed). */
function parseMacHelper(output) {
  const m = /^mic=([01]) camera=([01])$/.exec(String(output || '').trim());
  if (!m) return null;
  const inUse = m[1] === '1' || m[2] === '1';
  return { inUse, mic: m[1] === '1', camera: m[2] === '1', apps: [], unnamed: inUse };
}

/** Linux camera: an open /dev/video* among the targets of the processes' file descriptors (/proc/<pid>/fd). */
function videoDeviceOpen(fdTargets) {
  return fdTargets.some((t) => /^\/dev\/video\d+$/.test(t));
}

/**
 * Microphone and camera samples combined: either one in use is a call. null parts are unknown.
 * unnamed: a device is in use by an app the system didn't name (so it can't be ignored by name).
 */
function combine(mic, camera) {
  if (!mic && !camera) return null;
  const apps = [...new Set([...((mic && mic.apps) || []), ...((camera && camera.apps) || [])])];
  const unnamed = [mic, camera].some((d) => d && d.inUse && !(d.apps && d.apps.length));
  return {
    inUse: Boolean((mic && mic.inUse) || (camera && camera.inUse)),
    mic: Boolean(mic && mic.inUse),
    camera: Boolean(camera && camera.inUse),
    apps,
    unnamed,
  };
}

/** Leave out the apps the user said never to count as a call ("Never count ... as a call"). */
function withoutIgnored(sample, ignoreApps) {
  if (!sample || !ignoreApps || !ignoreApps.length) return sample;
  const ignored = new Set(ignoreApps.map((a) => a.toLowerCase()));
  const apps = (sample.apps || []).filter((a) => !ignored.has(a.toLowerCase()));
  return { ...sample, apps, inUse: apps.length > 0 || Boolean(sample.unnamed) };
}

/**
 * Turns samples of "is the microphone in use?" into calls. A call starts once the mic has been in use
 * for START_SEC (it counts from the first sample in use) and ends once it has been off for END_SEC
 * (it ends at the last sample in use). "Not in a call" ignores the current one until the mic goes off.
 */
class CallDetector {
  constructor({ startSec = START_SEC, endSec = END_SEC } = {}) {
    this.startSec = startSec;
    this.endSec = endSec;
    this.reset();
  }

  reset() {
    this.onSince = null; // first sample of the current run of "in use"
    this.lastOn = null;
    this.call = null; // { since, app }
    this.ignoring = false;
  }

  /**
   * sample: { inUse, apps } or null (unknown: detection not available, or the check failed).
   * Returns { call, started, ended }: the call now (or null), and the call that just started or ended.
   */
  update(sample, now = new Date()) {
    let started = null;
    let ended = null;
    if (!sample) {
      // Can't tell: a call in progress goes on until the mic is seen off (or detection is switched off).
      return { call: this.call, started, ended };
    }
    if (sample.inUse) {
      if (!this.onSince) this.onSince = now;
      this.lastOn = now;
      const apps = sample.apps && sample.apps.length ? [...sample.apps] : [];
      if (this.call) {
        for (const a of apps) if (!this.call.apps.includes(a)) this.call.apps.push(a);
        this.call.app = this.call.apps.length ? this.call.apps.join(', ') : null;
      } else if (!this.ignoring && (now - this.onSince) / 1000 >= this.startSec) {
        this.call = { since: this.onSince, app: apps.length ? apps.join(', ') : null, apps };
        started = this.call;
      }
    } else {
      this.onSince = null;
      this.ignoring = false;
      if (this.call && (!this.lastOn || (now - this.lastOn) / 1000 >= this.endSec)) {
        ended = { ...this.call, until: this.lastOn || now };
        this.call = null;
      }
    }
    return { call: this.call, started, ended };
  }

  /** "Not in a call": drop the current call (a false alarm) and ignore the mic until it goes off. */
  ignore() {
    const had = this.call;
    this.call = null;
    this.ignoring = true;
    return had;
  }
}

module.exports = {
  START_SEC,
  END_SEC,
  parseWindowsConsent,
  parsePactl,
  parseMacHelper,
  videoDeviceOpen,
  combine,
  withoutIgnored,
  windowsAppName,
  CallDetector,
};
