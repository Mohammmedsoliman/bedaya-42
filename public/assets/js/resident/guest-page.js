(() => {
  const $ = (id) => document.getElementById(id);
  const client = window.BidayaAuthGuard?.client;
  const config = window.SUPABASE_CONFIG;
  let passes = [];
  let selectedDuration = 'once';
  let isDark = localStorage.getItem('bidaya_theme') === 'dark';

  function showToast(message) {
    const toast = $('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove('show'), 2800);
  }

  function applyTheme(dark) {
    isDark = dark;
    localStorage.setItem('bidaya_theme', dark ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    const button = $('themeBtn');
    if (button) {
      const icon = dark ? 'sun' : 'moon';
      const label = dark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
      button.innerHTML = `<i data-lucide="${icon}" style="width:19px;height:19px;stroke-width:1.9;"></i>`;
      window.lucide?.createIcons();
    }
  }

  function errorMessage(status) {
    const messages = {
      401: 'انتهت جلسة الدخول. سجّل الدخول مرة أخرى.',
      403: 'الحساب لا يملك صلاحية إدارة تصاريح هذه الشقة.',
      404: 'التصريح غير متاح؛ ربما أُلغي أو انتهت صلاحيته.',
      409: 'وصلت للحد الأقصى وهو ٢٥ تصريحًا نشطًا للشقة.',
      503: 'حدث خطأ مؤقت في خدمة التصاريح. حاول مرة أخرى بعد قليل.'
    };
    return messages[status] || 'تعذر إكمال الطلب. حاول مرة أخرى.';
  }

  async function api(action, values = {}) {
    const { data: { session }, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw new Error('تعذر التحقق من جلسة الدخول.');
    if (!session) throw new Error('انتهت جلسة الدخول. سجّل الدخول مرة أخرى.');

    let response;
    try {
      response = await fetch(`${config.url}/functions/v1/guest-passes`, {
        method: 'POST',
        headers: {
          apikey: config.publishableKey,
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ action, ...values })
      });
    } catch {
      throw new Error('تعذر الاتصال بخدمة التصاريح. تحقق من نشر الدالة وإعداد CORS.');
    }

    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(errorMessage(response.status));
    if (!result || !Object.prototype.hasOwnProperty.call(result, 'data')) {
      throw new Error('استجابة خدمة التصاريح غير صالحة.');
    }
    return result.data;
  }

  function getPassState(pass) {
    if (pass.revoked_at) return { label: 'ملغي', active: false, toggleable: false };
    if (new Date(pass.expires_at).getTime() <= Date.now()) {
      return { label: 'منتهي', active: false, toggleable: false };
    }
    if (pass.max_uses !== null && pass.uses_count >= pass.max_uses) {
      return { label: 'مستخدم', active: false, toggleable: false };
    }
    if (pass.disabled_at) return { label: 'متوقف', active: false, toggleable: true };
    return { label: 'نشط', active: true, toggleable: true };
  }

  function getDuration(pass) {
    if (pass.max_uses === 1) return 'دخول لمرة واحدة';
    const minutes = Math.max(1, Math.round(
      (new Date(pass.expires_at).getTime() - new Date(pass.created_at).getTime()) / 60000
    ));
    if (minutes % 1440 === 0) return `${minutes / 1440} يوم`;
    if (minutes % 60 === 0) return `${minutes / 60} ساعة`;
    return `${minutes} دقيقة`;
  }

  function formatDate(value) {
    return new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(new Date(value));
  }

  function createButton(label, className, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  function renderPass(pass) {
    const state = getPassState(pass);
    const row = document.createElement('div');
    row.className = 'list-row';
    row.style.flexDirection = 'column';
    row.style.alignItems = 'stretch';
    row.style.gap = '10px';

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
    const details = document.createElement('div');
    details.className = 'list-left';
    const icon = document.createElement('div');
    icon.className = 'list-icon';
    const qrIcon = document.createElement('i');
    qrIcon.dataset.lucide = 'qr-code';
    qrIcon.style.cssText = 'width:18px;height:18px;stroke-width:1.85;';
    icon.append(qrIcon);

    const text = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'list-title';
    name.textContent = pass.guest_name || 'ضيف';
    const metadata = document.createElement('div');
    metadata.className = 'list-sub';
    metadata.textContent = `المعرف: ${pass.id.slice(0, 8).toUpperCase()} · المدة: ${getDuration(pass)} · ${state.label} · ينتهي ${formatDate(pass.expires_at)}`;
    text.append(name, metadata);
    details.append(icon, text);

    const actions = document.createElement('div');
    actions.className = 'row-actions';
    if (!pass.revoked_at) {
      const remove = createButton('حذف', 'btn-mini danger', async () => {
        remove.disabled = true;
        try {
          await api('revoke', { pass_id: pass.id });
          passes = passes.filter((item) => item.id !== pass.id);
          renderPasses();
          showToast('تم إلغاء التصريح.');
        } catch (error) {
          showToast(error.message || 'تعذر إلغاء التصريح.');
          remove.disabled = false;
        }
      });
      actions.append(remove);
    }
    header.append(details, actions);
    row.append(header);

    const shareRow = document.createElement('div');
    shareRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--bg);border:1px solid var(--line);border-radius:12px;padding:8px 12px;';
    const linkText = document.createElement('span');
    linkText.dir = 'ltr';
    linkText.style.cssText = 'font-size:12px;color:var(--ink-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const link = pass.guest_link;
    linkText.textContent = link || 'رابط هذا التصريح القديم غير متاح؛ أنشئ تصريحًا جديدًا.';
    shareRow.append(linkText);
    const copyButton = createButton(link ? 'نسخ الرابط' : 'الرابط غير متاح', 'btn-mini', async () => {
      if (link) {
        try {
          await navigator.clipboard.writeText(link);
          showToast('تم نسخ رابط الضيف.');
        } catch {
          const input = document.createElement('textarea');
          input.value = link;
          input.style.position = 'fixed';
          input.style.opacity = '0';
          document.body.append(input);
          input.select();
          const copied = document.execCommand('copy');
          input.remove();
          showToast(copied ? 'تم نسخ رابط الضيف.' : 'تعذر النسخ التلقائي.');
        }
      }
    });
    copyButton.disabled = !link;
    copyButton.style.cssText = 'height:30px;padding:0 10px;flex-shrink:0;';
    shareRow.append(copyButton);
    row.append(shareRow);
    return row;
  }

  function renderPasses() {
    const list = $('guestsList');
    const count = $('guestsCountLabel');
    const activeCount = passes.filter((pass) => getPassState(pass).active).length;
    count.textContent = `${activeCount} تصاريح نشطة`;
    if (!passes.length) {
      list.className = 'empty-state';
      list.textContent = 'لا يوجد ضيوف مضافين حالياً';
      return;
    }
    list.className = '';
    list.replaceChildren(...passes.map(renderPass));
    window.lucide?.createIcons();
  }

  async function loadPasses() {
    const list = $('guestsList');
    const count = $('guestsCountLabel');
    list.replaceChildren();
    list.textContent = 'جارٍ تحميل التصاريح…';
    try {
      const result = await api('list');
      passes = result.passes;
      $('integrationNotice').textContent = result.gate_available
        ? 'التصاريح مرتبطة بقاعدة البيانات. طلبات فتح البوابة تُرسل عبر وحدة التحكم.'
        : 'التصاريح تُحفظ في قاعدة البيانات. التحكم الفعلي بالبوابة غير متصل حتى إعداد وحدة تحكم موثوقة.';
      renderPasses();
    } catch (error) {
      count.textContent = 'تعذر تحميل التصاريح';
      list.className = 'empty-state';
      list.textContent = error.message || 'تعذر تحميل التصاريح.';
      $('integrationNotice').textContent = 'تحقق من تسجيل الدخول ونشر قاعدة البيانات ودالة التصاريح.';
    }
  }

  function getDurationRequest() {
    if (selectedDuration === 'once') return { duration_minutes: 1440, max_uses: 1 };
    if (selectedDuration === '6h') return { duration_minutes: 360, max_uses: null };
    if (selectedDuration === '24h') return { duration_minutes: 1440, max_uses: null };

    const value = Number($('customDurationValue').value);
    const unit = $('customDurationUnit').value;
    const multiplier = { minutes: 1, hours: 60, days: 1440 }[unit];
    const durationMinutes = value * multiplier;
    if (!Number.isInteger(value) || value < 1 || durationMinutes > 10080) {
      throw new Error('المدة المخصصة يجب أن تكون صحيحة ولا تتجاوز ٧ أيام.');
    }
    return { duration_minutes: durationMinutes, max_uses: null };
  }

  $('durationChips').querySelectorAll('.duration-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('durationChips').querySelectorAll('.duration-chip')
        .forEach((item) => item.classList.remove('active'));
      chip.classList.add('active');
      selectedDuration = chip.dataset.duration;
      $('customDurationWrap').style.display = selectedDuration === 'custom' ? 'block' : 'none';
      if (selectedDuration === 'custom') $('customDurationValue').focus();
    });
  });

  $('themeBtn').addEventListener('click', () => applyTheme(!isDark));

  $('addGuestForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = $('guestName').value.trim();
    if (!name) return;

    const submitButton = $('createPassButton');
    const originalContent = submitButton.innerHTML;
    submitButton.disabled = true;
    submitButton.textContent = 'جارٍ إنشاء التصريح…';
    try {
      const duration = getDurationRequest();
      const result = await api('create', {
        guest_name: name,
        ...duration
      });
      const link = new URL('guest.html', window.location.href);
      link.hash = result.token;
      passes.unshift({
        id: result.pass.pass_id,
        guest_name: result.pass.guest_name,
        expires_at: result.pass.expires_at,
        created_at: result.pass.created_at,
        revoked_at: null,
        disabled_at: null,
        max_uses: result.pass.max_uses,
        uses_count: 0,
        guest_link: link.href
      });
      $('guestName').value = '';
      $('customDurationValue').value = '';
      renderPasses();
      showToast('تم إنشاء التصريح. انسخ الرابط وشاركه مع الضيف.');
    } catch (error) {
      showToast(error.message || 'تعذر إنشاء التصريح.');
    } finally {
      submitButton.disabled = false;
      submitButton.innerHTML = originalContent;
      window.lucide?.createIcons();
    }
  });

  document.addEventListener('DOMContentLoaded', async () => {
    applyTheme(isDark);
    if (!client || !config?.url || !config?.publishableKey) {
      $('guestsList').className = 'empty-state';
      $('guestsList').textContent = 'إعدادات الاتصال غير متاحة.';
      $('integrationNotice').textContent = 'تعذر الاتصال بإعدادات Supabase.';
      return;
    }
    try {
      const resident = await window.BidayaAuthGuard.requireResident();
      if (resident) await loadPasses();
    } catch (error) {
      window.BidayaAuthGuard.failClosed(error);
    }
  }, { once: true });
})();
