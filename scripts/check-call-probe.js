'use strict';

/*
 * CI check of call detection on a real system: runs BreakBuddy's own microphone/camera check
 * (src/callProbe.js) and compares the answer with what the workflow just set up.
 *   node scripts/check-call-probe.js idle             nothing in use
 *   node scripts/check-call-probe.js in-use [App]     in use (by an app whose name contains App)
 * On Windows, add --fallback when the helper isn't built: the answer must then come from the privacy log.
 */

const { createProbe } = require('../src/callProbe');

const fallback = process.argv.includes('--fallback');
const [want, app] = process.argv.slice(2).filter((a) => a !== '--fallback');
if (want !== 'idle' && want !== 'in-use') {
  console.error('usage: check-call-probe.js idle | in-use [App]');
  process.exit(2);
}

createProbe(null)
  .check()
  .then((r) => {
    console.log(`${want}${app ? ` (${app})` : ''}: ${JSON.stringify(r)}`);
    const ok =
      r !== null &&
      r.inUse === (want === 'in-use') &&
      Boolean(r.unreliable) === fallback &&
      (!app || r.apps.some((a) => a.toLowerCase().includes(app.toLowerCase())));
    if (!ok) {
      console.error('Call detection gave the wrong answer.');
      process.exit(1);
    }
  });
