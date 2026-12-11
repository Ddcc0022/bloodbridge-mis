/**
 * SQLite Database Layer for BloodBridge MIS
 * Uses Node.js built-in node:sqlite (DatabaseSync) - zero native build dependencies.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const webpush = require('web-push');
const { hashPassword } = require('./auth');

function daysAgoISO(days) {
  if (days === null || days === undefined) return null;
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function initDb(dbPath = path.join(__dirname, '..', 'data', 'bloodbridge.db')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hospitals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      district TEXT NOT NULL,
      province TEXT NOT NULL DEFAULT 'TP. Hồ Chí Minh',
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      hotline TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS donors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      blood_type TEXT NOT NULL,
      donation_preference TEXT NOT NULL DEFAULT 'whole_blood',
      last_donation_date TEXT,
      lat REAL,
      lng REAL,
      district TEXT NOT NULL DEFAULT '',
      address_note TEXT NOT NULL DEFAULT '',
      is_available INTEGER NOT NULL DEFAULT 1,
      total_donations INTEGER NOT NULL DEFAULT 0,
      password_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      hospital_id INTEGER NOT NULL DEFAULT 1,
      role TEXT NOT NULL DEFAULT 'ADMIN',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (hospital_id) REFERENCES hospitals(id)
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      donor_id INTEGER NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      keys_json TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT 'Thiết bị web/di động',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (donor_id) REFERENCES donors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hospital_id INTEGER NOT NULL,
      blood_type TEXT NOT NULL,
      component TEXT NOT NULL DEFAULT 'whole_blood',
      units_needed INTEGER NOT NULL DEFAULT 2,
      urgency TEXT NOT NULL DEFAULT 'CRITICAL',
      radius_km REAL NOT NULL DEFAULT 5,
      match_mode TEXT NOT NULL DEFAULT 'exact',
      patient_note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      total_checked INTEGER NOT NULL DEFAULT 0,
      blood_matched_count INTEGER NOT NULL DEFAULT 0,
      eligible_count INTEGER NOT NULL DEFAULT 0,
      radius_matched_count INTEGER NOT NULL DEFAULT 0,
      notified_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (hospital_id) REFERENCES hospitals(id)
    );

    CREATE TABLE IF NOT EXISTS alert_dispatches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_id INTEGER NOT NULL,
      donor_id INTEGER NOT NULL,
      distance_km REAL NOT NULL,
      eligibility_days INTEGER,
      match_reason TEXT NOT NULL,
      dispatch_status TEXT NOT NULL DEFAULT 'IN_APP_ONLY',
      response_status TEXT NOT NULL DEFAULT 'PENDING',
      eta_minutes INTEGER,
      donor_note TEXT NOT NULL DEFAULT '',
      responded_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (alert_id) REFERENCES alerts(id) ON DELETE CASCADE,
      FOREIGN KEY (donor_id) REFERENCES donors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS donation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      donor_id INTEGER NOT NULL,
      hospital_id INTEGER NOT NULL,
      alert_id INTEGER,
      component TEXT NOT NULL DEFAULT 'whole_blood',
      units INTEGER NOT NULL DEFAULT 1,
      donated_at TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (donor_id) REFERENCES donors(id) ON DELETE CASCADE,
      FOREIGN KEY (hospital_id) REFERENCES hospitals(id)
    );
  `);

  // Safe migration for existing databases
  const hospitalCols = db.prepare('PRAGMA table_info(hospitals)').all().map((c) => c.name);
  if (!hospitalCols.includes('province')) {
    db.exec("ALTER TABLE hospitals ADD COLUMN province TEXT NOT NULL DEFAULT 'TP. Hồ Chí Minh';");
  }

  const donorCols = db.prepare('PRAGMA table_info(donors)').all().map((c) => c.name);
  if (!donorCols.includes('password_hash')) {
    db.exec('ALTER TABLE donors ADD COLUMN password_hash TEXT;');
  }

  const dispatchCols = db.prepare('PRAGMA table_info(alert_dispatches)').all().map((c) => c.name);
  if (!dispatchCols.includes('donor_note')) {
    db.exec("ALTER TABLE alert_dispatches ADD COLUMN donor_note TEXT NOT NULL DEFAULT '';");
  }

  ensureVapidKeys(db);
  ensureAuthSecret(db);
  seedDatabaseIfEmpty(db);

  return db;
}

function ensureAuthSecret(db) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('auth_secret');
  if (!row) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(
      'auth_secret',
      crypto.randomBytes(32).toString('hex')
    );
  }
}

function getAuthSecret(db) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get('auth_secret').value;
}

function ensureVapidKeys(db) {
  const pubRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('vapid_public_key');
  const privRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('vapid_private_key');
  if (!pubRow || !privRow) {
    const keys = webpush.generateVAPIDKeys();
    const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    upsert.run('vapid_public_key', keys.publicKey);
    upsert.run('vapid_private_key', keys.privateKey);
  }
}

function getVapidKeys(db) {
  const publicKey = db.prepare('SELECT value FROM settings WHERE key = ?').get('vapid_public_key').value;
  const privateKey = db.prepare('SELECT value FROM settings WHERE key = ?').get('vapid_private_key').value;
  return { publicKey, privateKey };
}

function seedDatabaseIfEmpty(db) {
  const insertHospital = db.prepare(`
    INSERT OR IGNORE INTO hospitals (code, name, address, district, province, lat, lng, hotline, verified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const hospitals = [
    // TP. Hồ Chí Minh
    ['BV-TMHH', 'BV Truyền máu Huyết học TP.HCM', '118 Hồng Bàng, P.12, Q.5', 'Quận 5', 'TP. Hồ Chí Minh', 10.7568, 106.6634, '028 3957 1342'],
    ['BV-CR', 'BV Chợ Rẫy (Trung tâm Huyết học)', '201B Nguyễn Chí Thanh, P.12, Q.5', 'Quận 5', 'TP. Hồ Chí Minh', 10.7579, 106.6596, '028 3855 4137'],
    ['BV-115', 'BV Nhân dân 115', '527 Sư Vạn Hạnh, P.12, Q.10', 'Quận 10', 'TP. Hồ Chí Minh', 10.7726, 106.6656, '028 3865 2368'],
    ['BV-DHYD', 'BV Đại học Y Dược TP.HCM', '215 Hồng Bàng, P.11, Q.5', 'Quận 5', 'TP. Hồ Chí Minh', 10.7555, 106.6648, '028 3855 4269'],
    ['BV-ND1', 'BV Nhi Đồng 1', '341 Sư Vạn Hạnh, P.10, Q.10', 'Quận 10', 'TP. Hồ Chí Minh', 10.7689, 106.6698, '028 3927 1119'],
    // Hà Nội
    ['BV-VHH-HN', 'Viện Huyết học - Truyền máu Trung ương', 'Phố Phạm Văn Bạch, Yên Hòa, Cầu Giấy', 'Quận Cầu Giấy', 'Hà Nội', 21.0294, 105.7885, '024 3868 5582'],
    ['BV-BM-HN', 'BV Bạch Mai', '78 Giải Phóng, Phương Mai, Đống Đa', 'Quận Đống Đa', 'Hà Nội', 21.0024, 105.8404, '024 3869 3731'],
    ['BV-VD-HN', 'BV Hữu nghị Việt Đức', '40 Tràng Thi, Hàng Bông, Hoàn Kiếm', 'Quận Hoàn Kiếm', 'Hà Nội', 21.0282, 105.8467, '024 3825 3531'],
    ['BV-108-HN', 'BV Trung ương Quân đội 108', '1 Trần Hưng Đạo, Bạch Đằng, Hai Bà Trưng', 'Quận Hai Bà Trưng', 'Hà Nội', 21.0189, 105.8602, '024 6278 4126'],
    // Đà Nẵng
    ['BV-DN', 'BV Đà Nẵng', '124 Hải Phòng, Thạch Thang, Hải Châu', 'Quận Hải Châu', 'Đà Nẵng', 16.0721, 108.2156, '0236 3821 118'],
    ['BV-PSN-DN', 'BV Phụ sản - Nhi Đà Nẵng', '402 Lê Văn Hiến, Khuê Mỹ, Ngũ Hành Sơn', 'Quận Ngũ Hành Sơn', 'Đà Nẵng', 16.0218, 108.2484, '0236 3957 777'],
    ['BV-C-DN', 'BV C Đà Nẵng', '122 Hải Phòng, Thạch Thang, Hải Châu', 'Quận Hải Châu', 'Đà Nẵng', 16.0715, 108.2179, '0236 3821 480'],
    // Cần Thơ
    ['BV-HHTM-CT', 'BV Huyết học - Truyền máu Cần Thơ', '317 Nguyễn Văn Linh, An Khánh, Ninh Kiều', 'Quận Ninh Kiều', 'Cần Thơ', 10.0309, 105.7745, '0292 3731 009'],
    ['BV-DKTW-CT', 'BV Đa khoa Trung ương Cần Thơ', '315 Nguyễn Văn Linh, An Khánh, Ninh Kiều', 'Quận Ninh Kiều', 'Cần Thơ', 10.0323, 105.7582, '0292 3820 071'],
    // Thừa Thiên Huế
    ['BV-TW-HUE', 'BV Trung ương Huế', '16 Lê Lợi, Vĩnh Ninh, TP. Huế', 'TP. Huế', 'Thừa Thiên Huế', 16.4628, 107.5872, '0234 3822 325'],
    ['BV-DHYD-HUE', 'BV Trường ĐH Y - Dược Huế', '41-51 Nguyễn Huệ, Vĩnh Ninh, TP. Huế', 'TP. Huế', 'Thừa Thiên Huế', 16.4576, 107.5861, '0234 3847 146'],
    // Khánh Hòa
    ['BV-DK-KH', 'BV Đa khoa tỉnh Khánh Hòa', '19 Yersin, Lộc Thọ, Nha Trang', 'TP. Nha Trang', 'Khánh Hòa', 12.2488, 109.1904, '0258 3822 175'],
    ['BV-87-KH', 'BV Quân y 87', '78 Tuệ Tĩnh, Lộc Thọ, Nha Trang', 'TP. Nha Trang', 'Khánh Hòa', 12.2312, 109.1885, '0258 3521 678'],
    // Hải Phòng
    ['BV-VT-HP', 'BV Hữu nghị Việt Tiệp', '1 Nhà Thương, Cát Dài, Lê Chân', 'Quận Lê Chân', 'Hải Phòng', 20.8482, 106.6789, '0225 3846 218'],
    ['BV-TE-HP', 'BV Trẻ em Hải Phòng', 'Tầng 1 Trần Nhân Tông, Lãm Hà, Kiến An', 'Quận Kiến An', 'Hải Phòng', 20.8165, 106.6322, '0225 3876 588'],
    // Bình Dương
    ['BV-DK-BD', 'BV Đa khoa tỉnh Bình Dương', '5 Phạm Ngọc Thạch, Hiệp Thành, Thủ Dầu Một', 'TP. Thủ Dầu Một', 'Bình Dương', 10.9922, 106.6525, '0274 3822 920'],
    ['BV-BECAMEX-BD', 'BV Quốc tế Becamex', 'Đại lộ Bình Dương, Lái Thiêu, Thuận An', 'TP. Thuận An', 'Bình Dương', 10.9163, 106.7068, '0274 3681 681']
  ];
  for (const h of hospitals) {
    insertHospital.run(...h);
  }

  const donorCount = db.prepare('SELECT COUNT(*) AS cnt FROM donors').get().cnt;
  const insertDonor = db.prepare(`
    INSERT OR IGNORE INTO donors (
      full_name, phone, blood_type, donation_preference,
      last_donation_date, lat, lng, district, address_note,
      is_available, total_donations
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  if (donorCount === 0) {
    // Realistic donor distribution around TP.HCM
    const donors = [
      ['Nguyễn Minh Khang', '0901122001', 'O-', 'both', daysAgoISO(112), 10.7615, 106.6682, 'Quận 10', 'Gần ngã 6 Nguyễn Tri Phương', 1, 6],
      ['Trần Thảo Vy', '0901122002', 'O-', 'whole_blood', daysAgoISO(96), 10.7532, 106.6714, 'Quận 5', 'Đường Trần Hưng Đạo', 1, 4],
      ['Lê Hoàng Nam', '0901122003', 'O-', 'whole_blood', daysAgoISO(42), 10.7601, 106.6615, 'Quận 5', 'Gần công viên Văn Lang (Đang chờ 84 ngày)', 1, 3],
      ['Phạm Gia Hân', '0901122004', 'O-', 'whole_blood', daysAgoISO(130), 10.8012, 106.7124, 'Bình Thạnh', 'Ngã tư Hàng Xanh (Ngoài 5 km)', 1, 5],
      ['Võ Đức Anh', '0901122005', 'O+', 'whole_blood', daysAgoISO(91), 10.7644, 106.6552, 'Quận 11', 'Gần Đầm Sen / Lãnh Binh Thăng', 1, 7],
      ['Đặng Ngọc Linh', '0901122006', 'O+', 'both', daysAgoISO(150), 10.7751, 106.6788, 'Quận 3', 'Khu Cách Mạng Tháng 8', 1, 8],
      ['Bùi Quốc Bảo', '0901122007', 'O+', 'whole_blood', daysAgoISO(25), 10.7588, 106.6661, 'Quận 5', 'Chợ An Đông (Đang hồi phục)', 1, 2],
      ['Huỳnh Bảo Trâm', '0901122008', 'A+', 'whole_blood', daysAgoISO(104), 10.7708, 106.6602, 'Quận 10', 'Khu Bách Khoa Lý Thường Kiệt', 1, 4],
      ['Đỗ Tuấn Kiệt', '0901122009', 'A+', 'platelet', daysAgoISO(90), 10.7501, 106.6512, 'Quận 6', 'Vòng xoay Phú Lâm', 1, 5],
      ['Ngô Thanh Tú', '0901122010', 'A-', 'whole_blood', daysAgoISO(125), 10.7671, 106.6819, 'Quận 3', 'Hồ Con Rùa / Điện Biên Phủ', 1, 3],
      ['Trương Mỹ Duyên', '0901122011', 'B+', 'whole_blood', daysAgoISO(88), 10.7638, 106.6675, 'Quận 10', 'Khu Sư Vạn Hạnh', 1, 3],
      ['Phan Nhật Minh', '0901122012', 'B+', 'both', null, 10.7462, 106.6791, 'Quận 8', 'Cầu Chữ Y (Sẵn sàng lần đầu)', 1, 0],
      ['Lý Hải Đăng', '0901122013', 'B-', 'whole_blood', daysAgoISO(98), 10.7764, 106.6645, 'Quận 10', 'Tô Hiến Thành', 1, 2],
      ['Vũ Khánh An', '0901122014', 'AB-', 'both', daysAgoISO(140), 10.7592, 106.6741, 'Quận 5', 'Nguyễn Trãi', 1, 4],
      ['Hoàng Tấn Phát', '0901122015', 'AB-', 'whole_blood', daysAgoISO(61), 10.7662, 106.6638, 'Quận 10', '3 Tháng 2 (Còn 23 ngày)', 1, 2],
      ['Nguyễn Phương Nhi', '0901122016', 'AB+', 'platelet', daysAgoISO(101), 10.7798, 106.6951, 'Quận 1', 'Nhà thờ Đức Bà', 1, 5],
      ['Trần Quang Huy', '0901122017', 'O-', 'whole_blood', daysAgoISO(118), 10.7549, 106.6608, 'Quận 5', 'Gần BV Hùng Vương (Đang tạm nghỉ)', 0, 6],
      ['Lâm Gia Bảo', '0901122018', 'O+', 'whole_blood', daysAgoISO(165), 10.8482, 106.7718, 'TP. Thủ Đức', 'Khu Ngã tư Thủ Đức (15 km)', 1, 9]
    ];
    for (const d of donors) {
      insertDonor.run(...d);
    }
  }

  // Regional donors across Hà Nội, Đà Nẵng, Cần Thơ, Huế, Khánh Hòa, Hải Phòng, Bình Dương
  const regionalDonors = [
    ['Phạm Anh Tuấn', '0902200001', 'O-', 'whole_blood', daysAgoISO(105), 21.0312, 105.7921, 'Cầu Giấy, Hà Nội', 'Gần Công viên Cầu Giấy', 1, 4],
    ['Nguyễn Thu Hà', '0902200002', 'O+', 'both', daysAgoISO(92), 21.0068, 105.8429, 'Đống Đa, Hà Nội', 'Khu Bách Khoa - Giải Phóng', 1, 5],
    ['Trần Đức Minh', '0902200003', 'A+', 'whole_blood', daysAgoISO(40), 21.0241, 105.8482, 'Hoàn Kiếm, Hà Nội', 'Gần Hồ Gươm (Đang chờ 84 ngày)', 1, 2],
    ['Lê Thị Mai', '0902200004', 'B+', 'whole_blood', daysAgoISO(120), 16.0685, 108.2192, 'Hải Châu, Đà Nẵng', 'Gần Cầu Rồng', 1, 3],
    ['Huỳnh Tấn Lộc', '0902200005', 'O-', 'whole_blood', daysAgoISO(95), 16.0744, 108.2118, 'Thanh Khê, Đà Nẵng', 'Đường Điện Biên Phủ', 1, 6],
    ['Nguyễn Ngọc Trâm', '0902200006', 'O+', 'whole_blood', daysAgoISO(110), 10.0341, 105.7712, 'Ninh Kiều, Cần Thơ', 'Gần Bến Ninh Kiều', 1, 4],
    ['Trần Quốc Việt', '0902200007', 'O-', 'whole_blood', daysAgoISO(135), 16.4648, 107.5905, 'TP. Huế', 'Đường Hùng Vương, Huế', 1, 5],
    ['Võ Minh Nhật', '0902200008', 'O+', 'whole_blood', daysAgoISO(98), 12.2442, 109.1931, 'Nha Trang, Khánh Hòa', 'Gần Quảng trường 2/4', 1, 3],
    ['Bùi Hoàng Long', '0902200009', 'A+', 'whole_blood', daysAgoISO(102), 20.8515, 106.6812, 'Lê Chân, Hải Phòng', 'Gần Hồ Tam Bạc', 1, 4],
    ['Đoàn Thanh Phong', '0902200010', 'O-', 'whole_blood', daysAgoISO(114), 10.9854, 106.6562, 'Thủ Dầu Một, Bình Dương', 'Ngã Sáu Bình Dương', 1, 5]
  ];
  for (const d of regionalDonors) {
    insertDonor.run(...d);
  }

  // Ensure all seeded/legacy donors without password get default demo password '123456'
  const missingPwDonors = db.prepare('SELECT id FROM donors WHERE password_hash IS NULL').all();
  if (missingPwDonors.length > 0) {
    const defaultDonorHash = hashPassword('123456');
    const upd = db.prepare('UPDATE donors SET password_hash = ? WHERE id = ?');
    for (const row of missingPwDonors) {
      upd.run(defaultDonorHash, row.id);
    }
  }

  // Seed default Hospital / MIS Admin account
  const adminCount = db.prepare('SELECT COUNT(*) AS cnt FROM admins').get().cnt;
  if (adminCount === 0) {
    db.prepare(`
      INSERT INTO admins (username, password_hash, full_name, hospital_id, role)
      VALUES (?, ?, ?, ?, 'ADMIN')
    `).run('admin', hashPassword('admin123'), 'Quản trị viên Bệnh viện (QTV)', 1);
  }

  // Seed one historical fulfilled alert + one active demo alert so the UI immediately shows live MIS data
  const alertCount = db.prepare('SELECT COUNT(*) AS cnt FROM alerts').get().cnt;
  if (alertCount === 0) {
    const insertAlert = db.prepare(`
      INSERT INTO alerts (
        hospital_id, blood_type, component, units_needed, urgency,
        radius_km, match_mode, patient_note, status,
        total_checked, blood_matched_count, eligible_count, radius_matched_count, notified_count, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const yesterday = new Date(Date.now() - 86400000).toISOString().replace('T', ' ').slice(0, 19);
    const twoHoursAgo = new Date(Date.now() - 7200000).toISOString().replace('T', ' ').slice(0, 19);

    const a1 = insertAlert.run(
      1, 'O-', 'whole_blood', 2, 'CRITICAL', 5, 'exact',
      'Ca phẫu thuật chấn thương cấp cứu tại Khoa Cấp cứu - Cần gấp hồng cầu khối O-',
      'ACTIVE', 18, 4, 2, 2, 2, twoHoursAgo
    );

    const a2 = insertAlert.run(
      2, 'AB-', 'whole_blood', 1, 'HIGH', 6, 'exact',
      'Bệnh nhi thiếu máu hiếm trước ca mổ tim',
      'FULFILLED', 18, 2, 1, 1, 1, yesterday
    );

    const insertDispatch = db.prepare(`
      INSERT INTO alert_dispatches (
        alert_id, donor_id, distance_km, eligibility_days, match_reason,
        dispatch_status, response_status, eta_minutes, responded_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertDispatch.run(
      a1.lastInsertRowid, 1, 0.74, 112,
      'O- phù hợp • 112 ngày • Cách 0.74 km', 'IN_APP_ONLY', 'ACCEPTED', 12, twoHoursAgo, twoHoursAgo
    );
    insertDispatch.run(
      a1.lastInsertRowid, 2, 0.96, 96,
      'O- phù hợp • 96 ngày • Cách 0.96 km', 'IN_APP_ONLY', 'PENDING', null, null, twoHoursAgo
    );
    insertDispatch.run(
      a2.lastInsertRowid, 14, 1.59, 140,
      'AB- phù hợp • 140 ngày • Cách 1.59 km', 'IN_APP_ONLY', 'COMPLETED', 15, yesterday, yesterday
    );

    db.prepare(`
      INSERT INTO donation_logs (donor_id, hospital_id, alert_id, component, units, donated_at, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(14, 2, a2.lastInsertRowid, 'whole_blood', 1, daysAgoISO(140), 'Hoàn thành ca hiến khẩn cấp AB-');
  }
}

module.exports = { initDb, getVapidKeys, getAuthSecret, seedDatabaseIfEmpty, daysAgoISO };
