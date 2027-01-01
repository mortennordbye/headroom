'use strict';

// Desktop wrapper. It runs the *same* Express server as the Docker image in a
// child process and points a window at it — no second data path, no fork of the
// API. The only things that differ are where the data lives (the OS app-data
// dir instead of a volume) and that the listener is loopback-only.

const { app, BrowserWindow, clipboard, dialog, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const { execFile, fork } = require('child_process');
const { promisify } = require('util');
const {
  findUpdate, homebrewPrefix, LATEST_PAGE, BREW_UPGRADE, BREW_REINSTALL, ARM_BREW_PREFIX,
} = require('./update');
const { APP_BUNDLE, translocatedFrom, moveOffer, bundleInfo, moveProblem } = require('./moveApp');
const { SCHEME, callbackPath, findDeepLink } = require('./deepLink');
const { settlePage, pageWouldAskToStay, createCloseGuard } = require('./closeGuard');

const SERVER_ENTRY = path.join(__dirname, 'server', 'index.js');
const DATA_DIR = path.join(app.getPath('userData'), 'data');
// Deliberately outside DATA_DIR: that folder is the user's financial data, and
// what it holds is what the backups and the export promise to hold.
const UPDATE_STATE = path.join(app.getPath('userData'), 'update-state.json');
// Where Electron puts the app when it moves itself (macOS).
const MOVE_TARGET = path.join('/Applications', APP_BUNDLE);
const HOST = '127.0.0.1';
// A fixed default port keeps the app's origin (and so its browser storage)
// stable across launches. Falls forward if something else already holds the
// port. The bank link does not depend on it: it comes back over headroom://.
const FIRST_PORT = 3737;
const PORT_TRIES = 20;
// Mirrors --bg in src/index.css so the window doesn't flash white before the
// SPA paints.
const BACKGROUND = '#0E100D';
// Shown until the server answers, so a slow start doesn't look like a frozen window.
const SPLASH = `data:text/html,${encodeURIComponent(
  `<!doctype html><title>Headroom</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:${BACKGROUND};color:#9A9C8C;font:14px -apple-system,system-ui,sans-serif">Starting Headroom…`,
)}`;

let serverProcess = null;
let mainWindow = null;
let origin = null;
let serverReady = false;
let failed = false;
// Holds the first window close (and so a quit) until the page has saved.
const closeGuard = createCloseGuard({
  settle: () => (mainWindow && !mainWindow.isDestroyed() && serverReady ? settlePage(mainWindow.webContents) : Promise.resolve()),
  closeWindow: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close(); },
  quitApp: () => app.quit(),
});
// A bank return that arrived before the server was up (it can start the app).
let pendingCallback = null;

// One error dialog, then out. Guarded because a dead server trips both the exit
// handler and the readiness timeout.
function fatal(message) {
  // The window is up during startup, so quitting then is ordinary. It kills the
  // server, which the readiness wait must not report as a failure to start.
  if (failed || closeGuard.quitting) return;
  failed = true;
  if (serverProcess) serverProcess.kill();
  dialog.showErrorBox('Headroom could not start', message);
  app.exit(1);
}

function portAvailable(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, HOST);
  });
}

async function pickPort() {
  for (let port = FIRST_PORT; port < FIRST_PORT + PORT_TRIES; port += 1) {
    if (await portAvailable(port)) return port;
  }
  return null;
}

function startServer(port) {
  serverProcess = fork(SERVER_ENTRY, [], {
    // No cwd override: in the packaged app the server lives inside app.asar,
    // which is not a real directory, and spawn would fail with ENOTDIR. The
    // server resolves every path from __dirname or DATA_DIR anyway.
    env: {
      ...process.env,
      // fork() re-launches this binary; without this it would boot a second
      // copy of the Electron app instead of a plain Node process.
      ELECTRON_RUN_AS_NODE: '1',
      DATA_DIR,
      BIND_HOST: HOST,
      // Serve only the loopback address the window loads, even with the
      // password on (a DNS-rebinding guard; see the Host check in server/index.js).
      ALLOWED_HOSTS: HOST,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  serverProcess.stdout.on('data', (chunk) => process.stdout.write(`[server] ${chunk}`));
  serverProcess.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
  serverProcess.on('exit', (code) => {
    serverProcess = null;
    if (!closeGuard.quitting) fatal(`The Headroom server stopped unexpectedly (exit code ${code}).`);
  });
}

async function waitForServer(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!serverProcess) return false; // it died — its exit handler reports why
    try {
      const res = await fetch(`${origin}/healthz`);
      if (res.ok) return true;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: BACKGROUND,
    title: 'Headroom',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  // Anything that isn't the local app — a bank's BankID page, an outbound link —
  // belongs in the user's real browser, not inside this window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(origin)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
  // The page asks to stay (beforeunload) when its newest edit can't be saved
  // before it goes. Electron would then cancel the close or quit without a word,
  // so ask here, as a browser does. preventDefault() means: leave anyway.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      title: 'Unsaved changes',
      message: 'Your latest changes are not saved yet',
      detail: 'If you leave now, they may be lost.',
      buttons: ['Leave', 'Stay'],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice === 0) event.preventDefault();
    // Stay: the close or quit is off, so a later server crash must report again.
    else closeGuard.stay();
  });
  closeGuard.reset();
  mainWindow.on('close', (event) => closeGuard.onClose(event));
  mainWindow.on('closed', () => { mainWindow = null; });
  // At launch the window is up before the server is, and start() moves it on.
  mainWindow.loadURL(serverReady ? origin : SPLASH);
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(UPDATE_STATE, 'utf8')) ?? {};
  } catch {
    return {}; // no file yet, or it got mangled — either way, nothing is remembered
  }
}

function rememberInState(change) {
  try {
    fs.writeFileSync(UPDATE_STATE, `${JSON.stringify({ ...readState(), ...change })}\n`);
  } catch (err) {
    // Worst case the prompt comes back next launch. Not worth a second dialog.
    console.error(`[update] could not save the choice: ${err.message}`);
  }
}

// Once per launch, after the window is up so a slow API call never delays the
// start. Silent unless there is genuinely something newer.
async function checkForUpdate() {
  // In development app.getVersion() is desktop/package.json's, which trails the
  // released tag between releases — every `npm start` would nag.
  if (!app.isPackaged) return;
  const current = app.getVersion();
  const version = await findUpdate({ currentVersion: current, skippedVersion: readState().skippedVersion ?? null });
  if (!version || !mainWindow || mainWindow.isDestroyed()) return;
  // A brew install is updated through brew, not a fresh download.
  const brew = homebrewPrefix({ platform: process.platform, exists: fs.existsSync }) !== null;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Update available',
    message: `Headroom ${version} is available`,
    detail: brew
      ? `You have ${current}. Quit Headroom and run this in Terminal:\n\n${BREW_UPGRADE}\n\nYour data stays untouched.`
      : `You have ${current}. Installing the new version over this one leaves your data untouched.`,
    buttons: [brew ? 'Copy command' : 'Download', 'Later', 'Skip this version'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) {
    if (brew) clipboard.writeText(BREW_UPGRADE);
    else shell.openExternal(LATEST_PAGE);
  }
  if (response === 2) rememberInState({ skippedVersion: version });
}

// The Intel build runs on an Apple chip through Rosetta, which makes everything
// slower. Nothing tells the user that happened, so say it here. Returns whether it
// did: the page it links to is the latest release, so an update prompt would be a
// second dialog offering the same download.
async function warnIfTranslated() {
  if (!app.isPackaged || process.platform !== 'darwin' || !app.runningUnderARM64Translation) return false;
  if (!mainWindow || mainWindow.isDestroyed() || readState().rosettaNoticeDismissed) return false;
  // The Apple Silicon brew fetches the arm64 build on a reinstall. The Intel brew
  // in /usr/local would fetch the Intel build again, so it keeps the download.
  const brew = homebrewPrefix({ platform: process.platform, exists: fs.existsSync }) === ARM_BREW_PREFIX;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Wrong version for this Mac',
    message: 'This is the Intel version of Headroom',
    detail: brew
      ? `Your Mac has an Apple chip, so this version runs slower than it should. Quit Headroom and run this in Terminal:\n\n${BREW_REINSTALL}\n\nYour data stays untouched.`
      : 'Your Mac has an Apple chip, so this version runs slower than it should. Download the file ending in -arm64.dmg and install it over this one. Your data stays untouched.',
    buttons: [brew ? 'Copy command' : 'Download', 'Later', "Don't show again"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) {
    if (brew) clipboard.writeText(BREW_REINSTALL);
    else shell.openExternal(LATEST_PAGE);
  }
  if (response === 2) rememberInState({ rosettaNoticeDismissed: true });
  return true;
}

function canWrite(target) {
  try {
    fs.accessSync(target, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function onReadOnlyVolume(target) {
  try {
    fs.accessSync(target, fs.constants.W_OK);
    return false;
  } catch (err) {
    return err.code === 'EROFS';
  }
}

// <bundle>/Contents/MacOS/Headroom
function runningBundle() {
  return path.resolve(process.execPath, '..', '..', '..');
}

// Electron trashes the old copy before it copies, so a full disk would cost the
// user that copy. `du` and not fs: Electron's fs shows app.asar as a folder.
async function fitsInApplications() {
  const { stdout } = await promisify(execFile)('/usr/bin/du', ['-sk', runningBundle()]);
  const { bavail, bsize } = fs.statfsSync('/Applications');
  return bavail * bsize > parseInt(stdout, 10) * 1024;
}

// The facts moveOffer() decides on.
async function findMoveOffer() {
  const bundlePath = runningBundle();
  let mountOutput = '';
  if (bundlePath.includes('/AppTranslocation/')) {
    mountOutput = (await promisify(execFile)('/sbin/mount')).stdout;
  }
  let installed = null;
  if (fs.existsSync(MOVE_TARGET)) {
    installed = { id: null, version: null };
    try {
      installed = bundleInfo(fs.readFileSync(path.join(MOVE_TARGET, 'Contents', 'Info.plist'), 'utf8'));
    } catch {
      // Not readable: moveOffer() leaves such a copy alone.
    }
  }
  return moveOffer({
    bundlePath,
    readOnly: onReadOnlyVolume(bundlePath),
    translocatedSource: translocatedFrom(bundlePath, mountOutput),
    homebrew: homebrewPrefix({ platform: process.platform, exists: fs.existsSync }) !== null,
    canWrite: canWrite('/Applications') && (!installed || canWrite(MOVE_TARGET)),
    inHomeApplications: fs.existsSync(path.join(app.getPath('home'), 'Applications', APP_BUNDLE)),
    installed,
    currentVersion: app.getVersion(),
  });
}

// Running from the disk image is slow, and nothing tells the user that the app
// should be moved first. Returns whether it asked, so that no other dialog follows.
async function offerMove() {
  if (!app.isPackaged || process.platform !== 'darwin' || app.isInApplicationsFolder()) return false;
  if (readState().moveNoticeDismissed) return false;
  const offer = await findMoveOffer();
  if (!offer || !mainWindow || mainWindow.isDestroyed()) return false;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Move to Applications',
    message: offer.replaces
      ? `Replace Headroom ${offer.replaces} in your Applications folder?`
      : 'Move Headroom to your Applications folder?',
    detail: offer.replaces
      ? `You opened ${app.getVersion()} from outside the Applications folder, so it starts slower than it should. Headroom can move itself there and open again. The old version goes to the Trash. Your data stays untouched.`
      : 'You opened it from outside that folder, so it starts slower than it should. Headroom can move itself there and open again. Your data stays untouched.',
    buttons: [offer.replaces ? 'Replace' : 'Move', 'Later', "Don't show again"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) await moveToApplications(offer);
  if (response === 2) rememberInState({ moveNoticeDismissed: true });
  return true;
}

function inode(target) {
  return fs.statSync(target, { throwIfNoEntry: false })?.ino ?? null;
}

// On success Electron quits the app the ordinary way, so closeGuard saves the page
// and will-quit stops the server. The new copy is opened only when this process is
// gone, so the single-instance lock is free by then.
async function moveToApplications({ replaces }) {
  const before = inode(MOVE_TARGET);
  let reason = 'error';
  try {
    const fits = await fitsInApplications();
    // Save first, and check last. Staying in the unsaved-changes dialog after the
    // move would leave Electron waiting, and Headroom would open again at some later quit.
    const page = mainWindow.webContents;
    await settlePage(page);
    if (!fits) {
      reason = 'space';
    } else if (await pageWouldAskToStay(page)) {
      reason = 'unsaved';
    } else {
      if (closeGuard.quitting) return; // the user quit while the page was saving
      const moved = app.moveToApplicationsFolder({
        // The user said yes to replacing one older copy that was not running. A copy
        // that runs, or that appeared while the dialog was open, is left alone.
        conflictHandler: (type) => {
          if (type === 'exists' && replaces) return true;
          reason = type === 'existsAndRunning' ? 'running' : 'exists';
          return false;
        },
      });
      if (moved) return;
    }
  } catch (err) {
    console.error(`[move] ${err.message}`);
  }
  if (closeGuard.quitting || !mainWindow || mainWindow.isDestroyed()) return;
  await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Move to Applications',
    message: 'Headroom was not moved',
    detail: `${moveProblem({ reason, before, after: inode(MOVE_TARGET) })}\n\nYou can keep using Headroom from here. Your data stays untouched.`,
    buttons: ['OK'],
  });
}

async function start() {
  const port = await pickPort();
  if (!port) {
    return fatal(`No free port between ${FIRST_PORT} and ${FIRST_PORT + PORT_TRIES - 1}.`);
  }
  origin = `http://${HOST}:${port}`;
  // The SPA registers a service worker for the browser/PWA build. Here it buys
  // nothing (the assets are already local) and only adds the stale-shell failure
  // mode after an app update, so drop any registration left by a previous run.
  const cleared = session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] });
  // Show the window now: a slow or cold start should look like an app starting,
  // not a Dock icon that seems to do nothing.
  createWindow();
  startServer(port);
  const [ready] = await Promise.all([waitForServer(), cleared]);
  if (!ready) return fatal('The Headroom server did not start in time.');
  serverReady = true;
  const callback = pendingCallback && (await bankLinkPending()) ? pendingCallback : null;
  pendingCallback = null;
  if (mainWindow) mainWindow.loadURL(callback ? `${origin}${callback}` : origin);
  // Not awaited: the app is usable while this runs, and a failure here must not
  // reach start()'s catch, which treats what it gets as fatal.
  // At most one of them asks. The Intel notice comes first: it wants another
  // download, so moving this one would be wasted.
  warnIfTranslated()
    // Not in the middle of a bank link: the move restarts the app.
    .then((asked) => asked || (callback ? false : offerMove().catch((err) => {
      console.error(`[move] offer failed: ${err.message}`);
      return false;
    })))
    .then((asked) => (asked ? null : checkForUpdate()))
    .catch((err) => console.error(`[update] check failed: ${err.message}`));
}

// Any web page can open a headroom:// address. Act on one only while a bank link
// is in progress, so a stray address cannot reload the window. Asked through the
// window's session, so the sign-in cookie goes along when the app has a password.
async function bankLinkPending() {
  try {
    const res = await session.defaultSession.fetch(`${origin}/api/bank/status`);
    return res.ok && (await res.json()).pendingLink === true;
  } catch {
    return false;
  }
}

// The bank link ends on an https relay page (Enable Banking accepts no other
// redirect), which opens headroom://bank-callback?code=…&state=…. Pass that to
// the server's callback route on whatever port it runs on now; the server
// finishes the link and lands the window on Settings.
async function openBankReturn(raw) {
  const target = callbackPath(raw);
  if (!target) return;
  if (!serverReady) {
    pendingCallback = target; // start() loads it once the server answers
    return;
  }
  if (!(await bankLinkPending())) return;
  if (!mainWindow) createWindow();
  mainWindow.loadURL(`${origin}${target}`);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

// In development Electron runs as `electron .`, so Windows must be told to pass
// the app path along, or the OS would start a bare Electron.
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient(SCHEME);
}

// macOS delivers the address as an event, also when it starts the app. Bound
// before `ready`, or the launch event is missed.
app.on('open-url', (event, url) => {
  event.preventDefault();
  openBankReturn(url);
});

// A second instance would open a second server against the same SQLite file.
// Focus the running window instead.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Windows and Linux start a second instance with the address in argv.
  app.on('second-instance', (_event, argv) => {
    const link = findDeepLink(argv);
    if (link) return openBankReturn(link);
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  // When the address starts the app on Windows or Linux, it is in this argv.
  const launchLink = findDeepLink(process.argv);
  if (launchLink) openBankReturn(launchLink);
  // Without the catch, a throw in start() is an unhandled rejection: no window,
  // no error, nothing for the user to act on.
  app.whenReady().then(start).catch((err) => fatal(String((err && err.message) || err)));
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (!mainWindow && origin) createWindow();
});
app.on('before-quit', () => closeGuard.beforeQuit());
app.on('will-quit', () => {
  if (serverProcess) serverProcess.kill();
});
