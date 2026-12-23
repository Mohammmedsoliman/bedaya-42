const state = {
  dark: localStorage.getItem('bidaya_theme') === 'dark',
  units: [],
  sentNotifs: [],
  guestPassLogs: [],
  familyInviteLogs: [],
  activeResidentCount: 0,
  unitFilter: 'all',
  searchQuery: ''
};

const adminClient = window.BidayaAuthGuard.client;
let activityChart = null;
let unitsChart = null;

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2400);
}

function applyTheme(isDark) {
  state.dark = isDark;
  localStorage.setItem('bidaya_theme', isDark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');

  const btn = $('themeBtn');
  const iconName = isDark ? 'sun' : 'moon';
  const label = isDark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
  btn.innerHTML = `<i data-lucide="${iconName}" style="width:19px;height:19px;stroke-width:1.9;"></i>`;
  lucide.createIcons();
  renderCharts();
}

function switchScreen(screenId) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  const target = $(`screen-${screenId}`);
  if (target) target.classList.add('active');

  document.querySelectorAll('.nav-btn[data-screen], .side-btn[data-screen]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.screen === screenId);
  });

  if (screenId === 'overview') {
    setTimeout(renderCharts, 50);
  }
  lucide.createIcons();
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

function formatDate(value) {
  return new Date(value).toLocaleString('ar-EG', {
    dateStyle: 'medium',
    timeStyle: 'short'
  });
}

function notificationCategoryLabel(category) {
  return category === 'maintenance'
    ? 'صيانة'
    : category === 'security'
      ? 'أمن'
      : 'إدارة';
}

function notificationTargetLabel(target) {
  return target === 'active'
    ? 'الشقق المفعّلة'
    : target === 'blocked'
      ? 'الشقق الموقوفة'
      : 'جميع السكان';
}

function updateKPIs() {
  const totalUnits = state.units.length;
  const activeUnits = state.units.filter((unit) => unit.status === 'active').length;
  const blockedUnits = state.units.filter((unit) => unit.status === 'deactivated').length;

  $('kpiTotalUsers').textContent = state.activeResidentCount;
  $('kpiTotalUnits').textContent = totalUnits;
  $('kpiActiveUnits').textContent = activeUnits;
  $('kpiBlockedUnits').textContent = blockedUnits;
}

async function loadAdminData() {
  const [
    { data: apartments, error: apartmentsError },
    { data: memberships, error: membershipsError },
    { data: profiles, error: profilesError },
    { data: broadcasts, error: broadcastsError },
    { data: guestPassLogs, error: guestPassLogsError },
    { data: familyInviteLogs, error: familyInviteLogsError }
  ] = await Promise.all([
    adminClient.from('apartments')
      .select('id,unit_number,description,status,created_at')
      .order('unit_number'),
    adminClient.from('apartment_members')
      .select('apartment_id,user_id,is_primary,member_type')
      .eq('status', 'active'),
    adminClient.from('profiles')
      .select('id,full_name,phone_number,status'),
    adminClient.from('audit_logs')
      .select('id,metadata,created_at')
      .eq('action', 'ADMIN_NOTIFICATION_BROADCAST')
      .order('created_at', { ascending: false })
      .limit(20),
    adminClient.from('audit_logs')
      .select('id,action,target_id,metadata,created_at')
      .in('action', [
        'GUEST_PASS_CREATED',
        'GUEST_PASS_REVOKED',
        'GUEST_PASS_ENABLED',
        'GUEST_PASS_DISABLED',
        'GUEST_PASSES_ENABLED',
        'GUEST_PASSES_DISABLED'
      ])
      .order('created_at', { ascending: false })
      .limit(20),
    adminClient.from('audit_logs')
      .select('id,action,actor_id,target_id,metadata,created_at')
      .in('action', ['FAMILY_INVITATION_CREATED', 'FAMILY_MEMBER_JOINED'])
      .order('created_at', { ascending: false })
      .limit(50)
  ]);

  const queryError = apartmentsError || membershipsError || profilesError
    || broadcastsError || guestPassLogsError || familyInviteLogsError;
  if (queryError) throw queryError;

  const profilesById = new Map((profiles || []).map((profile) => [profile.id, profile]));
  const eligibleMemberships = (memberships || []).filter((membership) =>
    profilesById.get(membership.user_id)?.status === 'active'
  );
  const membershipsByApartment = new Map();
  eligibleMemberships.forEach((membership) => {
    const rows = membershipsByApartment.get(membership.apartment_id) || [];
    rows.push(membership);
    membershipsByApartment.set(membership.apartment_id, rows);
  });

  state.activeResidentCount = eligibleMemberships.length;
  state.units = (apartments || []).map((apartment) => {
    const apartmentMembers = membershipsByApartment.get(apartment.id) || [];
    const member = apartmentMembers.find((item) => item.is_primary) || apartmentMembers[0];
    const profile = member ? profilesById.get(member.user_id) : null;
    return {
      ...apartment,
      memberCount: apartmentMembers.length,
      residentName: profile?.full_name || 'لا يوجد حساب نشط',
      phoneNumber: profile?.phone_number || ''
    };
  });
  state.sentNotifs = (broadcasts || []).map((broadcast) => ({
    id: broadcast.id,
    createdAt: broadcast.created_at,
    ...broadcast.metadata
  }));
  state.guestPassLogs = guestPassLogs || [];
  state.familyInviteLogs = familyInviteLogs || [];

  updateKPIs();
  renderUnits();
  renderNotifs();
  renderGuestPassLogs();
  renderFamilyInviteLogs(profilesById);
  renderCharts();
}

async function refreshAdminData() {
  $('adminDataError').hidden = true;
  try {
    await loadAdminData();
  } catch (error) {
    console.error('Failed to load administrator data:', error);
    $('adminDataError').hidden = false;
    throw error;
  }
}

function renderUnits() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.units.filter((unit) => {
    const matchesFilter = state.unitFilter === 'all'
      || (state.unitFilter === 'active' && unit.status === 'active')
      || (state.unitFilter === 'blocked' && unit.status === 'deactivated');
    const matchesSearch = !q
      || unit.unit_number.toLowerCase().includes(q)
      || unit.residentName.toLowerCase().includes(q);
    return matchesFilter && matchesSearch;
  });

  const container = $('unitsListContainer');
  if (filtered.length === 0) {
    container.innerHTML = `<div style="text-align:center;color:var(--muted);padding:24px 0;font-size:14px;">لا توجد شقق مطابقة للبحث</div>`;
    return;
  }

  container.innerHTML = filtered.map((unit) => {
    const isActive = unit.status === 'active';
    const apartmentId = escapeHtml(unit.id);
    const unitNumber = escapeHtml(unit.unit_number);
    const residentName = escapeHtml(unit.residentName);
    const phone = escapeHtml(unit.phoneNumber || '—');
    const description = unit.description ? ` · ${escapeHtml(unit.description)}` : '';
    return `
    <div class="list-row">
      <div class="list-left">
        <div class="unit-num-box ${isActive ? '' : 'is-blocked'}">
          <span>شقة</span>
          ${unitNumber}
        </div>
        <div>
          <div class="list-title">${residentName}</div>
          <div class="list-sub">${unit.memberCount} حسابات نشطة · <span dir="ltr">${phone}</span>${description}</div>
        </div>
      </div>

      <div class="unit-actions">
        <span class="status-chip ${isActive ? 'active' : 'blocked'}">
          <span class="status-dot"></span>
          ${isActive ? 'مفعّلة' : 'موقوفة'}
        </span>
        <label class="switch" aria-label="تفعيل أو إيقاف دخول شقة ${unitNumber}">
          <input type="checkbox" data-apartment-id="${apartmentId}" ${isActive ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
      </div>
    </div>
  `;
  }).join('');
}

function renderNotifs() {
  const renderBroadcast = (notification, compact) => {
    const category = notificationCategoryLabel(notification.category);
    const icon = notification.category === 'maintenance'
      ? 'wrench'
      : notification.category === 'security'
        ? 'shield-alert'
        : 'megaphone';
    const title = escapeHtml(notification.title || '');
    const target = escapeHtml(notificationTargetLabel(notification.target));
    const timestamp = escapeHtml(formatDate(notification.createdAt));
    const details = compact
      ? ''
      : `<div class="list-sub" style="margin-top:4px;line-height:1.5;">${escapeHtml(notification.body || '')}</div>
         <div class="list-sub" style="margin-top:4px;font-size:11px;">إلى: ${target} · ${notification.recipient_count || 0} مستلم · ${timestamp}</div>`;
    return `
      <div class="list-row" style="align-items:flex-start;">
        <div class="list-left" style="align-items:flex-start;">
          <div class="kpi-icon" style="margin-top:2px;">
            <i data-lucide="${icon}" style="width:16px;height:16px;"></i>
          </div>
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="list-title">${title}</span>
              <span class="status-chip ${notification.category === 'maintenance' ? 'type-maint' : 'type-info'}">${category}</span>
            </div>
            ${details}
          </div>
        </div>
        ${compact ? `<span style="font-size:12px;color:var(--muted);white-space:nowrap;">${timestamp}</span>` : ''}
      </div>
    `;
  };

  $('sentNotifsList').innerHTML = state.sentNotifs.length
    ? state.sentNotifs.map((notification) => renderBroadcast(notification, false)).join('')
    : `<div style="text-align:center;color:var(--muted);padding:18px 0;font-size:13px;">لا توجد إشعارات مرسلة</div>`;
  $('overviewRecentNotifs').innerHTML = state.sentNotifs.length
    ? state.sentNotifs.slice(0, 2).map((notification) => renderBroadcast(notification, true)).join('')
    : `<div style="text-align:center;color:var(--muted);padding:18px 0;font-size:13px;">لا توجد إشعارات حديثة</div>`;
  lucide.createIcons();
}

function renderGuestPassLogs() {
  const actionLabels = {
    GUEST_PASS_CREATED: 'تم إنشاء دعوة ضيف',
    GUEST_PASS_REVOKED: 'تم إلغاء دعوة ضيف',
    GUEST_PASS_ENABLED: 'تم تفعيل دعوة ضيف',
    GUEST_PASS_DISABLED: 'تم إيقاف دعوة ضيف',
    GUEST_PASSES_ENABLED: 'تم تفعيل عدة دعوات',
    GUEST_PASSES_DISABLED: 'تم إيقاف عدة دعوات'
  };
  $('guestPassAuditList').innerHTML = state.guestPassLogs.length
    ? state.guestPassLogs.map((entry) => {
      const guest = entry.metadata?.guest_name || entry.target_id || '—';
      const count = Number(entry.metadata?.changed_count || 0);
      const details = entry.metadata?.changed_count !== undefined
        ? `${count} دعوة`
        : `الشقة: ${escapeHtml(entry.metadata?.apartment_id || '—')}`;
      return `
        <div class="list-row" style="align-items:flex-start;">
          <div class="list-left" style="align-items:flex-start;">
            <div>
              <div class="list-title">${escapeHtml(actionLabels[entry.action] || 'تحديث تصريح ضيف')}</div>
              <div class="list-sub">${escapeHtml(guest)} · ${details}</div>
            </div>
          </div>
          <span class="list-time">${escapeHtml(formatDate(entry.created_at))}</span>
        </div>
      `;
    }).join('')
    : `<div style="text-align:center;color:var(--muted);padding:18px 0;font-size:13px;">لا توجد تغييرات على تصاريح الضيوف</div>`;
}

function renderFamilyInviteLogs(profilesById) {
  const actionLabels = {
    FAMILY_INVITATION_CREATED: 'تم إنشاء دعوة عضو',
    FAMILY_MEMBER_JOINED: 'تم قبول دعوة والانضمام'
  };
  $('familyInviteAuditList').innerHTML = state.familyInviteLogs.length
    ? state.familyInviteLogs.map((entry) => {
      const metadata = entry.metadata || {};
      const inviterId = entry.action === 'FAMILY_MEMBER_JOINED'
        ? metadata.invited_by
        : entry.actor_id;
      const inviterName = profilesById.get(inviterId)?.full_name || 'الحساب الأساسي';
      const inviteeName = escapeHtml(metadata.invitee_name || '—');
      const unitNumber = escapeHtml(metadata.unit_number || '—');
      const memberType = metadata.member_type === 'owner' ? 'مالك' : 'مستأجر';
      const details = entry.action === 'FAMILY_INVITATION_CREATED'
        ? `أنشأها ${escapeHtml(inviterName)} · شقة ${unitNumber} · ${memberType}`
        : `صاحب الدعوة: ${escapeHtml(inviterName)} · شقة ${unitNumber} · ${memberType}`;
      const expiration = metadata.expires_at
        ? ` · الصلاحية حتى ${escapeHtml(formatDate(metadata.expires_at))}`
        : '';
      return `
        <div class="list-row" style="align-items:flex-start;">
          <div class="list-left" style="align-items:flex-start;">
            <div>
              <div class="list-title">${escapeHtml(actionLabels[entry.action] || 'تحديث دعوة عائلية')}</div>
              <div class="list-sub">${inviteeName} · ${details}${expiration}</div>
            </div>
          </div>
          <span class="list-time">${escapeHtml(formatDate(entry.created_at))}</span>
        </div>
      `;
    }).join('')
    : `<div style="text-align:center;color:var(--muted);padding:18px 0;font-size:13px;">لا توجد دعوات عائلية مسجلة</div>`;
}

function renderCharts() {
  if (typeof Chart === 'undefined') return;
  const actEl = $('adminActivityChart');
  const unitEl = $('adminUnitsChart');
  if (!actEl || !unitEl) return;

  const ink = state.dark ? '#F4F4F4' : '#111111';
  const muted = state.dark ? '#858B96' : '#8C919A';
  const grid = state.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
  const activeCount = state.units.filter((unit) => unit.status === 'active').length;
  const blockedCount = state.units.filter((unit) => unit.status === 'deactivated').length;

  if (activityChart) activityChart.destroy();
  if (unitsChart) unitsChart.destroy();

  activityChart = new Chart(actEl, {
    type: 'bar',
    data: {
      labels: state.units.map((unit) => unit.unit_number),
      datasets: [{
        label: 'حسابات نشطة',
        data: state.units.map((unit) => unit.memberCount),
        backgroundColor: ink,
        borderRadius: 8,
        maxBarThickness: 28
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { color: muted, font: { family: 'Tajawal', size: 12 } } },
        y: { beginAtZero: true, grid: { color: grid }, ticks: { color: muted, stepSize: 1, font: { family: 'Tajawal', size: 12 } } }
      }
    }
  });

  unitsChart = new Chart(unitEl, {
    type: 'doughnut',
    data: {
      labels: ['مفعّلة', 'موقوفة'],
      datasets: [{
        data: [activeCount, blockedCount],
        backgroundColor: ['#20A477', '#E5484D'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '68%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: ink, font: { family: 'Tajawal', size: 13, weight: 'bold' }, padding: 16 }
        }
      }
    }
  });
}

/* Event Listeners */
async function showAdminApp() {
  $('adminLoginScreen').classList.add('hidden');
  $('adminAppLayout').style.display = '';
  lucide.createIcons();
  refreshAdminData().catch(() =>
    showToast('تعذر تحميل بيانات الإدارة؛ استخدم زر إعادة المحاولة')
  );
  const requestedScreen = new URLSearchParams(window.location.search).get('screen');
  if (['overview', 'units', 'broadcast'].includes(requestedScreen)) {
    switchScreen(requestedScreen);
  }
}

function showAdminLogin() {
  $('adminLoginScreen').classList.remove('hidden');
  $('adminAppLayout').style.display = 'none';
  lucide.createIcons();
}

async function checkAdminAuth() {
  const verified = await window.BidayaAuthGuard.getVerifiedContext();
  if (!verified) {
    showAdminLogin();
    document.documentElement.classList.remove('auth-pending', 'page-loading');
    document.documentElement.removeAttribute('aria-busy');
    return;
  }
  if (verified.context.role !== 'admin') {
    window.location.replace('../index.html');
    return;
  }
  await showAdminApp();
  document.documentElement.classList.remove('auth-pending', 'page-loading');
  document.documentElement.removeAttribute('aria-busy');
}

async function adminLogout() {
  const { error } = await window.BidayaAuthGuard.client.auth.signOut();
  if (error) {
    showToast('تعذر تسجيل الخروج؛ أعد المحاولة');
    return;
  }
  $('adminPass').value = '';
  $('adminLoginError').textContent = '';
  showAdminLogin();
  showToast('تم تسجيل خروج الأدمن');
}

$('adminLoginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const unitNumber = $('adminUser').value.trim();
  const pass = $('adminPass').value;
  const submit = $('adminLoginForm').querySelector('button[type="submit"]');
  submit.disabled = true;
  $('adminLoginError').textContent = '';
  try {
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,30}[A-Za-z0-9])?$/.test(unitNumber) || !pass) {
      $('adminLoginError').textContent = 'اكتب رقم شقة صحيح وكلمة المرور';
      return;
    }

    const { error } = await window.BidayaAuthGuard.client.auth.signInWithPassword({
      email: `unit-${unitNumber.toLowerCase()}@login.bedaya.invalid`,
      password: pass
    });
    if (error) {
      $('adminLoginError').textContent = 'رقم الشقة أو كلمة المرور غير صحيحة';
      return;
    }

    const verified = await window.BidayaAuthGuard.getVerifiedContext();
    if (!verified || verified.context.role !== 'admin') {
      if (verified) {
        window.location.replace('../index.html');
        return;
      }
      $('adminLoginError').textContent = 'الحساب غير نشط أو لا يملك صلاحية الإدارة';
      await window.BidayaAuthGuard.client.auth.signOut();
      submit.disabled = false;
      return;
    }
    await showAdminApp();
  } catch (error) {
    window.BidayaAuthGuard.failClosed(error);
  } finally {
    submit.disabled = false;
  }
});

$('sideAdminLogoutBtn').addEventListener('click', adminLogout);
$('mobileAdminLogoutBtn').addEventListener('click', adminLogout);

document.querySelectorAll('.nav-btn[data-screen], .side-btn[data-screen]').forEach((btn) => {
  btn.addEventListener('click', () => switchScreen(btn.dataset.screen));
});

$('themeBtn').addEventListener('click', () => applyTheme(!state.dark));

$('unitSearchInput').addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderUnits();
});

$('createApartmentForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const unitNumber = $('newApartmentNumber').value.trim();
  const description = $('newApartmentDescription').value.trim() || null;
  const submit = $('createApartmentBtn');
  submit.disabled = true;
  try {
    const { error } = await adminClient.rpc('admin_create_apartment', {
      input_unit_number: unitNumber,
      input_description: description
    });
    if (error) {
      console.error('Failed to create apartment:', error);
      showToast(error.code === '23505'
        ? 'رقم الشقة مسجل بالفعل'
        : 'تعذر إضافة الشقة؛ راجع البيانات وحاول مرة أخرى');
      return;
    }

    e.target.reset();
    showToast('تمت إضافة الشقة');
    await refreshAdminData().catch(() =>
      showToast('تمت الإضافة، لكن تعذر تحديث القائمة')
    );
  } catch (error) {
    console.error('Failed to create apartment:', error);
    showToast('تعذر إضافة الشقة؛ تحقق من الاتصال وحاول مرة أخرى');
  } finally {
    submit.disabled = false;
  }
});

$('unitsListContainer').addEventListener('change', async (e) => {
  const toggle = e.target.closest('input[data-apartment-id]');
  if (!toggle) return;

  const targetStatus = toggle.checked ? 'active' : 'deactivated';
  toggle.disabled = true;
  try {
    const { error } = await adminClient.rpc('admin_set_apartment_status', {
      target_apartment_id: toggle.dataset.apartmentId,
      target_status: targetStatus
    });
    if (error) {
      console.error('Failed to update apartment status:', error);
      toggle.checked = !toggle.checked;
      showToast('تعذر تحديث حالة الشقة');
      return;
    }

    showToast(targetStatus === 'active' ? 'تم تفعيل الشقة' : 'تم إيقاف الشقة');
    await refreshAdminData().catch(() =>
      showToast('تم تحديث الشقة، لكن تعذر تحديث البيانات المعروضة')
    );
  } catch (error) {
    console.error('Failed to update apartment status:', error);
    toggle.checked = !toggle.checked;
    showToast('تعذر تأكيد تغيير الحالة؛ أعد تحميل البيانات');
  } finally {
    toggle.disabled = false;
  }
});

$('retryAdminDataBtn').addEventListener('click', async () => {
  try {
    await refreshAdminData();
  } catch {
    showToast('ما زال تحميل بيانات الإدارة متعذرًا');
  }
});

$('unitFilters').querySelectorAll('.filter-pill').forEach((pill) => {
  pill.addEventListener('click', () => {
    $('unitFilters').querySelectorAll('.filter-pill').forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    state.unitFilter = pill.dataset.filter;
    renderUnits();
  });
});

$('broadcastForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const category = $('notifType').value;
  const target = $('notifTarget').value;
  const title = $('notifTitle').value.trim();
  const body = $('notifBody').value.trim();
  if (!title || !body) return;

  const submit = e.target.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const { data, error } = await adminClient.rpc('admin_broadcast_notification', {
      input_category: category,
      input_target: target,
      input_title: title,
      input_body: body
    });
    if (error) {
      console.error('Failed to broadcast notification:', error);
      showToast('تعذر إرسال الإشعار؛ حاول مرة أخرى');
      return;
    }
    if (!data?.recipient_count) {
      showToast('لم يُرسل الإشعار: لا يوجد مستلمون مطابقون للاختيار');
      return;
    }

    e.target.reset();
    showToast(`تم إرسال الإشعار إلى ${data.recipient_count} مستلم`);
    await refreshAdminData().catch(() =>
      showToast('تم الإرسال، لكن تعذر تحديث سجل الإشعارات')
    );
  } catch (error) {
    console.error('Failed to confirm notification broadcast:', error);
    showToast('تعذر تأكيد الإرسال؛ تحقق من السجل قبل إعادة المحاولة');
  } finally {
    submit.disabled = false;
  }
});

/* Init */
applyTheme(state.dark);
checkAdminAuth().catch(window.BidayaAuthGuard.failClosed);
