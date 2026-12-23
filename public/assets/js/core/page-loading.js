(() => {
  const root = document.documentElement;
  root.classList.add('page-loading');
  root.setAttribute('aria-busy', 'true');

  function finishLoading() {
    if (root.classList.contains('auth-pending') || root.classList.contains('guest-pending')) return;
    root.classList.remove('page-loading');
    root.removeAttribute('aria-busy');
  }

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target.closest('a[href]');
    if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return;

    const destination = new URL(anchor.href, window.location.href);
    if (destination.origin !== window.location.origin) return;
    if (destination.pathname === window.location.pathname &&
        destination.search === window.location.search) return;

    root.classList.add('page-loading');
    root.setAttribute('aria-busy', 'true');
  });

  window.addEventListener('beforeunload', () => {
    root.classList.add('page-loading');
    root.setAttribute('aria-busy', 'true');
  });

  window.setTimeout(() => {
    if (!root.classList.contains('auth-pending') && !root.classList.contains('guest-pending')) {
      finishLoading();
    }
  }, 8000);

  document.addEventListener('DOMContentLoaded', finishLoading, { once: true });
  window.addEventListener('pageshow', finishLoading);
})();
