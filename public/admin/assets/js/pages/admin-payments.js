(() => {
  const $ = (id) => document.getElementById(id);
  const client = window.BidayaAuthGuard?.client;
  const now = new Date();
  const currentMonthKey =
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  let billingMonth = `${currentMonthKey}-01`;
  let billingMonthLabel = new Date(now.getFullYear(), now.getMonth(), 1)
    .toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
  let loadRequestId = 0;
  const state = {
    dark: localStorage.getItem('bidaya_theme') === 'dark',
    units: [],
    filter: 'all',
    searchQuery: '',
    pendingApartmentIds: new Set(),
    feeGroups: [],
    maintenanceAmount: 350,
    editingExpense: null,
    apartmentSearchQuery: '',
    expenseBusy: false,
    loading: true
  };

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char]);
  }

  function formatCurrency(amount) {
    return `${Number(amount).toLocaleString('en-US', {
      maximumFractionDigits: 2
    })} ج.م`;
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove('show'), 2600);
  }

  function showError(message) {
    const error = $('adminPaymentsError');
    error.textContent = message;
    error.hidden = false;
  }

  function clearError() {
    const error = $('adminPaymentsError');
    error.textContent = '';
    error.hidden = true;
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

  function getFilteredUnits() {
    const query = state.searchQuery.trim().toLocaleLowerCase();
    return state.units.filter((unit) => {
      const matchesFilter = state.filter === 'paid'
        ? unit.feePaid
        : state.filter === 'due'
          ? !unit.feePaid
          : true;
      const matchesSearch = !query ||
        unit.unit.toLocaleLowerCase().includes(query) ||
        unit.owner.toLocaleLowerCase().includes(query);
      return matchesFilter && matchesSearch;
    });
  }

  function syncMonthControls() {
    const monthKey = billingMonth.slice(0, 7);
    const input = $('billingMonthInput');
    if (input) {
      input.value = monthKey;
      input.disabled = state.loading;
    }
    const prevBtn = $('prevMonthBtn');
    const nextBtn = $('nextMonthBtn');
    if (prevBtn) prevBtn.disabled = state.loading;
    if (nextBtn) nextBtn.disabled = state.loading;
    const resetBtn = $('currentMonthBtn');
    if (resetBtn) {
      resetBtn.hidden = monthKey === currentMonthKey;
      resetBtn.disabled = state.loading;
    }
  }

  function formatMonthLabel(monthKey) {
    const [yearStr, monthStr] = monthKey.split('-');
    return new Date(Number(yearStr), Number(monthStr) - 1, 1)
      .toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
  }

  function shiftMonthKey(monthKey, delta) {
    const [yearStr, monthStr] = monthKey.split('-');
    const d = new Date(Number(yearStr), Number(monthStr) - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  async function selectBillingMonth(monthKey) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) return;
    if (`${monthKey}-01` === billingMonth && !state.loading) return;

    billingMonth = `${monthKey}-01`;
    billingMonthLabel = formatMonthLabel(monthKey);
    if (state.editingExpense) {
      resetAdditionalExpenseForm();
    }
    clearError();
    syncMonthControls();
    try {
      await loadPayments();
    } catch (error) {
      console.error('Unable to load payments for selected month:', error);
      state.loading = false;
      renderAdminView();
      showError('تعذر تحميل بيانات الشهر المحدد من قاعدة البيانات. حاول مرة أخرى.');
    }
  }

  function renderAdminView() {
    const paidUnits = state.units.filter((unit) => unit.feePaid);
    const collected = paidUnits.reduce((total, unit) => total + unit.totalAmount, 0);
    const filtered = getFilteredUnits();
    $('kpiCollected').textContent = formatCurrency(collected);
    $('kpiPaidCount').textContent = paidUnits.length.toLocaleString('ar-EG');
    $('kpiDueCount').textContent =
      (state.units.length - paidUnits.length).toLocaleString('ar-EG');
    $('billingPeriod').textContent = billingMonthLabel;
    $('modalBillingPeriod').textContent = billingMonthLabel;
    $('manageExpensesBtn').disabled = state.loading;
    const canExport = !state.loading && filtered.length > 0;
    const exportExcelBtn = $('exportExcelBtn');
    const exportPdfBtn = $('exportPdfBtn');
    if (exportExcelBtn) exportExcelBtn.disabled = !canExport;
    if (exportPdfBtn) exportPdfBtn.disabled = !canExport;
    syncMonthControls();

    const container = $('adminUnitsList');
    if (state.loading) {
      container.innerHTML = '<div class="payments-message">جارٍ تحميل بيانات الشقق من قاعدة البيانات…</div>';
      return;
    }

    if (!filtered.length) {
      container.innerHTML = state.searchQuery.trim()
        ? '<div class="payments-message">لا توجد شقق مطابقة للبحث</div>'
        : '<div class="payments-message">لا توجد شقق في هذا التصنيف</div>';
      return;
    }

    container.innerHTML = filtered.map((unit) => {
      const busy = state.pendingApartmentIds.has(unit.id);
      const apartmentId = escapeHtml(unit.id);
      const unitNumber = escapeHtml(unit.unit);
      const owner = escapeHtml(unit.owner);
      const phone = escapeHtml(unit.phone || '—');
      const amount = formatCurrency(unit.amount);
      const memberCount = Number(unit.usersCount).toLocaleString('ar-EG');
      return `
        <div class="list-row admin-unit-row">
          <div class="list-left">
            <div class="unit-box ${unit.feePaid ? '' : 'is-due'}">
              <span>شقة</span>
              ${unitNumber}
            </div>
            <div class="unit-details">
              <div class="list-title">
                <span>${owner}</span>
                <span class="status-chip ${unit.feePaid ? 'paid' : 'due'}">
                  ${unit.feePaid ? 'مدفوع' : 'مستحق'}
                </span>
                ${unit.accessEnabled ? '' : '<span class="status-chip blocked">الدخول موقوف</span>'}
              </div>
              <div class="list-sub">
                اشتراك ${escapeHtml(billingMonthLabel)}: ${amount} ·
                ${memberCount} حسابات نشطة · <span dir="ltr">${phone}</span>
              </div>
            </div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn-mini ${unit.feePaid ? '' : 'pay-btn'}"
              data-action="payment" data-apartment-id="${apartmentId}" ${busy ? 'disabled' : ''}>
              <i data-lucide="${unit.feePaid ? 'rotate-ccw' : 'check'}" style="width:14px;height:14px;"></i>
              <span>${unit.feePaid ? 'تحويل لمستحق' : 'تأكيد السداد'}</span>
            </button>
            <button type="button" class="btn-mini ${unit.accessEnabled ? 'block-btn' : ''}"
              data-action="access" data-apartment-id="${apartmentId}" ${busy ? 'disabled' : ''}>
              <i data-lucide="${unit.accessEnabled ? 'ban' : 'door-open'}" style="width:14px;height:14px;"></i>
              <span>${unit.accessEnabled ? 'إيقاف الدخول' : 'تفعيل الدخول'}</span>
            </button>
          </div>
        </div>
      `;
    }).join('');

    if (window.lucide) window.lucide.createIcons();
  }

  function parseOverview(overview) {
    if (
      !overview ||
      overview.billing_month !== billingMonth ||
      typeof overview.monthly_fee !== 'number' ||
      !Number.isFinite(overview.monthly_fee) ||
      overview.monthly_fee < 0 ||
      !Array.isArray(overview.units) ||
      overview.units.some((unit) =>
        !unit ||
        typeof unit.id !== 'string' ||
        typeof unit.unit !== 'string' ||
        typeof unit.owner !== 'string' ||
        !Number.isInteger(unit.usersCount) ||
        unit.usersCount < 0 ||
        typeof unit.phone !== 'string' ||
        typeof unit.accessEnabled !== 'boolean' ||
        typeof unit.feePaid !== 'boolean' ||
        typeof unit.amount !== 'number' ||
        !Number.isFinite(unit.amount) ||
        unit.amount < 0 ||
        typeof unit.totalAmount !== 'number' ||
        !Number.isFinite(unit.totalAmount) ||
        unit.totalAmount < unit.amount ||
        !Array.isArray(unit.additionalFees) ||
        unit.additionalFees.some((fee) =>
          !fee ||
          typeof fee.id !== 'string' ||
          typeof fee.label !== 'string' ||
          !fee.label.trim() ||
          typeof fee.amount !== 'number' ||
          !Number.isFinite(fee.amount) ||
          fee.amount <= 0
        ) ||
        Math.abs(
          unit.totalAmount -
          unit.amount -
          unit.additionalFees.reduce((total, fee) => total + fee.amount, 0)
        ) > 0.01
      )
    ) {
      throw new Error('Invalid apartment payment overview response');
    }
    return overview.units;
  }

  async function loadPayments() {
    const requestId = ++loadRequestId;
    const requestedMonth = billingMonth;
    state.loading = true;
    renderAdminView();
    const { data, error } = await client.rpc('admin_get_apartment_payment_overview', {
      target_billing_month: requestedMonth
    });
    if (requestId !== loadRequestId) return;
    if (error) throw error;

    const units = parseOverview(data);
    state.maintenanceAmount = data.monthly_fee;
    state.units = units;
    state.loading = false;
    renderAdminView();
  }

  async function updatePayment(apartmentId) {
    const unit = state.units.find((item) => item.id === apartmentId);
    if (!unit) return;
    const targetPaid = !unit.feePaid;
    state.pendingApartmentIds.add(apartmentId);
    renderAdminView();
    clearError();
    try {
      const { data, error } = await client.rpc('admin_set_apartment_payment', {
        target_apartment_id: apartmentId,
        target_billing_month: billingMonth,
        target_is_paid: targetPaid
      });
      if (error) throw error;
      if (
        !data ||
        data.apartment_id !== apartmentId ||
        data.billing_month !== billingMonth ||
        data.is_paid !== targetPaid ||
        typeof data.amount !== 'number' ||
        typeof data.total_amount !== 'number'
      ) {
        throw new Error('Invalid apartment payment update response');
      }

      unit.feePaid = data.is_paid;
      unit.amount = data.amount;
      unit.totalAmount = data.total_amount;
      showToast(targetPaid
        ? `تم تسجيل سداد شقة ${unit.unit}`
        : `تم تغيير حالة شقة ${unit.unit} إلى مستحق`);
    } catch (error) {
      console.error('Unable to update apartment payment:', error);
      showError('تعذر حفظ حالة السداد؛ لم يتم تأكيد التغيير.');
    } finally {
      state.pendingApartmentIds.delete(apartmentId);
      renderAdminView();
    }
  }

  async function updateAccess(apartmentId) {
    const unit = state.units.find((item) => item.id === apartmentId);
    if (!unit) return;
    const targetStatus = unit.accessEnabled ? 'deactivated' : 'active';
    state.pendingApartmentIds.add(apartmentId);
    renderAdminView();
    clearError();
    try {
      const { data, error } = await client.rpc('admin_set_apartment_status', {
        target_apartment_id: apartmentId,
        target_status: targetStatus
      });
      if (error) throw error;
      if (!data || data.id !== apartmentId || data.status !== targetStatus) {
        throw new Error('Invalid apartment access update response');
      }

      unit.accessEnabled = targetStatus === 'active';
      showToast(unit.accessEnabled
        ? `تم إعادة تفعيل دخول شقة ${unit.unit}`
        : `تم إيقاف دخول شقة ${unit.unit}`);
    } catch (error) {
      console.error('Unable to update apartment access:', error);
      showError('تعذر تحديث صلاحية الدخول؛ لم يتم تأكيد التغيير.');
    } finally {
      state.pendingApartmentIds.delete(apartmentId);
      renderAdminView();
    }
  }

  function getSelectedApartmentIds() {
    return [...$('apartmentCheckboxList').querySelectorAll('input[type="checkbox"]:checked')]
      .map((checkbox) => checkbox.value);
  }

  function setExpenseMessage(elementId, message, isError = false) {
    const element = $(elementId);
    element.textContent = message;
    element.classList.toggle('is-error', isError);
  }

  function setExpenseBusy(isBusy) {
    state.expenseBusy = isBusy;
    [
      'maintenanceFeeAmount',
      'maintenanceFeeSave',
      'additionalFeeLabel',
      'additionalFeeAmount',
      'additionalFeeSave',
      'apartmentSearchInput',
      'cancelExpenseEdit',
      'targetAllApartments',
      'targetSelectedApartments',
      'selectAllApartments',
      'clearApartmentSelection'
    ].forEach((id) => {
      $(id).disabled = isBusy || (
        Boolean(state.editingExpense) &&
        ['targetAllApartments', 'targetSelectedApartments', 'selectAllApartments', 'clearApartmentSelection'].includes(id)
      );
    });

    $('apartmentCheckboxList')
      .querySelectorAll('input[type="checkbox"]')
      .forEach((checkbox) => {
        checkbox.disabled = isBusy || Boolean(state.editingExpense);
      });
    $('apartmentExpensesList')
      .querySelectorAll('button')
      .forEach((button) => {
        button.disabled = isBusy;
      });
  }

  function getAdditionalFeeGroups() {
    const groups = new Map();
    for (const unit of state.units) {
      for (const fee of unit.additionalFees) {
        const key = `${fee.label.trim().toLocaleLowerCase()}\u0000${fee.amount.toFixed(2)}`;
        if (!groups.has(key)) {
          groups.set(key, {
            label: fee.label,
            amount: fee.amount,
            apartmentIds: [],
            units: []
          });
        }
        const group = groups.get(key);
        group.apartmentIds.push(unit.id);
        group.units.push(unit.unit);
      }
    }

    return [...groups.values()].sort((first, second) =>
      first.label.localeCompare(second.label, 'ar') || first.amount - second.amount
    );
  }

  function updateApartmentSelectionVisibility() {
    $('selectedApartmentFields').hidden = !$('targetSelectedApartments').checked;
  }

  function applyApartmentSearchFilter() {
    const list = $('apartmentCheckboxList');
    const choices = [...list.querySelectorAll('.apartment-choice')];
    const query = state.apartmentSearchQuery.trim().toLocaleLowerCase();
    const matchingChoices = choices.filter((choice) =>
      String(choice.dataset?.search || '').toLocaleLowerCase().includes(query)
    );
    const visibleChoices = new Set(matchingChoices.slice(0, 5));

    choices.forEach((choice) => {
      choice.hidden = !visibleChoices.has(choice);
    });

    const selectedCount = list.querySelectorAll('input[type="checkbox"]:checked').length;
    const resultText = query
      ? `نتائج البحث: ${matchingChoices.length.toLocaleString('ar-EG')} · المعروض: ${visibleChoices.size.toLocaleString('ar-EG')}`
      : `المعروض: ${visibleChoices.size.toLocaleString('ar-EG')} من ${choices.length.toLocaleString('ar-EG')}`;
    $('apartmentSelectionMeta').textContent =
      `${resultText} · محدد: ${selectedCount.toLocaleString('ar-EG')}`;

    const emptyMessage = $('apartmentSearchEmptyMessage');
    emptyMessage.hidden = choices.length > 0 && visibleChoices.size > 0;
    emptyMessage.textContent = choices.length
      ? 'لا توجد شقة بهذا الرقم'
      : 'لا توجد شقق متاحة للاختيار';
  }

  function renderExpenseManagement() {
    $('modalBillingPeriod').textContent = billingMonthLabel;
    $('maintenanceFeeAmount').value = String(state.maintenanceAmount);

    const selectedIds = new Set(getSelectedApartmentIds());
    $('apartmentCheckboxList').innerHTML = state.units.map((unit) => `
      <label class="apartment-choice"
        data-search="${escapeHtml(`${unit.unit} ${unit.owner}`)}">
        <input type="checkbox" value="${escapeHtml(unit.id)}"
          ${selectedIds.has(unit.id) ? 'checked' : ''}>
        <span>شقة ${escapeHtml(unit.unit)} · ${escapeHtml(unit.owner)}</span>
      </label>
    `).join('') || '<div class="payments-message">لا توجد شقق متاحة للاختيار</div>';

    state.feeGroups = getAdditionalFeeGroups();
    $('apartmentExpensesList').innerHTML = state.feeGroups.length
      ? state.feeGroups.map((group, index) => `
          <div class="expense-group-row">
            <div>
              <div class="expense-group-title">
                ${escapeHtml(group.label)} · ${formatCurrency(group.amount)} لكل شقة
              </div>
              <div class="expense-group-meta">
                ${group.apartmentIds.length.toLocaleString('ar-EG')} شقق:
                ${group.units.map(escapeHtml).join('، ')}
              </div>
            </div>
            <div class="expense-group-actions">
              <button type="button" class="fee-action-btn"
                data-action="edit-expense" data-group-index="${index}">تعديل القيمة</button>
              <button type="button" class="fee-action-btn delete"
                data-action="delete-expense" data-group-index="${index}">حذف</button>
            </div>
          </div>
        `).join('')
      : '<div class="payments-message">لا توجد مصاريف إضافية لهذه الدورة</div>';

    updateApartmentSelectionVisibility();
    setExpenseBusy(state.expenseBusy);
    applyApartmentSearchFilter();
    if (window.lucide) window.lucide.createIcons();
  }

  function resetAdditionalExpenseForm() {
    state.editingExpense = null;
    state.apartmentSearchQuery = '';
    $('apartmentSearchInput').value = '';
    $('apartmentSearchInput').disabled = false;
    $('additionalFeeLabel').value = '';
    $('additionalFeeLabel').disabled = false;
    $('additionalFeeAmount').value = '';
    $('additionalFeeSave').textContent = 'إضافة المصروف';
    $('cancelExpenseEdit').hidden = true;
    $('expenseEditorTitle').textContent = 'إضافة مصروف جديد';
    $('targetAllApartments').checked = true;
    $('targetSelectedApartments').checked = false;
    $('targetAllApartments').disabled = false;
    $('targetSelectedApartments').disabled = false;
    $('targetAllApartments').disabled = false;
    $('targetSelectedApartments').disabled = false;
    $('additionalFeeLabel').disabled = false;
    $('apartmentCheckboxList')
      .querySelectorAll('input[type="checkbox"]')
      .forEach((checkbox) => {
        checkbox.checked = false;
        checkbox.disabled = false;
      });
    updateApartmentSelectionVisibility();
    setExpenseMessage('additionalFeeMessage', '');
  }

  async function refreshPaymentData() {
    try {
      await loadPayments();
      return true;
    } catch (error) {
      console.error('Unable to refresh apartment expenses:', error);
      state.loading = false;
      renderAdminView();
      showError('تم حفظ التغيير، لكن تعذر تحديث القائمة. أعد فتح الصفحة للتأكد من البيانات.');
      return false;
    }
  }

  function openExpensesModal() {
    resetAdditionalExpenseForm();
    setExpenseMessage('maintenanceFeeMessage', '');
    renderExpenseManagement();
    $('expensesModal').hidden = false;
    $('expensesModal').setAttribute('aria-hidden', 'false');
    $('manageExpensesBtn').setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    $('expensesModalClose').focus();
  }

  function closeExpensesModal() {
    $('expensesModal').hidden = true;
    $('expensesModal').setAttribute('aria-hidden', 'true');
    $('manageExpensesBtn').setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
    $('manageExpensesBtn').focus();
  }

  async function updateMaintenanceFee(event) {
    event.preventDefault();
    const rawAmount = $('maintenanceFeeAmount').value.trim();
    const amount = Number(rawAmount);
    if (!rawAmount || !Number.isFinite(amount) || amount < 0 || amount > 99999999.99) {
      setExpenseMessage('maintenanceFeeMessage', 'أدخل مبلغًا صحيحًا للصيانة.', true);
      return;
    }

    setExpenseBusy(true);
    setExpenseMessage('maintenanceFeeMessage', 'جارٍ حفظ قيمة الصيانة…');
    try {
      const { data, error } = await client.rpc('admin_set_building_maintenance_fee', {
        target_billing_month: billingMonth,
        target_amount: amount
      });
      if (error) throw error;
      if (
        !data ||
        data.billing_month !== billingMonth ||
        typeof data.maintenance_amount !== 'number' ||
        Math.abs(data.maintenance_amount - amount) > 0.01 ||
        typeof data.rate_changed !== 'boolean'
      ) {
        throw new Error('Invalid building maintenance fee response');
      }

      state.maintenanceAmount = data.maintenance_amount;
      const refreshed = await refreshPaymentData();
      setExpenseMessage(
        'maintenanceFeeMessage',
        refreshed
          ? 'تم حفظ قيمة الصيانة وتطبيقها على الشقق.'
          : 'تم حفظ قيمة الصيانة، لكن تعذر تحديث القائمة. أعد فتح الصفحة.'
      );
      if (refreshed) showToast('تم تحديث قيمة صيانة العمارة');
    } catch (error) {
      console.error('Unable to update building maintenance fee:', error);
      setExpenseMessage('maintenanceFeeMessage', 'تعذر حفظ قيمة الصيانة.', true);
    } finally {
      setExpenseBusy(false);
    }
  }

  function editExpenseGroup(groupIndex) {
    const group = state.feeGroups[groupIndex];
    if (!group) return;

    state.editingExpense = group;
    $('expenseEditorTitle').textContent = `تعديل قيمة ${group.label}`;
    $('additionalFeeLabel').value = group.label;
    $('additionalFeeLabel').disabled = true;
    $('additionalFeeAmount').value = String(group.amount);
    $('additionalFeeSave').textContent = 'حفظ تعديل المصروف';
    $('cancelExpenseEdit').hidden = false;
    $('targetAllApartments').checked = false;
    $('targetSelectedApartments').checked = true;
    $('targetAllApartments').disabled = true;
    $('targetSelectedApartments').disabled = true;
    updateApartmentSelectionVisibility();
    $('apartmentCheckboxList')
      .querySelectorAll('input[type="checkbox"]')
      .forEach((checkbox) => {
        checkbox.checked = group.apartmentIds.includes(checkbox.value);
        checkbox.disabled = true;
      });
    applyApartmentSearchFilter();
    setExpenseMessage('additionalFeeMessage', 'سيتم تعديل القيمة للشقق الموضحة في هذه المجموعة فقط.');
  }

  async function saveAdditionalExpense(event) {
    event.preventDefault();
    if (state.expenseBusy) return;

    const label = $('additionalFeeLabel').value.trim();
    const rawAmount = $('additionalFeeAmount').value.trim();
    const amount = Number(rawAmount);
    if (!label || label.length > 60 || !rawAmount || !Number.isFinite(amount) ||
      amount <= 0 || amount > 99999999.99) {
      setExpenseMessage('additionalFeeMessage', 'أدخل اسمًا صحيحًا ومبلغًا أكبر من صفر.', true);
      return;
    }

    const targetApartmentIds = state.editingExpense
      ? [...state.editingExpense.apartmentIds]
      : $('targetSelectedApartments').checked
        ? getSelectedApartmentIds()
        : null;
    if (targetApartmentIds && !targetApartmentIds.length) {
      setExpenseMessage('additionalFeeMessage', 'حدد شقة واحدة على الأقل.', true);
      return;
    }

    const editing = Boolean(state.editingExpense);
    setExpenseBusy(true);
    setExpenseMessage('additionalFeeMessage', 'جارٍ حفظ المصروف…');
    try {
      const { data, error } = await client.rpc('admin_apply_apartment_additional_fee', {
        target_billing_month: billingMonth,
        target_label: label,
        target_amount: amount,
        target_apartment_ids: targetApartmentIds
      });
      if (error) throw error;
      if (
        !data ||
        data.billing_month !== billingMonth ||
        data.label !== label ||
        typeof data.amount !== 'number' ||
        Math.abs(data.amount - amount) > 0.01 ||
        !Number.isInteger(data.applied_count) ||
        data.applied_count < 1
      ) {
        throw new Error('Invalid additional expense response');
      }

      resetAdditionalExpenseForm();
      const refreshed = await refreshPaymentData();
      renderExpenseManagement();
      setExpenseMessage(
        'additionalFeeMessage',
        refreshed
          ? `تم ${editing ? 'تعديل' : 'إضافة'} المصروف على ${data.applied_count.toLocaleString('ar-EG')} شقق.`
          : 'تم حفظ المصروف، لكن تعذر تحديث القائمة. أعد فتح الصفحة.'
      );
      if (refreshed) showToast(editing ? 'تم تعديل المصروف' : 'تم إضافة المصروف للشقق المحددة');
    } catch (error) {
      console.error('Unable to save apartment expense:', error);
      setExpenseMessage('additionalFeeMessage', 'تعذر حفظ المصروف. تحقق من الاسم والمبلغ ثم حاول مجددًا.', true);
    } finally {
      setExpenseBusy(false);
    }
  }

  async function deleteExpenseGroup(groupIndex) {
    const group = state.feeGroups[groupIndex];
    if (!group || !window.confirm(`حذف مصروف "${group.label}" من ${group.apartmentIds.length} شقق؟`)) {
      return;
    }

    setExpenseBusy(true);
    setExpenseMessage('additionalFeeMessage', 'جارٍ حذف المصروف…');
    try {
      const { data, error } = await client.rpc('admin_delete_apartment_additional_fee_group', {
        target_billing_month: billingMonth,
        target_label: group.label,
        target_apartment_ids: group.apartmentIds
      });
      if (error) throw error;
      if (
        !data ||
        data.billing_month !== billingMonth ||
        data.label !== group.label ||
        !Number.isInteger(data.deleted_count) ||
        data.deleted_count !== group.apartmentIds.length
      ) {
        throw new Error('Invalid deleted expense response');
      }

      const refreshed = await refreshPaymentData();
      renderExpenseManagement();
      setExpenseMessage(
        'additionalFeeMessage',
        refreshed
          ? `تم حذف المصروف من ${data.deleted_count.toLocaleString('ar-EG')} شقق.`
          : 'تم حذف المصروف، لكن تعذر تحديث القائمة. أعد فتح الصفحة.'
      );
      if (refreshed) showToast('تم حذف المصروف');
    } catch (error) {
      console.error('Unable to delete apartment expense group:', error);
      setExpenseMessage('additionalFeeMessage', 'تعذر حذف المصروف.', true);
    } finally {
      setExpenseBusy(false);
    }
  }

  $('adminFilters').addEventListener('click', (event) => {
    const filterButton = event.target.closest('button[data-filter]');
    if (!filterButton) return;
    $('adminFilters').querySelectorAll('.filter-pill').forEach((button) => {
      button.classList.toggle('active', button === filterButton);
    });
    state.filter = filterButton.dataset.filter;
    renderAdminView();
  });

  $('unitSearchInput').addEventListener('input', (event) => {
    state.searchQuery = event.target.value;
    renderAdminView();
  });

  $('adminUnitsList').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button || button.disabled) return;
    if (button.dataset.action === 'payment') {
      updatePayment(button.dataset.apartmentId);
    } else if (button.dataset.action === 'access') {
      updateAccess(button.dataset.apartmentId);
    }
  });

  $('manageExpensesBtn').addEventListener('click', openExpensesModal);
  $('expensesModalClose').addEventListener('click', closeExpensesModal);
  $('expensesModal').addEventListener('click', (event) => {
    if (event.target === $('expensesModal')) closeExpensesModal();
  });
  document.addEventListener('keydown', (event) => {
    if (!$('expensesModal').hidden && event.key === 'Escape') closeExpensesModal();
  });
  $('maintenanceFeeForm').addEventListener('submit', updateMaintenanceFee);
  $('additionalFeeForm').addEventListener('submit', saveAdditionalExpense);
  $('cancelExpenseEdit').addEventListener('click', () => {
    resetAdditionalExpenseForm();
    renderExpenseManagement();
  });
  ['targetAllApartments', 'targetSelectedApartments'].forEach((id) => {
    $(id).addEventListener('change', updateApartmentSelectionVisibility);
  });
  $('selectAllApartments').addEventListener('click', () => {
    $('apartmentCheckboxList')
      .querySelectorAll('input[type="checkbox"]')
      .forEach((checkbox) => {
        checkbox.checked = true;
      });
    applyApartmentSearchFilter();
  });
  $('clearApartmentSelection').addEventListener('click', () => {
    $('apartmentCheckboxList')
      .querySelectorAll('input[type="checkbox"]')
      .forEach((checkbox) => {
        checkbox.checked = false;
      });
    applyApartmentSearchFilter();
  });
  $('apartmentSearchInput').addEventListener('input', (event) => {
    state.apartmentSearchQuery = event.target.value;
    applyApartmentSearchFilter();
  });
  $('apartmentCheckboxList').addEventListener('change', applyApartmentSearchFilter);
  $('apartmentExpensesList').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button || button.disabled) return;
    const groupIndex = Number(button.dataset.groupIndex);
    if (button.dataset.action === 'edit-expense') {
      editExpenseGroup(groupIndex);
    } else if (button.dataset.action === 'delete-expense') {
      deleteExpenseGroup(groupIndex);
    }
  });

  function filterLabel() {
    return state.filter === 'paid'
      ? 'المدفوعة فقط'
      : state.filter === 'due'
        ? 'المستحقة فقط'
        : 'جميع الشقق';
  }

  function exportDateStamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function exportPaymentsExcel() {
    const rows = getFilteredUnits();
    if (!rows.length) return;
    if (!window.BidayaXlsxExport) {
      showToast('تعذر تجهيز ملف Excel؛ أعد تحميل الصفحة');
      return;
    }

    const S = window.BidayaXlsxExport.STYLES;
    const paidRows = rows.filter((u) => u.feePaid);
    const dueRows = rows.filter((u) => !u.feePaid);
    const collectedTotal = paidRows.reduce((sum, u) => sum + u.totalAmount, 0);
    const dueTotal = dueRows.reduce((sum, u) => sum + u.totalAmount, 0);
    const expectedTotal = collectedTotal + dueTotal;
    const baseTotal = rows.reduce((sum, u) => sum + u.amount, 0);
    const extraTotal = rows.reduce(
      (sum, u) => sum + u.additionalFees.reduce((acc, f) => acc + f.amount, 0),
      0
    );

    const headerRow = 6;
    const firstDataRow = 7;
    const lastDataRow = headerRow + rows.length;
    const totalRow = lastDataRow + 1;

    const mainSheetRows = [
      {
        height: 40,
        cells: [
          { value: `كشف الاشتراكات والصيانة — عمارة ٤٢ · ${billingMonthLabel}`, style: S.BANNER_TITLE },
          ...Array(9).fill({ value: '', style: S.BANNER_TITLE })
        ]
      },
      {
        height: 24,
        cells: [
          {
            value: `تاريخ التصدير: ${exportDateStamp()}  |  التصفية: ${filterLabel()}  |  عدد الشقق: ${rows.length}`,
            style: S.BANNER_SUB
          },
          ...Array(9).fill({ value: '', style: S.BANNER_SUB })
        ]
      },
      { height: 10, cells: [] },
      {
        height: 22,
        cells: [
          { value: 'إجمالي المحصّل (ج.م)', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL },
          { value: 'إجمالي المتبقي (ج.م)', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL },
          { value: 'شقق مدفوعة', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL },
          { value: 'شقق مستحقة', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL },
          { value: 'الإجمالي المطلوب (ج.م)', style: S.KPI_LABEL },
          { value: '', style: S.KPI_LABEL }
        ]
      },
      {
        height: 32,
        cells: [
          { value: collectedTotal, style: S.KPI_MONEY_SUCCESS },
          { value: '', style: S.KPI_MONEY_SUCCESS },
          { value: dueTotal, style: S.KPI_MONEY_DANGER },
          { value: '', style: S.KPI_MONEY_DANGER },
          { value: paidRows.length, style: S.KPI_VALUE_INFO },
          { value: '', style: S.KPI_VALUE_INFO },
          { value: dueRows.length, style: S.KPI_VALUE_DANGER },
          { value: '', style: S.KPI_VALUE_DANGER },
          { value: expectedTotal, style: S.KPI_MONEY_TOTAL },
          { value: '', style: S.KPI_MONEY_TOTAL }
        ]
      },
      {
        height: 30,
        cells: [
          '#',
          'رقم الشقة',
          'المالك / الحساب الرئيسي',
          'الهاتف',
          'حالة السداد',
          'حالة الدخول',
          'الصيانة الأساسية',
          'مصاريف إضافية',
          'الإجمالي (ج.م)',
          'تفاصيل المصاريف الإضافية'
        ].map((label) => ({ value: label, style: S.TABLE_HEADER }))
      },
      ...rows.map((unit, index) => {
        const zebra = index % 2 === 1;
        const extraSum = unit.additionalFees.reduce((acc, f) => acc + f.amount, 0);
        const extraDetails = unit.additionalFees.length
          ? unit.additionalFees.map((f) => `${f.label}: ${Number(f.amount).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`).join(' | ')
          : '—';
        const r = firstDataRow + index;
        return {
          height: Math.min(72, Math.max(25, Math.ceil(extraDetails.length / 36) * 16 + 9)),
          cells: [
            { value: index + 1, style: zebra ? S.ZEBRA_NUM : S.WHITE_NUM },
            { value: unit.unit, style: zebra ? S.ZEBRA_CENTER : S.WHITE_CENTER },
            { value: unit.owner, style: zebra ? S.ZEBRA_ACTION_BOLD : S.WHITE_ACTION_BOLD },
            { value: unit.phone || '—', style: zebra ? S.ZEBRA_CENTER : S.WHITE_CENTER },
            {
              value: unit.feePaid ? 'مدفوع' : 'مستحق',
              style: unit.feePaid ? S.BADGE_SUCCESS : S.BADGE_DANGER
            },
            {
              value: unit.accessEnabled ? 'مفعّل' : 'موقوف',
              style: unit.accessEnabled ? S.BADGE_INFO : S.BADGE_WARNING
            },
            { value: unit.amount, style: zebra ? S.ZEBRA_MONEY : S.WHITE_MONEY },
            { value: extraSum, style: zebra ? S.ZEBRA_MONEY : S.WHITE_MONEY },
            {
              formula: `G${r}+H${r}`,
              value: unit.totalAmount,
              style: zebra ? S.ZEBRA_MONEY : S.WHITE_MONEY
            },
            { value: extraDetails, style: zebra ? S.ZEBRA_RIGHT : S.WHITE_RIGHT }
          ]
        };
      }),
      {
        height: 28,
        cells: [
          { value: '', style: S.TOTAL_LABEL },
          { value: '', style: S.TOTAL_LABEL },
          { value: 'الإجمالي', style: S.TOTAL_LABEL },
          { value: '', style: S.TOTAL_LABEL },
          { value: `${paidRows.length} / ${rows.length}`, style: S.TOTAL_NUM },
          { value: '', style: S.TOTAL_LABEL },
          { formula: `SUM(G${firstDataRow}:G${lastDataRow})`, value: baseTotal, style: S.TOTAL_MONEY },
          { formula: `SUM(H${firstDataRow}:H${lastDataRow})`, value: extraTotal, style: S.TOTAL_MONEY },
          { formula: `SUM(I${firstDataRow}:I${lastDataRow})`, value: expectedTotal, style: S.TOTAL_MONEY },
          { value: `المحصّل: ${formatCurrency(collectedTotal)} · المتبقي: ${formatCurrency(dueTotal)}`, style: S.TOTAL_LABEL }
        ]
      }
    ];

    const summaryRows = [
      {
        height: 38,
        cells: [
          { value: `الملخص المالي — ${billingMonthLabel}`, style: S.BANNER_TITLE },
          { value: '', style: S.BANNER_TITLE },
          { value: '', style: S.BANNER_TITLE },
          { value: '', style: S.BANNER_TITLE }
        ]
      },
      {
        height: 22,
        cells: [
          { value: `تاريخ التصدير: ${exportDateStamp()}`, style: S.BANNER_SUB },
          { value: '', style: S.BANNER_SUB },
          { value: '', style: S.BANNER_SUB },
          { value: '', style: S.BANNER_SUB }
        ]
      },
      { height: 10, cells: [] },
      {
        height: 28,
        cells: ['الحالة', 'عدد الشقق', 'المبلغ (ج.م)', 'النسبة من الإجمالي'].map((label) => ({
          value: label,
          style: S.TABLE_HEADER
        }))
      },
      {
        height: 26,
        cells: [
          { value: 'مدفوع', style: S.BADGE_SUCCESS },
          {
            formula: `COUNTIF('كشف المدفوعات'!$E$${firstDataRow}:$E$${lastDataRow},"مدفوع")`,
            value: paidRows.length,
            style: S.WHITE_NUM
          },
          {
            formula: `SUMIF('كشف المدفوعات'!$E$${firstDataRow}:$E$${lastDataRow},"مدفوع",'كشف المدفوعات'!$I$${firstDataRow}:$I$${lastDataRow})`,
            value: collectedTotal,
            style: S.WHITE_MONEY
          },
          {
            formula: 'IF($C$7=0,0,C5/$C$7)',
            value: expectedTotal ? collectedTotal / expectedTotal : 0,
            style: S.WHITE_PCT
          }
        ]
      },
      {
        height: 26,
        cells: [
          { value: 'مستحق', style: S.BADGE_DANGER },
          {
            formula: `COUNTIF('كشف المدفوعات'!$E$${firstDataRow}:$E$${lastDataRow},"مستحق")`,
            value: dueRows.length,
            style: S.ZEBRA_NUM
          },
          {
            formula: `SUMIF('كشف المدفوعات'!$E$${firstDataRow}:$E$${lastDataRow},"مستحق",'كشف المدفوعات'!$I$${firstDataRow}:$I$${lastDataRow})`,
            value: dueTotal,
            style: S.ZEBRA_MONEY
          },
          {
            formula: 'IF($C$7=0,0,C6/$C$7)',
            value: expectedTotal ? dueTotal / expectedTotal : 0,
            style: S.ZEBRA_PCT
          }
        ]
      },
      {
        height: 28,
        cells: [
          { value: 'الإجمالي', style: S.TOTAL_LABEL },
          { formula: 'SUM(B5:B6)', value: rows.length, style: S.TOTAL_NUM },
          { formula: 'SUM(C5:C6)', value: expectedTotal, style: S.TOTAL_MONEY },
          { formula: 'SUM(D5:D6)', value: expectedTotal ? 1 : 0, style: S.TOTAL_PCT }
        ]
      }
    ];

    window.BidayaXlsxExport.downloadWorkbook(
      `bedaya-payments-${billingMonth.slice(0, 7)}.xlsx`,
      [
        {
          name: 'كشف المدفوعات',
          rtl: true,
          freezeRows: headerRow,
          autoFilter: `A${headerRow}:J${lastDataRow}`,
          columns: [6, 12, 24, 15, 14, 13, 16, 15, 15, 38],
          merges: [
            'A1:J1',
            'A2:J2',
            'A4:B4', 'C4:D4', 'E4:F4', 'G4:H4', 'I4:J4',
            'A5:B5', 'C5:D5', 'E5:F5', 'G5:H5', 'I5:J5',
            `A${totalRow}:C${totalRow}`
          ],
          orientation: 'landscape',
          rows: mainSheetRows
        },
        {
          name: 'الملخص المالي',
          rtl: true,
          freezeRows: 4,
          columns: [18, 16, 20, 22],
          merges: ['A1:D1', 'A2:D2'],
          orientation: 'portrait',
          rows: summaryRows
        }
      ]
    );
    showToast(`تم تصدير كشف ${billingMonthLabel} إلى Excel`);
  }

  function exportPaymentsPdf() {
    const rows = getFilteredUnits();
    if (!rows.length) return;

    const paidRows = rows.filter((u) => u.feePaid);
    const dueRows = rows.filter((u) => !u.feePaid);
    const collectedTotal = paidRows.reduce((sum, u) => sum + u.totalAmount, 0);
    const dueTotal = dueRows.reduce((sum, u) => sum + u.totalAmount, 0);
    const expectedTotal = collectedTotal + dueTotal;
    const baseTotal = rows.reduce((sum, u) => sum + u.amount, 0);
    const extraTotal = rows.reduce(
      (sum, u) => sum + u.additionalFees.reduce((acc, f) => acc + f.amount, 0),
      0
    );

    const container = $('printReport');
    container.innerHTML = `
      <div class="print-banner">
        <div>
          <h1>كشف الاشتراكات والصيانة الشهرية</h1>
          <p>عمارة ٤٢ · كمبوند بداية · شهر ${escapeHtml(billingMonthLabel)}</p>
        </div>
        <div class="print-banner-meta">
          <div>تاريخ الطباعة: ${escapeHtml(exportDateStamp())}</div>
          <div>التصفية: ${escapeHtml(filterLabel())}</div>
          <div>عدد الشقق: ${rows.length.toLocaleString('ar-EG')}</div>
        </div>
      </div>

      <div class="print-kpis">
        <div class="print-kpi is-success">
          <div class="print-kpi-label">إجمالي المحصّل</div>
          <div class="print-kpi-val">${escapeHtml(formatCurrency(collectedTotal))}</div>
        </div>
        <div class="print-kpi is-danger">
          <div class="print-kpi-label">إجمالي المتبقي</div>
          <div class="print-kpi-val">${escapeHtml(formatCurrency(dueTotal))}</div>
        </div>
        <div class="print-kpi is-info">
          <div class="print-kpi-label">شقق مدفوعة</div>
          <div class="print-kpi-val">${paidRows.length.toLocaleString('ar-EG')} / ${rows.length.toLocaleString('ar-EG')}</div>
        </div>
        <div class="print-kpi">
          <div class="print-kpi-label">إجمالي المطلوب</div>
          <div class="print-kpi-val">${escapeHtml(formatCurrency(expectedTotal))}</div>
        </div>
      </div>

      <table class="print-table">
        <thead>
          <tr>
            <th>#</th>
            <th>الشقة</th>
            <th>المالك / الحساب الرئيسي</th>
            <th>الهاتف</th>
            <th>الحالة</th>
            <th>الصيانة</th>
            <th>إضافي</th>
            <th>الإجمالي</th>
            <th>تفاصيل الإضافي</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((unit, idx) => {
            const extraSum = unit.additionalFees.reduce((acc, f) => acc + f.amount, 0);
            const extraText = unit.additionalFees.length
              ? unit.additionalFees.map((f) => `${escapeHtml(f.label)} (${escapeHtml(formatCurrency(f.amount))})`).join('، ')
              : '—';
            return `
              <tr>
                <td>${idx + 1}</td>
                <td><strong>${escapeHtml(unit.unit)}</strong></td>
                <td class="text-right">${escapeHtml(unit.owner)}</td>
                <td dir="ltr">${escapeHtml(unit.phone || '—')}</td>
                <td><span class="print-badge ${unit.feePaid ? 'paid' : 'due'}">${unit.feePaid ? 'مدفوع' : 'مستحق'}</span></td>
                <td>${escapeHtml(formatCurrency(unit.amount))}</td>
                <td>${escapeHtml(formatCurrency(extraSum))}</td>
                <td><strong>${escapeHtml(formatCurrency(unit.totalAmount))}</strong></td>
                <td class="text-right">${extraText}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="5" class="text-right">الإجمالي الكلي (${rows.length.toLocaleString('ar-EG')} شقة)</td>
            <td>${escapeHtml(formatCurrency(baseTotal))}</td>
            <td>${escapeHtml(formatCurrency(extraTotal))}</td>
            <td>${escapeHtml(formatCurrency(expectedTotal))}</td>
            <td class="text-right">نسبة التحصيل: ${expectedTotal ? Math.round((collectedTotal / expectedTotal) * 100) : 0}%</td>
          </tr>
        </tfoot>
      </table>

      <div class="print-footer">
        <span>إدارة اتحاد ملاك عمارة ٤٢ — كمبوند بداية</span>
        <span>توقيع أمين الصندوق: ______________________</span>
      </div>
    `;

    window.print();
  }

  $('prevMonthBtn')?.addEventListener('click', () => {
    selectBillingMonth(shiftMonthKey(billingMonth.slice(0, 7), -1));
  });
  $('nextMonthBtn')?.addEventListener('click', () => {
    selectBillingMonth(shiftMonthKey(billingMonth.slice(0, 7), 1));
  });
  $('currentMonthBtn')?.addEventListener('click', () => {
    selectBillingMonth(currentMonthKey);
  });
  $('billingMonthInput')?.addEventListener('change', (event) => {
    if (event.target.value) selectBillingMonth(event.target.value);
  });
  $('exportExcelBtn')?.addEventListener('click', exportPaymentsExcel);
  $('exportPdfBtn')?.addEventListener('click', exportPaymentsPdf);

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
      await loadPayments();
    } catch (error) {
      console.error('Unable to load admin payment data:', error);
      state.loading = false;
      renderAdminView();
      showError('تعذر تحميل بيانات المدفوعات من قاعدة البيانات. أعد تحميل الصفحة أو تحقق من الاتصال.');
    } finally {
      if (!redirecting) {
        document.documentElement.classList.remove('auth-pending', 'page-loading');
        document.documentElement.removeAttribute('aria-busy');
      }
    }
  }

  if (!client) {
    state.loading = false;
    showError('تعذر تهيئة الاتصال الآمن بقاعدة البيانات.');
    document.documentElement.classList.remove('auth-pending', 'page-loading');
    return;
  }

  $('billingPeriod').textContent = billingMonthLabel;
  applyTheme(state.dark);
  renderAdminView();
  initialize();
})();
