'use strict';

/*
 * Builds the call-detection helper for this system into native/bin/: on macOS native/mac/mic-in-use.c (a
 * universal binary, with clang), on Windows native/win/CallProbe.cs (runs on any processor, with the C# compiler
 * that is part of Windows). Runs before `npm start` and, as electron-builder's beforePack hook, before every Mac
 * and Windows build. Does nothing on Linux, which uses built-in commands.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'native', 'bin');

const HELPERS = {
  darwin: {
    src: path.join(ROOT, 'native', 'mac', 'mic-in-use.c'),
    out: path.join(BIN, 'mic-in-use'),
    build: (src, out) => ['clang', ['-O2', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0', '-framework', 'CoreAudio', '-framework', 'CoreMediaIO', '-o', out, src]],
    help: 'Install the Xcode command line tools: xcode-select --install',
  },
  win32: {
    src: path.join(ROOT, 'native', 'win', 'CallProbe.cs'),
    out: path.join(BIN, 'call-probe.exe'),
    build: (src, out) => [
      path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      ['/nologo', '/optimize+', '/platform:anycpu', '/target:exe', `/out:${out}`, src],
    ],
    help: 'It needs .NET Framework 4, which is part of Windows 10 and 11.',
  },
};

function buildHelper(platform = process.platform) {
  const h = HELPERS[platform];
  if (!h) return true;
  if (platform !== process.platform) return false;
  if (fs.existsSync(h.out) && fs.statSync(h.out).mtimeMs >= fs.statSync(h.src).mtimeMs) return true;
  fs.mkdirSync(BIN, { recursive: true });
  try {
    const [cmd, args] = h.build(h.src, h.out);
    execFileSync(cmd, args, { stdio: 'inherit' });
  } catch (err) {
    console.warn(`Could not build the call-detection helper (${err.message}). ${h.help}`);
    return false;
  }
  return true;
}

// electron-builder beforePack hook: a Mac or Windows build must include its helper.
module.exports = async function beforePack(context) {
  const platform = context && context.electronPlatformName;
  if (platform && !buildHelper(platform)) throw new Error(`The ${platform} call-detection helper could not be built (it has to be built on that system).`);
};

if (require.main === module) buildHelper();
