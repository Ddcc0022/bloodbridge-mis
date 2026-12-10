/* BloodBridge MIS Frontend Application */

const state = {
  tab: 'donor',
  bootstrap: null,
  analytics: null,
  selectedDonorId: null,
  selectedAlertId: null,
  selectedBloodType: 'O-',
  customOrigin: { enabled: false, lat: null, lng: null },
  preview: null,
  deferredInstallPrompt: null,
  swRegistration: null,
  map: null,
  mapLayers: {
    tile: null,
    circle: null,
    hospitalMarker: null,
    donorLayer: null
  }
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, isEmergency = false) {
  const stack = document.getElementById('toastStack');
  const el = document.createElement('div');
  el.className = `toast${isEmergency ? ' emergency' : ''}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, isEmergency ? 6500 : 3800);
}

function playAlertBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(660, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // Audio playback blocked before user gesture
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function haversineKm(lat1, lng1, lat2, lng2) {
  if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 100) / 100;
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function switchTab(tabName) {
  state.tab = tabName;
  document.querySelectorAll('.tab-panel').forEach((el) => el.classList.remove('active'));
  document.getElementById(`panel-${tabName}`)?.classList.add('active');

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  if (tabName === 'dispatch') {
    setTimeout(() => {
      initOrUpdateMap();
      if (state.map) state.map.invalidateSize();
    }, 60);
  } else if (tabName === 'mis') {
    loadAnalytics();
  }
}

async function refreshBootstrap() {
  const data = await api('/api/bootstrap');
  state.bootstrap = data;

  const donors = data.donors || [];
  if (!state.selectedDonorId || !donors.some((d) => d.id === state.selectedDonorId)) {
    const saved = Number(localStorage.getItem('bb_donor_id'));
    const validSaved = donors.find((d) => d.id === saved);
    state.selectedDonorId = validSaved ? validSaved.id : (donors[0]?.id || null);
  }

  const alerts = data.alerts || [];
  if (!state.selectedAlertId || !alerts.some((a) => a.id === state.selectedAlertId)) {
    state.selectedAlertId = alerts[0]?.id || null;
  }

  renderDonorSelector();
  renderCurrentDonor();
  renderHospitalSelect();
  renderAlertSelect();
  await renderDonorInbox();
  await refreshPreview();
  if (state.tab === 'mis') {
    await loadAnalytics();
  }
}

function renderDonorSelector() {
  const select = document.getElementById('donorSelect');
  const donors = state.bootstrap?.donors || [];
  select.innerHTML = donors
    .map((d) => {
      const statusTxt = !d.is_available
        ? 'Tạm nghỉ'
        : d.eligibility.eligible
          ? 'Đủ điều kiện'
          : `Chờ ${d.eligibility.daysRemaining}d`;
      return `<option value="${d.id}" ${d.id === state.selectedDonorId ? 'selected' : ''}>
        ${esc(d.full_name)} (${esc(d.blood_type)}) — ${esc(d.district || 'Chưa rõ')} • ${statusTxt}
      </option>`;
    })
    .join('');
}

function getSelectedDonor() {
  return (state.bootstrap?.donors || []).find((d) => d.id === state.selectedDonorId) || null;
}

function renderCurrentDonor() {
  const donor = getSelectedDonor();
  const hero = document.getElementById('donorHeroCard');
  const gpsDisplay = document.getElementById('gpsCoordsDisplay');
  const gpsBadge = document.getElementById('gpsAccuracyBadge');
  const pushBadge = document.getElementById('pushStatusBadge');

  if (!donor) {
    hero.innerHTML = '<p>Chưa có hồ sơ người hiến.</p>';
    return;
  }

  const elig = donor.eligibility;
  const daysText = elig.daysSinceLast === null ? 'Chưa từng hiến' : `${elig.daysSinceLast} / 84 ngày`;

  hero.innerHTML = `
    <div class="donor-hero-top">
      <div>
        <div style="font-size: 0.78rem; opacity: 0.85; font-weight: 600;">THẺ HIẾN MÁU ĐIỆN TỬ • ID #${donor.id}</div>
        <h2 style="margin: 2px 0 4px; font-size: 1.25rem;">${esc(donor.full_name)}</h2>
        <div style="font-size: 0.84rem; opacity: 0.92;">
          📞 ${esc(donor.phone)} • 📍 ${esc(donor.district || 'Chưa cập nhật')} • ❤️ ${donor.total_donations} lần hiến
        </div>
      </div>
      <div class="blood-badge-lg">${esc(donor.blood_type)}</div>
    </div>

    <div style="margin-top: 14px; background: rgba(15, 23, 42, 0.22); border-radius: 12px; padding: 10px 12px;">
      <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.82rem; font-weight: 700;">
        <span>Chu kỳ hồi phục 84 ngày</span>
        <span>${elig.eligible ? '✅ ĐỦ ĐIỀU KIỆN HIẾN' : `⏳ CÒN ${elig.daysRemaining} NGÀY`}</span>
      </div>
      <div class="cooldown-track">
        <div class="cooldown-fill ${elig.eligible ? '' : 'waiting'}" style="width: ${elig.progressPct}%;"></div>
      </div>
      <div style="display: flex; justify-content: space-between; font-size: 0.76rem; opacity: 0.9;">
        <span>Đã qua: ${daysText}</span>
        <span>Lần gần nhất: ${esc(donor.last_donation_date || 'Chưa có')}</span>
      </div>
    </div>

    <div style="margin-top: 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px;">
      <span style="font-size: 0.82rem; font-weight: 600;">
        Trạng thái nhận tin: ${donor.is_available ? '🟢 Sẵn sàng' : '⚪ Đang tạm nghỉ'}
      </span>
      <button id="btnToggleAvail" class="btn btn-sm" style="background: rgba(255,255,255,0.94); color: #0f172a; border: 0;">
        ${donor.is_available ? 'Tạm nghỉ hiến' : 'Bật Sẵn sàng'}
      </button>
    </div>
  `;

  document.getElementById('btnToggleAvail')?.addEventListener('click', async () => {
    try {
      await api(`/api/donors/${donor.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_available: !donor.is_available })
      });
      await refreshBootstrap();
      showToast(donor.is_available ? 'Đã chuyển sang trạng thái tạm nghỉ.' : 'Đã bật trạng thái Sẵn sàng nhận tin!');
    } catch (err) {
      showToast(err.message);
    }
  });

  if (donor.lat != null && donor.lng != null) {
    gpsDisplay.textContent = `${donor.lat.toFixed(5)}, ${donor.lng.toFixed(5)} (${donor.district || 'Vị trí đã lưu'})`;
    gpsBadge.className = 'badge badge-green';
    gpsBadge.textContent = 'Đã có GPS';
  } else {
    gpsDisplay.textContent = 'Chưa có tọa độ GPS';
    gpsBadge.className = 'badge badge-amber';
    gpsBadge.textContent = 'Cần cập nhật';
  }

  if (donor.push_enabled) {
    pushBadge.className = 'badge badge-green';
    pushBadge.textContent = `Đã bật (${donor.push_device_count} thiết bị)`;
  } else {
    pushBadge.className = 'badge badge-gray';
    pushBadge.textContent = 'Chưa kích hoạt';
  }

  renderNearbyHospitals(donor);
}

function renderNearbyHospitals(donor) {
  const container = document.getElementById('nearbyHospitalsList');
  const hospitals = (state.bootstrap?.hospitals || []).map((h) => ({
    ...h,
    dist: haversineKm(donor.lat, donor.lng, h.lat, h.lng)
  }));
  hospitals.sort((a, b) => (a.dist ?? 999) - (b.dist ?? 999));

  container.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Bệnh viện</th>
          <th>Khoảng cách</th>
          <th>Hotline</th>
          <th>Chỉ đường</th>
        </tr>
      </thead>
      <tbody>
        ${hospitals
          .map((h) => {
            const gmapUrl = `https://www.google.com/maps/dir/?api=1&destination=${h.lat},${h.lng}`;
            const distBadge =
              h.dist == null
                ? '<span class="badge badge-gray">Chưa có GPS</span>'
                : h.dist <= 5
                  ? `<span class="badge badge-green">${h.dist} km</span>`
                  : h.dist <= 10
                    ? `<span class="badge badge-blue">${h.dist} km</span>`
                    : `<span class="badge badge-gray">${h.dist} km</span>`;
            return `
              <tr>
                <td>
                  <strong>${esc(h.name)}</strong><br/>
                  <span class="brand-sub">${esc(h.address)}</span>
                </td>
                <td>${distBadge}</td>
                <td>${esc(h.hotline)}</td>
                <td><a href="${gmapUrl}" target="_blank" rel="noopener" class="btn btn-sm">Maps ↗</a></td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;
}

async function renderDonorInbox() {
  const donor = getSelectedDonor();
  const container = document.getElementById('donorInboxList');
  const countBadge = document.getElementById('inboxCountBadge');
  if (!donor) {
    container.innerHTML = '';
    return;
  }

  const data = await api(`/api/donors/${donor.id}/inbox`);
  const inbox = data.inbox || [];
  const matchedActive = inbox.filter((item) => item.dispatch && item.alert.status === 'ACTIVE');
  countBadge.textContent = `${matchedActive.length} tín hiệu khớp bạn`;

  if (inbox.length === 0) {
    container.innerHTML = '<p class="brand-sub">Hiện chưa có tín hiệu khẩn cấp nào.</p>';
    return;
  }

  container.innerHTML = inbox
    .map(({ alert, dispatch, distance_km }) => {
      const isMatched = Boolean(dispatch);
      const isActive = alert.status === 'ACTIVE';
      const gmapUrl = `https://www.google.com/maps/dir/?api=1&destination=${alert.hospital_lat},${alert.hospital_lng}`;
      const compLabel = alert.component === 'platelet' ? 'Tiểu cầu' : 'Máu toàn phần';

      let statusHtml = '';
      if (!isMatched) {
        statusHtml = `<span class="badge badge-gray">Không thuộc diện lọc của tín hiệu này (Cách ${distance_km ?? '?'} km)</span>`;
      } else if (dispatch.response_status === 'ACCEPTED') {
        statusHtml = `<span class="badge badge-green">✅ Bạn đã nhận hiến (Dự kiến tới trong ${dispatch.eta_minutes || 15} phút)</span>`;
      } else if (dispatch.response_status === 'COMPLETED') {
        statusHtml = `<span class="badge badge-blue">🎖️ Đã hoàn thành hiến máu</span>`;
      } else if (dispatch.response_status === 'DECLINED') {
        statusHtml = `<span class="badge badge-gray">Đã từ chối</span>`;
      } else {
        statusHtml = `<span class="badge badge-red pulse-badge">📩 ĐÃ GỬI THÔNG BÁO ĐẾN BẠN</span>`;
      }

      const actionsHtml =
        isMatched && isActive && dispatch.response_status === 'PENDING'
          ? `
            <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px;">
              <button class="btn btn-emerald btn-sm btn-accept-dispatch" data-id="${dispatch.id}" data-eta="15">
                ✅ Tôi sẵn sàng hiến (tới trong 15p)
              </button>
              <button class="btn btn-sm btn-decline-dispatch" data-id="${dispatch.id}">
                Không thể lúc này
              </button>
              <a href="${gmapUrl}" target="_blank" rel="noopener" class="btn btn-sm">🗺️ Chỉ đường</a>
            </div>
          `
          : `
            <div style="margin-top: 8px;">
              <a href="${gmapUrl}" target="_blank" rel="noopener" class="btn btn-sm">🗺️ Mở Google Maps tới bệnh viện</a>
            </div>
          `;

      return `
        <div class="alert-card ${isActive ? 'critical' : 'fulfilled'}">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <span class="badge ${isActive ? 'badge-red' : 'badge-green'}">${isActive ? alert.urgency : 'ĐÃ ĐỦ MÁU'}</span>
              <strong style="font-size: 1rem;">Cần nhóm ${esc(alert.blood_type)} (${esc(compLabel)})</strong>
            </div>
            <span class="badge badge-blue">📍 Cách ${distance_km ?? '?'} km</span>
          </div>
          <div style="font-size: 0.88rem; font-weight: 700;">${esc(alert.hospital_name)}</div>
          <div class="brand-sub" style="margin-bottom: 6px;">${esc(alert.hospital_address)} • Cần ${alert.units_needed} đơn vị</div>
          ${alert.patient_note ? `<div style="font-size: 0.84rem; background: var(--surface-muted); padding: 7px 10px; border-radius: 8px; margin-bottom: 8px;">${esc(alert.patient_note)}</div>` : ''}
          <div>${statusHtml}</div>
          ${actionsHtml}
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.btn-accept-dispatch').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/dispatches/${btn.dataset.id}/respond`, {
          method: 'POST',
          body: JSON.stringify({ response_status: 'ACCEPTED', eta_minutes: Number(btn.dataset.eta) || 15 })
        });
        showToast('Cảm ơn bạn! Bệnh viện đã nhận được xác nhận đang di chuyển của bạn.');
        await refreshBootstrap();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  container.querySelectorAll('.btn-decline-dispatch').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/dispatches/${btn.dataset.id}/respond`, {
          method: 'POST',
          body: JSON.stringify({ response_status: 'DECLINED' })
        });
        showToast('Đã ghi nhận phản hồi.');
        await refreshBootstrap();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

// Geolocation Actions
function requestBrowserGps() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Trình duyệt không hỗ trợ định vị GPS'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      (err) => {
        if (err.code === 1) reject(new Error('Bạn đã từ chối quyền truy cập GPS. Hãy bật Vị trí cho trang web này.'));
        else if (err.code === 2) reject(new Error('Không thể xác định tín hiệu GPS lúc này (hãy thử dùng vị trí mô phỏng).'));
        else reject(new Error('Hết thời gian chờ tín hiệu GPS.'));
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  });
}

async function handleUpdateDonorGps() {
  const donor = getSelectedDonor();
  if (!donor) return;
  const btn = document.getElementById('btnUpdateGps');
  btn.disabled = true;
  btn.textContent = '⏳ Đang lấy tọa độ GPS...';
  try {
    const coords = await requestBrowserGps();
    await api(`/api/donors/${donor.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        lat: coords.lat,
        lng: coords.lng,
        district: `GPS thực tế (±${Math.round(coords.accuracy)}m)`
      })
    });
    await refreshBootstrap();
    showToast(`Đã cập nhật GPS thực tế: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '📍 Cập nhật Vị trí GPS Thực tế';
  }
}

// Web Push Registration
async function handleEnablePush() {
  const donor = getSelectedDonor();
  if (!donor) return;

  if (!window.isSecureContext) {
    showToast('Trình duyệt yêu cầu HTTPS (hoặc localhost) để bật Push Notification. Hãy xem nút Tải về Điện thoại!');
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    showToast('Trình duyệt này không hỗ trợ Web Push. Trên iPhone hãy dùng Safari → Thêm vào Màn hình chính.');
    return;
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      showToast('Bạn chưa cấp quyền Thông báo cho trình duyệt.');
      return;
    }

    const reg = state.swRegistration || (await navigator.serviceWorker.ready);
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(state.bootstrap.vapidPublicKey)
      });
    }

    const ua = navigator.userAgent.includes('Mobile') ? 'Điện thoại' : 'Máy tính';
    await api('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({
        donor_id: donor.id,
        subscription: sub.toJSON(),
        device_label: `${ua} (${navigator.platform || 'Web'})`
      })
    });

    await refreshBootstrap();
    showToast(`Đã kích hoạt Thông báo Đẩy cho ${donor.full_name}!`);
  } catch (err) {
    showToast(`Không thể bật Push: ${err.message}`);
  }
}

async function handleTestPush() {
  const donor = getSelectedDonor();
  if (!donor) return;
  try {
    const res = await api('/api/push/test', {
      method: 'POST',
      body: JSON.stringify({ donor_id: donor.id })
    });
    if (res.pushResult.sent > 0) {
      showToast('Đã gửi Push Notification thật tới thiết bị!');
    } else {
      showToast('Đã gửi tin thử trong app (hãy bấm "Bật Thông báo" nếu muốn nhận thông báo hệ thống).');
    }
  } catch (err) {
    showToast(err.message);
  }
}

// Hospital Dispatch & Live DSS Preview
function renderBloodButtons() {
  const grid = document.getElementById('alertBloodGrid');
  const types = state.bootstrap?.bloodTypes || ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];
  grid.innerHTML = types
    .map(
      (bt) => `<button type="button" class="blood-chip ${bt === state.selectedBloodType ? 'active' : ''}" data-bt="${bt}">${bt}</button>`
    )
    .join('');

  grid.querySelectorAll('.blood-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedBloodType = btn.dataset.bt;
      renderBloodButtons();
      refreshPreview();
    });
  });
}

function renderHospitalSelect() {
  const select = document.getElementById('alertHospitalSelect');
  const hospitals = state.bootstrap?.hospitals || [];
  const currentVal = select.value;
  select.innerHTML = hospitals
    .map((h) => `<option value="${h.id}">${esc(h.name)} (${esc(h.district)})</option>`)
    .join('');
  if (currentVal && hospitals.some((h) => String(h.id) === currentVal)) {
    select.value = currentVal;
  }
  renderBloodButtons();
}

async function refreshPreview() {
  if (!state.bootstrap) return;
  const hospitalId = Number(document.getElementById('alertHospitalSelect').value || 1);
  const component = document.getElementById('alertComponent').value;
  const matchMode = document.getElementById('alertMatchMode').value;
  const radiusKm = Number(document.getElementById('alertRadius').value || 5);

  document.getElementById('radiusValLabel').textContent = `${radiusKm} km`;

  const payload = {
    hospital_id: hospitalId,
    blood_type: state.selectedBloodType,
    component,
    match_mode: matchMode,
    radius_km: radiusKm,
    custom_lat: state.customOrigin.enabled ? state.customOrigin.lat : null,
    custom_lng: state.customOrigin.enabled ? state.customOrigin.lng : null
  };

  try {
    const preview = await api('/api/alerts/preview', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    state.preview = preview;

    const { funnel, matched } = preview;
    const previewBox = document.getElementById('dssPreviewBox');
    const previewNames = matched
      .slice(0, 4)
      .map((m) => `${esc(m.full_name)} (${m.blood_type}, ${m.distance_km} km)`)
      .join(' • ');

    previewBox.className = `notice-box ${matched.length > 0 ? 'notice-blue' : 'notice-amber'}`;
    previewBox.innerHTML = `
      <strong>Phễu lọc DSS trực tiếp (${esc(state.selectedBloodType)} • ${radiusKm} km):</strong><br/>
      Kiểm tra <strong>${funnel.total_checked}</strong> hồ sơ →
      Khớp máu: <strong>${funnel.blood_matched_count}</strong> →
      Đủ 84 ngày: <strong>${funnel.eligible_count}</strong> →
      <strong style="color: var(--primary-dark);">Trong bán kính: ${funnel.radius_matched_count} người</strong>
      ${matched.length > 0 ? `<div class="brand-sub" style="margin-top: 4px; color: #1e3a8a;">Sẽ gửi tin tới: ${previewNames}${matched.length > 4 ? ` và ${matched.length - 4} người khác` : ''}</div>` : '<div class="brand-sub" style="margin-top:4px;">Gợi ý: Hãy mở rộng bán kính lên 10–15 km hoặc bật chế độ "Tương thích truyền máu".</div>'}
    `;

    document.getElementById('mapSummaryBadge').textContent = `${matched.length} ứng viên trong ${radiusKm} km`;
    document.getElementById('mapSummaryBadge').className = `badge ${matched.length > 0 ? 'badge-green' : 'badge-amber'}`;

    if (state.tab === 'dispatch') {
      initOrUpdateMap();
    }
  } catch (err) {
    console.error(err);
  }
}

function initOrUpdateMap() {
  if (typeof L === 'undefined' || !state.preview) return;
  const mapEl = document.getElementById('radarMap');
  if (!mapEl) return;

  const { hospital, matched, excluded } = state.preview;
  const radiusKm = Number(document.getElementById('alertRadius').value || 5);

  if (!state.map) {
    state.map = L.map('radarMap', { zoomControl: true }).setView([hospital.lat, hospital.lng], 13);
    state.mapLayers.tile = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    });
    state.mapLayers.tile.on('tileerror', () => {
      // Keep clean CSS radar grid visible when offline
    });
    state.mapLayers.tile.addTo(state.map);

    state.mapLayers.donorLayer = L.layerGroup().addTo(state.map);

    state.map.on('click', (e) => {
      if (!document.getElementById('useCustomOrigin').checked) return;
      state.customOrigin = { enabled: true, lat: e.latlng.lat, lng: e.latlng.lng };
      const label = document.getElementById('customOriginLabel');
      label.style.display = 'block';
      label.textContent = `Điểm cấp cứu tùy chỉnh: ${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
      refreshPreview();
    });
  }

  // Clear previous overlays
  if (state.mapLayers.circle) state.mapLayers.circle.remove();
  if (state.mapLayers.hospitalMarker) state.mapLayers.hospitalMarker.remove();
  state.mapLayers.donorLayer.clearLayers();

  // Draw search radius circle
  state.mapLayers.circle = L.circle([hospital.lat, hospital.lng], {
    radius: radiusKm * 1000,
    color: '#dc2626',
    weight: 2,
    dashArray: '6 5',
    fillColor: '#ef4444',
    fillOpacity: 0.12
  }).addTo(state.map);

  // Hospital Marker
  const hospIcon = L.divIcon({
    className: '',
    html: `<div style="width:28px;height:28px;border-radius:50%;background:#dc2626;color:#fff;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:14px;">+</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });

  state.mapLayers.hospitalMarker = L.marker([hospital.lat, hospital.lng], { icon: hospIcon })
    .addTo(state.map)
    .bindPopup(`<strong>${esc(hospital.name)}</strong><br/>Tâm tìm kiếm bán kính ${radiusKm} km`);

  // Donor Markers
  const allEvaluated = [...matched, ...excluded];
  for (const d of allEvaluated) {
    if (d.lat == null || d.lng == null) continue;
    let color = '#64748b';
    if (d.matched) color = '#059669';
    else if (d.stage_failed === 'cooldown_84d') color = '#f59e0b';

    const icon = L.divIcon({
      className: '',
      html: `<div style="min-width:26px;height:26px;padding:0 5px;border-radius:999px;background:${color};color:#fff;border:2px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:10px;">${esc(d.blood_type)}</div>`,
      iconSize: [28, 26],
      iconAnchor: [14, 13]
    });

    L.marker([d.lat, d.lng], { icon })
      .addTo(state.mapLayers.donorLayer)
      .bindPopup(`
        <strong>${esc(d.full_name)} (${esc(d.blood_type)})</strong><br/>
        Khoảng cách: <b>${d.distance_km} km</b><br/>
        Trạng thái: ${esc(d.match_reason)}
      `);
  }

  state.map.fitBounds(state.mapLayers.circle.getBounds(), { padding: [24, 24], maxZoom: 14 });
}

function renderAlertSelect() {
  const select = document.getElementById('alertDetailSelect');
  const alerts = state.bootstrap?.alerts || [];
  if (alerts.length === 0) {
    select.innerHTML = '<option value="">Chưa có cảnh báo nào</option>';
    document.getElementById('selectedAlertDetail').innerHTML = '<p class="brand-sub">Hãy phát tín hiệu khẩn cấp đầu tiên ở cột bên trái.</p>';
    return;
  }

  select.innerHTML = alerts
    .map(
      (a) => `<option value="${a.id}" ${a.id === state.selectedAlertId ? 'selected' : ''}>
        #${a.id} • ${esc(a.blood_type)} (${a.radius_km} km) — ${esc(a.hospital_code)} [${a.status}]
      </option>`
    )
    .join('');

  renderSelectedAlertDetail();
}

async function renderSelectedAlertDetail() {
  const container = document.getElementById('selectedAlertDetail');
  if (!state.selectedAlertId) return;

  try {
    const data = await api(`/api/alerts/${state.selectedAlertId}`);
    const { alert, dispatches } = data;

    container.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 8px; margin-bottom: 10px;">
        <div>
          <span class="badge ${alert.status === 'ACTIVE' ? 'badge-red' : alert.status === 'FULFILLED' ? 'badge-green' : 'badge-gray'}">${alert.status}</span>
          <strong style="margin-left: 6px;">${esc(alert.hospital_name)}</strong>
          <div class="brand-sub">Cần ${alert.units_needed} đơn vị ${esc(alert.blood_type)} (${alert.component === 'platelet' ? 'Tiểu cầu' : 'Máu toàn phần'}) • Bán kính ${alert.radius_km} km • ${esc(alert.created_at)}</div>
        </div>
        <div style="display: flex; gap: 6px;">
          ${alert.status === 'ACTIVE' ? `
            <button id="btnFulfillAlert" class="btn btn-emerald btn-sm">✓ Đánh dấu Đủ máu</button>
            <button id="btnCancelAlert" class="btn btn-sm">Hủy ca</button>
          ` : ''}
        </div>
      </div>

      <div class="funnel-grid">
        <div class="funnel-step"><strong>${alert.total_checked}</strong><span>Tổng hồ sơ DB</span></div>
        <div class="funnel-step"><strong>${alert.blood_matched_count}</strong><span>Khớp nhóm máu</span></div>
        <div class="funnel-step"><strong>${alert.eligible_count}</strong><span>Đủ ≥ 84 ngày</span></div>
        <div class="funnel-step highlight"><strong>${alert.radius_matched_count}</strong><span>Trong ${alert.radius_km} km</span></div>
      </div>

      <h3 style="font-size: 0.88rem; margin: 12px 0 8px;">Danh sách Người hiến Đã nhận Thông báo (${dispatches.length})</h3>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Người hiến</th>
              <th>Nhóm</th>
              <th>Khoảng cách</th>
              <th>Kênh gửi</th>
              <th>Phản hồi</th>
              <th>Thao tác Bệnh viện</th>
            </tr>
          </thead>
          <tbody>
            ${
              dispatches.length === 0
                ? '<tr><td colspan="6" class="brand-sub">Không có người hiến nào thỏa mãn tất cả điều kiện trong bán kính này.</td></tr>'
                : dispatches
                    .map((dp) => {
                      const pushBadge =
                        dp.dispatch_status === 'SENT'
                          ? '<span class="badge badge-green">Web Push đã gửi</span>'
                          : '<span class="badge badge-blue">In-App Live</span>';
                      const respBadge =
                        dp.response_status === 'ACCEPTED'
                          ? `<span class="badge badge-green">Chấp nhận (${dp.eta_minutes || 15}p)</span>`
                          : dp.response_status === 'COMPLETED'
                            ? '<span class="badge badge-blue">Đã hiến xong</span>'
                            : dp.response_status === 'DECLINED'
                              ? '<span class="badge badge-gray">Từ chối</span>'
                              : '<span class="badge badge-amber">Chờ phản hồi</span>';
                      const actionBtn =
                        dp.response_status !== 'COMPLETED'
                          ? `<button class="btn btn-sm btn-complete-donation" data-id="${dp.id}">✓ Xác nhận đã hiến</button>`
                          : '<span class="brand-sub">Đã khóa 84 ngày</span>';
                      return `
                        <tr>
                          <td><strong>${esc(dp.full_name)}</strong><br/><span class="brand-sub">${esc(dp.phone)}</span></td>
                          <td><span class="badge badge-red">${esc(dp.blood_type)}</span></td>
                          <td><strong>${dp.distance_km} km</strong></td>
                          <td>${pushBadge}</td>
                          <td>${respBadge}</td>
                          <td>${actionBtn}</td>
                        </tr>
                      `;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
    `;

    document.getElementById('btnFulfillAlert')?.addEventListener('click', async () => {
      await api(`/api/alerts/${alert.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'FULFILLED' }) });
      showToast('Đã đóng ca cấp cứu với trạng thái Đủ máu.');
      await refreshBootstrap();
    });

    document.getElementById('btnCancelAlert')?.addEventListener('click', async () => {
      await api(`/api/alerts/${alert.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'CANCELLED' }) });
      showToast('Đã hủy tín hiệu cảnh báo.');
      await refreshBootstrap();
    });

    container.querySelectorAll('.btn-complete-donation').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/dispatches/${btn.dataset.id}/respond`, {
          method: 'POST',
          body: JSON.stringify({ response_status: 'COMPLETED' })
        });
        showToast('Đã ghi nhận hiến máu thành công! Chu kỳ 84 ngày của người hiến đã tự động kích hoạt.');
        await refreshBootstrap();
      });
    });
  } catch (err) {
    container.innerHTML = `<p class="brand-sub">${esc(err.message)}</p>`;
  }
}

// MIS Analytics & Database Tab
async function loadAnalytics() {
  const data = await api('/api/analytics');
  state.analytics = data;
  const k = data.kpis;

  document.getElementById('misKpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Tổng hồ sơ Người hiến</div>
      <div class="kpi-value">${k.totalDonors}</div>
      <div class="kpi-sub">Thiết bị bật Web Push: ${k.pushReadyDonors}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Sẵn sàng hiến (≥ 84 ngày)</div>
      <div class="kpi-value" style="color: var(--emerald);">${k.eligibleDonors} <span style="font-size: 0.95rem;">(${k.eligibilityRatePct}%)</span></div>
      <div class="kpi-sub">Đang hồi phục &lt; 84 ngày: ${k.cooldownDonors}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Tổng Tín hiệu Khẩn cấp</div>
      <div class="kpi-value" style="color: var(--primary);">${k.totalAlerts}</div>
      <div class="kpi-sub">Đang hoạt động: ${k.activeAlerts} • Hoàn tất: ${k.fulfilledAlerts}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Tỷ lệ Chấp nhận Điều phối</div>
      <div class="kpi-value" style="color: var(--blue);">${k.responseAcceptRatePct}%</div>
      <div class="kpi-sub">ETA trung bình: ${k.avgEtaMinutes !== null ? `${k.avgEtaMinutes} phút` : 'Chưa có'}</div>
    </div>
  `;

  // Blood distribution chart
  const maxBlood = Math.max(1, ...Object.values(data.byBloodType).map((v) => v.total));
  document.getElementById('bloodChart').innerHTML = Object.entries(data.byBloodType)
    .map(([bt, stats]) => {
      const ePct = (stats.eligible / maxBlood) * 100;
      const cPct = (stats.cooldown / maxBlood) * 100;
      const uPct = (stats.unavailable / maxBlood) * 100;
      return `
        <div class="chart-row">
          <strong>${esc(bt)}</strong>
          <div class="bar-track" title="Đủ ĐK: ${stats.eligible} | Chờ 84d: ${stats.cooldown} | Nghỉ: ${stats.unavailable}">
            <div class="bar-seg-eligible" style="width:${ePct}%"></div>
            <div class="bar-seg-cooldown" style="width:${cPct}%"></div>
            <div class="bar-seg-off" style="width:${uPct}%"></div>
          </div>
          <span style="text-align:right; color: var(--text-muted);">${stats.eligible}/${stats.total} ĐK</span>
        </div>
      `;
    })
    .join('');

  // District distribution
  const maxDist = Math.max(1, ...Object.values(data.byDistrict).map((v) => v.total));
  document.getElementById('districtChart').innerHTML = Object.entries(data.byDistrict)
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 6)
    .map(([dist, stats]) => {
      const pct = (stats.total / maxDist) * 100;
      return `
        <div class="chart-row" style="grid-template-columns: 120px 1fr 60px;">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(dist)}</span>
          <div class="bar-track"><div class="bar-seg-eligible" style="width:${pct}%; background: var(--blue);"></div></div>
          <span style="text-align:right;">${stats.eligible}/${stats.total}</span>
        </div>
      `;
    })
    .join('');

  // Donation logs
  const logsEl = document.getElementById('donationLogsList');
  if (!data.recentDonations.length) {
    logsEl.innerHTML = '<p class="brand-sub">Chưa có lịch sử hiến máu.</p>';
  } else {
    logsEl.innerHTML = data.recentDonations
      .slice(0, 5)
      .map(
        (l) => `<div style="padding: 6px 0; border-bottom: 1px solid var(--border);">
          <strong>${esc(l.full_name)}</strong> (${esc(l.blood_type)}) → ${esc(l.hospital_name)} • <span class="brand-sub">${esc(l.donated_at)}</span>
        </div>`
      )
      .join('');
  }

  renderDonorMasterTable();
}

function renderDonorMasterTable() {
  const donors = state.bootstrap?.donors || [];
  const q = document.getElementById('dbSearchInput').value.trim().toLowerCase();
  const bt = document.getElementById('dbBloodFilter').value;
  const eligFilter = document.getElementById('dbEligFilter').value;

  const filtered = donors.filter((d) => {
    if (bt && d.blood_type !== bt) return false;
    if (eligFilter === 'eligible' && (!d.is_available || !d.eligibility.eligible)) return false;
    if (eligFilter === 'cooldown' && d.eligibility.eligible) return false;
    if (eligFilter === 'unavailable' && d.is_available) return false;
    if (q) {
      const hay = `${d.full_name} ${d.phone} ${d.district}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  document.getElementById('donorDbTable').innerHTML = `
    <table>
      <thead>
        <tr>
          <th>ID</th>
          <th>Họ tên &amp; SĐT</th>
          <th>Nhóm</th>
          <th>Khu vực</th>
          <th>Hiến gần nhất</th>
          <th>Chu kỳ 84 ngày</th>
          <th>Push</th>
          <th>Mô phỏng ngày hiến</th>
        </tr>
      </thead>
      <tbody>
        ${filtered
          .map((d) => {
            const elig = d.eligibility;
            const badge = !d.is_available
              ? '<span class="badge badge-gray">Tạm nghỉ</span>'
              : elig.eligible
                ? `<span class="badge badge-green">Đủ ĐK (${elig.daysSinceLast ?? 'Mới'} ngày)</span>`
                : `<span class="badge badge-amber">Còn ${elig.daysRemaining} ngày</span>`;

            return `
              <tr>
                <td>#${d.id}</td>
                <td><strong>${esc(d.full_name)}</strong><br/><span class="brand-sub">${esc(d.phone)}</span></td>
                <td><span class="badge badge-red">${esc(d.blood_type)}</span></td>
                <td>${esc(d.district)}</td>
                <td>${esc(d.last_donation_date || 'Chưa hiến')}</td>
                <td>${badge}</td>
                <td>${d.push_enabled ? '🔔 Bật' : '—'}</td>
                <td>
                  <div style="display:flex;gap:4px;">
                    <button class="btn btn-sm btn-set-days" data-id="${d.id}" data-days="0" title="Đặt vừa hiến hôm nay (khóa 84 ngày)">Hôm nay</button>
                    <button class="btn btn-sm btn-set-days" data-id="${d.id}" data-days="100" title="Đặt đã hiến 100 ngày trước (đủ điều kiện)">100d trước</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;

  document.querySelectorAll('.btn-set-days').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const days = Number(btn.dataset.days);
      const target = new Date();
      target.setUTCDate(target.getUTCDate() - days);
      const iso = target.toISOString().slice(0, 10);
      await api(`/api/donors/${btn.dataset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ last_donation_date: iso })
      });
      await refreshBootstrap();
      showToast(`Đã cập nhật ngày hiến gần nhất thành ${iso}.`);
    });
  });
}

// Install & QR Modal
async function openInstallModal() {
  const modal = document.getElementById('installModal');
  modal.classList.add('open');

  const [health, tunnel] = await Promise.all([api('/api/health'), api('/api/tunnel/status')]);
  const qrInput = document.getElementById('qrUrlInput');
  qrInput.value = tunnel.url || health.suggestedMobileUrl;

  const tunnelBtn = document.getElementById('btnStartTunnel');
  const tunnelTxt = document.getElementById('tunnelStatusText');
  if (tunnel.active && tunnel.url) {
    tunnelBtn.textContent = '🛑 Tắt HTTPS';
    tunnelBtn.dataset.active = '1';
    tunnelTxt.textContent = `Đang mở: ${tunnel.url}`;
  } else {
    tunnelBtn.textContent = '⚡ Bật Link HTTPS';
    tunnelBtn.dataset.active = '0';
    tunnelTxt.textContent = 'Bấm để tạo link HTTPS cho GPS & Thông báo đẩy trên điện thoại.';
  }

  const qrRes = await api(`/api/qr?url=${encodeURIComponent(qrInput.value)}`);
  document.getElementById('qrImage').src = qrRes.qrDataUrl;

  const installBtn = document.getElementById('btnTriggerPwaInstall');
  installBtn.style.display = state.deferredInstallPrompt ? 'inline-flex' : 'none';
}

function setupSSE() {
  const statusEl = document.getElementById('liveStatus');
  const es = new EventSource('/api/events');

  es.onopen = () => {
    statusEl.classList.remove('offline');
    statusEl.textContent = 'Live';
  };

  es.onerror = () => {
    statusEl.classList.add('offline');
    statusEl.textContent = 'Kết nối lại...';
  };

  es.addEventListener('emergency_alert', async (ev) => {
    const payload = JSON.parse(ev.data);
    const alert = payload.alert;
    if (payload.matchedDonorIds?.includes(state.selectedDonorId)) {
      playAlertBeep();
      navigator.vibrate?.([250, 100, 250]);
      showToast(`🚨 KHẨN CẤP ${alert.blood_type}: ${alert.hospital_name} đang cần bạn!`, true);
    } else {
      showToast(`Tín hiệu mới #${alert.id}: Cần ${alert.blood_type} tại ${alert.hospital_name}`);
    }
    state.selectedAlertId = alert.id;
    await refreshBootstrap();
  });

  es.addEventListener('dispatch_updated', async () => {
    await refreshBootstrap();
  });

  es.addEventListener('alert_updated', async () => {
    await refreshBootstrap();
  });

  es.addEventListener('donor_updated', async () => {
    await refreshBootstrap();
  });
}

async function init() {
  // Check insecure origin warning (for mobile LAN IP HTTP)
  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    document.getElementById('insecureWarning').style.display = 'block';
  }

  // Register Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        state.swRegistration = reg;
      })
      .catch((err) => console.warn('SW register failed:', err));
  }

  // Capture PWA Install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
  });

  // Tab bindings
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Donor switcher & registration
  document.getElementById('donorSelect').addEventListener('change', async (e) => {
    state.selectedDonorId = Number(e.target.value);
    localStorage.setItem('bb_donor_id', String(state.selectedDonorId));
    renderCurrentDonor();
    await renderDonorInbox();
  });

  const regForm = document.getElementById('registerForm');
  document.getElementById('btnToggleRegister').addEventListener('click', () => {
    regForm.style.display = regForm.style.display === 'none' ? 'block' : 'none';
  });
  document.getElementById('btnCancelRegister').addEventListener('click', () => {
    regForm.style.display = 'none';
  });

  document.getElementById('btnRegGps').addEventListener('click', async () => {
    try {
      const coords = await requestBrowserGps();
      document.getElementById('regLat').value = coords.lat;
      document.getElementById('regLng').value = coords.lng;
      document.getElementById('regGpsText').textContent = `Đã gắn GPS: ${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
    } catch (err) {
      showToast(err.message);
    }
  });

  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const latVal = document.getElementById('regLat').value;
      const lngVal = document.getElementById('regLng').value;
      const res = await api('/api/donors', {
        method: 'POST',
        body: JSON.stringify({
          full_name: document.getElementById('regName').value,
          phone: document.getElementById('regPhone').value,
          blood_type: document.getElementById('regBlood').value,
          last_donation_date: document.getElementById('regLastDate').value || null,
          district: document.getElementById('regDistrict').value || 'TP.HCM',
          lat: latVal ? Number(latVal) : 10.759,
          lng: lngVal ? Number(lngVal) : 106.665
        })
      });
      state.selectedDonorId = res.donor.id;
      localStorage.setItem('bb_donor_id', String(res.donor.id));
      regForm.reset();
      regForm.style.display = 'none';
      await refreshBootstrap();
      showToast(`Đã tạo hồ sơ ${res.donor.full_name} (${res.donor.blood_type})!`);
    } catch (err) {
      showToast(err.message);
    }
  });

  // GPS & Push buttons
  document.getElementById('btnUpdateGps').addEventListener('click', handleUpdateDonorGps);
  document.getElementById('btnApplySimLocation').addEventListener('click', async () => {
    const val = document.getElementById('simLocationSelect').value;
    const donor = getSelectedDonor();
    if (!val || !donor) return;
    const [lat, lng, district] = val.split(',');
    await api(`/api/donors/${donor.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ lat: Number(lat), lng: Number(lng), district })
    });
    await refreshBootstrap();
    showToast(`Đã chuyển vị trí mô phỏng sang ${district}.`);
  });

  document.getElementById('btnEnablePush').addEventListener('click', handleEnablePush);
  document.getElementById('btnTestPush').addEventListener('click', handleTestPush);

  // Dispatch Form bindings
  ['alertHospitalSelect', 'alertComponent', 'alertMatchMode', 'alertRadius'].forEach((id) => {
    document.getElementById(id).addEventListener('input', refreshPreview);
  });

  document.querySelectorAll('.radius-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('alertRadius').value = btn.dataset.km;
      refreshPreview();
    });
  });

  document.getElementById('useCustomOrigin').addEventListener('change', (e) => {
    state.customOrigin.enabled = e.target.checked;
    const label = document.getElementById('customOriginLabel');
    if (e.target.checked) {
      label.style.display = 'block';
      if (!state.customOrigin.lat) {
        const h = state.bootstrap.hospitals.find((item) => String(item.id) === document.getElementById('alertHospitalSelect').value);
        state.customOrigin.lat = h?.lat || 10.7568;
        state.customOrigin.lng = h?.lng || 106.6634;
      }
      label.textContent = `Hãy click bất kỳ đâu trên bản đồ (hoặc bấm "Đặt tại GPS tôi"): ${state.customOrigin.lat.toFixed(4)}, ${state.customOrigin.lng.toFixed(4)}`;
    } else {
      label.style.display = 'none';
    }
    refreshPreview();
  });

  document.getElementById('btnUseMyGpsAsOrigin').addEventListener('click', async () => {
    try {
      const coords = await requestBrowserGps();
      document.getElementById('useCustomOrigin').checked = true;
      state.customOrigin = { enabled: true, lat: coords.lat, lng: coords.lng };
      const label = document.getElementById('customOriginLabel');
      label.style.display = 'block';
      label.textContent = `Điểm cấp cứu đặt tại GPS của bạn: ${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
      await refreshPreview();
      showToast('Đã đặt tâm tìm kiếm tại vị trí GPS của bạn!');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('alertForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btnSendAlert');
    btn.disabled = true;
    btn.textContent = '⏳ Đang lọc dữ liệu & gửi thông báo...';

    try {
      const res = await api('/api/alerts', {
        method: 'POST',
        body: JSON.stringify({
          hospital_id: Number(document.getElementById('alertHospitalSelect').value),
          custom_lat: state.customOrigin.enabled ? state.customOrigin.lat : null,
          custom_lng: state.customOrigin.enabled ? state.customOrigin.lng : null,
          blood_type: state.selectedBloodType,
          component: document.getElementById('alertComponent').value,
          match_mode: document.getElementById('alertMatchMode').value,
          units_needed: Number(document.getElementById('alertUnits').value || 2),
          urgency: document.getElementById('alertUrgency').value,
          radius_km: Number(document.getElementById('alertRadius').value || 5),
          patient_note: document.getElementById('alertNote').value
        })
      });

      state.selectedAlertId = res.alert.id;
      await refreshBootstrap();
      showToast(
        `Đã phát cảnh báo #${res.alert.id}! Lọc được ${res.matched.length} người đủ điều kiện (Push đã gửi: ${res.webPushSent}).`,
        true
      );
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '🚨 PHÁT TÍN HIỆU KHẨN & GỬI THÔNG BÁO';
    }
  });

  document.getElementById('alertDetailSelect').addEventListener('change', (e) => {
    state.selectedAlertId = Number(e.target.value);
    renderSelectedAlertDetail();
  });

  // MIS Table filters
  ['dbSearchInput', 'dbBloodFilter', 'dbEligFilter'].forEach((id) => {
    document.getElementById(id).addEventListener('input', renderDonorMasterTable);
  });

  // Install Modal bindings
  document.getElementById('btnOpenInstallModal').addEventListener('click', openInstallModal);
  document.getElementById('btnCloseInstallModal').addEventListener('click', () => {
    document.getElementById('installModal').classList.remove('open');
  });
  document.getElementById('installModal').addEventListener('click', (e) => {
    if (e.target.id === 'installModal') {
      document.getElementById('installModal').classList.remove('open');
    }
  });

  document.getElementById('btnRefreshQr').addEventListener('click', async () => {
    const url = document.getElementById('qrUrlInput').value.trim();
    if (!url) return;
    const qrRes = await api(`/api/qr?url=${encodeURIComponent(url)}`);
    document.getElementById('qrImage').src = qrRes.qrDataUrl;
  });

  document.getElementById('btnStartTunnel').addEventListener('click', async () => {
    const btn = document.getElementById('btnStartTunnel');
    const txt = document.getElementById('tunnelStatusText');
    if (btn.dataset.active === '1') {
      await api('/api/tunnel/stop', { method: 'POST' });
      await openInstallModal();
      showToast('Đã tắt đường hầm HTTPS.');
      return;
    }
    btn.disabled = true;
    btn.textContent = '⏳ Đang tạo link...';
    txt.textContent = 'Đang kết nối đường hầm HTTPS (chờ 3–10 giây)...';
    try {
      const res = await api('/api/tunnel/start', { method: 'POST' });
      if (res.url) {
        document.getElementById('qrUrlInput').value = res.url;
        const qrRes = await api(`/api/qr?url=${encodeURIComponent(res.url)}`);
        document.getElementById('qrImage').src = qrRes.qrDataUrl;
        btn.textContent = '🛑 Tắt HTTPS';
        btn.dataset.active = '1';
        txt.textContent = `Đang mở: ${res.url}`;
        showToast('Đã bật link HTTPS! Hãy quét QR bằng điện thoại.');
      }
    } catch (err) {
      txt.textContent = err.message;
      btn.textContent = '⚡ Bật Link HTTPS';
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btnTriggerPwaInstall').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    document.getElementById('btnTriggerPwaInstall').style.display = 'none';
  });

  // Handle URL params (e.g. from notification click)
  const params = new URLSearchParams(location.search);
  if (params.get('donorId')) {
    state.selectedDonorId = Number(params.get('donorId'));
  }
  if (params.get('alertId')) {
    state.selectedAlertId = Number(params.get('alertId'));
  }
  if (params.get('tab') && ['donor', 'dispatch', 'mis'].includes(params.get('tab'))) {
    switchTab(params.get('tab'));
  }

  await refreshBootstrap();
  setupSSE();
}

init().catch((err) => {
  console.error(err);
  showToast(`Lỗi khởi tạo: ${err.message}`);
});
