'use strict';

/*
 * Asks the system whether any app is using a microphone or a camera, for call detection (calls.js).
 * Never opens either device, and never reads audio or video.
 * - Windows: the small call-probe helper shipped with the app (native/win/CallProbe.cs), which asks the audio
 *   system and the camera service. Where it can't answer, the privacy log in the registry (`reg query`): that is
 *   only a fallback, because Windows 11 stopped keeping it up to date in autumn 2026 (every call went unnoticed).
 * - Linux: PulseAudio / PipeWire recording streams (`pactl`), and /dev/video* open in any process.
 * - macOS: the small mic-in-use helper shipped with the app (native/mac/mic-in-use.c).
 * check() resolves to { inUse, mic, camera, apps, detail } or null when it can't tell; it never rejects.
 * detail: what is in use, in words, for Settings. unreliable: only the outdated privacy log answered.
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { parseWindowsConsent, parseWindowsHelper, parsePactl, parseMacHelper, videoDeviceOpen, combine, describeUse } = require('./calls');

const CONSENT = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore';

function run(cmd, args, env) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: 5000, windowsHide: true, maxBuffer: 2 * 1024 * 1024, env: env ? { ...process.env, ...env } : process.env },
      (err, stdout) => resolve(err ? null : stdout),
    );
  });
}

/** Where a helper is: in the app's resources when packaged, native/bin/ when run from source. */
function helperPath(app, file) {
  if (app && app.isPackaged) return path.join(process.resourcesPath, file);
  return path.join(__dirname, '..', 'native', 'bin', file);
}

/** Both devices as one answer, with the words for Settings. */
function answer(mic, camera) {
  const both = combine(mic, camera);
  return both && { ...both, detail: describeUse(mic, camera) };
}

/** Windows: the helper's answer, and the privacy log only for a device it couldn't answer for. */
async function checkWindows(helper, exec) {
  const asked = parseWindowsHelper(await exec(helper, [])) || { mic: null, camera: null };
  const log = async (device) => {
    const out = await exec('reg', ['query', `${CONSENT}\\${device}`, '/s']);
    return out === null ? null : parseWindowsConsent(out);
  };
  const [mic, camera] = await Promise.all([asked.mic || log('microphone'), asked.camera || log('webcam')]);
  const both = answer(mic, camera);
  return both && !asked.mic ? { ...both, unreliable: true } : both;
}

/** Linux: is a /dev/video* device open in any of this user's processes? null if /proc can't be read. */
async function linuxCameraInUse() {
  let pids;
  try {
    pids = (await fs.promises.readdir('/proc')).filter((p) => /^\d+$/.test(p));
  } catch {
    return null;
  }
  for (const pid of pids) {
    let fds;
    try {
      fds = await fs.promises.readdir(`/proc/${pid}/fd`);
    } catch {
      continue; // another user's process, or gone
    }
    const targets = [];
    for (const fd of fds) {
      try {
        targets.push(await fs.promises.readlink(`/proc/${pid}/fd/${fd}`));
      } catch {
        /* closed meanwhile */
      }
    }
    if (videoDeviceOpen(targets)) return { inUse: true, apps: [] };
  }
  return { inUse: false, apps: [] };
}

function createProbe(app, platform = process.platform, exec = run) {
  if (platform === 'win32') {
    const helper = helperPath(app, 'call-probe.exe');
    return { name: 'Windows audio and camera services', check: () => checkWindows(helper, exec) };
  }
  if (platform === 'darwin') {
    const helper = helperPath(app, 'mic-in-use');
    return {
      name: 'macOS audio and video devices',
      async check() {
        if (!fs.existsSync(helper)) return null;
        const s = parseMacHelper(await run(helper, []));
        return s && { ...s, detail: describeUse({ inUse: s.mic }, { inUse: s.camera }) };
      },
    };
  }
  return {
    name: 'PulseAudio / PipeWire (pactl) and video devices',
    async check() {
      const C = { LANG: 'C', LC_ALL: 'C' };
      const [out, sources] = await Promise.all([run('pactl', ['list', 'source-outputs'], C), run('pactl', ['list', 'sources', 'short'], C)]);
      const mic = out === null ? null : parsePactl(out, sources);
      // The camera only matters when the microphone isn't already in use.
      const cam = mic && mic.inUse ? null : await linuxCameraInUse();
      return answer(mic, cam);
    },
  };
}

module.exports = { createProbe };
