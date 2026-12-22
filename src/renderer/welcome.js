'use strict';

/*
 * First run: three questions (each saved with Next, so closing the window keeps the answers so far), then where to
 * find the tray icon and a sample reminder. Skip leaves the rest at the defaults.
 */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const STEPS = ['setup', 'hours', 'pace', 'done'];
const WHERE = {
  darwin: 'Look for this icon in the menu bar, at the top right of your screen. Click it to see what comes next, pause, or open Settings.',
  win32:
    'Look for this icon next to the clock, at the bottom right of your screen. Click it to see what comes next, pause, or open Settings. ' +
    'Not there? Click the ^ arrow, then drag the icon out to keep it in view.',
  linux: 'Look for this icon in your system tray. Click it to see what comes next, pause, or open Settings. On GNOME, tray icons need the AppIndicator extension.',
};

let settings = null;
let paces = null;
let hours = null; // working hours as shown, saved with Next
let step = 0;

const checked = (name) => $(`input[name="${name}"]:checked`);
const placesTicked = () => $$('input[name="place"]:checked').map((el) => el.value);

/** Change the settings as they are now: Settings or the tray may have changed them while this window is open. */
async function save(change) {
  const { settings: now } = await window.bb.getSettings();
  settings = await window.bb.saveSettings((await change(now)) || now);
}

const SAVE = {
  setup: () => save((s) => void Object.assign(s, { places: placesTicked(), setup: checked('setup').value })),
  hours: () => save((s) => void (s.workHours = hours)),
  pace: () => save((s) => window.bb.applyPace(s, checked('pace').value)),
};

/** With more than one place ticked, ask where they are now. */
function renderPlaces() {
  const places = placesTicked();
  for (const el of $$('input[name="setup"]')) {
    el.closest('label').hidden = !places.includes(el.value);
    if (!places.includes(el.value)) el.checked = false;
  }
  if (places.length && !checked('setup')) $(`input[name="setup"][value="${places[0]}"]`).checked = true;
  $('#now').hidden = places.length < 2;
  renderNext();
}

/** Next waits for an answer to the question. */
function renderNext() {
  const missing = { setup: () => !placesTicked().length, hours: () => hours.enabled && !hours.days.length }[STEPS[step]];
  $('#next').disabled = Boolean(missing && missing());
}

function renderHours() {
  const noDays = hours.enabled && !hours.days.length;
  $('#hours').classList.toggle('off', !hours.enabled);
  $('#anytime').checked = !hours.enabled;
  $('#hoursHint').textContent = !hours.enabled ? '' : noDays ? 'Choose at least one day.' : describeShift(hours);
  renderNext();
}

function show(n) {
  step = n;
  const name = STEPS[n];
  for (const s of $$('[data-step]')) s.hidden = s.dataset.step !== name;
  const last = name === 'done';
  $('#progress').textContent = last ? 'You can change everything later in Settings.' : `Question ${n + 1} of ${STEPS.length - 1}. You can change everything later in Settings.`;
  $('#back').hidden = n === 0;
  $('#skip').hidden = last;
  $('#all').hidden = !last;
  $('#next').textContent = last ? 'Done' : 'Next';
  if (name === 'pace') for (const el of $$('[data-pace]')) el.textContent = PACE_NOTE[el.dataset.pace] + describeTimes(settings, (p) => paces[el.dataset.pace][p]);
  renderHours();
  window.scrollTo(0, 0);
  (checked(name === 'setup' ? 'place' : name) || $(`[data-step="${name}"] h2`)).focus();
}

function wire() {
  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = STEPS[step];
    if (name === 'done') {
      window.close();
      return;
    }
    if ($('#next').disabled) return;
    $('#next').disabled = true; // a second click waits for the first
    try {
      await SAVE[name]();
    } finally {
      renderNext();
    }
    show(step + 1);
  });
  for (const el of $$('input[name="place"]')) el.addEventListener('change', renderPlaces);
  $('#back').addEventListener('click', () => show(step - 1));
  $('#skip').addEventListener('click', () => show(STEPS.length - 1));
  $('#all').addEventListener('click', async () => {
    await window.bb.openSettings();
    window.close();
  });
  $('#anytime').addEventListener('change', (e) => {
    hours.enabled = !e.target.checked;
    renderHours();
  });
  for (const key of ['start', 'end']) {
    $(`#${key}`).addEventListener('change', (e) => {
      if (e.target.value) hours[key] = e.target.value;
      else e.target.value = hours[key]; // cleared: keep the last time
      renderHours();
    });
  }
  $('#try').addEventListener('click', async () => {
    await window.bb.testReminder(settings.setup === 'sitStand' ? 'stand' : 'move');
    $('#tryHint').textContent = "It's in the bottom right corner of your screen. Click Done there to close it.";
  });
}

(async function init() {
  const data = await window.bb.getSettings();
  settings = data.settings;
  paces = data.paces;
  hours = { ...settings.workHours };
  const pace = await window.bb.paceOf(settings);
  ($(`input[name="pace"][value="${pace}"]`) || $('input[name="pace"][value="balanced"]')).checked = true;
  $('#start').value = hours.start;
  $('#end').value = hours.end;
  dayButtons($('#days'), hours.days, (days) => {
    hours.days = days;
    renderHours();
  });
  $('#where').textContent = WHERE[data.platform] || WHERE.linux;
  const mac = data.platform === 'darwin';
  $('#trayIcon').src = `../../assets/${mac ? 'trayTemplate' : 'tray'}@2x.png`;
  $('#trayIcon').classList.toggle('template', mac);
  wire();
  show(0);
})();
