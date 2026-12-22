'use strict';

let settings = null;
let defaults = null;
let saveTimer = null;
let paces = null; // { gentle: { 'sitStand.sitMin': 45, ... }, balanced, frequent }
let moves = []; // the built-in movements: { id, text, for }
let platform = '';
let ownTimes = null; // the times you set yourself, to go back to after picking one of those

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function render() {
  for (const el of $$('[data-path]')) {
    const v = getPath(settings, el.dataset.path);
    if (el.type === 'checkbox') el.checked = Boolean(v);
    else if (el.type === 'radio') el.checked = el.value === v;
    else el.value = v;
  }
  renderPlaces();
  renderDays();
  renderMeals();
  renderIgnoredApps();
  renderMoves();
  renderKeys();
  renderHints();
}

/** The places you work are ticked; with more than one, where you are now is chosen below them. */
function renderPlaces() {
  for (const el of $$('[name="place"]')) el.checked = settings.places.includes(el.value);
  for (const el of $$('[name="setup"]')) el.closest('label').hidden = !settings.places.includes(el.value);
  $('#now').hidden = settings.places.length < 2;
  $('#placeHint').textContent = '';
}

function changePlaces(el) {
  const places = $$('[name="place"]:checked').map((p) => p.value);
  if (!places.length) {
    el.checked = true;
    $('#placeHint').textContent = 'Tick the other place first, then untick this one.';
    return;
  }
  settings.places = places;
  if (!places.includes(settings.setup)) [settings.setup] = places; // not there any more
  render();
  queueSave();
}

function renderIgnoredApps() {
  const apps = settings.calls.ignoreApps;
  $('#ignoredApps').hidden = !apps.length;
  $('#ignoredList').replaceChildren(
    ...apps.map((name, i) => {
      const row = el('div', undefined, 'meal');
      const rm = el('button', 'Remove', 'ghost remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', `Count ${name} as a call again`);
      rm.addEventListener('click', () => {
        settings.calls.ignoreApps.splice(i, 1);
        renderIgnoredApps();
        queueSave();
      });
      row.append(el('span', name), rm);
      return row;
    }),
  );
}

// ------------------------------------------------------------ movements

/** Yours, and the built-in ones for the places you work, with their pictures. */
function renderMoves() {
  const { own, hidden } = settings.moves;
  $('#ownMoves').replaceChildren(
    ...own.map((m, i) => {
      const row = el('div', undefined, 'meal');
      const rm = el('button', 'Remove', 'ghost remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', `Remove ${m.text}`);
      rm.addEventListener('click', () => {
        settings.moves.own.splice(i, 1);
        renderMoves();
        queueSave();
      });
      row.append(el('span', m.text), el('span', PLACE_NAMES[m.place], 'muted'), rm);
      return row;
    }),
  );
  const mine = moves.filter((m) => m.for.some((p) => settings.places.includes(p)));
  $('#moveList').replaceChildren(
    ...mine.map((m) => {
      const label = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.value = m.id;
      box.checked = !hidden.includes(m.id);
      box.addEventListener('change', () => {
        const off = new Set(settings.moves.hidden);
        if (box.checked) off.delete(m.id);
        else off.add(m.id);
        settings.moves.hidden = [...off];
        countMoves(mine);
        queueSave();
      });
      const img = el('img');
      const file = `../../assets/moves/${m.id}.svg`;
      img.src = `${file}#still`; // a whole list moving at once is too much: only the one you point at
      label.addEventListener('mouseenter', () => (img.src = file));
      label.addEventListener('mouseleave', () => (img.src = `${file}#still`));
      img.alt = '';
      img.loading = 'lazy';
      label.append(box, img, el('span', m.text));
      return label;
    }),
  );
  countMoves(mine);
}

function countMoves(mine) {
  const on = mine.filter((m) => !settings.moves.hidden.includes(m.id)).length;
  $('#builtIn summary').textContent = `Built-in movements: ${on} of ${mine.length} in use`;
}

function addMove(e) {
  e.preventDefault();
  const text = $('#moveText').value.trim();
  const { own } = settings.moves;
  const problem = !text ? 'Type a movement first.' : own.length >= 30 ? 'That is the most you can add: 30.' : own.some((m) => m.text.toLowerCase() === text.toLowerCase()) ? 'You already have that one.' : '';
  $('#moveHint').textContent = problem;
  if (problem) return;
  own.push({ text, place: $('#movePlace').value });
  $('#moveText').value = '';
  renderMoves();
  queueSave();
  $('#moveText').focus();
}

// --------------------------------------------------- keyboard shortcuts

function renderKeys() {
  for (const input of $$('[data-keys]')) input.value = showKeys(settings.shortcuts[input.dataset.keys], platform) || 'None';
}

/** Says when a shortcut can't work: another app has those keys, or two of these are the same. */
async function renderKeyNotes() {
  const state = await window.bb.shortcutInfo();
  const note = { taken: 'Not available: another app uses it', same: 'Same as another one here' };
  for (const n of $$('[data-keys-note]')) n.textContent = note[state[n.dataset.keysNote]] || '';
}

function wireKeys() {
  for (const input of $$('[data-keys]')) {
    // The current shortcuts are let go meanwhile, or pressing one would do what it does.
    input.addEventListener('focus', () => {
      window.bb.holdShortcuts(true);
      input.value = 'Press the keys…';
    });
    input.addEventListener('blur', async () => {
      window.bb.holdShortcuts(false);
      renderKeys();
      renderKeyNotes();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') return;
      e.preventDefault();
      const keys = e.key === 'Escape' ? settings.shortcuts[input.dataset.keys] : e.key === 'Backspace' ? '' : keysOf(e, platform);
      if (keys === null) return; // only Shift, Ctrl, ... so far, or a plain letter
      settings.shortcuts[input.dataset.keys] = keys;
      queueSave();
      input.blur();
    });
  }
}

// ------------------------------------------------------------ how often

async function renderPace() {
  const pace = await window.bb.paceOf(settings);
  for (const r of $$('input[name="pace"]')) r.checked = r.value === pace;
  $('#ownPace').hidden = pace !== 'custom' && !ownTimes;
  for (const el of $$('[data-pace]')) {
    const name = el.dataset.pace;
    const times = name !== 'custom' ? paces[name] : pace !== 'custom' && ownTimes;
    el.textContent = PACE_NOTE[name] + describeTimes(settings, (p) => (times ? times[p] : getPath(settings, p)));
  }
}

async function choosePace(name) {
  clearTimeout(saveTimer); // saved below, together with whatever was waiting
  if (name === 'custom') {
    for (const [p, v] of Object.entries(ownTimes || {})) setPath(settings, p, v);
  } else {
    if ((await window.bb.paceOf(settings)) === 'custom') ownTimes = Object.fromEntries(Object.keys(paces[name]).map((p) => [p, getPath(settings, p)]));
    settings = await window.bb.applyPace(settings, name);
  }
  render();
  queueSave();
}

function renderHints() {
  renderPace();
  for (const el of $$('[data-dep]')) el.classList.toggle('off', !getPath(settings, el.dataset.dep));

  $('#shiftHint').textContent = describeShift(settings.workHours);

  for (const el of $$('[data-setup]')) el.hidden = el.dataset.setup !== settings.setup;
  // "Try one": only the sit-stand desk has a stand reminder; a standing desk rests instead of moving.
  $('[data-test="stand"]').hidden = settings.setup !== 'sitStand';
  const callPopups = (settings.setup === 'sitStand' && settings.calls.askPosture) || settings.calls.water;
  $('[data-test="call"]').hidden = !settings.calls.enabled || !callPopups;
  $('#askPosture').hidden = settings.setup !== 'sitStand';
  $('#popupOptions').classList.toggle('off', settings.reminders.style === 'notification' && !settings.fullScreen.enabled);
  $('#askPlaceNote').hidden = settings.reminders.style !== 'notification';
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
  dayButtons($('#days'), settings.workHours.days, (days) => {
    settings.workHours.days = days;
    queueSave();
  });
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
  if (tab.dataset.tab === 'history') loadReport();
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

// ------------------------------------------------------------- history report

const SVG = 'http://www.w3.org/2000/svg';
const reportState = { kind: 'week', offset: 0 };

function svg(tag, attrs = {}) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** 0m, 45m, 3h 05m */
function hm(min) {
  const v = Math.round(min);
  if (v < 60) return `${v}m`;
  return `${Math.floor(v / 60)}h ${String(v % 60).padStart(2, '0')}m`;
}

function localDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

const fmtDay = (s, opts) => localDate(s).toLocaleDateString(undefined, opts);
const pct = (a, total) => (total > 0 ? `${Math.round((a / total) * 100)}%` : '');

async function loadReport() {
  const r = await window.bb.historyReport(reportState.kind, reportState.offset);
  renderReport(r);
}

function renderReport(r) {
  for (const b of $$('.seg button')) b.setAttribute('aria-pressed', String(b.dataset.kind === r.kind));
  $('#periodLabel').textContent = r.label;
  $('#prevPeriod').disabled = !r.hasEarlier;
  $('#nextPeriod').disabled = !r.hasLater;
  renderTiles(r);
  renderChart(r);
  renderDayTable(r);
  renderResponses(r);
}

function tile(label, value, sub) {
  const t = el('div', undefined, 'tile');
  t.append(el('div', label, 'tl'), el('div', value, 'tv'), el('div', sub || '\u00a0', 'ts'));
  return t;
}

function renderTiles(r) {
  const t = r.totals;
  const postures = t.sitMin + t.standMin;
  const days = t.daysActive === 1 ? '1 day' : `${t.daysActive} days`;
  $('#tiles').replaceChildren(
    tile('Active time', hm(t.activeMin), t.daysActive ? `${hm(t.avgActiveMin)} a day on average, ${days}` : 'No activity yet'),
    tile('Sitting', postures ? hm(t.sitMin) : '–', postures ? `${pct(t.sitMin, postures)} of sitting and standing` : ''),
    tile('Standing', postures ? hm(t.standMin) : '–', postures ? `${pct(t.standMin, postures)} of sitting and standing` : ''),
    tile('Breaks', t.breakMin >= 1 || t.breaksShown ? hm(t.breakMin) : '–', t.breaksShown ? `${t.breaksDone} of ${t.breaksShown} done` : 'movement, long and meal breaks'),
  );
  // Water: shown while reminders are on, or when the period has glasses from before they were switched off.
  if (settings.water.enabled || t.glasses) {
    const per = t.avgGlasses === 1 ? '1 glass' : `${t.avgGlasses} glasses`;
    $('#tiles').append(tile('Water', t.glasses ? String(t.glasses) : '–', t.glasses ? `${per} a day on average` : 'glasses'));
  }
  if (t.calls || t.callMin >= 1) {
    $('#tiles').append(tile('Calls and meetings', hm(t.callMin), `${t.calls} ${t.calls === 1 ? 'call' : 'calls'}${callPosture(t)}`));
  }
}

/** ", 40m sitting, 20m standing": how the calls were spent. Days from before 0.4.1 don't know. */
function callPosture(t) {
  return [[t.callSitMin, 'sitting'], [t.callStandMin, 'standing']].filter(([v]) => v >= 1).map(([v, word]) => `, ${hm(v)} ${word}`).join('');
}

/** Column per day: sitting, standing, calls and other active time stacked from the baseline, breaks on top. */
function renderChart(r) {
  const box = $('#chart');
  const W = Math.max(320, box.clientWidth || 660);
  const H = 190;
  const m = { l: 34, r: 4, t: 8, b: 22 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const maxMin = Math.max(60, ...r.rows.map((d) => d.activeMin + d.breakMin));
  const stepH = [1, 2, 3, 4, 6].find((s) => Math.ceil(maxMin / 60 / s) <= 4) || 6;
  const topH = Math.ceil(maxMin / 60 / stepH) * stepH;
  const y = (min) => m.t + ph - (min / (topH * 60)) * ph;
  const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Active time and breaks per day, ${r.label}` });
  for (let h = 0; h <= topH; h += stepH) {
    root.append(svg('line', { x1: m.l, x2: W - m.r, y1: y(h * 60), y2: y(h * 60), class: h ? 'grid' : 'base' }));
    const lab = svg('text', { x: m.l - 6, y: y(h * 60) + 4, class: 'axis', 'text-anchor': 'end' });
    lab.textContent = `${h}h`;
    root.append(lab);
  }
  const n = r.rows.length;
  const band = pw / n;
  const bw = Math.max(3, Math.min(28, band - 4));
  const todayStr = r.rows.find((d) => !d.future && localDate(d.date).toDateString() === new Date().toDateString());
  r.rows.forEach((d, i) => {
    const x = m.l + i * band + (band - bw) / 2;
    const parts = [
      ['sit', d.sitMin],
      ['stand', d.standMin],
      ['call', d.callOwnMin],
      ['other', d.otherMin],
      ['brk', d.breakMin],
    ].filter(([, v]) => v > 0);
    let base = 0;
    parts.forEach(([cls, v], j) => {
      const top = j === parts.length - 1;
      const y0 = y(base);
      const y1 = y(base + v);
      const h = Math.max(1, y0 - y1 - (top ? 0 : 2)); // 2px surface gap between segments
      const yy = y0 - h;
      root.append(top ? svg('path', { d: roundedTop(x, yy, bw, h, Math.min(4, h, bw / 2)), class: `bar ${cls}` }) : svg('rect', { x, y: yy, width: bw, height: h, class: `bar ${cls}` }));
      base += v;
    });
    const showLabel = r.kind === 'week' || [1, 5, 10, 15, 20, 25, 30].includes(localDate(d.date).getDate());
    if (showLabel) {
      const lab = svg('text', { x: x + bw / 2, y: H - 6, 'text-anchor': 'middle', class: `axis${d.future ? ' future' : ''}${todayStr === d ? ' today' : ''}` });
      lab.textContent = r.kind === 'week' ? fmtDay(d.date, { weekday: 'short', day: 'numeric' }) : String(localDate(d.date).getDate());
      root.append(lab);
    }
    if (!d.future) {
      // Hover or focus a day for its numbers; the target is the whole column.
      const hit = svg('rect', { x: m.l + i * band, y: m.t, width: band, height: ph, class: 'hit', tabindex: 0, 'aria-label': dayText(d).join(', ') });
      const show = () => showTip(d, m.l + i * band + band / 2, y(d.activeMin + d.breakMin), W);
      hit.addEventListener('mouseenter', show);
      hit.addEventListener('focus', show);
      hit.addEventListener('mouseleave', hideTip);
      hit.addEventListener('blur', hideTip);
      root.append(hit);
    }
  });
  const empty = !r.rows.some((d) => d.activeMin + d.breakMin > 0);
  box.replaceChildren(root);
  if (empty) box.append(el('div', 'No activity recorded for this period.', 'chart-empty'));
}

function roundedTop(x, y, w, h, rad) {
  return `M${x},${y + h}V${y + rad}Q${x},${y} ${x + rad},${y}H${x + w - rad}Q${x + w},${y} ${x + w},${y + rad}V${y + h}Z`;
}

function dayText(d) {
  return [
    fmtDay(d.date, { weekday: 'long', month: 'short', day: 'numeric' }),
    `Active ${hm(d.activeMin)}`,
    `Sitting ${hm(d.sitMin)}`,
    `Standing ${hm(d.standMin)}`,
    ...(d.callMin >= 1 ? [`Calls ${hm(d.callMin)}${callPosture(d)}`] : []),
    ...(d.otherMin >= 1 ? [`Other ${hm(d.otherMin)}`] : []),
    ...(d.breakMin >= 1 ? [`Breaks ${hm(d.breakMin)}`] : []),
    ...(d.glasses ? [`Water ${d.glasses} ${d.glasses === 1 ? 'glass' : 'glasses'}`] : []),
  ];
}

/** Above the column, centred on it, kept inside the chart. */
function showTip(d, cx, barTop, W) {
  const tip = $('#chartTip');
  const [title, ...rest] = dayText(d);
  tip.replaceChildren(el('b', title), ...rest.map((t) => el('div', t)));
  tip.hidden = false;
  const chart = $('#chart');
  const left = chart.offsetLeft + Math.min(Math.max(cx - tip.offsetWidth / 2, 0), W - tip.offsetWidth);
  tip.style.left = `${left}px`;
  tip.style.top = `${chart.offsetTop + Math.max(0, barTop - tip.offsetHeight - 8)}px`;
}

function hideTip() {
  $('#chartTip').hidden = true;
}

function renderDayTable(r) {
  const head = el('tr');
  for (const h of ['Day', 'Active', 'Sitting', 'Standing', 'Calls', 'Breaks', 'Water']) head.append(el('th', h));
  const rows = r.rows.filter((d) => !d.future).map((d) => {
    const tr = el('tr');
    tr.append(
      el('td', fmtDay(d.date, { weekday: 'short', month: 'short', day: 'numeric' })),
      ...[d.activeMin, d.sitMin, d.standMin].map((v) => el('td', hm(v), 'n')),
      el('td', d.callMin >= 1 ? hm(d.callMin) : '–', 'n'),
      el('td', d.breakMin >= 1 ? hm(d.breakMin) : '–', 'n'),
      el('td', d.glasses ? String(d.glasses) : '–', 'n'),
    );
    return tr;
  });
  $('#dayTable').replaceChildren(el('thead'), el('tbody'));
  $('#dayTable thead').append(head);
  $('#dayTable tbody').append(...rows);
}

function renderResponses(r) {
  const cols = [
    ['shown', 'Shown'],
    ['done', 'Done'],
    ['auto', 'Closed by itself'],
    ['snoozed', 'Snoozed'],
    ['kept', 'Kept going'],
    ['skipped', 'Skipped'],
    ['noAnswer', 'No answer'],
  ];
  const groups = r.groups.filter((g) => g.shown + g.done + g.auto + g.snoozed + g.kept + g.skipped > 0);
  const table = $('#respTable');
  if (!groups.length) {
    table.replaceChildren(el('caption', 'No reminders in this period.', 'hint'));
    return;
  }
  const head = el('tr');
  head.append(el('th', 'Reminder'), ...cols.map(([, h]) => el('th', h, 'n')));
  const thead = el('thead');
  thead.append(head);
  const tbody = el('tbody');
  for (const g of groups) {
    const tr = el('tr');
    tr.append(el('th', g.label), ...cols.map(([k]) => el('td', g[k] ? String(g[k]) : '–', 'n')));
    tbody.append(tr);
  }
  table.replaceChildren(thead, tbody);
}

function wireReport() {
  for (const b of $$('.seg button')) {
    b.addEventListener('click', () => {
      if (reportState.kind === b.dataset.kind) return;
      reportState.kind = b.dataset.kind;
      reportState.offset = 0;
      loadReport();
    });
  }
  $('#prevPeriod').addEventListener('click', () => {
    reportState.offset -= 1;
    loadReport();
  });
  $('#nextPeriod').addEventListener('click', () => {
    reportState.offset = Math.min(0, reportState.offset + 1);
    loadReport();
  });
}

// ------------------------------------------------------------- history

function renderHistory(info) {
  const el = $('#historyStatus');
  if (!info || !info.days) el.textContent = 'No past days saved yet.';
  else el.textContent = `${info.days} ${info.days === 1 ? 'day' : 'days'} saved, since ${new Date(`${info.since}T12:00`).toLocaleDateString()}.`;
}

// --------------------------------------------------------------- calls

function renderCalls(info) {
  const el = $('#callStatus');
  if (!info || !info.enabled) el.textContent = 'Off: reminders show during calls too.';
  else if (info.inCall) el.textContent = `In a call now: reminders are waiting. ${info.detail}`.trim();
  else if (!info.checked) el.textContent = 'Checking…';
  else if (info.unreliable) el.textContent = `May miss calls on this computer: only an old Windows record answers. Use I'm in a meeting in the tray menu. ${info.detail}`;
  else if (info.available) el.textContent = `Works on this computer (${info.how}). ${info.detail} Not in a call now.`;
  else el.textContent = `Can't check on this computer (${info.how}). Use I'm in a meeting in the tray menu.`;
}

async function refreshCalls() {
  renderCalls(await window.bb.callInfo());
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
  refreshCalls();
  renderKeyNotes();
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

  for (const el of $$('[name="place"]')) el.addEventListener('change', () => changePlaces(el));

  $('#addMeal').addEventListener('click', () => {
    settings.meals.push({ time: '12:00', label: 'Meal' });
    renderMeals();
    queueSave();
  });

  $('#addMove').addEventListener('submit', addMove);
  wireKeys();

  for (const r of $$('input[name="pace"]')) r.addEventListener('change', () => choosePace(r.value));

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
    const { own } = settings.moves; // what you typed yourself isn't a default to restore: it stays
    settings = JSON.parse(JSON.stringify(defaults));
    settings.moves.own = own;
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
  paces = data.paces;
  moves = data.moves;
  platform = data.platform;
  $('#movePlace').replaceChildren(
    ...Object.entries(PLACE_NAMES).map(([value, name]) => {
      const o = el('option', name);
      o.value = value;
      return o;
    }),
  );
  $('#devHint').hidden = data.isPackaged;
  $('#menuBar').hidden = data.platform !== 'darwin'; // only macOS can show text beside the icon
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
  wireReport();
  let tab = 'setup';
  try {
    tab = new URLSearchParams(location.search).get('tab') || localStorage.getItem(TAB_KEY) || 'setup';
  } catch {
    /* storage unavailable */
  }
  showTab(tab);
  renderUpdate(data.updates);
  window.bb.onUpdateState(renderUpdate);
  renderHistory(await window.bb.historyInfo());
  refreshCalls();
  renderKeyNotes();
  setInterval(refreshCalls, 15000);
  window.bb.onCallsChanged(refreshCalls);
  window.bb.onShowTab((t) => showTab(t));
  // The tray's "Working at" switch changes the setup while this window may be open.
  window.bb.onSettingsChanged((next) => {
    settings = next;
    render();
  });
})();
