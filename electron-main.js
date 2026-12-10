const http = require('node:http');
const path = require('node:path');
const { app, BrowserWindow, Menu, session, shell } = require('electron');
const { createApp } = require('./server');

const PORT = Number(process.env.PORT || 3456);
let mainWindow = null;
let serverInstance = null;

function isServerUp(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureBackendRunning() {
  const alreadyUp = await isServerUp(PORT);
  if (alreadyUp) {
    return;
  }

  const dbPath = app.isPackaged
    ? path.join(app.getPath('userData'), 'bloodbridge.db')
    : path.join(__dirname, 'data', 'bloodbridge.db');

  const { app: expressApp } = createApp({ dbPath, port: PORT });

  await new Promise((resolve, reject) => {
    const srv = expressApp.listen(PORT, '0.0.0.0', () => {
      serverInstance = srv;
      resolve();
    });
    srv.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        resolve();
      } else {
        reject(err);
      }
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    title: 'BloodBridge MIS — Điều phối Nhóm máu Khẩn cấp',
    icon: path.join(__dirname, 'public', 'icons', 'icon-512.png'),
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const menuTemplate = [
    {
      label: 'Hệ thống',
      submenu: [
        {
          label: 'Tải lại giao diện',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.reload()
        },
        {
          label: 'Mở trên Trình duyệt',
          click: () => shell.openExternal(`http://localhost:${PORT}`)
        },
        { type: 'separator' },
        { label: 'Thoát', role: 'quit' }
      ]
    },
    {
      label: 'Hiển thị',
      submenu: [
        { label: 'Phóng to', role: 'zoomIn' },
        { label: 'Thu nhỏ', role: 'zoomOut' },
        { label: 'Cỡ mặc định', role: 'resetZoom' },
        { type: 'separator' },
        { label: 'Toàn màn hình', role: 'togglefullscreen' },
        { label: 'Công cụ kiểm tra (DevTools)', role: 'toggleDevTools' }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://localhost:') || url.startsWith('http://127.0.0.1:')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.loadURL(`http://localhost:${PORT}`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      if (['notifications', 'geolocation'].includes(permission)) {
        callback(true);
      } else {
        callback(false);
      }
    });

    await ensureBackendRunning();
    createWindow();
  });

  app.on('window-all-closed', () => {
    if (serverInstance) {
      try {
        serverInstance.close();
      } catch {
        // ignore
      }
    }
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
