const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  calculateDistanceKm,
  evaluateEligibility,
  isBloodMatch
} = require('../src/bloodLogic');
const { createApp } = require('../server');

test('Haversine distance computes accurate km between two HCMC hospitals', () => {
  const dist = calculateDistanceKm(10.7568, 106.6634, 10.7579, 106.6596);
  assert.ok(dist > 0.3 && dist < 0.6, `Expected ~0.43 km, got ${dist}`);
  assert.equal(calculateDistanceKm(10.75, 106.66, 10.75, 106.66), 0);
});

test('84-day eligibility rule enforces exact boundary at 83 vs 84 days', () => {
  const ref = new Date('2026-12-10T00:00:00Z');
  const eightyThreeDaysAgo = new Date(Date.UTC(2026, 11, 10 - 83)).toISOString().slice(0, 10);
  const res83 = evaluateEligibility(eightyThreeDaysAgo, ref);
  assert.equal(res83.eligible, false);
  assert.equal(res83.daysRemaining, 1);

  const eightyFourDaysAgo = new Date(Date.UTC(2026, 11, 10 - 84)).toISOString().slice(0, 10);
  const res84 = evaluateEligibility(eightyFourDaysAgo, ref);
  assert.equal(res84.eligible, true);
  assert.equal(res84.daysRemaining, 0);

  assert.equal(evaluateEligibility(null, ref).eligible, true);
});

test('Blood compatibility matrix handles exact and compatible RBC/Platelet modes', () => {
  assert.equal(isBloodMatch('O-', 'O-', 'whole_blood', 'exact'), true);
  assert.equal(isBloodMatch('O+', 'O-', 'whole_blood', 'exact'), false);
  assert.equal(isBloodMatch('O-', 'AB+', 'whole_blood', 'compatible'), true);
  assert.equal(isBloodMatch('AB+', 'O-', 'whole_blood', 'compatible'), false);
  assert.equal(isBloodMatch('AB-', 'O-', 'platelet', 'compatible'), true);
});

test('End-to-end role-based flow: donor register/login, admin QTV login, dispatch alert, donor accept & 84-day cooldown', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodbridge-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const { app, db } = createApp({ dbPath, port: 0 });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  t.after(() => {
    server.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // 1. Unauthenticated access to admin bootstrap must be rejected (401)
  const unauthRes = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(unauthRes.status, 401);

  // 2. Donor registers a new account with phone & password
  const regRes = await fetch(`${baseUrl}/api/auth/donor/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Nguyen Mobile Donor',
      phone: '0999888777',
      password: 'secret123',
      blood_type: 'O-',
      last_donation_date: '2026-01-01',
      lat: 10.7570,
      lng: 106.6635,
      district: 'Quận 5'
    })
  });
  assert.equal(regRes.status, 201);
  const { token: donorToken, donor: newDonor } = await regRes.json();
  assert.ok(donorToken);
  assert.equal(newDonor.eligibility.eligible, true);

  // Donor cannot call Admin alert endpoint (401)
  const donorTryAdmin = await fetch(`${baseUrl}/api/alerts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${donorToken}` },
    body: JSON.stringify({ blood_type: 'O-' })
  });
  assert.equal(donorTryAdmin.status, 401);

  // Donor logs in with phone & password
  const loginDonorRes = await fetch(`${baseUrl}/api/auth/donor/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '0999888777', password: 'secret123' })
  });
  assert.equal(loginDonorRes.status, 200);

  // 3. Admin QTV logs in & checks provinces/hospitals
  const adminLoginRes = await fetch(`${baseUrl}/api/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' })
  });
  assert.equal(adminLoginRes.status, 200);
  const { token: adminToken } = await adminLoginRes.json();

  const bootstrap = await fetch(`${baseUrl}/api/bootstrap`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  }).then((r) => r.json());
  assert.ok(bootstrap.provinces.includes('Hà Nội'));
  assert.ok(bootstrap.provinces.includes('Đà Nẵng'));
  assert.ok(bootstrap.hospitals.length >= 22);

  // Admin adds a new provincial hospital
  const addHospRes = await fetch(`${baseUrl}/api/hospitals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      province: 'Nghệ An',
      district: 'TP. Vinh',
      name: 'BV Hữu nghị Đa khoa Nghệ An',
      lat: 18.698,
      lng: 105.689
    })
  });
  assert.equal(addHospRes.status, 201);

  // 4. Admin sends Emergency Alert within 5 km
  const alertCreate = await fetch(`${baseUrl}/api/alerts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      hospital_id: 1,
      blood_type: 'O-',
      units_needed: 1,
      urgency: 'CRITICAL',
      radius_km: 5,
      match_mode: 'exact',
      patient_note: 'Test ca cấp cứu'
    })
  });
  assert.equal(alertCreate.status, 201);
  const createdAlert = await alertCreate.json();
  const targetDispatch = createdAlert.dispatches.find((dp) => dp.donor_id === newDonor.id);
  assert.ok(targetDispatch, 'New mobile donor must receive alert dispatch');

  // 5. Donor checks inbox & accepts
  const inboxRes = await fetch(`${baseUrl}/api/donors/${newDonor.id}/inbox`, {
    headers: { Authorization: `Bearer ${donorToken}` }
  }).then((r) => r.json());
  assert.ok(inboxRes.inbox.some((i) => i.alert.id === createdAlert.alert.id));

  const acceptRes = await fetch(`${baseUrl}/api/dispatches/${targetDispatch.id}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${donorToken}` },
    body: JSON.stringify({ response_status: 'ACCEPTED', eta_minutes: 10 })
  }).then((r) => r.json());
  assert.equal(acceptRes.dispatch.response_status, 'ACCEPTED');

  // 6. Admin marks donation COMPLETED -> triggers 84-day cooldown
  const completeRes = await fetch(`${baseUrl}/api/dispatches/${targetDispatch.id}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ response_status: 'COMPLETED' })
  }).then((r) => r.json());

  assert.equal(completeRes.donor.eligibility.eligible, false);
  assert.equal(completeRes.donor.eligibility.daysRemaining, 84);
  assert.equal(completeRes.alert.status, 'FULFILLED');

  // 7. Admin exports CSV with token query param
  const csvText = await fetch(`${baseUrl}/api/export/donors.csv?token=${encodeURIComponent(adminToken)}`).then((r) => r.text());
  assert.ok(csvText.includes('Nguyen Mobile Donor'));

  // 8. Reverse geocode endpoint validates inputs and returns structured address/fallback
  const badGeo = await fetch(`${baseUrl}/api/geocode/reverse?lat=abc&lng=106`);
  assert.equal(badGeo.status, 400);
  const okGeo = await fetch(`${baseUrl}/api/geocode/reverse?lat=10.7568&lng=106.6634`).then((r) => r.json());
  assert.ok(okGeo.district && okGeo.address_note);

  // 8b. FCM Token registration endpoint stores fcm:// device subscription
  const fcmReg = await fetch(`${baseUrl}/api/push/fcm-register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${donorToken}` },
    body: JSON.stringify({ donor_id: newDonor.id, fcm_token: 'sample-fcm-device-token-123' })
  });
  assert.equal(fcmReg.status, 200);
  const fcmData = await fcmReg.json();
  assert.equal(fcmData.donor.push_enabled, true);

  // 9. Database Snapshot Backup & Restore preserves donor account & tokens across container rebuild
  const backupRes = await fetch(`${baseUrl}/api/admin/backup`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  }).then((r) => r.json());
  assert.ok(backupRes.tables && backupRes.tables.donors.some((d) => d.phone === '0999888777'));

  const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodbridge-restore-'));
  const dbPath2 = path.join(tmpDir2, 'restored.db');
  const app2Wrap = createApp({ dbPath: dbPath2, port: 0 });
  const srv2 = await new Promise((resolve) => {
    const s = app2Wrap.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const base2 = `http://127.0.0.1:${srv2.address().port}`;
    const admin2 = await fetch(`${base2}/api/auth/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' })
    }).then((r) => r.json());
    const restoreRes = await fetch(`${base2}/api/admin/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin2.token}` },
      body: JSON.stringify(backupRes)
    });
    assert.equal(restoreRes.status, 200);
    // Old donor token still authenticates on the freshly restored container because auth_secret was preserved!
    const meOnNewContainer = await fetch(`${base2}/api/auth/me`, {
      headers: { Authorization: `Bearer ${donorToken}` }
    });
    assert.equal(meOnNewContainer.status, 200);
  } finally {
    srv2.close();
    app2Wrap.db.close();
    fs.rmSync(tmpDir2, { recursive: true, force: true });
  }
});
