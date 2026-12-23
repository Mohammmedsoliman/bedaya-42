(() => {
  const client = window.BidayaAuthGuard?.client;
  if (!client) return;

  const existingList = document.getElementById('alertsList');
  const list = existingList || document.createElement('div');
  const notifications = [];
  let userId = null;
  let channel = null;
  let unreadCount = 0;

  const style = document.createElement('style');
  style.textContent = `
    .resident-notification-item {
      padding: 12px 2px;
      border-bottom: 1px solid var(--line, #e5e7eb);
    }
    .resident-notification-item:last-child { border-bottom: 0; }
    .resident-notification-item.unread { border-right: 3px solid #20a477; padding-right: 9px; }
    .resident-notification-title { font-weight: 800; font-size: 14px; }
    .resident-notification-body { margin-top: 4px; color: var(--ink-soft, #4b4f56); font-size: 13px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
    .resident-notification-time { margin-top: 5px; color: var(--muted, #858b96); font-size: 11px; }
    .resident-notification-empty { padding: 22px 8px; color: var(--muted, #858b96); text-align: center; font-size: 13px; }
    .resident-notification-error { padding: 14px 8px; color: #e5484d; text-align: center; font-size: 13px; }
  `;
  document.head.append(style);

  function showToast(message) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._residentNotificationTimer);
    toast._residentNotificationTimer = setTimeout(() => toast.classList.remove('show'), 3200);
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
  }

  function render() {
    unreadCount = notifications.filter((notification) => !notification.read_at).length;
    ['alertNavDot', 'sideAlertDot'].forEach((id) => {
      const dot = document.getElementById(id);
      if (dot) dot.style.display = unreadCount ? 'block' : 'none';
    });

    if (!notifications.length) {
      list.replaceChildren();
      const empty = document.createElement('div');
      empty.className = 'resident-notification-empty';
      empty.textContent = 'لا توجد إشعارات حتى الآن';
      list.append(empty);
      return;
    }

    list.replaceChildren(...notifications.map((notification) => {
      const row = document.createElement('article');
      row.className = `resident-notification-item${notification.read_at ? '' : ' unread'}`;

      const title = document.createElement('div');
      title.className = 'resident-notification-title';
      title.textContent = notification.title;

      const body = document.createElement('div');
      body.className = 'resident-notification-body';
      body.textContent = notification.body;

      const time = document.createElement('div');
      time.className = 'resident-notification-time';
      time.textContent = formatDate(notification.created_at);

      row.append(title, body, time);
      return row;
    }));
  }

  function renderError() {
    list.replaceChildren();
    const error = document.createElement('div');
    error.className = 'resident-notification-error';
    error.textContent = 'تعذر تحميل الإشعارات. تحقق من الاتصال ثم أعد المحاولة.';
    list.append(error);
  }

  async function loadNotifications() {
    try {
      const { data, error } = await client
        .from('notifications')
        .select('id,type,title,body,metadata,read_at,created_at')
        .eq('recipient_id', userId)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) throw error;

      notifications.splice(0, notifications.length, ...(data || []));
      render();
      return true;
    } catch (error) {
      console.error('Failed to load resident notifications:', error);
      renderError();
      return false;
    }
  }

  async function markAllRead() {
    const unreadIds = notifications
      .filter((notification) => !notification.read_at)
      .map((notification) => notification.id);
    if (!unreadIds.length) return;

    const readAt = new Date().toISOString();
    try {
      const { error } = await client
        .from('notifications')
        .update({ read_at: readAt })
        .in('id', unreadIds)
        .is('read_at', null);

      if (error) throw error;

      notifications.forEach((notification) => {
        if (unreadIds.includes(notification.id)) notification.read_at = readAt;
      });
      render();
    } catch (error) {
      console.error('Failed to mark resident notifications as read:', error);
      showToast('تعذر تحديث حالة الإشعارات');
    }
  }

  async function initialize() {
    try {
      const verified = await window.BidayaAuthGuard.requireResident();
      if (!verified) return;
      userId = verified.user.id;
      await loadNotifications();

      channel = client
        .channel(`resident-notifications:${userId}`)
        .on('postgres_changes', {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${userId}`
        }, async (payload) => {
          const title = payload.new?.title;
          if (document.visibilityState === 'visible' && title) {
            showToast(`إشعار جديد: ${title}`);
          }
          await loadNotifications();
        })
        .subscribe((status) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.error('Resident notification realtime subscription failed:', status);
          }
        });
    } catch (error) {
      console.error('Failed to initialize resident notifications:', error);
      renderError();
    }
  }

  const markReadButton = document.getElementById('markReadBtn');
  if (markReadButton) markReadButton.addEventListener('click', markAllRead);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && userId) loadNotifications();
  });
  window.addEventListener('pagehide', () => {
    if (channel) client.removeChannel(channel);
  }, { once: true });

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
