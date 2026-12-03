'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/** Start BreakBuddy when the user signs in (Windows, macOS, Linux). */
function applyStartAtLogin(app, enabled) {
  if (!app.isPackaged) return; // don't register the dev Electron binary
  try {
    if (process.platform === 'linux') {
      const dir = path.join(os.homedir(), '.config', 'autostart');
      const file = path.join(dir, 'breakbuddy.desktop');
      if (enabled) {
        const exec = process.env.APPIMAGE || process.execPath;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          file,
          [
            '[Desktop Entry]',
            'Type=Application',
            'Name=BreakBuddy',
            'Comment=Break reminders for long desk days',
            `Exec="${exec.replace(/"/g, '\\"')}" --hidden`,
            'X-GNOME-Autostart-enabled=true',
            'Terminal=false',
            '',
          ].join('\n'),
        );
      } else if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    } else {
      app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
    }
  } catch (err) {
    console.error('Could not update start-at-login:', err);
  }
}

module.exports = { applyStartAtLogin };
