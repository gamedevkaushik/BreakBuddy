'use strict';

/*
 * CI check of call detection on a real system: runs BreakBuddy's own microphone/camera check
 * (src/callProbe.js) and compares the answer with what the workflow just set up.
 *   node scripts/check-call-probe.js idle             nothing in use
 *   node scripts/check-call-probe.js in-use [App]     in use (by an app whose name contains App)
 */

const { createProbe } = require('../src/callProbe');

const [want, app] = process.argv.slice(2);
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
      (!app || r.apps.some((a) => a.toLowerCase().includes(app.toLowerCase())));
    if (!ok) {
      console.error('Call detection gave the wrong answer.');
      process.exit(1);
    }
  });
