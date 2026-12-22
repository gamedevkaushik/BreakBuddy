'use strict';

/*
 * Keyboard shortcuts that work in every app, pure (no Electron), tested in test/shortcuts.test.js. Off by default: a
 * shortcut taken by BreakBuddy no longer reaches the app you're in. main.js registers them (globalShortcut).
 *
 * pause: pause for 30 minutes, or resume. done / snooze: press that button on the reminder on screen, if it has one.
 */

const ACTIONS = ['pause', 'done', 'snooze'];
const MODIFIERS = ['Control', 'Alt', 'Shift', 'Command', 'Super'];
const KEY = /^([A-Z0-9]|F([1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete)$/;

/** Control+Option on a Mac. Elsewhere not Ctrl+Alt, which is AltGr: it types letters on many keyboards. */
function defaultKeys(platform = process.platform) {
  const mod = platform === 'darwin' ? 'Control+Alt' : 'Alt+Shift';
  return { pause: `${mod}+P`, done: `${mod}+D`, snooze: `${mod}+S` };
}

/** 'Control+Alt+P': one key with modifiers, of which Shift alone isn't enough (it would take a letter you type). F keys can stand alone. */
function validKeys(s) {
  if (typeof s !== 'string') return false;
  const parts = s.split('+');
  const key = parts.pop();
  if (!KEY.test(key) || !parts.every((m) => MODIFIERS.includes(m)) || new Set(parts).size !== parts.length) return false;
  return parts.some((m) => m !== 'Shift') || /^F\d/.test(key);
}

module.exports = { ACTIONS, defaultKeys, validKeys };
