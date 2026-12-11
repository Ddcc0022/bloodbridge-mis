/* BloodBridge MIS — Enterprise Desktop & Mobile PWA Application (desktop-webapp-ui-design) */

const state = {
  token: localStorage.getItem('bb_token') || null,
  role: null, // 'donor' | 'admin' | 'guest' | null
  donor: null,
  admin: null,
  vapidPublicKey: null,
  hospitals: [],
  provinces: [],
  bootstrap: null,
  analytics: null,
  view: 'login',
  donorSubTab: 'home',

  // Dispatch Workbench Draft
  selectedProvince: 'TP. Hồ Chí Minh',
  selectedHospitalId: 1,
  selectedBloodType: 'O-',
  alertComponent: 'whole_blood',
  alertMatchMode: 'exact',
  alertUnits: 2,
  alertUrgency: 'CRITICAL',
  alertRadius: 5,
  alertNote: '',
  customOrigin: { enabled: false, lat: null, lng: null },
  preview: null,

  // Dispatch Audit Filters
  detailProvince: 'ALL',
  detailHospitalId: 'ALL',
  selectedAlertId: null,

  // Master-Detail CRUD Drafts (Donor & Hospital)
  donorCrud: { isNew: false, dirty: false, selectedId: null, search: '', blood: '', elig: '' },
  hospCrud: { isNew: false, dirty: false, selectedId: null, province: 'ALL' },

  // Map & Connectivity
  swRegistration: null,
  sse: null,
  gpsTimerId: null,
  alertPollTimerId: null,
  gpsSyncing: false,
  lastGpsSyncAt: null,
  lastGeocodedCoords: null,
  gpsLastError: null,
  nativePushEnabled: localStorage.getItem('bb_native_push') === '1',
  notifiedAlertIds: new Set(JSON.parse(localStorage.getItem('bb_notified_alerts') || '[]')),
  map: null,
  mapLayers: { tile: null, circle: null, hospitalMarker: null, donorLayer: null },
  tileErrors: 0,
  tileFallbackNotified: false
};

const views = {};
function registerView(name, fn) {
  views[name] = fn;
}

function destroyMap() {
  if (state.map) {
    try {
      state.map.remove();
    } catch {
      // ignore
    }
    state.map = null;
  }
  state.mapLayers = { tile: null, circle: null, hospitalMarker: null, donorLayer: null };
  state.tileErrors = 0;
}

function closeModal() {
  document.getElementById('modalRoot').innerHTML = '';
}

async function navigate(viewName, arg) {
  destroyMap();
  closeModal();
  state.view = viewName;
  const handler = views[viewName];
  if (handler) {
    await handler(arg);
  }
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'ok') {
  const root = document.getElementById('toastRoot');
  const el = document.createElement('div');
  el.className = `toast ${type === 'err' ? 'err' : 'ok'}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, type === 'err' ? 5000 : 3600);
}

function playAlertBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [
      { start: 0.0, dur: 0.14, freq: 880 },
      { start: 0.14, dur: 0.14, freq: 1174.66 },
      { start: 0.28, dur: 0.26, freq: 1567.98 }
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, ctx.currentTime + n.start);
      gain.gain.setValueAtTime(0.14, ctx.currentTime + n.start);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + n.start);
      osc.stop(ctx.currentTime + n.start + n.dur + 0.02);
    }
  } catch {
    // ignore
  }
}

function formatDispatchResponseBadge(dp) {
  const status = dp?.response_status || 'PENDING';
  let badge = '<span class="badge badge-gray">⏳ Chờ phản hồi</span>';
  if (status === 'ACCEPTED') {
    badge = `<span class="badge badge-green">✅ Sẵn sàng (~${dp.eta_minutes || 15}p)</span>`;
  } else if (status === 'ARRIVED') {
    badge = '<span class="badge badge-blue">🏥 Đã tới bệnh viện</span>';
  } else if (status === 'DECLINED') {
    badge = '<span class="badge badge-orange">⏸️ Chưa thể lúc này</span>';
  } else if (status === 'COMPLETED') {
    badge = '<span class="badge badge-green">🩸 Đã hiến xong</span>';
  }
  const timeTxt = dp?.responded_at ? `<div class="subpage-sub" style="margin-top:2px;">Lúc ${esc(dp.responded_at.slice(11, 16))}</div>` : '';
  const noteTxt = dp?.donor_note ? `<div class="subpage-sub" style="color:var(--primary);margin-top:2px;">💬 ${esc(dp.donor_note)}</div>` : '';
  return `${badge}${timeTxt}${noteTxt}`;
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
      doLogout(false);
    }
    throw new Error(data.error || `Lỗi máy chủ (HTTP ${res.status})`);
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
  } else {
    state.donor = null;
    state.admin = null;
  }
}

function doLogout(notify = true) {
  stopDonorAutoGps();
  stopAdminRealtimeSync();
  state.token = null;
  state.role = null;
  state.donor = null;
  state.admin = null;
  state.bootstrap = null;
  state.analytics = null;
  state.lastGpsSyncAt = null;
  state.lastGeocodedCoords = null;
  state.gpsLastError = null;
  localStorage.removeItem('bb_token');
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  if (notify) showToast('Đã đăng xuất khỏi hệ thống.', 'ok');
  navigate('login');
}

function rolePillHtml() {
  if (state.role === 'admin') return '<span class="role-pill role-admin">QTV Bệnh viện</span>';
  if (state.role === 'donor') return `<span class="role-pill role-kh">Người hiến (${esc(state.donor?.blood_type || '')})</span>`;
  return '<span class="role-pill role-guest">Khách tra cứu</span>';
}

function currentUserDisplay() {
  if (state.role === 'admin') return `<b>${esc(state.admin?.full_name || 'Quản trị viên')}</b> (${esc(state.admin?.username || 'admin')})`;
  if (state.role === 'donor') return `<b>${esc(state.donor?.full_name || 'Người hiến')}</b> (${esc(state.donor?.phone || '')})`;
  return '<b>Khách tra cứu công khai</b>';
}

function renderShell({ title, sub = '', showBack = true, actionsHtml = '', isMobileDonor = false }, contentHtml) {
  const isGuest = state.role === 'guest';
  document.getElementById('root').innerHTML = `
    <div class="app-shell">
      <div class="top-header">
        <div class="brand-left">
          <img src="/icons/icon-192.png" alt="BloodBridge" />
          <div>
            <div class="brand-title">HỆ THỐNG ĐIỀU PHỐI MÁU KHẨN CẤP BLOODBRIDGE MIS</div>
            <div class="brand-sub">${currentUserDisplay()} ${rolePillHtml()}</div>
          </div>
        </div>
        <div class="header-actions">
          ${!isGuest ? '<span id="liveStatus" class="live-pill">Live</span>' : ''}
          ${showBack ? `<button class="btn btn-blue btn-sm" id="btnNavHome">⌂ Trang chủ</button>` : ''}
          ${state.role === 'admin' ? `<button class="btn btn-accent btn-sm" id="btnOpenQrModal">📲 Tải ĐT</button>` : ''}
          <button class="btn btn-gray btn-sm" id="btnNavHelp">❓ Trợ giúp</button>
          <button class="btn btn-red btn-sm" id="btnLogoutGlobal">${isGuest ? 'Đăng nhập' : 'Đăng xuất'}</button>
        </div>
      </div>
      ${showBack ? `
      <div class="subpage-bar">
        <div>
          <div class="subpage-title">${esc(title)}</div>
          ${sub ? `<div class="subpage-sub">${esc(sub)}</div>` : ''}
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">${actionsHtml}</div>
      </div>` : ''}
      <div class="main-scroll" id="mainScroll">
        <div class="${isMobileDonor ? 'mobile-donor-wrap' : 'dash-container'}">${contentHtml}</div>
      </div>
    </div>`;

  document.getElementById('btnNavHome')?.addEventListener('click', () => {
    if (state.role === 'admin') navigate('dashboard');
    else if (state.role === 'donor') navigate('donor_home');
    else navigate('guest_hospitals');
  });
  document.getElementById('btnNavHelp')?.addEventListener('click', () => navigate('help'));
  document.getElementById('btnOpenQrModal')?.addEventListener('click', openInstallModal);
  document.getElementById('btnLogoutGlobal')?.addEventListener('click', () => doLogout(!isGuest));
}

// ==================== 1. SPLIT LOGIN VIEW ====================

registerView('login', async () => {
  const isWideDesktop = navigator.userAgent.includes('Electron') || window.innerWidth >= 900;
  let activeRole = isWideDesktop ? 'admin' : 'donor';

  document.getElementById('root').innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <div class="login-banner">
          <img src="/icons/login-banner.png" alt="BloodBridge MIS" />
          <div class="login-banner-caption">
            <div style="font-size:16px;font-weight:800;margin-bottom:4px;">BloodBridge MIS</div>
            <div style="font-size:12px;color:#dbeaf7;line-height:1.45;">
              Kết nối người hiến máu đủ chu kỳ 84 ngày trong bán kính 5–10 km bằng định vị GPS &amp; thông báo đẩy tức thời.
            </div>
          </div>
        </div>
        <div class="login-form-box">
          <div>
            <h1 class="login-title">ĐĂNG NHẬP HỆ THỐNG</h1>
            <div class="login-sub">Hệ thống Điều phối Nhóm máu Khẩn cấp theo Bán kính</div>
            <div class="login-bar"></div>

            <div class="tab-bar" style="justify-content:center;margin-bottom:12px;">
              <button type="button" class="tab-btn ${activeRole === 'donor' ? 'active' : ''}" id="tabAuthDonor">📱 Người Hiến Máu</button>
              <button type="button" class="tab-btn ${activeRole === 'admin' ? 'active' : ''}" id="tabAuthAdmin">🏥 Quản Trị Viên (QTV)</button>
            </div>

            <div class="field" style="margin-bottom:10px;">
              <label>Chọn nhanh tài khoản mẫu (Demo)</label>
              <select id="selQuick">
                <option value="">-- Chọn nhanh để kiểm thử --</option>
                <option value="admin|admin|admin123">QTV Bệnh viện (admin / admin123)</option>
                <option value="donor|0901122001|123456">Người hiến O- Đủ ĐK (Nguyễn Minh Khang)</option>
                <option value="donor|0901122003|123456">Người hiến O- Chờ 84d (Lê Hoàng Nam)</option>
              </select>
            </div>

            <form id="loginForm">
              <div class="field" style="margin-bottom:10px;">
                <label id="lblLoginUser">${activeRole === 'admin' ? 'Tài khoản Quản trị viên (*)' : 'Số điện thoại (*)'}</label>
                <input id="inpLoginUser" placeholder="${activeRole === 'admin' ? 'admin' : '0901122001'}" required />
              </div>
              <div class="field" style="margin-bottom:10px;">
                <label>Mật khẩu (*)</label>
                <input id="inpLoginPass" type="password" placeholder="Nhập mật khẩu" required />
              </div>
              <div id="loginErr" class="login-err"></div>
              <button type="submit" class="btn btn-primary btn-lg btn-block" style="margin-top:6px;">
                ĐĂNG NHẬP HỆ THỐNG
              </button>
            </form>

            <div class="form-grid" style="margin-top:10px;">
              <button type="button" id="btnOpenDonorRegister" class="btn btn-green btn-sm">📝 Đăng ký Người hiến</button>
              <button type="button" id="btnGuestLookup" class="btn btn-outline btn-sm">🏥 Tra cứu Bệnh viện</button>
            </div>
          </div>

          <div class="login-hint">
            <strong>Tài khoản mặc định:</strong> QTV: <code>admin / admin123</code> • Người hiến: <code>0901122001 / 123456</code>
          </div>
        </div>
      </div>
    </div>
  `;

  function setAuthMode(role) {
    activeRole = role;
    document.getElementById('tabAuthDonor').classList.toggle('active', role === 'donor');
    document.getElementById('tabAuthAdmin').classList.toggle('active', role === 'admin');
    document.getElementById('lblLoginUser').textContent = role === 'admin' ? 'Tài khoản Quản trị viên (*)' : 'Số điện thoại (*)';
    document.getElementById('inpLoginUser').placeholder = role === 'admin' ? 'admin' : '0901122001';
    document.getElementById('loginErr').textContent = '';
  }

  document.getElementById('tabAuthDonor').addEventListener('click', () => setAuthMode('donor'));
  document.getElementById('tabAuthAdmin').addEventListener('click', () => setAuthMode('admin'));

  document.getElementById('selQuick').addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    const [r, u, p] = val.split('|');
    setAuthMode(r);
    document.getElementById('inpLoginUser').value = u;
    document.getElementById('inpLoginPass').value = p;
  });

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('loginErr');
    errEl.textContent = '';
    const u = document.getElementById('inpLoginUser').value.trim();
    const p = document.getElementById('inpLoginPass').value;
    try {
      if (activeRole === 'admin') {
        const res = await api('/api/auth/admin/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) });
        setSession(res.token, 'admin', res.admin);
        await refreshAdminBootstrap();
        setupSSE();
        startAdminRealtimeSync();
        showToast('Đăng nhập Quản trị viên thành công!');
        navigate('dashboard');
      } else {
        const res = await api('/api/auth/donor/login', { method: 'POST', body: JSON.stringify({ phone: u, password: p }) });
        setSession(res.token, 'donor', res.donor);
        await loadPublicHospitals();
        setupSSE();
        startDonorAutoGps();
        showToast(`Chào mừng ${res.donor.full_name}!`);
        navigate('donor_home');
      }
    } catch (err) {
      errEl.textContent = err.message;
    }
  });

  document.getElementById('btnOpenDonorRegister').addEventListener('click', openDonorRegisterModal);
  document.getElementById('btnGuestLookup').addEventListener('click', async () => {
    state.role = 'guest';
    await loadPublicHospitals();
    navigate('guest_hospitals');
  });
});

function openDonorRegisterModal() {
  document.getElementById('modalRoot').innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-box" style="width:540px;">
        <div class="modal-head">
          <h3>📝 Đăng ký Tài khoản Người hiến máu</h3>
          <button class="btn btn-sm btn-red" id="btnCloseRegModal">✕</button>
        </div>
        <form id="regModalForm">
          <div class="modal-body">
            <div class="form-grid">
              <div class="field col-span-2">
                <label>Họ và tên (*)</label>
                <input id="regName" placeholder="VD: Nguyễn Văn An" required />
              </div>
              <div class="field">
                <label>Số điện thoại (*)</label>
                <input id="regPhone" type="tel" placeholder="090xxxxxxx" required />
              </div>
              <div class="field">
                <label>Mật khẩu (*)</label>
                <input id="regPass" type="password" placeholder="Tối thiểu 4 ký tự" required />
              </div>
              <div class="field">
                <label>Nhóm máu (*)</label>
                <select id="regBlood">
                  <option value="O-">O-</option><option value="O+" selected>O+</option>
                  <option value="A-">A-</option><option value="A+">A+</option>
                  <option value="B-">B-</option><option value="B+">B+</option>
                  <option value="AB-">AB-</option><option value="AB+">AB+</option>
                </select>
              </div>
              <div class="field">
                <label>Ngày hiến gần nhất</label>
                <input id="regLastDate" type="date" />
              </div>
              <div class="field">
                <label>Quận / Tỉnh thành</label>
                <input id="regDistrict" placeholder="VD: Quận 5, TP.HCM" />
              </div>
              <div class="field">
                <label>Định vị GPS</label>
                <button type="button" id="btnModalRegGps" class="btn btn-blue">📍 Lấy GPS hiện tại</button>
              </div>
            </div>
            <input type="hidden" id="regLat" />
            <input type="hidden" id="regLng" />
            <div id="regGpsNote" class="subpage-sub" style="margin-top:8px;">Chưa gắn tọa độ GPS (có thể cập nhật sau khi đăng nhập).</div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-outline" id="btnCancelRegModal">Hủy</button>
            <button type="submit" class="btn btn-green">✓ Tạo tài khoản &amp; Đăng nhập</button>
          </div>
        </form>
      </div>
    </div>
  `;

  document.getElementById('btnCloseRegModal').addEventListener('click', closeModal);
  document.getElementById('btnCancelRegModal').addEventListener('click', closeModal);

  async function fillRegGps(showSuccessToast = false) {
    const noteEl = document.getElementById('regGpsNote');
    if (noteEl) noteEl.textContent = '⏳ Đang tự động định vị GPS & lấy địa chỉ...';
    try {
      const c = await requestBrowserGps();
      const geo = await api(`/api/geocode/reverse?lat=${c.lat}&lng=${c.lng}`);
      const latEl = document.getElementById('regLat');
      const lngEl = document.getElementById('regLng');
      const distEl = document.getElementById('regDistrict');
      if (latEl && lngEl) {
        latEl.value = c.lat;
        lngEl.value = c.lng;
      }
      if (distEl && !distEl.value.trim()) {
        distEl.value = geo.district;
      }
      if (noteEl) {
        noteEl.textContent = `✅ Đã định vị tự động: ${geo.address_note || geo.district} (${c.lat.toFixed(5)}, ${c.lng.toFixed(5)})`;
      }
      if (showSuccessToast) showToast('Đã cập nhật vị trí GPS!', 'ok');
    } catch (err) {
      if (noteEl) noteEl.textContent = `Chưa lấy được GPS tự động (${err.message}). Bạn có thể bấm lại nút Lấy GPS.`;
      if (showSuccessToast) showToast(err.message, 'err');
    }
  }

  fillRegGps(false);
  document.getElementById('btnModalRegGps').addEventListener('click', () => fillRegGps(true));

  document.getElementById('regModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const latVal = document.getElementById('regLat').value;
      const lngVal = document.getElementById('regLng').value;
      const res = await api('/api/auth/donor/register', {
        method: 'POST',
        body: JSON.stringify({
          full_name: document.getElementById('regName').value,
          phone: document.getElementById('regPhone').value,
          password: document.getElementById('regPass').value,
          blood_type: document.getElementById('regBlood').value,
          last_donation_date: document.getElementById('regLastDate').value || null,
          district: document.getElementById('regDistrict').value || 'TP.HCM',
          lat: latVal ? Number(latVal) : 10.759,
          lng: lngVal ? Number(lngVal) : 106.665
        })
      });
      closeModal();
      setSession(res.token, 'donor', res.donor);
      await loadPublicHospitals();
      setupSSE();
      startDonorAutoGps();
      showToast(`Đăng ký thành công! Chào mừng ${res.donor.full_name}.`);
      navigate('donor_home');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });
}

// ==================== 2. ADMIN QTV DASHBOARD & WORKBENCH ====================

async function refreshAdminBootstrap() {
  if (state.role !== 'admin') return;
  const [boot, analytics] = await Promise.all([api('/api/bootstrap'), api('/api/analytics')]);
  state.bootstrap = boot;
  state.analytics = analytics;
  state.hospitals = boot.hospitals || [];
  state.provinces = boot.provinces || [];
  if (!state.selectedAlertId || (state.selectedAlertId !== 'PREVIEW' && !boot.alerts.some((a) => a.id === state.selectedAlertId))) {
    state.selectedAlertId = boot.alerts[0]?.id ?? 'PREVIEW';
  }
}

registerView('dashboard', async () => {
  if (state.role !== 'admin') return navigate('login');
  if (!state.bootstrap) await refreshAdminBootstrap();
  const k = state.analytics.kpis;
  const provCount = state.provinces.length;
  const hospCount = state.hospitals.length;

  const content = `
    <div class="kpi-row">
      <div class="kpi-card clickable" data-go="donors" style="border-left-color: var(--primary);">
        <div class="kpi-label">Tổng Người hiến</div>
        <div class="kpi-val">${k.totalDonors}</div>
        <div class="kpi-sub">Click để quản lý CSDL</div>
      </div>
      <div class="kpi-card clickable" data-go="donors" style="border-left-color: var(--green);">
        <div class="kpi-label">Sẵn sàng (≥ 84d)</div>
        <div class="kpi-val" style="color:var(--green);">${k.eligibleDonors}</div>
        <div class="kpi-sub">${k.eligibilityRatePct}% tổng nguồn máu</div>
      </div>
      <div class="kpi-card clickable" data-go="donors" style="border-left-color: var(--accent);">
        <div class="kpi-label">Hồi phục (&lt; 84d)</div>
        <div class="kpi-val" style="color:var(--accent);">${k.cooldownDonors}</div>
        <div class="kpi-sub">Đang tạm khóa an toàn</div>
      </div>
      <div class="kpi-card clickable" data-go="hospitals" style="border-left-color: var(--primary2);">
        <div class="kpi-label">Mạng lưới Bệnh viện</div>
        <div class="kpi-val" style="color:var(--primary2);">${hospCount}</div>
        <div class="kpi-sub">Phủ ${provCount} Tỉnh / Thành</div>
      </div>
      <div class="kpi-card clickable" data-go="dispatch" style="border-left-color: var(--red);">
        <div class="kpi-label">Ca khẩn đang mở</div>
        <div class="kpi-val" style="color:var(--red);">${k.activeAlerts}</div>
        <div class="kpi-sub">Tổng đã phát: ${k.totalAlerts}</div>
      </div>
      <div class="kpi-card clickable" data-go="analytics" style="border-left-color: var(--gray);">
        <div class="kpi-label">Thiết bị Push / Chấp nhận</div>
        <div class="kpi-val">${k.pushReadyDonors} / ${k.responseAcceptRatePct}%</div>
        <div class="kpi-sub">ETA TB: ${k.avgEtaMinutes ?? '—'} phút</div>
      </div>
    </div>

    <div class="menu-grid">
      <div class="menu-card" style="border-top-color: var(--red);">
        <h3 class="menu-card-title">🚨 Điều phối Khẩn cấp &amp; Bản đồ GIS</h3>
        <div class="menu-btn-stack">
          <button class="btn btn-red" id="goDispatch">🚑 Phát tín hiệu &amp; Bản đồ Radar theo Vùng</button>
          <button class="btn btn-outline" id="goDispatchPreview">📋 Xem Phễu lọc 4 tầng theo Tỉnh / BV</button>
        </div>
      </div>

      <div class="menu-card" style="border-top-color: var(--primary);">
        <h3 class="menu-card-title">👥 Quản trị Hồ sơ Người hiến (Master-Detail)</h3>
        <div class="menu-btn-stack">
          <button class="btn btn-primary" id="goDonors">🗄️ Danh sách &amp; Cập nhật Chu kỳ 84 ngày</button>
          <button class="btn btn-green" id="goNewDonor">➕ Thêm mới Hồ sơ Người hiến</button>
        </div>
      </div>

      <div class="menu-card" style="border-top-color: var(--accent);">
        <h3 class="menu-card-title">🏥 Bệnh viện &amp; Phân tích MIS / In Báo cáo</h3>
        <div class="menu-cat-grid">
          <button class="btn btn-blue" id="goHospitals">🏥 Bệnh viện (${hospCount})</button>
          <button class="btn btn-accent" id="goAnalytics">📊 Biểu đồ BI</button>
          <button class="btn btn-outline span-2" id="goPrintSummary">🖨️ In Báo cáo Tổng hợp MIS (A4)</button>
        </div>
      </div>
    </div>

    ${(() => {
      const alertsById = new Map((state.bootstrap?.alerts || []).map((a) => [a.id, a]));
      const recentDispatches = [...(state.bootstrap?.dispatches || [])]
        .sort((a, b) => String(b.responded_at || b.created_at || '').localeCompare(String(a.responded_at || a.created_at || '')))
        .slice(0, 8);
      return `
        <div class="card" style="margin-top:14px;">
          <div class="card-title">
            <span>📡 Phản hồi Người hiến &amp; Điều phối Gần đây (Live)</span>
            <span class="subpage-sub">Tự động cập nhật khi người hiến bấm phản hồi trên điện thoại</span>
          </div>
          <div class="table-wrap" style="max-height:260px;">
            <table class="data-table">
              <thead><tr><th>Ca khẩn</th><th>Người hiến</th><th>Nhóm</th><th>Cách</th><th>Phản hồi</th><th>Chi tiết</th></tr></thead>
              <tbody>
                ${recentDispatches.length === 0 ? '<tr><td colspan="6" class="subpage-sub">Chưa có lượt điều phối nào.</td></tr>' : recentDispatches.map((dp) => {
                  const al = alertsById.get(dp.alert_id);
                  return `
                    <tr>
                      <td><b>#${dp.alert_id}</b><br/><span class="subpage-sub">${esc(al?.hospital_name || '')}</span></td>
                      <td><b>${esc(dp.full_name)}</b><br/><span class="subpage-sub">${esc(dp.phone)}</span></td>
                      <td><span class="badge badge-red">${esc(dp.blood_type)}</span></td>
                      <td><b>${dp.distance_km} km</b></td>
                      <td>${formatDispatchResponseBadge(dp)}</td>
                      <td><button class="btn btn-sm btn-outline btn-jump-alert" data-alert-id="${dp.alert_id}">Xem ca #${dp.alert_id}</button></td>
                    </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>`;
    })()}
  `;

  renderShell({ title: 'Bảng điều khiển Quản trị viên', showBack: false }, content);

  document.querySelectorAll('.btn-jump-alert').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedAlertId = Number(btn.dataset.alertId);
      navigate('dispatch');
    });
  });

  document.querySelectorAll('[data-go]').forEach((el) => {
    el.addEventListener('click', () => navigate(el.dataset.go));
  });
  document.getElementById('goDispatch').addEventListener('click', () => navigate('dispatch'));
  document.getElementById('goDispatchPreview').addEventListener('click', () => {
    state.selectedAlertId = 'PREVIEW';
    navigate('dispatch');
  });
  document.getElementById('goDonors').addEventListener('click', () => navigate('donors'));
  document.getElementById('goNewDonor').addEventListener('click', () => {
    state.donorCrud.isNew = true;
    state.donorCrud.dirty = true;
    state.donorCrud.selectedId = null;
    navigate('donors');
  });
  document.getElementById('goHospitals').addEventListener('click', () => navigate('hospitals'));
  document.getElementById('goAnalytics').addEventListener('click', () => navigate('analytics'));
  document.getElementById('goPrintSummary').addEventListener('click', () => printMisReport());
});

// ==================== 3. DISPATCH WORKBENCH + GIS RADAR MAP ====================

registerView('dispatch', async () => {
  if (state.role !== 'admin') return navigate('login');
  if (!state.bootstrap) await refreshAdminBootstrap();

  const content = `
    <div class="split-itinerary">
      <!-- Left: Parameter Draft Workbench -->
      <div class="card">
        <div class="card-title">
          <span>🚑 Tham số Phát Tín hiệu Khẩn</span>
          <span id="dirtyBadge" class="badge badge-orange">Bản nháp DSS</span>
        </div>

        <form id="alertForm">
          <div class="field" style="margin-bottom:9px;">
            <label>1. Chọn Vùng (Tỉnh / Thành phố) (*)</label>
            <select id="alertProvinceSelect"></select>
          </div>

          <div class="field" style="margin-bottom:9px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <label>2. Chọn Bệnh viện tại khu vực (*)</label>
              <button type="button" id="btnQuickAddHosp" class="btn btn-sm btn-outline" style="padding:2px 8px;">+ Thêm BV</button>
            </div>
            <select id="alertHospitalSelect"></select>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:10px;">
            <label style="font-size:12px;display:flex;align-items:center;gap:5px;cursor:pointer;">
              <input type="checkbox" id="useCustomOrigin" ${state.customOrigin.enabled ? 'checked' : ''} />
              Chấm điểm cấp cứu trên bản đồ
            </label>
            <button type="button" id="btnUseMyGpsAsOrigin" class="btn btn-sm btn-outline">📍 GPS tôi</button>
          </div>
          <div id="customOriginLabel" class="subpage-sub" style="display:${state.customOrigin.enabled ? 'block' : 'none'};color:var(--primary2);font-weight:700;margin-bottom:8px;"></div>

          <div class="field" style="margin-bottom:9px;">
            <label>Nhóm máu cần gấp (*)</label>
            <div id="alertBloodGrid" class="blood-grid"></div>
          </div>

          <div class="form-grid" style="margin-bottom:9px;">
            <div class="field">
              <label>Chế phẩm máu</label>
              <select id="alertComponent">
                <option value="whole_blood" ${state.alertComponent === 'whole_blood' ? 'selected' : ''}>Hồng cầu / Toàn phần</option>
                <option value="platelet" ${state.alertComponent === 'platelet' ? 'selected' : ''}>Tiểu cầu</option>
              </select>
            </div>
            <div class="field">
              <label>Chế độ lọc</label>
              <select id="alertMatchMode">
                <option value="exact" ${state.alertMatchMode === 'exact' ? 'selected' : ''}>Đúng nhóm (Exact)</option>
                <option value="compatible" ${state.alertMatchMode === 'compatible' ? 'selected' : ''}>Tương thích</option>
              </select>
            </div>
            <div class="field">
              <label>Số đơn vị cần</label>
              <input id="alertUnits" type="number" min="1" max="50" value="${state.alertUnits}" />
            </div>
            <div class="field">
              <label>Mức độ</label>
              <select id="alertUrgency">
                <option value="CRITICAL" ${state.alertUrgency === 'CRITICAL' ? 'selected' : ''}>KHẨN CẤP</option>
                <option value="HIGH" ${state.alertUrgency === 'HIGH' ? 'selected' : ''}>CAO</option>
                <option value="NORMAL" ${state.alertUrgency === 'NORMAL' ? 'selected' : ''}>DỰ PHÒNG</option>
              </select>
            </div>
          </div>

          <div class="field" style="margin-bottom:9px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <label>Bán kính tìm kiếm: <strong id="radiusValLabel" style="color:var(--red);">${state.alertRadius} km</strong></label>
              <div style="display:flex;gap:4px;">
                <button type="button" class="btn btn-sm btn-outline radius-preset" data-km="5">5 km</button>
                <button type="button" class="btn btn-sm btn-outline radius-preset" data-km="10">10 km</button>
                <button type="button" class="btn btn-sm btn-outline radius-preset" data-km="15">15 km</button>
              </div>
            </div>
            <input id="alertRadius" type="range" min="1" max="20" step="0.5" value="${state.alertRadius}" style="accent-color:var(--red);padding:0;border:0;" />
          </div>

          <div class="field" style="margin-bottom:10px;">
            <label>Ghi chú ca bệnh</label>
            <input id="alertNote" value="${esc(state.alertNote)}" placeholder="VD: Khoa Cấp cứu A1 - Cần gấp trước 15h" />
          </div>

          <div id="dssPreviewBox" class="login-hint" style="margin-bottom:10px;">Đang tính phễu lọc...</div>

          <button type="submit" id="btnSendAlert" class="btn btn-red btn-lg btn-block">
            🚨 PHÁT TÍN HIỆU KHẨN &amp; GỬI THÔNG BÁO
          </button>
        </form>
      </div>

      <!-- Right Stack: Radar Map + Province/Hospital Audit Funnel -->
      <div style="display:flex;flex-direction:column;gap:14px;">
        <div class="card">
          <div class="card-title">
            <span>🗺️ Bản đồ Radar Định vị Bán kính (GIS)</span>
            <span id="mapSummaryBadge" class="badge badge-blue">Sẵn sàng</span>
          </div>
          <div id="radarMap"></div>
          <div class="map-legend">
            <span class="legend-item"><span class="dot" style="background:#C0392B;"></span> Bệnh viện tâm</span>
            <span class="legend-item"><span class="dot" style="background:#2E8B57;"></span> Đủ ĐK &amp; Khớp</span>
            <span class="legend-item"><span class="dot" style="background:#F28C28;"></span> Đang hồi phục (&lt; 84d)</span>
            <span class="legend-item"><span class="dot" style="background:#68737F;"></span> Ngoài bán kính / Khác nhóm</span>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>📋 Phễu Lọc &amp; Trạng thái Điều phối Ca Khẩn cấp</span>
            <button type="button" id="btnPrintDispatch" class="btn btn-sm btn-outline">🖨️ In Phiếu A4</button>
          </div>
          <div class="filter-bar">
            <select id="detailProvinceFilter" style="flex:1;min-width:150px;"></select>
            <select id="detailHospitalFilter" style="flex:1;min-width:180px;"></select>
            <select id="alertDetailSelect" style="flex:1.4;min-width:210px;"></select>
          </div>
          <div id="selectedAlertDetail"></div>
        </div>
      </div>
    </div>
  `;

  renderShell({
    title: 'Điều phối Khẩn cấp & Bản đồ Radar',
    sub: 'Chọn Vùng/Tỉnh và Bệnh viện để lọc người hiến đủ 84 ngày trong bán kính và gửi thông báo đẩy'
  }, content);

  renderProvinceAndHospitalSelects();
  renderDispatchBloodButtons();
  renderAlertSelect();
  await refreshDispatchPreview();

  // Bindings
  document.getElementById('alertProvinceSelect').addEventListener('change', (e) => {
    state.selectedProvince = e.target.value;
    state.detailProvince = e.target.value;
    state.detailHospitalId = 'ALL';
    renderProvinceAndHospitalSelects();
    refreshDispatchPreview();
    renderAlertSelect();
  });

  document.getElementById('alertHospitalSelect').addEventListener('change', (e) => {
    state.selectedHospitalId = Number(e.target.value);
    state.detailHospitalId = String(state.selectedHospitalId);
    refreshDispatchPreview();
    renderAlertSelect();
  });

  ['alertComponent', 'alertMatchMode', 'alertUnits', 'alertUrgency', 'alertRadius', 'alertNote'].forEach((id) => {
    document.getElementById(id).addEventListener('input', () => {
      state.alertComponent = document.getElementById('alertComponent').value;
      state.alertMatchMode = document.getElementById('alertMatchMode').value;
      state.alertUnits = Number(document.getElementById('alertUnits').value || 1);
      state.alertUrgency = document.getElementById('alertUrgency').value;
      state.alertRadius = Number(document.getElementById('alertRadius').value || 5);
      state.alertNote = document.getElementById('alertNote').value;
      refreshDispatchPreview();
    });
  });

  document.querySelectorAll('.radius-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.alertRadius = Number(btn.dataset.km);
      document.getElementById('alertRadius').value = state.alertRadius;
      refreshDispatchPreview();
    });
  });

  document.getElementById('useCustomOrigin').addEventListener('change', (e) => {
    state.customOrigin.enabled = e.target.checked;
    const lbl = document.getElementById('customOriginLabel');
    if (e.target.checked) {
      const h = state.hospitals.find((x) => x.id === state.selectedHospitalId);
      if (!state.customOrigin.lat && h) {
        state.customOrigin.lat = h.lat;
        state.customOrigin.lng = h.lng;
      }
      lbl.style.display = 'block';
      lbl.textContent = `Click bản đồ để đặt tâm: ${state.customOrigin.lat?.toFixed(4)}, ${state.customOrigin.lng?.toFixed(4)}`;
    } else {
      lbl.style.display = 'none';
    }
    refreshDispatchPreview();
  });

  document.getElementById('btnUseMyGpsAsOrigin').addEventListener('click', async () => {
    try {
      const c = await requestBrowserGps();
      state.customOrigin = { enabled: true, lat: c.lat, lng: c.lng };
      document.getElementById('useCustomOrigin').checked = true;
      const lbl = document.getElementById('customOriginLabel');
      lbl.style.display = 'block';
      lbl.textContent = `Tâm GPS hiện tại: ${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`;
      refreshDispatchPreview();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('btnQuickAddHosp').addEventListener('click', () => {
    state.hospCrud.isNew = true;
    state.hospCrud.dirty = true;
    state.hospCrud.selectedId = null;
    navigate('hospitals');
  });

  document.getElementById('alertForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btnSendAlert');
    btn.disabled = true;
    try {
      const res = await api('/api/alerts', {
        method: 'POST',
        body: JSON.stringify({
          hospital_id: state.selectedHospitalId,
          custom_lat: state.customOrigin.enabled ? state.customOrigin.lat : null,
          custom_lng: state.customOrigin.enabled ? state.customOrigin.lng : null,
          blood_type: state.selectedBloodType,
          component: state.alertComponent,
          match_mode: state.alertMatchMode,
          units_needed: state.alertUnits,
          urgency: state.alertUrgency,
          radius_km: state.alertRadius,
          patient_note: state.alertNote
        })
      });
      state.selectedAlertId = res.alert.id;
      await refreshAdminBootstrap();
      renderAlertSelect();
      showToast(`Đã phát tín hiệu #${res.alert.id} tới ${res.matched.length} người hiến (Web Push: ${res.webPushSent}).`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('detailProvinceFilter').addEventListener('change', (e) => {
    state.detailProvince = e.target.value;
    state.detailHospitalId = 'ALL';
    if (state.detailProvince !== 'ALL') {
      state.selectedProvince = state.detailProvince;
      renderProvinceAndHospitalSelects();
      refreshDispatchPreview();
    }
    renderAlertSelect();
  });

  document.getElementById('detailHospitalFilter').addEventListener('change', (e) => {
    state.detailHospitalId = e.target.value;
    if (state.detailHospitalId !== 'ALL') {
      const h = state.hospitals.find((x) => String(x.id) === String(state.detailHospitalId));
      if (h) {
        state.selectedProvince = h.province;
        state.selectedHospitalId = h.id;
        renderProvinceAndHospitalSelects();
        refreshDispatchPreview();
      }
    }
    renderAlertSelect();
  });

  document.getElementById('alertDetailSelect').addEventListener('change', (e) => {
    const val = e.target.value;
    state.selectedAlertId = val === 'PREVIEW' ? 'PREVIEW' : Number(val);
    renderSelectedAlertDetail();
  });

  document.getElementById('btnPrintDispatch').addEventListener('click', () => printCurrentDispatch());
});

function renderDispatchBloodButtons() {
  const grid = document.getElementById('alertBloodGrid');
  if (!grid) return;
  const types = state.bootstrap?.bloodTypes || ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];
  grid.innerHTML = types
    .map((bt) => `<button type="button" class="blood-chip ${bt === state.selectedBloodType ? 'active' : ''}" data-bt="${bt}">${bt}</button>`)
    .join('');
  grid.querySelectorAll('.blood-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedBloodType = btn.dataset.bt;
      state.selectedAlertId = 'PREVIEW';
      const detailSel = document.getElementById('alertDetailSelect');
      if (detailSel) detailSel.value = 'PREVIEW';
      renderDispatchBloodButtons();
      refreshDispatchPreview();
    });
  });
}

function renderProvinceAndHospitalSelects() {
  const provSel = document.getElementById('alertProvinceSelect');
  const hospSel = document.getElementById('alertHospitalSelect');
  if (!provSel || !hospSel) return;

  const provinces = state.provinces || [];
  if (state.selectedProvince !== 'ALL' && !provinces.includes(state.selectedProvince)) {
    state.selectedProvince = provinces[0] || 'ALL';
  }

  provSel.innerHTML = [
    `<option value="ALL" ${state.selectedProvince === 'ALL' ? 'selected' : ''}>Tất cả Tỉnh / Thành (${state.hospitals.length} BV)</option>`,
    ...provinces.map((p) => {
      const cnt = state.hospitals.filter((h) => h.province === p).length;
      return `<option value="${esc(p)}" ${state.selectedProvince === p ? 'selected' : ''}>${esc(p)} (${cnt} BV)</option>`;
    })
  ].join('');

  const scoped = state.selectedProvince === 'ALL' ? state.hospitals : state.hospitals.filter((h) => h.province === state.selectedProvince);
  if (!scoped.some((h) => h.id === state.selectedHospitalId)) {
    state.selectedHospitalId = scoped[0]?.id || 1;
  }

  hospSel.innerHTML = scoped
    .map((h) => `<option value="${h.id}" ${h.id === state.selectedHospitalId ? 'selected' : ''}>${esc(h.name)} (${esc(h.district)})</option>`)
    .join('');
}

async function refreshDispatchPreview() {
  if (state.view !== 'dispatch' || !state.bootstrap) return;
  const lbl = document.getElementById('radiusValLabel');
  if (lbl) lbl.textContent = `${state.alertRadius} km`;

  const preview = await api('/api/alerts/preview', {
    method: 'POST',
    body: JSON.stringify({
      hospital_id: state.selectedHospitalId,
      blood_type: state.selectedBloodType,
      component: state.alertComponent,
      match_mode: state.alertMatchMode,
      radius_km: state.alertRadius,
      custom_lat: state.customOrigin.enabled ? state.customOrigin.lat : null,
      custom_lng: state.customOrigin.enabled ? state.customOrigin.lng : null
    })
  });
  state.preview = preview;

  const { funnel, matched } = preview;
  const previewBox = document.getElementById('dssPreviewBox');
  const dirtyBadge = document.getElementById('dirtyBadge');
  if (dirtyBadge) {
    dirtyBadge.textContent = `Bản nháp DSS • ${matched.length} ứng viên`;
  }
  if (previewBox) {
    const names = matched.slice(0, 3).map((m) => `${esc(m.full_name)} (${m.distance_km} km)`).join(' • ');
    previewBox.innerHTML = `
      <strong>Phễu DSS (${esc(state.selectedBloodType)} • ${state.alertRadius} km):</strong>
      Kiểm tra <b>${funnel.total_checked}</b> → Khớp máu <b>${funnel.blood_matched_count}</b> → Đủ 84d <b>${funnel.eligible_count}</b> → <b style="color:var(--red);">Trong bán kính: ${funnel.radius_matched_count} người</b>
      ${names ? `<div style="margin-top:3px;color:var(--primary);">${names}${matched.length > 3 ? ` +${matched.length - 3} người khác` : ''}</div>` : ''}
    `;
  }

  const mapBadge = document.getElementById('mapSummaryBadge');
  if (mapBadge) {
    mapBadge.textContent = `${matched.length} ứng viên trong ${state.alertRadius} km`;
    mapBadge.className = `badge ${matched.length > 0 ? 'badge-green' : 'badge-orange'}`;
  }

  initOrUpdateMap();
  if (state.selectedAlertId === 'PREVIEW') {
    renderSelectedAlertDetail();
  }
}

function initOrUpdateMap() {
  if (typeof L === 'undefined' || !state.preview) return;
  const mapEl = document.getElementById('radarMap');
  if (!mapEl) return;

  const { hospital, matched, excluded } = state.preview;
  const radiusKm = state.alertRadius;

  if (!state.map) {
    state.map = L.map('radarMap', { zoomControl: true }).setView([hospital.lat, hospital.lng], 13);
    state.mapLayers.tile = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    });
    state.mapLayers.tile.on('tileerror', () => {
      state.tileErrors += 1;
      if (state.tileErrors >= 3 && !state.tileFallbackNotified) {
        state.tileFallbackNotified = true;
        showToast('Đang dùng lưới Radar nội bộ (nền bản đồ ngoại tuyến).', 'ok');
      }
    });
    state.mapLayers.tile.addTo(state.map);
    state.mapLayers.donorLayer = L.layerGroup().addTo(state.map);

    state.map.on('click', (e) => {
      if (!document.getElementById('useCustomOrigin')?.checked) return;
      state.customOrigin = { enabled: true, lat: e.latlng.lat, lng: e.latlng.lng };
      const lbl = document.getElementById('customOriginLabel');
      if (lbl) {
        lbl.style.display = 'block';
        lbl.textContent = `Điểm cấp cứu tùy chỉnh: ${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
      }
      refreshDispatchPreview();
    });
  }

  if (state.mapLayers.circle) state.mapLayers.circle.remove();
  if (state.mapLayers.hospitalMarker) state.mapLayers.hospitalMarker.remove();
  state.mapLayers.donorLayer.clearLayers();

  state.mapLayers.circle = L.circle([hospital.lat, hospital.lng], {
    radius: radiusKm * 1000,
    color: '#C0392B',
    weight: 2,
    dashArray: '6 5',
    fillColor: '#C0392B',
    fillOpacity: 0.1
  }).addTo(state.map);

  const hospIcon = L.divIcon({
    className: '',
    html: `<div style="width:28px;height:28px;border-radius:50%;background:#C0392B;color:#fff;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:15px;">+</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });

  state.mapLayers.hospitalMarker = L.marker([hospital.lat, hospital.lng], { icon: hospIcon })
    .addTo(state.map)
    .bindPopup(`<strong>${esc(hospital.name)}</strong><br/>Bán kính ${radiusKm} km`);

  for (const d of [...matched, ...excluded]) {
    if (d.lat == null || d.lng == null) continue;
    let color = '#68737F';
    if (d.matched) color = '#2E8B57';
    else if (d.stage_failed === 'cooldown_84d') color = '#F28C28';

    const icon = L.divIcon({
      className: '',
      html: `<div style="min-width:26px;height:24px;padding:0 5px;border-radius:12px;background:${color};color:#fff;border:2px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:10px;">${esc(d.blood_type)}</div>`,
      iconSize: [28, 24],
      iconAnchor: [14, 12]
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
  if (!provFilter || !hospFilter || !alertSelect) return;

  const hospitals = state.hospitals || [];
  const provinces = state.provinces || [];
  const allAlerts = state.bootstrap?.alerts || [];

  provFilter.innerHTML = [
    `<option value="ALL" ${state.detailProvince === 'ALL' ? 'selected' : ''}>Tất cả Tỉnh/Thành (${provinces.length})</option>`,
    ...provinces.map((p) => `<option value="${esc(p)}" ${state.detailProvince === p ? 'selected' : ''}>${esc(p)}</option>`)
  ].join('');

  const scopedHospitals = state.detailProvince === 'ALL' ? hospitals : hospitals.filter((h) => h.province === state.detailProvince);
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

  alertSelect.innerHTML = [
    `<option value="PREVIEW" ${state.selectedAlertId === 'PREVIEW' ? 'selected' : ''}>📡 Phễu dự kiến (Tỉnh &amp; BV đang chọn)</option>`,
    ...filteredAlerts.map((a) => `<option value="${a.id}" ${String(a.id) === String(state.selectedAlertId) ? 'selected' : ''}>#${a.id} • ${esc(a.blood_type)} (${a.radius_km} km) — ${esc(a.hospital_name)} (${esc(a.hospital_province || '')}) [${a.status}]</option>`)
  ].join('');

  if (state.selectedAlertId !== 'PREVIEW' && !filteredAlerts.some((a) => String(a.id) === String(state.selectedAlertId))) {
    state.selectedAlertId = filteredAlerts[0]?.id ?? 'PREVIEW';
    alertSelect.value = String(state.selectedAlertId);
  }

  renderSelectedAlertDetail();
}

async function renderSelectedAlertDetail() {
  const container = document.getElementById('selectedAlertDetail');
  if (!container) return;

  if (state.selectedAlertId === 'PREVIEW' || !state.selectedAlertId) {
    let targetHospId = state.selectedHospitalId;
    if (state.detailHospitalId !== 'ALL') targetHospId = Number(state.detailHospitalId);
    else if (state.detailProvince !== 'ALL') {
      const first = state.hospitals.find((h) => h.province === state.detailProvince);
      if (first) targetHospId = first.id;
    }

    const canReuseStatePreview =
      state.preview &&
      state.preview.hospital?.id === targetHospId &&
      state.preview.matched;

    const previewData = canReuseStatePreview
      ? state.preview
      : await api('/api/alerts/preview', {
          method: 'POST',
          body: JSON.stringify({
            hospital_id: targetHospId,
            blood_type: state.selectedBloodType,
            component: state.alertComponent,
            match_mode: state.alertMatchMode,
            radius_km: state.alertRadius,
            custom_lat: state.customOrigin.enabled && state.detailHospitalId === 'ALL' ? state.customOrigin.lat : null,
            custom_lng: state.customOrigin.enabled && state.detailHospitalId === 'ALL' ? state.customOrigin.lng : null
          })
        });

    const { hospital, funnel, matched, excluded = [] } = previewData;
    const sameBloodOthers = excluded.filter((d) => d.blood_match);
    const allSameBlood = [...matched, ...sameBloodOthers];

    container.innerHTML = `
      <div style="margin-bottom:8px;">
        <span class="badge badge-blue">DỰ KIẾN LỌC TRỰC TIẾP</span>
        <strong style="margin-left:6px;color:var(--primary);">${esc(hospital.name)}</strong>
        <span class="badge badge-gray" style="margin-left:4px;">${esc(hospital.province || '')}</span>
        <div class="subpage-sub" style="margin-top:2px;">Nhóm <b>${esc(state.selectedBloodType)}</b> • Bán kính ${state.alertRadius} km • Tổng cộng ${allSameBlood.length} người cùng nhóm máu trong hệ thống</div>
      </div>
      <div class="funnel-grid">
        <div class="funnel-step"><strong>${funnel.total_checked}</strong><span>Tổng hồ sơ DB</span></div>
        <div class="funnel-step"><strong>${funnel.blood_matched_count}</strong><span>Khớp nhóm ${esc(state.selectedBloodType)}</span></div>
        <div class="funnel-step"><strong>${funnel.eligible_count}</strong><span>Đủ ≥ 84 ngày</span></div>
        <div class="funnel-step highlight"><strong>${funnel.radius_matched_count}</strong><span>Trong ${state.alertRadius} km</span></div>
      </div>
      <div class="table-wrap" style="max-height:280px;">
        <table class="data-table">
          <thead><tr><th>Người hiến cùng nhóm ${esc(state.selectedBloodType)}</th><th>Nhóm</th><th>Cách BV</th><th>Khu vực</th><th>Trạng thái lọc</th></tr></thead>
          <tbody>
            ${allSameBlood.length === 0 ? '<tr><td colspan="5" class="subpage-sub">Chưa có người hiến nào thuộc nhóm máu này trong cơ sở dữ liệu.</td></tr>' : allSameBlood.map((m) => {
              let statusBadge = '<span class="badge badge-green">✅ Sẵn sàng nhận tin</span>';
              if (!m.matched) {
                if (m.stage_failed === 'cooldown_84d') {
                  statusBadge = `<span class="badge badge-orange">⏳ Còn ${m.eligibility?.daysRemaining ?? '?'} ngày (84d)</span>`;
                } else if (m.stage_failed === 'radius') {
                  statusBadge = `<span class="badge badge-gray">📍 Ngoài bán kính ${state.alertRadius} km</span>`;
                } else {
                  statusBadge = '<span class="badge badge-gray">⚪ Đang tạm nghỉ</span>';
                }
              }
              return `
              <tr style="${m.matched ? 'background:#f0fdf4;' : ''}">
                <td><b>${esc(m.full_name)}</b><br/><span class="subpage-sub">${esc(m.phone)}</span></td>
                <td><span class="badge badge-red">${esc(m.blood_type)}</span></td>
                <td><b>${m.distance_km != null ? `${m.distance_km} km` : '—'}</b></td>
                <td>${esc(m.district)}</td>
                <td>${statusBadge}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
    return;
  }

  const { alert, dispatches } = await api(`/api/alerts/${state.selectedAlertId}`);
  state.lastViewedAlert = { alert, dispatches };

  container.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
      <div>
        <span class="badge ${alert.status === 'ACTIVE' ? 'badge-red' : alert.status === 'FULFILLED' ? 'badge-green' : 'badge-gray'}">${alert.status}</span>
        <strong style="margin-left:6px;color:var(--primary);">${esc(alert.hospital_name)}</strong>
        <span class="badge badge-gray" style="margin-left:4px;">${esc(alert.hospital_province || '')}</span>
        <div class="subpage-sub">Cần ${alert.units_needed} đơn vị ${esc(alert.blood_type)} • Bán kính ${alert.radius_km} km</div>
      </div>
      ${alert.status === 'ACTIVE' ? `
        <div style="display:flex;gap:6px;">
          <button id="btnFulfillAlert" class="btn btn-green btn-sm">✓ Đủ máu</button>
          <button id="btnCancelAlert" class="btn btn-gray btn-sm">Hủy ca</button>
        </div>` : ''}
    </div>

    <div class="funnel-grid">
      <div class="funnel-step"><strong>${alert.total_checked}</strong><span>Tổng hồ sơ DB</span></div>
      <div class="funnel-step"><strong>${alert.blood_matched_count}</strong><span>Khớp nhóm máu</span></div>
      <div class="funnel-step"><strong>${alert.eligible_count}</strong><span>Đủ ≥ 84 ngày</span></div>
      <div class="funnel-step highlight"><strong>${alert.radius_matched_count}</strong><span>Trong ${alert.radius_km} km</span></div>
    </div>

    ${(() => {
      const cntAcc = dispatches.filter((d) => d.response_status === 'ACCEPTED' || d.response_status === 'ARRIVED').length;
      const cntDec = dispatches.filter((d) => d.response_status === 'DECLINED').length;
      const cntPen = dispatches.filter((d) => d.response_status === 'PENDING').length;
      const cntDone = dispatches.filter((d) => d.response_status === 'COMPLETED').length;
      return `
        <div class="subpage-sub" style="margin:6px 0 8px;display:flex;gap:8px;flex-wrap:wrap;">
          <span class="badge badge-green">✅ Sẵn sàng/Đã tới: ${cntAcc}</span>
          <span class="badge badge-gray">⏳ Chờ phản hồi: ${cntPen}</span>
          <span class="badge badge-orange">⏸️ Chưa thể hiến: ${cntDec}</span>
          <span class="badge badge-blue">🩸 Đã hiến: ${cntDone}</span>
        </div>`;
    })()}

    <div class="table-wrap" style="max-height:260px;">
      <table class="data-table">
        <thead><tr><th>Người hiến</th><th>Nhóm</th><th>Cách</th><th>Kênh</th><th>Phản hồi</th><th>Thao tác QTV</th></tr></thead>
        <tbody>
          ${dispatches.length === 0 ? '<tr><td colspan="6">Không có người hiến khớp điều kiện.</td></tr>' : dispatches.map((dp) => `
            <tr>
              <td><b>${esc(dp.full_name)}</b><br/><span class="subpage-sub">${esc(dp.phone)}</span></td>
              <td><span class="badge badge-red">${esc(dp.blood_type)}</span></td>
              <td><b>${dp.distance_km} km</b></td>
              <td>${dp.dispatch_status === 'SENT' ? '<span class="badge badge-green">Push/FCM</span>' : '<span class="badge badge-blue">In-App</span>'}</td>
              <td>${formatDispatchResponseBadge(dp)}</td>
              <td>${dp.response_status !== 'COMPLETED' ? `<button class="btn btn-sm btn-green btn-complete-donation" data-id="${dp.id}">✓ Đã hiến</button>` : '<span class="badge badge-gray">Khóa 84d</span>'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  document.getElementById('btnFulfillAlert')?.addEventListener('click', async () => {
    await api(`/api/alerts/${alert.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'FULFILLED' }) });
    await refreshAdminBootstrap();
    renderAlertSelect();
  });
  document.getElementById('btnCancelAlert')?.addEventListener('click', async () => {
    await api(`/api/alerts/${alert.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'CANCELLED' }) });
    await refreshAdminBootstrap();
    renderAlertSelect();
  });
  container.querySelectorAll('.btn-complete-donation').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/dispatches/${btn.dataset.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ response_status: 'COMPLETED' })
      });
      showToast('Đã xác nhận hiến máu & kích hoạt chu kỳ khóa 84 ngày!', 'ok');
      await refreshAdminBootstrap();
      renderAlertSelect();
    });
  });
}

// ==================== 4. MASTER-DETAIL DONORS CRUD (Draft-Before-Save) ====================

registerView('donors', async () => {
  if (state.role !== 'admin') return navigate('login');
  if (!state.bootstrap) await refreshAdminBootstrap();

  const content = `
    <div class="split-2">
      <div class="card">
        <div class="card-title">
          <span>📋 Danh sách Người hiến máu</span>
          <button id="btnExportDonors" class="btn btn-sm btn-outline">⬇️ CSV</button>
        </div>
        <div class="filter-bar">
          <input id="crudSearch" value="${esc(state.donorCrud.search)}" placeholder="Tìm tên, SĐT, quận..." style="flex:1;min-width:130px;" />
          <select id="crudBlood">
            <option value="">Nhóm máu</option>
            ${['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'].map((bt) => `<option value="${bt}" ${state.donorCrud.blood === bt ? 'selected' : ''}>${bt}</option>`).join('')}
          </select>
          <select id="crudElig">
            <option value="">Tất cả</option>
            <option value="eligible" ${state.donorCrud.elig === 'eligible' ? 'selected' : ''}>Đủ ≥ 84d</option>
            <option value="cooldown" ${state.donorCrud.elig === 'cooldown' ? 'selected' : ''}>Chờ &lt; 84d</option>
          </select>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>ID</th><th>Họ tên &amp; SĐT</th><th>Nhóm</th><th>Chu kỳ 84d</th></tr></thead>
            <tbody id="donorCrudRows"></tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span id="donorFormHeading">📝 Chi tiết Hồ sơ Người hiến</span>
          <span id="donorDirtyBadge" class="badge badge-orange hidden">Chưa lưu vào hệ thống</span>
        </div>

        <form id="donorCrudForm">
          <div class="form-grid">
            <div class="field" id="donorIdFieldWrap">
              <label>Mã hồ sơ (Hệ thống tự sinh)</label>
              <input id="cdId" readonly />
            </div>
            <div class="field">
              <label>Trạng thái sẵn sàng</label>
              <select id="cdAvail">
                <option value="1">🟢 Sẵn sàng hiến</option>
                <option value="0">⚪ Tạm nghỉ</option>
              </select>
            </div>
            <div class="field">
              <label>Họ và tên (*)</label>
              <input id="cdName" required />
            </div>
            <div class="field">
              <label>Số điện thoại (*)</label>
              <input id="cdPhone" required />
            </div>
            <div class="field">
              <label>Nhóm máu (*)</label>
              <select id="cdBlood">
                ${['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'].map((bt) => `<option value="${bt}">${bt}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Ngày hiến gần nhất</label>
              <input id="cdLastDate" type="date" />
            </div>
            <div class="field col-span-2">
              <label>Khu vực / Quận / Tỉnh</label>
              <input id="cdDistrict" />
            </div>
            <div class="field">
              <label>Vĩ độ (Lat)</label>
              <input id="cdLat" type="number" step="any" />
            </div>
            <div class="field">
              <label>Kinh độ (Lng)</label>
              <input id="cdLng" type="number" step="any" />
            </div>
          </div>

          <div class="action-row">
            <button type="button" id="btnDonorNew" class="btn btn-blue">+ Thêm mới</button>
            <button type="submit" id="btnDonorSave" class="btn btn-green">✓ Lưu</button>
            <button type="button" id="btnMarkToday" class="btn btn-accent">Đặt hiến hôm nay (84d)</button>
            <button type="button" id="btnMark100d" class="btn btn-outline">Đặt 100 ngày trước</button>
          </div>
        </form>
      </div>
    </div>
  `;

  renderShell({
    title: 'Quản trị CSDL Người hiến máu',
    sub: 'Master-Detail CRUD • Bấm "+ Thêm mới" để tạo bản nháp trống, bấm "✓ Lưu" để ghi vào SQLite'
  }, content);

  const donors = state.bootstrap?.donors || [];
  if (!state.donorCrud.isNew && !state.donorCrud.selectedId && donors.length > 0) {
    state.donorCrud.selectedId = donors[0].id;
  }

  function renderDonorRows() {
    const q = state.donorCrud.search.trim().toLowerCase();
    const bt = state.donorCrud.blood;
    const elig = state.donorCrud.elig;

    const list = (state.bootstrap?.donors || []).filter((d) => {
      if (bt && d.blood_type !== bt) return false;
      if (elig === 'eligible' && (!d.is_available || !d.eligibility.eligible)) return false;
      if (elig === 'cooldown' && d.eligibility.eligible) return false;
      if (q && !`${d.full_name} ${d.phone} ${d.district}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const tbody = document.getElementById('donorCrudRows');
    tbody.innerHTML = list.map((d) => {
      const sel = !state.donorCrud.isNew && d.id === state.donorCrud.selectedId ? 'selected' : '';
      const badge = !d.is_available
        ? '<span class="badge badge-gray">Nghỉ</span>'
        : d.eligibility.eligible
          ? `<span class="badge badge-green">Đủ ĐK (${d.eligibility.daysSinceLast ?? 'Mới'}d)</span>`
          : `<span class="badge badge-orange">Còn ${d.eligibility.daysRemaining}d</span>`;
      return `<tr data-id="${d.id}" class="${sel}">
        <td>#${d.id}</td>
        <td><b>${esc(d.full_name)}</b><br/><span class="subpage-sub">${esc(d.phone)} • ${esc(d.district)}</span></td>
        <td><span class="badge badge-red">${esc(d.blood_type)}</span></td>
        <td>${badge}</td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        state.donorCrud.isNew = false;
        state.donorCrud.dirty = false;
        state.donorCrud.selectedId = Number(tr.dataset.id);
        renderDonorRows();
        fillDonorForm();
      });
    });
  }

  function fillDonorForm() {
    const badge = document.getElementById('donorDirtyBadge');
    const idWrap = document.getElementById('donorIdFieldWrap');
    const heading = document.getElementById('donorFormHeading');

    if (state.donorCrud.isNew) {
      badge.classList.remove('hidden');
      idWrap.style.display = 'none';
      heading.textContent = '➕ Thêm Hồ sơ Người hiến mới (Bản nháp)';
      document.getElementById('cdId').value = '';
      document.getElementById('cdName').value = '';
      document.getElementById('cdPhone').value = '';
      document.getElementById('cdPhone').readOnly = false;
      document.getElementById('cdBlood').value = 'O+';
      document.getElementById('cdLastDate').value = '';
      document.getElementById('cdDistrict').value = '';
      document.getElementById('cdLat').value = '10.7590';
      document.getElementById('cdLng').value = '106.6650';
      document.getElementById('cdAvail').value = '1';
      return;
    }

    badge.classList.toggle('hidden', !state.donorCrud.dirty);
    idWrap.style.display = 'flex';
    heading.textContent = '📝 Chi tiết Hồ sơ Người hiến';
    const d = (state.bootstrap?.donors || []).find((x) => x.id === state.donorCrud.selectedId);
    if (!d) return;
    document.getElementById('cdId').value = `#${d.id}`;
    document.getElementById('cdName').value = d.full_name;
    document.getElementById('cdPhone').value = d.phone;
    document.getElementById('cdPhone').readOnly = true;
    document.getElementById('cdBlood').value = d.blood_type;
    document.getElementById('cdLastDate').value = d.last_donation_date || '';
    document.getElementById('cdDistrict').value = d.district || '';
    document.getElementById('cdLat').value = d.lat ?? '';
    document.getElementById('cdLng').value = d.lng ?? '';
    document.getElementById('cdAvail').value = d.is_available ? '1' : '0';
  }

  renderDonorRows();
  fillDonorForm();

  ['crudSearch', 'crudBlood', 'crudElig'].forEach((id) => {
    document.getElementById(id).addEventListener('input', () => {
      state.donorCrud.search = document.getElementById('crudSearch').value;
      state.donorCrud.blood = document.getElementById('crudBlood').value;
      state.donorCrud.elig = document.getElementById('crudElig').value;
      renderDonorRows();
    });
  });

  document.getElementById('btnExportDonors').addEventListener('click', () => {
    window.open(`/api/export/donors.csv?token=${encodeURIComponent(state.token)}`, '_blank');
  });

  document.getElementById('btnDonorNew').addEventListener('click', () => {
    state.donorCrud.isNew = true;
    state.donorCrud.dirty = true;
    state.donorCrud.selectedId = null;
    renderDonorRows();
    fillDonorForm();
  });

  // Draft-only date helper buttons (only persist on Save!)
  document.getElementById('btnMarkToday').addEventListener('click', () => {
    document.getElementById('cdLastDate').value = new Date().toISOString().slice(0, 10);
    state.donorCrud.dirty = true;
    document.getElementById('donorDirtyBadge').classList.remove('hidden');
    showToast('Đã đặt ngày hiến hôm nay vào bản nháp — bấm "✓ Lưu" để ghi vào CSDL.', 'ok');
  });

  document.getElementById('btnMark100d').addEventListener('click', () => {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() - 100);
    document.getElementById('cdLastDate').value = dt.toISOString().slice(0, 10);
    state.donorCrud.dirty = true;
    document.getElementById('donorDirtyBadge').classList.remove('hidden');
    showToast('Đã đặt 100 ngày trước vào bản nháp — bấm "✓ Lưu" để ghi vào CSDL.', 'ok');
  });

  document.getElementById('donorCrudForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      full_name: document.getElementById('cdName').value.trim(),
      phone: document.getElementById('cdPhone').value.trim(),
      blood_type: document.getElementById('cdBlood').value,
      last_donation_date: document.getElementById('cdLastDate').value || null,
      district: document.getElementById('cdDistrict').value.trim(),
      lat: document.getElementById('cdLat').value ? Number(document.getElementById('cdLat').value) : null,
      lng: document.getElementById('cdLng').value ? Number(document.getElementById('cdLng').value) : null,
      is_available: document.getElementById('cdAvail').value === '1'
    };
    try {
      if (state.donorCrud.isNew) {
        const res = await api('/api/donors', { method: 'POST', body: JSON.stringify(payload) });
        state.donorCrud.isNew = false;
        state.donorCrud.selectedId = res.donor.id;
        showToast(`Đã lưu hồ sơ mới #${res.donor.id} (${res.donor.full_name})!`, 'ok');
      } else {
        await api(`/api/donors/${state.donorCrud.selectedId}`, { method: 'PATCH', body: JSON.stringify(payload) });
        showToast('Đã cập nhật hồ sơ người hiến vào SQLite!', 'ok');
      }
      state.donorCrud.dirty = false;
      await refreshAdminBootstrap();
      renderDonorRows();
      fillDonorForm();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });
});

// ==================== 5. HOSPITALS CATALOG CRUD ====================

registerView('hospitals', async () => {
  if (state.role !== 'admin') return navigate('login');
  if (!state.bootstrap) await refreshAdminBootstrap();

  const content = `
    <div class="split-2">
      <div class="card">
        <div class="card-title"><span>🏥 Danh mục Bệnh viện theo Tỉnh/Thành</span></div>
        <div class="filter-bar">
          <select id="hospProvFilter" style="flex:1;">
            <option value="ALL">Tất cả Tỉnh/Thành (${state.provinces.length})</option>
            ${state.provinces.map((p) => `<option value="${esc(p)}" ${state.hospCrud.province === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
          </select>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Mã</th><th>Tên Bệnh viện</th><th>Tỉnh/Thành</th></tr></thead>
            <tbody id="hospCrudRows"></tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span id="hospFormHeading">🏥 Thông tin Bệnh viện</span>
          <span id="hospDirtyBadge" class="badge badge-orange hidden">Chưa lưu vào hệ thống</span>
        </div>
        <form id="hospCrudForm">
          <div class="form-grid">
            <div class="field" id="hospIdWrap">
              <label>ID Bệnh viện</label>
              <input id="hfId" readonly />
            </div>
            <div class="field">
              <label>Mã bệnh viện</label>
              <input id="hfCode" placeholder="VD: BV-NA" />
            </div>
            <div class="field col-span-2">
              <label>Tên Bệnh viện (*)</label>
              <input id="hfName" required />
            </div>
            <div class="field">
              <label>Tỉnh / Thành phố (*)</label>
              <input id="hfProvince" required placeholder="VD: Nghệ An" />
            </div>
            <div class="field">
              <label>Quận / Huyện</label>
              <input id="hfDistrict" />
            </div>
            <div class="field col-span-2">
              <label>Địa chỉ</label>
              <input id="hfAddress" />
            </div>
            <div class="field">
              <label>Vĩ độ (Lat) (*)</label>
              <input id="hfLat" type="number" step="any" required />
            </div>
            <div class="field">
              <label>Kinh độ (Lng) (*)</label>
              <input id="hfLng" type="number" step="any" required />
            </div>
            <div class="field col-span-2">
              <label>Hotline</label>
              <input id="hfHotline" />
            </div>
          </div>
          <div class="action-row">
            <button type="button" id="btnHospNew" class="btn btn-blue">+ Thêm mới</button>
            <button type="submit" id="btnHospSave" class="btn btn-green">✓ Lưu Bệnh viện</button>
            <button type="button" id="btnGoHospDispatch" class="btn btn-accent">🚑 Điều phối từ BV này</button>
          </div>
        </form>
      </div>
    </div>
  `;

  renderShell({
    title: 'Danh mục Bệnh viện & Điểm Tiếp nhận Máu',
    sub: 'Quản lý mạng lưới 22+ bệnh viện trên nhiều Tỉnh/Thành phố'
  }, content);

  if (!state.hospCrud.isNew && !state.hospCrud.selectedId && state.hospitals.length > 0) {
    state.hospCrud.selectedId = state.hospitals[0].id;
  }

  function renderHospRows() {
    const prov = state.hospCrud.province;
    const list = state.hospitals.filter((h) => prov === 'ALL' || h.province === prov);
    const tbody = document.getElementById('hospCrudRows');
    tbody.innerHTML = list.map((h) => `
      <tr data-id="${h.id}" class="${!state.hospCrud.isNew && h.id === state.hospCrud.selectedId ? 'selected' : ''}">
        <td><b>${esc(h.code)}</b></td>
        <td><b>${esc(h.name)}</b><br/><span class="subpage-sub">${esc(h.district)}</span></td>
        <td><span class="badge badge-blue">${esc(h.province)}</span></td>
      </tr>
    `).join('');
    tbody.querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        state.hospCrud.isNew = false;
        state.hospCrud.dirty = false;
        state.hospCrud.selectedId = Number(tr.dataset.id);
        renderHospRows();
        fillHospForm();
      });
    });
  }

  function fillHospForm() {
    const badge = document.getElementById('hospDirtyBadge');
    const idWrap = document.getElementById('hospIdWrap');
    if (state.hospCrud.isNew) {
      badge.classList.remove('hidden');
      idWrap.style.display = 'none';
      ['hfId', 'hfCode', 'hfName', 'hfProvince', 'hfDistrict', 'hfAddress', 'hfLat', 'hfLng', 'hfHotline'].forEach((id) => {
        document.getElementById(id).value = '';
      });
      return;
    }
    badge.classList.add('hidden');
    idWrap.style.display = 'flex';
    const h = state.hospitals.find((x) => x.id === state.hospCrud.selectedId);
    if (!h) return;
    document.getElementById('hfId').value = `#${h.id}`;
    document.getElementById('hfCode').value = h.code;
    document.getElementById('hfName').value = h.name;
    document.getElementById('hfProvince').value = h.province;
    document.getElementById('hfDistrict').value = h.district;
    document.getElementById('hfAddress').value = h.address;
    document.getElementById('hfLat').value = h.lat;
    document.getElementById('hfLng').value = h.lng;
    document.getElementById('hfHotline').value = h.hotline;
  }

  renderHospRows();
  fillHospForm();

  document.getElementById('hospProvFilter').addEventListener('change', (e) => {
    state.hospCrud.province = e.target.value;
    renderHospRows();
  });

  document.getElementById('btnHospNew').addEventListener('click', () => {
    state.hospCrud.isNew = true;
    state.hospCrud.dirty = true;
    state.hospCrud.selectedId = null;
    renderHospRows();
    fillHospForm();
  });

  document.getElementById('btnGoHospDispatch').addEventListener('click', () => {
    const h = state.hospitals.find((x) => x.id === state.hospCrud.selectedId);
    if (h) {
      state.selectedProvince = h.province;
      state.selectedHospitalId = h.id;
      state.detailProvince = h.province;
      state.detailHospitalId = String(h.id);
    }
    navigate('dispatch');
  });

  document.getElementById('hospCrudForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.hospCrud.isNew) {
      showToast('Hãy bấm "+ Thêm mới" để thêm bệnh viện mới vào hệ thống.', 'ok');
      return;
    }
    try {
      const res = await api('/api/hospitals', {
        method: 'POST',
        body: JSON.stringify({
          code: document.getElementById('hfCode').value.trim(),
          name: document.getElementById('hfName').value.trim(),
          province: document.getElementById('hfProvince').value.trim(),
          district: document.getElementById('hfDistrict').value.trim(),
          address: document.getElementById('hfAddress').value.trim(),
          lat: Number(document.getElementById('hfLat').value),
          lng: Number(document.getElementById('hfLng').value),
          hotline: document.getElementById('hfHotline').value.trim()
        })
      });
      state.hospCrud.isNew = false;
      state.hospCrud.dirty = false;
      state.hospCrud.selectedId = res.hospital.id;
      await refreshAdminBootstrap();
      showToast(`Đã lưu bệnh viện ${res.hospital.name}!`, 'ok');
      navigate('hospitals');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });
});

// ==================== 6. ANALYTICS & PRINTABLE A4 REPORT ====================

registerView('analytics', async () => {
  if (state.role !== 'admin') return navigate('login');
  await refreshAdminBootstrap();
  const data = state.analytics;
  const k = data.kpis;
  const maxBlood = Math.max(1, ...Object.values(data.byBloodType).map((v) => v.total));
  const maxDist = Math.max(1, ...Object.values(data.byDistrict).map((v) => v.total));

  const content = `
    <div class="kpi-row kpi-row-4">
      <div class="kpi-card"><div class="kpi-label">Tổng Người hiến</div><div class="kpi-val">${k.totalDonors}</div><div class="kpi-sub">Push: ${k.pushReadyDonors}</div></div>
      <div class="kpi-card" style="border-left-color:var(--green);"><div class="kpi-label">Sẵn sàng ≥ 84 ngày</div><div class="kpi-val" style="color:var(--green);">${k.eligibleDonors} (${k.eligibilityRatePct}%)</div><div class="kpi-sub">Hồi phục: ${k.cooldownDonors}</div></div>
      <div class="kpi-card" style="border-left-color:var(--red);"><div class="kpi-label">Ca Khẩn cấp</div><div class="kpi-val" style="color:var(--red);">${k.totalAlerts}</div><div class="kpi-sub">Đang mở: ${k.activeAlerts} • Xong: ${k.fulfilledAlerts}</div></div>
      <div class="kpi-card" style="border-left-color:var(--primary2);"><div class="kpi-label">Tỷ lệ Chấp nhận</div><div class="kpi-val" style="color:var(--primary2);">${k.responseAcceptRatePct}%</div><div class="kpi-sub">ETA TB: ${k.avgEtaMinutes ?? '—'} phút</div></div>
    </div>

    <div class="menu-grid-2">
      <div class="card">
        <div class="card-title"><span>🩸 Phân bố Nhóm máu &amp; Chu kỳ 84 ngày</span></div>
        ${Object.entries(data.byBloodType).map(([bt, s]) => `
          <div class="chart-row">
            <strong>${esc(bt)}</strong>
            <div class="bar-track">
              <div class="bar-seg-eligible" style="width:${(s.eligible / maxBlood) * 100}%"></div>
              <div class="bar-seg-cooldown" style="width:${(s.cooldown / maxBlood) * 100}%"></div>
              <div class="bar-seg-off" style="width:${(s.unavailable / maxBlood) * 100}%"></div>
            </div>
            <span style="text-align:right;">${s.eligible}/${s.total} ĐK</span>
          </div>`).join('')}
      </div>

      <div class="card">
        <div class="card-title"><span>📍 Mật độ Theo khu vực &amp; Nhật ký Hiến máu</span></div>
        ${Object.entries(data.byDistrict).sort((a, b) => b[1].total - a[1].total).slice(0, 6).map(([dist, s]) => `
          <div class="chart-row" style="grid-template-columns:130px 1fr 56px;">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(dist)}</span>
            <div class="bar-track"><div class="bar-seg-eligible" style="width:${(s.total / maxDist) * 100}%;background:var(--primary2);"></div></div>
            <span style="text-align:right;">${s.eligible}/${s.total}</span>
          </div>`).join('')}
        <div style="margin-top:12px;border-top:1px solid var(--border);padding-top:8px;">
          <b>Lịch sử Hiến máu Gần nhất:</b>
          ${data.recentDonations.slice(0, 4).map((l) => `<div class="subpage-sub" style="padding:3px 0;">• <b>${esc(l.full_name)}</b> (${esc(l.blood_type)}) → ${esc(l.hospital_name)} (${esc(l.donated_at)})</div>`).join('') || '<div class="subpage-sub">Chưa có.</div>'}
        </div>
      </div>
    </div>
  `;

  renderShell({
    title: 'Phân tích BI & Xuất Báo cáo MIS',
    sub: 'Thống kê nguồn máu cộng đồng và xuất báo cáo chuẩn A4 / Excel CSV',
    actionsHtml: `
      <button id="btnCsvDonors" class="btn btn-outline btn-sm">⬇️ CSV Người hiến</button>
      <button id="btnCsvAlerts" class="btn btn-outline btn-sm">⬇️ CSV Cảnh báo</button>
      <button id="btnBackupJson" class="btn btn-blue btn-sm">💾 Sao lưu JSON</button>
      <label class="btn btn-green btn-sm" style="cursor:pointer;">
        ♻️ Khôi phục JSON
        <input id="inpRestoreJson" type="file" accept=".json" style="display:none;" />
      </label>
      <button id="btnPrintReport" class="btn btn-accent btn-sm">🖨️ In Báo cáo A4</button>
    `
  }, content);

  document.getElementById('btnCsvDonors').addEventListener('click', () => {
    window.open(`/api/export/donors.csv?token=${encodeURIComponent(state.token)}`, '_blank');
  });
  document.getElementById('btnCsvAlerts').addEventListener('click', () => {
    window.open(`/api/export/alerts.csv?token=${encodeURIComponent(state.token)}`, '_blank');
  });
  document.getElementById('btnBackupJson').addEventListener('click', () => {
    window.open(`/api/admin/backup?token=${encodeURIComponent(state.token)}`, '_blank');
  });
  document.getElementById('inpRestoreJson').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const snapshot = JSON.parse(text);
      await api('/api/admin/restore', { method: 'POST', body: JSON.stringify(snapshot) });
      await refreshAdminBootstrap();
      showToast('Đã khôi phục toàn bộ dữ liệu từ file sao lưu JSON!', 'ok');
      navigate('analytics');
    } catch (err) {
      showToast(`Lỗi khôi phục: ${err.message}`, 'err');
    }
  });
  document.getElementById('btnPrintReport').addEventListener('click', printMisReport);
});

function printMisReport() {
  if (!state.analytics) return;
  const k = state.analytics.kpis;
  const printArea = document.getElementById('printArea');
  printArea.classList.remove('hidden');
  printArea.innerHTML = `
    <div style="font-family:'Segoe UI',sans-serif;color:#1E2832;">
      <h2 style="color:#1F4E79;border-bottom:3px solid #F28C28;padding-bottom:6px;">BÁO CÁO TỔNG HỢP NGUỒN MÁU &amp; ĐIỀU PHỐI BLOODBRIDGE MIS</h2>
      <p>Ngày xuất: ${new Date().toLocaleString('vi-VN')} • Người lập: ${esc(state.admin?.full_name || 'QTV')}</p>
      <table border="1" cellspacing="0" cellpadding="6" style="width:100%;border-collapse:collapse;margin-bottom:14px;">
        <tr><th>Tổng người hiến</th><th>Sẵn sàng (≥ 84d)</th><th>Đang hồi phục</th><th>Tổng ca khẩn</th><th>Tỷ lệ chấp nhận</th></tr>
        <tr><td>${k.totalDonors}</td><td>${k.eligibleDonors} (${k.eligibilityRatePct}%)</td><td>${k.cooldownDonors}</td><td>${k.totalAlerts}</td><td>${k.responseAcceptRatePct}%</td></tr>
      </table>
      <h3>Phân bố theo Nhóm máu</h3>
      <table border="1" cellspacing="0" cellpadding="6" style="width:100%;border-collapse:collapse;">
        <tr><th>Nhóm máu</th><th>Tổng hồ sơ</th><th>Đủ điều kiện (≥ 84d)</th><th>Đang hồi phục</th><th>Tạm nghỉ</th></tr>
        ${Object.entries(state.analytics.byBloodType).map(([bt, s]) => `<tr><td>${esc(bt)}</td><td>${s.total}</td><td>${s.eligible}</td><td>${s.cooldown}</td><td>${s.unavailable}</td></tr>`).join('')}
      </table>
    </div>
  `;
  window.print();
}

function printCurrentDispatch() {
  const data = state.lastViewedAlert;
  if (!data) {
    showToast('Hãy chọn một ca khẩn cấp đã phát để in phiếu điều phối.', 'err');
    return;
  }
  const { alert, dispatches } = data;
  const printArea = document.getElementById('printArea');
  printArea.classList.remove('hidden');
  printArea.innerHTML = `
    <div style="font-family:'Segoe UI',sans-serif;color:#1E2832;">
      <h2 style="color:#1F4E79;border-bottom:3px solid #F28C28;padding-bottom:6px;">PHIẾU ĐIỀU PHỐI MÁU KHẨN CẤP #${alert.id}</h2>
      <p><b>Bệnh viện:</b> ${esc(alert.hospital_name)} (${esc(alert.hospital_province || '')})<br/>
      <b>Nhóm máu cần:</b> ${esc(alert.blood_type)} • <b>Số đơn vị:</b> ${alert.units_needed} • <b>Bán kính lọc:</b> ${alert.radius_km} km<br/>
      <b>Phễu lọc DSS:</b> ${alert.total_checked} hồ sơ → ${alert.blood_matched_count} khớp nhóm → ${alert.eligible_count} đủ 84d → ${alert.radius_matched_count} trong bán kính</p>
      <table border="1" cellspacing="0" cellpadding="6" style="width:100%;border-collapse:collapse;">
        <tr><th>Họ tên Người hiến</th><th>SĐT</th><th>Nhóm máu</th><th>Khoảng cách</th><th>Trạng thái phản hồi</th></tr>
        ${dispatches.map((dp) => `<tr><td>${esc(dp.full_name)}</td><td>${esc(dp.phone)}</td><td>${esc(dp.blood_type)}</td><td>${dp.distance_km} km</td><td>${esc(dp.response_status)}</td></tr>`).join('')}
      </table>
    </div>
  `;
  window.print();
}

// ==================== 7. DONOR MOBILE / PORTRAIT + DESKTOP VIEWS ====================

async function loadPublicHospitals() {
  const res = await api('/api/hospitals');
  state.hospitals = res.hospitals || [];
  state.provinces = res.provinces || [];
  state.vapidPublicKey = res.vapidPublicKey;
}

async function refreshDonorData() {
  if (state.role !== 'donor') return;
  const me = await api('/api/auth/me');
  state.donor = me.donor;
  state.vapidPublicKey = me.vapidPublicKey;
  if (state.hospitals.length === 0) await loadPublicHospitals();
}

function renderDonorBottomNav(activeSub, badgeCount) {
  return `
    <nav class="donor-bottom-nav">
      <button class="donor-bottom-btn ${activeSub === 'home' ? 'active' : ''}" data-dsub="home"><span>🏠</span><span>Trang chủ</span></button>
      <button class="donor-bottom-btn ${activeSub === 'alerts' ? 'active' : ''}" data-dsub="alerts">
        <span class="donor-nav-badge ${badgeCount > 0 ? 'show' : ''}">${badgeCount}</span>
        <span>🚨</span><span>Khẩn cấp</span>
      </button>
      <button class="donor-bottom-btn ${activeSub === 'hospitals' ? 'active' : ''}" data-dsub="hospitals"><span>🏥</span><span>Bệnh viện</span></button>
      <button class="donor-bottom-btn ${activeSub === 'profile' ? 'active' : ''}" data-dsub="profile"><span>👤</span><span>Hồ sơ</span></button>
    </nav>
  `;
}

function bindDonorBottomNav() {
  document.querySelectorAll('[data-dsub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = btn.dataset.dsub;
      if (s === 'home') navigate('donor_home');
      else if (s === 'alerts') navigate('donor_alerts');
      else if (s === 'hospitals') navigate('donor_hospitals');
      else if (s === 'profile') navigate('donor_profile');
    });
  });
}

registerView('donor_home', async () => {
  if (state.role !== 'donor') return navigate('login');
  await refreshDonorData();
  const inboxRes = await api(`/api/donors/${state.donor.id}/inbox`);
  const matchedActive = (inboxRes.inbox || []).filter((i) => i.dispatch && i.alert.status === 'ACTIVE').length;
  const d = state.donor;
  const elig = d.eligibility;

  const content = `
    <div class="hero-banner" style="margin-bottom:14px;">
      <div>
        <h2>Xin chào, ${esc(d.full_name)}!</h2>
        <p>Nhóm máu <b>${esc(d.blood_type)}</b> • ${elig.eligible ? '✅ Đủ điều kiện hiến máu' : `⏳ Còn ${elig.daysRemaining} ngày hồi phục (84d)`}</p>
        <div class="cooldown-track"><div class="cooldown-fill ${elig.eligible ? '' : 'waiting'}" style="width:${elig.progressPct}%;"></div></div>
        <div style="font-size:11.5px;color:#dbeaf7;">Chu kỳ 84 ngày: ${elig.daysSinceLast ?? 'Chưa hiến'} / 84 ngày</div>
      </div>
      <div class="hero-actions">
        <button id="btnToggleAvail" class="btn ${d.is_available ? 'btn-green' : 'btn-gray'} btn-sm">${d.is_available ? '🟢 Đang Sẵn sàng' : '⚪ Đang Tạm nghỉ'}</button>
      </div>
    </div>

    <div class="card" style="margin-bottom:12px;">
      <div class="card-title">
        <span>📡 Định vị GPS Tự động (30s) &amp; Thông báo</span>
        <span id="gpsLiveBadge" class="badge ${d.lat != null ? 'badge-green' : 'badge-orange'}">${d.lat != null ? '🔄 Tự động mỗi 30s' : 'Đang dò GPS...'}</span>
      </div>
      <div id="gpsLiveAddress" style="font-size:13px;font-weight:700;color:var(--primary);margin-bottom:4px;">
        📍 ${esc(d.address_note || d.district || 'Chưa xác định địa chỉ')}
      </div>
      <div id="gpsLiveDisplay" class="subpage-sub" style="margin-bottom:10px;">
        Tọa độ: <b>${d.lat != null ? `${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}` : 'Đang lấy tọa độ...'}</b>${state.lastGpsSyncAt ? ` • Đồng bộ lúc ${state.lastGpsSyncAt}` : ''}
      </div>
      <button id="btnDonorGps" class="btn btn-blue btn-lg btn-block" style="margin-bottom:10px;">🔄 Đồng bộ GPS &amp; Địa chỉ ngay</button>
      <div class="form-grid">
        <button id="btnDonorPush" class="btn btn-green">🔔 Bật Thông báo</button>
        <button id="btnDonorTestPush" class="btn btn-outline">🧪 Gửi tin thử</button>
      </div>
    </div>

    ${!elig.eligible ? `
      <div class="login-hint" style="margin-bottom:12px;border-left:4px solid var(--accent);">
        <b>Lưu ý chu kỳ 84 ngày:</b> Tài khoản đang ở ngày <b>${elig.daysSinceLast ?? 0}/84</b> nên hệ thống tạm không gửi ca khẩn cấp. Nếu muốn thử nhận thông báo ngay, hãy vào mục <b>👤 Hồ sơ</b> đổi Ngày hiến gần nhất sang hơn 3 tháng trước (hoặc để trống).
      </div>` : ''}

    ${matchedActive > 0 ? `<button id="btnQuickViewAlerts" class="btn btn-red btn-lg btn-block">🚨 Bạn có ${matchedActive} Tín hiệu Khẩn cấp đang chờ → Xem ngay</button>` : ''}
    ${renderDonorBottomNav('home', matchedActive)}
  `;

  renderShell({ title: 'Cổng Người Hiến Máu', showBack: false, isMobileDonor: true }, content);
  bindDonorBottomNav();

  document.getElementById('btnToggleAvail').addEventListener('click', async () => {
    await api(`/api/donors/${d.id}`, { method: 'PATCH', body: JSON.stringify({ is_available: !d.is_available }) });
    navigate('donor_home');
  });
  document.getElementById('btnDonorGps').addEventListener('click', handleUpdateDonorGps);
  document.getElementById('btnDonorPush').addEventListener('click', handleEnablePush);
  document.getElementById('btnDonorTestPush').addEventListener('click', handleTestPush);
  document.getElementById('btnQuickViewAlerts')?.addEventListener('click', () => navigate('donor_alerts'));
});

registerView('donor_alerts', async () => {
  if (state.role !== 'donor') return navigate('login');
  await refreshDonorData();
  const data = await api(`/api/donors/${state.donor.id}/inbox`);
  const inbox = data.inbox || [];
  const matchedActive = inbox.filter((i) => i.dispatch && i.alert.status === 'ACTIVE').length;

  const cardsHtml = inbox.length === 0
    ? '<div class="card"><p class="subpage-sub">Hiện chưa có tín hiệu cầu cứu nào quanh khu vực của bạn.</p></div>'
    : inbox.map(({ alert, dispatch, distance_km }) => {
        const isMatched = Boolean(dispatch);
        const isActive = alert.status === 'ACTIVE';
        const gmap = `https://www.google.com/maps/dir/?api=1&destination=${alert.hospital_lat},${alert.hospital_lng}`;
        const st = dispatch?.response_status || 'PENDING';
        return `
          <div class="alert-card ${isActive ? '' : 'fulfilled'}">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:6px;flex-wrap:wrap;">
              <span class="badge ${isActive ? 'badge-red' : 'badge-green'}">${isActive ? alert.urgency : 'ĐÃ ĐỦ MÁU'}</span>
              <span class="badge badge-blue">📍 Cách ${distance_km ?? '?'} km</span>
            </div>
            <div style="font-size:15px;font-weight:800;color:var(--primary);">Cần nhóm ${esc(alert.blood_type)} • ${esc(alert.hospital_name)}</div>
            <div class="subpage-sub" style="margin-bottom:8px;">${esc(alert.hospital_address)}</div>
            ${isMatched ? `<div style="margin-bottom:8px;">${formatDispatchResponseBadge(dispatch)}</div>` : ''}
            ${isMatched && isActive && st !== 'COMPLETED' ? `
              <input class="dp-note-input" id="dpNote_${dispatch.id}" type="text" value="${esc(dispatch.donor_note || '')}" placeholder="Lời nhắn tới bệnh viện (VD: Đang tới, cần hỗ trợ...)" style="width:100%;margin-bottom:8px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px;" />
              ${st === 'PENDING' ? `
                <div class="form-grid" style="margin-bottom:6px;">
                  <button class="btn btn-green btn-respond-dp" data-id="${dispatch.id}" data-status="ACCEPTED" data-eta="15">✅ Sẵn sàng (15p)</button>
                  <button class="btn btn-blue btn-respond-dp" data-id="${dispatch.id}" data-status="ACCEPTED" data-eta="30">⏰ Tới trong 30p</button>
                </div>
                <div class="form-grid">
                  <button class="btn btn-outline btn-respond-dp" data-id="${dispatch.id}" data-status="DECLINED">⏸️ Chưa thể lúc này</button>
                  <a href="${gmap}" target="_blank" rel="noopener" class="btn btn-outline">🗺️ Chỉ đường</a>
                </div>` : st === 'ACCEPTED' ? `
                <div class="form-grid" style="margin-bottom:6px;">
                  <button class="btn btn-blue btn-respond-dp" data-id="${dispatch.id}" data-status="ARRIVED" data-eta="0">🏥 Đã tới bệnh viện</button>
                  <button class="btn btn-outline btn-respond-dp" data-id="${dispatch.id}" data-status="DECLINED">⏸️ Báo tạm hoãn</button>
                </div>
                <a href="${gmap}" target="_blank" rel="noopener" class="btn btn-outline btn-block">🗺️ Mở Google Maps</a>` : st === 'ARRIVED' ? `
                <div class="form-grid">
                  <button class="btn btn-outline btn-respond-dp" data-id="${dispatch.id}" data-status="ARRIVED" data-eta="0">💬 Cập nhật lời nhắn</button>
                  <a href="${gmap}" target="_blank" rel="noopener" class="btn btn-outline">🗺️ Chỉ đường</a>
                </div>` : `
                <div class="form-grid">
                  <button class="btn btn-green btn-respond-dp" data-id="${dispatch.id}" data-status="ACCEPTED" data-eta="15">↩️ Nhận hỗ trợ lại</button>
                  <a href="${gmap}" target="_blank" rel="noopener" class="btn btn-outline">🗺️ Chỉ đường</a>
                </div>`}
            ` : `<a href="${gmap}" target="_blank" rel="noopener" class="btn btn-outline btn-block">🗺️ Mở Google Maps</a>`}
          </div>`;
      }).join('');

  renderShell({ title: 'Tín hiệu Khẩn cấp', sub: 'Danh sách ca cần máu phù hợp với bạn', isMobileDonor: true }, `${cardsHtml}${renderDonorBottomNav('alerts', matchedActive)}`);
  bindDonorBottomNav();

  document.querySelectorAll('.btn-respond-dp').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const status = btn.dataset.status;
      const eta = btn.dataset.eta !== undefined ? Number(btn.dataset.eta) : null;
      const note = document.getElementById(`dpNote_${id}`)?.value || '';
      await api(`/api/dispatches/${id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ response_status: status, eta_minutes: eta, donor_note: note })
      });
      const msgMap = {
        ACCEPTED: '✅ Đã báo cho bệnh viện biết bạn đang tới hỗ trợ!',
        ARRIVED: '🏥 Đã gửi xác nhận bạn đã tới bệnh viện!',
        DECLINED: '⏸️ Đã cập nhật trạng thái tạm hoãn lên hệ thống.'
      };
      showToast(msgMap[status] || 'Đã cập nhật phản hồi lên hệ thống!', 'ok');
      navigate('donor_alerts');
    });
  });
});

registerView('donor_hospitals', async () => {
  if (state.role !== 'donor') return navigate('login');
  await refreshDonorData();
  const inboxRes = await api(`/api/donors/${state.donor.id}/inbox`);
  const matchedActive = (inboxRes.inbox || []).filter((i) => i.dispatch && i.alert.status === 'ACTIVE').length;

  const content = `
    <div class="field" style="margin-bottom:10px;">
      <select id="donorHospProv">
        <option value="">Tất cả Tỉnh/Thành phố (gần nhất)</option>
        ${state.provinces.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}
      </select>
    </div>
    <div id="donorHospCards"></div>
    ${renderDonorBottomNav('hospitals', matchedActive)}
  `;

  renderShell({ title: 'Bệnh viện Tiếp nhận gần bạn', sub: 'Tra cứu và chỉ đường tới điểm hiến máu', isMobileDonor: true }, content);
  bindDonorBottomNav();

  function renderCards() {
    const prov = document.getElementById('donorHospProv').value;
    const list = state.hospitals
      .filter((h) => !prov || h.province === prov)
      .map((h) => ({ ...h, dist: haversineKm(state.donor.lat, state.donor.lng, h.lat, h.lng) }))
      .sort((a, b) => (a.dist ?? 999) - (b.dist ?? 999));

    document.getElementById('donorHospCards').innerHTML = list.map((h) => `
      <div class="hospital-mobile-card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:4px;">
          <b>${esc(h.name)}</b>
          <span class="badge badge-blue">${h.dist != null ? `${h.dist} km` : 'Chưa có GPS'}</span>
        </div>
        <div class="subpage-sub" style="margin-bottom:8px;">${esc(h.province)} • ${esc(h.address)}</div>
        <div class="form-grid">
          <a href="tel:${esc(h.hotline.replace(/\s+/g, ''))}" class="btn btn-outline btn-sm">📞 ${esc(h.hotline)}</a>
          <a href="https://www.google.com/maps/dir/?api=1&destination=${h.lat},${h.lng}" target="_blank" rel="noopener" class="btn btn-blue btn-sm">🗺️ Chỉ đường</a>
        </div>
      </div>
    `).join('');
  }

  renderCards();
  document.getElementById('donorHospProv').addEventListener('change', renderCards);
});

registerView('donor_profile', async () => {
  if (state.role !== 'donor') return navigate('login');
  await refreshDonorData();
  const d = state.donor;
  const content = `
    <div class="card" style="margin-bottom:12px;">
      <div class="card-title"><span>👤 Cập nhật Hồ sơ Cá nhân</span></div>
      <form id="profForm">
        <div class="form-grid">
          <div class="field col-span-2"><label>Họ và tên (*)</label><input id="pfName" value="${esc(d.full_name)}" required /></div>
          <div class="field"><label>Nhóm máu</label><select id="pfBlood">${['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'].map((bt) => `<option value="${bt}" ${d.blood_type === bt ? 'selected' : ''}>${bt}</option>`).join('')}</select></div>
          <div class="field"><label>Ngày hiến gần nhất</label><input id="pfDate" type="date" value="${esc(d.last_donation_date || '')}" /></div>
          <div class="field col-span-2"><label>Khu vực</label><input id="pfDist" value="${esc(d.district)}" /></div>
        </div>
        <button type="submit" class="btn btn-green btn-block" style="margin-top:12px;">✓ Lưu thay đổi</button>
      </form>
    </div>
    <button id="btnProfLogout" class="btn btn-red btn-block">🚪 Đăng xuất tài khoản</button>
    ${renderDonorBottomNav('profile', 0)}
  `;

  renderShell({ title: 'Hồ sơ Cá nhân', isMobileDonor: true }, content);
  bindDonorBottomNav();

  document.getElementById('profForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api(`/api/donors/${d.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        full_name: document.getElementById('pfName').value,
        blood_type: document.getElementById('pfBlood').value,
        last_donation_date: document.getElementById('pfDate').value || null,
        district: document.getElementById('pfDist').value
      })
    });
    showToast('Đã cập nhật hồ sơ!', 'ok');
    navigate('donor_home');
  });
  document.getElementById('btnProfLogout').addEventListener('click', () => doLogout(true));
});

registerView('guest_hospitals', async () => {
  if (state.hospitals.length === 0) await loadPublicHospitals();
  const content = `
    <div class="hero-banner">
      <div>
        <h2>Tra cứu Điểm tiếp nhận Hiến máu BloodBridge</h2>
        <p>Mạng lưới ${state.hospitals.length} Bệnh viện trên ${state.provinces.length} Tỉnh/Thành phố sẵn sàng tiếp nhận máu khẩn cấp.</p>
      </div>
      <div class="hero-actions">
        <button class="btn btn-green" id="btnGuestReg">📝 Đăng ký Hiến máu</button>
        <button class="btn btn-accent" id="btnGuestLogin">🔐 Đăng nhập</button>
      </div>
    </div>
    <div class="card">
      <div class="card-title"><span>🏥 Danh sách Bệnh viện theo Vùng/Tỉnh</span></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Tỉnh/Thành</th><th>Bệnh viện</th><th>Địa chỉ</th><th>Hotline</th></tr></thead>
          <tbody>
            ${state.hospitals.map((h) => `<tr><td><span class="badge badge-blue">${esc(h.province)}</span></td><td><b>${esc(h.name)}</b></td><td>${esc(h.address)}</td><td>${esc(h.hotline)}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
  renderShell({ title: 'Tra cứu Vãng lai', sub: 'Chế độ chỉ đọc — Đăng nhập để định vị và nhận cảnh báo' }, content);
  document.getElementById('btnGuestReg').addEventListener('click', openDonorRegisterModal);
  document.getElementById('btnGuestLogin').addEventListener('click', () => doLogout(false));
});

registerView('help', async () => {
  const content = `
    <div class="menu-grid-2">
      <div class="card">
        <div class="card-title"><span>📐 Kiến trúc Hệ thống Thông tin Quản lý (MIS)</span></div>
        <ul style="padding-left:18px;line-height:1.7;">
          <li><b>CSDL Quan hệ SQLite (7 bảng):</b> <code>hospitals</code>, <code>donors</code>, <code>admins</code>, <code>push_subscriptions</code>, <code>alerts</code>, <code>alert_dispatches</code>, <code>donation_logs</code>.</li>
          <li><b>Công thức Haversine:</b> Tính khoảng cách thực tế theo bán kính 1–20 km.</li>
          <li><b>Quy tắc 84 ngày:</b> Tự động lọc người hiến đủ chu kỳ 12 tuần và khóa tự động ngay sau khi hoàn thành ca hiến.</li>
        </ul>
      </div>
      <div class="card">
        <div class="card-title"><span>📱 Hướng dẫn Kết nối Điện thoại &amp; Windows</span></div>
        <ul style="padding-left:18px;line-height:1.7;">
          <li><b>Người hiến (Điện thoại):</b> Đăng ký tài khoản → Cập nhật GPS → Bật Thông báo Đẩy.</li>
          <li><b>QTV Bệnh viện (Windows):</b> Chọn Vùng/Tỉnh → Chọn Bệnh viện → Kiểm tra Phễu lọc DSS → Phát tín hiệu khẩn cấp.</li>
        </ul>
      </div>
    </div>
  `;
  renderShell({ title: 'Trợ giúp & Tài liệu Hệ thống', sub: 'BloodBridge MIS v1.0' }, content);
});

// ==================== 8. GPS, PUSH, QR MODAL & SSE ====================

function requestBrowserGps() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Thiết bị không hỗ trợ GPS'));
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      () => reject(new Error('Không thể lấy tín hiệu GPS (vui lòng cấp quyền Vị trí).')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  });
}

async function syncDonorGps(manual = false) {
  if (state.role !== 'donor' || !state.donor || state.gpsSyncing) return;
  state.gpsSyncing = true;
  try {
    const c = await requestBrowserGps();
    const movedEnough =
      !state.lastGeocodedCoords ||
      Math.abs(c.lat - state.lastGeocodedCoords.lat) > 0.0008 ||
      Math.abs(c.lng - state.lastGeocodedCoords.lng) > 0.0008;

    let district = state.donor.district;
    let addressNote = state.donor.address_note;

    if (movedEnough || !district || district.startsWith('GPS')) {
      const geo = await api(`/api/geocode/reverse?lat=${c.lat}&lng=${c.lng}`);
      district = geo.district;
      addressNote = geo.address_note;
      state.lastGeocodedCoords = { lat: c.lat, lng: c.lng };
    }

    const res = await api(`/api/donors/${state.donor.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        lat: c.lat,
        lng: c.lng,
        district,
        address_note: addressNote
      })
    });

    state.donor = res.donor;
    state.gpsLastError = null;
    state.lastGpsSyncAt = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    updateDonorGpsWidgets();

    if (manual) {
      showToast(`Đã đồng bộ GPS & địa chỉ: ${district}`, 'ok');
    }
  } catch (err) {
    state.gpsLastError = err.message;
    updateDonorGpsWidgets();
    if (manual) showToast(err.message, 'err');
  } finally {
    state.gpsSyncing = false;
  }
}

function updateDonorGpsWidgets() {
  const badge = document.getElementById('gpsLiveBadge');
  const addrEl = document.getElementById('gpsLiveAddress');
  const dispEl = document.getElementById('gpsLiveDisplay');
  const d = state.donor;
  if (!d || !badge || !addrEl || !dispEl) return;

  if (state.gpsLastError && d.lat == null) {
    badge.className = 'badge badge-orange';
    badge.textContent = 'Cần cấp quyền GPS';
  } else {
    badge.className = 'badge badge-green';
    badge.textContent = '🔄 Tự động mỗi 30s';
  }

  addrEl.textContent = `📍 ${d.address_note || d.district || 'Đang xác định địa chỉ...'}`;
  dispEl.innerHTML = `Tọa độ: <b>${d.lat != null ? `${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}` : 'Đang lấy tọa độ...'}</b>${state.lastGpsSyncAt ? ` • Đồng bộ lúc ${state.lastGpsSyncAt}` : ''}`;
}

function getNativeNotifier() {
  return window.Capacitor?.Plugins?.LocalNotifications || null;
}

function getFcmPlugin() {
  return window.Capacitor?.Plugins?.PushNotifications || null;
}

let fcmListenersBound = false;
async function registerAndroidFcm(manual = false) {
  const fcm = getFcmPlugin();
  if (!fcm || state.role !== 'donor' || !state.donor) return false;

  try {
    const health = await api('/api/health');
    if (!health.fcmEnabled) {
      if (manual) {
        showToast('Server chưa bật FIREBASE_SERVICE_ACCOUNT_JSON nên tạm dùng thông báo khi mở app.', 'ok');
      }
      return false;
    }

    if (!fcmListenersBound) {
      fcmListenersBound = true;
      await fcm.deleteChannel({ id: 'bloodbridge_emergency' }).catch(() => {});
      await fcm.createChannel({
        id: 'bloodbridge_alert_v2',
        name: 'Cảnh báo Máu Khẩn cấp (Âm thanh)',
        description: 'Thông báo kêu gọi hỗ trợ hiến máu khẩn cấp có chuông báo',
        importance: 5,
        visibility: 1,
        sound: 'emergency_alert',
        vibration: true,
        lights: true,
        lightColor: '#C0392B'
      }).catch(() => {});

      fcm.addListener('registration', async (token) => {
        if (state.role !== 'donor' || !state.donor || !token?.value) return;
        await api('/api/push/fcm-register', {
          method: 'POST',
          body: JSON.stringify({
            donor_id: state.donor.id,
            fcm_token: token.value,
            device_label: 'Android APK (FCM)'
          })
        }).catch(() => {});
      });

      fcm.addListener('pushNotificationReceived', (notif) => {
        playAlertBeep();
        navigator.vibrate?.([250, 100, 250]);
        showToast(notif?.title || '🩸 Có lời kêu gọi hỗ trợ hiến máu mới!', 'err');
        if (state.view === 'donor_alerts') navigate('donor_alerts');
      });

      fcm.addListener('pushNotificationActionPerformed', () => {
        navigate('donor_alerts');
      });
    }

    let perm = await fcm.checkPermissions();
    if (perm.receive !== 'granted') {
      perm = await fcm.requestPermissions();
    }
    if (perm.receive === 'granted') {
      await fcm.register();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function markAlertNotified(alertId) {
  state.notifiedAlertIds.add(alertId);
  const arr = [...state.notifiedAlertIds].slice(-50);
  localStorage.setItem('bb_notified_alerts', JSON.stringify(arr));
}

let localChannelReady = false;
async function fireNativeNotification({ id, title, body, alertId = null }) {
  const ln = getNativeNotifier();
  if (!ln) return false;
  try {
    if (!localChannelReady && typeof ln.createChannel === 'function') {
      localChannelReady = true;
      await ln.createChannel({
        id: 'bloodbridge_alert_v2',
        name: 'Cảnh báo Máu Khẩn cấp (Âm thanh)',
        description: 'Thông báo kêu gọi hỗ trợ hiến máu khẩn cấp có chuông báo',
        importance: 5,
        visibility: 1,
        sound: 'emergency_alert.wav',
        vibration: true,
        lights: true,
        lightColor: '#C0392B'
      }).catch(() => {});
    }
    await ln.schedule({
      notifications: [
        {
          id: Number(id) || Math.floor((Date.now() % 900000) + 1000),
          title,
          body,
          channelId: 'bloodbridge_alert_v2',
          sound: 'emergency_alert.wav',
          smallIcon: 'ic_stat_bloodbridge',
          iconColor: '#C81E24',
          schedule: { at: new Date(Date.now() + 150) },
          extra: { alertId }
        }
      ]
    });
    return true;
  } catch {
    return false;
  }
}

async function checkDonorAlertsBackground() {
  if (state.role !== 'donor' || !state.donor) return;
  try {
    const data = await api(`/api/donors/${state.donor.id}/inbox`);
    const pendingMatches = (data.inbox || []).filter(
      (item) => item.dispatch && item.alert.status === 'ACTIVE' && item.dispatch.response_status === 'PENDING'
    );

    let newAlertTriggered = false;
    for (const item of pendingMatches) {
      if (!state.notifiedAlertIds.has(item.alert.id)) {
        markAlertNotified(item.alert.id);
        newAlertTriggered = true;
        await fireNativeNotification({
          id: item.alert.id,
          title: `🩸 Cần sự giúp đỡ khẩn — Nhóm ${item.alert.blood_type} (${item.distance_km ?? '?'} km)`,
          body: `Kính mong bạn hỗ trợ! ${item.alert.hospital_name} đang rất cần ${item.alert.units_needed} đơn vị máu ${item.alert.blood_type} để cứu giúp người bệnh. Nếu thuận tiện, xin mở ứng dụng phản hồi giúp nhé. Xin cảm ơn!`,
          alertId: item.alert.id
        });
        showToast(`🩸 Kính mong hỗ trợ nhóm ${item.alert.blood_type} tại ${item.alert.hospital_name}`, 'err');
      }
    }
    if (newAlertTriggered) {
      playAlertBeep();
      navigator.vibrate?.([250, 100, 250]);
    }
  } catch {
    // ignore transient poll errors
  }
}

function startDonorAutoGps() {
  stopDonorAutoGps();
  if (state.role !== 'donor') return;
  syncDonorGps(false);
  checkDonorAlertsBackground();

  const ln = getNativeNotifier();
  if (ln) {
    ln.requestPermissions().then((perm) => {
      if (perm?.display === 'granted') {
        state.nativePushEnabled = true;
        localStorage.setItem('bb_native_push', '1');
      }
    }).catch(() => {});
  }
  registerAndroidFcm(false);

  state.gpsTimerId = setInterval(() => {
    syncDonorGps(false);
  }, 30000);

  state.alertPollTimerId = setInterval(() => {
    checkDonorAlertsBackground();
  }, 10000);
}

function stopDonorAutoGps() {
  if (state.gpsTimerId) {
    clearInterval(state.gpsTimerId);
    state.gpsTimerId = null;
  }
  if (state.alertPollTimerId) {
    clearInterval(state.alertPollTimerId);
    state.alertPollTimerId = null;
  }
}

async function handleUpdateDonorGps() {
  await syncDonorGps(true);
}

async function handleEnablePush() {
  const fcm = getFcmPlugin();
  const ln = getNativeNotifier();
  if (fcm || ln) {
    try {
      const fcmOk = await registerAndroidFcm(true);
      if (ln) {
        const perm = await ln.requestPermissions();
        if (perm?.display === 'granted') {
          state.nativePushEnabled = true;
          localStorage.setItem('bb_native_push', '1');
        }
      }
      if (fcmOk) {
        showToast('✅ Đã bật Thông báo FCM (nhận tin ngay cả khi đóng app)!', 'ok');
      } else if (state.nativePushEnabled) {
        showToast('✅ Đã bật Thông báo Android thành công!', 'ok');
      } else {
        showToast('Bạn chưa cấp quyền Thông báo cho ứng dụng trong Cài đặt Android.', 'err');
      }
    } catch (err) {
      showToast(err.message, 'err');
    }
    return;
  }

  if (!window.isSecureContext) return showToast('Cần mở qua HTTPS (Render hoặc APK) để bật Push Notification.', 'err');
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return showToast('Trình duyệt hiện tại không hỗ trợ Web Push (hãy cài file APK hoặc mở bằng Chrome).', 'err');
  }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return showToast('Bạn chưa cấp quyền Thông báo.', 'err');
    const reg = state.swRegistration || (await navigator.serviceWorker.ready);
    const existingSub = await reg.pushManager.getSubscription();
    if (existingSub) {
      await existingSub.unsubscribe().catch(() => {});
    }
    if (!state.vapidPublicKey) {
      await loadPublicHospitals();
    }
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey)
    });
    await api('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({
        donor_id: state.donor.id,
        subscription: sub.toJSON(),
        device_label: navigator.userAgent.includes('Mobile') ? 'Điện thoại (Chrome PWA)' : 'Máy tính'
      })
    });
    showToast('✅ Đã kích hoạt Thông báo Đẩy thành công!', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
}

async function handleTestPush() {
  try {
    const res = await api('/api/push/test', { method: 'POST', body: JSON.stringify({ donor_id: state.donor.id }) });
    const firedNative = await fireNativeNotification({
      id: Date.now() % 900000,
      title: res.payload.title,
      body: res.payload.body
    });
    if (firedNative) {
      playAlertBeep();
      navigator.vibrate?.([200, 100, 200]);
      showToast('Đã gửi thông báo thử lên thanh trạng thái Android!', 'ok');
    } else if (res.pushResult.sent > 0) {
      showToast('✅ Đã gửi Web Push thành công tới trình duyệt/điện thoại!', 'ok');
    } else if (res.pushResult.errors && res.pushResult.errors.length > 0) {
      showToast(`Lỗi Web Push (${res.pushResult.errors[0]}) — hãy bấm "🔔 Bật Thông báo" lại một lần!`, 'err');
    } else {
      showToast('Chưa có thiết bị Web Push được đăng ký — hãy bấm "🔔 Bật Thông báo" trước!', 'err');
    }
  } catch (err) {
    showToast(err.message, 'err');
  }
}

async function openInstallModal() {
  const [health, tunnel] = await Promise.all([api('/api/health'), api('/api/tunnel/status')]);
  const url = tunnel.url || health.suggestedMobileUrl;
  const qrRes = await api(`/api/qr?url=${encodeURIComponent(url)}`);

  document.getElementById('modalRoot').innerHTML = `
    <div class="modal-backdrop">
      <div class="modal-box" style="width:520px;">
        <div class="modal-head">
          <h3>📲 Tải &amp; Kết nối Điện thoại</h3>
          <button class="btn btn-sm btn-red" id="btnCloseQrModal">✕</button>
        </div>
        <div class="modal-body" style="text-align:center;">
          <img id="qrImg" src="${qrRes.qrDataUrl}" alt="QR Code" style="width:190px;height:190px;border:1px solid var(--border);border-radius:8px;padding:6px;" />
          <div class="field" style="margin-top:10px;text-align:left;">
            <label>Đường dẫn truy cập trên điện thoại</label>
            <input id="qrUrlInp" value="${esc(url)}" readonly />
          </div>
          <div style="margin-top:10px;">
            <button id="btnToggleTunnel" class="btn btn-blue btn-sm">${tunnel.active ? '🛑 Tắt HTTPS Tunnel' : '⚡ Bật Link HTTPS (Mạng nội bộ)'}</button>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-outline" id="btnCloseQrModal2">Đóng</button>
        </div>
      </div>
    </div>
  `;

  document.getElementById('btnCloseQrModal').addEventListener('click', closeModal);
  document.getElementById('btnCloseQrModal2').addEventListener('click', closeModal);
  document.getElementById('btnToggleTunnel').addEventListener('click', async () => {
    if (tunnel.active) await api('/api/tunnel/stop', { method: 'POST' });
    else await api('/api/tunnel/start', { method: 'POST' });
    openInstallModal();
  });
}

let adminSyncTimer = null;
function stopAdminRealtimeSync() {
  if (adminSyncTimer) {
    clearInterval(adminSyncTimer);
    adminSyncTimer = null;
  }
}

async function syncAdminCurrentView() {
  if (state.role !== 'admin') return;
  await refreshAdminBootstrap();
  if (state.view === 'dispatch') {
    renderAlertSelect();
    await renderDispatchPreview();
  } else if (state.view === 'dashboard') {
    await navigate('dashboard');
  } else if (state.view === 'donors') {
    await navigate('donors');
  } else if (state.view === 'analytics') {
    await navigate('analytics');
  }
}

function startAdminRealtimeSync() {
  stopAdminRealtimeSync();
  if (state.role !== 'admin') return;
  adminSyncTimer = setInterval(() => {
    const modalOpen = Boolean(document.getElementById('modalRoot')?.innerHTML.trim());
    if (document.visibilityState === 'visible' && !modalOpen && (state.view === 'dashboard' || state.view === 'dispatch')) {
      syncAdminCurrentView().catch(() => {});
    }
  }, 12000);
}

function setupSSE() {
  if (state.sse) return;
  const es = new EventSource('/api/events');
  state.sse = es;
  let hasOpenedOnce = false;
  es.onopen = () => {
    const el = document.getElementById('liveStatus');
    if (el) { el.classList.remove('offline'); el.textContent = 'Live'; }
    if (hasOpenedOnce) {
      if (state.role === 'admin') syncAdminCurrentView().catch(() => {});
      else if (state.role === 'donor') checkDonorAlertsBackground().catch(() => {});
    }
    hasOpenedOnce = true;
  };
  es.onerror = () => {
    const el = document.getElementById('liveStatus');
    if (el) { el.classList.add('offline'); el.textContent = 'Đang nối...'; }
  };
  es.addEventListener('emergency_alert', async (ev) => {
    const payload = JSON.parse(ev.data);
    if (state.role === 'donor' && state.donor && payload.matchedDonorIds?.includes(state.donor.id)) {
      markAlertNotified(payload.alert.id);
      playAlertBeep();
      navigator.vibrate?.([250, 100, 250]);
      await fireNativeNotification({
        id: payload.alert.id,
        title: `🩸 Cần sự giúp đỡ khẩn — Nhóm ${payload.alert.blood_type}`,
        body: `Kính mong bạn hỗ trợ! ${payload.alert.hospital_name} đang rất cần ${payload.alert.units_needed} đơn vị máu ${payload.alert.blood_type} để cứu giúp người bệnh. Nếu thuận tiện, xin mở ứng dụng phản hồi giúp nhé. Xin cảm ơn!`,
        alertId: payload.alert.id
      });
      showToast(`🩸 Kính mong hỗ trợ nhóm ${payload.alert.blood_type} tại ${payload.alert.hospital_name}`, 'err');
      navigate('donor_alerts');
    } else if (state.role === 'admin') {
      state.selectedAlertId = payload.alert.id;
      await syncAdminCurrentView();
    }
  });
  es.addEventListener('dispatch_updated', async (ev) => {
    const payload = JSON.parse(ev.data);
    const dp = payload.dispatch;
    if (!dp) return;
    if (state.role === 'admin') {
      playAlertBeep();
      const labelMap = {
        ACCEPTED: `✅ ${dp.full_name} sẵn sàng hiến cho ca #${dp.alert_id} (tới trong ~${dp.eta_minutes || 15}p)!`,
        ARRIVED: `🏥 ${dp.full_name} đã có mặt tại bệnh viện (ca #${dp.alert_id})!`,
        DECLINED: `⏸️ ${dp.full_name} báo chưa thể lúc này (ca #${dp.alert_id}).`,
        COMPLETED: `🩸 ${dp.full_name} đã hoàn thành hiến máu (ca #${dp.alert_id})!`
      };
      showToast(labelMap[dp.response_status] || `Cập nhật phản hồi từ ${dp.full_name}`, 'ok');
      if (state.view === 'dispatch' && dp.alert_id) {
        state.selectedAlertId = dp.alert_id;
      }
      await syncAdminCurrentView();
    } else if (state.role === 'donor' && state.donor && payload.donor?.id === state.donor.id) {
      state.donor = payload.donor;
      if (state.view === 'donor_alerts') navigate('donor_alerts');
      else if (state.view === 'donor_home') navigate('donor_home');
    }
  });
  es.addEventListener('alert_updated', async () => {
    if (state.role === 'admin') {
      await syncAdminCurrentView();
    } else if (state.role === 'donor') {
      if (state.view === 'donor_alerts') navigate('donor_alerts');
      else if (state.view === 'donor_home') navigate('donor_home');
    }
  });
  es.addEventListener('donor_updated', async (ev) => {
    const payload = JSON.parse(ev.data);
    if (state.role === 'admin') {
      if (state.view === 'dispatch' || state.view === 'dashboard') {
        await syncAdminCurrentView();
      }
    } else if (state.role === 'donor' && state.donor && payload.donor?.id === state.donor.id) {
      state.donor = payload.donor;
      renderGpsCardLive();
    }
  });
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then((reg) => { state.swRegistration = reg; }).catch(() => {});
  }

  if (state.token) {
    try {
      const me = await api('/api/auth/me');
      setSession(state.token, me.role, me.role === 'donor' ? me.donor : me.admin);
      state.vapidPublicKey = me.vapidPublicKey;
      setupSSE();
      if (me.role === 'admin') {
        await refreshAdminBootstrap();
        startAdminRealtimeSync();
        return navigate('dashboard');
      }
      await loadPublicHospitals();
      startDonorAutoGps();
      return navigate('donor_home');
    } catch {
      doLogout(false);
      return;
    }
  }
  await navigate('login');
}

init().catch((err) => {
  console.error(err);
  showToast(err.message, 'err');
});
