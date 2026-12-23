const state = {
  dark: localStorage.getItem('bidaya_theme') === 'dark',
  user: { name: 'جاري التحميل...', firstName: '', unit: '', phone: '' },
  family: [],
  maintenanceMode: false
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2400);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

function applyTheme(isDark) {
  state.dark = isDark;
  localStorage.setItem('bidaya_theme', isDark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  $('prefDark').checked = isDark;

  const iconName = isDark ? 'sun' : 'moon';
  const label = isDark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';

  const headerBtn = $('headerThemeBtn');
  if (headerBtn) {
    headerBtn.setAttribute('aria-label', label);
    headerBtn.setAttribute('title', label);
    headerBtn.innerHTML = `<i data-lucide="${iconName}" style="width:19px;height:19px;stroke-width:1.9;"></i>`;
  }

  $('profileThemeIconBox').innerHTML = `<i data-lucide="${iconName}" style="width:18px;height:18px;stroke-width:1.85;"></i>`;
  lucide.createIcons();
}

function syncUI() {
  $('homeStatusText').textContent = state.maintenanceMode
    ? 'البوابة قيد الإصلاح'
    : 'غير متصل بالبوابة';
  $('homeStatusBadgeText').textContent = state.maintenanceMode ? 'صيانة' : 'غير متصل';
  $('homeStatusBadge').classList.remove('solid');
  $('homeGateIcon').setAttribute('data-lucide', state.maintenanceMode ? 'wrench' : 'door-closed');
  $('homeGatePill').disabled = true;
  $('homeGatePill').classList.toggle('is-maintenance', state.maintenanceMode);
  $('homeGatePill').setAttribute(
    'aria-label',
    state.maintenanceMode ? 'البوابة قيد الإصلاح' : 'التحكم بالبوابة غير متاح'
  );
  $('homeGateBtnText').textContent = state.maintenanceMode ? 'قيد الإصلاح' : 'التحكم غير متاح';
  $('homeGateMeta').textContent = state.maintenanceMode ? 'وضع الصيانة' : 'غير متصل';
  $('familyCountSub').textContent = state.family.length
    ? `${state.family.length} حساب`
    : 'جاري التحميل...';
  const familyQuickToggle = $('familyQuickToggle');
  if (familyQuickToggle) {
    const hasFamilyMembers = state.family.some((member) => !member.isPrimary);
    familyQuickToggle.checked = hasFamilyMembers;
    familyQuickToggle.disabled = true;
    familyQuickToggle.setAttribute(
      'aria-label',
      hasFamilyMembers ? 'توجد حسابات عائلية نشطة' : 'لا توجد حسابات عائلية إضافية نشطة'
    );
  }
  $('todayOpensSub').textContent = 'لا توجد بيانات فعلية';
  $('kpiToday').textContent = '—';
  $('kpiWeek').textContent = '—';
  if ($('lastEntrySub')) $('lastEntrySub').textContent = 'سجل البوابة غير متصل';
  lucide.createIcons();
}

function renderActivity() {
  const empty = `<div style="text-align:center;color:var(--muted);padding:18px 0;font-size:13px;">سجل نشاط البوابة غير متصل؛ لا توجد بيانات فعلية لعرضها</div>`;
  $('activityList').innerHTML = empty;
  $('homeRecentActivity').innerHTML = empty;
}

function renderGuests() {
  $('guestList').textContent = 'افتح النافذة لعرض تصاريح الضيوف من قاعدة البيانات.';
}

function renderFamily() {
  $('familyList').innerHTML = state.family.length ? state.family.map((m) => `
    <div class="list-row">
      <div class="list-left">
        <div class="list-icon"><i data-lucide="user" style="width:18px;height:18px;stroke-width:1.85;"></i></div>
        <div>
          <div class="list-title">${escapeHtml(m.name)}</div>
          <div class="list-sub">${escapeHtml(m.role)}</div>
        </div>
      </div>
    </div>
  `).join('') : `<div class="resident-notification-empty">جاري تحميل حساب الشقة...</div>`;
  lucide.createIcons();
}

function familyMemberRole(member) {
  if (member.is_primary) return 'الحساب الأساسي';
  return member.member_type === 'tenant' ? 'مأجر' : 'فرد من العيلة';
}

function switchScreen(screenId) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  const target = $(`screen-${screenId}`);
  if (target) target.classList.add('active');

  document.querySelectorAll('.nav-btn[data-screen], .side-btn[data-screen]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.screen === screenId);
  });

  lucide.createIcons();
}

function getInitials(fullName) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return parts[0][0] + parts[1][0];
  return fullName.trim().slice(0, 2) || 'م';
}

function applyUserProfile() {
  const u = state.user;
  $('sidebarUserName').textContent = u.name;
  $('sidebarUserUnit').textContent = `شقة ${u.unit} · عمارة 42`;
  $('homeGreetingName').textContent = u.name;
  $('homeGreetingMeta').textContent = `عمارة 42 · شقة ${u.unit}`;
  $('profileUserName').textContent = u.name;
  $('profileUserMeta').textContent = `شقة ${u.unit} · عمارة 42 · كمبوند بداية`;
  $('profileAvatar').textContent = getInitials(u.name);
}

const supabaseClient = window.BidayaAuthGuard.client;
let maintenanceRefreshPromise = null;

async function refreshMaintenanceMode() {
  if (maintenanceRefreshPromise) return maintenanceRefreshPromise;

  maintenanceRefreshPromise = (async () => {
    try {
      const { data, error } = await supabaseClient.rpc('get_portal_status');
      if (error) {
        console.error('Failed to load portal maintenance status:', error);
        return;
      }
      if (typeof data?.maintenance_mode !== 'boolean') {
        console.error('Invalid portal maintenance status response');
        return;
      }

      state.maintenanceMode = data.maintenance_mode;
      syncUI();
    } catch (error) {
      console.error('Failed to load portal maintenance status:', error);
    } finally {
      maintenanceRefreshPromise = null;
    }
  })();

  return maintenanceRefreshPromise;
}

async function loadResidentAccount() {
  const verified = await window.BidayaAuthGuard.requireResident();
  if (!verified) return;

  const dashboard = verified.context.resident_dashboard;
  if (
    !dashboard ||
    dashboard.user_id !== verified.user.id ||
    dashboard.apartment_id !== verified.apartmentId ||
    typeof dashboard.full_name !== 'string' ||
    (dashboard.phone_number !== null && typeof dashboard.phone_number !== 'string') ||
    typeof dashboard.unit_number !== 'string' ||
    typeof dashboard.maintenance_mode !== 'boolean' ||
    !Array.isArray(dashboard.members) ||
    dashboard.members.some((member) =>
      !member ||
      typeof member.name !== 'string' ||
      typeof member.is_primary !== 'boolean' ||
      !['owner', 'tenant'].includes(member.member_type)
    )
  ) throw new Error('Resident dashboard response is invalid');

  state.maintenanceMode = dashboard.maintenance_mode;
  state.user = {
    id: verified.user.id,
    name: dashboard.full_name,
    firstName: dashboard.full_name.split(/\s+/)[0],
    unit: dashboard.unit_number,
    phone: dashboard.phone_number || ''
  };
  state.family = dashboard.members.map((member) => ({
    name: member.name,
    role: familyMemberRole(member),
    isPrimary: member.is_primary
  }));
  applyUserProfile();
  renderFamily();
  syncUI();
  window.setInterval(() => {
    if (document.visibilityState === 'visible') refreshMaintenanceMode();
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshMaintenanceMode();
  });
  window.dispatchEvent(new Event('resident-account-ready'));
}

async function logoutApp() {
  const { error } = await supabaseClient.auth.signOut();
  if (error) {
    console.error('Failed to sign out:', error);
    showToast('تعذر تسجيل الخروج؛ حاول مرة أخرى');
    return;
  }
  window.location.href = 'auth.html';
}

$('signOutBtn').addEventListener('click', logoutApp);
$('sideLogoutBtn').addEventListener('click', logoutApp);

document.querySelectorAll('.nav-btn[data-screen], .side-btn[data-screen]').forEach((btn) => {
  btn.addEventListener('click', () => switchScreen(btn.dataset.screen));
});

const requestedScreen = new URLSearchParams(window.location.search).get('screen');
if (['home', 'stats', 'activity', 'alerts', 'profile'].includes(requestedScreen)) {
  switchScreen(requestedScreen);
}

$('goGuideCard').addEventListener('click', () => {
  window.location.href = 'guide.html';
});
$('viewAllActivityBtn').addEventListener('click', () => switchScreen('activity'));
$('goStatsCard').addEventListener('click', () => switchScreen('stats'));

$('headerThemeBtn').addEventListener('click', () => applyTheme(!state.dark));
$('prefDark').addEventListener('change', (e) => applyTheme(e.target.checked));

$('passChangeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const currentPassword = $('currentPassword').value;
  const newPassword = $('newPassword').value;
  const submit = e.target.querySelector('button[type="submit"]');
  if (newPassword.length < 6) {
    showToast('كلمة المرور الجديدة يجب ألا تقل عن 6 أحرف');
    return;
  }

  submit.disabled = true;
  try {
    const { data: { user }, error: userError } = await supabaseClient.auth.getUser();
    if (userError) throw userError;
    if (!user?.email) throw new Error('Authenticated user has no login identifier');

    const { error: verifyError } = await supabaseClient.auth.signInWithPassword({
      email: user.email,
      password: currentPassword
    });
    if (verifyError) {
      showToast('كلمة المرور الحالية غير صحيحة');
      return;
    }

    const { error: updateError } = await supabaseClient.auth.updateUser({ password: newPassword });
    if (updateError) throw updateError;
    e.target.reset();
    showToast('تم تحديث كلمة المرور');
  } catch (error) {
    console.error('Failed to update resident password:', error);
    showToast('تعذر تحديث كلمة المرور؛ حاول مرة أخرى');
  } finally {
    submit.disabled = false;
  }
});

$('openGuestBtn').addEventListener('click', () => $('guestSheet').classList.add('open'));
$('openFamilyBtn').addEventListener('click', () => $('familySheet').classList.add('open'));
document.querySelectorAll('[data-close]').forEach((b) => {
  b.addEventListener('click', () => $(b.dataset.close).classList.remove('open'));
});
document.querySelectorAll('.sheet-backdrop').forEach((bd) => {
  bd.addEventListener('click', (e) => {
    if (e.target === bd) bd.classList.remove('open');
  });
});

/* Initialize */
renderActivity();
renderGuests();
renderFamily();
applyTheme(state.dark);
syncUI();
loadResidentAccount().catch(window.BidayaAuthGuard.failClosed);
