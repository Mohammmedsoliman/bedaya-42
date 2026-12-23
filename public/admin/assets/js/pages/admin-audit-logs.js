(() => {
  const PAGE_SIZE = 20;
  const $ = (id) => document.getElementById(id);
  const client = window.BidayaAuthGuard?.client;

  const ACTION_META = {
    ACCOUNT_REGISTERED: { label: 'تسجيل حساب جديد', category: 'apartments', tone: 'success', icon: 'user-plus' },
    MEMBERSHIP_CREATED: { label: 'إنشاء عضوية شقة', category: 'apartments', tone: 'info', icon: 'link' },
    USER_SUSPENDED: { label: 'إيقاف حساب مستخدم', category: 'apartments', tone: 'danger', icon: 'user-x' },
    USER_ACTIVATED: { label: 'تفعيل حساب مستخدم', category: 'apartments', tone: 'success', icon: 'user-check' },
    APARTMENT_CREATED: { label: 'إضافة شقة جديدة', category: 'apartments', tone: 'success', icon: 'building-2' },
    APARTMENT_ACTIVATED: { label: 'تفعيل دخول شقة', category: 'apartments', tone: 'success', icon: 'check-circle-2' },
    APARTMENT_DEACTIVATED: { label: 'إيقاف دخول شقة', category: 'apartments', tone: 'danger', icon: 'ban' },
    ADMIN_PROVISIONED: { label: 'تعيين حساب أدمن', category: 'settings', tone: 'warning', icon: 'shield-check' },
    ADMIN_NOTIFICATION_BROADCAST: { label: 'إرسال إشعار جماعي', category: 'notifications', tone: 'info', icon: 'megaphone' },
    MAINTENANCE_MODE_ENABLED: { label: 'تفعيل وضع الصيانة', category: 'settings', tone: 'warning', icon: 'wrench' },
    MAINTENANCE_MODE_DISABLED: { label: 'إيقاف وضع الصيانة', category: 'settings', tone: 'success', icon: 'check-circle-2' },
    SIGNUP_ACCESS_CODE_UPDATED: { label: 'تحديث كود التسجيل', category: 'settings', tone: 'warning', icon: 'key-round' },
    GUEST_PASS_CREATED: { label: 'إنشاء تصريح ضيف', category: 'guests', tone: 'info', icon: 'ticket' },
    GUEST_PASS_ENABLED: { label: 'تفعيل تصريح ضيف', category: 'guests', tone: 'success', icon: 'check-circle-2' },
    GUEST_PASS_DISABLED: { label: 'إيقاف تصريح ضيف', category: 'guests', tone: 'warning', icon: 'pause-circle' },
    GUEST_PASS_REVOKED: { label: 'إلغاء تصريح ضيف', category: 'guests', tone: 'danger', icon: 'x-circle' },
    GUEST_PASSES_ENABLED: { label: 'تفعيل كل تصاريح الضيوف', category: 'guests', tone: 'success', icon: 'ticket-check' },
    GUEST_PASSES_DISABLED: { label: 'إيقاف كل تصاريح الضيوف', category: 'guests', tone: 'warning', icon: 'ticket-x' },
    FAMILY_INVITATION_CREATED: { label: 'إنشاء دعوة عائلة', category: 'guests', tone: 'info', icon: 'mail-plus' },
    FAMILY_MEMBER_JOINED: { label: 'انضمام عضو عائلة', category: 'guests', tone: 'success', icon: 'users' },
    FAMILY_MEMBER_REMOVED: { label: 'إزالة عضو عائلة', category: 'guests', tone: 'danger', icon: 'user-minus' },
    APARTMENT_PAYMENT_MARKED_PAID: { label: 'تسجيل سداد اشتراك', category: 'payments', tone: 'success', icon: 'credit-card' },
    APARTMENT_PAYMENT_MARKED_UNPAID: { label: 'إلغاء سداد اشتراك', category: 'payments', tone: 'danger', icon: 'rotate-ccw' },
    BUILDING_MAINTENANCE_FEE_UPDATED: { label: 'تعديل قيمة الصيانة الشهرية', category: 'payments', tone: 'warning', icon: 'sliders-horizontal' },
    APARTMENT_ADDITIONAL_FEE_UPSERTED: { label: 'إضافة/تعديل رسوم إضافية', category: 'payments', tone: 'info', icon: 'receipt-text' },
    APARTMENT_ADDITIONAL_FEE_DELETED: { label: 'حذف رسوم إضافية', category: 'payments', tone: 'danger', icon: 'trash-2' },
    APARTMENT_ADDITIONAL_FEE_GROUP_APPLIED: { label: 'تطبيق مصروف جماعي', category: 'payments', tone: 'info', icon: 'layers' },
    APARTMENT_ADDITIONAL_FEE_GROUP_DELETED: { label: 'حذف مصروف جماعي', category: 'payments', tone: 'danger', icon: 'trash-2' }
  };

  const CATEGORY_LABELS = {
    all: 'الكل',
    apartments: 'الشقق والحسابات',
    payments: 'المدفوعات والمصاريف',
    notifications: 'الإشعارات',
    guests: 'الضيوف والعائلة',
    settings: 'الإعدادات والأمان',
    other: 'أخرى'
  };

  const TARGET_LABELS = {
    apartment: 'شقة',
    apartments: 'شقق',
    profile: 'مستخدم',
    user: 'مستخدم',
    notification: 'إشعار',
    broadcast: 'إشعار جماعي',
    guest_pass: 'تصريح ضيف',
    family_invitation: 'دعوة عائلة',
    apartment_payment: 'دفعة شقة',
    apartment_additional_fee: 'رسوم إضافية',
    building_settings: 'إعدادات العمارة'
  };

  const state = {
    dark: localStorage.getItem('bidaya_theme') === 'dark',
    logs: [],
    loadedIds: new Set(),
    totalCount: null,
    todayCount: null,
    paymentsCount: null,
    settingsCount: null,
    offset: 0,
    loading: false,
    hasMore: false,
    loadError: false,
    profilesById: new Map(),
    apartmentsById: new Map(),
    category: 'all',
    dateRange: 'all',
    search: '',
    selectedLog: null
  };

  let scrollObserver = null;

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char]);
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove('show'), 2400);
  }

  function showError(message) {
    $('auditErrorText').textContent = message;
    $('auditError').hidden = false;
  }

  function hideError() {
    $('auditError').hidden = true;
  }

  function applyTheme(isDark) {
    state.dark = isDark;
    localStorage.setItem('bidaya_theme', isDark ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    const button = $('themeBtn');
    const iconName = isDark ? 'sun' : 'moon';
    const label = isDark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    button.innerHTML = `<i data-lucide="${iconName}" style="width:19px;height:19px;stroke-width:1.9;"></i>`;
    window.lucide?.createIcons();
  }

  function getActionMeta(action) {
    return ACTION_META[action] || {
      label: action || 'عملية غير مصنفة',
      category: 'other',
      tone: 'neutral',
      icon: 'activity'
    };
  }

  function formatDateTime(value) {
    if (!value) return '—';
    return new Date(value).toLocaleString('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short'
    });
  }

  function formatRelativeTime(value) {
    if (!value) return '';
    const diffSec = Math.floor((Date.now() - new Date(value).getTime()) / 1000);
    if (diffSec < 60) return 'الآن';
    if (diffSec < 3600) return `منذ ${Math.floor(diffSec / 60).toLocaleString('ar-EG')} د`;
    if (diffSec < 86400) return `منذ ${Math.floor(diffSec / 3600).toLocaleString('ar-EG')} س`;
    return formatDateTime(value);
  }

  function resolveActorName(log) {
    if (!log.actor_id) return 'النظام';
    const profile = state.profilesById.get(log.actor_id);
    return profile?.full_name || 'مستخدم مسجل';
  }

  function buildSummary(log) {
    const meta = log.metadata && typeof log.metadata === 'object' ? log.metadata : {};
    const parts = [];

    const unitNumber = meta.unit_number
      || (log.target_type === 'apartment' ? state.apartmentsById.get(log.target_id)?.unit_number : null)
      || (meta.apartment_id ? state.apartmentsById.get(meta.apartment_id)?.unit_number : null);

    if (unitNumber) parts.push(`شقة ${unitNumber}`);
    if (meta.title) parts.push(`«${meta.title}»`);
    if (meta.invitee_name) parts.push(`المدعو: ${meta.invitee_name}`);
    if (meta.member_name) parts.push(`العضو: ${meta.member_name}`);
    if (meta.guest_name) parts.push(`الضيف: ${meta.guest_name}`);
    if (meta.amount !== undefined && meta.amount !== null) {
      parts.push(`المبلغ: ${Number(meta.amount).toLocaleString('en-US')} ج.م`);
    }
    if (meta.monthly_fee !== undefined && meta.monthly_fee !== null) {
      parts.push(`القيمة: ${Number(meta.monthly_fee).toLocaleString('en-US')} ج.م`);
    }
    if (meta.billing_month) parts.push(`شهر ${meta.billing_month}`);
    if (meta.recipient_count !== undefined && meta.recipient_count !== null) {
      parts.push(`${Number(meta.recipient_count).toLocaleString('ar-EG')} مستلم`);
    }
    if (meta.affected_count !== undefined && meta.affected_count !== null) {
      parts.push(`${Number(meta.affected_count).toLocaleString('ar-EG')} عنصر`);
    }
    if (meta.apartment_count !== undefined && meta.apartment_count !== null) {
      parts.push(`${Number(meta.apartment_count).toLocaleString('ar-EG')} شقة`);
    }
    if (meta.status) parts.push(`الحالة: ${meta.status}`);

    if (parts.length > 0) return parts.join(' · ');

    const targetLabel = TARGET_LABELS[log.target_type] || log.target_type || 'النظام';
    return `الهدف: ${targetLabel}`;
  }

  function getFilteredLogs() {
    const now = Date.now();
    const maxAgeMs = state.dateRange === '24h'
      ? 24 * 60 * 60 * 1000
      : state.dateRange === '7d'
        ? 7 * 24 * 60 * 60 * 1000
        : state.dateRange === '30d'
          ? 30 * 24 * 60 * 60 * 1000
          : null;
    const query = state.search.trim().toLowerCase();

    return state.logs.filter((log) => logMatchesFilters(log, now, maxAgeMs, query));
  }

  function renderKPIs() {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const fallbackToday = state.logs.filter((log) => now - new Date(log.created_at).getTime() <= dayMs).length;
    const fallbackPayments = state.logs.filter((log) => getActionMeta(log.action).category === 'payments').length;
    const fallbackSecurity = state.logs.filter((log) => getActionMeta(log.action).category === 'settings').length;

    $('kpiTotal').textContent = (state.totalCount ?? state.logs.length).toLocaleString('ar-EG');
    $('kpiToday').textContent = (state.todayCount ?? fallbackToday).toLocaleString('ar-EG');
    $('kpiPayments').textContent = (state.paymentsCount ?? fallbackPayments).toLocaleString('ar-EG');
    $('kpiSecurity').textContent = (state.settingsCount ?? fallbackSecurity).toLocaleString('ar-EG');
  }

  function logMatchesFilters(log, now, maxAgeMs, query) {
    const meta = getActionMeta(log.action);
    if (state.category !== 'all' && meta.category !== state.category) {
      return false;
    }

    if (maxAgeMs !== null) {
      const createdMs = new Date(log.created_at).getTime();
      if (!Number.isFinite(createdMs) || now - createdMs > maxAgeMs) {
        return false;
      }
    }

    if (query) {
      const haystack = [
        log.action,
        meta.label,
        resolveActorName(log),
        log.target_type,
        log.target_id,
        buildSummary(log),
        JSON.stringify(log.metadata || {})
      ].join(' ').toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  }

  function renderLogRowHtml(log) {
    const meta = getActionMeta(log.action);
    const toneClass = meta.tone ? `tone-${meta.tone}` : '';
    const categoryLabel = CATEGORY_LABELS[meta.category] || 'أخرى';
    const actor = escapeHtml(resolveActorName(log));
    const summary = escapeHtml(buildSummary(log));
    const relTime = escapeHtml(formatRelativeTime(log.created_at));
    const exactTime = escapeHtml(formatDateTime(log.created_at));

    return `
      <button type="button" class="audit-row" data-log-id="${escapeHtml(log.id)}">
        <div class="audit-row-main">
          <div class="audit-icon-box ${toneClass}">
            <i data-lucide="${escapeHtml(meta.icon)}" style="width:18px;height:18px;stroke-width:1.9;"></i>
          </div>
          <div class="audit-row-content">
            <div class="audit-row-title-line">
              <span class="audit-row-title">${escapeHtml(meta.label)}</span>
            </div>
            <div class="audit-row-summary">${summary}</div>
            <div class="audit-row-meta">
              <span>بواسطة: ${actor}</span>
              <span>•</span>
              <span dir="ltr">${escapeHtml(log.action)}</span>
            </div>
          </div>
        </div>
        <div class="audit-row-side">
          <span class="tone-badge ${toneClass}">${escapeHtml(categoryLabel)}</span>
          <span class="audit-time" title="${exactTime}">${relTime}</span>
        </div>
      </button>
    `;
  }

  function updateFooterState() {
    const showLoadingSpinner = state.loading && state.logs.length > 0;
    const showManualBtn = !state.loading && state.hasMore && (state.loadError || !scrollObserver);
    $('loadMoreWrap').hidden = !showLoadingSpinner && !showManualBtn;
    $('scrollLoading').hidden = !showLoadingSpinner;
    $('loadMoreBtn').hidden = !showManualBtn;
    $('loadMoreBtn').disabled = state.loading;
    $('listEndNote').hidden = state.loading || state.hasMore || state.logs.length === 0;
  }

  function updateSummaryText(filteredCount) {
    const total = state.totalCount ?? state.logs.length;
    const hasActiveFilter = state.category !== 'all' || state.dateRange !== 'all' || state.search.trim() !== '';
    if (hasActiveFilter) {
      $('resultsSummary').textContent = `مطابقة ${filteredCount.toLocaleString('ar-EG')} من ${state.logs.length.toLocaleString('ar-EG')} محمّل (الإجمالي ${total.toLocaleString('ar-EG')})`;
      return;
    }
    $('resultsSummary').textContent = `عرض ${state.logs.length.toLocaleString('ar-EG')} من أصل ${total.toLocaleString('ar-EG')} سجل`;
  }

  function renderLogs({ appendLogs = null } = {}) {
    const filtered = getFilteredLogs();
    const container = $('auditLogsList');

    updateSummaryText(filtered.length);
    $('exportExcelBtn').disabled = filtered.length === 0;
    updateFooterState();

    if (appendLogs && appendLogs.length > 0 && !container.querySelector('.audit-message')) {
      const now = Date.now();
      const maxAgeMs = state.dateRange === '24h'
        ? 24 * 60 * 60 * 1000
        : state.dateRange === '7d'
          ? 7 * 24 * 60 * 60 * 1000
          : state.dateRange === '30d'
            ? 30 * 24 * 60 * 60 * 1000
            : null;
      const query = state.search.trim().toLowerCase();
      const matchingNew = appendLogs.filter((log) => logMatchesFilters(log, now, maxAgeMs, query));
      if (matchingNew.length > 0) {
        container.insertAdjacentHTML('beforeend', matchingNew.map(renderLogRowHtml).join(''));
        window.lucide?.createIcons();
      }
      return;
    }

    if (state.loading && state.logs.length === 0) {
      container.innerHTML = '<div class="audit-message">جارٍ تحميل سجل النشاط…</div>';
      return;
    }

    if (filtered.length === 0) {
      container.innerHTML = '<div class="audit-message">لا توجد سجلات مطابقة لمعايير البحث أو التصفية الحالية.</div>';
      return;
    }

    container.innerHTML = filtered.map(renderLogRowHtml).join('');
    window.lucide?.createIcons();
  }

  function openDetailModal(log) {
    state.selectedLog = log;
    const meta = getActionMeta(log.action);
    const toneClass = meta.tone ? `tone-${meta.tone}` : '';
    const categoryLabel = CATEGORY_LABELS[meta.category] || 'أخرى';
    const targetLabel = TARGET_LABELS[log.target_type] || log.target_type || '—';

    const badge = $('detailToneBadge');
    badge.className = `tone-badge ${toneClass}`;
    badge.textContent = categoryLabel;

    $('detailModalTitle').textContent = meta.label;
    $('detailMetaGrid').innerHTML = `
      <div class="detail-item">
        <div class="detail-label">المنفّذ</div>
        <div class="detail-value">${escapeHtml(resolveActorName(log))}</div>
      </div>
      <div class="detail-item">
        <div class="detail-label">التوقيت</div>
        <div class="detail-value">${escapeHtml(formatDateTime(log.created_at))}</div>
      </div>
      <div class="detail-item">
        <div class="detail-label">نوع العملية</div>
        <div class="detail-value mono" dir="ltr">${escapeHtml(log.action)}</div>
      </div>
      <div class="detail-item">
        <div class="detail-label">الهدف</div>
        <div class="detail-value">${escapeHtml(targetLabel)}</div>
      </div>
      <div class="detail-item">
        <div class="detail-label">معرّف المنفّذ</div>
        <div class="detail-value mono" dir="ltr">${escapeHtml(log.actor_id || 'system')}</div>
      </div>
      <div class="detail-item">
        <div class="detail-label">معرّف الهدف</div>
        <div class="detail-value mono" dir="ltr">${escapeHtml(log.target_id || '—')}</div>
      </div>
    `;

    $('detailJsonViewer').textContent = JSON.stringify(log.metadata || {}, null, 2);
    $('detailModal').hidden = false;
    window.lucide?.createIcons();
  }

  function closeDetailModal() {
    $('detailModal').hidden = true;
    state.selectedLog = null;
  }

  const TONE_LABELS = {
    success: 'نجاح',
    danger: 'حرج / إلغاء',
    warning: 'تحذير / تعديل',
    info: 'معلومة',
    neutral: 'عادي'
  };

  const META_KEY_LABELS = {
    unit_number: 'رقم الشقة',
    maintenance_mode: 'وضع الصيانة',
    source: 'المصدر',
    title: 'العنوان',
    body: 'النص',
    category: 'النوع',
    target: 'المستهدفون',
    recipient_count: 'عدد المستلمين',
    amount: 'المبلغ',
    monthly_fee: 'الصيانة الشهرية',
    billing_month: 'الشهر',
    invitee_name: 'المدعو',
    member_name: 'العضو',
    member_type: 'نوع العضوية',
    guest_name: 'الضيف',
    status: 'الحالة',
    enabled: 'مفعّل',
    revoked: 'ملغي',
    one_time: 'استخدام واحد',
    affected_count: 'عدد العناصر',
    apartment_count: 'عدد الشقق',
    description: 'الوصف',
    label: 'الاسم',
    previous_status: 'الحالة السابقة',
    new_status: 'الحالة الجديدة'
  };

  const META_VALUE_LABELS = {
    owner: 'مالك',
    tenant: 'مستأجر',
    active: 'مفعّل',
    deactivated: 'موقوف',
    blocked: 'موقوف',
    suspended: 'موقوف',
    paid: 'مدفوع',
    unpaid: 'غير مدفوع',
    all: 'الجميع',
    maintenance: 'صيانة',
    security: 'أمن',
    admin: 'إدارة',
    provision: 'تهيئة النظام',
    signup_code: 'كود التسجيل',
    admin_settings: 'إعدادات الأدمن'
  };

  const DATE_RANGE_LABELS = {
    all: 'كل الأوقات',
    '24h': 'آخر ٢٤ ساعة',
    '7d': 'آخر ٧ أيام',
    '30d': 'آخر ٣٠ يومًا'
  };

  function formatMetadataValue(key, value) {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') {
      if (key === 'maintenance_mode') return value ? 'مفعّل' : 'متوقف';
      return value ? 'نعم' : 'لا';
    }
    if (key === 'amount' || key === 'monthly_fee') {
      return `${Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;
    }
    if (typeof value === 'string' && META_VALUE_LABELS[value]) {
      return META_VALUE_LABELS[value];
    }
    if (typeof value === 'object') {
      return JSON.stringify(value);
    }
    return String(value);
  }

  function formatExcelDetails(log) {
    const meta = log.metadata && typeof log.metadata === 'object' ? log.metadata : {};
    const hiddenKeys = new Set(['apartment_id', 'user_id', 'actor_id', 'invitation_id', 'pass_id', 'fee_group_id', 'group_id']);
    const lines = [];

    const resolvedUnit = meta.unit_number
      || (log.target_type === 'apartment' ? state.apartmentsById.get(log.target_id)?.unit_number : null)
      || (meta.apartment_id ? state.apartmentsById.get(meta.apartment_id)?.unit_number : null);

    if (resolvedUnit && !meta.unit_number) {
      lines.push(`رقم الشقة: ${resolvedUnit}`);
    }

    for (const [key, value] of Object.entries(meta)) {
      if (hiddenKeys.has(key) || value === null || value === undefined || value === '') continue;
      const label = META_KEY_LABELS[key] || key.replace(/_/g, ' ');
      lines.push(`${label}: ${formatMetadataValue(key, value)}`);
    }

    return lines.length ? lines.join(' | ') : buildSummary(log);
  }

  function formatExcelDate(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  const EXPORT_BATCH_SIZE = 500;
  const MAX_EXPORT_ROWS = 10000;

  async function fetchAllMatchingLogsForExport() {
    const categoryActions = state.category !== 'all'
      ? Object.entries(ACTION_META)
        .filter(([, meta]) => meta.category === state.category)
        .map(([action]) => action)
      : null;

    const now = Date.now();
    const maxAgeMs = state.dateRange === '24h'
      ? 24 * 60 * 60 * 1000
      : state.dateRange === '7d'
        ? 7 * 24 * 60 * 60 * 1000
        : state.dateRange === '30d'
          ? 30 * 24 * 60 * 60 * 1000
          : null;
    const sinceIso = maxAgeMs !== null ? new Date(now - maxAgeMs).toISOString() : null;

    const allRows = [];
    const seenIds = new Set();
    let from = 0;

    while (allRows.length < MAX_EXPORT_ROWS) {
      const to = from + EXPORT_BATCH_SIZE - 1;
      let query = client
        .from('audit_logs')
        .select('id,actor_id,action,target_type,target_id,metadata,created_at')
        .order('created_at', { ascending: false })
        .range(from, to);

      if (categoryActions && categoryActions.length > 0) {
        query = query.in('action', categoryActions);
      }
      if (sinceIso) {
        query = query.gte('created_at', sinceIso);
      }

      const { data, error } = await query;
      if (error) throw error;

      const batch = data || [];
      for (const entry of batch) {
        if (!seenIds.has(entry.id)) {
          seenIds.add(entry.id);
          allRows.push(entry);
        }
      }

      if (batch.length < EXPORT_BATCH_SIZE) break;
      from += batch.length;
    }

    const searchQuery = state.search.trim().toLowerCase();
    if (!searchQuery) return allRows;
    return allRows.filter((log) => logMatchesFilters(log, now, maxAgeMs, searchQuery));
  }

  async function exportExcel() {
    if (!window.BidayaXlsxExport) {
      showToast('تعذر تجهيز ملف Excel؛ أعد تحميل الصفحة');
      return;
    }

    const btn = $('exportExcelBtn');
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="scroll-spinner" aria-hidden="true"></span><span>جارٍ تجهيز الكل…</span>';

    let rows = [];
    try {
      rows = await fetchAllMatchingLogsForExport();
    } catch (error) {
      console.error('Failed to fetch all audit logs for Excel export:', error);
      showToast('تعذر تحميل كامل السجلات للتصدير؛ حاول مرة أخرى');
      btn.innerHTML = originalHtml;
      btn.disabled = getFilteredLogs().length === 0;
      window.lucide?.createIcons();
      return;
    } finally {
      btn.innerHTML = originalHtml;
      btn.disabled = getFilteredLogs().length === 0;
      window.lucide?.createIcons();
    }

    if (!rows.length) {
      showToast('لا توجد سجلات مطابقة للتصدير');
      return;
    }

    const S = window.BidayaXlsxExport.STYLES;
    const toneStyle = (tone) => (
      tone === 'success' ? S.BADGE_SUCCESS
        : tone === 'danger' ? S.BADGE_DANGER
          : tone === 'warning' ? S.BADGE_WARNING
            : tone === 'info' ? S.BADGE_INFO
              : S.BADGE_NEUTRAL
    );
    const categoryStyle = (category) => (
      category === 'apartments' ? S.CAT_APARTMENTS
        : category === 'payments' ? S.CAT_PAYMENTS
          : category === 'notifications' ? S.CAT_NOTIFICATIONS
            : category === 'guests' ? S.CAT_GUESTS
              : category === 'settings' ? S.CAT_SETTINGS
                : S.CAT_OTHER
    );

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const last24hCount = rows.filter((log) => now - new Date(log.created_at).getTime() <= dayMs).length;
    const paymentsCount = rows.filter((log) => getActionMeta(log.action).category === 'payments').length;
    const securityCount = rows.filter((log) => getActionMeta(log.action).category === 'settings').length;

    const filterNote = [
      `الفئة: ${CATEGORY_LABELS[state.category] || 'الكل'}`,
      `الفترة: ${DATE_RANGE_LABELS[state.dateRange] || 'كل الأوقات'}`,
      state.search.trim() ? `بحث: «${state.search.trim()}»` : null
    ].filter(Boolean).join('  ·  ');

    const headerRowIndex = 6;
    const firstDataRow = 7;
    const lastDataRow = headerRowIndex + rows.length;

    const mainSheetRows = [
      {
        height: 40,
        cells: [
          { value: 'سجل النشاط والتدقيق — عمارة ٤٢ · كمبوند بداية', style: S.BANNER_TITLE },
          ...Array(8).fill({ value: '', style: S.BANNER_TITLE })
        ]
      },
      {
        height: 24,
        cells: [
          {
            value: `تاريخ التصدير: ${formatExcelDate(new Date().toISOString())}  |  عدد السجلات: ${rows.length}  |  ${filterNote}`,
            style: S.BANNER_SUB
          },
          ...Array(8).fill({ value: '', style: S.BANNER_SUB })
        ]
      },
      { height: 10, cells: [] },
      {
        height: 22,
        cells: [
          { value: 'إجمالي السجلات المُصدَّرة', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL },
          { value: 'عمليات آخر ٢٤ ساعة', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL },
          { value: 'المدفوعات والمصاريف', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL },
          { value: 'الإعدادات والأمان', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL }
        ]
      },
      {
        height: 32,
        cells: [
          { value: rows.length, style: S.KPI_VALUE },
          { value: '', style: S.KPI_VALUE },
          { value: last24hCount, style: S.KPI_VALUE_INFO },
          { value: '', style: S.KPI_VALUE_INFO },
          { value: paymentsCount, style: S.KPI_VALUE_SUCCESS },
          { value: '', style: S.KPI_VALUE_SUCCESS },
          { value: securityCount, style: S.KPI_VALUE_WARNING },
          { value: '', style: S.KPI_VALUE_WARNING },
          { value: '', style: S.KPI_VALUE_WARNING }
        ]
      },
      {
        height: 30,
        cells: [
          { value: '#', style: S.TABLE_HEADER },
          { value: 'التاريخ والوقت', style: S.TABLE_HEADER },
          { value: 'العملية', style: S.TABLE_HEADER },
          { value: 'الفئة', style: S.TABLE_HEADER },
          { value: 'الحالة / الأهمية', style: S.TABLE_HEADER },
          { value: 'المنفّذ', style: S.TABLE_HEADER },
          { value: 'الهدف', style: S.TABLE_HEADER },
          { value: 'ملخص التفاصيل', style: S.TABLE_HEADER },
          { value: 'كود العملية', style: S.TABLE_HEADER }
        ]
      },
      ...rows.map((log, index) => {
        const zebra = index % 2 === 1;
        const meta = getActionMeta(log.action);
        const categoryLabel = CATEGORY_LABELS[meta.category] || 'أخرى';
        const targetLabel = TARGET_LABELS[log.target_type] || log.target_type || 'النظام';
        const details = formatExcelDetails(log);
        const estLines = Math.max(1, Math.ceil(details.length / 44));
        const rowHeight = Math.min(96, Math.max(26, estLines * 17 + 10));

        return {
          height: rowHeight,
          cells: [
            { value: index + 1, style: zebra ? S.ZEBRA_NUM : S.WHITE_NUM },
            { value: formatExcelDate(log.created_at), style: zebra ? S.ZEBRA_DATE : S.WHITE_DATE },
            { value: meta.label, style: zebra ? S.ZEBRA_ACTION_BOLD : S.WHITE_ACTION_BOLD },
            { value: categoryLabel, style: categoryStyle(meta.category) },
            { value: TONE_LABELS[meta.tone] || 'عادي', style: toneStyle(meta.tone) },
            { value: resolveActorName(log), style: zebra ? S.ZEBRA_CENTER : S.WHITE_CENTER },
            { value: targetLabel, style: zebra ? S.ZEBRA_CENTER : S.WHITE_CENTER },
            { value: details, style: zebra ? S.ZEBRA_RIGHT : S.WHITE_RIGHT },
            { value: log.action || '', style: zebra ? S.ZEBRA_MONO : S.WHITE_MONO }
          ]
        };
      })
    ];

    const summaryCategories = [
      { key: 'apartments', note: 'إضافة وتفعيل/إيقاف الشقق وتسجيل الحسابات' },
      { key: 'payments', note: 'سداد الاشتراكات والمصاريف الإضافية والصيانة' },
      { key: 'notifications', note: 'الإشعارات الجماعية المرسلة للسكان' },
      { key: 'guests', note: 'تصاريح الضيوف ودعوات أعضاء العائلة' },
      { key: 'settings', note: 'كود التسجيل ووضع الصيانة وصلاحيات الأدمن' },
      { key: 'other', note: 'أحداث نظام أخرى غير مصنفة' }
    ];

    const summaryFirstRow = 5;
    const summaryLastRow = summaryFirstRow + summaryCategories.length - 1;
    const summaryTotalRow = summaryLastRow + 1;

    const summarySheetRows = [
      {
        height: 38,
        cells: [
          { value: 'ملخص سجل النشاط حسب الفئة — عمارة ٤٢', style: S.BANNER_TITLE },
          { value: '', style: S.BANNER_TITLE },
          { value: '', style: S.BANNER_TITLE },
          { value: '', style: S.BANNER_TITLE }
        ]
      },
      {
        height: 22,
        cells: [
          { value: `مُحدَّث بتاريخ: ${formatExcelDate(new Date().toISOString())}`, style: S.BANNER_SUB },
          { value: '', style: S.BANNER_SUB },
          { value: '', style: S.BANNER_SUB },
          { value: '', style: S.BANNER_SUB }
        ]
      },
      { height: 10, cells: [] },
      {
        height: 28,
        cells: [
          { value: 'الفئة', style: S.TABLE_HEADER },
          { value: 'عدد العمليات', style: S.TABLE_HEADER },
          { value: 'النسبة المئوية', style: S.TABLE_HEADER },
          { value: 'نطاق الأحداث', style: S.TABLE_HEADER }
        ]
      },
      ...summaryCategories.map((item, idx) => {
        const zebra = idx % 2 === 1;
        const r = summaryFirstRow + idx;
        const label = CATEGORY_LABELS[item.key];
        const count = rows.filter((log) => getActionMeta(log.action).category === item.key).length;
        const pct = rows.length ? count / rows.length : 0;
        return {
          height: 26,
          cells: [
            { value: label, style: categoryStyle(item.key) },
            {
              formula: `COUNTIF('سجل النشاط'!$D$${firstDataRow}:$D$${lastDataRow},A${r})`,
              value: count,
              style: zebra ? S.ZEBRA_NUM : S.WHITE_NUM
            },
            {
              formula: `IF($B$${summaryTotalRow}=0,0,B${r}/$B$${summaryTotalRow})`,
              value: pct,
              style: zebra ? S.ZEBRA_PCT : S.WHITE_PCT
            },
            { value: item.note, style: zebra ? S.ZEBRA_RIGHT : S.WHITE_RIGHT }
          ]
        };
      }),
      {
        height: 28,
        cells: [
          { value: 'الإجمالي', style: S.TOTAL_LABEL },
          {
            formula: `SUM(B${summaryFirstRow}:B${summaryLastRow})`,
            value: rows.length,
            style: S.TOTAL_NUM
          },
          {
            formula: `SUM(C${summaryFirstRow}:C${summaryLastRow})`,
            value: rows.length ? 1 : 0,
            style: S.TOTAL_PCT
          },
          { value: `إجمالي السجلات المُصدَّرة (${rows.length})`, style: S.TOTAL_LABEL }
        ]
      }
    ];

    window.BidayaXlsxExport.downloadWorkbook(
      `bedaya-audit-logs-${new Date().toISOString().slice(0, 10)}.xlsx`,
      [
        {
          name: 'سجل النشاط',
          rtl: true,
          freezeRows: headerRowIndex,
          autoFilter: `A${headerRowIndex}:I${lastDataRow}`,
          columns: [6, 20, 26, 20, 16, 20, 16, 46, 34],
          merges: ['A1:I1', 'A2:I2', 'A4:B4', 'C4:D4', 'E4:F4', 'G4:I4', 'A5:B5', 'C5:D5', 'E5:F5', 'G5:I5'],
          orientation: 'landscape',
          rows: mainSheetRows
        },
        {
          name: 'ملخص التقرير',
          rtl: true,
          freezeRows: 4,
          columns: [24, 16, 16, 46],
          merges: ['A1:D1', 'A2:D2'],
          orientation: 'portrait',
          rows: summarySheetRows
        }
      ]
    );

    showToast(`تم تصدير ${rows.length.toLocaleString('ar-EG')} سجل إلى Excel`);
  }

  async function loadLookups() {
    const [{ data: profiles }, { data: apartments }] = await Promise.all([
      client.from('profiles').select('id,full_name'),
      client.from('apartments').select('id,unit_number')
    ]);

    state.profilesById = new Map((profiles || []).map((row) => [row.id, row]));
    state.apartmentsById = new Map((apartments || []).map((row) => [row.id, row]));
  }

  async function loadKpiCounts() {
    try {
      const paymentActions = Object.entries(ACTION_META)
        .filter(([, meta]) => meta.category === 'payments')
        .map(([action]) => action);
      const settingsActions = Object.entries(ACTION_META)
        .filter(([, meta]) => meta.category === 'settings')
        .map(([action]) => action);
      const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

      const [todayRes, paymentsRes, settingsRes] = await Promise.all([
        client.from('audit_logs').select('id', { count: 'exact', head: true }).gte('created_at', sinceIso),
        client.from('audit_logs').select('id', { count: 'exact', head: true }).in('action', paymentActions),
        client.from('audit_logs').select('id', { count: 'exact', head: true }).in('action', settingsActions)
      ]);

      if (typeof todayRes.count === 'number') state.todayCount = todayRes.count;
      if (typeof paymentsRes.count === 'number') state.paymentsCount = paymentsRes.count;
      if (typeof settingsRes.count === 'number') state.settingsCount = settingsRes.count;
      renderKPIs();
    } catch (error) {
      console.warn('Unable to load aggregate audit KPI counts:', error);
    }
  }

  function sentinelIsNearViewport() {
    const sentinel = $('auditScrollSentinel');
    if (!sentinel) return false;
    const rect = sentinel.getBoundingClientRect();
    return rect.top <= window.innerHeight + 280;
  }

  async function loadAuditLogs({ reset = false } = {}) {
    if (state.loading) return;
    if (!reset && !state.hasMore) return;

    state.loading = true;
    state.loadError = false;
    hideError();

    if (reset) {
      state.offset = 0;
      state.logs = [];
      state.loadedIds.clear();
      state.hasMore = false;
      renderLogs();
    } else {
      updateFooterState();
    }

    let appended = null;
    try {
      const from = state.offset;
      const to = from + PAGE_SIZE - 1;
      const { data, error, count } = await client
        .from('audit_logs')
        .select('id,actor_id,action,target_type,target_id,metadata,created_at', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(from, to);

      if (error) throw error;

      const batch = data || [];
      const uniqueNew = batch.filter((entry) => !state.loadedIds.has(entry.id));
      uniqueNew.forEach((entry) => state.loadedIds.add(entry.id));

      state.logs = reset ? uniqueNew : [...state.logs, ...uniqueNew];
      state.offset += batch.length;
      state.totalCount = typeof count === 'number' ? count : state.logs.length;
      state.hasMore = batch.length === PAGE_SIZE && state.offset < state.totalCount;
      appended = reset ? null : uniqueNew;

      renderKPIs();
    } catch (error) {
      console.error('Failed to load audit logs:', error);
      state.loadError = true;
      showError('تعذر تحميل سجل النشاط من قاعدة البيانات. تحقق من الاتصال وحاول مرة أخرى.');
    } finally {
      state.loading = false;
      renderLogs({ appendLogs: appended });
    }

    if (!state.loadError && state.hasMore && sentinelIsNearViewport()) {
      loadAuditLogs({ reset: false });
    }
  }

  function setupInfiniteScroll() {
    const sentinel = $('auditScrollSentinel');
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    scrollObserver?.disconnect();
    scrollObserver = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        if (!state.loading && state.hasMore && !state.loadError) {
          loadAuditLogs({ reset: false });
        }
      }
    }, {
      rootMargin: '280px 0px'
    });

    scrollObserver.observe(sentinel);
  }

  async function refreshAll() {
    await Promise.all([
      loadLookups(),
      loadKpiCounts(),
      loadAuditLogs({ reset: true })
    ]);
    showToast('تم تحديث سجل النشاط');
  }

  /* Event bindings */
  $('themeBtn').addEventListener('click', () => applyTheme(!state.dark));
  $('refreshBtn').addEventListener('click', () => refreshAll());
  $('retryBtn').addEventListener('click', () => refreshAll());
  $('exportExcelBtn').addEventListener('click', exportExcel);
  $('loadMoreBtn').addEventListener('click', () => loadAuditLogs({ reset: false }));

  $('searchInput').addEventListener('input', (event) => {
    state.search = event.target.value;
    renderLogs();
  });

  $('dateRangeSelect').addEventListener('change', (event) => {
    state.dateRange = event.target.value;
    renderLogs();
  });

  $('categoryFilters').addEventListener('click', (event) => {
    const pill = event.target.closest('.filter-pill[data-category]');
    if (!pill) return;
    $('categoryFilters').querySelectorAll('.filter-pill').forEach((btn) => {
      btn.classList.remove('active');
    });
    pill.classList.add('active');
    state.category = pill.dataset.category;
    renderLogs();
  });

  $('auditLogsList').addEventListener('click', (event) => {
    const row = event.target.closest('.audit-row[data-log-id]');
    if (!row) return;
    const log = state.logs.find((entry) => entry.id === row.dataset.logId);
    if (log) openDetailModal(log);
  });

  $('closeDetailBtn').addEventListener('click', closeDetailModal);
  $('detailModal').addEventListener('click', (event) => {
    if (event.target === $('detailModal')) closeDetailModal();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('detailModal').hidden) {
      closeDetailModal();
    }
  });

  $('copyMetadataBtn').addEventListener('click', async () => {
    if (!state.selectedLog) return;
    const text = JSON.stringify(state.selectedLog.metadata || {}, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      showToast('تم نسخ البيانات');
    } catch {
      showToast('تعذر النسخ التلقائي');
    }
  });

  async function initialize() {
    let redirecting = false;
    try {
      const verified = await window.BidayaAuthGuard.getVerifiedContext();
      if (!verified || verified.context.role !== 'admin') {
        redirecting = true;
        window.location.replace('index.html');
        return;
      }

      document.documentElement.classList.remove('auth-pending', 'page-loading');
      document.documentElement.removeAttribute('aria-busy');
      setupInfiniteScroll();
      await Promise.all([loadLookups(), loadKpiCounts()]);
      await loadAuditLogs({ reset: true });
    } catch (error) {
      console.error('Unable to initialize audit logs page:', error);
      showError('تعذر التحقق من الصلاحيات أو تحميل السجل.');
    } finally {
      if (!redirecting) {
        document.documentElement.classList.remove('auth-pending', 'page-loading');
        document.documentElement.removeAttribute('aria-busy');
      }
    }
  }

  applyTheme(state.dark);
  initialize();
})();
