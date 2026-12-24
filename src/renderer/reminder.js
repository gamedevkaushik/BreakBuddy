'use strict';

// Shared by the pop-up and the full-screen break: the movement's picture, the buttons that end a break at a sit-stand
// desk, and Snooze with more choices behind an arrow.

/** Show the picture of a movement (assets/moves), or none. */
function showPicture(img, id) {
  const known = /^[a-z-]+$/.test(id || '');
  img.hidden = !known;
  if (known) img.src = `../../assets/moves/${id}.svg`;
  else img.removeAttribute('src');
}

/** "Back, sitting" and "Back, standing", instead of Done. first: the posture highlighted, on the right; none: no buttons. */
function backButtons(box, first, word, onBack) {
  const order = { sit: ['stand', 'sit'], stand: ['sit', 'stand'] }[first] || [];
  box.replaceChildren(
    ...order.map((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = p === first ? 'primary' : 'ghost';
      b.textContent = `${word}, ${p === 'sit' ? 'sitting' : 'standing'}`;
      b.dataset.back = p;
      b.addEventListener('click', () => onBack(p));
      return b;
    }),
  );
}

/**
 * offer: { min, choices }. The arrow opens a row with every choice; onToggle runs when the row shows or goes.
 * Returns the function that shows a new offer.
 */
function wireSnooze({ button, more, row }, onSnooze, onToggle = () => {}) {
  let min = 5;
  const open = (on) => {
    row.hidden = !on;
    more.setAttribute('aria-expanded', String(on));
  };
  button.addEventListener('click', () => onSnooze(min));
  more.addEventListener('click', () => {
    open(row.hidden);
    onToggle();
    if (!row.hidden) row.querySelector('button').focus();
  });
  return (offer = { min: 5, choices: [5, 10, 15, 30] }) => {
    ({ min } = offer);
    button.textContent = `Snooze ${min} min`;
    const label = document.createElement('span');
    label.textContent = 'Snooze for';
    row.replaceChildren(
      label,
      ...offer.choices.map((m) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ghost';
        b.textContent = `${m} min`;
        b.dataset.min = m;
        b.addEventListener('click', () => onSnooze(m));
        return b;
      }),
    );
    open(false);
  };
}
