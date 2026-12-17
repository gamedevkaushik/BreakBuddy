'use strict';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

let settings = null;
let defaults = null;
let saveTimer = null;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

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

function render() {
  for (const el of $$('[data-path]')) {
    const v = getPath(settings, el.dataset.path);
    if (el.type === 'checkbox') el.checked = Boolean(v);
    else if (el.type === 'radio') el.checked = el.value === v;
    else el.value = v;
  }
  renderDays();
  renderMeals();
  renderHints();
}

function renderHints() {
  for (const el of $$('[data-dep]')) el.classList.toggle('off', !getPath(settings, el.dataset.dep));

  const wh = settings.workHours;
  const s = toMin(wh.start);
  const e = toMin(wh.end);
  let len = e - s;
  if (len <= 0) len += 24 * 60;
  $('#shiftHint').textContent =
    s === e
      ? 'Start and end are the same: reminders run all day on the chosen days.'
      : `${duration(len)} session${e <= s ? ', ending after midnight' : ''}.`;

  for (const el of $$('[data-setup]')) el.hidden = el.dataset.setup !== settings.setup;
  // "Try one": only the sit-stand desk has a stand reminder; a standing desk rests instead of moving.
  $('[data-test="stand"]').hidden = settings.setup !== 'sitStand';
  $('[data-test="move"]').textContent = settings.setup === 'standOnly' ? 'Rest' : 'Move';

  const fs = settings.fullScreen;
  $('#earlyExits').classList.toggle('off', fs.mode === 'lock');
  $('#fsHint').textContent =
    fs.mode === 'lock'
      ? 'Locked breaks show only the timer and what to do; Done appears when the timer ends.'
      : !fs.showDone && !fs.showSnooze
        ? 'No early exits: you wait for the timer, then press Done.'
        : '';

  const ss = settings.sitStand;
  const cyc = ss.sitMin + ss.standMin + ss.moveMin;
  $('#cycleHint').textContent = `One cycle is ${cyc} min: about ${Math.round((ss.standMin / cyc) * 100)}% of your time standing.`;
}

function renderDays() {
  const box = $('#days');
  box.replaceChildren(
    ...DAY_ORDER.map((d) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'day';
      b.textContent = DAY_NAMES[d];
      b.setAttribute('aria-pressed', String(settings.workHours.days.includes(d)));
      b.addEventListener('click', () => {
        const set = new Set(settings.workHours.days);
        if (set.has(d)) set.delete(d);
        else set.add(d);
        settings.workHours.days = [...set].sort();
        renderDays();
        queueSave();
      });
      return b;
    }),
  );
}

function renderMeals() {
  const box = $('#meals');
  box.replaceChildren(
    ...settings.meals.map((meal, i) => {
      const row = document.createElement('div');
      row.className = 'meal';
      const label = document.createElement('input');
      label.type = 'text';
      label.value = meal.label;
      label.maxLength = 40;
      label.setAttribute('aria-label', 'Meal name');
      label.addEventListener('input', () => {
        settings.meals[i].label = label.value || 'Meal';
        queueSave();
      });
      const time = document.createElement('input');
      time.type = 'time';
      time.value = meal.time;
      time.setAttribute('aria-label', 'Meal time');
      time.addEventListener('change', () => {
        if (time.value) {
          settings.meals[i].time = time.value;
          queueSave();
        }
      });
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ghost remove';
      rm.textContent = 'Remove';
      rm.addEventListener('click', () => {
        settings.meals.splice(i, 1);
        renderMeals();
        queueSave();
      });
      row.append(label, time, rm);
      return row;
    }),
  );
  $('#addMeal').disabled = settings.meals.length >= 8;
}

// ---------------------------------------------------------------- tabs

const TAB_KEY = 'bb.settingsTab';

function showTab(name, focus = false) {
  const tabs = $$('[role="tab"]');
  const tab = tabs.find((t) => t.dataset.tab === name) || tabs[0];
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(`#panel-${t.dataset.tab}`).hidden = !on;
  }
  if (focus) tab.focus();
  window.scrollTo(0, 0);
  try {
    localStorage.setItem(TAB_KEY, tab.dataset.tab);
  } catch {
    /* storage unavailable */
  }
}

function wireTabs() {
  const tabs = $$('[role="tab"]');
  for (const t of tabs) {
    t.addEventListener('click', () => showTab(t.dataset.tab));
    // Arrow keys move between tabs, as in native tab bars.
    t.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(t);
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      showTab(tabs[(next + tabs.length) % tabs.length].dataset.tab, true);
    });
  }
}

// ------------------------------------------------------------- history

function renderHistory(info) {
  const el = $('#historyStatus');
  if (!info || !info.days) el.textContent = 'No past days saved yet.';
  else el.textContent = `${info.days} ${info.days === 1 ? 'day' : 'days'} saved, since ${new Date(`${info.since}T12:00`).toLocaleDateString()}.`;
}

// ------------------------------------------------------------- updates

function renderUpdate(u) {
  const status = $('#updateStatus');
  const get = $('#getUpdate');
  $('#checkNow').disabled = u.state === 'checking';
  get.hidden = u.state !== 'available';
  status.className = 'status';
  status.title = u.checkedAt ? `Last checked ${new Date(u.checkedAt).toLocaleString()}` : '';
  if (u.state === 'checking') status.textContent = 'Checking…';
  else if (u.state === 'available') {
    status.textContent = `Version ${u.latest.version} is available (you have ${u.current}).`;
    status.classList.add('ok');
    get.textContent = `Download ${u.latest.version}`;
  } else if (u.state === 'current') status.textContent = `You're up to date (${u.current}).`;
  else if (u.state === 'error') {
    status.textContent = "Couldn't check. Are you online? Try again later.";
    status.classList.add('err');
  } else status.textContent = '';
}

function queueSave() {
  renderHints();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}

async function save() {
  const saved = await window.bb.saveSettings(settings);
  // keep what the user is typing, but take clamped values for numbers
  for (const el of $$('input[type=number][data-path]')) {
    const v = getPath(saved, el.dataset.path);
    if (document.activeElement !== el) el.value = v;
  }
  settings = saved;
  renderHints();
  const s = $('#saved');
  s.textContent = 'Saved';
  clearTimeout(s._t);
  s._t = setTimeout(() => (s.textContent = ''), 1500);
}

function wire() {
  for (const el of $$('[data-path]')) {
    const evt = el.type === 'checkbox' || el.type === 'radio' || el.type === 'time' ? 'change' : 'input';
    el.addEventListener(evt, () => {
      let v;
      if (el.type === 'checkbox') v = el.checked;
      else if (el.type === 'number') {
        if (el.value === '') return;
        v = Number(el.value);
      } else if (el.type === 'radio') {
        if (!el.checked) return;
        v = el.value;
      } else {
        if (!el.value) return;
        v = el.value;
      }
      setPath(settings, el.dataset.path, v);
      queueSave();
    });
    if (el.type === 'number') el.addEventListener('blur', () => (el.value = getPath(settings, el.dataset.path)));
  }

  $('#addMeal').addEventListener('click', () => {
    settings.meals.push({ time: '12:00', label: 'Meal' });
    renderMeals();
    queueSave();
  });

  for (const b of $$('[data-test]')) b.addEventListener('click', () => window.bb.testReminder(b.dataset.test));

  const reset = $('#reset');
  reset.addEventListener('click', () => {
    if (!reset.classList.contains('danger')) {
      reset.classList.add('danger');
      reset.textContent = 'Click again to restore defaults';
      setTimeout(() => {
        reset.classList.remove('danger');
        reset.textContent = 'Restore defaults';
      }, 4000);
      return;
    }
    reset.classList.remove('danger');
    reset.textContent = 'Restore defaults';
    settings = JSON.parse(JSON.stringify(defaults));
    render();
    queueSave();
  });

  $('#close').addEventListener('click', () => window.close());

  $('#checkNow').addEventListener('click', () => window.bb.checkUpdates());
  $('#clearHistory').addEventListener('click', async () => renderHistory(await window.bb.clearHistory()));
  $('#getUpdate').addEventListener('click', () => window.bb.openUpdate());
}

(async function init() {
  const data = await window.bb.getSettings();
  settings = data.settings;
  defaults = data.defaults;
  $('#devHint').hidden = data.isPackaged;
  const meta = $('#meta');
  meta.textContent = `Version ${data.version} · `;
  const a = document.createElement('a');
  a.href = '#';
  a.textContent = 'Project page';
  a.addEventListener('click', (e) => {
    e.preventDefault();
    window.bb.openLink(data.projectUrl);
  });
  meta.append(a);
  render();
  wire();
  wireTabs();
  let tab = 'setup';
  try {
    tab = new URLSearchParams(location.search).get('tab') || (data.firstRun ? 'setup' : localStorage.getItem(TAB_KEY)) || 'setup';
  } catch {
    /* storage unavailable */
  }
  showTab(tab);
  renderUpdate(data.updates);
  window.bb.onUpdateState(renderUpdate);
  renderHistory(await window.bb.historyInfo());
  window.bb.onShowTab((t) => showTab(t));
  // The tray's "Working at" switch changes the setup while this window may be open.
  window.bb.onSettingsChanged((next) => {
    settings = next;
    render();
  });
})();
