/* BloodBridge MIS Frontend — Role-Separated Mobile Donor App & Admin QTV Portal */

const state = {
  token: localStorage.getItem('bb_token') || null,
  role: null, // 'donor' | 'admin' | null
  donor: null,
  admin: null,
  vapidPublicKey: null,
  hospitals: [],
  bootstrap: null,
  analytics: null,
  selectedAlertId: null,
  detailProvince: 'ALL',
  detailHospitalId: 'ALL',
  selectedProvince: 'TP. Hồ Chí Minh',
  selectedBloodType: 'O-',
  customOrigin: { enabled: false, lat: null, lng: null },
  preview: null,
  adminTab: 'dispatch',
  donorSubTab: 'home',
  swRegistration: null,
  sse: null,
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
    // ignore before user gesture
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
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.token && !url.includes('/api/auth/')) {
      logout(false);
    }
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function setSession(token, role, userObj) {
  state.token = token;
  state.role = role;
  if (token) localStorage.setItem('bb_token', token);
  if (role === 'donor') {
    state.donor = userObj;
    state.admin = null;
  } else if (role === 'admin') {
    state.admin = userObj;
    state.donor = null;
  }
}

function logout(notify = true) {
  state.token = null;
  state.role = null;
  state.donor = null;
  state.admin = null;
  state.bootstrap = null;
  localStorage.removeItem('bb_token');
  renderShellVisibility();
  if (notify) showToast('Đã đăng xuất tài khoản.');
}

function renderShellVisibility() {
  const authEl = document.getElementById('authScreen');
  const donorEl = document.getElementById('donorAppShell');
  const adminEl = document.getElementById('adminAppShell');
  const adminNav = document.getElementById('adminNavPills');
  const liveDot = document.getElementById('liveStatus');
  const installBtn = document.getElementById('btnOpenInstallModal');
  const logoutBtn = document.getElementById('btnLogout');
  const roleBadge = document.getElementById('roleHeaderBadge');

  authEl.style.display = 'none';
  donorEl.style.display = 'none';
  adminEl.style.display = 'none';
  adminNav.style.display = 'none';
  liveDot.style.display = 'none';
  installBtn.style.display = 'none';
  logoutBtn.style.display = 'none';

  if (!state.role) {
    authEl.style.display = 'flex';
    roleBadge.textContent = 'App';
    return;
  }

  liveDot.style.display = 'inline-flex';
  logoutBtn.style.display = 'inline-flex';

  if (state.role === 'donor') {
    donorEl.style.display = 'block';
    roleBadge.textContent = state.donor?.blood_type || 'Người hiến';
  } else if (state.role === 'admin') {
    adminEl.style.display = 'block';
    adminNav.style.display = 'flex';
    installBtn.style.display = 'inline-flex';
    roleBadge.textContent = 'QTV';
  }
}

// ==================== DONOR MOBILE PORTRAIT FLOW ====================

function switchDonorSubTab(subName) {
  state.donorSubTab = subName;
  document.querySelectorAll('.donor-subpanel').forEach((el) => el.classList.remove('active'));
  document.getElementById(`donor-sub-${subName}`)?.classList.add('active');
  document.querySelectorAll('.donor-bottom-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.donorSub === subName);
  });
}

async function refreshDonorView() {
  if (state.role !== 'donor' || !state.donor) return;
  const me = await api('/api/auth/me');
  state.donor = me.donor;
  state.vapidPublicKey = me.vapidPublicKey;

  if (state.hospitals.length === 0) {
    const hData = await api('/api/hospitals');
    state.hospitals = hData.hospitals || [];
  }

  renderDonorHome();
  renderDonorProfileForm();
  renderDonorHospitalsMobile();
  await renderDonorInbox();
}

function renderDonorHome() {
  const donor = state.donor;
  const hero = document.getElementById('donorHeroCard');
  const gpsDisplay = document.getElementById('gpsCoordsDisplay');
  const gpsBadge = document.getElementById('gpsAccuracyBadge');
  const pushBadge = document.getElementById('pushStatusBadge');

  const elig = donor.eligibility;
  const daysText = elig.daysSinceLast === null ? 'Chưa từng hiến' : `${elig.daysSinceLast} / 84 ngày`;

  hero.innerHTML = `
    <div class="donor-hero-top">
      <div>
        <div style="font-size: 0.76rem; opacity: 0.85; font-weight: 600;">THẺ HIẾN MÁU CÁ NHÂN</div>
        <h2 style="margin: 2px 0 4px; font-size: 1.25rem;">${esc(donor.full_name)}</h2>
        <div style="font-size: 0.84rem; opacity: 0.92;">
          📞 ${esc(donor.phone)} • 📍 ${esc(donor.district || 'Chưa cập nhật')}
        </div>
      </div>
      <div class="blood-badge-lg">${esc(donor.blood_type)}</div>
    </div>

    <div style="margin-top: 14px; background: rgba(15, 23, 42, 0.22); border-radius: 12px; padding: 10px 12px;">
      <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.82rem; font-weight: 700;">
        <span>Chu kỳ an toàn 84 ngày</span>
        <span>${elig.eligible ? '✅ ĐỦ ĐIỀU KIỆN' : `⏳ CÒN ${elig.daysRemaining} NGÀY`}</span>
      </div>
      <div class="cooldown-track">
        <div class="cooldown-fill ${elig.eligible ? '' : 'waiting'}" style="width: ${elig.progressPct}%;"></div>
      </div>
      <div style="display: flex; justify-content: space-between; font-size: 0.76rem; opacity: 0.9;">
        <span>Đã qua: ${daysText}</span>
        <span>Gần nhất: ${esc(donor.last_donation_date || 'Chưa có')}</span>
      </div>
    </div>

    <div style="margin-top: 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px;">
      <span style="font-size: 0.84rem; font-weight: 600;">
        ${donor.is_available ? '🟢 Đang bật nhận tin khẩn' : '⚪ Đang tạm nghỉ'}
      </span>
      <button id="btnToggleAvail" class="btn btn-sm" style="min-height: 36px; background: rgba(255,255,255,0.95); color: #0f172a; border: 0;">
        ${donor.is_available ? 'Tạm nghỉ' : 'Bật Sẵn sàng'}
      </button>
    </div>
  `;

  document.getElementById('btnToggleAvail')?.addEventListener('click', async () => {
    await api(`/api/donors/${donor.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_available: !donor.is_available })
    });
    await refreshDonorView();
    showToast(donor.is_available ? 'Đã chuyển sang Tạm nghỉ.' : 'Đã bật Sẵn sàng nhận tin!');
  });

  if (donor.lat != null && donor.lng != null) {
    gpsDisplay.textContent = `${donor.lat.toFixed(5)}, ${donor.lng.toFixed(5)} (${donor.district || 'Đã lưu'})`;
    gpsBadge.className = 'badge badge-green';
    gpsBadge.textContent = 'Đã có GPS';
  } else {
    gpsDisplay.textContent = 'Chưa có tọa độ GPS';
    gpsBadge.className = 'badge badge-amber';
    gpsBadge.textContent = 'Cần định vị';
  }

  if (donor.push_enabled) {
    pushBadge.className = 'badge badge-green';
    pushBadge.textContent = `Đã bật (${donor.push_device_count} thiết bị)`;
  } else {
    pushBadge.className = 'badge badge-gray';
    pushBadge.textContent = 'Chưa kích hoạt';
  }
}

function renderDonorProfileForm() {
  const d = state.donor;
  document.getElementById('profName').value = d.full_name || '';
  document.getElementById('profBlood').value = d.blood_type || 'O+';
  document.getElementById('profLastDate').value = d.last_donation_date || '';
  document.getElementById('profDistrict').value = d.district || '';
}

function renderDonorHospitalsMobile() {
  const donor = state.donor;
  const container = document.getElementById('nearbyHospitalsList');
  const filterSelect = document.getElementById('donorHospitalProvinceFilter');
  const provinces = [...new Set(state.hospitals.map((h) => h.province).filter(Boolean))];
  const currentFilter = filterSelect.value;

  filterSelect.innerHTML = [
    '<option value="">Tất cả Tỉnh / Thành phố (gần nhất)</option>',
    ...provinces.map((p) => `<option value="${esc(p)}" ${p === currentFilter ? 'selected' : ''}>${esc(p)}</option>`)
  ].join('');

  const hospitals = state.hospitals
    .filter((h) => !currentFilter || h.province === currentFilter)
    .map((h) => ({ ...h, dist: haversineKm(donor.lat, donor.lng, h.lat, h.lng) }))
    .sort((a, b) => (a.dist ?? 999) - (b.dist ?? 999));

  container.innerHTML = hospitals
    .map((h) => {
      const gmapUrl = `https://www.google.com/maps/dir/?api=1&destination=${h.lat},${h.lng}`;
      const distBadge =
        h.dist == null
          ? '<span class="badge badge-gray">Chưa có GPS</span>'
          : h.dist <= 5
            ? `<span class="badge badge-green">📍 ${h.dist} km</span>`
            : `<span class="badge badge-blue">📍 ${h.dist} km</span>`;
      return `
        <div class="hospital-mobile-card">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 4px;">
            <strong style="font-size: 0.96rem;">${esc(h.name)}</strong>
            ${distBadge}
          </div>
          <div class="brand-sub" style="margin-bottom: 10px;">${esc(h.province || '')} • ${esc(h.address)}</div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
            <a href="tel:${esc(h.hotline.replace(/\s+/g, ''))}" class="btn btn-sm">📞 ${esc(h.hotline)}</a>
            <a href="${gmapUrl}" target="_blank" rel="noopener" class="btn btn-blue btn-sm">🗺️ Chỉ đường</a>
          </div>
        </div>
      `;
    })
    .join('');
}

async function renderDonorInbox() {
  const donor = state.donor;
  const container = document.getElementById('donorInboxList');
  const countBadge = document.getElementById('inboxCountBadge');
  const navBadge = document.getElementById('donorAlertBadge');

  const data = await api(`/api/donors/${donor.id}/inbox`);
  const inbox = data.inbox || [];
  const matchedActive = inbox.filter((item) => item.dispatch && item.alert.status === 'ACTIVE');

  countBadge.textContent = `${matchedActive.length} tín hiệu khớp bạn`;
  if (matchedActive.length > 0) {
    navBadge.textContent = String(matchedActive.length);
    navBadge.classList.add('show');
  } else {
    navBadge.classList.remove('show');
  }

  if (inbox.length === 0) {
    container.innerHTML = '<div class="card"><p class="brand-sub" style="margin:0;">Hiện chưa có tín hiệu khẩn cấp nào quanh khu vực của bạn.</p></div>';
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
        statusHtml = `<span class="badge badge-gray">Ngoài phạm vi lọc của ca này (Cách ${distance_km ?? '?'} km)</span>`;
      } else if (dispatch.response_status === 'ACCEPTED') {
        statusHtml = `<span class="badge badge-green">✅ Đã nhận hiến (ETA ${dispatch.eta_minutes || 15} phút)</span>`;
      } else if (dispatch.response_status === 'COMPLETED') {
        statusHtml = `<span class="badge badge-blue">🎖️ Đã hoàn thành hiến máu</span>`;
      } else if (dispatch.response_status === 'DECLINED') {
        statusHtml = `<span class="badge badge-gray">Đã từ chối</span>`;
      } else {
        statusHtml = `<span class="badge badge-red pulse-badge">📩 CẦN BẠN PHẢN HỒI NGAY</span>`;
      }

      const actionsHtml =
        isMatched && isActive && dispatch.response_status === 'PENDING'
          ? `
            <div style="display: grid; grid-template-columns: 1fr; gap: 8px; margin-top: 10px;">
              <button class="btn btn-emerald btn-accept-dispatch" data-id="${dispatch.id}" data-eta="15">
                ✅ Tôi sẵn sàng hiến (tới trong 15 phút)
              </button>
              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
                <button class="btn btn-decline-dispatch" data-id="${dispatch.id}">Không thể lúc này</button>
                <a href="${gmapUrl}" target="_blank" rel="noopener" class="btn">🗺️ Chỉ đường</a>
              </div>
            </div>
          `
          : `
            <div style="margin-top: 10px;">
              <a href="${gmapUrl}" target="_blank" rel="noopener" class="btn btn-block">🗺️ Mở Google Maps tới bệnh viện</a>
            </div>
          `;

      return `
        <div class="alert-card ${isActive ? 'critical' : 'fulfilled'}">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px;">
            <span class="badge ${isActive ? 'badge-red' : 'badge-green'}">${isActive ? alert.urgency : 'ĐÃ ĐỦ MÁU'}</span>
            <span class="badge badge-blue">📍 Cách ${distance_km ?? '?'} km</span>
          </div>
          <div style="font-size: 1.02rem; font-weight: 800; margin-bottom: 2px;">Cần nhóm ${esc(alert.blood_type)} (${esc(compLabel)})</div>
          <div style="font-size: 0.9rem; font-weight: 700;">${esc(alert.hospital_name)}</div>
          <div class="brand-sub" style="margin-bottom: 8px;">${esc(alert.hospital_address)} • Cần ${alert.units_needed} đơn vị</div>
          ${alert.patient_note ? `<div style="font-size: 0.84rem; background: var(--surface-muted); padding: 8px 10px; border-radius: 8px; margin-bottom: 8px;">${esc(alert.patient_note)}</div>` : ''}
          <div>${statusHtml}</div>
          ${actionsHtml}
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.btn-accept-dispatch').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/dispatches/${btn.dataset.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ response_status: 'ACCEPTED', eta_minutes: Number(btn.dataset.eta) || 15 })
      });
      showToast('Cảm ơn bạn! Bệnh viện đã nhận được xác nhận của bạn.');
      await refreshDonorView();
    });
  });

  container.querySelectorAll('.btn-decline-dispatch').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/dispatches/${btn.dataset.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ response_status: 'DECLINED' })
      });
      showToast('Đã ghi nhận phản hồi.');
      await refreshDonorView();
    });
  });
}

function requestBrowserGps() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Thiết bị không hỗ trợ định vị GPS'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      (err) => {
        if (err.code === 1) reject(new Error('Bạn chưa cấp quyền Vị trí (GPS). Hãy bật Vị trí cho app/trình duyệt.'));
        else reject(new Error('Không thể lấy tín hiệu GPS lúc này.'));
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  });
}

async function handleUpdateDonorGps() {
  if (!state.donor) return;
  const btn = document.getElementById('btnUpdateGps');
  btn.disabled = true;
  btn.textContent = '⏳ Đang lấy tọa độ GPS...';
  try {
    const coords = await requestBrowserGps();
    await api(`/api/donors/${state.donor.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        lat: coords.lat,
        lng: coords.lng,
        district: `GPS thực tế (±${Math.round(coords.accuracy)}m)`
      })
    });
    await refreshDonorView();
    showToast(`Đã cập nhật GPS: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '📍 Cập nhật Vị trí GPS Thực tế';
  }
}

async function handleEnablePush() {
  if (!state.donor) return;
  if (!window.isSecureContext) {
    showToast('Cần mở bằng HTTPS (Render hoặc APK) để bật Thông báo đẩy!');
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    showToast('Trình duyệt này chưa hỗ trợ Web Push.');
    return;
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      showToast('Bạn chưa cho phép quyền Thông báo.');
      return;
    }

    const reg = state.swRegistration || (await navigator.serviceWorker.ready);
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey)
      });
    }

    const ua = navigator.userAgent.includes('Mobile') ? 'Điện thoại' : 'Máy tính';
    await api('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({
        donor_id: state.donor.id,
        subscription: sub.toJSON(),
        device_label: `${ua} (${navigator.platform || 'App'})`
      })
    });
    await refreshDonorView();
    showToast('Đã bật Thông báo Đẩy thành công!');
  } catch (err) {
    showToast(`Lỗi bật Push: ${err.message}`);
  }
}

async function handleTestPush() {
  if (!state.donor) return;
  try {
    const res = await api('/api/push/test', {
      method: 'POST',
      body: JSON.stringify({ donor_id: state.donor.id })
    });
    showToast(res.pushResult.sent > 0 ? 'Đã gửi Push Notification thật tới điện thoại!' : 'Đã gửi tin thử trong app.');
  } catch (err) {
    showToast(err.message);
  }
}

// ==================== ADMIN QTV HOSPITAL & MIS PORTAL ====================

function switchAdminTab(tabName) {
  state.adminTab = tabName;
  document.querySelectorAll('#adminAppShell .tab-panel').forEach((el) => el.classList.remove('active'));
  document.getElementById(`panel-${tabName}`)?.classList.add('active');
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.adminTab === tabName);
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

async function refreshAdminBootstrap() {
  if (state.role !== 'admin') return;
  const data = await api('/api/bootstrap');
  state.bootstrap = data;
  state.hospitals = data.hospitals || [];

  const alerts = data.alerts || [];
  if (!state.selectedAlertId || (state.selectedAlertId !== 'PREVIEW' && !alerts.some((a) => a.id === state.selectedAlertId))) {
    state.selectedAlertId = alerts[0]?.id ?? 'PREVIEW';
  }

  renderHospitalSelect();
  renderAlertSelect();
  await refreshPreview();
  if (state.adminTab === 'mis') {
    await loadAnalytics();
  }
}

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
  const provSelect = document.getElementById('alertProvinceSelect');
  const hospSelect = document.getElementById('alertHospitalSelect');
  const hospitals = state.bootstrap?.hospitals || [];
  const provinces = state.bootstrap?.provinces || [...new Set(hospitals.map((h) => h.province).filter(Boolean))];

  if (state.selectedProvince && state.selectedProvince !== 'ALL' && !provinces.includes(state.selectedProvince)) {
    state.selectedProvince = provinces[0] || 'ALL';
  }

  provSelect.innerHTML = [
    `<option value="ALL" ${state.selectedProvince === 'ALL' ? 'selected' : ''}>Tất cả Tỉnh / Thành phố (${hospitals.length} BV)</option>`,
    ...provinces.map((p) => {
      const count = hospitals.filter((h) => h.province === p).length;
      return `<option value="${esc(p)}" ${state.selectedProvince === p ? 'selected' : ''}>${esc(p)} (${count} BV)</option>`;
    })
  ].join('');

  const filteredHospitals =
    state.selectedProvince === 'ALL'
      ? hospitals
      : hospitals.filter((h) => h.province === state.selectedProvince);

  const currentVal = hospSelect.value;
  hospSelect.innerHTML = filteredHospitals
    .map((h) => `<option value="${h.id}">${esc(h.name)} (${esc(h.district)}${state.selectedProvince === 'ALL' ? ` - ${esc(h.province)}` : ''})</option>`)
    .join('');

  if (currentVal && filteredHospitals.some((h) => String(h.id) === currentVal)) {
    hospSelect.value = currentVal;
  } else if (filteredHospitals.length > 0) {
    hospSelect.value = String(filteredHospitals[0].id);
  }
  renderBloodButtons();
}

async function refreshPreview() {
  if (state.role !== 'admin' || !state.bootstrap) return;
  const hospitalId = Number(document.getElementById('alertHospitalSelect').value || 1);
  const component = document.getElementById('alertComponent').value;
  const matchMode = document.getElementById('alertMatchMode').value;
  const radiusKm = Number(document.getElementById('alertRadius').value || 5);

  document.getElementById('radiusValLabel').textContent = `${radiusKm} km`;

  const preview = await api('/api/alerts/preview', {
    method: 'POST',
    body: JSON.stringify({
      hospital_id: hospitalId,
      blood_type: state.selectedBloodType,
      component,
      match_mode: matchMode,
      radius_km: radiusKm,
      custom_lat: state.customOrigin.enabled ? state.customOrigin.lat : null,
      custom_lng: state.customOrigin.enabled ? state.customOrigin.lng : null
    })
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
    <strong>Phễu lọc DSS (${esc(state.selectedBloodType)} • ${radiusKm} km):</strong><br/>
    Kiểm tra <strong>${funnel.total_checked}</strong> hồ sơ →
    Khớp máu: <strong>${funnel.blood_matched_count}</strong> →
    Đủ 84 ngày: <strong>${funnel.eligible_count}</strong> →
    <strong style="color: var(--primary-dark);">Trong bán kính: ${funnel.radius_matched_count} người</strong>
    ${matched.length > 0 ? `<div class="brand-sub" style="margin-top: 4px; color: #1e3a8a;">Sẽ gửi tin tới: ${previewNames}${matched.length > 4 ? ` và ${matched.length - 4} người khác` : ''}</div>` : ''}
  `;

  document.getElementById('mapSummaryBadge').textContent = `${matched.length} ứng viên trong ${radiusKm} km`;
  document.getElementById('mapSummaryBadge').className = `badge ${matched.length > 0 ? 'badge-green' : 'badge-amber'}`;

  if (state.adminTab === 'dispatch') {
    initOrUpdateMap();
  }
  if (state.selectedAlertId === 'PREVIEW') {
    renderSelectedAlertDetail();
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
    state.mapLayers.tile.on('tileerror', () => {});
    state.mapLayers.tile.addTo(state.map);
    state.mapLayers.donorLayer = L.layerGroup().addTo(state.map);

    state.map.on('click', (e) => {
      const addBoxOpen = document.getElementById('addHospitalBox')?.style.display !== 'none';
      if (addBoxOpen) {
        document.getElementById('newHospLat').value = e.latlng.lat.toFixed(5);
        document.getElementById('newHospLng').value = e.latlng.lng.toFixed(5);
        showToast('Đã lấy tọa độ từ bản đồ cho Bệnh viện mới!');
        return;
      }
      if (!document.getElementById('useCustomOrigin').checked) return;
      state.customOrigin = { enabled: true, lat: e.latlng.lat, lng: e.latlng.lng };
      const label = document.getElementById('customOriginLabel');
      label.style.display = 'block';
      label.textContent = `Điểm cấp cứu tùy chỉnh: ${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
      refreshPreview();
    });
  }

  if (state.mapLayers.circle) state.mapLayers.circle.remove();
  if (state.mapLayers.hospitalMarker) state.mapLayers.hospitalMarker.remove();
  state.mapLayers.donorLayer.clearLayers();

  state.mapLayers.circle = L.circle([hospital.lat, hospital.lng], {
    radius: radiusKm * 1000,
    color: '#dc2626',
    weight: 2,
    dashArray: '6 5',
    fillColor: '#ef4444',
    fillOpacity: 0.12
  }).addTo(state.map);

  const hospIcon = L.divIcon({
    className: '',
    html: `<div style="width:28px;height:28px;border-radius:50%;background:#dc2626;color:#fff;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:14px;">+</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });

  state.mapLayers.hospitalMarker = L.marker([hospital.lat, hospital.lng], { icon: hospIcon })
    .addTo(state.map)
    .bindPopup(`<strong>${esc(hospital.name)}</strong><br/>Tâm tìm kiếm bán kính ${radiusKm} km`);

  for (const d of [...matched, ...excluded]) {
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
      .bindPopup(`<strong>${esc(d.full_name)} (${esc(d.blood_type)})</strong><br/>Cách: <b>${d.distance_km} km</b><br/>${esc(d.match_reason)}`);
  }

  state.map.fitBounds(state.mapLayers.circle.getBounds(), { padding: [24, 24], maxZoom: 14 });
}

function renderAlertSelect() {
  const provFilter = document.getElementById('detailProvinceFilter');
  const hospFilter = document.getElementById('detailHospitalFilter');
  const alertSelect = document.getElementById('alertDetailSelect');

  const hospitals = state.bootstrap?.hospitals || [];
  const provinces = state.bootstrap?.provinces || [...new Set(hospitals.map((h) => h.province).filter(Boolean))];
  const allAlerts = state.bootstrap?.alerts || [];

  provFilter.innerHTML = [
    `<option value="ALL" ${state.detailProvince === 'ALL' ? 'selected' : ''}>Tất cả Tỉnh / Thành (${provinces.length})</option>`,
    ...provinces.map((p) => `<option value="${esc(p)}" ${state.detailProvince === p ? 'selected' : ''}>${esc(p)}</option>`)
  ].join('');

  const scopedHospitals =
    state.detailProvince === 'ALL'
      ? hospitals
      : hospitals.filter((h) => h.province === state.detailProvince);

  if (state.detailHospitalId !== 'ALL' && !scopedHospitals.some((h) => String(h.id) === String(state.detailHospitalId))) {
    state.detailHospitalId = 'ALL';
  }

  hospFilter.innerHTML = [
    `<option value="ALL" ${state.detailHospitalId === 'ALL' ? 'selected' : ''}>Tất cả Bệnh viện (${scopedHospitals.length})</option>`,
    ...scopedHospitals.map((h) => `<option value="${h.id}" ${String(state.detailHospitalId) === String(h.id) ? 'selected' : ''}>${esc(h.name)}</option>`)
  ].join('');

  const filteredAlerts = allAlerts.filter((a) => {
    if (state.detailProvince !== 'ALL' && a.hospital_province !== state.detailProvince) return false;
    if (state.detailHospitalId !== 'ALL' && String(a.hospital_id) !== String(state.detailHospitalId)) return false;
    return true;
  });

  const options = [
    `<option value="PREVIEW" ${state.selectedAlertId === 'PREVIEW' ? 'selected' : ''}>📡 Phễu dự kiến (Theo Tỉnh & BV đang chọn)</option>`,
    ...filteredAlerts.map(
      (a) => `<option value="${a.id}" ${String(a.id) === String(state.selectedAlertId) ? 'selected' : ''}>
        #${a.id} • ${esc(a.blood_type)} (${a.radius_km} km) — ${esc(a.hospital_name)} (${esc(a.hospital_province || '')}) [${a.status}]
      </option>`
    )
  ];

  alertSelect.innerHTML = options.join('');

  if (state.selectedAlertId !== 'PREVIEW' && !filteredAlerts.some((a) => String(a.id) === String(state.selectedAlertId))) {
    state.selectedAlertId = filteredAlerts[0]?.id ?? 'PREVIEW';
    alertSelect.value = String(state.selectedAlertId);
  }

  renderSelectedAlertDetail();
}

async function renderSelectedAlertDetail() {
  const container = document.getElementById('selectedAlertDetail');
  if (!state.selectedAlertId) return;

  if (state.selectedAlertId === 'PREVIEW') {
    const hospitals = state.bootstrap?.hospitals || [];
    let targetHospId = Number(document.getElementById('alertHospitalSelect').value || 1);
    if (state.detailHospitalId !== 'ALL') {
      targetHospId = Number(state.detailHospitalId);
    } else if (state.detailProvince !== 'ALL') {
      const firstInProv = hospitals.find((h) => h.province === state.detailProvince);
      if (firstInProv) targetHospId = firstInProv.id;
    }

    const previewData = await api('/api/alerts/preview', {
      method: 'POST',
      body: JSON.stringify({
        hospital_id: targetHospId,
        blood_type: state.selectedBloodType,
        component: document.getElementById('alertComponent').value,
        match_mode: document.getElementById('alertMatchMode').value,
        radius_km: Number(document.getElementById('alertRadius').value || 5),
        custom_lat: state.customOrigin.enabled && state.detailHospitalId === 'ALL' ? state.customOrigin.lat : null,
        custom_lng: state.customOrigin.enabled && state.detailHospitalId === 'ALL' ? state.customOrigin.lng : null
      })
    });

    const { hospital, funnel, matched } = previewData;
    const radiusKm = Number(document.getElementById('alertRadius').value || 5);

    container.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 8px; margin-bottom: 10px;">
        <div>
          <span class="badge badge-blue">DỰ KIẾN LỌC TRỰC TIẾP</span>
          <strong style="margin-left: 6px;">${esc(hospital.name)}</strong>
          <div class="brand-sub">${esc(hospital.province || '')} • ${esc(hospital.address)} • Nhóm ${esc(state.selectedBloodType)} • Bán kính ${radiusKm} km</div>
        </div>
      </div>

      <div class="funnel-grid">
        <div class="funnel-step"><strong>${funnel.total_checked}</strong><span>Tổng hồ sơ DB</span></div>
        <div class="funnel-step"><strong>${funnel.blood_matched_count}</strong><span>Khớp nhóm máu</span></div>
        <div class="funnel-step"><strong>${funnel.eligible_count}</strong><span>Đủ ≥ 84 ngày</span></div>
        <div class="funnel-step highlight"><strong>${funnel.radius_matched_count}</strong><span>Trong ${radiusKm} km</span></div>
      </div>

      <div class="table-wrap" style="margin-top: 10px;">
        <table>
          <thead>
            <tr><th>Ứng viên phù hợp</th><th>Nhóm</th><th>Khoảng cách</th><th>Khu vực</th><th>Trạng thái</th></tr>
          </thead>
          <tbody>
            ${matched.length === 0 ? '<tr><td colspan="5" class="brand-sub">Chưa có người hiến khớp điều kiện trong bán kính này.</td></tr>' : matched.map((m) => `
              <tr>
                <td><strong>${esc(m.full_name)}</strong><br/><span class="brand-sub">${esc(m.phone)}</span></td>
                <td><span class="badge badge-red">${esc(m.blood_type)}</span></td>
                <td><strong>${m.distance_km} km</strong></td>
                <td>${esc(m.district)}</td>
                <td><span class="badge badge-green">Sẵn sàng nhận tin</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
    return;
  }

  const { alert, dispatches } = await api(`/api/alerts/${state.selectedAlertId}`);

  container.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 8px; margin-bottom: 10px;">
      <div>
        <span class="badge ${alert.status === 'ACTIVE' ? 'badge-red' : alert.status === 'FULFILLED' ? 'badge-green' : 'badge-gray'}">${alert.status}</span>
        <strong style="margin-left: 6px;">${esc(alert.hospital_name)}</strong>
        <span class="badge badge-gray" style="margin-left: 4px;">${esc(alert.hospital_province || '')}</span>
        <div class="brand-sub">Cần ${alert.units_needed} đơn vị ${esc(alert.blood_type)} • Bán kính ${alert.radius_km} km</div>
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

    <div class="table-wrap" style="margin-top: 10px;">
      <table>
        <thead>
          <tr><th>Người hiến</th><th>Nhóm</th><th>Cách</th><th>Kênh</th><th>Phản hồi</th><th>Thao tác QTV</th></tr>
        </thead>
        <tbody>
          ${dispatches.length === 0 ? '<tr><td colspan="6" class="brand-sub">Không có người hiến khớp điều kiện.</td></tr>' : dispatches.map((dp) => `
            <tr>
              <td><strong>${esc(dp.full_name)}</strong><br/><span class="brand-sub">${esc(dp.phone)}</span></td>
              <td><span class="badge badge-red">${esc(dp.blood_type)}</span></td>
              <td><strong>${dp.distance_km} km</strong></td>
              <td>${dp.dispatch_status === 'SENT' ? '<span class="badge badge-green">Web Push</span>' : '<span class="badge badge-blue">In-App</span>'}</td>
              <td>${dp.response_status}</td>
              <td>${dp.response_status !== 'COMPLETED' ? `<button class="btn btn-sm btn-complete-donation" data-id="${dp.id}">✓ Đã hiến</button>` : 'Khóa 84d'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  document.getElementById('btnFulfillAlert')?.addEventListener('click', async () => {
    await api(`/api/alerts/${alert.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'FULFILLED' }) });
    await refreshAdminBootstrap();
  });
  document.getElementById('btnCancelAlert')?.addEventListener('click', async () => {
    await api(`/api/alerts/${alert.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'CANCELLED' }) });
    await refreshAdminBootstrap();
  });
  container.querySelectorAll('.btn-complete-donation').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/dispatches/${btn.dataset.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ response_status: 'COMPLETED' })
      });
      showToast('Đã xác nhận hiến máu & kích hoạt khóa 84 ngày!');
      await refreshAdminBootstrap();
    });
  });
}

async function loadAnalytics() {
  if (state.role !== 'admin') return;
  const data = await api('/api/analytics');
  state.analytics = data;
  const k = data.kpis;

  document.getElementById('misKpis').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Tổng tài khoản Người hiến</div><div class="kpi-value">${k.totalDonors}</div><div class="kpi-sub">Thiết bị bật Push: ${k.pushReadyDonors}</div></div>
    <div class="kpi-card"><div class="kpi-label">Sẵn sàng (≥ 84 ngày)</div><div class="kpi-value" style="color:var(--emerald);">${k.eligibleDonors} (${k.eligibilityRatePct}%)</div><div class="kpi-sub">Đang hồi phục: ${k.cooldownDonors}</div></div>
    <div class="kpi-card"><div class="kpi-label">Tín hiệu Khẩn cấp</div><div class="kpi-value" style="color:var(--primary);">${k.totalAlerts}</div><div class="kpi-sub">Đang mở: ${k.activeAlerts} • Xong: ${k.fulfilledAlerts}</div></div>
    <div class="kpi-card"><div class="kpi-label">Tỷ lệ Chấp nhận</div><div class="kpi-value" style="color:var(--blue);">${k.responseAcceptRatePct}%</div><div class="kpi-sub">ETA TB: ${k.avgEtaMinutes ?? '—'} phút</div></div>
  `;

  const maxBlood = Math.max(1, ...Object.values(data.byBloodType).map((v) => v.total));
  document.getElementById('bloodChart').innerHTML = Object.entries(data.byBloodType)
    .map(([bt, s]) => `
      <div class="chart-row">
        <strong>${esc(bt)}</strong>
        <div class="bar-track">
          <div class="bar-seg-eligible" style="width:${(s.eligible / maxBlood) * 100}%"></div>
          <div class="bar-seg-cooldown" style="width:${(s.cooldown / maxBlood) * 100}%"></div>
          <div class="bar-seg-off" style="width:${(s.unavailable / maxBlood) * 100}%"></div>
        </div>
        <span style="text-align:right;">${s.eligible}/${s.total} ĐK</span>
      </div>
    `).join('');

  const maxDist = Math.max(1, ...Object.values(data.byDistrict).map((v) => v.total));
  document.getElementById('districtChart').innerHTML = Object.entries(data.byDistrict)
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 6)
    .map(([dist, s]) => `
      <div class="chart-row" style="grid-template-columns: 120px 1fr 60px;">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(dist)}</span>
        <div class="bar-track"><div class="bar-seg-eligible" style="width:${(s.total / maxDist) * 100}%; background:var(--blue);"></div></div>
        <span style="text-align:right;">${s.eligible}/${s.total}</span>
      </div>
    `).join('');

  document.getElementById('donationLogsList').innerHTML = data.recentDonations.length
    ? data.recentDonations.slice(0, 5).map((l) => `<div style="padding:5px 0;border-bottom:1px solid var(--border);"><strong>${esc(l.full_name)}</strong> (${esc(l.blood_type)}) → ${esc(l.hospital_name)} • ${esc(l.donated_at)}</div>`).join('')
    : '<p class="brand-sub">Chưa có lịch sử hiến máu.</p>';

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
    if (q && !`${d.full_name} ${d.phone} ${d.district}`.toLowerCase().includes(q)) return false;
    return true;
  });

  document.getElementById('donorDbTable').innerHTML = `
    <table>
      <thead><tr><th>ID</th><th>Họ tên &amp; SĐT</th><th>Nhóm</th><th>Khu vực</th><th>Hiến gần nhất</th><th>Chu kỳ 84d</th><th>Push</th><th>Mô phỏng</th></tr></thead>
      <tbody>
        ${filtered.map((d) => {
          const elig = d.eligibility;
          const badge = !d.is_available ? '<span class="badge badge-gray">Tạm nghỉ</span>' : elig.eligible ? `<span class="badge badge-green">Đủ ĐK (${elig.daysSinceLast ?? 'Mới'}d)</span>` : `<span class="badge badge-amber">Còn ${elig.daysRemaining}d</span>`;
          return `
            <tr>
              <td>#${d.id}</td>
              <td><strong>${esc(d.full_name)}</strong><br/><span class="brand-sub">${esc(d.phone)}</span></td>
              <td><span class="badge badge-red">${esc(d.blood_type)}</span></td>
              <td>${esc(d.district)}</td>
              <td>${esc(d.last_donation_date || 'Chưa hiến')}</td>
              <td>${badge}</td>
              <td>${d.push_enabled ? '🔔' : '—'}</td>
              <td>
                <button class="btn btn-sm btn-set-days" data-id="${d.id}" data-days="0">Hôm nay</button>
                <button class="btn btn-sm btn-set-days" data-id="${d.id}" data-days="100">100d</button>
              </td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;

  document.querySelectorAll('.btn-set-days').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = new Date();
      target.setUTCDate(target.getUTCDate() - Number(btn.dataset.days));
      await api(`/api/donors/${btn.dataset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ last_donation_date: target.toISOString().slice(0, 10) })
      });
      await refreshAdminBootstrap();
    });
  });
}

// ==================== INSTALL MODAL & SSE ====================

async function openInstallModal() {
  document.getElementById('installModal').classList.add('open');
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
}

function setupSSE() {
  if (state.sse) return;
  const statusEl = document.getElementById('liveStatus');
  const es = new EventSource('/api/events');
  state.sse = es;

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
    if (state.role === 'donor' && state.donor && payload.matchedDonorIds?.includes(state.donor.id)) {
      playAlertBeep();
      navigator.vibrate?.([250, 100, 250]);
      showToast(`🚨 KHẨN CẤP ${payload.alert.blood_type}: ${payload.alert.hospital_name} đang cần bạn!`, true);
      await refreshDonorView();
      switchDonorSubTab('alerts');
    } else if (state.role === 'admin') {
      state.selectedAlertId = payload.alert.id;
      await refreshAdminBootstrap();
    }
  });

  ['dispatch_updated', 'alert_updated', 'donor_updated'].forEach((evt) => {
    es.addEventListener(evt, async () => {
      if (state.role === 'donor') await refreshDonorView();
      else if (state.role === 'admin') await refreshAdminBootstrap();
    });
  });
}

// ==================== AUTH & BOOTSTRAP ====================

function selectAuthRole(role) {
  document.querySelectorAll('.auth-role-btn').forEach((b) => b.classList.toggle('active', b.dataset.authRole === role));
  document.getElementById('authDonorPanel').style.display = role === 'donor' ? 'block' : 'none';
  document.getElementById('authAdminPanel').style.display = role === 'admin' ? 'block' : 'none';
}

async function init() {
  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    document.getElementById('insecureWarning').style.display = 'block';
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then((reg) => { state.swRegistration = reg; }).catch(() => {});
  }

  // Default auth tab: Admin on Desktop Electron/Wide PC, Donor on Mobile/Capacitor
  const isDesktopApp = navigator.userAgent.includes('Electron') || window.innerWidth >= 900;
  if (isDesktopApp && !new URLSearchParams(location.search).get('donorId')) {
    selectAuthRole('admin');
  } else {
    selectAuthRole('donor');
  }

  document.querySelectorAll('.auth-role-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectAuthRole(btn.dataset.authRole));
  });

  document.getElementById('btnShowDonorLogin').addEventListener('click', () => {
    document.getElementById('donorLoginForm').style.display = 'block';
    document.getElementById('donorRegisterForm').style.display = 'none';
    document.getElementById('btnShowDonorLogin').classList.add('btn-primary');
    document.getElementById('btnShowDonorRegister').classList.remove('btn-primary');
  });

  document.getElementById('btnShowDonorRegister').addEventListener('click', () => {
    document.getElementById('donorLoginForm').style.display = 'none';
    document.getElementById('donorRegisterForm').style.display = 'block';
    document.getElementById('btnShowDonorRegister').classList.add('btn-primary');
    document.getElementById('btnShowDonorLogin').classList.remove('btn-primary');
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

  document.getElementById('donorLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/donor/login', {
        method: 'POST',
        body: JSON.stringify({
          phone: document.getElementById('loginDonorPhone').value,
          password: document.getElementById('loginDonorPassword').value
        })
      });
      setSession(res.token, 'donor', res.donor);
      renderShellVisibility();
      await refreshDonorView();
      setupSSE();
      showToast(`Chào mừng ${res.donor.full_name}!`);
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('donorRegisterForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const latVal = document.getElementById('regLat').value;
      const lngVal = document.getElementById('regLng').value;
      const res = await api('/api/auth/donor/register', {
        method: 'POST',
        body: JSON.stringify({
          full_name: document.getElementById('regName').value,
          phone: document.getElementById('regPhone').value,
          password: document.getElementById('regPassword').value,
          blood_type: document.getElementById('regBlood').value,
          last_donation_date: document.getElementById('regLastDate').value || null,
          district: document.getElementById('regDistrict').value || 'TP.HCM',
          lat: latVal ? Number(latVal) : 10.759,
          lng: lngVal ? Number(lngVal) : 106.665
        })
      });
      setSession(res.token, 'donor', res.donor);
      renderShellVisibility();
      await refreshDonorView();
      setupSSE();
      showToast(`Đăng ký thành công! Chào mừng ${res.donor.full_name}.`);
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          username: document.getElementById('loginAdminUser').value,
          password: document.getElementById('loginAdminPass').value
        })
      });
      setSession(res.token, 'admin', res.admin);
      renderShellVisibility();
      await refreshAdminBootstrap();
      switchAdminTab('dispatch');
      setupSSE();
      showToast('Đã đăng nhập Cổng Quản trị viên (QTV)!');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btnLogout').addEventListener('click', () => logout(true));
  document.getElementById('btnMobileLogout').addEventListener('click', () => logout(true));

  // Donor Sub-navigation & Actions
  document.querySelectorAll('.donor-bottom-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchDonorSubTab(btn.dataset.donorSub));
  });
  document.getElementById('donorHospitalProvinceFilter').addEventListener('change', renderDonorHospitalsMobile);
  document.getElementById('btnUpdateGps').addEventListener('click', handleUpdateDonorGps);
  document.getElementById('btnEnablePush').addEventListener('click', handleEnablePush);
  document.getElementById('btnTestPush').addEventListener('click', handleTestPush);

  document.getElementById('donorProfileEditForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api(`/api/donors/${state.donor.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        full_name: document.getElementById('profName').value,
        blood_type: document.getElementById('profBlood').value,
        last_donation_date: document.getElementById('profLastDate').value || null,
        district: document.getElementById('profDistrict').value
      })
    });
    await refreshDonorView();
    showToast('Đã lưu thông tin hồ sơ!');
  });

  document.getElementById('btnApplySimLocation').addEventListener('click', async () => {
    const val = document.getElementById('simLocationSelect').value;
    if (!val || !state.donor) return;
    const [lat, lng, district] = val.split(',');
    await api(`/api/donors/${state.donor.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ lat: Number(lat), lng: Number(lng), district })
    });
    await refreshDonorView();
    showToast(`Đã chuyển vị trí sang ${district}.`);
  });

  // Admin Nav & Dispatch bindings
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchAdminTab(btn.dataset.adminTab));
  });
  document.getElementById('alertProvinceSelect').addEventListener('change', (e) => {
    state.selectedProvince = e.target.value;
    state.detailProvince = e.target.value;
    state.detailHospitalId = 'ALL';
    renderHospitalSelect();
    if (document.getElementById('useCustomOrigin').checked) {
      document.getElementById('useCustomOrigin').checked = false;
      state.customOrigin.enabled = false;
      document.getElementById('customOriginLabel').style.display = 'none';
    }
    refreshPreview();
    renderAlertSelect();
  });
  document.getElementById('btnToggleAddHospital').addEventListener('click', () => {
    const box = document.getElementById('addHospitalBox');
    const isHidden = box.style.display === 'none';
    box.style.display = isHidden ? 'block' : 'none';
    if (isHidden && state.selectedProvince !== 'ALL') {
      document.getElementById('newHospProvince').value = state.selectedProvince;
    }
  });
  document.getElementById('btnCancelNewHospital').addEventListener('click', () => {
    document.getElementById('addHospitalBox').style.display = 'none';
  });
  document.getElementById('btnSaveNewHospital').addEventListener('click', async () => {
    const province = document.getElementById('newHospProvince').value.trim();
    const district = document.getElementById('newHospDistrict').value.trim();
    const name = document.getElementById('newHospName').value.trim();
    const lat = document.getElementById('newHospLat').value.trim();
    const lng = document.getElementById('newHospLng').value.trim();
    if (!province || !name || !lat || !lng) {
      showToast('Vui lòng nhập Tỉnh/Thành, Tên Bệnh viện và Tọa độ (hoặc click lên bản đồ).');
      return;
    }
    try {
      const res = await api('/api/hospitals', {
        method: 'POST',
        body: JSON.stringify({ province, district, name, lat: Number(lat), lng: Number(lng) })
      });
      state.selectedProvince = res.hospital.province;
      document.getElementById('addHospitalBox').style.display = 'none';
      document.getElementById('newHospName').value = '';
      await refreshAdminBootstrap();
      document.getElementById('alertHospitalSelect').value = String(res.hospital.id);
      await refreshPreview();
      showToast(`Đã thêm ${res.hospital.name} (${res.hospital.province})!`);
    } catch (err) {
      showToast(err.message);
    }
  });
  document.getElementById('alertHospitalSelect').addEventListener('change', (e) => {
    state.detailHospitalId = e.target.value || 'ALL';
    renderAlertSelect();
  });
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
      label.textContent = `Click trên bản đồ để chọn tâm mới: ${state.customOrigin.lat.toFixed(4)}, ${state.customOrigin.lng.toFixed(4)}`;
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
      label.textContent = `Tâm đặt tại GPS của bạn: ${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;
      await refreshPreview();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('alertForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btnSendAlert');
    btn.disabled = true;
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
      await refreshAdminBootstrap();
      showToast(`Đã phát cảnh báo #${res.alert.id} tới ${res.matched.length} người hiến (Web Push: ${res.webPushSent}).`, true);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('detailProvinceFilter').addEventListener('change', (e) => {
    state.detailProvince = e.target.value;
    state.detailHospitalId = 'ALL';
    if (state.detailProvince !== 'ALL') {
      state.selectedProvince = state.detailProvince;
      renderHospitalSelect();
      refreshPreview();
    }
    renderAlertSelect();
  });

  document.getElementById('detailHospitalFilter').addEventListener('change', (e) => {
    state.detailHospitalId = e.target.value;
    if (state.detailHospitalId !== 'ALL') {
      const hosp = state.bootstrap?.hospitals?.find((h) => String(h.id) === String(state.detailHospitalId));
      if (hosp) {
        state.selectedProvince = hosp.province;
        renderHospitalSelect();
        document.getElementById('alertHospitalSelect').value = String(hosp.id);
        refreshPreview();
      }
    }
    renderAlertSelect();
  });

  document.getElementById('alertDetailSelect').addEventListener('change', (e) => {
    const val = e.target.value;
    state.selectedAlertId = val === 'PREVIEW' ? 'PREVIEW' : Number(val);
    renderSelectedAlertDetail();
  });

  ['dbSearchInput', 'dbBloodFilter', 'dbEligFilter'].forEach((id) => {
    document.getElementById(id).addEventListener('input', renderDonorMasterTable);
  });

  document.getElementById('btnExportDonorsCsv').addEventListener('click', () => {
    window.open(`/api/export/donors.csv?token=${encodeURIComponent(state.token)}`, '_blank');
  });
  document.getElementById('btnExportAlertsCsv').addEventListener('click', () => {
    window.open(`/api/export/alerts.csv?token=${encodeURIComponent(state.token)}`, '_blank');
  });

  // Install modal
  document.getElementById('btnOpenInstallModal').addEventListener('click', openInstallModal);
  document.getElementById('btnCloseInstallModal').addEventListener('click', () => {
    document.getElementById('installModal').classList.remove('open');
  });
  document.getElementById('btnRefreshQr').addEventListener('click', async () => {
    const url = document.getElementById('qrUrlInput').value.trim();
    if (!url) return;
    const qrRes = await api(`/api/qr?url=${encodeURIComponent(url)}`);
    document.getElementById('qrImage').src = qrRes.qrDataUrl;
  });
  document.getElementById('btnStartTunnel').addEventListener('click', async () => {
    const btn = document.getElementById('btnStartTunnel');
    if (btn.dataset.active === '1') {
      await api('/api/tunnel/stop', { method: 'POST' });
      await openInstallModal();
      return;
    }
    btn.disabled = true;
    btn.textContent = '⏳ Đang tạo...';
    try {
      const res = await api('/api/tunnel/start', { method: 'POST' });
      if (res.url) {
        await openInstallModal();
        showToast('Đã bật link HTTPS!');
      }
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  // Restore existing session if token exists
  if (state.token) {
    try {
      const me = await api('/api/auth/me');
      setSession(state.token, me.role, me.role === 'donor' ? me.donor : me.admin);
      state.vapidPublicKey = me.vapidPublicKey;
      renderShellVisibility();
      if (me.role === 'donor') {
        await refreshDonorView();
      } else {
        await refreshAdminBootstrap();
        switchAdminTab('dispatch');
      }
      setupSSE();
      return;
    } catch {
      logout(false);
    }
  }

  renderShellVisibility();
}

init().catch((err) => {
  console.error(err);
  showToast(`Lỗi khởi tạo: ${err.message}`);
});
