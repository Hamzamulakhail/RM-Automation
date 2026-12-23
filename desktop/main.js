const path = require('node:path');
const { app, BrowserWindow, Menu, ipcMain, shell, session } = require('electron');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null;
}

const APP_URL = 'https://mulakhail.rmautomation.workers.dev';
const ALLOWED_ORIGIN = new URL(APP_URL).origin;
const PERSIST_PARTITION = 'persist:rmautomation';
const ICON_PATH = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

app.setAppUserModelId('com.rmautomation.desktop');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let updateDownloaded = false;
let updateCheckTimer = null;

function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function safeOpenExternal(rawUrl) {
  if (!isSafeExternalUrl(rawUrl)) return false;
  shell.openExternal(String(rawUrl));
  return true;
}

function sendUpdateEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:update-event', payload);
  }
}

function setupAutoUpdater() {
  if (!autoUpdater || !app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;

  autoUpdater.on('checking-for-update', () => {
    sendUpdateEvent({ status: 'checking' });
  });

  autoUpdater.on('update-available', (info) => {
    sendUpdateEvent({ status: 'available', version: info?.version || '' });
  });

  autoUpdater.on('update-not-available', () => {
    sendUpdateEvent({ status: 'not-available' });
  });

  autoUpdater.on('download-progress', (progress) => {
    sendUpdateEvent({
      status: 'progress',
      percent: Math.round(Number(progress?.percent || 0)),
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    updateDownloaded = true;
    sendUpdateEvent({ status: 'downloaded', version: info?.version || '' });
  });

  autoUpdater.on('error', (err) => {
    sendUpdateEvent({ status: 'error', message: err?.message || '' });
  });

  // Check quietly shortly after startup and periodically while running
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 6000);

  if (!updateCheckTimer) {
    updateCheckTimer = setInterval(() => {
      if (!updateDownloaded) {
        autoUpdater.checkForUpdates().catch(() => {});
      }
    }, UPDATE_CHECK_INTERVAL_MS);
  }
}

function buildContextMenu(params) {
  const template = [];
  if (params.isEditable) {
    template.push(
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' }
    );
  } else if (params.selectionText) {
    template.push({ role: 'copy' }, { type: 'separator' }, { role: 'selectAll' });
  } else {
    template.push({ role: 'reload' }, { role: 'forceReload' });
  }
  return Menu.buildFromTemplate(template);
}

async function clearHttpCache() {
  try {
    const ses = session.fromPartition(PERSIST_PARTITION);
    // Clears HTTP disk cache only — preserves cookies, localStorage, and login session.
    await ses.clearCache();
  } catch {
    // ignore cache clear errors
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'RM Automation',
    icon: ICON_PATH,
    backgroundColor: '#090d16',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      partition: PERSIST_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.webContents.on('context-menu', (_event, params) => {
    buildContextMenu(params).popup({ window: mainWindow });
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    safeOpenExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (targetUrl.startsWith('file://')) return;
    try {
      const parsed = new URL(targetUrl);
      // Never open Google OAuth login inside Electron webview — Google blocks embedded webviews.
      if (parsed.origin !== ALLOWED_ORIGIN || parsed.pathname.startsWith('/auth/google/')) {
        event.preventDefault();
        safeOpenExternal(targetUrl);
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (validatedURL && !validatedURL.startsWith('file://')) {
      mainWindow.loadFile(path.join(__dirname, 'offline.html'));
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(APP_URL, {
    extraHeaders: 'pragma: no-cache\nCache-Control: no-cache\n',
  });
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

ipcMain.handle('desktop:open-external', (_event, rawUrl) => {
  return safeOpenExternal(rawUrl);
});

ipcMain.handle('desktop:get-version', () => {
  return app.getVersion();
});

ipcMain.handle('desktop:check-updates', async () => {
  if (!autoUpdater || !app.isPackaged) {
    return { supported: false, downloaded: false };
  }
  if (updateDownloaded) {
    return { supported: true, downloaded: true };
  }
  try {
    const result = await autoUpdater.checkForUpdates();
    return {
      supported: true,
      downloaded: updateDownloaded,
      version: result?.updateInfo?.version || '',
    };
  } catch (err) {
    return { supported: true, downloaded: false, error: err?.message || 'check-failed' };
  }
});

ipcMain.handle('desktop:install-update', () => {
  if (autoUpdater && updateDownloaded) {
    setImmediate(() => {
      autoUpdater.quitAndInstall(false, true);
    });
    return true;
  }
  return false;
});

ipcMain.handle('desktop:clear-cache-reload', async () => {
  await clearHttpCache();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.reloadIgnoringCache();
  }
  return true;
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  await clearHttpCache();
  createMainWindow();
  setupAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer);
    updateCheckTimer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
