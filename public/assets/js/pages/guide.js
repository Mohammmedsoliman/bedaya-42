const directoryData = [
  {
    category: 'إدارة',
    title: 'الإدارة والأمن',
    items: [
      { name: 'أمن البوابة الرئيسية', desc: 'متاح على مدار 24 ساعة', phone: '01001234567', icon: 'shield-check' },
      { name: 'إدارة كمبوند بداية', desc: 'يومياً من 9 ص حتى 5 م', phone: '01209876543', icon: 'building-2' },
      { name: 'اتحاد ملاك عمارة ٤٢', desc: 'للمقترحات والشكاوى الخاصة بالعمارة', phone: '01112223344', icon: 'users' },
      { name: 'حارس العمارة', desc: 'استلام الطلبات والخدمات اليومية', phone: '01099887766', icon: 'user-check' }
    ]
  },
  {
    category: 'صيانة',
    title: 'الصيانة والمرافق',
    items: [
      { name: 'صيانة الأسانسير', desc: 'دعم فني وأعطال طارئة', phone: '01055443322', icon: 'arrow-up-down' },
      { name: 'صيانة الكهرباء والإنارة', desc: 'أعطال اللوحة الرئيسية والمواتير', phone: '01233445566', icon: 'zap' },
      { name: 'صيانة السباكة والمياه', desc: 'موتور المياه والمواسير العمومية', phone: '01155667788', icon: 'droplets' },
      { name: 'صيانة البوابة الإلكترونية', desc: 'أعطال القفل الذكي والكاميرات', phone: '01066778899', icon: 'wrench' }
    ]
  },
  {
    category: 'طوارئ',
    title: 'أرقام الطوارئ',
    items: [
      { name: 'الإسعاف', desc: 'الخط الساخن للطوارئ الطبية', phone: '123', icon: 'heart-pulse' },
      { name: 'النجدة', desc: 'الشرطة وخدمات الأمن العام', phone: '122', icon: 'siren' },
      { name: 'الدفاع المدني والإطفاء', desc: 'طوارئ الحرائق والإنقاذ', phone: '180', icon: 'flame' },
      { name: 'طوارئ الغاز الطبيعي', desc: 'الإبلاغ عن أي تسريب غاز', phone: '129', icon: 'alert-triangle' }
    ]
  }
];

let isDark = localStorage.getItem('bidaya_theme') === 'dark';
let activeCat = 'all';

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2200);
}

function applyTheme(dark) {
  isDark = dark;
  localStorage.setItem('bidaya_theme', dark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  const btn = $('themeBtn');
  if (btn) {
    const iconName = dark ? 'sun' : 'moon';
    const label = dark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.innerHTML = `<i data-lucide="${iconName}" style="width:19px;height:19px;stroke-width:1.9;"></i>`;
  }
  lucide.createIcons();
}

function copyNumber(num) {
  const textarea = document.createElement('textarea');
  textarea.value = num;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
    showToast(`تم نسخ الرقم ${num}`);
  } catch (err) {
    showToast('تعذر النسخ التلقائي');
  }
  document.body.removeChild(textarea);
}

function renderDirectory() {
  const sections = activeCat === 'all'
    ? directoryData
    : directoryData.filter((s) => s.category === activeCat);

  $('directoryContainer').innerHTML = sections.map((sec) => `
    <section class="card" aria-label="${sec.title}">
      <div class="section-head">
        <h2 class="section-title">${sec.title}</h2>
        <span class="section-count">${sec.items.length} أرقام</span>
      </div>
      ${sec.items.map((item) => `
        <div class="list-row">
          <div class="list-left">
            <div class="list-icon">
              <i data-lucide="${item.icon}" style="width:19px;height:19px;stroke-width:1.85;"></i>
            </div>
            <div>
              <div class="list-title">${item.name}</div>
              <div class="list-sub">${item.desc}</div>
              <span class="phone-num" dir="ltr">${item.phone}</span>
            </div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn-action" onclick="copyNumber('${item.phone}')">
              <i data-lucide="copy" style="width:14px;height:14px;"></i>
              <span>نسخ</span>
            </button>
            <a href="tel:${item.phone}" class="btn-action primary">
              <i data-lucide="phone" style="width:14px;height:14px;"></i>
              <span>اتصال</span>
            </a>
          </div>
        </div>
      `).join('')}
    </section>
  `).join('');

  lucide.createIcons();
}

$('categoryFilters').querySelectorAll('.filter-pill').forEach((pill) => {
  pill.addEventListener('click', () => {
    $('categoryFilters').querySelectorAll('.filter-pill').forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    activeCat = pill.dataset.cat;
    renderDirectory();
  });
});

$('themeBtn').addEventListener('click', () => applyTheme(!isDark));

applyTheme(isDark);
renderDirectory();
