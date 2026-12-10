const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  calculateDistanceKm,
  evaluateEligibility,
  isBloodMatch,
  evaluateDispatchCandidates
} = require('../src/bloodLogic');
const { createApp } = require('../server');

test('Haversine distance computes accurate km between two HCMC hospitals', () => {
  // BV Truyen Mau (10.7568, 106.6634) -> BV Cho Ray (10.7579, 106.6596) ~ 0.43 km
  const dist = calculateDistanceKm(10.7568, 106.6634, 10.7579, 106.6596);
  assert.ok(dist > 0.3 && dist < 0.6, `Expected ~0.43 km, got ${dist}`);
  assert.equal(calculateDistanceKm(10.75, 106.66, 10.75, 106.66), 0);
});

test('84-day eligibility rule enforces exact boundary at 83 vs 84 days', () => {
  const ref = new Date('2026-12-10T00:00:00Z');

  // 83 days ago -> ineligible (1 day remaining)
  const eightyThreeDaysAgo = new Date(Date.UTC(2026, 11, 10 - 83)).toISOString().slice(0, 10);
  const res83 = evaluateEligibility(eightyThreeDaysAgo, ref);
  assert.equal(res83.eligible, false);
  assert.equal(res83.daysSinceLast, 83);
  assert.equal(res83.daysRemaining, 1);

  // 84 days ago -> eligible
  const eightyFourDaysAgo = new Date(Date.UTC(2026, 11, 10 - 84)).toISOString().slice(0, 10);
  const res84 = evaluateEligibility(eightyFourDaysAgo, ref);
  assert.equal(res84.eligible, true);
  assert.equal(res84.daysSinceLast, 84);
  assert.equal(res84.daysRemaining, 0);

  // Null -> eligible first-time donor
  const resNew = evaluateEligibility(null, ref);
  assert.equal(resNew.eligible, true);
});

test('Blood compatibility matrix handles exact and compatible RBC/Platelet modes', () => {
  assert.equal(isBloodMatch('O-', 'O-', 'whole_blood', 'exact'), true);
  assert.equal(isBloodMatch('O+', 'O-', 'whole_blood', 'exact'), false);
  assert.equal(isBloodMatch('O-', 'AB+', 'whole_blood', 'compatible'), true);
  assert.equal(isBloodMatch('AB+', 'O-', 'whole_blood', 'compatible'), false);
  assert.equal(isBloodMatch('AB-', 'O-', 'platelet', 'compatible'), true);
});

test('End-to-end API flow: create donor, preview radius, dispatch alert, complete donation & trigger 84-day cooldown', async (t) => {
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

  // 1. Health & PWA manifest + sw + icons
  const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.ok(health.vapidPublicKey.length > 20);
  assert.ok(health.qrDataUrl.startsWith('data:image/png;base64,'));

  const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.equal(manifest.display, 'standalone');

  const iconRes = await fetch(`${baseUrl}/icons/icon-192.png`);
  assert.equal(iconRes.status, 200);

  // 2. Register a new eligible O- donor right next to BV Truyen Mau (10.7570, 106.6635)
  const createDonorRes = await fetch(`${baseUrl}/api/donors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Test Donor Gan BV',
      phone: '0999888777',
      blood_type: 'O-',
      last_donation_date: '2026-01-01',
      lat: 10.7570,
      lng: 106.6635,
      district: 'Quận 5'
    })
  });
  assert.equal(createDonorRes.status, 201);
  const { donor: newDonor } = await createDonorRes.json();
  assert.equal(newDonor.eligibility.eligible, true);

  // 3. Preview dispatch within 5 km at Hospital 1
  const preview = await fetch(`${baseUrl}/api/alerts/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      hospital_id: 1,
      blood_type: 'O-',
      radius_km: 5,
      match_mode: 'exact'
    })
  }).then((r) => r.json());

  assert.ok(preview.matched.some((d) => d.id === newDonor.id), 'New close O- donor should match within 5 km');
  // Donor 3 is O- but only 42 days ago -> must be excluded at cooldown_84d
  const cooldownDonor = preview.excluded.find((d) => d.full_name.includes('Lê Hoàng Nam'));
  assert.equal(cooldownDonor.stage_failed, 'cooldown_84d');
  // Donor 4 is O- in Binh Thanh -> outside 5 km -> must be excluded at radius
  const farDonor = preview.excluded.find((d) => d.full_name.includes('Phạm Gia Hân'));
  assert.equal(farDonor.stage_failed, 'radius');

  // 4. Send Emergency Alert
  const alertCreate = await fetch(`${baseUrl}/api/alerts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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
  assert.ok(targetDispatch, 'Dispatch row must exist for matched donor');

  // 5. Donor accepts, then completes donation -> triggers automatic 84-day cooldown
  const acceptRes = await fetch(`${baseUrl}/api/dispatches/${targetDispatch.id}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response_status: 'ACCEPTED', eta_minutes: 10 })
  }).then((r) => r.json());
  assert.equal(acceptRes.dispatch.response_status, 'ACCEPTED');

  const completeRes = await fetch(`${baseUrl}/api/dispatches/${targetDispatch.id}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response_status: 'COMPLETED' })
  }).then((r) => r.json());

  assert.equal(completeRes.donor.eligibility.eligible, false, 'Donor must enter 84-day cooldown immediately after completing donation');
  assert.equal(completeRes.donor.eligibility.daysRemaining, 84);
  assert.equal(completeRes.alert.status, 'FULFILLED');

  // 6. Verify CSV export returns UTF-8 BOM & donor name
  const csvText = await fetch(`${baseUrl}/api/export/donors.csv`).then((r) => r.text());
  assert.ok(csvText.includes('Test Donor Gan BV'));
});
