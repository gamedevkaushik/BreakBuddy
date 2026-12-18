'use strict';

/*
 * Asks the system whether any app is using a microphone or a camera, for call detection (calls.js).
 * Never opens either device, and never reads audio or video.
 * - Windows: the privacy log in the registry (`reg query`, built in), microphone and webcam.
 * - Linux: PulseAudio / PipeWire recording streams (`pactl`), and /dev/video* open in any process.
 * - macOS: the small mic-in-use helper shipped with the app (native/mac/mic-in-use.c).
 * check() resolves to { inUse, mic, camera, apps } or null when it can't tell; it never rejects.
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { parseWindowsConsent, parsePactl, parseMacHelper, videoDeviceOpen, combine } = require('./calls');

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

/** Where the macOS helper is: in the app's Resources when packaged, native/bin/ when run from source. */
function macHelperPath(app) {
  if (app && app.isPackaged) return path.join(process.resourcesPath, 'mic-in-use');
  return path.join(__dirname, '..', 'native', 'bin', 'mic-in-use');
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

function createProbe(app, platform = process.platform) {
  if (platform === 'win32') {
    return {
      name: 'Windows privacy settings (microphone and camera use)',
      async check() {
        const [mic, cam] = await Promise.all([run('reg', ['query', `${CONSENT}\\microphone`, '/s']), run('reg', ['query', `${CONSENT}\\webcam`, '/s'])]);
        return combine(mic === null ? null : parseWindowsConsent(mic), cam === null ? null : parseWindowsConsent(cam));
      },
    };
  }
  if (platform === 'darwin') {
    const helper = macHelperPath(app);
    return {
      name: 'macOS audio and video devices',
      async check() {
        if (!fs.existsSync(helper)) return null;
        return parseMacHelper(await run(helper, []));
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
      return combine(mic, cam);
    },
  };
}

module.exports = { createProbe, macHelperPath };
