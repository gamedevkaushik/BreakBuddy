'use strict';

const $ = (id) => document.getElementById(id);
let countdown = null;
let autoClose = null;
let until = null; // updates "in 0:30" on the heads-up before a full-screen break
let mini = false;
let kind = '';
let says = false; // the main button says something ("Standing", "Drank a glass"): closing the pop-up doesn't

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
  clearInterval(until);
  countdown = null;
  autoClose = null;
}

/**
 * Ask for a window as tall as the content. Measured without the card's min-height (100vh): the window may still
 * have the size of the pop-up before this one.
 */
function fit() {
  const card = $('card');
  card.style.minHeight = '0';
  const height = card.scrollHeight;
  card.style.minHeight = '';
  window.bb.resize(height);
}

const offerSnooze = wireSnooze({ button: $('snooze'), more: $('more'), row: $('snoozeRow') }, (minutes) => {
  clearTimers();
  window.bb.snooze(minutes);
}, fit);

function show({ reminder, sound, elapsedSec = 0, snooze }) {
  clearTimers();
  mini = Boolean(reminder.mini);
  kind = reminder.kind;
  $('card').dataset.kind = reminder.kind || 'stand';
  $('card').classList.toggle('mini', mini);
  for (const id of ['body', 'buttons']) $(id).hidden = mini;
  offerSnooze(snooze);
  $('choices').hidden = !mini || !reminder.choices.length;
  $('info').hidden = !mini || !(reminder.lines.length || reminder.until);
  if (mini) {
    // In a call, or the question at the start of the day: one line and a few buttons, no timer and no sound.
    $('title').textContent = reminder.title;
    $('info').textContent = reminder.lines[0] || '';
    if (reminder.until) {
      const left = () => ($('info').textContent = `in ${fmt((reminder.until - Date.now()) / 1000)}`);
      left();
      until = setInterval(left, 250);
    }
    $('timer').hidden = true;
    $('choices').replaceChildren(
      ...reminder.choices.map((c, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = (c.place ? c.primary : !i) ? 'primary' : 'ghost';
        b.textContent = c.label;
        b.dataset.choice = c.posture || c.place || c.action;
        b.addEventListener('click', () => {
          clearTimers();
          if (c.posture) window.bb.posture(c.posture);
          else if (c.place) window.bb.place(c.place);
          else if (c.action === 'done') window.bb.done();
          else if (c.action === 'start') window.bb.startBreak();
          else window.bb.snooze(c.minutes);
        });
        return b;
      }),
    );
    if (!reminder.sticky) autoClose = setTimeout(() => window.bb.done('auto'), (reminder.closeSec || 60) * 1000);
    requestAnimationFrame(fit);
    return;
  }
  $('title').textContent = reminder.title + (reminder.snoozed ? ' (snoozed)' : '');
  const ul = $('lines');
  ul.replaceChildren(
    ...reminder.lines.map((l) => {
      const li = document.createElement('li');
      li.textContent = l;
      return li;
    }),
  );
  showPicture($('pic'), reminder.pic);
  says = Boolean(reminder.doneLabel);
  $('done').textContent = reminder.doneLabel || 'Done';
  $('done').hidden = Boolean(reminder.back);
  $('back').hidden = !reminder.back;
  backButtons($('back'), reminder.back, 'Back', (posture) => {
    clearTimers();
    window.bb.back(posture);
  });
  const keep = reminder.keepGoing;
  $('keep').hidden = !keep;
  if (keep) $('keep').textContent = `Keep ${keep.posture === 'sit' ? 'sitting' : 'standing'} +${keep.minutes} min`;

  const total = Number(reminder.countdownSec) || 0;
  $('timer').hidden = total <= 0;
  if (total > 0) {
    const end = Date.now() + (total - elapsedSec) * 1000;
    let ended = false;
    const update = () => {
      const left = (end - Date.now()) / 1000;
      if (ended) {
        $('left').textContent = `+${fmt(-left)}`;
        return;
      }
      $('left').textContent = fmt(left);
      $('fill').style.width = `${Math.max(0, (left / total) * 100)}%`;
      if (left <= 0) {
        if (sound) chime();
        if (reminder.sticky) {
          // A break lasts until you click Done: show how far past the planned time it is.
          ended = true;
          $('left').textContent = '+0:00';
          return;
        }
        clearInterval(countdown);
        countdown = null;
        $('left').textContent = 'Done';
        autoClose = setTimeout(() => window.bb.done('auto'), 8000);
      }
    };
    update();
    countdown = setInterval(update, 250);
  } else if (!reminder.sticky) {
    autoClose = setTimeout(() => window.bb.done('auto'), 60000);
  }

  if (sound) chime();
  requestAnimationFrame(fit);
}

window.bb.onShow(show);
window.addEventListener('resize', fit); // a new width can wrap the text differently
$('done').addEventListener('click', () => {
  clearTimers();
  window.bb.done();
});
$('keep').addEventListener('click', () => {
  clearTimers();
  window.bb.keepGoing();
});
// Done and Snooze from the keyboard, in any app. "Sitting or standing?" has no Done: either could be right.
window.bb.onPress((name) => {
  const tiny = { done: kind === 'posture' ? null : '.primary', snooze: '[data-choice="snooze"]' }[name];
  const button = mini ? tiny && $('choices').querySelector(tiny) : $(name === 'snooze' ? 'snooze' : 'done');
  if (button) button.click();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !mini && !$('snoozeRow').hidden) $('more').click(); // first the snooze choices go
  else if (e.key === 'Escape' && !mini) {
    clearTimers();
    window.bb.done(says ? 'auto' : 'click');
  }
});
