(() => {
  const token = window.location.hash.slice(1);
  window.history.replaceState(null, document.title, window.location.pathname);

  const status = document.getElementById('status');
  const expiry = document.getElementById('expiry');
  const toggle = document.getElementById('gateSwitch');
  const config = window.SUPABASE_CONFIG;
  let maintenanceMode = false;
  let controllerAvailable = false;

  function finishLoading() {
    document.documentElement.classList.remove('guest-pending', 'page-loading');
    document.documentElement.removeAttribute('aria-busy');
  }

  async function api(action, values = {}) {
    let response;
    try {
      response = await fetch(`${config.url}/functions/v1/guest-passes`, {
        method: 'POST',
        headers: {
          apikey: config.publishableKey,
          Authorization: `Bearer ${config.publishableKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ action, ...values })
      });
    } catch {
      throw new Error('تعذر الاتصال بخدمة التصاريح.');
    }

    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error('Guest pass request failed');
      error.status = response.status;
      throw error;
    }
    if (!result || !Object.prototype.hasOwnProperty.call(result, 'data')) {
      throw new Error('Invalid guest pass response');
    }
    return result.data;
  }

  function showInvalidPass() {
    status.textContent = 'هذا الرابط غير صالح أو انتهت صلاحيته.';
    toggle.disabled = true;
  }

  toggle.addEventListener('click', async () => {
    const wasChecked = toggle.getAttribute('aria-checked') === 'true';
    const command = maintenanceMode || wasChecked ? 'close' : 'open';
    toggle.disabled = true;
    status.textContent = 'جارٍ إرسال الطلب إلى وحدة التحكم…';

    try {
      await api('gate', { token, command });
      toggle.setAttribute('aria-checked', String(command === 'open'));
      status.textContent = command === 'open'
        ? 'استلمت وحدة التحكم طلب الفتح. هذا لا يؤكد حالة البوابة الفعلية.'
        : 'استلمت وحدة التحكم طلب الإغلاق. هذا لا يؤكد حالة البوابة الفعلية.';
    } catch (error) {
      toggle.setAttribute('aria-checked', String(wasChecked));
      if (error.status === 404) {
        status.textContent = 'التصريح غير صالح أو يوجد طلب جارٍ. انتظر قليلًا وحاول مجددًا.';
      } else if (error.status === 423) {
        maintenanceMode = true;
        controllerAvailable = true;
        toggle.setAttribute('aria-label', 'إرسال أمر إغلاق للبوابة أثناء الصيانة');
        status.textContent = 'وضع الصيانة مفعّل؛ الفتح متوقف. استخدم المفتاح لإرسال أمر إغلاق.';
      } else if (error.status === 502) {
        status.textContent = 'لم تؤكد وحدة التحكم استلام الطلب. انتظر قليلًا قبل إعادة المحاولة.';
      } else {
        status.textContent = 'تعذر إرسال الطلب إلى البوابة. تواصل مع مالك التصريح.';
      }
    } finally {
      toggle.disabled = !controllerAvailable;
    }
  });

  if (!token || !config?.url || !config?.publishableKey) {
    showInvalidPass();
    finishLoading();
    return;
  }

  api('inspect', { token }).then((result) => {
    controllerAvailable = typeof result.controller_available === 'boolean'
      ? result.controller_available
      : result.gate_available;
    maintenanceMode = result.maintenance_mode === true;
    expiry.textContent = `صالح حتى ${new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(new Date(result.expires_at))}`;
    expiry.hidden = false;

    if (maintenanceMode) {
      status.textContent = controllerAvailable
        ? 'وضع الصيانة مفعّل؛ الفتح متوقف. استخدم المفتاح لإرسال أمر إغلاق.'
        : 'وضع الصيانة مفعّل، ووحدة التحكم بالبوابة غير متصلة.';
      if (controllerAvailable) {
        toggle.setAttribute('aria-label', 'إرسال أمر إغلاق للبوابة أثناء الصيانة');
      }
      toggle.disabled = !controllerAvailable;
      finishLoading();
      return;
    }

    if (!result.gate_available) {
      status.textContent = 'التصريح صالح، لكن التحكم بالبوابة غير متصل حاليًا.';
      toggle.disabled = true;
      finishLoading();
      return;
    }

    status.textContent = 'التصريح صالح. استخدم المفتاح لإرسال طلب للبوابة.';
    toggle.disabled = false;
    finishLoading();
  }).catch((error) => {
    if (error.status === 404) {
      showInvalidPass();
      finishLoading();
      return;
    }
    status.textContent = 'تعذر التحقق من الرابط. تحقق من اتصال الإنترنت وحاول مجددًا.';
    toggle.disabled = true;
    finishLoading();
  });
})();
