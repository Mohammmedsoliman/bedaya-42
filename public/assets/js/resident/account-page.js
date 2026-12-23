(() => {
  const client = window.BidayaAuthGuard?.client;
  const list = document.getElementById('familyList');
  if (!client || !list) return;

  const themeButton = document.getElementById('themeBtn');
  const wizard = document.getElementById('addWizardOverlay');
  const wizardForm = document.getElementById('addFamilyForm');
  const openWizardButton = document.getElementById('openWizardBtn');
  const familyRoleNote = document.getElementById('familyRoleNote');
  const historyCard = document.getElementById('familyInvitationHistoryCard');
  const memberNameInput = document.getElementById('memberName');
  const stepSubmitButton = document.getElementById('stepNextBtn');
  const stepSubmitText = document.getElementById('stepNextText');
  const invitationResult = document.getElementById('wizardInviteResult');
  let isDark = localStorage.getItem('bidaya_theme') === 'dark';
  let overview = null;
  let currentStep = 1;
  let memberName = '';
  let selectedMemberType = 'owner';
  let invitationCreated = false;
  let creatingInvitation = false;

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    if (themeButton) {
      const icon = isDark ? 'sun' : 'moon';
      const label = isDark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن';
      themeButton.setAttribute('aria-label', label);
      themeButton.setAttribute('title', label);
      themeButton.innerHTML = `<i data-lucide="${icon}" style="width:19px;height:19px;stroke-width:1.9;"></i>`;
    }
    if (window.lucide) window.lucide.createIcons();
  }

  function showMessage(container, message, isError = false) {
    container.replaceChildren();
    const item = document.createElement('div');
    item.className = isError ? 'step-error' : 'empty-state';
    item.setAttribute('role', isError ? 'alert' : 'status');
    item.textContent = message;
    container.append(item);
  }

  function showToast(message) {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.add('show');
    window.clearTimeout(toast._timer);
    toast._timer = window.setTimeout(() => toast.classList.remove('show'), 2400);
  }

  function memberTypeLabel(type) {
    return type === 'owner' ? 'فرد من العيلة' : 'مأجر';
  }

  function invitationStatus(invitation) {
    if (invitation.revoked_at) return 'ملغاة';
    if (invitation.accepted_at) return 'تم قبولها';
    if (new Date(invitation.expires_at).getTime() <= Date.now()) return 'منتهية الصلاحية';
    return 'بانتظار القبول';
  }

  function normalizeInvitationName(name) {
    return name.trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function formatDate(value) {
    return new Date(value).toLocaleString('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short'
    });
  }

  function invitationPageUrl(value) {
    try {
      const token = new URL(value, window.location.href).hash.slice(1);
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
        console.error('Family invitation URL does not contain a valid token');
        return null;
      }
      const inviteUrl = new URL('./family-invite.html', window.location.href);
      inviteUrl.hash = token;
      return inviteUrl.href;
    } catch (error) {
      console.error('Could not resolve family invitation page URL:', error);
      return null;
    }
  }

  function clearStepErrors() {
    [1, 2, 3].forEach((step) => {
      document.getElementById(`errStep${step}`).textContent = '';
    });
  }

  function updateStepUI() {
    const tags = { 1: 'الاسم', 2: 'الصفة', 3: 'رابط الدعوة' };
    document.getElementById('memberStepLabel').textContent = `خطوة ${currentStep} من 3`;
    document.getElementById('memberStepTag').textContent = tags[currentStep];

    document.querySelectorAll('.step-bar-seg').forEach((segment) => {
      segment.classList.toggle('active', Number(segment.dataset.seg) <= currentStep);
    });
    document.querySelectorAll('.add-step').forEach((step) => {
      step.classList.toggle('active', Number(step.dataset.step) === currentStep);
    });
    document.querySelectorAll('.role-card-btn').forEach((button) => {
      const selected = button.dataset.memberType === selectedMemberType;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });

    const firstName = memberName.split(/\s+/)[0] || '';
    document.getElementById('rolePrompt').textContent =
      currentStep === 2 && firstName ? `${firstName} ده صفته إيه؟` : 'صفته إيه؟';
    document.getElementById('invitePrompt').textContent =
      firstName ? `جهز رابط دعوة لـ ${firstName}` : 'باقي خطوة واحدة';
    const backButton = document.getElementById('stepBackBtn');
    backButton.style.visibility =
      currentStep === 1 || invitationCreated ? 'hidden' : 'visible';
    backButton.disabled = creatingInvitation;
    stepSubmitText.textContent = creatingInvitation
      ? 'جاري إنشاء الرابط...'
      : invitationCreated
        ? 'إغلاق'
        : currentStep === 3
          ? 'إنشاء رابط الدعوة'
          : 'التالي';
    stepSubmitButton.disabled = creatingInvitation;
    const submitIcon = stepSubmitButton.querySelector('[data-lucide]');
    if (submitIcon) submitIcon.setAttribute('data-lucide', invitationCreated ? 'check' : 'arrow-left');
    document.getElementById('closeWizardBtn').disabled = creatingInvitation;
    if (window.lucide) window.lucide.createIcons();
  }

  function resetWizard() {
    currentStep = 1;
    memberName = '';
    selectedMemberType = 'owner';
    invitationCreated = false;
    creatingInvitation = false;
    wizardForm.reset();
    clearStepErrors();
    invitationResult.hidden = true;
    document.getElementById('wizardInviteUrl').value = '';
    document.getElementById('wizardInviteExpiry').textContent = '';
    document.getElementById('copyWizardInvite').textContent = 'نسخ الرابط';
    document.getElementById('wizardActions').hidden = false;
    updateStepUI();
  }

  function openWizard() {
    resetWizard();
    wizard.classList.add('open');
    document.body.style.overflow = 'hidden';
    window.setTimeout(() => memberNameInput.focus(), 100);
  }

  function closeWizard() {
    if (creatingInvitation) return;
    wizard.classList.remove('open');
    document.body.style.overflow = '';
    resetWizard();
    openWizardButton.focus();
  }

  function renderMembers(members, unitNumber) {
    list.replaceChildren();
    const count = new Intl.NumberFormat('ar-EG').format(members.length);
    document.getElementById('familyCountLabel').textContent = `${count} أعضاء`;
    if (!members.length) {
      showMessage(list, 'لا يوجد أعضاء نشطون مرتبطون بهذه الشقة.');
      return;
    }

    members.forEach((member) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      const details = document.createElement('div');
      details.className = 'list-left';
      const icon = document.createElement('div');
      icon.className = 'list-icon';
      const iconName = member.member_type === 'tenant' ? 'key-round' : 'user-round';
      icon.innerHTML = `<i data-lucide="${iconName}" style="width:18px;height:18px;stroke-width:1.85;"></i>`;

      const text = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'list-title';
      title.textContent = member.login_name || member.name;
      const subtitle = document.createElement('div');
      subtitle.className = 'list-sub';
      const accountType = member.is_primary ? 'الحساب الأساسي' : memberTypeLabel(member.member_type);
      subtitle.textContent = `شقة ${unitNumber} · ${accountType}`;
      text.append(title, subtitle);
      details.append(icon, text);
      row.append(details);
      if (member.can_remove) {
        const actions = document.createElement('div');
        actions.className = 'row-actions';
        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'btn-mini family-member-remove';
        removeButton.textContent = 'حذف';
        removeButton.setAttribute('aria-label', `حذف حساب ${member.name}`);
        removeButton.addEventListener('click', () => removeFamilyMember(member, removeButton));
        actions.append(removeButton);
        row.append(actions);
      }
      list.append(row);
    });

    if (window.lucide) window.lucide.createIcons();
  }

  async function removeFamilyMember(member, button) {
    const confirmed = window.confirm(
      `هل تريد حذف حساب ${member.name} نهائيًا؟ سيتم إنهاء عضويته وإلغاء تصاريح الضيوف التابعة له. لا يمكن التراجع عن ذلك.`
    );
    if (!confirmed) return;

    button.disabled = true;
    button.textContent = 'جاري الحذف...';
    try {
      const { data, error } = await client.functions.invoke('family-invitations', {
        body: {
          action: 'remove-member',
          member_login_name: member.login_name
        }
      });
      if (error) throw error;
      if (data?.data?.removed !== true) {
        throw new Error('Invalid family member removal response');
      }

      overview.members = overview.members.filter(
        (current) => current.login_name !== member.login_name
      );
      renderMembers(overview.members, overview.unit_number);
      showToast('تم حذف العضو وإلغاء تصاريح الضيوف التابعة له');

      try {
        await loadFamilyOverview();
      } catch (error) {
        console.error('Family member was removed, but the list could not be refreshed:', error);
        showToast('تم الحذف، لكن تعذر تحديث القائمة. أعد تحميل الصفحة.');
      }
    } catch (error) {
      console.error('Failed to remove family member:', error);
      button.disabled = false;
      button.textContent = 'حذف';
      const status = error.context?.status;
      showToast(status === 403
        ? 'الحذف متاح لصاحب الشقة للأعضاء الذين دعاهم فقط'
        : status === 404
          ? 'العضو غير موجود أو لم يعد مرتبطًا بالشقة'
          : 'تعذر حذف العضو. حاول مرة أخرى لاحقًا.');
    }
  }

  function renderInvitations(invitations) {
    const history = document.getElementById('familyInvitationHistory');
    history.replaceChildren();
    if (!invitations.length) {
      showMessage(history, 'لا توجد دعوات سابقة.');
      return;
    }

    invitations.forEach((invitation) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      const details = document.createElement('div');
      details.className = 'list-left';
      const text = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'list-title';
      title.textContent = invitation.invitee_name;
      const subtitle = document.createElement('div');
      subtitle.className = 'list-sub';
      subtitle.textContent =
        `${memberTypeLabel(invitation.member_type)} · ${invitationStatus(invitation)} · أُنشئت ${formatDate(invitation.created_at)}`;
      const expiry = document.createElement('div');
      expiry.className = 'list-sub';
      expiry.textContent = `انتهاؤها: ${formatDate(invitation.expires_at)}`;
      text.append(title, subtitle, expiry);
      details.append(text);
      row.append(details);
      const invitationUrl = invitation.invitation_url
        ? invitationPageUrl(invitation.invitation_url)
        : null;
      if (invitationUrl && invitationStatus(invitation) === 'بانتظار القبول') {
        const copyButton = document.createElement('button');
        copyButton.type = 'button';
        copyButton.className = 'btn-mini family-invite-copy';
        copyButton.textContent = 'نسخ الرابط';
        copyButton.addEventListener('click', () => copyInvitationLink(
          copyButton,
          invitationUrl
        ));
        row.append(copyButton);
        const expiresIn = new Date(invitation.expires_at).getTime() - Date.now();
        if (expiresIn > 0) setTimeout(() => renderInvitations(overview.invitations || []), expiresIn);
      }
      history.append(row);
    });
  }

  async function loadFamilyOverview() {
    const { data, error } = await client.functions.invoke('family-invitations', {
      body: { action: 'list' }
    });
    if (error) throw error;
    const familyData = data?.data;
    if (!familyData) throw new Error('Resident apartment family data is missing');
    overview = familyData;
    renderMembers(familyData.members || [], familyData.unit_number);

    const isPrimary = familyData.is_primary === true;
    openWizardButton.hidden = !isPrimary;
    historyCard.hidden = !isPrimary;
    familyRoleNote.hidden = isPrimary;
    if (isPrimary) renderInvitations(familyData.invitations || []);
  }

  async function findPendingInvitation(inviteeName) {
    await loadFamilyOverview();
    const normalizedName = normalizeInvitationName(inviteeName);
    return (overview.invitations || []).find((invitation) =>
      normalizeInvitationName(invitation.invitee_name) === normalizedName &&
      invitationStatus(invitation) === 'بانتظار القبول' &&
      typeof invitation.invitation_url === 'string'
    );
  }

  function invitationErrorMessage(error) {
    const status = error.context?.status;
    if (status === 409) return 'يوجد حساب نشط أو دعوة صالحة بهذا الاسم بالفعل.';
    if (status === 403) return 'إنشاء الدعوات متاح للحساب الأساسي المسجل للشقة فقط.';
    return 'تعذر إنشاء الدعوة الآن. حاول مرة أخرى لاحقًا.';
  }

  async function createInvitation() {
    const { data, error } = await client.functions.invoke('family-invitations', {
      body: {
        action: 'create',
        invitee_name: memberName,
        member_type: selectedMemberType
      }
    });
    if (error) {
      const failure = new Error(invitationErrorMessage(error));
      failure.status = error.context?.status;
      throw failure;
    }

    const created = data?.data;
    if (!created?.invitation_url || !created?.expires_at) {
      throw new Error('استجابة إنشاء الدعوة غير مكتملة. حاول مرة أخرى.');
    }

    showInvitationResult({
      id: created.invitation_id,
      invitee_name: memberName,
      member_type: selectedMemberType,
      created_at: new Date().toISOString(),
      expires_at: created.expires_at,
      invitation_url: created.invitation_url,
      accepted_at: null,
      revoked_at: null
    });
  }

  function showInvitationResult(invitation, isExisting = false) {
    const invitationUrl = invitationPageUrl(invitation.invitation_url);
    if (!invitationUrl) {
      throw new Error('تعذر تجهيز رابط الدعوة. حاول مرة أخرى.');
    }
    document.getElementById('wizardInviteUrl').value = invitationUrl;
    document.getElementById('wizardInviteExpiry').textContent =
      `صالح حتى ${formatDate(invitation.expires_at)}`;
    document.getElementById('wizardInviteResultTitle').textContent = isExisting
      ? 'رابط الدعوة الصالحة'
      : 'رابط الدعوة جاهز';
    invitationResult.hidden = false;
    if (!isExisting) {
      overview.invitations = [invitation, ...(overview.invitations || [])];
      renderInvitations(overview.invitations);
    }
    invitationCreated = true;
    document.getElementById('inviteHint').textContent =
      isExisting
        ? 'فيه دعوة صالحة بالاسم ده بالفعل؛ استخدم الرابط الحالي بدل إنشاء دعوة جديدة.'
        : 'أرسل الرابط للعضو؛ سيحدد كلمة مروره عند قبول الدعوة.';
    updateStepUI();
  }

  wizardForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (invitationCreated) {
      closeWizard();
      return;
    }
    if (creatingInvitation) return;

    clearStepErrors();
    if (currentStep === 1) {
      memberName = memberNameInput.value.trim().replace(/\s+/g, ' ');
      if (memberName.length < 2 || memberName.length > 80) {
        document.getElementById('errStep1').textContent = 'اكتب الاسم من حرفين إلى 80 حرفًا.';
        return;
      }
      currentStep = 2;
      updateStepUI();
      return;
    }

    if (currentStep === 2) {
      currentStep = 3;
      updateStepUI();
      return;
    }

    creatingInvitation = true;
    updateStepUI();
    try {
      await createInvitation();
    } catch (error) {
      if (error.status === 409) {
        try {
          const existingInvitation = await findPendingInvitation(memberName);
          if (existingInvitation) {
            showInvitationResult(existingInvitation, true);
            return;
          }
        } catch (refreshError) {
          console.error('Could not reload an existing invitation after a conflict:', refreshError);
        }
      }
      console.error('Failed to create family invitation:', error);
      document.getElementById('errStep3').textContent =
        error.message || 'تعذر إنشاء الدعوة الآن. حاول مرة أخرى لاحقًا.';
    } finally {
      creatingInvitation = false;
      updateStepUI();
    }
  });

  document.querySelectorAll('.role-card-btn').forEach((button) => {
    button.addEventListener('click', () => {
      selectedMemberType = button.dataset.memberType;
      updateStepUI();
    });
  });

  document.getElementById('stepBackBtn').addEventListener('click', () => {
    if (currentStep > 1 && !creatingInvitation) {
      currentStep -= 1;
      clearStepErrors();
      updateStepUI();
    }
  });

  openWizardButton.addEventListener('click', openWizard);
  document.getElementById('closeWizardBtn').addEventListener('click', closeWizard);
  wizard.addEventListener('click', (event) => {
    if (event.target === wizard) closeWizard();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && wizard.classList.contains('open')) closeWizard();
  });

  document.getElementById('copyWizardInvite').addEventListener('click', async () => {
    const linkInput = document.getElementById('wizardInviteUrl');
    await copyInvitationLink(document.getElementById('copyWizardInvite'), linkInput.value, linkInput);
  });

  async function copyInvitationLink(button, invitationUrl, fallbackInput) {
    try {
      await navigator.clipboard.writeText(invitationUrl);
      button.textContent = 'تم النسخ';
    } catch (error) {
      console.error('Could not copy family invitation link:', error);
      if (fallbackInput) {
        fallbackInput.focus();
        fallbackInput.select();
        document.getElementById('errStep3').textContent =
          'تعذر النسخ تلقائيًا. حدّد الرابط وانسخه يدويًا.';
      } else {
        showToast('تعذر نسخ الرابط تلقائيًا. افتح الدعوة وحاول مرة أخرى.');
      }
    }
  }

  if (themeButton) {
    themeButton.addEventListener('click', () => {
      isDark = !isDark;
      localStorage.setItem('bidaya_theme', isDark ? 'dark' : 'light');
      applyTheme();
    });
  }

  resetWizard();
  applyTheme();
  window.BidayaAuthGuard.requireResident()
    .then((verified) => verified ? loadFamilyOverview() : null)
    .catch((error) => {
      console.error('Failed to load resident apartment family:', error);
      showMessage(list, 'تعذر تحميل بيانات العائلة. تحقق من الاتصال ثم أعد المحاولة.', true);
    });
})();
