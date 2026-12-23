(() => {
  const config = window.SUPABASE_CONFIG;
  if (!window.supabase || !config?.url || !config?.publishableKey) {
    throw new Error('Supabase authentication configuration is unavailable');
  }

  const client = window.bidayaSupabase || window.supabase.createClient(
    config.url,
    config.publishableKey,
    { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }
  );
  window.bidayaSupabase = client;

  let redirecting = false;
  let residentValidationPromise = null;
  const REQUEST_TIMEOUT_MS = 8000;

  function withTimeout(promise, message = 'تعذر الاتصال بخادم التطبيق.') {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = window.setTimeout(() => {
        const error = new Error(message);
        error.name = 'RequestTimeoutError';
        reject(error);
      }, REQUEST_TIMEOUT_MS);
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
      window.clearTimeout(timer);
    });
  }

  function redirectToLogin() {
    if (/(?:^|\/)auth\.html$/i.test(window.location.pathname)) return;

    redirecting = true;
    const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const url = new URL('./auth.html', window.location.href);
    url.searchParams.set('next', next);
    window.location.replace(url.href);
  }

  async function getVerifiedContext() {
    const { data: { session }, error: sessionError } = await withTimeout(
      client.auth.getSession(),
      'انتهت مهلة التحقق من جلسة الدخول.'
    );
    if (sessionError) throw sessionError;
    if (!session) return null;

    const user = session.user;
    if (!user?.id) return null;

    const { data: context, error: contextError } = await withTimeout(
      client.rpc('get_my_context'),
      'انتهت مهلة تحميل صلاحيات الحساب.'
    );
    if (contextError) {
      if (contextError.status === 401) {
        const { error } = await client.auth.signOut();
        if (error) throw error;
        return null;
      }
      throw contextError;
    }
    if (
      !context ||
      context.user_id !== user.id ||
      context.profile_status !== 'active'
    ) {
      const { error } = await client.auth.signOut();
      if (error) throw error;
      return null;
    }

    return { user, context };
  }

  function requireResident() {
    if (residentValidationPromise) return residentValidationPromise;

    const validation = (async () => {
      const verified = await getVerifiedContext();
      if (!verified) {
        redirectToLogin();
        return null;
      }

      if (verified.context.role !== 'user') {
        if (verified.context.role === 'admin') {
          redirecting = true;
          window.location.replace('./admin/index.html');
          return null;
        }
        redirectToLogin();
        return null;
      }

      if (typeof verified.context.apartment_id !== 'string') {
        await client.auth.signOut();
        redirectToLogin();
        return null;
      }

      return { ...verified, apartmentId: verified.context.apartment_id };
    })();

    residentValidationPromise = validation;
    const clearValidation = () => {
      if (residentValidationPromise === validation) residentValidationPromise = null;
    };
    validation.then(clearValidation, clearValidation);
    return validation;
  }

  function finishResidentValidation() {
    delete document.documentElement.dataset.authGuardFailed;
    document.documentElement.classList.remove('auth-pending', 'page-loading');
    document.documentElement.removeAttribute('aria-busy');
  }

  function handlePageShow(event) {
    if (!event.persisted) return;

    redirecting = false;
    if (document.documentElement.dataset.authGuardFailed === 'true') {
      window.location.reload();
      return;
    }

    if (document.documentElement.dataset.authRoute !== 'resident') return;

    document.documentElement.classList.add('auth-pending', 'page-loading');
    document.documentElement.setAttribute('aria-busy', 'true');
    return requireResident()
      .then((verified) => {
        if (verified) finishResidentValidation();
      })
      .catch(failClosed);
  }

  function failClosed(error) {
    if (redirecting) return;
    console.error('Authentication guard failed:', error);
    document.documentElement.dataset.authGuardFailed = 'true';
    if (document.visibilityState === 'hidden') return;

    document.documentElement.classList.remove('auth-pending', 'page-loading');
    document.documentElement.removeAttribute('aria-busy');
    document.body.replaceChildren();

    const main = document.createElement('main');
    main.dir = 'rtl';
    main.lang = 'ar';
    main.style.cssText = 'font: 18px sans-serif; max-width: 34rem; margin: 15vh auto; padding: 1.5rem; text-align: center;';

    const message = document.createElement('p');
    message.textContent = 'تعذر التحقق من صلاحية الدخول. تحقق من اتصال الإنترنت ثم أعد المحاولة.';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'إعادة المحاولة';
    retry.style.cssText = 'font: inherit; padding: .7rem 1.2rem; cursor: pointer;';
    retry.addEventListener('click', () => window.location.reload());

    main.append(message, retry);
    document.body.append(main);
  }

  window.BidayaAuthGuard = Object.freeze({
    client,
    getVerifiedContext,
    requireResident,
    failClosed
  });

  window.addEventListener('pageshow', handlePageShow);

  if (document.documentElement.dataset.authRoute === 'resident') {
    document.addEventListener('DOMContentLoaded', () => {
      requireResident()
        .then((verified) => {
          if (verified) finishResidentValidation();
        })
        .catch(failClosed);
    }, { once: true });
  }
})();
