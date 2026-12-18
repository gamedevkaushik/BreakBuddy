'use strict';

/*
 * Builds the macOS call-detection helper (native/mac/mic-in-use.c) as a universal binary in
 * native/bin/. Runs before `npm start` and, as electron-builder's beforePack hook, before every
 * Mac build. Does nothing on other systems: Windows and Linux use built-in commands.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'native', 'mac', 'mic-in-use.c');
const OUT = path.join(ROOT, 'native', 'bin', 'mic-in-use');

function buildMacHelper() {
  if (process.platform !== 'darwin') return false;
  if (fs.existsSync(OUT) && fs.statSync(OUT).mtimeMs >= fs.statSync(SRC).mtimeMs) return true;
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  try {
    execFileSync('clang', ['-O2', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0', '-framework', 'CoreAudio', '-framework', 'CoreMediaIO', '-o', OUT, SRC], {
      stdio: 'inherit',
    });
  } catch (err) {
    console.warn(`Could not build the call-detection helper (${err.message}). Install the Xcode command line tools: xcode-select --install`);
    return false;
  }
  return true;
}

// electron-builder beforePack hook: a Mac build must include the helper.
module.exports = async function beforePack(context) {
  const platform = context && context.electronPlatformName;
  if (platform === 'darwin' || platform === 'mas') {
    if (!buildMacHelper()) throw new Error('The macOS call-detection helper failed to build.');
  }
};

if (require.main === module) buildMacHelper();
