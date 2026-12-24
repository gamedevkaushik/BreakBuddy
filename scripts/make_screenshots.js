'use strict';

/*
 * The README's pictures: `npm run screenshots` (on a Mac: the animation is put together with its own tools).
 * Shows the real windows from src/renderer with made-up settings and history, never yours, and saves them in docs/images.
 */

const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'docs', 'images');
const { MOVES, moveAt } = require(path.join(SRC, 'content'));
const { PACES, paceOf } = require(path.join(SRC, 'pace'));
const { DEFAULTS, SNOOZE_CHOICES, normalize } = require(path.join(SRC, 'settings'));
const { presentation } = require(path.join(SRC, 'presentation'));
const { normalizeDay, report } = require(path.join(SRC, 'history'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-shots-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const { version } = require(path.join(ROOT, 'package.json')); // app.getVersion() is Electron's here
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const settings = normalize({ setup: 'sitStand', places: ['sitStand', 'home'], fullScreen: { enabled: true }, moves: { own: [{ text: 'Band pull-aparts: 15 times', place: 'all' }] } });
const NOW = new Date(2026, 10, 27, 17, 0);

/** Four made-up weeks. */
function days() {
  const list = [];
  for (let n = 1; n <= 27; n += 1) {
    const d = new Date(2026, 10, n);
    if ([0, 6].includes(d.getDay())) continue;
    const active = 330 + ((n * 37) % 110);
    const call = n % 3 ? 30 + ((n * 17) % 60) : 0;
    list.push(normalizeDay({
      date: `2026-11-${String(n).padStart(2, '0')}`, setup: 'sitStand', activeMin: active, sitMin: Math.round((active - call) * 0.68), standMin: Math.round((active - call) * 0.3),
      callMin: call, callSitMin: Math.round(call * 0.6), callStandMin: Math.round(call * 0.4), callOtherMin: 0, calls: call ? 1 + (n % 2) : 0, breakMin: 38 + ((n * 13) % 30), glasses: 5 + (n % 4),
      shown: { stand: 12, move: 11, eyes: 4, long: 2, meal: 1, water: 7 },
      responses: { stand: { done: 9, kept: 2, snoozed: 1 }, move: { done: 10, snoozed: 1 }, eyes: { auto: 4 }, long: { done: 2 }, meal: { done: 1 }, water: { done: 6, auto: 1 } },
    }));
  }
  return list;
}

const history = days();
const answers = {
  'settings:get': () => ({ settings, defaults: DEFAULTS, paces: PACES, moves: MOVES, platform: 'darwin', version, isPackaged: true, projectUrl: '', updates: { state: 'idle', current: version } }),
  'pace:of': (_e, s) => paceOf(normalize(s)),
  'history:info': () => ({ days: history.length, since: history[0].date }),
  'history:report': (_e, kind) => ({ ...report(history, kind === 'month' ? 'month' : 'week', 0, NOW), setup: 'sitStand' }),
  'calls:info': () => ({ enabled: true, checked: true, available: true, detail: '', inCall: false, how: 'macOS' }),
  'shortcuts:info': () => ({}),
};

function open(file, width, height, load) {
  const win = new BrowserWindow({ width, height, useContentSize: true, show: false, frame: false, enableLargerThanScreen: true, webPreferences: { preload: path.join(SRC, 'preload.js'), sandbox: true, backgroundThrottling: false } });
  return win.loadFile(path.join(SRC, 'renderer', file), load).then(() => win);
}
const save = async (win, name) => fs.writeFileSync(path.join(OUT, `${name}.png`), (await win.webContents.capturePage()).toPNG());

async function settingsPages() {
  for (const [name, tab, before] of [
    ['settings', 'setup', ''],
    ['movements', 'breaks', `document.getElementById('builtIn').open = true; document.getElementById('ownMoves').closest('.card').scrollIntoView(); scrollBy(0, -56);`],
    ['history', 'history', `document.querySelector('.seg [data-kind="month"]').click();`],
  ]) {
    const win = await open('settings.html', 760, 720, { query: { tab } });
    await wait(400);
    await win.webContents.executeJavaScript(`(() => { ${before} })()`);
    await wait(500);
    await save(win, name);
    win.destroy();
  }
}

const SHOWN = 'standing-twist'; // reads well in a picture
const move = moveAt({ setup: 'sitStand', moves: { own: [], hidden: MOVES.map((m) => m.id).filter((id) => id !== SHOWN) } }, 0);

async function fullScreen() {
  const win = await open('break.html', 1200, 750);
  const reminder = { kind: 'move', title: 'Move for 2 minutes', lines: [move.text, 'Then lower the desk and sit.'], countdownSec: 120, pic: move.pic, keepGoing: { posture: 'stand', minutes: 10 } };
  const pres = presentation(reminder, settings);
  win.webContents.send('break:show', { reminder, pres, primary: true, sound: false, endsAt: Date.now() + 84000, snooze: { min: 5, choices: SNOOZE_CHOICES }, holdMs: 3000 });
  await wait(2600); // the stretch itself
  await save(win, 'full-screen');
  win.destroy();
}

/** A made-up desktop with the real pop-up: it comes up, the figure moves, the mouse clicks Done. */
async function animation() {
  const W = 800;
  const H = 450;
  const popup = await open('popup.html', 432, 200);
  let size = [432, 200];
  ipcMain.on('popup:resize', (_e, h) => {
    size = [432, Math.round(h)];
    popup.setContentSize(...size);
  });
  popup.webContents.send('popup:show', { sound: false, snooze: { min: 5, choices: SNOOZE_CHOICES }, reminder: { kind: 'move', title: 'Move for 2 minutes', lines: [move.text, 'Then lower the desk and sit.'], sticky: true, countdownSec: 120, pic: move.pic, keepGoing: { posture: 'stand', minutes: 10 } } });
  await wait(500);
  const doc = [62, 84, 45, 0, 78, 70, 88, 34, 0, 66, 80, 52].map((w) => `<i style="width:${w}%;opacity:${w ? 1 : 0}"></i>`).join('');
  const page = path.join(tmp, 'desk.html');
  const icon = fs.readFileSync(path.join(ROOT, 'assets', 'trayTemplate@2x.png')).toString('base64');
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; position: relative; background: linear-gradient(135deg, #31486b, #4b6a88 55%, #7d93a3); font: 12px system-ui; color: #fff; }
    .bar { height: 24px; background: rgb(10 16 28 / 0.55); display: flex; align-items: center; justify-content: flex-end; gap: 14px; padding: 0 14px; }
    .bar img { width: 16px; filter: invert(1); }
    .win { position: absolute; left: 60px; top: 56px; width: 520px; height: 330px; border-radius: 10px; background: #f7f8fa; box-shadow: 0 12px 40px rgb(0 0 0 / 0.35); }
    .win b { display: flex; gap: 6px; padding: 11px 12px; } .win b span { width: 10px; height: 10px; border-radius: 50%; background: #cfd4dc; }
    .win p { margin: 14px 44px; } .win i { display: block; height: 9px; margin: 0 0 12px; border-radius: 4px; background: #d9dde4; }
    #pop { position: absolute; right: 14px; bottom: 14px; width: 432px; border-radius: 10px; box-shadow: 0 10px 34px rgb(0 0 0 / 0.45); }
    #mouse { position: absolute; width: 20px; }
  </style><div class="bar"><img src="data:image/png;base64,${icon}"><span>Fri 11:28</span></div><div class="win"><b><span></span><span></span><span></span></b><p>${doc}</p></div>
  <img id="pop"><svg id="mouse" viewBox="0 0 20 28"><path d="M2 2v20l5-4 3.500 8 4-2-3.500-7.500h7z" fill="#111" stroke="#fff" stroke-width="1.600" stroke-linejoin="round"/></svg>`);
  const desk = new BrowserWindow({ width: W, height: H, useContentSize: true, show: false, frame: false, enableLargerThanScreen: true, webPreferences: { offscreen: { deviceScaleFactor: 1 } } });
  await desk.loadFile(page);
  const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const frames = [];
  const LENGTH = 8.4;
  const started = Date.now();
  const target = { x: W - 14 - 46, y: H - 14 - 26 };
  for (let t = 0; t < LENGTH; t = (Date.now() - started) / 1000) {
    const shot = await popup.webContents.capturePage();
    const come = ease((t - 0.7) / 0.35);
    const go = ease((t - 7.1) / 0.25);
    const m = ease((t - 5.6) / 1.1);
    const press = t > 6.9 && t < 7.1 ? 0.96 : 1;
    await desk.webContents.executeJavaScript(`(async () => { const p = document.getElementById('pop'); p.src = ${JSON.stringify(shot.toDataURL())}; await p.decode();
      p.style.opacity = ${come * (1 - go)}; p.style.transform = 'translateY(${(1 - come) * 24}px)';
      const m = document.getElementById('mouse'); m.style.left = '${330 + (target.x - 330) * m}px'; m.style.top = '${250 + (target.y - 250) * m}px'; m.style.transform = 'scale(${press})';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
    const file = path.join(tmp, `f${String(frames.length).padStart(3, '0')}.png`);
    fs.writeFileSync(file, (await desk.webContents.capturePage()).toPNG());
    frames.push({ file, t });
    await wait(Math.max(0, started + (t + 0.1) * 1000 - Date.now())); // about 10 a second
  }
  const list = frames.map((f, i) => `${f.file}\t${((frames[i + 1] ? frames[i + 1].t : LENGTH) - f.t).toFixed(3)}`);
  fs.writeFileSync(path.join(tmp, 'frames.txt'), list.join('\n'));
  const swift = path.join(tmp, 'gif.swift');
  fs.writeFileSync(swift, `import Foundation
import ImageIO
import UniformTypeIdentifiers
let a = CommandLine.arguments
let lines = try! String(contentsOfFile: a[1], encoding: .utf8).split(separator: "\\n").map { $0.split(separator: "\\t") }
let d = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[2]) as CFURL, UTType.gif.identifier as CFString, lines.count, nil)!
CGImageDestinationSetProperties(d, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
for l in lines {
  let s = CGImageSourceCreateWithURL(URL(fileURLWithPath: String(l[0])) as CFURL, nil)!
  CGImageDestinationAddImageFromSource(d, s, 0, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFUnclampedDelayTime: Double(l[1])!, kCGImagePropertyGIFDelayTime: Double(l[1])!]] as CFDictionary)
}
print(CGImageDestinationFinalize(d) ? "\\(lines.count) frames" : "failed")
`);
  console.log(execFileSync('swift', [swift, path.join(tmp, 'frames.txt'), path.join(OUT, 'reminder.gif')]).toString().trim());
  popup.destroy();
  desk.destroy();
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  if (app.dock) app.dock.hide();
  nativeTheme.themeSource = 'dark';
  for (const [channel, fn] of Object.entries(answers)) ipcMain.handle(channel, fn);
  fs.mkdirSync(OUT, { recursive: true });
  let code = 0;
  try {
    await settingsPages();
    await fullScreen();
    await animation();
  } catch (err) {
    console.error(err);
    code = 1;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(code);
});
