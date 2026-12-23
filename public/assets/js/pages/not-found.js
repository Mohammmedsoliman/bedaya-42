const themeBtn = document.getElementById('themeBtn');
let isDark = localStorage.getItem('bidaya_theme') === 'dark';

function applyTheme(dark) {
  isDark = dark;
  localStorage.setItem('bidaya_theme', dark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  const iconName = dark ? 'sun' : 'moon';
  const label = dark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';
  themeBtn.setAttribute('aria-label', label);
  themeBtn.setAttribute('title', label);
  themeBtn.innerHTML = `<i data-lucide="${iconName}" style="width:19px;height:19px;stroke-width:1.9;"></i>`;
  lucide.createIcons();
}

themeBtn.addEventListener('click', () => applyTheme(!isDark));
applyTheme(isDark);
