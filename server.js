const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');
const webpush = require('web-push');
const { initializeApp, getApps, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const QRCode = require('qrcode');

let fcmEnabled = false;
function initFirebaseAdmin() {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return;
  try {
    const jsonText = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const cred = JSON.parse(jsonText);
    if (typeof cred.private_key === 'string') {
      cred.private_key = cred.private_key.replace(/\\n/g, '\n');
    }
    if (getApps().length === 0) {
      initializeApp({ credential: cert(cred) });
    }
    fcmEnabled = true;
    console.log('[FCM] Firebase Admin initialized for background Android push notifications.');
  } catch (err) {
    console.warn('[FCM] Invalid FIREBASE_SERVICE_ACCOUNT_JSON:', err.message);
  }
}
initFirebaseAdmin();

const { initDb, getVapidKeys, getAuthSecret, seedDatabaseIfEmpty, daysAgoISO } = require('./src/db');
const { createCloudSync, exportSnapshot, importSnapshot } = require('./src/cloudSync');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./src/auth');
const { ensureIcons } = require('./src/icons');
const {
  COOLDOWN_DAYS,
  BLOOD_TYPES,
  RBC_COMPATIBILITY,
  PLATELET_COMPATIBILITY,
  calculateDistanceKm,
  evaluateEligibility,
  evaluateDispatchCandidates
} = require('./src/bloodLogic');

function getLanUrls(port) {
  const urls = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${port}`);
      }
    }
  }
  return urls;
}

function csvEscape(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function createApp(options = {}) {
  const port = Number(options.port || process.env.PORT || 3456);
  const publicDir = path.join(__dirname, 'public');
  ensureIcons(path.join(publicDir, 'icons'));

  const db = initDb(options.dbPath);
  let vapidKeys = getVapidKeys(db);
  let authSecret = getAuthSecret(db);

  function refreshRuntimeSecrets() {
    seedDatabaseIfEmpty(db);
    vapidKeys = getVapidKeys(db);
    authSecret = getAuthSecret(db);
    webpush.setVapidDetails(
      'mailto:admin@bloodbridge-mis.local',
      vapidKeys.publicKey,
      vapidKeys.privateKey
    );
  }

  refreshRuntimeSecrets();
  const cloudSync = createCloudSync(db, { onRestored: refreshRuntimeSecrets });

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // SSE connected clients
  const sseClients = new Set();

  // Optional 1-click HTTPS tunnel state for mobile GPS & Web Push
  const tunnelState = {
    proc: null,
    active: false,
    starting: false,
    url: null,
    statusText: 'Chưa bật đường hầm HTTPS',
    error: null
  };

  function stopTunnel() {
    if (tunnelState.proc) {
      try {
        tunnelState.proc.kill();
      } catch {
        // ignore
      }
      tunnelState.proc = null;
    }
    tunnelState.active = false;
    tunnelState.starting = false;
    tunnelState.url = null;
    tunnelState.statusText = 'Đã tắt đường hầm HTTPS';
  }

  process.on('exit', stopTunnel);

  function broadcastSse(eventName, payload) {
    cloudSync.scheduleBackup();
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  // Ensure PWA manifest & service worker headers are fresh
  app.get('/manifest.webmanifest', (req, res) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile('manifest.webmanifest', { root: publicDir });
  });

  app.get('/sw.js', (req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile('sw.js', { root: publicDir });
  });

  app.use('/vendor/leaflet', express.static(path.join(__dirname, 'node_modules', 'leaflet', 'dist')));
  app.use(express.static(publicDir));

  // Helper to enrich donors with live 84-day eligibility & push subscription count (strip password_hash)
  function getEnrichedDonors() {
    const donors = db.prepare(`
      SELECT d.id, d.full_name, d.phone, d.blood_type, d.donation_preference,
             d.last_donation_date, d.lat, d.lng, d.district, d.address_note,
             d.is_available, d.total_donations, d.created_at, d.updated_at,
        (SELECT COUNT(*) FROM push_subscriptions ps WHERE ps.donor_id = d.id) AS push_device_count
      FROM donors d
      ORDER BY d.id ASC
    `).all();

    return donors.map((d) => ({
      ...d,
      is_available: Boolean(d.is_available),
      push_enabled: d.push_device_count > 0,
      eligibility: evaluateEligibility(d.last_donation_date, new Date(), COOLDOWN_DAYS)
    }));
  }

  function extractToken(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    if (req.query && req.query.token) {
      return String(req.query.token).trim();
    }
    return null;
  }

  function getAuthUser(req) {
    const token = extractToken(req);
    if (!token) return null;
    return verifyToken(token, authSecret);
  }

  function requireAdmin(req, res, next) {
    const user = getAuthUser(req);
    if (!user || user.role !== 'admin') {
      return res.status(401).json({ error: 'Yêu cầu đăng nhập tài khoản Quản trị viên (QTV)' });
    }
    req.user = user;
    next();
  }

  function requireDonorOrAdmin(req, res, next) {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Vui lòng đăng nhập để thực hiện thao tác này' });
    }
    req.user = user;
    next();
  }

  function getAlertsWithHospital() {
    return db.prepare(`
      SELECT a.*, h.name AS hospital_name, h.code AS hospital_code,
             h.address AS hospital_address, h.district AS hospital_district,
             h.province AS hospital_province,
             h.lat AS hospital_lat, h.lng AS hospital_lng, h.hotline AS hospital_hotline,
             (SELECT COUNT(*) FROM alert_dispatches ad WHERE ad.alert_id = a.id AND ad.response_status IN ('ACCEPTED', 'ARRIVED')) AS accepted_count,
             (SELECT COUNT(*) FROM alert_dispatches ad WHERE ad.alert_id = a.id AND ad.response_status = 'DECLINED') AS declined_count,
             (SELECT COUNT(*) FROM alert_dispatches ad WHERE ad.alert_id = a.id AND ad.response_status = 'COMPLETED') AS completed_count
      FROM alerts a
      JOIN hospitals h ON h.id = a.hospital_id
      ORDER BY CASE WHEN a.status = 'ACTIVE' THEN 0 ELSE 1 END, a.id DESC
    `).all();
  }

  async function sendPushToDonor(donorId, payload) {
    const subs = db.prepare('SELECT * FROM push_subscriptions WHERE donor_id = ?').all(donorId);
    if (subs.length === 0) {
      return { attempted: 0, sent: 0, failed: 0, errors: [] };
    }

    let sent = 0;
    let failed = 0;
    const errors = [];
    const body = JSON.stringify(payload);

    for (const sub of subs) {
      try {
        if (sub.endpoint.startsWith('fcm://')) {
          if (!fcmEnabled) {
            failed += 1;
            errors.push('FCM chưa được cấu hình FIREBASE_SERVICE_ACCOUNT_JSON trên server');
            continue;
          }
          const fcmToken = sub.endpoint.slice(6);
          await getMessaging().send({
            token: fcmToken,
            notification: {
              title: payload.title,
              body: payload.body
            },
            android: {
              priority: 'high',
              notification: {
                icon: 'ic_stat_bloodbridge',
                color: '#C81E24',
                sound: 'emergency_alert',
                channelId: 'bloodbridge_alert_v2',
                defaultVibrateTimings: true
              }
            },
            data: {
              alertId: String(payload.alertId || ''),
              url: String(payload.url || '/')
            }
          });
          sent += 1;
        } else {
          const keys = JSON.parse(sub.keys_json);
          await webpush.sendNotification({ endpoint: sub.endpoint, keys }, body);
          sent += 1;
        }
      } catch (err) {
        failed += 1;
        const statusCode = err?.statusCode || 0;
        const code = err?.code || '';
        errors.push(`${code || `HTTP ${statusCode}`}: ${err?.body || err?.message || 'Push error'}`);
        if (
          statusCode === 401 ||
          statusCode === 403 ||
          statusCode === 404 ||
          statusCode === 410 ||
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
          cloudSync.scheduleBackup();
        }
      }
    }
    return { attempted: subs.length, sent, failed, errors };
  }

  // SSE stream
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, time: new Date().toISOString() })}\n\n`);

    sseClients.add(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  app.get('/api/health', async (req, res) => {
    const lanUrls = getLanUrls(port);
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.get('host');
    const origin = host ? `${protocol}://${host}` : `http://localhost:${port}`;
    const suggestedMobileUrl = tunnelState.url || (origin.includes('localhost') && lanUrls.length > 0 ? lanUrls[0] : origin);
    const qrDataUrl = await QRCode.toDataURL(suggestedMobileUrl, { width: 220, margin: 1 });

    res.json({
      ok: true,
      vapidPublicKey: vapidKeys.publicKey,
      fcmEnabled,
      cooldownDays: COOLDOWN_DAYS,
      cloudPersistent: cloudSync.isEnabled(),
      cloudLastSavedAt: cloudSync.getLastSavedAt(),
      port,
      lanUrls,
      origin,
      tunnelUrl: tunnelState.url,
      suggestedMobileUrl,
      qrDataUrl
    });
  });

  app.get('/api/qr', async (req, res) => {
    try {
      const targetUrl = String(req.query.url || '').trim() || `http://localhost:${port}`;
      const qrDataUrl = await QRCode.toDataURL(targetUrl, { width: 240, margin: 1 });
      res.json({ url: targetUrl, qrDataUrl });
    } catch (err) {
      res.status(400).json({ error: 'Không thể tạo mã QR từ URL đã nhập' });
    }
  });

  app.get('/api/tunnel/status', (req, res) => {
    res.json({
      active: tunnelState.active,
      starting: tunnelState.starting,
      url: tunnelState.url,
      statusText: tunnelState.statusText,
      error: tunnelState.error
    });
  });

  app.post('/api/tunnel/start', async (req, res) => {
    if (tunnelState.active && tunnelState.url) {
      return res.json({ active: true, url: tunnelState.url, statusText: tunnelState.statusText });
    }
    if (tunnelState.starting) {
      return res.json({ active: false, starting: true, url: null, statusText: 'Đang khởi tạo đường hầm HTTPS...' });
    }

    tunnelState.starting = true;
    tunnelState.error = null;
    tunnelState.statusText = 'Đang kết nối đường hầm HTTPS (localhost.run)...';

    try {
      const proc = spawn('ssh', [
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'ServerAliveInterval=30',
        '-R', `80:127.0.0.1:${port}`,
        'nokey@localhost.run'
      ], { windowsHide: true });

      tunnelState.proc = proc;

      const foundUrl = await new Promise((resolve) => {
        let resolved = false;
        const timer = setTimeout(() => {
          if (!resolved) {
            resolved = true;
            resolve(null);
          }
        }, 12000);

        const handleOutput = (chunk) => {
          const text = chunk.toString('utf8');
          const match = text.match(/https:\/\/[a-zA-Z0-9.-]+\.(?:lhr\.life|localhost\.run)/);
          if (match && !resolved) {
            resolved = true;
            clearTimeout(timer);
            resolve(match[0]);
          }
        };

        proc.stdout.on('data', handleOutput);
        proc.stderr.on('data', handleOutput);

        proc.on('error', (err) => {
          tunnelState.error = err.message;
          if (!resolved) {
            resolved = true;
            clearTimeout(timer);
            resolve(null);
          }
        });

        proc.on('close', () => {
          tunnelState.active = false;
          tunnelState.starting = false;
          tunnelState.proc = null;
          if (!resolved) {
            resolved = true;
            clearTimeout(timer);
            resolve(null);
          }
        });
      });

      tunnelState.starting = false;
      if (foundUrl) {
        tunnelState.active = true;
        tunnelState.url = foundUrl;
        tunnelState.statusText = 'Đường hầm HTTPS đang hoạt động!';
        return res.json({ active: true, url: foundUrl, statusText: tunnelState.statusText });
      }

      stopTunnel();
      tunnelState.error = 'Không thể lấy link HTTPS tự động (kiểm tra mạng hoặc dùng ngrok/cloudflared).';
      return res.status(502).json({ active: false, error: tunnelState.error });
    } catch (err) {
      stopTunnel();
      tunnelState.error = err.message;
      return res.status(500).json({ active: false, error: err.message });
    }
  });

  app.post('/api/tunnel/stop', (req, res) => {
    stopTunnel();
    res.json({ active: false, url: null, statusText: tunnelState.statusText });
  });

  // Authentication Routes (Donor Mobile App & Admin/Hospital QTV Portal)
  app.post('/api/auth/donor/register', (req, res) => {
    try {
      const {
        full_name,
        phone,
        password,
        blood_type,
        last_donation_date = null,
        lat = null,
        lng = null,
        district = '',
        address_note = ''
      } = req.body || {};

      if (!full_name || !phone || !password || !BLOOD_TYPES.includes(blood_type)) {
        return res.status(400).json({ error: 'Vui lòng nhập đầy đủ Họ tên, SĐT, Mật khẩu và Nhóm máu' });
      }
      if (String(password).length < 4) {
        return res.status(400).json({ error: 'Mật khẩu cần tối thiểu 4 ký tự' });
      }

      const cleanPhone = String(phone).trim();
      const existing = db.prepare('SELECT id FROM donors WHERE phone = ?').get(cleanPhone);
      if (existing) {
        return res.status(409).json({ error: 'Số điện thoại này đã được đăng ký. Vui lòng đăng nhập!' });
      }

      const cleanDate = last_donation_date && String(last_donation_date).trim() ? String(last_donation_date).trim() : null;
      const result = db.prepare(`
        INSERT INTO donors (
          full_name, phone, blood_type, donation_preference,
          last_donation_date, lat, lng, district, address_note,
          is_available, total_donations, password_hash
        ) VALUES (?, ?, ?, 'whole_blood', ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        String(full_name).trim(),
        cleanPhone,
        blood_type,
        cleanDate,
        lat !== null && lat !== '' ? Number(lat) : 10.759,
        lng !== null && lng !== '' ? Number(lng) : 106.665,
        String(district || 'TP.HCM').trim(),
        String(address_note || '').trim(),
        cleanDate ? 1 : 0,
        hashPassword(password)
      );

      const donor = getEnrichedDonors().find((d) => d.id === Number(result.lastInsertRowid));
      const token = signToken({ role: 'donor', id: donor.id, phone: donor.phone }, authSecret);
      broadcastSse('donor_updated', { donor });
      res.status(201).json({ token, role: 'donor', donor });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/auth/donor/login', (req, res) => {
    const { phone, password } = req.body || {};
    if (!phone || !password) {
      return res.status(400).json({ error: 'Vui lòng nhập Số điện thoại và Mật khẩu' });
    }
    const row = db.prepare('SELECT id, password_hash FROM donors WHERE phone = ?').get(String(phone).trim());
    if (!row || !verifyPassword(password, row.password_hash)) {
      return res.status(401).json({ error: 'Số điện thoại hoặc mật khẩu không chính xác' });
    }
    const donor = getEnrichedDonors().find((d) => d.id === row.id);
    const token = signToken({ role: 'donor', id: donor.id, phone: donor.phone }, authSecret);
    res.json({ token, role: 'donor', donor });
  });

  app.post('/api/auth/admin/login', (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Vui lòng nhập Tài khoản và Mật khẩu QTV' });
    }
    const adminRow = db.prepare('SELECT * FROM admins WHERE username = ?').get(String(username).trim());
    if (!adminRow || !verifyPassword(password, adminRow.password_hash)) {
      return res.status(401).json({ error: 'Tài khoản hoặc mật khẩu Quản trị viên không đúng' });
    }
    const token = signToken({ role: 'admin', id: adminRow.id, username: adminRow.username }, authSecret);
    res.json({
      token,
      role: 'admin',
      admin: {
        id: adminRow.id,
        username: adminRow.username,
        full_name: adminRow.full_name,
        hospital_id: adminRow.hospital_id
      }
    });
  });

  app.get('/api/auth/me', (req, res) => {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Chưa đăng nhập' });
    }
    if (user.role === 'admin') {
      const adminRow = db.prepare('SELECT id, username, full_name, hospital_id FROM admins WHERE id = ?').get(user.id);
      if (!adminRow) return res.status(401).json({ error: 'Phiên đăng nhập hết hạn' });
      return res.json({ role: 'admin', admin: adminRow, vapidPublicKey: vapidKeys.publicKey });
    }
    const donor = getEnrichedDonors().find((d) => d.id === user.id);
    if (!donor) return res.status(401).json({ error: 'Không tìm thấy tài khoản' });
    return res.json({ role: 'donor', donor, vapidPublicKey: vapidKeys.publicKey });
  });

  const geocodeCache = new Map();

  app.get('/api/geocode/reverse', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ error: 'Tọa độ lat/lng không hợp lệ' });
    }

    const cacheKey = `${lat.toFixed(3)},${lng.toFixed(3)}`;
    if (geocodeCache.has(cacheKey)) {
      return res.json(geocodeCache.get(cacheKey));
    }

    const fallback = {
      district: `GPS (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      address_note: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
      fallback: true
    };

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&accept-language=vi`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'BloodBridgeMIS/1.0 (https://bloodbridge-mis.onrender.com)' },
        signal: AbortSignal.timeout(3500)
      });
      if (!resp.ok) {
        return res.json(fallback);
      }
      const data = await resp.json();
      const addr = data.address || {};
      const districtParts = [
        addr.suburb || addr.quarter || addr.village || addr.town,
        addr.city_district || addr.district || addr.county,
        addr.city || addr.state
      ].filter(Boolean);

      const district = districtParts.length > 0
        ? [...new Set(districtParts)].slice(0, 2).join(', ')
        : fallback.district;
      const address_note = data.display_name || district;
      const result = { district, address_note, fallback: false };
      geocodeCache.set(cacheKey, result);
      return res.json(result);
    } catch {
      return res.json(fallback);
    }
  });

  function getHospitalsAndProvinces() {
    const hospitals = db.prepare('SELECT * FROM hospitals ORDER BY id ASC').all();
    const provinces = [...new Set(hospitals.map((h) => h.province).filter(Boolean))];
    return { hospitals, provinces };
  }

  app.get('/api/hospitals', (req, res) => {
    const { hospitals, provinces } = getHospitalsAndProvinces();
    res.json({ hospitals, provinces, vapidPublicKey: vapidKeys.publicKey, bloodTypes: BLOOD_TYPES });
  });

  app.post('/api/hospitals', requireAdmin, (req, res) => {
    try {
      const { name, code, province, district, address, hotline, lat, lng } = req.body || {};
      if (!name || !province || lat === undefined || lng === undefined) {
        return res.status(400).json({ error: 'Vui lòng nhập Tên bệnh viện, Tỉnh/Thành và tọa độ (lat, lng)' });
      }
      const cleanCode = String(code || `BV-${Date.now().toString().slice(-5)}`).trim().toUpperCase();
      const result = db.prepare(`
        INSERT INTO hospitals (code, name, address, district, province, lat, lng, hotline, verified)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        cleanCode,
        String(name).trim(),
        String(address || district || province).trim(),
        String(district || '').trim(),
        String(province).trim(),
        Number(lat),
        Number(lng),
        String(hotline || 'Đang cập nhật').trim()
      );
      const created = db.prepare('SELECT * FROM hospitals WHERE id = ?').get(Number(result.lastInsertRowid));
      cloudSync.scheduleBackup();
      res.status(201).json({ hospital: created });
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: 'Mã bệnh viện đã tồn tại' });
      }
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/bootstrap', requireAdmin, (req, res) => {
    const { hospitals, provinces } = getHospitalsAndProvinces();
    const donors = getEnrichedDonors();
    const alerts = getAlertsWithHospital();
    const activeDispatches = db.prepare(`
      SELECT ad.*, d.full_name, d.phone, d.blood_type, d.district
      FROM alert_dispatches ad
      JOIN donors d ON d.id = ad.donor_id
      ORDER BY ad.distance_km ASC
    `).all();

    res.json({
      vapidPublicKey: vapidKeys.publicKey,
      cooldownDays: COOLDOWN_DAYS,
      bloodTypes: BLOOD_TYPES,
      compatibility: {
        whole_blood: RBC_COMPATIBILITY,
        platelet: PLATELET_COMPATIBILITY
      },
      provinces,
      hospitals,
      donors,
      alerts,
      dispatches: activeDispatches
    });
  });

  // Donors CRUD & GPS updates
  app.get('/api/donors', requireAdmin, (req, res) => {
    res.json({ donors: getEnrichedDonors() });
  });

  app.post('/api/donors', requireAdmin, (req, res) => {
    try {
      const {
        full_name,
        phone,
        blood_type,
        donation_preference = 'whole_blood',
        last_donation_date = null,
        lat = null,
        lng = null,
        district = '',
        address_note = '',
        is_available = true
      } = req.body || {};

      if (!full_name || !phone || !BLOOD_TYPES.includes(blood_type)) {
        return res.status(400).json({ error: 'Vui lòng nhập đầy đủ Họ tên, SĐT và Nhóm máu hợp lệ' });
      }

      const cleanDate = last_donation_date && String(last_donation_date).trim() ? String(last_donation_date).trim() : null;
      const existing = db.prepare('SELECT id FROM donors WHERE phone = ?').get(String(phone).trim());
      if (existing) {
        return res.status(409).json({ error: 'Số điện thoại này đã tồn tại trong hệ thống', existingId: existing.id });
      }

      const result = db.prepare(`
        INSERT INTO donors (
          full_name, phone, blood_type, donation_preference,
          last_donation_date, lat, lng, district, address_note, is_available, total_donations
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        String(full_name).trim(),
        String(phone).trim(),
        blood_type,
        donation_preference,
        cleanDate,
        lat !== null && lat !== '' ? Number(lat) : null,
        lng !== null && lng !== '' ? Number(lng) : null,
        String(district || '').trim(),
        String(address_note || '').trim(),
        is_available ? 1 : 0,
        cleanDate ? 1 : 0
      );

      const created = getEnrichedDonors().find((d) => d.id === Number(result.lastInsertRowid));
      broadcastSse('donor_updated', { donor: created });
      res.status(201).json({ donor: created });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.patch('/api/donors/:id', requireDonorOrAdmin, (req, res) => {
    try {
      const id = Number(req.params.id);
      if (req.user.role !== 'admin' && req.user.id !== id) {
        return res.status(403).json({ error: 'Bạn chỉ có thể cập nhật hồ sơ của chính mình' });
      }
      const current = db.prepare('SELECT * FROM donors WHERE id = ?').get(id);
      if (!current) {
        return res.status(404).json({ error: 'Không tìm thấy hồ sơ người hiến' });
      }

      const body = req.body || {};
      const nextBlood = body.blood_type && BLOOD_TYPES.includes(body.blood_type) ? body.blood_type : current.blood_type;
      const nextName = body.full_name !== undefined ? String(body.full_name).trim() : current.full_name;
      const nextLastDate =
        body.last_donation_date !== undefined
          ? (body.last_donation_date ? String(body.last_donation_date).trim() : null)
          : current.last_donation_date;
      const nextLat = body.lat !== undefined ? (body.lat === null || body.lat === '' ? null : Number(body.lat)) : current.lat;
      const nextLng = body.lng !== undefined ? (body.lng === null || body.lng === '' ? null : Number(body.lng)) : current.lng;
      const nextDistrict = body.district !== undefined ? String(body.district).trim() : current.district;
      const nextAddressNote = body.address_note !== undefined ? String(body.address_note).trim() : current.address_note;
      const nextAvailable = body.is_available !== undefined ? (body.is_available ? 1 : 0) : current.is_available;

      db.prepare(`
        UPDATE donors
        SET full_name = ?, blood_type = ?, last_donation_date = ?,
            lat = ?, lng = ?, district = ?, address_note = ?,
            is_available = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(nextName, nextBlood, nextLastDate, nextLat, nextLng, nextDistrict, nextAddressNote, nextAvailable, id);

      const updated = getEnrichedDonors().find((d) => d.id === id);
      broadcastSse('donor_updated', { donor: updated });
      res.json({ donor: updated });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/donors/:id/inbox', requireDonorOrAdmin, (req, res) => {
    const donorId = Number(req.params.id);
    if (req.user.role !== 'admin' && req.user.id !== donorId) {
      return res.status(403).json({ error: 'Không có quyền truy cập hộp thư của người khác' });
    }
    const donor = getEnrichedDonors().find((d) => d.id === donorId);
    if (!donor) {
      return res.status(404).json({ error: 'Không tìm thấy người hiến' });
    }

    const alerts = getAlertsWithHospital();
    const dispatches = db.prepare(`
      SELECT * FROM alert_dispatches WHERE donor_id = ?
    `).all(donorId);
    const dispatchByAlert = new Map(dispatches.map((dp) => [dp.alert_id, dp]));

    const inbox = alerts
      .filter((a) => a.status === 'ACTIVE' || dispatchByAlert.has(a.id))
      .map((a) => {
        const dp = dispatchByAlert.get(a.id) || null;
        const dist = calculateDistanceKm(a.hospital_lat, a.hospital_lng, donor.lat, donor.lng);
        return {
          alert: a,
          dispatch: dp,
          distance_km: dp ? dp.distance_km : dist
        };
      });

    res.json({ donor, inbox });
  });

  // Push Notification Subscription & Test
  app.post('/api/push/subscribe', requireDonorOrAdmin, (req, res) => {
    try {
      const { donor_id, subscription, device_label } = req.body || {};
      const donorId = req.user.role === 'donor' ? req.user.id : Number(donor_id);
      const donor = db.prepare('SELECT id FROM donors WHERE id = ?').get(donorId);
      if (!donor) {
        return res.status(404).json({ error: 'Không tìm thấy hồ sơ người hiến' });
      }
      if (!subscription || !subscription.endpoint || !subscription.keys) {
        return res.status(400).json({ error: 'Dữ liệu PushSubscription không hợp lệ' });
      }

      db.prepare(`
        INSERT INTO push_subscriptions (donor_id, endpoint, keys_json, device_label)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET
          donor_id = excluded.donor_id,
          keys_json = excluded.keys_json,
          device_label = excluded.device_label
      `).run(
        donorId,
        subscription.endpoint,
        JSON.stringify(subscription.keys),
        String(device_label || 'Thiết bị BloodBridge').slice(0, 100)
      );

      const updated = getEnrichedDonors().find((d) => d.id === donorId);
      broadcastSse('donor_updated', { donor: updated });
      res.json({ ok: true, donor: updated });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Register native Android FCM Token (Capacitor @capacitor/push-notifications)
  app.post('/api/push/fcm-register', requireDonorOrAdmin, (req, res) => {
    try {
      const { donor_id, fcm_token, device_label } = req.body || {};
      const donorId = req.user.role === 'donor' ? req.user.id : Number(donor_id);
      const donor = db.prepare('SELECT id FROM donors WHERE id = ?').get(donorId);
      if (!donor) {
        return res.status(404).json({ error: 'Không tìm thấy hồ sơ người hiến' });
      }
      if (!fcm_token || typeof fcm_token !== 'string') {
        return res.status(400).json({ error: 'FCM token không hợp lệ' });
      }

      const endpoint = `fcm://${fcm_token.trim()}`;
      db.prepare(`
        INSERT INTO push_subscriptions (donor_id, endpoint, keys_json, device_label)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET
          donor_id = excluded.donor_id,
          keys_json = excluded.keys_json,
          device_label = excluded.device_label
      `).run(
        donorId,
        endpoint,
        JSON.stringify({ type: 'fcm', token: fcm_token.trim() }),
        String(device_label || 'Android APK (FCM)').slice(0, 100)
      );

      const updated = getEnrichedDonors().find((d) => d.id === donorId);
      broadcastSse('donor_updated', { donor: updated });
      res.json({ ok: true, donor: updated });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/push/test', requireDonorOrAdmin, async (req, res) => {
    try {
      const donorId = req.user.role === 'donor' ? req.user.id : Number(req.body?.donor_id);
      const donor = db.prepare('SELECT * FROM donors WHERE id = ?').get(donorId);
      if (!donor) {
        return res.status(404).json({ error: 'Không tìm thấy người hiến' });
      }

      const payload = {
        title: `🩸 BloodBridge — Cảm ơn tấm lòng của bạn`,
        body: `Xin chào ${donor.full_name}! Thiết bị đã sẵn sàng tiếp nhận lời kêu gọi hỗ trợ hiến máu khẩn cấp (nhóm ${donor.blood_type}) gần bạn.`,
        tag: `test-${donorId}`,
        url: '/?tab=donor'
      };

      const pushResult = await sendPushToDonor(donorId, payload);
      broadcastSse('test_push', { donor_id: donorId, payload });
      res.json({ ok: true, pushResult, payload });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Live DSS Preview before sending emergency alert
  app.post('/api/alerts/preview', requireAdmin, (req, res) => {
    const {
      hospital_id = 1,
      custom_lat = null,
      custom_lng = null,
      blood_type = 'O-',
      component = 'whole_blood',
      radius_km = 5,
      match_mode = 'exact'
    } = req.body || {};

    const hospital = db.prepare('SELECT * FROM hospitals WHERE id = ?').get(Number(hospital_id));
    if (!hospital) {
      return res.status(404).json({ error: 'Không tìm thấy bệnh viện' });
    }

    const originHospital = {
      ...hospital,
      lat: custom_lat !== null && custom_lat !== '' ? Number(custom_lat) : hospital.lat,
      lng: custom_lng !== null && custom_lng !== '' ? Number(custom_lng) : hospital.lng
    };

    const donors = getEnrichedDonors();
    const evaluation = evaluateDispatchCandidates(donors, originHospital, {
      blood_type,
      component,
      radius_km,
      match_mode
    });

    res.json({
      hospital: originHospital,
      ...evaluation
    });
  });

  // Create Emergency Alert & Dispatch Notifications
  app.post('/api/alerts', requireAdmin, async (req, res) => {
    try {
      const {
        hospital_id = 1,
        custom_lat = null,
        custom_lng = null,
        blood_type,
        component = 'whole_blood',
        units_needed = 2,
        urgency = 'CRITICAL',
        radius_km = 5,
        match_mode = 'exact',
        patient_note = ''
      } = req.body || {};

      if (!BLOOD_TYPES.includes(blood_type)) {
        return res.status(400).json({ error: 'Nhóm máu yêu cầu không hợp lệ' });
      }

      const hospital = db.prepare('SELECT * FROM hospitals WHERE id = ?').get(Number(hospital_id));
      if (!hospital) {
        return res.status(404).json({ error: 'Không tìm thấy bệnh viện' });
      }

      const originHospital = {
        ...hospital,
        lat: custom_lat !== null && custom_lat !== '' ? Number(custom_lat) : hospital.lat,
        lng: custom_lng !== null && custom_lng !== '' ? Number(custom_lng) : hospital.lng
      };

      const donors = getEnrichedDonors();
      const evaluation = evaluateDispatchCandidates(donors, originHospital, {
        blood_type,
        component,
        radius_km,
        match_mode
      });

      const alertInsert = db.prepare(`
        INSERT INTO alerts (
          hospital_id, blood_type, component, units_needed, urgency,
          radius_km, match_mode, patient_note, status,
          total_checked, blood_matched_count, eligible_count, radius_matched_count, notified_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)
      `).run(
        hospital.id,
        blood_type,
        component,
        Math.max(1, Number(units_needed) || 1),
        urgency,
        Number(radius_km) || 5,
        match_mode,
        String(patient_note || '').trim(),
        evaluation.funnel.total_checked,
        evaluation.funnel.blood_matched_count,
        evaluation.funnel.eligible_count,
        evaluation.funnel.radius_matched_count,
        evaluation.matched.length
      );

      const alertId = Number(alertInsert.lastInsertRowid);
      const insertDispatch = db.prepare(`
        INSERT INTO alert_dispatches (
          alert_id, donor_id, distance_km, eligibility_days, match_reason, dispatch_status
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);

      let webPushSent = 0;
      const dispatches = [];

      for (const candidate of evaluation.matched) {
        const compName = component === 'platelet' ? 'Tiểu cầu' : 'Máu toàn phần';
        const pushPayload = {
          title: `🩸 Cần sự giúp đỡ khẩn — Nhóm ${blood_type} (${candidate.distance_km} km)`,
          body: `Kính mong bạn hỗ trợ! ${hospital.name} đang rất cần ${units_needed} đơn vị ${compName} ${blood_type} để cứu giúp người bệnh.${patient_note ? ` (${patient_note})` : ''} Nếu thuận tiện, xin hãy mở ứng dụng phản hồi giúp nhé. Xin chân thành cảm ơn!`,
          tag: `alert-${alertId}`,
          alertId,
          donorId: candidate.id,
          url: `/?tab=donor&alertId=${alertId}&donorId=${candidate.id}`
        };

        const pushRes = await sendPushToDonor(candidate.id, pushPayload);
        let dispatchStatus = 'IN_APP_ONLY';
        if (pushRes.sent > 0) {
          dispatchStatus = 'SENT';
          webPushSent += 1;
        } else if (pushRes.attempted > 0 && pushRes.sent === 0) {
          dispatchStatus = 'PUSH_FAILED';
        }

        const dpRes = insertDispatch.run(
          alertId,
          candidate.id,
          candidate.distance_km,
          candidate.eligibility.daysSinceLast,
          candidate.match_reason,
          dispatchStatus
        );

        dispatches.push({
          id: Number(dpRes.lastInsertRowid),
          alert_id: alertId,
          donor_id: candidate.id,
          full_name: candidate.full_name,
          phone: candidate.phone,
          blood_type: candidate.blood_type,
          district: candidate.district,
          distance_km: candidate.distance_km,
          dispatch_status: dispatchStatus,
          response_status: 'PENDING'
        });
      }

      const alertRow = getAlertsWithHospital().find((a) => a.id === alertId);
      broadcastSse('emergency_alert', {
        alert: alertRow,
        matchedDonorIds: evaluation.matched.map((m) => m.id),
        dispatches
      });

      res.status(201).json({
        alert: alertRow,
        funnel: evaluation.funnel,
        webPushSent,
        matched: evaluation.matched,
        excluded: evaluation.excluded,
        dispatches
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/alerts/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const alert = getAlertsWithHospital().find((a) => a.id === id);
    if (!alert) {
      return res.status(404).json({ error: 'Không tìm thấy cảnh báo' });
    }
    const dispatches = db.prepare(`
      SELECT ad.*, d.full_name, d.phone, d.blood_type, d.district, d.lat, d.lng
      FROM alert_dispatches ad
      JOIN donors d ON d.id = ad.donor_id
      WHERE ad.alert_id = ?
      ORDER BY ad.distance_km ASC
    `).all(id);
    res.json({ alert, dispatches });
  });

  app.patch('/api/alerts/:id/status', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const status = req.body?.status;
    if (!['ACTIVE', 'FULFILLED', 'CANCELLED'].includes(status)) {
      return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
    }
    const result = db.prepare('UPDATE alerts SET status = ? WHERE id = ?').run(status, id);
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Không tìm thấy cảnh báo' });
    }
    const updated = getAlertsWithHospital().find((a) => a.id === id);
    broadcastSse('alert_updated', { alert: updated });
    res.json({ alert: updated });
  });

  // Donor responds to alert OR hospital marks donation completed (triggers 84-day cooldown!)
  app.post('/api/dispatches/:id/respond', requireDonorOrAdmin, (req, res) => {
    try {
      const id = Number(req.params.id);
      const { response_status, eta_minutes = null, donor_note = undefined } = req.body || {};
      if (!['ACCEPTED', 'ARRIVED', 'DECLINED', 'COMPLETED'].includes(response_status)) {
        return res.status(400).json({ error: 'Trạng thái phản hồi không hợp lệ' });
      }

      const dp = db.prepare(`
        SELECT ad.*, a.hospital_id, a.component, a.units_needed
        FROM alert_dispatches ad
        JOIN alerts a ON a.id = ad.alert_id
        WHERE ad.id = ?
      `).get(id);

      if (!dp) {
        return res.status(404).json({ error: 'Không tìm thấy lệnh điều phối' });
      }
      if (req.user.role === 'donor' && dp.donor_id !== req.user.id) {
        return res.status(403).json({ error: 'Bạn chỉ được phản hồi tín hiệu gửi cho tài khoản của mình' });
      }

      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      const nextEta =
        response_status === 'ARRIVED'
          ? 0
          : eta_minutes !== null
            ? Number(eta_minutes)
            : dp.eta_minutes;
      const nextNote = donor_note !== undefined ? String(donor_note || '').trim().slice(0, 200) : (dp.donor_note || '');

      db.prepare(`
        UPDATE alert_dispatches
        SET response_status = ?, eta_minutes = ?, donor_note = ?, responded_at = ?
        WHERE id = ?
      `).run(response_status, nextEta, nextNote, nowStr, id);

      // If marked COMPLETED, record donation & reset donor's 84-day cooldown!
      if (response_status === 'COMPLETED' && dp.response_status !== 'COMPLETED') {
        const todayISO = daysAgoISO(0);
        db.prepare(`
          UPDATE donors
          SET last_donation_date = ?, total_donations = total_donations + 1, updated_at = datetime('now')
          WHERE id = ?
        `).run(todayISO, dp.donor_id);

        db.prepare(`
          INSERT INTO donation_logs (donor_id, hospital_id, alert_id, component, units, donated_at, note)
          VALUES (?, ?, ?, ?, 1, ?, ?)
        `).run(dp.donor_id, dp.hospital_id, dp.alert_id, dp.component, todayISO, 'Hiến máu theo cảnh báo khẩn cấp BloodBridge');

        const completedCount = db.prepare(`
          SELECT COUNT(*) AS cnt FROM alert_dispatches WHERE alert_id = ? AND response_status = 'COMPLETED'
        `).get(dp.alert_id).cnt;

        if (completedCount >= dp.units_needed) {
          db.prepare("UPDATE alerts SET status = 'FULFILLED' WHERE id = ?").run(dp.alert_id);
        }
      }

      const updatedDispatch = db.prepare(`
        SELECT ad.*, d.full_name, d.phone, d.blood_type, d.district
        FROM alert_dispatches ad
        JOIN donors d ON d.id = ad.donor_id
        WHERE ad.id = ?
      `).get(id);

      const updatedDonor = getEnrichedDonors().find((d) => d.id === dp.donor_id);
      const updatedAlert = getAlertsWithHospital().find((a) => a.id === dp.alert_id);

      broadcastSse('dispatch_updated', {
        dispatch: updatedDispatch,
        donor: updatedDonor,
        alert: updatedAlert
      });

      res.json({ dispatch: updatedDispatch, donor: updatedDonor, alert: updatedAlert });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // MIS Analytics & BI Endpoint
  app.get('/api/analytics', requireAdmin, (req, res) => {
    const donors = getEnrichedDonors();
    const alerts = getAlertsWithHospital();
    const dispatches = db.prepare('SELECT * FROM alert_dispatches').all();
    const logs = db.prepare(`
      SELECT dl.*, d.full_name, d.blood_type, h.name AS hospital_name
      FROM donation_logs dl
      JOIN donors d ON d.id = dl.donor_id
      JOIN hospitals h ON h.id = dl.hospital_id
      ORDER BY dl.id DESC
      LIMIT 20
    `).all();

    const byBloodType = {};
    for (const bt of BLOOD_TYPES) {
      byBloodType[bt] = { total: 0, eligible: 0, cooldown: 0, unavailable: 0 };
    }
    const byDistrict = {};

    let eligibleCount = 0;
    let cooldownCount = 0;
    let pushReadyCount = 0;

    for (const d of donors) {
      if (!byBloodType[d.blood_type]) {
        byBloodType[d.blood_type] = { total: 0, eligible: 0, cooldown: 0, unavailable: 0 };
      }
      byBloodType[d.blood_type].total += 1;
      if (!d.is_available) {
        byBloodType[d.blood_type].unavailable += 1;
      } else if (d.eligibility.eligible) {
        byBloodType[d.blood_type].eligible += 1;
        eligibleCount += 1;
      } else {
        byBloodType[d.blood_type].cooldown += 1;
        cooldownCount += 1;
      }
      if (d.push_enabled) pushReadyCount += 1;

      const distKey = d.district || 'Chưa cập nhật';
      if (!byDistrict[distKey]) byDistrict[distKey] = { total: 0, eligible: 0 };
      byDistrict[distKey].total += 1;
      if (d.is_available && d.eligibility.eligible) byDistrict[distKey].eligible += 1;
    }

    const acceptedOrCompleted = dispatches.filter(
      (dp) => dp.response_status === 'ACCEPTED' || dp.response_status === 'ARRIVED' || dp.response_status === 'COMPLETED'
    ).length;

    const avgEtaList = dispatches.filter((dp) => dp.eta_minutes !== null).map((dp) => dp.eta_minutes);
    const avgEtaMinutes =
      avgEtaList.length > 0
        ? Math.round((avgEtaList.reduce((acc, v) => acc + v, 0) / avgEtaList.length) * 10) / 10
        : null;

    res.json({
      kpis: {
        totalDonors: donors.length,
        eligibleDonors: eligibleCount,
        cooldownDonors: cooldownCount,
        eligibilityRatePct: donors.length ? Math.round((eligibleCount / donors.length) * 100) : 0,
        pushReadyDonors: pushReadyCount,
        totalAlerts: alerts.length,
        activeAlerts: alerts.filter((a) => a.status === 'ACTIVE').length,
        fulfilledAlerts: alerts.filter((a) => a.status === 'FULFILLED').length,
        totalDispatches: dispatches.length,
        responseAcceptRatePct: dispatches.length ? Math.round((acceptedOrCompleted / dispatches.length) * 100) : 0,
        avgEtaMinutes
      },
      byBloodType,
      byDistrict,
      recentDonations: logs
    });
  });

  // CSV Exports for Excel / MIS Reporting (UTF-8 with BOM)
  app.get('/api/export/donors.csv', requireAdmin, (req, res) => {
    const donors = getEnrichedDonors();
    const header = [
      'ID', 'HoTen', 'SoDienThoai', 'NhomMau', 'LanHienGanNhat',
      'SoNgayDaQua', 'DuDieuKien84Ngay', 'NgayDuDieuKienTiepTheo',
      'KhuVuc', 'ViDo', 'KinhDo', 'SanSang', 'SoLanHien'
    ];
    const rows = donors.map((d) => [
      d.id,
      d.full_name,
      d.phone,
      d.blood_type,
      d.last_donation_date || 'Chua tung hien',
      d.eligibility.daysSinceLast ?? '-',
      d.eligibility.eligible ? 'DU DIEU KIEN' : 'CHUA DU 84 NGAY',
      d.eligibility.nextEligibleDate || 'Ngay bay gio',
      d.district,
      d.lat ?? '',
      d.lng ?? '',
      d.is_available ? 'San sang' : 'Tam nghi',
      d.total_donations
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="bloodbridge_donors.csv"');
    res.send(csv);
  });

  app.get('/api/export/alerts.csv', requireAdmin, (req, res) => {
    const alerts = getAlertsWithHospital();
    const header = [
      'ID', 'ThoiGian', 'BenhVien', 'NhomMau', 'ChePham', 'SoDonVi',
      'MucDo', 'BanKinhKm', 'CheDoLoc', 'TongKiemTra', 'KhopNhomMau',
      'Du84Ngay', 'TrongBanKinh', 'DaThongBao', 'TrangThai'
    ];
    const rows = alerts.map((a) => [
      a.id,
      a.created_at,
      a.hospital_name,
      a.blood_type,
      a.component,
      a.units_needed,
      a.urgency,
      a.radius_km,
      a.match_mode,
      a.total_checked,
      a.blood_matched_count,
      a.eligible_count,
      a.radius_matched_count,
      a.notified_count,
      a.status
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="bloodbridge_alerts.csv"');
    res.send(csv);
  });

  // Admin JSON Backup & Restore (Portable database snapshot)
  app.get('/api/admin/backup', requireAdmin, (req, res) => {
    const snapshot = exportSnapshot(db);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="bloodbridge_backup.json"');
    res.send(JSON.stringify(snapshot, null, 2));
  });

  app.post('/api/admin/restore', requireAdmin, (req, res) => {
    try {
      importSnapshot(db, req.body);
      refreshRuntimeSecrets();
      cloudSync.scheduleBackup();
      res.json({ ok: true, message: 'Đã khôi phục toàn bộ cơ sở dữ liệu thành công!' });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  return { app, db, port, cloudSync, getLanUrls };
}

if (require.main === module) {
  (async () => {
    const { app, port, cloudSync, getLanUrls } = createApp();
    await cloudSync.restoreFromCloud();

    const server = app.listen(port, '0.0.0.0', () => {
      console.log(`\n==================================================`);
      console.log(`  BloodBridge MIS Server is running!`);
      console.log(`  Local (Desktop / PWA): http://localhost:${port}`);
      console.log(`  Cloud DB Persistence:  ${cloudSync.isEnabled() ? 'ENABLED (PostgreSQL)' : 'LOCAL SQLITE ONLY'}`);
      for (const url of getLanUrls(port)) {
        console.log(`  LAN Network:           ${url}`);
      }
      console.log(`==================================================\n`);
    });

    const shutdown = async () => {
      await cloudSync.close();
      server.close(() => process.exit(0));
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  })();
}

module.exports = { createApp };
