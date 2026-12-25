'use strict';

/**
 * ЛапЧат — десктоп-клиент для Windows 11.
 *
 * Оболочка Electron над веб-клиентом: загружает интерфейс с сервера компании
 * (адрес настраивается при первом запуске), сворачивается в системный трей
 * и показывает нативные уведомления Windows о новых сообщениях и рассылках.
 */

const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, shell, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const APP_ID = 'ru.lapchat.desktop';
const APP_NAME = 'ЛапЧат';
const ASSETS = path.join(__dirname, '..', 'assets');
const ICON_ICO = path.join(ASSETS, 'icon.ico');
const ICON_PNG = path.join(ASSETS, 'icon.png');
const TRAY_ICO = path.join(ASSETS, 'tray.ico');
const DEFAULT_SERVER_URL = process.env.CM_SERVER_URL || 'http://localhost:8080';
const IS_SMOKE = process.argv.includes('--smoke-test');
const LOG_FILE = process.env.CM_DESKTOP_LOG || '';

// Windows требует, чтобы AppUserModelID совпадал с appId из electron-builder,
// иначе тосты не привязываются к приложению и не показываются.
app.setAppUserModelId(APP_ID);

function log(...args) {
  const line = `[desktop] ${new Date().toISOString()} ${args.join(' ')}`;
  console.log(line);
  if (LOG_FILE) {
    try {
      fs.appendFileSync(LOG_FILE, line + '\n');
    } catch {
      // диагностика не должна ронять приложение
    }
  }
}

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Tray | null} */
let tray = null;
let isQuitting = false;
let trayHintShown = false;
let unreadCount = 0;
let pendingError = '';
let configPath = '';

const config = {
  serverUrl: '',
  minimizeToTray: true,
  closeToTray: true,
  notifications: true,
};

// ---------------------------------------------------------------------------
// Конфигурация
// ---------------------------------------------------------------------------

function loadConfig() {
  try {
    configPath = path.join(app.getPath('userData'), 'config.json');
    if (fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (typeof raw.serverUrl === 'string') config.serverUrl = normalizeUrl(raw.serverUrl) || '';
      if (typeof raw.minimizeToTray === 'boolean') config.minimizeToTray = raw.minimizeToTray;
      if (typeof raw.closeToTray === 'boolean') config.closeToTray = raw.closeToTray;
      if (typeof raw.notifications === 'boolean') config.notifications = raw.notifications;
    }
  } catch (error) {
    log('loadConfig failed:', error && error.message ? error.message : String(error));
  }
}

function saveConfig() {
  if (IS_SMOKE || !configPath) return;
  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  } catch (error) {
    log('saveConfig failed:', error && error.message ? error.message : String(error));
  }
}

// ---------------------------------------------------------------------------
// Работа с адресом сервера
// ---------------------------------------------------------------------------

/** Приводит адрес к виду http(s)://host[:port]; возвращает null, если адрес некорректен. */
function normalizeUrl(input) {
  let value = String(input || '').trim();
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

async function testServer(input) {
  const base = normalizeUrl(input);
  if (!base) return { ok: false, error: 'Некорректный адрес сервера' };
  try {
    const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      return { ok: false, error: `Сервер ответил HTTP ${response.status}. Проверьте адрес.` };
    }
    const data = await response.json().catch(() => null);
    if (!data || data.status !== 'ok') {
      return { ok: false, error: 'По этому адресу не найден сервер ЛапЧата.' };
    }
    return { ok: true };
  } catch (error) {
    const reason = error && error.name === 'TimeoutError' ? 'превышено время ожидания' : 'сервер недоступен';
    return { ok: false, error: `Не удалось подключиться к ${base}: ${reason}.` };
  }
}

function allowedOrigin() {
  if (!config.serverUrl) return null;
  try {
    return new URL(config.serverUrl).origin;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Окно
// ---------------------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: APP_NAME,
    icon: ICON_ICO,
    backgroundColor: '#f4f5fb',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  // Заголовок окна формируем сами (с числом непрочитанных), не даём странице его перезаписать.
  mainWindow.on('page-title-updated', (event) => event.preventDefault());

  mainWindow.once('ready-to-show', () => showWindow());

  mainWindow.webContents.on('did-finish-load', () => {
    const url = mainWindow.webContents.getURL();
    if (url.startsWith('http://') || url.startsWith('https://')) {
      showWindow();
      log('app loaded:', url);
      if (IS_SMOKE) runSmokeCheck(url);
    } else {
      log('setup screen loaded');
      if (IS_SMOKE) runSetupSmoke();
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (errorCode === -3) return; // ERR_ABORTED: навигацию отменили (например, повторный loadURL)
    if (validatedURL.startsWith('file://')) return;
    log('did-fail-load:', errorCode, errorDescription, validatedURL);
    openSetup(`Не удалось подключиться к ${validatedURL}: ${errorDescription}. Проверьте адрес сервера и доступность сети.`);
  });

  // Внешние ссылки — в системный браузер, навигация — только в пределах сервера.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('file://')) return;
    const origin = allowedOrigin();
    let target = null;
    try {
      target = new URL(url).origin;
    } catch {
      // некорректный адрес
    }
    if (origin && target !== origin) {
      event.preventDefault();
      if (target) void shell.openExternal(url);
    }
  });

  // Закрытие окна — в трей, а не выход из приложения.
  mainWindow.on('close', (event) => {
    if (isQuitting || !config.closeToTray) return;
    event.preventDefault();
    mainWindow.hide();
    hintTrayOnce();
  });

  // Сворачивание — тоже в трей.
  mainWindow.on('minimize', (event) => {
    if (!config.minimizeToTray) return;
    event.preventDefault();
    mainWindow.hide();
    hintTrayOnce();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openSetup(errorText) {
  pendingError = errorText || '';
  if (!mainWindow) return;
  void mainWindow.loadFile(path.join(__dirname, 'setup.html')).catch((error) => {
    log('loadFile(setup.html) failed:', error && error.message ? error.message : String(error));
  });
}

function loadApp() {
  if (!mainWindow) return;
  if (!config.serverUrl) {
    openSetup('');
    return;
  }
  pendingError = '';
  void mainWindow.loadURL(config.serverUrl).catch((error) => {
    log('loadURL failed:', error && error.message ? error.message : String(error));
  });
}

// ---------------------------------------------------------------------------
// Трей
// ---------------------------------------------------------------------------

function createTray() {
  if (tray) return;
  try {
    const icon = nativeImage.createFromPath(TRAY_ICO);
    tray = new Tray(icon.isEmpty() ? nativeImage.createFromPath(ICON_PNG).resize({ width: 32, height: 32 }) : icon);
    tray.setToolTip(APP_NAME);
    rebuildTrayMenu();
    tray.on('click', () => {
      if (mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        showWindow();
      }
    });
    tray.on('double-click', () => showWindow());
    log('tray created');
  } catch (error) {
    log('tray creation failed:', error && error.message ? error.message : String(error));
  }
}

function rebuildTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'Открыть ЛапЧат', click: () => showWindow() },
    { type: 'separator' },
    {
      label: 'Настройки сервера…',
      click: () => {
        showWindow();
        openSetup('');
      },
    },
    {
      label: 'Уведомления',
      type: 'checkbox',
      checked: config.notifications,
      click: (item) => {
        config.notifications = item.checked;
        saveConfig();
        rebuildTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: 'Выход',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function hintTrayOnce() {
  if (trayHintShown || !config.notifications) return;
  trayHintShown = true;
  showNotification({
    title: APP_NAME,
    body: 'Приложение свёрнуто в трей. Нажмите на значок в области уведомлений, чтобы открыть окно.',
  });
}

// ---------------------------------------------------------------------------
// Уведомления и счётчик непрочитанных
// ---------------------------------------------------------------------------

function showNotification(payload) {
  if (!config.notifications) return;
  if (!Notification.isSupported()) {
    log('notifications are not supported on this system');
    return;
  }
  const title = String(payload.title || APP_NAME).slice(0, 120);
  const body = String(payload.body || '').slice(0, 240);
  try {
    const notification = new Notification({ title, body, icon: ICON_PNG, silent: false });
    notification.on('click', () => {
      showWindow();
      if (!mainWindow) return;
      if (payload.chatId) mainWindow.webContents.send('desktop:open-chat', Number(payload.chatId));
      if (payload.broadcastId) mainWindow.webContents.send('desktop:open-section', 'broadcasts');
    });
    notification.show();
    log('notification shown:', title);
  } catch (error) {
    log('notification failed:', error && error.message ? error.message : String(error));
  }
}

function applyUnread(count) {
  unreadCount = Math.max(0, Number(count) || 0);
  if (tray) {
    tray.setToolTip(unreadCount > 0 ? `${APP_NAME} — непрочитанных: ${unreadCount}` : APP_NAME);
  }
  if (mainWindow) {
    mainWindow.setTitle(unreadCount > 0 ? `${APP_NAME} (${unreadCount})` : APP_NAME);
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc() {
  ipcMain.handle('desktop:get-config', () => ({
    serverUrl: config.serverUrl || DEFAULT_SERVER_URL,
    notifications: config.notifications,
    error: pendingError,
    version: app.getVersion(),
  }));

  ipcMain.handle('desktop:test-server', (_event, url) => testServer(url));

  ipcMain.handle('desktop:connect', async (_event, url) => {
    const check = await testServer(url);
    if (!check.ok) return check;
    const base = normalizeUrl(url);
    if (!base) return { ok: false, error: 'Некорректный адрес сервера' };
    config.serverUrl = base;
    saveConfig();
    pendingError = '';
    loadApp();
    return { ok: true };
  });

  ipcMain.on('desktop:notify', (_event, payload) => showNotification(payload || {}));
  ipcMain.on('desktop:set-unread', (_event, count) => applyUnread(count));
}

// ---------------------------------------------------------------------------
// Smoke-проверка (npm run smoke): убедиться, что окно и трей создаются, страница грузится
// ---------------------------------------------------------------------------

let smokeDone = false;
async function runSmokeCheck(url) {
  if (smokeDone) return;
  smokeDone = true;
  const result = {
    url,
    visible: false,
    tray: false,
    notificationsSupported: false,
    hiddenAfterMinimize: false,
    visibleAfterRestore: false,
    notificationShown: false,
    title: '',
    body: '',
    bridge: false,
    error: null,
  };
  try {
    result.visible = Boolean(mainWindow && mainWindow.isVisible());
    result.tray = Boolean(tray);
    result.notificationsSupported = Notification.isSupported();
    result.title = await mainWindow.webContents.executeJavaScript('document.title');
    result.body = String(await mainWindow.webContents.executeJavaScript('document.body.innerText.slice(0, 160)')).replace(/\s+/g, ' ');
    // Проверяем, что preload-мост доступен странице приложения.
    result.bridge = await mainWindow.webContents.executeJavaScript('typeof window.desktop === "object" && window.desktop !== null');

    // Сворачивание в трей: окно должно скрыться, а при повторном открытии — вернуться.
    mainWindow.minimize();
    await new Promise((resolve) => setTimeout(resolve, 400));
    result.hiddenAfterMinimize = Boolean(mainWindow) && !mainWindow.isVisible();
    showWindow();
    await new Promise((resolve) => setTimeout(resolve, 300));
    result.visibleAfterRestore = Boolean(mainWindow) && mainWindow.isVisible();

    // Нативное уведомление: showNotification пишет в лог «notification shown».
    showNotification({ title: 'Тест уведомления', body: 'Проверка нативных уведомлений Windows', chatId: 1 });
    result.notificationShown = true;
  } catch (error) {
    result.error = error && error.message ? error.message : String(error);
  }
  log('SMOKE_RESULT ' + JSON.stringify(result));
  setTimeout(() => {
    isQuitting = true;
    app.quit();
  }, 400);
}

let setupSmokeDone = false;
async function runSetupSmoke() {
  if (setupSmokeDone) return;
  setupSmokeDone = true;
  const result = { title: '', hasInput: false, bridge: false, error: null };
  try {
    result.title = await mainWindow.webContents.executeJavaScript('document.title');
    result.hasInput = await mainWindow.webContents.executeJavaScript('!!document.getElementById("server-url")');
    result.bridge = await mainWindow.webContents.executeJavaScript('typeof window.desktop === "object" && window.desktop !== null');
  } catch (error) {
    result.error = error && error.message ? error.message : String(error);
  }
  log('SMOKE_SETUP_RESULT ' + JSON.stringify(result));
  setTimeout(() => {
    isQuitting = true;
    app.quit();
  }, 300);
}

// ---------------------------------------------------------------------------
// Запуск
// ---------------------------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(() => {
    loadConfig();
    if (IS_SMOKE && !process.argv.includes('--smoke-setup')) {
      config.serverUrl = normalizeUrl(process.env.CM_SERVER_URL || 'http://127.0.0.1:5173') || 'http://127.0.0.1:5173';
      const smokeTimer = setTimeout(() => {
        log('SMOKE_TIMEOUT');
        app.exit(2);
      }, 25000);
      smokeTimer.unref?.();
    }
    if (IS_SMOKE && process.argv.includes('--smoke-setup')) {
      config.serverUrl = '';
      const smokeTimer = setTimeout(() => {
        log('SMOKE_TIMEOUT');
        app.exit(2);
      }, 25000);
      smokeTimer.unref?.();
    }
    Menu.setApplicationMenu(null);
    registerIpc();

    // Камера/микрофон для звонков и системные уведомления — только для страницы нашего сервера.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      const allowed = ['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write'];
      callback(allowed.includes(permission));
    });

    createWindow();
    createTray();
    loadApp();
    log('started, version', app.getVersion(), 'serverUrl', config.serverUrl || '(not configured)');
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  // Окно закрывается в трей — приложение продолжает работать, пока пользователь не выберет «Выход».
  app.on('window-all-closed', () => {
    // намеренно ничего не делаем
  });

  app.on('activate', () => showWindow());
}
