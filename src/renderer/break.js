'use strict';

// Full-screen break. One window per display; the one on the display you're using has the buttons.

const $ = (id) => document.getElementById(id);
const CIRC = 2 * Math.PI * 54;

let timer = null;
let state = null; // { reminder, pres, primary, sound, endsAt, holdMs }

function fmt(sec) {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function chime() {
  try {
    const ctx = new AudioContext();
    [523, 659, 784].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      const t = ctx.currentTime + i * 0.2;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.55);
    });
    setTimeout(() => ctx.close(), 1500);
  } catch {
    /* no audio device */
  }
}

function tickClock() {
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Buttons while the timer runs, and once it has ended. */
function setButtons(finished) {
  const { pres, primary, reminder } = state;
  const running = !finished;
  const canEnd = primary && (finished || pres.showDone);
  $('done').hidden = !canEnd || Boolean(reminder.back);
  $('back').hidden = !canEnd || !reminder.back;
  $('snoozeBox').hidden = !primary || !running || !pres.showSnooze;
  if ($('snoozeBox').hidden) $('snoozeRow').hidden = true;
  $('keep').hidden = !primary || !running || !pres.showKeep;
  $('emergency').hidden = !primary || !running || !pres.emergency;
  $('done').textContent = reminder.doneLabel || (finished && state.endsAt ? 'Done, back to work' : 'Done');

  let note = '';
  if (finished && state.endsAt) note = 'Break complete. Nice work.';
  else if (running && pres.lock) note = `This screen stays until the timer ends. ${reminder.back ? '"Back to work"' : 'Done'} appears then.`;
  else if (running && !pres.showDone) note = `${reminder.back ? '"Back to work"' : 'Done'} appears when the timer ends.`;
  $('note').textContent = primary ? note : 'Break in progress on your main screen.';
  if (canEnd) (reminder.back ? $('back').querySelector('.primary') : $('done')).focus();
}

function finish() {
  clearInterval(timer);
  timer = null;
  // The break lasts until you click Done: show how far past the planned time it is.
  const over = () => {
    $('left').textContent = `+${fmt((Date.now() - state.endsAt) / 1000)}`;
  };
  over();
  timer = setInterval(over, 500);
  $('progress').style.strokeDashoffset = String(CIRC);
  $('ring').classList.add('finished');
  if (state.primary && state.sound) chime();
  setButtons(true);
}

const offerSnooze = wireSnooze({ button: $('snooze'), more: $('more'), row: $('snoozeRow') }, (minutes) => window.bb.snooze(minutes));

function show(data) {
  state = data;
  const { reminder, pres, primary } = data;
  clearInterval(timer);
  document.body.classList.toggle('secondary', !primary);
  $('screen').dataset.kind = reminder.kind;
  $('label').textContent = pres.label;
  $('title').textContent = reminder.title.replace(/:\s*\d+\s*min$/, '');
  $('lines').replaceChildren(
    ...reminder.lines.map((l) => {
      const li = document.createElement('li');
      li.textContent = l;
      return li;
    }),
  );
  $('why').textContent = pres.why;
  showPicture($('pic'), reminder.pic);
  offerSnooze(data.snooze);
  backButtons($('back'), reminder.back, 'Back to work', (posture) => window.bb.back(posture));
  $('ring').classList.remove('finished');
  $('progress').style.strokeDasharray = String(CIRC);
  const total = pres.countdownSec;
  const own = reminder.kind === 'own'; // "Take a break now": no timer to wait for, so it counts up
  $('ring').hidden = !data.endsAt && !own;
  $('ring').classList.toggle('up', own);
  if (own) {
    const since = Date.now() - (data.elapsedSec || 0) * 1000;
    const update = () => ($('left').textContent = fmt(Math.floor((Date.now() - since) / 1000)));
    $('progress').style.strokeDashoffset = '0';
    update();
    timer = setInterval(update, 500);
  }
  if (data.endsAt) {
    const update = () => {
      const left = (data.endsAt - Date.now()) / 1000;
      if (left <= 0) return finish();
      $('left').textContent = fmt(left);
      $('progress').style.strokeDashoffset = String(CIRC * (1 - left / total));
    };
    update();
    timer = setInterval(update, 250);
  }
  setButtons(false);
  if (primary && data.sound) chime();
}

// ---------------------------------------------------------- emergency exit

let holdStart = null;
let holdFrame = null;

function holdTick() {
  const p = Math.min(1, (Date.now() - holdStart) / state.holdMs);
  $('emergencyFill').style.width = `${p * 100}%`;
  if (p >= 1) {
    stopHold();
    window.bb.breakSkip();
    return;
  }
  holdFrame = requestAnimationFrame(holdTick);
}

function startHold() {
  if (holdStart || !state || $('emergency').hidden) return;
  holdStart = Date.now();
  $('emergency').classList.add('holding');
  holdFrame = requestAnimationFrame(holdTick);
}

function stopHold() {
  cancelAnimationFrame(holdFrame);
  holdStart = null;
  $('emergency').classList.remove('holding');
  $('emergencyFill').style.width = '0';
}

$('emergency').addEventListener('pointerdown', startHold);
for (const evt of ['pointerup', 'pointerleave', 'pointercancel']) $('emergency').addEventListener(evt, stopHold);

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  if (!$('emergency').hidden) startHold(); // hold Esc as well
  else if (!e.repeat) endBreak();
});
document.addEventListener('keyup', (e) => {
  if (e.key === 'Escape') stopHold();
});

/** Esc, or the shortcut for Done: the break is over. It says nothing about sitting or standing, so that doesn't change. */
function endBreak() {
  if (!$('back').hidden) window.bb.done();
  else if (!$('done').hidden) window.bb.done(state.reminder.doneLabel && state.reminder.kind === 'stand' ? 'auto' : 'click');
}

$('done').addEventListener('click', () => window.bb.done());
$('keep').addEventListener('click', () => window.bb.keepGoing());

tickClock();
setInterval(tickClock, 5000);
window.bb.onBreakShow(show);
// Done and Snooze from the keyboard: only while their buttons show.
window.bb.onPress((name) => {
  if (!state) return;
  if (name === 'done') {
    if (!$('back').hidden) endBreak();
    else if (!$('done').hidden) $('done').click();
  }
  if (name === 'snooze' && !$('snoozeBox').hidden) $('snooze').click();
});
