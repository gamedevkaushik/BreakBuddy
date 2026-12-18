'use strict';

const $ = (id) => document.getElementById(id);
let countdown = null;
let autoClose = null;
let snoozeMin = 5;

function fmt(sec) {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function chime() {
  try {
    const ctx = new AudioContext();
    [660, 880].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      const t = ctx.currentTime + i * 0.18;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.4);
    });
    setTimeout(() => ctx.close(), 1000);
  } catch {
    /* no audio device */
  }
}

function clearTimers() {
  clearInterval(countdown);
  clearTimeout(autoClose);
  countdown = null;
  autoClose = null;
}

function show({ reminder, sound }) {
  clearTimers();
  $('card').dataset.kind = reminder.kind || 'stand';
  $('title').textContent = reminder.title + (reminder.snoozed ? ' (snoozed)' : '');
  const ul = $('lines');
  ul.replaceChildren(
    ...reminder.lines.map((l) => {
      const li = document.createElement('li');
      li.textContent = l;
      return li;
    }),
  );
  // Water: "Drank a glass" and a longer snooze.
  $('done').textContent = reminder.doneLabel || 'Done';
  snoozeMin = Number(reminder.snoozeMin) || 5;
  $('snooze').textContent = `Snooze ${snoozeMin} min`;
  const keep = reminder.keepGoing;
  $('keep').hidden = !keep;
  if (keep) $('keep').textContent = `Keep ${keep.posture === 'sit' ? 'sitting' : 'standing'} +${keep.minutes} min`;

  const total = Number(reminder.countdownSec) || 0;
  $('timer').hidden = total <= 0;
  if (total > 0) {
    const end = Date.now() + total * 1000;
    const update = () => {
      const left = (end - Date.now()) / 1000;
      $('left').textContent = fmt(left);
      $('fill').style.width = `${Math.max(0, (left / total) * 100)}%`;
      if (left <= 0) {
        clearInterval(countdown);
        countdown = null;
        $('left').textContent = 'Done';
        if (sound) chime();
        if (!reminder.sticky) autoClose = setTimeout(() => window.bb.done('auto'), 8000);
      }
    };
    update();
    countdown = setInterval(update, 250);
  } else if (!reminder.sticky) {
    autoClose = setTimeout(() => window.bb.done('auto'), 60000);
  }

  if (sound) chime();
  requestAnimationFrame(() => window.bb.resize(document.getElementById('card').scrollHeight));
}

window.bb.onShow(show);
$('done').addEventListener('click', () => {
  clearTimers();
  window.bb.done();
});
$('keep').addEventListener('click', () => {
  clearTimers();
  window.bb.keepGoing();
});
$('snooze').addEventListener('click', () => {
  clearTimers();
  window.bb.snooze(snoozeMin);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    clearTimers();
    window.bb.done();
  }
});
