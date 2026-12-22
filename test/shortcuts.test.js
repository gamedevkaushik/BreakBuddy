'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ACTIONS, defaultKeys, validKeys } = require('../src/shortcuts');
const { keysOf, showKeys } = require('../src/renderer/common');
const { normalize } = require('../src/settings');

const press = (code, mods = {}, key = code.replace(/^(Key|Digit)/, '')) => ({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('off by default, with keys that are valid on every system', () => {
  assert.equal(normalize(null).shortcuts.enabled, false);
  for (const p of ['darwin', 'win32', 'linux']) {
    const keys = defaultKeys(p);
    assert.deepEqual(Object.keys(keys), ACTIONS);
    assert.ok(Object.values(keys).every(validKeys));
    // Ctrl+Alt is AltGr on Windows and Linux: it types letters such as ś.
    if (p !== 'darwin') assert.ok(Object.values(keys).every((k) => !/Control\+Alt/.test(k)));
  }
});

test('a key needs more than Shift, or it would take a letter you type', () => {
  for (const k of ['Control+Alt+P', 'Command+Shift+5', 'F13', 'Shift+F5', 'Super+Space', 'Alt+Up']) assert.ok(validKeys(k), k);
  for (const k of ['P', 'Shift+P', 'Control', 'Control+', '', 'Control+Control+P', 'Control+?', 'Hyper+P', 'Control+F25', null, 7]) assert.ok(!validKeys(k), String(k));
});

test('settings keep valid keys and none; junk goes back to the default', () => {
  const n = normalize({ shortcuts: { enabled: true, pause: 'Control+Alt+F9', done: '', snooze: 'rm -rf' } }).shortcuts;
  assert.deepEqual(n, { enabled: true, pause: 'Control+Alt+F9', done: '', snooze: defaultKeys().snooze });
});

test('what you press becomes the shortcut', () => {
  assert.equal(keysOf(press('KeyP', { ctrlKey: true, altKey: true }, 'π'), 'darwin'), 'Control+Alt+P'); // Option+P types a symbol
  assert.equal(keysOf(press('KeyQ', { ctrlKey: true }, 'a'), 'win32'), 'Control+A'); // a French keyboard
  assert.equal(keysOf(press('Digit5', { metaKey: true, shiftKey: true }, '%'), 'darwin'), 'Shift+Command+5');
  assert.equal(keysOf(press('ArrowUp', { metaKey: true }), 'win32'), 'Super+Up');
  assert.equal(keysOf(press('F9'), 'linux'), 'F9');
  for (const e of [press('KeyP'), press('KeyP', { shiftKey: true }), press('ControlLeft', { ctrlKey: true }, 'Control'), press('Slash', { ctrlKey: true }, '/')]) assert.equal(keysOf(e, 'linux'), null);
  for (const e of [press('KeyP', { altKey: true }), press('PageDown', { ctrlKey: true }), press('F24')]) assert.ok(validKeys(keysOf(e, 'win32')));
});

test('shortcuts are written the way the system writes them', () => {
  assert.equal(showKeys('Control+Alt+P', 'darwin'), '⌃⌥P');
  assert.equal(showKeys('Control+Super+P', 'win32'), 'Ctrl+Win+P');
  assert.equal(showKeys('', 'linux'), '');
});
