(() => {
  localStorage.removeItem('bidaya_secret_code');
  localStorage.removeItem('bidaya_admin_gate_state');
  localStorage.removeItem('bidaya_maintenance_mode');

  const client = window.BidayaAuthGuard.client;
  const state = {
    dark: localStorage.getItem('bidaya_theme') === 'dark',
    settingsLoaded: false,
    saving: false,
    signupCodeConfigured: false,
    signupCodeNeedsReissue: false,
    signupCode: null,
    maintenanceMode: false
  };

  const $ = (id) => document.getElementById(id);

  async function getSignupCodeDiagnostic(error) {
    if (!(error?.context instanceof Response)) return null;

    try {
      const body = await error.context.clone().json();
      if (typeof body?.error_code !== 'string') return null;
      return {
        code: body.error_code,
        classification: typeof body.error_class === 'string' ? body.error_class : null
      };
    } catch {
      return null;
    }
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove('show'), 2600);
  }

  function showError(message) {
    const error = $('settingsError');
    error.textContent = message;
    error.hidden = false;
  }

  function clearError() {
    $('settingsError').hidden = true;
    $('settingsError').textContent = '';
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
    if (window.lucide) window.lucide.createIcons();
  }

  function renderSettings() {
    $('currentSecretCode').textContent = state.signupCode ??
      (state.signupCodeNeedsReissue ? 'غير متاح — عيّن كودًا جديدًا' : 'غير مضبوط');
    $('secretCodeHint').textContent = state.signupCodeNeedsReissue
      ? 'الكود الحالي حُفظ سابقًا كتجزئة فقط ولا يمكن استعادته. أعد إدخاله كما هو للحفاظ عليه، أو اختر كودًا جديدًا؛ بعد الحفظ سيظهر هنا ويُخزّن مشفّرًا.'
      : 'الكود يُستخدم للتحقق بتجزئة آمنة، وتُحفظ نسخة مشفّرة منه لعرضها للأدمن فقط.';
    $('maintenanceToggle').checked = state.maintenanceMode;
    $('maintRow').classList.toggle('active-maint', state.maintenanceMode);
    $('maintBadge').hidden = !state.maintenanceMode;
    $('maintenanceStatusText').textContent = state.maintenanceMode
      ? 'مفعّل — فتح البوابة متوقف مؤقتًا'
      : 'غير مفعّل — الخدمة تعمل بصورة طبيعية';

    const controlsEnabled = state.settingsLoaded && !state.saving;
    $('customSecretInput').disabled = !controlsEnabled;
    $('saveSecretBtn').disabled = !controlsEnabled;
    $('generateSecretBtn').disabled = !controlsEnabled;
    $('maintenanceToggle').disabled = !controlsEnabled;
    updateCodeActions();
    if (window.lucide) window.lucide.createIcons();
  }

  function updateCodeActions() {
    $('copySecretBtn').disabled = !state.settingsLoaded ||
      state.saving || !state.signupCode;
  }

  function generateRandomCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const randomBytes = crypto.getRandomValues(new Uint8Array(8));
    const suffix = Array.from(randomBytes, (byte) => alphabet[byte % alphabet.length]).join('');
    return `B42-${suffix}`;
  }

  async function loadSettings() {
    const { data: response, error } = await client.functions.invoke('auth-admin', {
      body: { action: 'get-signup-code' }
    });
    if (error) throw error;
    const data = response?.data;
    if (
      !data ||
      typeof data.signup_code_configured !== 'boolean' ||
      typeof data.signup_code_needs_reissue !== 'boolean' ||
      (data.signup_code !== null && typeof data.signup_code !== 'string') ||
      typeof data.maintenance_mode !== 'boolean'
    ) {
      throw new Error('Invalid admin settings response');
    }
    if (
      (data.signup_code !== null && !data.signup_code_configured) ||
      (data.signup_code_needs_reissue && !data.signup_code_configured) ||
      (data.signup_code_configured && data.signup_code === null && !data.signup_code_needs_reissue)
    ) {
      throw new Error('Inconsistent signup code settings response');
    }

    state.signupCodeConfigured = data.signup_code_configured;
    state.signupCodeNeedsReissue = data.signup_code_needs_reissue;
    state.signupCode = data.signup_code;
    state.maintenanceMode = data.maintenance_mode;
    state.settingsLoaded = true;
    renderSettings();
  }

  $('customSecretInput').addEventListener('input', updateCodeActions);

  $('generateSecretBtn').addEventListener('click', () => {
    $('customSecretInput').value = generateRandomCode();
    $('customSecretInput').dispatchEvent(new Event('input', { bubbles: true }));
    $('customSecretInput').focus();
  });

  $('copySecretBtn').addEventListener('click', async () => {
    const code = state.signupCode;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast('تم نسخ كود التسجيل');
    } catch (error) {
      console.error('Unable to copy signup code:', error);
      showError('تعذر نسخ الكود تلقائيًا. حدده وانسخه يدويًا.');
    }
  });

  $('customSecretForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = $('customSecretInput').value.trim();
    if (code.length < 4 || code.length > 128) {
      showError('يجب أن يتراوح طول الكود بين 4 و128 حرفًا.');
      return;
    }

    clearError();
    state.saving = true;
    renderSettings();
    try {
      const { data: response, error } = await client.functions.invoke('auth-admin', {
        body: {
          action: 'admin-set-signup-code',
          signup_code: code
        }
      });
      if (error) throw error;
      const saved = response?.data;
      if (
        !saved ||
        saved.signup_code_configured !== true ||
        saved.signup_code_needs_reissue !== false ||
        saved.signup_code !== code
      ) {
        throw new Error('Invalid signup code update response');
      }

      state.signupCodeConfigured = true;
      state.signupCodeNeedsReissue = false;
      state.signupCode = saved.signup_code;
      $('customSecretInput').value = '';
      showToast('تم تحديث كود التسجيل');
    } catch (error) {
      console.error('Unable to update signup code:', error);
      const errorDiagnostic = await getSignupCodeDiagnostic(error);
      const diagnostic = errorDiagnostic
        ? ` (رمز التشخيص: ${errorDiagnostic.code}${errorDiagnostic.classification
          ? ` / ${errorDiagnostic.classification}`
          : ''})`
        : '';
      showError(`تعذر تحديث كود التسجيل. لم يتم تأكيد حفظ التغيير؛ أعد المحاولة.${diagnostic}`);
    } finally {
      state.saving = false;
      renderSettings();
    }
  });

  $('maintenanceToggle').addEventListener('change', async (event) => {
    const requestedMode = event.target.checked;
    const previousMode = state.maintenanceMode;
    clearError();
    state.saving = true;
    renderSettings();
    try {
      const { data, error } = await client.rpc('admin_set_maintenance_mode', {
        input_enabled: requestedMode
      });
      if (error) throw error;
      if (!data || data.maintenance_mode !== requestedMode) {
        throw new Error('Invalid maintenance mode response');
      }

      state.maintenanceMode = data.maintenance_mode;
      showToast(requestedMode
        ? 'تم تفعيل وضع الصيانة: فتح البوابة متوقف'
        : 'تم إيقاف وضع الصيانة');
    } catch (error) {
      console.error('Unable to update maintenance mode:', error);
      state.maintenanceMode = previousMode;
      showError('تعذر حفظ وضع الصيانة. أُعيد المفتاح إلى الحالة السابقة.');
    } finally {
      state.saving = false;
      renderSettings();
    }
  });

  $('themeBtn').addEventListener('click', () => applyTheme(!state.dark));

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
      await loadSettings();
    } catch (error) {
      console.error('Unable to load admin settings:', error);
      showError('تعذر تحميل الإعدادات من قاعدة البيانات. أعد تحميل الصفحة أو تحقق من الاتصال.');
    } finally {
      if (!redirecting) {
        document.documentElement.classList.remove('auth-pending', 'page-loading');
        document.documentElement.removeAttribute('aria-busy');
      }
    }
  }

  applyTheme(state.dark);
  renderSettings();
  initialize();
})();
