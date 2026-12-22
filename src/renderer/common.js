'use strict';

/* Shared by the Settings and welcome windows (a plain script loaded before theirs), and by test/common.test.js. */

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function getPath(obj, p) {
  return p.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}
function setPath(obj, p, v) {
  const keys = p.split('.');
  const last = keys.pop();
  const target = keys.reduce((o, k) => o[k], obj);
  target[last] = v;
}

function toMin(hm) {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}
function duration(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

/** What the start and end time add up to. */
function describeShift({ start, end }) {
  const s = toMin(start);
  const e = toMin(end);
  let len = e - s;
  if (len <= 0) len += 24 * 60;
  return s === e
    ? 'Start and end are the same: reminders run all day on the chosen days.'
    : `${duration(len)} session${e <= s ? ', ending after midnight' : ''}.`;
}

const PACE_NOTE = { gentle: 'Fewer interruptions. ', balanced: 'The default. ', frequent: 'Shorter, more often. ', custom: '' };

/**
 * "Sit 45 min, stand 15, move 3. Long break every 3 h, water every 75 min.": only what this setup uses and is on.
 * time: gives the minutes of a path such as 'sitStand.sitMin'.
 */
function describeTimes(settings, time) {
  const { setup } = settings;
  const parts = [];
  let cycle = '';
  if (settings.sitStand.enabled && setup === 'sitStand') {
    cycle = `Sit ${time('sitStand.sitMin')} min, stand ${time('sitStand.standMin')}, move ${time('sitStand.moveMin')}. `;
  } else if (settings.sitStand.enabled) {
    const [brk, work] = setup === 'standOnly' ? ['Rest', 'standing'] : ['Move', 'sitting'];
    cycle = `${brk} ${time(`cycles.${setup}.breakMin`)} min after every ${time(`cycles.${setup}.workMin`)} min of ${work}. `;
  }
  if (settings.eyes.enabled && !(settings.sitStand.enabled && settings.eyes.combine)) parts.push(`eyes every ${duration(time('eyes.everyMin'))}`);
  if (settings.longBreak.enabled) parts.push(`long break every ${duration(time('longBreak.everyMin'))}`);
  if (settings.water.enabled) parts.push(`water every ${duration(time('water.everyMin'))}`);
  const others = parts.join(', ');
  return cycle + (others && `${others[0].toUpperCase()}${others.slice(1)}.`);
}

/** Fill `box` with a button per weekday. onChange gets the days that are on, sorted. */
function dayButtons(box, days, onChange) {
  const on = new Set(days);
  box.replaceChildren(
    ...DAY_ORDER.map((d) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'day';
      b.textContent = DAY_NAMES[d];
      b.setAttribute('aria-pressed', String(on.has(d)));
      b.addEventListener('click', () => {
        if (on.has(d)) on.delete(d);
        else on.add(d);
        b.setAttribute('aria-pressed', String(on.has(d)));
        onChange([...on].sort());
      });
      return b;
    }),
  );
}

const PLACE_NAMES = { all: 'Every place', sitStand: 'Sit-stand desk', sitOnly: 'Sitting desk', standOnly: 'Standing desk', home: 'Sofa or chair' };

/** The shortcut someone is pressing, as saved ('Control+Alt+P'), or null while it isn't one: only modifiers, or a letter they'd type. */
function keysOf(e, platform) {
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && (platform === 'darwin' ? 'Command' : 'Super')].filter(Boolean);
  // By the key's place when the letter isn't plain: Option+P types a symbol on a Mac.
  const key = /^[a-z0-9]$/i.test(e.key) ? e.key.toUpperCase() : e.code.replace(/^(Key|Digit|Arrow)/, '');
  if (!/^([A-Z0-9]|F([1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete)$/.test(key)) return null;
  if (!mods.some((m) => m !== 'Shift') && !/^F\d/.test(key)) return null;
  return [...mods, key].join('+');
}

/** How a shortcut is written on this system: ⌃⌥P on a Mac, Alt+Shift+P elsewhere. */
function showKeys(keys, platform) {
  const mac = platform === 'darwin';
  const names = mac ? { Control: '⌃', Alt: '⌥', Shift: '⇧', Command: '⌘' } : { Control: 'Ctrl', Super: 'Win' };
  return keys.split('+').map((k) => names[k] || k).join(mac ? '' : '+');
}

if (typeof module !== 'undefined') module.exports = { describeShift, describeTimes, duration, PACE_NOTE, PLACE_NAMES, keysOf, showKeys };
