(() => {
  if (!('serviceWorker' in navigator)) return;

  const hadController = Boolean(navigator.serviceWorker.controller);
  let registration = null;
  let updatePending = false;
  let reloading = false;
  let updateInterval = null;

  function reloadForUpdate() {
    if (
      !hadController ||
      !updatePending ||
      reloading ||
      document.visibilityState !== 'visible'
    ) return;

    reloading = true;
    window.location.reload();
  }

  function checkForUpdates() {
    if (!registration || document.visibilityState !== 'visible') return;
    registration.update().catch((error) => {
      console.warn('Unable to check for app updates:', error);
    });
  }

  function startPeriodicChecks() {
    if (updateInterval === null) {
      updateInterval = window.setInterval(checkForUpdates, 5 * 60 * 1000);
    }
  }

  function stopPeriodicChecks() {
    if (updateInterval !== null) {
      window.clearInterval(updateInterval);
      updateInterval = null;
    }
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    updatePending = true;
    reloadForUpdate();
  });

  document.addEventListener('visibilitychange', () => {
    checkForUpdates();
    reloadForUpdate();
  });
  window.addEventListener('pageshow', () => {
    checkForUpdates();
    reloadForUpdate();
    startPeriodicChecks();
  });
  window.addEventListener('pagehide', stopPeriodicChecks);

  const clientScript = document.currentScript;
  const clientScriptUrl = clientScript?.src || window.location.href;
  const serviceWorkerUrl = new URL('../../../sw.js', clientScriptUrl);

  navigator.serviceWorker.register(serviceWorkerUrl.href, {
    updateViaCache: 'none'
  }).then((activeRegistration) => {
    registration = activeRegistration;
    checkForUpdates();
    startPeriodicChecks();
  }).catch((error) => {
    console.error('Failed to register app service worker:', error);
  });
})();
