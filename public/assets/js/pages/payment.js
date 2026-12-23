(() => {
  const $ = (id) => document.getElementById(id);
  const client = window.BidayaAuthGuard?.client;
  const state = {
    dark: localStorage.getItem('bidaya_theme') === 'dark',
    loading: false,
    paymentSummary: null
  };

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
    window.lucide?.createIcons();
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove('show'), 2600);
  }

  async function logout() {
    const button = $('sideLogoutBtn');
    button.disabled = true;
    try {
      const { error } = await client.auth.signOut();
      if (error) throw error;
      window.location.href = 'auth.html';
    } catch (error) {
      console.error('Unable to sign out from resident payments:', error);
      showToast('تعذر تسجيل الخروج؛ حاول مرة أخرى');
      button.disabled = false;
    }
  }

  function isValidMonth(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-01$/.test(value);
  }

  function parsePaymentSummary(summary) {
    if (
      !summary ||
      typeof summary.unit_number !== 'string' ||
      !isValidMonth(summary.billing_month) ||
      typeof summary.monthly_fee !== 'number' ||
      !Number.isFinite(summary.monthly_fee) ||
      summary.monthly_fee < 0 ||
      typeof summary.total_amount !== 'number' ||
      !Number.isFinite(summary.total_amount) ||
      summary.total_amount < summary.monthly_fee ||
      !Array.isArray(summary.fees) ||
      summary.fees.length === 0 ||
      summary.fees.some((fee) =>
        !fee ||
        typeof fee.id !== 'string' ||
        typeof fee.label !== 'string' ||
        !fee.label.trim() ||
        typeof fee.amount !== 'number' ||
        !Number.isFinite(fee.amount) ||
        fee.amount < 0
      ) ||
      Math.abs(
        summary.total_amount -
        summary.fees.reduce((total, fee) => total + fee.amount, 0)
      ) > 0.01 ||
      typeof summary.is_paid !== 'boolean' ||
      (summary.paid_at !== null && typeof summary.paid_at !== 'string') ||
      !Array.isArray(summary.history) ||
      summary.history.some((entry) =>
        !entry ||
        !isValidMonth(entry.billing_month) ||
        typeof entry.amount !== 'number' ||
        !Number.isFinite(entry.amount) ||
        entry.amount < 0 ||
        typeof entry.is_paid !== 'boolean' ||
        (entry.paid_at !== null && typeof entry.paid_at !== 'string') ||
        !Array.isArray(entry.fees) ||
        entry.fees.some((fee) =>
          !fee ||
          typeof fee.id !== 'string' ||
          typeof fee.label !== 'string' ||
          !fee.label.trim() ||
          typeof fee.amount !== 'number' ||
          !Number.isFinite(fee.amount) ||
          fee.amount < 0
        ) ||
        Math.abs(entry.amount - entry.fees.reduce((total, fee) => total + fee.amount, 0)) > 0.01
      )
    ) {
      throw new Error('Invalid resident payment history response');
    }

    return summary;
  }

  function formatMonth(value) {
    return new Date(`${value}T12:00:00`).toLocaleDateString('ar-EG', {
      month: 'long',
      year: 'numeric'
    });
  }

  function formatDate(value) {
    if (!value) return 'غير مسدد';
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? 'تم تسجيل السداد'
      : date.toLocaleDateString('ar-EG');
  }

  function formatAmount(amount) {
    return `${amount.toLocaleString('ar-EG', { maximumFractionDigits: 2 })} ج.م`;
  }

  function appendPrintText(parent, tagName, className, text) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    element.textContent = text;
    parent.append(element);
    return element;
  }

  function renderPrintTable(parent, fees, totalAmount) {
    const table = document.createElement('table');
    table.className = 'payment-print-table';
    const head = document.createElement('thead');
    const headerRow = document.createElement('tr');
    appendPrintText(headerRow, 'th', '', 'البيان');
    appendPrintText(headerRow, 'th', '', 'المبلغ');
    head.append(headerRow);
    table.append(head);

    const body = document.createElement('tbody');
    fees.forEach((fee) => {
      const row = document.createElement('tr');
      appendPrintText(row, 'td', '', fee.label);
      appendPrintText(row, 'td', '', formatAmount(fee.amount));
      body.append(row);
    });

    const totalRow = document.createElement('tr');
    totalRow.className = 'payment-print-total';
    appendPrintText(totalRow, 'th', '', 'الإجمالي');
    appendPrintText(totalRow, 'th', '', formatAmount(totalAmount));
    body.append(totalRow);
    table.append(body);
    parent.append(table);
  }

  function appendPrintMeta(grid, label, value, className = '') {
    const item = document.createElement('div');
    item.className = `payment-print-meta-item${className ? ` ${className}` : ''}`;
    appendPrintText(item, 'span', '', label);
    appendPrintText(item, 'strong', '', value);
    grid.append(item);
  }

  function appendPrintSummary(parent, label, value, className = '') {
    const item = document.createElement('div');
    item.className = `payment-print-summary-line${className ? ` ${className}` : ''}`;
    appendPrintText(item, 'span', '', label);
    appendPrintText(item, 'strong', '', value);
    parent.append(item);
  }

  function appendPrintFooter(parent) {
    const footer = document.createElement('footer');
    footer.className = 'payment-print-footer';
    appendPrintText(footer, 'p', '', 'هذا المستند صادر من بوابة عمارة ٤٢، ويعرض البيانات المسجلة بالنظام وقت الإصدار.');
    appendPrintText(footer, 'p', '', 'إيصال إلكتروني لإثبات تسجيل حالة السداد، وليس مستند تحصيل رسميًا.');
    parent.append(footer);
  }

  function printPaymentDocument(selectedPayment = null) {
    const summary = state.paymentSummary;
    if (!summary || !summary.history.length) return;

    const documentRoot = $('paymentPrintDocument');
    documentRoot.replaceChildren();
    documentRoot.className = `payment-print-document ${selectedPayment ? 'is-receipt' : 'is-statement'}`;
    const sheet = document.createElement('article');
    sheet.className = 'payment-print-sheet';
    documentRoot.append(sheet);

    const header = document.createElement('header');
    header.className = 'payment-print-header';
    const brand = document.createElement('div');
    brand.className = 'payment-print-brand';
    appendPrintText(brand, 'strong', '', 'عمارة ٤٢');
    appendPrintText(brand, 'span', '', 'كمبوند بداية');
    const documentType = document.createElement('div');
    documentType.className = 'payment-print-document-type';
    appendPrintText(documentType, 'span', '', 'إدارة المرافق');
    appendPrintText(documentType, 'strong', '', 'الصيانة والاشتراكات');
    header.append(brand, documentType);
    sheet.append(header);

    const title = document.createElement('div');
    title.className = 'payment-print-title';
    appendPrintText(title, 'h1', '', selectedPayment ? 'إيصال تسجيل سداد' : 'كشف حساب الشقة');
    appendPrintText(
      title,
      'p',
      '',
      selectedPayment
        ? 'تفاصيل المبلغ المسجل لهذه الدورة'
        : 'ملخص الفترات المسجلة في النظام'
    );
    sheet.append(title);

    const issuedAt = new Date().toLocaleDateString('ar-EG', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
    const metadata = document.createElement('div');
    metadata.className = 'payment-print-metadata';
    appendPrintMeta(metadata, 'رقم الشقة', summary.unit_number);
    appendPrintMeta(metadata, 'تاريخ الإصدار', issuedAt);

    if (selectedPayment) {
      appendPrintMeta(metadata, 'دورة الفوترة', formatMonth(selectedPayment.billing_month));
      appendPrintMeta(metadata, 'حالة السداد', 'تم تسجيل السداد', 'is-paid');
      appendPrintMeta(
        metadata,
        'تاريخ السداد',
        selectedPayment.paid_at ? formatDate(selectedPayment.paid_at) : 'غير مسجل'
      );
      sheet.append(metadata);

      appendPrintText(sheet, 'h2', 'payment-print-section-title', 'تفاصيل السداد');
      renderPrintTable(sheet, selectedPayment.fees, selectedPayment.amount);
      const paidSummary = document.createElement('div');
      paidSummary.className = 'payment-print-receipt-total';
      appendPrintText(paidSummary, 'span', '', 'إجمالي المبلغ المسجل');
      appendPrintText(paidSummary, 'strong', '', formatAmount(selectedPayment.amount));
      sheet.append(paidSummary);
    } else {
      const oldestPeriod = summary.history[summary.history.length - 1];
      appendPrintMeta(
        metadata,
        'الفترة',
        `${formatMonth(oldestPeriod.billing_month)} – ${formatMonth(summary.history[0].billing_month)}`
      );
      appendPrintMeta(metadata, 'عدد الدورات', summary.history.length.toLocaleString('ar-EG'));
      sheet.append(metadata);

      const paidTotal = summary.history.reduce(
        (total, payment) => total + (payment.is_paid ? payment.amount : 0),
        0
      );
      const dueTotal = summary.history.reduce(
        (total, payment) => total + (payment.is_paid ? 0 : payment.amount),
        0
      );
      const totals = document.createElement('div');
      totals.className = 'payment-print-summary';
      appendPrintSummary(totals, 'إجمالي المسدّد', formatAmount(paidTotal), 'is-paid');
      appendPrintSummary(totals, 'إجمالي المستحق', formatAmount(dueTotal), 'is-due');
      sheet.append(totals);
      appendPrintText(sheet, 'h2', 'payment-print-section-title', 'حركة الحساب');

      for (const payment of summary.history) {
        const section = document.createElement('section');
        section.className = 'payment-print-period-section';
        const periodHeader = document.createElement('div');
        periodHeader.className = 'payment-print-period-header';
        appendPrintText(
          periodHeader,
          'h2',
          'payment-print-period',
          formatMonth(payment.billing_month)
        );
        appendPrintText(
          periodHeader,
          'span',
          `payment-print-period-status ${payment.is_paid ? 'is-paid' : 'is-due'}`,
          payment.is_paid ? 'مدفوع' : 'مستحق'
        );
        section.append(periodHeader);
        if (payment.is_paid) {
          appendPrintText(
            section,
            'p',
            'payment-print-period-date',
            `تاريخ تسجيل السداد: ${payment.paid_at ? formatDate(payment.paid_at) : 'غير مسجل'}`
          );
        }
        renderPrintTable(section, payment.fees, payment.amount);
        sheet.append(section);
      }

      appendPrintText(
        sheet,
        'p',
        'payment-print-data-note',
        'الإجماليات تشمل الدورات الظاهرة في هذا الكشف فقط (بحد أقصى 12 دورة فوترة).'
      );
    }

    appendPrintFooter(sheet);
    document.body.classList.add('printing-payment-document');
    window.print();
  }

  function renderFeeBreakdown(payment) {
    const container = $('residentPaymentBreakdown');
    container.replaceChildren();

    for (const fee of payment.fees) {
      const row = document.createElement('div');
      row.className = 'payment-fee-row';

      const label = document.createElement('span');
      label.textContent = fee.label;
      const amount = document.createElement('strong');
      amount.textContent = formatAmount(fee.amount);
      row.append(label, amount);
      container.append(row);
    }

    const total = document.createElement('div');
    total.className = 'payment-fee-row payment-fee-total';
    const totalLabel = document.createElement('strong');
    totalLabel.textContent = 'إجمالي المستحق';
    const totalAmount = document.createElement('strong');
    totalAmount.textContent = formatAmount(payment.total_amount);
    total.append(totalLabel, totalAmount);
    container.append(total);
  }

  function renderStatus(payment) {
    $('resUnitLabel').textContent =
      `شقة ${payment.unit_number} · ${formatMonth(payment.billing_month)}`;
    $('resFeeAmount').replaceChildren(
      document.createTextNode(formatAmount(payment.total_amount)),
      Object.assign(document.createElement('span'), { textContent: ' / شهر' })
    );

    const chip = $('resStatusChip');
    chip.className = `status-chip ${payment.is_paid ? 'paid' : 'due'}`;
    $('resStatusText').textContent = payment.is_paid ? 'مدفوع' : 'مستحق';

    const banner = $('resBanner');
    banner.classList.toggle('is-due', !payment.is_paid);
    const bannerIcon = $('resBannerIcon');
    bannerIcon.setAttribute('data-lucide', payment.is_paid ? 'check-circle-2' : 'alert-circle');
    bannerIcon.style.color = payment.is_paid ? 'var(--success)' : 'var(--danger)';
    $('resBannerText').textContent = payment.is_paid
      ? 'تم تسجيل سداد جميع مستحقات هذا الشهر.'
      : 'لم يُسجَّل سداد مستحقات هذا الشهر بعد. راجع تفاصيل المصاريف أو تواصل مع الإدارة.';
    renderFeeBreakdown(payment);
  }

  function renderHistory(summary) {
    const history = summary.history;
    const container = $('residentHistoryList');
    container.replaceChildren();

    const paidTotal = history.reduce(
      (total, payment) => total + (payment.is_paid ? payment.amount : 0),
      0
    );
    const dueTotal = history.reduce(
      (total, payment) => total + (payment.is_paid ? 0 : payment.amount),
      0
    );
    $('statementPaidTotal').textContent = formatAmount(paidTotal);
    $('statementDueTotal').textContent = formatAmount(dueTotal);
    $('printStatementBtn').disabled = history.length === 0;

    if (!history.length) {
      const empty = document.createElement('p');
      empty.className = 'payments-empty';
      empty.textContent = 'لا توجد مدفوعات مسجلة حتى الآن.';
      container.append(empty);
      return;
    }

    for (const payment of history) {
      const row = document.createElement('div');
      row.className = 'list-row';

      const left = document.createElement('div');
      left.className = 'list-left';
      const iconBox = document.createElement('div');
      iconBox.className = `unit-box${payment.is_paid ? '' : ' is-due'}`;
      iconBox.setAttribute('aria-hidden', 'true');
      const icon = document.createElement('i');
      icon.setAttribute('data-lucide', payment.is_paid ? 'check' : 'clock');
      iconBox.append(icon);

      const details = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'list-title';
      title.textContent = formatMonth(payment.billing_month);
      const subtitle = document.createElement('div');
      subtitle.className = 'list-sub';
      subtitle.textContent = `${payment.is_paid
        ? (payment.paid_at ? formatDate(payment.paid_at) : 'تاريخ السداد غير مسجل')
        : 'غير مسدد'} · ${formatAmount(payment.amount)}`;
      details.append(title, subtitle);
      left.append(iconBox, details);

      const status = document.createElement('span');
      status.className = `status-chip ${payment.is_paid ? 'paid' : 'due'}`;
      const dot = document.createElement('span');
      dot.className = 'status-dot';
      const label = document.createElement('span');
      label.textContent = payment.is_paid ? 'مدفوع' : 'مستحق';
      status.append(dot, label);

      row.classList.add('payment-history-row');
      row.append(left, status);
      if (payment.is_paid) {
        const actions = document.createElement('div');
        actions.className = 'history-actions';
        const receiptButton = document.createElement('button');
        receiptButton.type = 'button';
        receiptButton.className = 'payments-print-btn receipt-btn';
        const receiptIcon = document.createElement('i');
        receiptIcon.setAttribute('data-lucide', 'receipt-text');
        receiptIcon.setAttribute('aria-hidden', 'true');
        const receiptLabel = document.createElement('span');
        receiptLabel.textContent = 'طباعة الإيصال';
        receiptButton.append(receiptIcon, receiptLabel);
        receiptButton.addEventListener('click', () => printPaymentDocument(payment));
        actions.append(receiptButton);
        row.append(actions);
      }
      container.append(row);
    }

    window.lucide?.createIcons();
  }

  function showLoadError(error) {
    console.error('Unable to load resident apartment payments:', error);
    document.documentElement.classList.remove('auth-pending', 'page-loading');
    document.documentElement.removeAttribute('aria-busy');
    $('resUnitLabel').textContent = 'تعذر تحميل بيانات السداد';
    $('resFeeAmount').textContent = '—';
    $('residentPaymentBreakdown').replaceChildren();
    $('resStatusChip').className = 'status-chip due';
    $('resStatusText').textContent = 'غير متاح';
    $('resBanner').classList.add('is-due');
    $('resBannerText').textContent = 'تعذر تحميل حالة السداد. تحقق من اتصال الإنترنت ثم أعد المحاولة.';

    const container = $('residentHistoryList');
    container.replaceChildren();
    $('statementPaidTotal').textContent = '—';
    $('statementDueTotal').textContent = '—';
    $('printStatementBtn').disabled = true;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'payments-retry';
    retry.textContent = 'إعادة المحاولة';
    retry.addEventListener('click', loadPayments);
    container.append(retry);
  }

  async function loadPayments() {
    if (state.loading) return;
    state.loading = true;
    try {
      if (!client || !window.BidayaAuthGuard) {
        throw new Error('Resident authentication is unavailable');
      }

      const resident = await window.BidayaAuthGuard.requireResident();
      if (!resident) return;
      const dashboard = resident.context.resident_dashboard;
      $('sidebarUserName').textContent =
        typeof dashboard?.full_name === 'string' ? dashboard.full_name : 'حساب الساكن';

      const { data, error } = await client.rpc('resident_get_apartment_payment_history');
      if (error) throw error;

      const summary = parsePaymentSummary(data);
      $('sidebarUserUnit').textContent = `شقة ${summary.unit_number} · عمارة ٤٢`;
      state.paymentSummary = summary;
      renderStatus(summary);
      renderHistory(summary);
    } catch (error) {
      showLoadError(error);
    } finally {
      state.loading = false;
    }
  }

  $('themeBtn').addEventListener('click', () => applyTheme(!state.dark));
  $('sideLogoutBtn').addEventListener('click', logout);
  $('printStatementBtn').addEventListener('click', () => printPaymentDocument());
  window.addEventListener('afterprint', () => {
    document.body.classList.remove('printing-payment-document');
    $('paymentPrintDocument').replaceChildren();
  });
  applyTheme(state.dark);
  document.addEventListener('DOMContentLoaded', loadPayments, { once: true });
})();
