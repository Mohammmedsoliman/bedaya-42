(() => {
  let token = window.location.hash.slice(1);
  const status = document.getElementById('inviteStatus');
  const details = document.getElementById('inviteDetails');
  const form = document.getElementById('acceptInviteForm');
  const submitButton = document.getElementById('acceptInviteButton');
  const errorMessage = document.getElementById('inviteError');
  let invitation = null;

  document.documentElement.setAttribute(
    'data-theme',
    localStorage.getItem('bidaya_theme') === 'dark' ? 'dark' : 'light'
  );
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);

  function setStatus(message, isError = false) {
    status.textContent = message;
    status.classList.toggle('step-error', isError);
    status.classList.toggle('invite-status', !isError);
    status.setAttribute('role', isError ? 'alert' : 'status');
  }

  async function request(action, payload = {}) {
    const response = await fetch(
      `${window.SUPABASE_CONFIG.url}/functions/v1/family-invitations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: window.SUPABASE_CONFIG.publishableKey
        },
        body: JSON.stringify({ action, token, ...payload })
      }
    );
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || 'تعذر التحقق من الدعوة');
      error.status = response.status;
      throw error;
    }
    return result.data;
  }

  async function loadInvitation() {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      setStatus('رابط الدعوة غير صحيح أو منتهي الصلاحية.', true);
      return;
    }

    try {
      invitation = await request('inspect');
      document.getElementById('inviteeName').textContent = invitation.invitee_name;
      document.getElementById('inviteUnit').textContent = invitation.unit_number;
      document.getElementById('inviteMemberType').textContent =
        invitation.member_type === 'owner' ? 'مالك' : 'مستأجر';
      details.hidden = false;
      form.hidden = false;
      setStatus('الدعوة صالحة. أنشئ كلمة المرور لإكمال انضمامك.');
    } catch (error) {
      console.error('Could not load family invitation:', error);
      setStatus(
        error.status === 410
          ? 'انتهت صلاحية الدعوة أو تم استخدامها بالفعل. اطلب رابطًا جديدًا من صاحب الشقة.'
          : 'تعذر التحقق من الدعوة الآن. حاول مرة أخرى لاحقًا.',
        true
      );
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorMessage.textContent = '';
    const password = document.getElementById('invitePassword').value;
    const confirmation = document.getElementById('invitePasswordConfirm').value;
    if (password.length < 6 || password.length > 128) {
      errorMessage.textContent = 'كلمة المرور يجب أن تكون من 6 إلى 128 حرفًا.';
      return;
    }
    if (password !== confirmation) {
      errorMessage.textContent = 'كلمتا المرور غير متطابقتين.';
      return;
    }

    submitButton.disabled = true;
    try {
      await request('accept', { password });
      token = '';
      document.getElementById('invitePassword').value = '';
      document.getElementById('invitePasswordConfirm').value = '';
      form.hidden = true;
      details.hidden = true;
      document.getElementById('inviteSuccess').hidden = false;
      document.getElementById('inviteSuccessText').textContent =
        `تم إنشاء حسابك لشقة ${invitation.unit_number}. سجّل الدخول باستخدام رقم الشقة واسم الحساب: ${invitation.unit_number} | ${invitation.invitee_name}`;
      const loginUrl = new URL('./auth.html', window.location.href);
      loginUrl.searchParams.set('unit', invitation.unit_number);
      loginUrl.searchParams.set('name', invitation.invitee_name);
      document.getElementById('inviteLoginLink').href = loginUrl.href;
      setStatus('تم قبول الدعوة بنجاح.');
    } catch (error) {
      console.error('Could not accept family invitation:', error);
      errorMessage.textContent = error.status === 409 || error.status === 410
        ? 'انتهت صلاحية الدعوة أو تم استخدامها بالفعل. اطلب رابطًا جديدًا من صاحب الشقة.'
        : 'تعذر إكمال إنشاء الحساب الآن. حاول مرة أخرى لاحقًا.';
      submitButton.disabled = false;
    }
  });

  loadInvitation();
})();
