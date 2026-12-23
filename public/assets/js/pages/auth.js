const supabaseClient = window.BidayaAuthGuard.client;

const MAX_SIGNUP_APARTMENTS = 10;
const TOTAL_STEPS = 6;
const state = {
  dark: localStorage.getItem('bidaya_theme') === 'dark',
  signupStep: 1,
  signupData: {
    ownsMultipleUnits: null,
    name: '',
    firstName: '',
    units: [''],
    phone: '',
    pass: '',
    secret: ''
  }
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2400);
}

function applyTheme(isDark) {
  state.dark = isDark;
  localStorage.setItem('bidaya_theme', isDark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');

  const iconName = isDark ? 'sun' : 'moon';
  const label = isDark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';

  [$('loginThemeBtn'), $('signupThemeBtn'), $('onbThemeBtn')].forEach((btn) => {
    if (!btn) return;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.innerHTML = `<i data-lucide="${iconName}" style="width:19px;height:19px;stroke-width:1.9;"></i>`;
  });
  lucide.createIcons();
}

/* Onboarding Logic */
const TOTAL_ONB = 3;
let onbStep = 1;

function updateOnbUI() {
  document.querySelectorAll('.onb-slide').forEach((el) => {
    el.classList.toggle('active', Number(el.dataset.onb) === onbStep);
  });
  document.querySelectorAll('.onb-dot').forEach((dot) => {
    dot.classList.toggle('active', Number(dot.dataset.dot) === onbStep);
  });
  const isLast = onbStep === TOTAL_ONB;
  $('onbNextText').textContent = isLast ? 'ابدأ وسجّل حسابك' : 'التالي';
  $('onbLoginShortcut').style.display = isLast ? 'inline-flex' : 'none';
  lucide.createIcons();
}

function closeOnboarding(goToSignup) {
  localStorage.setItem('bidaya_onboarded', 'true');
  $('onboardingOverlay').classList.remove('open');
  if (goToSignup) {
    openSignup();
  }
}

$('onbNextBtn').addEventListener('click', () => {
  if (onbStep < TOTAL_ONB) {
    onbStep += 1;
    updateOnbUI();
  } else {
    closeOnboarding(true);
  }
});

$('onbSkipBtn').addEventListener('click', () => closeOnboarding(false));
$('onbLoginShortcut').addEventListener('click', () => closeOnboarding(false));
$('onbThemeBtn').addEventListener('click', () => applyTheme(!state.dark));

document.querySelectorAll('.onb-dot').forEach((dot) => {
  dot.addEventListener('click', () => {
    onbStep = Number(dot.dataset.dot);
    updateOnbUI();
  });
});

function openSignup() {
  state.signupStep = 1;
  state.signupData = {
    ownsMultipleUnits: null,
    name: '',
    firstName: '',
    units: [''],
    phone: '',
    pass: '',
    secret: ''
  };
  $('suName').value = '';
  $('suPhone').value = '';
  $('suPass').value = '';
  $('suPassConfirm').value = '';
  $('suSecret').value = '';
  updateApartmentOwnershipChoices();
  renderSignupApartmentFields();
  $('loginView').classList.add('hidden');
  $('signupView').classList.remove('hidden');
  $('signupForm').style.display = 'block';
  $('signupProgressWrap').style.display = 'block';
  $('signupLoginRow').style.display = 'flex';
  $('signupSuccessBox').style.display = 'none';
  clearSignupErrors();
  updateSignupStepUI();
}

function backToLogin() {
  $('signupView').classList.add('hidden');
  $('loginView').classList.remove('hidden');
}

function clearSignupErrors() {
  ['suOwnershipError', 'suNameError', 'suUnitError', 'suPhoneError', 'suPassError', 'suSecretError'].forEach((id) => {
    $(id).textContent = '';
  });
}

function updateApartmentOwnershipChoices() {
  const isSingleUnit = state.signupData.ownsMultipleUnits === false;
  const isMultipleUnits = state.signupData.ownsMultipleUnits === true;
  $('singleApartmentChoice').classList.toggle('active', isSingleUnit);
  $('singleApartmentChoice').setAttribute('aria-pressed', String(isSingleUnit));
  $('multipleApartmentChoice').classList.toggle('active', isMultipleUnits);
  $('multipleApartmentChoice').setAttribute('aria-pressed', String(isMultipleUnits));
}

function readSignupApartmentNumbers() {
  return state.signupData.units.map((_, index) => {
    const input = $(`suUnit${index}`);
    return input ? input.value.trim() : '';
  });
}

function renderSignupApartmentFields() {
  const fields = $('suApartmentFields');
  fields.innerHTML = state.signupData.units.map((_, index) => `
    <div class="signup-apartment-row">
      <div>
        <label class="field-label" for="suUnit${index}">رقم الشقة ${index + 1}</label>
        <input class="field-input signup-apartment-input" id="suUnit${index}" type="text"
          inputmode="numeric" maxlength="32" placeholder="مثال: 12" autocomplete="off">
      </div>
      ${index > 0 ? `
        <button type="button" class="signup-remove-apartment" data-remove-apartment="${index}"
          aria-label="حذف الشقة ${index + 1}">
          <i data-lucide="trash-2" aria-hidden="true"></i>
        </button>
      ` : ''}
    </div>
  `).join('');

  state.signupData.units.forEach((unit, index) => {
    const input = $(`suUnit${index}`);
    if (input) input.value = unit;
  });

  $('suAddApartmentBtn').hidden = state.signupData.ownsMultipleUnits !== true;
  $('suAddApartmentBtn').disabled = state.signupData.units.length >= MAX_SIGNUP_APARTMENTS;
  $('suApartmentCount').textContent =
    `${state.signupData.units.length} من ${MAX_SIGNUP_APARTMENTS} شقق بحد أقصى`;
  lucide.createIcons();
}

function setApartmentOwnership(ownsMultipleUnits) {
  state.signupData.ownsMultipleUnits = ownsMultipleUnits;
  state.signupData.units = [''];
  updateApartmentOwnershipChoices();
  renderSignupApartmentFields();
  $('suOwnershipError').textContent = '';
}

$('singleApartmentChoice').addEventListener('click', () => setApartmentOwnership(false));
$('multipleApartmentChoice').addEventListener('click', () => setApartmentOwnership(true));

$('suAddApartmentBtn').addEventListener('click', () => {
  if (state.signupData.ownsMultipleUnits !== true ||
    state.signupData.units.length >= MAX_SIGNUP_APARTMENTS) return;

  state.signupData.units = readSignupApartmentNumbers();
  state.signupData.units.push('');
  renderSignupApartmentFields();
  $(`suUnit${state.signupData.units.length - 1}`).focus();
});

$('suApartmentFields').addEventListener('click', (event) => {
  const removeButton = event.target.closest('[data-remove-apartment]');
  if (!removeButton) return;

  const index = Number(removeButton.dataset.removeApartment);
  const apartmentNumbers = readSignupApartmentNumbers();
  if (!Number.isInteger(index) || index < 1 || index >= apartmentNumbers.length) return;

  apartmentNumbers.splice(index, 1);
  state.signupData.units = apartmentNumbers;
  renderSignupApartmentFields();
});

function updateSignupStepUI() {
  const step = state.signupStep;
  const tags = {
    1: 'الاسم',
    2: 'عدد الشقق',
    3: 'أرقام الشقق',
    4: 'رقم التليفون',
    5: 'الباسورد',
    6: 'تفعيل الحساب'
  };
  $('signupStepLabel').textContent = `خطوة ${step} من ${TOTAL_STEPS}`;
  $('signupStepTag').textContent = tags[step];

  document.querySelectorAll('.signup-bar-seg').forEach((seg) => {
    seg.classList.toggle('active', Number(seg.dataset.seg) <= step);
  });

  document.querySelectorAll('.signup-step').forEach((el) => {
    el.classList.toggle('active', Number(el.dataset.step) === step);
  });

  $('suNextBtnText').textContent = step === TOTAL_STEPS ? 'تفعيل الحساب' : 'التالي';
  $('suBackBtn').style.visibility = step === 1 ? 'hidden' : 'visible';

  setTimeout(() => {
    const focusMap = {
      1: 'suName',
      2: 'singleApartmentChoice',
      3: 'suUnit0',
      4: 'suPhone',
      5: 'suPass',
      6: 'suSecret'
    };
    const el = $(focusMap[step]);
    if (el) el.focus();
  }, 60);
  lucide.createIcons();
}

function validateSignupStep() {
  clearSignupErrors();
  const step = state.signupStep;
  if (step === 1) {
    const val = $('suName').value.trim().replace(/\s+/g, ' ');
    const words = val.split(' ').filter(Boolean);
    if (words.length < 2) {
      $('suNameError').textContent = 'اكتب اسمك ثنائي على الأقل (مثال: محمود علي)';
      return false;
    }
    state.signupData.name = val;
    state.signupData.firstName = words[0];
    return true;
  }
  if (step === 2) {
    if (state.signupData.ownsMultipleUnits === null) {
      $('suOwnershipError').textContent = 'اختار شقة واحدة أو أكتر من شقة للمتابعة';
      return false;
    }
    return true;
  }
  if (step === 3) {
    const apartmentNumbers = readSignupApartmentNumbers();
    if (state.signupData.ownsMultipleUnits && apartmentNumbers.length < 2) {
      $('suUnitError').textContent = 'ضيف رقم الشقة الثانية أو ارجع واختار شقة واحدة';
      return false;
    }
    if (apartmentNumbers.length > MAX_SIGNUP_APARTMENTS) {
      $('suUnitError').textContent = `يمكن تسجيل ${MAX_SIGNUP_APARTMENTS} شقق كحد أقصى`;
      return false;
    }

    const unitPattern = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,30}[A-Za-z0-9])?$/;
    if (apartmentNumbers.some((unit) => !unitPattern.test(unit))) {
      $('suUnitError').textContent = 'اكتب رقم صحيح لكل شقة أو احذف الحقل الفارغ';
      return false;
    }
    if (new Set(apartmentNumbers.map((unit) => unit.toLowerCase())).size !== apartmentNumbers.length) {
      $('suUnitError').textContent = 'تأكد إن أرقام الشقق مختلفة';
      return false;
    }

    state.signupData.units = apartmentNumbers;
    return true;
  }
  if (step === 4) {
    const val = $('suPhone').value.trim().replace(/\s+/g, '');
    if (!/^01[0125]\d{8}$/.test(val)) {
      $('suPhoneError').textContent = 'اكتب رقم تليفون مصري صحيح (11 رقم يبدأ بـ 01)';
      return false;
    }
    state.signupData.phone = val;
    return true;
  }
  if (step === 5) {
    const p1 = $('suPass').value;
    const p2 = $('suPassConfirm').value;
    if (p1.length < 6) {
      $('suPassError').textContent = 'الباسورد لازم يكون 6 حروف أو أرقام على الأقل';
      return false;
    }
    if (p1 !== p2) {
      $('suPassError').textContent = 'الباسوردين مش متطابقين، جرب تاني';
      return false;
    }
    state.signupData.pass = p1;
    return true;
  }
  if (step === 6) {
    const code = $('suSecret').value.trim();
    if (code.length < 4) {
      $('suSecretError').textContent = 'اكتب الكود السري الموجود في جروب الواتساب';
      return false;
    }
    state.signupData.secret = code;
    return true;
  }
  return true;
}

function redirectToIndex() {
  const requestedPath = new URLSearchParams(window.location.search).get('next') || 'index.html';
  const allowedPaths = new Set([
    'index.html',
    'gustes.html',
    'family.html',
    'guide.html',
    'admin/index.html'
  ]);
  const targetPath = requestedPath.replace(/^\/+/, '').split(/[?#]/, 1)[0];
  window.location.replace(allowedPaths.has(targetPath) ? requestedPath : 'index.html');
}

function unitAuthEmail(unitNumber) {
  return `unit-${unitNumber.trim().toLowerCase()}@login.bedaya.invalid`;
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const loginIdentifier = window.BidayaAccountIdentity.parseLoginIdentifier($('loginUnit').value);
  const password = $('loginPass').value;

  if (!loginIdentifier || !password) {
    showToast('اكتب رقم شقة صحيح واسم الحساب للأعضاء، ثم كلمة المرور');
    return;
  }

  let email;
  try {
    email = loginIdentifier.accountName
      ? await window.BidayaAccountIdentity.familyAuthEmail(
        loginIdentifier.unitNumber,
        loginIdentifier.accountName
      )
      : unitAuthEmail(loginIdentifier.unitNumber);
  } catch (error) {
    console.error('Could not prepare account login identifier:', error);
    showToast('تعذر تجهيز بيانات تسجيل الدخول');
    return;
  }

  const { error } = await supabaseClient.auth.signInWithPassword({
    email,
    password
  });
  if (error) {
    showToast(error.message === 'Invalid login credentials'
      ? 'رقم الشقة أو كلمة المرور غير صحيحة'
      : 'تعذر تسجيل الدخول');
    return;
  }

  const { data: context, error: contextError } = await supabaseClient.rpc('get_my_context');
  if (contextError || !context) {
    await supabaseClient.auth.signOut();
    showToast('تم تسجيل الدخول، لكن ملف الحساب غير جاهز بعد');
    return;
  }
  if (context.profile_status === 'suspended') {
    await supabaseClient.auth.signOut();
    showToast('تم تعليق هذا الحساب');
    return;
  }
  if (context.role === 'admin') {
    window.location.replace('admin/index.html');
    return;
  }
  if (context.role !== 'user') {
    await supabaseClient.auth.signOut();
    showToast('لا توجد صلاحية نشطة لهذا الحساب');
    return;
  }

  if (typeof context.apartment_id !== 'string') {
    await supabaseClient.auth.signOut();
    showToast('لا توجد شقة نشطة مرتبطة بهذا الحساب؛ تواصل مع الإدارة');
    return;
  }

  redirectToIndex();
});

$('faceIdBtn').addEventListener('click', async () => {
  const { data } = await supabaseClient.auth.getSession();
  if (!data.session) {
    showToast('لا توجد جلسة نشطة');
    return;
  }
  showToast('تم العثور على جلسة Supabase صالحة');
  window.location.href = 'index.html';
});

$('forgotPassBtn').addEventListener('click', () => {
  showToast('لإعادة تعيين كلمة المرور، تواصل مع إدارة العمارة');
});

$('goSignupBtn').addEventListener('click', openSignup);
$('goLoginBtn').addEventListener('click', backToLogin);

$('suBackBtn').addEventListener('click', () => {
  if (state.signupStep > 1) {
    state.signupStep -= 1;
    clearSignupErrors();
    updateSignupStepUI();
  }
});

$('signupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!validateSignupStep()) return;

  if (state.signupStep < TOTAL_STEPS) {
    state.signupStep += 1;
    updateSignupStepUI();
    return;
  }

  const { error } = await supabaseClient.functions.invoke('auth-admin', {
    body: {
      action: 'register',
      apartment_numbers: state.signupData.units,
      full_name: state.signupData.name,
      phone_number: state.signupData.phone,
      password: state.signupData.pass,
      signup_code: state.signupData.secret
    }
  });

  if (error) {
    const status = error.context?.status;
    const message = status === 403
      ? 'كود التفعيل غير صحيح'
      : status === 409
        ? 'رقم شقة واحد أو أكثر غير مضاف للنظام أو سبق التسجيل به؛ راجع الأرقام أو تواصل مع الإدارة'
        : status === 400
          ? 'راجع بيانات التسجيل وحاول مرة أخرى'
          : 'تعذر إنشاء الحساب الآن؛ حاول لاحقًا';
    $('suSecretError').textContent = message;
    showToast(message);
    return;
  }

  const newUser = {
    firstName: state.signupData.firstName,
    units: state.signupData.units
  };

  $('signupForm').style.display = 'none';
  $('signupProgressWrap').style.display = 'none';
  $('signupLoginRow').style.display = 'none';
  $('signupSuccessSub').textContent = newUser.units.length === 1
    ? `تم إنشاء الحساب يا ${newUser.firstName}. سجّل الدخول برقم الشقة وكلمة المرور.`
    : `تم إنشاء حسابات الشقق ${newUser.units.join(' و ')} يا ${newUser.firstName}. ` +
      'كل شقة لها دخول مستقل؛ استخدم رقم الشقة وكلمة المرور نفسها.';
  $('signupSuccessBox').style.display = 'block';
  lucide.createIcons();
});

document.querySelectorAll('[data-toggle-pass]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const inp = $(btn.dataset.togglePass);
    const isPass = inp.type === 'password';
    inp.type = isPass ? 'text' : 'password';
    btn.innerHTML = `<i data-lucide="${isPass ? 'eye-off' : 'eye'}" style="width:18px;height:18px;stroke-width:1.85;"></i>`;
    lucide.createIcons();
  });
});

$('loginThemeBtn').addEventListener('click', () => applyTheme(!state.dark));
$('signupThemeBtn').addEventListener('click', () => applyTheme(!state.dark));

applyTheme(state.dark);

const requestedUnit = new URLSearchParams(window.location.search).get('unit');
const requestedName = new URLSearchParams(window.location.search).get('name');
if (requestedUnit && requestedName) {
  $('loginUnit').value = `${requestedUnit} | ${requestedName}`;
}

if (!localStorage.getItem('bidaya_onboarded')) {
  $('onboardingOverlay').classList.add('open');
  updateOnbUI();
}

