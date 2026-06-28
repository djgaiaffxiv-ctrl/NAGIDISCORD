const { app, BrowserWindow, ipcMain, session, screen, shell, Tray, Menu, nativeImage, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const Vault = require('./vault');

// Auto-update (solo en la app empaquetada). No rompe en desarrollo.
let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch (_) {}

const CONFIG_PATH = path.join(app.getPath('userData'), 'accounts.json');
const VAULT_PATH = path.join(app.getPath('userData'), 'vault.dat');
const SETTINGS_PATH = path.join(app.getPath('userData'), 'settings.json');
const REMEMBER_PATH = path.join(app.getPath('userData'), 'vault.key');

const vault = new Vault(VAULT_PATH);

// ---------- Recordar contrasena maestra (cifrada con DPAPI de Windows) ----------
function rememberPassword(pw) {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    fs.writeFileSync(REMEMBER_PATH, safeStorage.encryptString(pw));
    return true;
  } catch (_) { return false; }
}
function forgetPassword() {
  try { if (fs.existsSync(REMEMBER_PATH)) fs.unlinkSync(REMEMBER_PATH); } catch (_) {}
}
function readRemembered() {
  try {
    if (!fs.existsSync(REMEMBER_PATH) || !safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(fs.readFileSync(REMEMBER_PATH));
  } catch (_) { return null; }
}
function isRemembered() { return fs.existsSync(REMEMBER_PATH); }
function tryRememberedUnlock() {
  const pw = readRemembered();
  if (!pw) return false;
  return vault.unlock(pw).ok;
}

// Arranca oculto si Windows lo lanzo al iniciar sesion
const startHidden = process.argv.includes('--hidden');

// ---------- Ajustes ----------
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')); }
  catch (_) { return { autoStart: true }; } // por defecto: arrancar con Windows
}
function saveSettings(s) {
  try { fs.writeFileSync(SETTINGS_PATH, JSON.stringify(s, null, 2), 'utf8'); } catch (_) {}
}
let settings = loadSettings();

function applyAutoStart(enabled) {
  settings.autoStart = enabled;
  saveSettings(settings);
  const args = app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'];
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: process.execPath,
    args: enabled ? args : []
  });
}

let mainWindow = null;
let tray = null;
const popups = [];
const loginWindows = new Map();

// Script que lee la foto de perfil y el nombre del usuario logueado en Discord
const PROFILE_SCRIPT = `(() => {
  try {
    const sels = [
      'section[class*="panels"] img[src*="/avatars/"]',
      '[class*="avatarWrapper"] img[src*="/avatars/"]',
      'img[src*="cdn.discordapp.com/avatars/"]'
    ];
    let img = null;
    for (const s of sels) { const el = document.querySelector(s); if (el && el.src) { img = el; break; } }
    let name = null;
    const nameSels = ['section[class*="panels"] [class*="nameTag"]','[class*="nameTag"]','section[class*="panels"] [class*="title"]'];
    for (const s of nameSels) { const el = document.querySelector(s); if (el && el.textContent && el.textContent.trim()) { name = el.textContent.trim().split('\\n')[0]; break; } }
    return { avatar: img ? img.src : null, name: name };
  } catch (e) { return { avatar: null, name: null }; }
})();`;

// ---------- Persistencia de cuentas ----------
function loadAccounts() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const data = JSON.parse(raw);
    if (Array.isArray(data) && data.length) return data;
  } catch (_) {}
  // Cuenta por defecto
  return [{ id: 'cuenta-1', name: 'Cuenta 1', color: '#5865F2' }];
}

function saveAccounts(accounts) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(accounts, null, 2), 'utf8');
    return true;
  } catch (e) {
    console.error('No se pudo guardar accounts.json', e);
    return false;
  }
}

// ---------- Ventana principal ----------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0b0d13',
    title: 'NAGI DISCORD',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    show: !startHidden,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webviewTag: true
    }
  });

  mainWindow.loadFile('index.html');

  // Conceder permisos de notificacion a las sesiones de Discord
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    cb(true);
  });

  // Abrir enlaces externos / popups OAuth en el navegador del sistema
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://discord.com') || url.startsWith('https://discordapp.com')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

// ---------- Tray (icono en la bandeja) ----------
function createTray() {
  let img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.ico'));
  if (img.isEmpty()) {
    img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  }
  if (!img.isEmpty()) {
    img = img.resize({ width: 16, height: 16 });
  } else {
    img = nativeImage.createEmpty();
  }
  tray = new Tray(img);
  tray.setToolTip('NAGI DISCORD');
  buildTrayMenu();
  tray.on('double-click', () => { mainWindow.show(); mainWindow.focus(); });
}

function buildTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'Abrir NAGI DISCORD', click: () => { mainWindow.show(); mainWindow.focus(); } },
    { type: 'separator' },
    {
      label: 'Iniciar con Windows',
      type: 'checkbox',
      checked: !!settings.autoStart,
      click: (item) => { applyAutoStart(item.checked); }
    },
    {
      label: 'Olvidar contraseña del baúl',
      enabled: isRemembered(),
      click: () => {
        forgetPassword();
        vault.lock();
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('vault-changed');
        buildTrayMenu();
      }
    },
    { type: 'separator' },
    { label: 'Salir', click: () => { app.isQuitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu);
}

// ---------- Pop-up de mensaje ----------
function showPopup({ accountName, accountColor, title, body, icon }) {
  const display = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = display.workAreaSize;
  const W = 360, H = 120, MARGIN = 16;

  // Apilar verticalmente los popups activos
  const slot = popups.length;
  const x = sw - W - MARGIN;
  const y = sh - H - MARGIN - slot * (H + 10);

  const popup = new BrowserWindow({
    width: W,
    height: H,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  popup.setAlwaysOnTop(true, 'screen-saver');
  popup.loadFile('popup.html');

  popup.webContents.once('did-finish-load', () => {
    popup.webContents.send('popup-data', { id: popup.id, accountName, accountColor, title, body, icon });
    popup.showInactive();
  });

  popup._accountName = accountName;
  popups.push(popup);

  // Auto-cierre
  popup._timer = setTimeout(() => closePopup(popup), 9000);
}

function closePopup(popup) {
  if (popup._timer) clearTimeout(popup._timer);
  const idx = popups.indexOf(popup);
  if (idx !== -1) popups.splice(idx, 1);
  if (!popup.isDestroyed()) popup.close();
  // Reposicionar los restantes
  reflowPopups();
}

function findPopupById(id) {
  return popups.find(p => !p.isDestroyed() && p.id === id);
}

function reflowPopups() {
  const display = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = display.workAreaSize;
  const W = 360, H = 120, MARGIN = 16;
  popups.forEach((p, i) => {
    if (p.isDestroyed()) return;
    const x = sw - W - MARGIN;
    const y = sh - H - MARGIN - i * (H + 10);
    p.setBounds({ x, y, width: W, height: H });
  });
}

// ---------- IPC ----------
ipcMain.handle('get-accounts', () => loadAccounts());
ipcMain.handle('save-accounts', (e, accounts) => saveAccounts(accounts));

// ---------- Ventana de login por cuenta ----------
function openLoginWindow(account) {
  const existing = loginWindows.get(account.id);
  if (existing && !existing.isDestroyed()) { existing.focus(); return; }

  const win = new BrowserWindow({
    width: 520,
    height: 780,
    title: `Iniciar sesión — ${account.name}`,
    parent: mainWindow,
    backgroundColor: '#0b0d13',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      partition: `persist:nagi-discord-${account.id}`,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  loginWindows.set(account.id, win);
  win.loadURL('https://discord.com/login');

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://discord.com') || url.startsWith('https://discordapp.com')) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });

  let captured = false;
  let tries = 0;
  const tryCapture = async () => {
    if (captured || win.isDestroyed()) return;
    tries++;
    try {
      const info = await win.webContents.executeJavaScript(PROFILE_SCRIPT, true);
      if (info && info.avatar) {
        captured = true;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('account-profile', { id: account.id, avatar: info.avatar, name: info.name });
        }
        setTimeout(() => { if (!win.isDestroyed()) win.close(); }, 1400);
        return;
      }
    } catch (_) {}
    if (tries < 60) setTimeout(tryCapture, 1500);
  };
  win.webContents.on('did-finish-load', () => setTimeout(tryCapture, 1500));
  win.on('closed', () => loginWindows.delete(account.id));
}

ipcMain.on('open-login', (e, account) => openLoginWindow(account));

// ---------- Baul cifrado ----------
ipcMain.handle('vault-status', () => ({ exists: vault.exists(), unlocked: vault.isUnlocked(), remembered: isRemembered() }));
ipcMain.handle('vault-create', (e, password, remember) => {
  const r = vault.create(password);
  if (r.ok) { if (remember) rememberPassword(password); else forgetPassword(); buildTrayMenu(); }
  return r;
});
ipcMain.handle('vault-unlock', (e, password, remember) => {
  const r = vault.unlock(password);
  if (r.ok) { if (remember) rememberPassword(password); else forgetPassword(); buildTrayMenu(); }
  return r;
});
ipcMain.handle('vault-try-remembered', () => ({ ok: tryRememberedUnlock() }));
ipcMain.handle('vault-forget', () => { forgetPassword(); vault.lock(); buildTrayMenu(); return { ok: true }; });
ipcMain.handle('vault-lock', () => { vault.lock(); return { ok: true }; });
ipcMain.handle('vault-change-password', (e, oldP, newP) => {
  const r = vault.changePassword(oldP, newP);
  if (r.ok && isRemembered()) rememberPassword(newP);
  return r;
});
ipcMain.handle('vault-has', (e, accountId) => vault.hasEntry(accountId));
ipcMain.handle('vault-set', (e, accountId, email, password) => vault.setCredentials(accountId, email, password));
ipcMain.handle('vault-get', (e, accountId) => vault.getCredentials(accountId));
ipcMain.handle('vault-delete', (e, accountId) => vault.deleteCredentials(accountId));

ipcMain.on('show-popup', (e, data) => showPopup(data));

// Click en un popup -> abrir app y enfocar esa cuenta
ipcMain.on('popup-click', (e, id) => {
  const popup = findPopupById(id);
  const accountName = popup ? popup._accountName : null;
  mainWindow.show();
  mainWindow.focus();
  if (accountName) mainWindow.webContents.send('focus-account', accountName);
  if (popup) closePopup(popup);
});

// Cerrar un popup (boton X o auto)
ipcMain.on('popup-close', (e, id) => {
  const popup = findPopupById(id);
  if (popup) closePopup(popup);
});

ipcMain.on('update-badge', (e, total) => {
  if (process.platform === 'win32' && mainWindow) {
    if (total > 0) mainWindow.flashFrame(true);
    else mainWindow.flashFrame(false);
  }
  if (tray) tray.setToolTip(total > 0 ? `NAGI DISCORD - ${total} sin leer` : 'NAGI DISCORD');
});

// ---------- App lifecycle ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
  });

  app.whenReady().then(() => {
    applyAutoStart(settings.autoStart);
    createWindow();
    createTray();
    if (autoUpdater && app.isPackaged) {
      autoUpdater.autoDownload = true;
      autoUpdater.on('error', (err) => console.error('autoUpdater', err && err.message));
      try { autoUpdater.checkForUpdatesAndNotify(); } catch (_) {}
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  // No salir: queda en la bandeja
});
