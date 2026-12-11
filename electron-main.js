const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { app, BrowserWindow, Menu, session, shell } = require('electron');
const { createApp } = require('./server');

const CLOUD_URL = process.env.BLOODBRIDGE_CLOUD_URL || 'https://bloodbridge-mis.onrender.com';
const PORT = Number(process.env.PORT || 3456);
let mainWindow = null;
let serverInstance = null;

function isLocalServerUp(port) {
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

function checkCloudServer(url, timeoutMs = 55000) {
  return new Promise((resolve) => {
    const req = https.get(`${url}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 400);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureLocalBackendRunning() {
  const alreadyUp = await isLocalServerUp(PORT);
  if (alreadyUp) return;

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
      if (err.code === 'EADDRINUSE') resolve();
      else reject(err);
    });
  });
}

function getLoadingSplashHtml(cloudUrl) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!DOCTYPE html>
<html lang="vi">
<head><meta charset="UTF-8" /><title>BloodBridge MIS</title></head>
<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;font-family:'Segoe UI',sans-serif;color:#0f172a;">
  <div style="text-align:center;max-width:420px;padding:28px;background:#fff;border:1px solid #e2e8f0;border-radius:18px;box-shadow:0 8px 30px rgba(15,23,42,0.08);">
    <div style="width:54px;height:54px;margin:0 auto 14px;border-radius:14px;background:#dc2626;color:#fff;font-size:28px;display:flex;align-items:center;justify-content:center;font-weight:900;">+</div>
    <h2 style="margin:0 0 8px;font-size:1.2rem;">Đang kết nối BloodBridge Cloud...</h2>
    <p style="margin:0;font-size:0.86rem;color:#475569;line-height:1.5;">
      Đang đồng bộ cơ sở dữ liệu chung với điện thoại tại<br/>
      <strong style="color:#dc2626;">${cloudUrl}</strong><br/>
      (Có thể mất 20–40 giây nếu máy chủ vừa khởi động lại)
    </p>
  </div>
</body>
</html>`)}`;
}

async function loadCloudMode() {
  if (!mainWindow) return;
  await mainWindow.loadURL(getLoadingSplashHtml(CLOUD_URL));
  const cloudOk = await checkCloudServer(CLOUD_URL);
  if (!mainWindow) return;

  if (cloudOk) {
    await mainWindow.loadURL(CLOUD_URL);
  } else {
    await ensureLocalBackendRunning();
    if (mainWindow) {
      await mainWindow.loadURL(`http://localhost:${PORT}`);
    }
  }
}

async function loadLocalMode() {
  await ensureLocalBackendRunning();
  if (mainWindow) {
    await mainWindow.loadURL(`http://localhost:${PORT}`);
  }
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
          label: 'Dùng Server Cloud (Chung dữ liệu với ĐT)',
          click: () => loadCloudMode()
        },
        {
          label: 'Dùng Server Nội bộ (Offline localhost)',
          click: () => loadLocalMode()
        },
        { type: 'separator' },
        {
          label: 'Tải lại giao diện',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.reload()
        },
        {
          label: 'Mở Cloud trên Trình duyệt',
          click: () => shell.openExternal(CLOUD_URL)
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
    if (
      url.startsWith(CLOUD_URL) ||
      url.startsWith('http://localhost:') ||
      url.startsWith('http://127.0.0.1:')
    ) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  loadCloudMode();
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

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      if (['notifications', 'geolocation'].includes(permission)) {
        callback(true);
      } else {
        callback(false);
      }
    });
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
