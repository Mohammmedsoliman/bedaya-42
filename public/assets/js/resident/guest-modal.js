(() => {
  const client = window.BidayaAuthGuard?.client;
  const config = window.SUPABASE_CONFIG;
  const list = document.getElementById('guestList');
  const count = document.getElementById('guestCountSub');
  const sheet = document.getElementById('guestSheet');
  const quickToggle = document.getElementById('guestQuickToggle');
  if (!client || !config?.url || !config?.publishableKey || !list || !sheet) return;

  const style = document.createElement('style');
  style.textContent = `
    .guest-modal-message { padding: 18px 8px; color: var(--muted); text-align: center; font-size: 13px; }
    .guest-modal-error { color: #e5484d; }
    .guest-modal-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .guest-modal-name { font-size: 14px; font-weight: 800; }
    .guest-modal-meta { margin-top: 4px; color: var(--muted); font-size: 12px; line-height: 1.5; }
    .guest-modal-actions { display: flex; gap: 6px; flex-shrink: 0; }
  `;
  document.head.append(style);

  const cacheTtlMs = 60_000;
  let residentReady = false;
  let modalOpened = false;
  let loadingPromise = null;
  let loadedAt = 0;
  let passes = [];

  function showToast(message) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._guestModalTimer);
    toast._guestModalTimer = setTimeout(() => toast.classList.remove('show'), 2800);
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

  function setMessage(message, isError = false, retry = false) {
    list.replaceChildren();
    const wrapper = document.createElement('div');
    wrapper.className = `guest-modal-message${isError ? ' guest-modal-error' : ''}`;
    wrapper.textContent = message;
    list.append(wrapper);
    if (retry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn-mini';
      button.textContent = 'إعادة المحاولة';
      button.style.margin = '0 auto 12px';
      button.addEventListener('click', () => loadPasses(true));
      list.append(button);
    }
  }

  async function api(action, values = {}) {
    const { data: { session }, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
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
      throw new Error('تعذر الاتصال بخدمة تصاريح الضيوف.');
    }

    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const messages = {
        401: 'انتهت جلسة الدخول. سجّل الدخول مرة أخرى.',
        403: 'الحساب لا يملك صلاحية إدارة تصاريح هذه الشقة.',
        409: 'تعذر التفعيل؛ لا يمكن أن يزيد عدد التصاريح النشطة على ٢٥.',
        503: 'حدث خطأ مؤقت في خدمة التصاريح. حاول مرة أخرى.'
      };
      throw new Error(messages[response.status] || 'تعذر تحميل تصاريح الضيوف.');
    }
    if (!result || !Object.prototype.hasOwnProperty.call(result, 'data')) {
      throw new Error('استجابة خدمة التصاريح غير صالحة.');
    }
    return result.data;
  }

  function createRevokeAction(pass) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-mini';
    button.textContent = 'إلغاء';
    button.addEventListener('click', async () => {
      if (!window.confirm('هل تريد إلغاء تصريح هذا الضيف نهائيًا؟')) return;
      button.disabled = true;
      try {
        await api('revoke', { pass_id: pass.id });
        passes = passes.filter((item) => item.id !== pass.id);
        loadedAt = Date.now();
        renderPasses();
        showToast('تم إلغاء الدعوة.');
      } catch (error) {
        button.disabled = false;
        showToast(error.message || 'تعذر تحديث التصريح.');
      }
    });
    return button;
  }

  async function copyLink(link) {
    try {
      await navigator.clipboard.writeText(link);
      showToast('تم نسخ رابط الدعوة.');
    } catch {
      const input = document.createElement('textarea');
      input.value = link;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.append(input);
      input.select();
      const copied = document.execCommand('copy');
      input.remove();
      showToast(copied ? 'تم نسخ رابط الدعوة.' : 'تعذر نسخ الرابط.');
    }
  }

  function renderPass(pass) {
    const state = getPassState(pass);
    const row = document.createElement('article');
    row.className = 'list-row';

    const content = document.createElement('div');
    content.style.minWidth = '0';
    const name = document.createElement('div');
    name.className = 'guest-modal-name';
    name.textContent = pass.guest_name || 'ضيف';
    const meta = document.createElement('div');
    meta.className = 'guest-modal-meta';
    const expiry = new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(new Date(pass.expires_at));
    meta.textContent = `${state.label} · ينتهي ${expiry}`;
    content.append(name, meta);

    const actions = document.createElement('div');
    actions.className = 'guest-modal-actions';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn-mini';
    copy.textContent = 'نسخ الرابط';
    copy.disabled = !pass.guest_link;
    copy.title = pass.guest_link
      ? 'نسخ رابط الدعوة'
      : 'الرابط غير متاح؛ أنشئ دعوة جديدة';
    if (pass.guest_link) copy.addEventListener('click', () => copyLink(pass.guest_link));
    actions.append(copy);
    if (!pass.revoked_at) actions.append(createRevokeAction(pass));
    row.append(content, actions);
    return row;
  }

  function renderPasses() {
    const activeCount = passes.filter((pass) => getPassState(pass).active).length;
    const changeableCount = passes.filter((pass) => getPassState(pass).toggleable).length;
    if (count) count.textContent = `${activeCount} تصريح نشط`;
    if (quickToggle) {
      quickToggle.checked = activeCount > 0;
      quickToggle.disabled = changeableCount === 0;
    }
    if (!passes.length) {
      setMessage('لا توجد تصاريح ضيوف لهذه الشقة حتى الآن.');
      return;
    }
    list.replaceChildren(...passes.map(renderPass));
  }

  async function loadPasses(force = false) {
    if (!residentReady) return;
    if (loadingPromise) return loadingPromise;
    if (!force && loadedAt && Date.now() - loadedAt < cacheTtlMs) {
      renderPasses();
      return;
    }

    setMessage('جارٍ تحميل تصاريح الضيوف…');
    if (count) count.textContent = 'جارٍ تحميل التصاريح…';
    loadingPromise = (async () => {
      try {
        const result = await api('list');
        passes = result.passes;
        loadedAt = Date.now();
        renderPasses();
      } catch (error) {
        if (count) count.textContent = 'تعذر تحميل التصاريح';
        if (quickToggle) {
          quickToggle.checked = false;
          quickToggle.disabled = true;
        }
        setMessage(error.message || 'تعذر تحميل تصاريح الضيوف.', true, true);
      } finally {
        loadingPromise = null;
      }
    })();
    return loadingPromise;
  }

  document.getElementById('openGuestBtn')?.addEventListener('click', () => {
    modalOpened = true;
    loadPasses();
  });
  window.addEventListener('resident-account-ready', () => {
    residentReady = true;
    if (modalOpened) loadPasses(true);
  }, { once: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && residentReady) loadPasses();
  });
  quickToggle?.addEventListener('change', async () => {
    const desiredActive = quickToggle.checked;
    quickToggle.disabled = true;
    try {
      await api('set-all-active', { active: desiredActive });
      const disabledAt = desiredActive ? null : new Date().toISOString();
      passes = passes.map((pass) => getPassState(pass).toggleable
        ? { ...pass, disabled_at: disabledAt }
        : pass);
      loadedAt = Date.now();
      renderPasses();
      showToast(desiredActive ? 'تم تفعيل التصاريح الصالحة.' : 'تم إيقاف كل التصاريح النشطة.');
    } catch (error) {
      quickToggle.checked = !desiredActive;
      quickToggle.disabled = passes.every((pass) => !getPassState(pass).toggleable);
      showToast(error.message || 'تعذر تحديث تصاريح الضيوف.');
    }
  });
})();
