let productTrendChart = null;
let salesShareChart = null;
let signalMixChart = null;
let reportDiagramCharts = [];
let dailySalesReportChart = null;
let adSpendSimulatorChart = null;
let currentOptimizationEngine = null;
let currentSimulatorRecommendationDetail = '';

let currentFilters = {
  country: 'All',
  industry: 'All',
  product: 'All',
  time_window: 'last_30_days'
};

let filterOptions = {
  products: [],
  productsByIndustry: {}
};

let topProductsCache = [];
let selectedRankingProduct = null;
let rankingProductSelectedByUser = false;
let accountReturnSectionId = null;
let sectionHistoryLocked = false;

const roleProfiles = {
  Admin: {
    user: 'Leonite',
    canExport: true,
    canViewReports: true,
    canClearLog: true,
    canViewActivityLog: true,
    detail: ''
  },
  Analyst: {
    user: 'Nora Analyst',
    canExport: true,
    canViewReports: true,
    canClearLog: false,
    canViewActivityLog: false,
    detail: 'Can analyze markets, view protected reports, and export files.'
  },
  Viewer: {
    user: 'Leo Viewer',
    canExport: false,
    canViewReports: false,
    canClearLog: false,
    canViewActivityLog: false,
    detail: 'Read-only access. Exports and detailed report data are locked.'
  }
};

let currentAccount = null;
let currentRole = currentAccount?.role || 'Viewer';
let activityLog = [];
let lastDashboardData = null;
let authMode = 'login';
let authRequestInFlight = false;

const defaultUserSettings = {
  theme: 'dark',
  currency: 'EUR',
  forecastConfidence: 'balanced',
  alertSensitivity: 'medium',
  dataPrivacy: false,
  exportFormat: 'csv'
};

let userSettings = { ...defaultUserSettings };
const accountCacheKey = 'pulsedata_account';

function sectionFromHash() {
  const sectionId = window.location.hash.replace('#', '');
  const section = sectionId ? document.getElementById(sectionId) : null;
  return section?.classList.contains('page-section') ? sectionId : null;
}

function sectionIsAvailable(sectionId) {
  const section = document.getElementById(sectionId);
  return Boolean(section && !section.hidden && section.style.display !== 'none');
}

function resolveHistorySection(sectionId) {
  if (currentAccount && sectionId === 'landingSection') {
    return 'overviewSection';
  }

  return sectionIsAvailable(sectionId) ? sectionId : 'overviewSection';
}

function writeSectionHistory(sectionId, mode = 'push') {
  if (sectionHistoryLocked || !window.history?.[`${mode}State`] || !document.getElementById(sectionId)) {
    return;
  }

  if (window.history.state?.sectionId === sectionId && window.location.hash === `#${sectionId}`) {
    return;
  }

  window.history[`${mode}State`]({ sectionId }, '', `#${sectionId}`);
}

function setupSectionHistory() {
  if ('scrollRestoration' in window.history) {
    window.history.scrollRestoration = 'manual';
  }

  const startupSectionId = currentAccount ? 'overviewSection' : 'landingSection';
  activateSection(startupSectionId);
  writeSectionHistory(startupSectionId, 'replace');

  window.addEventListener('popstate', event => {
    const targetSectionId = resolveHistorySection(event.state?.sectionId || sectionFromHash() || 'landingSection');

    sectionHistoryLocked = true;
    activateSection(targetSectionId);
    sectionHistoryLocked = false;
  });
}

const currencyOptions = {
  EUR: { label: 'Euro (€)', symbol: '\u20ac', rate: 0.92, suffix: false },
  ALL: { label: 'Albanian Lek (ALL)', symbol: 'ALL', rate: 92, suffix: true },
  RSD: { label: 'Serbian Dinar (RSD)', symbol: 'RSD', rate: 108, suffix: true },
  MKD: { label: 'Macedonian Denar (MKD)', symbol: 'MKD', rate: 57, suffix: true }
};

const forecastConfidenceMultipliers = {
  conservative: 1.35,
  balanced: 1,
  aggressive: 0.72
};

const passwordRuleMessage = 'Password must be at least 8 characters and include 1 uppercase letter, 1 number, and 1 symbol.';
const nameRuleMessage = 'Name can contain letters and spaces only.';

function validateStrongPassword(password) {
  return password.length >= 8
    && /[A-Z]/.test(password)
    && /\d/.test(password)
    && /[^A-Za-z0-9]/.test(password);
}

function missingFieldsMessage(fields) {
  return `Please fill: ${fields.join(', ')}.`;
}

function validateNameValue(name) {
  return /^[\p{L}\s]+$/u.test(name);
}

function setFieldError(errorId, message = '') {
  const errorEl = document.getElementById(errorId);
  if (errorEl) {
    errorEl.textContent = message;
  }
}

function clearFieldErrors(errorIds) {
  errorIds.forEach(errorId => setFieldError(errorId));
}

function validateAuthFields() {
  const name = document.getElementById('authNameInput')?.value.trim() || '';
  const email = document.getElementById('authEmailInput')?.value.trim().toLowerCase() || '';
  const password = document.getElementById('authPasswordInput')?.value || '';
  const confirmPassword = document.getElementById('authConfirmPasswordInput')?.value || '';
  let isValid = true;

  clearFieldErrors(['authNameError', 'authEmailError', 'authPasswordError', 'authConfirmPasswordError']);

  if (authMode === 'signup' && !name) {
    setFieldError('authNameError', 'Please fill name.');
    isValid = false;
  } else if (authMode === 'signup' && !validateNameValue(name)) {
    setFieldError('authNameError', nameRuleMessage);
    isValid = false;
  }

  if (!email) {
    setFieldError('authEmailError', 'Please fill email.');
    isValid = false;
  }

  if (!password) {
    setFieldError('authPasswordError', 'Please fill password.');
    isValid = false;
  } else if (authMode === 'signup' && !validateStrongPassword(password)) {
    setFieldError('authPasswordError', passwordRuleMessage);
    isValid = false;
  }

  if (authMode === 'signup' && !confirmPassword) {
    setFieldError('authConfirmPasswordError', 'Please fill password confirmation.');
    isValid = false;
  } else if (authMode === 'signup' && password && confirmPassword && password !== confirmPassword) {
    setFieldError('authConfirmPasswordError', 'Password confirmation must match the password.');
    isValid = false;
  }

  return isValid;
}

function validateAuthFormLive() {
  validateAuthFields();
  authMessage('', 'neutral');
}

function validateAccountNameField() {
  const name = document.getElementById('accountNameInput')?.value.trim() || '';
  setFieldError('accountNameError');

  if (!name) {
    setFieldError('accountNameError', 'Please fill name.');
    return false;
  }

  if (!validateNameValue(name)) {
    setFieldError('accountNameError', nameRuleMessage);
    return false;
  }

  return true;
}

function validateAccountPasswordFields() {
  const currentPassword = document.getElementById('currentPasswordInput')?.value || '';
  const newPassword = document.getElementById('newPasswordInput')?.value || '';
  const confirmPassword = document.getElementById('confirmNewPasswordInput')?.value || '';
  let isValid = true;

  clearFieldErrors(['currentPasswordError', 'newPasswordError', 'confirmNewPasswordError']);
  if (!currentPassword) {
    setFieldError('currentPasswordError', 'Please fill current password.');
    isValid = false;
  }

  if (!newPassword) {
    setFieldError('newPasswordError', 'Please fill new password.');
    isValid = false;
  } else if (!validateStrongPassword(newPassword)) {
    setFieldError('newPasswordError', passwordRuleMessage);
    isValid = false;
  }

  if (!confirmPassword) {
    setFieldError('confirmNewPasswordError', 'Please fill password confirmation.');
    isValid = false;
  } else if (newPassword && confirmPassword && newPassword !== confirmPassword) {
    setFieldError('confirmNewPasswordError', 'Password confirmation must match the new password.');
    isValid = false;
  }

  return isValid;
}

function validateAccountPasswordLive() {
  const currentPassword = document.getElementById('currentPasswordInput')?.value || '';
  const newPassword = document.getElementById('newPasswordInput')?.value || '';
  const confirmPassword = document.getElementById('confirmNewPasswordInput')?.value || '';

  if (!currentPassword && !newPassword && !confirmPassword) {
    clearFieldErrors(['currentPasswordError', 'newPasswordError', 'confirmNewPasswordError']);
    return;
  }

  validateAccountPasswordFields();
  accountSettingsMessage('', 'neutral');
}

function loadUserSettings() {
  try {
    const savedSettings = JSON.parse(localStorage.getItem('microtrend_settings') || '{}');
    return {
      ...defaultUserSettings,
      theme: savedSettings.theme || defaultUserSettings.theme,
      currency: savedSettings.currency || defaultUserSettings.currency,
      exportFormat: savedSettings.exportFormat || defaultUserSettings.exportFormat
    };
  } catch (error) {
    return { ...defaultUserSettings };
  }
}

function saveUserSettings() {
  localStorage.setItem('microtrend_settings', JSON.stringify(userSettings));
}

function applyUserSettings() {
  document.body.dataset.theme = userSettings.theme;

  if (window.Chart) {
    Chart.defaults.animation = { duration: 700 };
  }
}

function renderSettingsPanel() {
  const darkButton = document.getElementById('darkThemeBtn');
  const lightButton = document.getElementById('lightThemeBtn');
  const currencySelect = document.getElementById('currencySelect');
  const accessTitle = document.getElementById('settingsAccessTitle');
  const accessDetail = document.getElementById('settingsAccessDetail');
  const accountNameInput = document.getElementById('accountNameInput');
  const accountControls = document.getElementById('accountSettingsControls');
  const accountInputs = document.querySelectorAll('#accountSettingsControls input, #accountSettingsControls button');
  const accountInfoName = document.getElementById('accountInfoName');
  const accountInfoEmail = document.getElementById('accountInfoEmail');
  const accountInfoRole = document.getElementById('accountInfoRole');

  darkButton?.classList.toggle('active', userSettings.theme === 'dark');
  lightButton?.classList.toggle('active', userSettings.theme === 'light');

  if (currencySelect) {
    currencySelect.value = userSettings.currency;
  }

  if (accessTitle && accessDetail) {
    accessTitle.textContent = `${currentRole} settings`;
    accessDetail.textContent = currentRole === 'Viewer'
      ? 'Viewer can use Dashboard, Top Products, Insights, and Settings.'
      : currentRole === 'Admin'
        ? 'Admin can use all sections, exports, protected reports, and activity logs.'
        : 'Analyst can use market analysis, exports, reports, settings, and suggestions.';
  }

  if (accountControls) {
    accountControls.hidden = false;
  }

  if (accountNameInput && currentAccount) {
    accountNameInput.value = currentAccount.name || '';
  }

  if (accountInfoName) {
    accountInfoName.textContent = currentAccount?.name || 'Guest viewer';
  }

  if (accountInfoEmail) {
    accountInfoEmail.textContent = currentAccount?.email || 'Not signed in';
  }

  if (accountInfoRole) {
    accountInfoRole.textContent = currentAccount?.role || currentRole;
  }

  accountInputs.forEach(control => {
    control.disabled = false;
  });

}

function showAccountManageView(showManageView) {
  const accountManageTopbar = document.getElementById('accountManageTopbar');
  const accountInfoPanel = document.getElementById('accountInfoPanel');
  const headerAccountProfile = document.getElementById('headerAccountProfile');
  const settingsHeader = document.getElementById('settingsHeader');
  const settingsTitle = document.getElementById('settingsTitle');
  const settingsMainView = document.getElementById('settingsMainView');
  const accountManageView = document.getElementById('accountManageView');

  document.body.dataset.accountManageOpen = showManageView ? 'true' : 'false';

  if (accountManageTopbar) {
    accountManageTopbar.hidden = !showManageView;
  }

  if (accountInfoPanel) {
    accountInfoPanel.hidden = !showManageView;
  }

  if (headerAccountProfile) {
    headerAccountProfile.hidden = showManageView;
  }

  if (settingsHeader) {
    settingsHeader.hidden = false;
  }

  if (settingsTitle) {
    settingsTitle.textContent = showManageView ? 'Settings / Manage Account' : 'Settings';
  }

  if (settingsMainView) {
    settingsMainView.hidden = showManageView;
  }

  if (accountManageView) {
    accountManageView.hidden = !showManageView;
  }

  if (!showManageView) {
    accountSettingsMessage('');
    clearAccountSettingsFields();
    setAccountAction(null);
    clearFieldErrors([
      'accountNameError',
      'currentPasswordError',
      'newPasswordError',
      'confirmNewPasswordError',
      'deletePasswordError'
    ]);
  }

  if (showManageView) {
    setAccountAction(null);
  }

  renderSettingsPanel();
}

function setAccountAction(action) {
  document.querySelectorAll('.account-action-option').forEach(button => {
    button.classList.toggle('active', button.dataset.accountAction === action);
  });

  document.querySelectorAll('[data-account-form]').forEach(form => {
    form.hidden = form.dataset.accountForm !== action;
  });

  accountSettingsMessage('', 'neutral');
  clearFieldErrors([
    'accountNameError',
    'currentPasswordError',
    'newPasswordError',
    'confirmNewPasswordError',
    'deletePasswordError'
  ]);
}

function accountSettingsMessage(text, tone = 'neutral') {
  const message = document.getElementById('accountSettingsMessage');
  if (!message) {
    return;
  }

  message.textContent = text;
  message.dataset.tone = tone;
}

function clearAccountSettingsFields() {
  [
    'currentPasswordInput',
    'newPasswordInput',
    'confirmNewPasswordInput',
    'deletePasswordInput'
  ].forEach(inputId => {
    const input = document.getElementById(inputId);
    if (input) {
      input.value = '';
    }
  });
}

function activeProfile() {
  const profile = roleProfiles[currentRole] || roleProfiles.Viewer;
  return {
    ...profile,
    user: currentAccount?.name || profile.user
  };
}

function normalizeAccount(account) {
  if (!account) {
    return null;
  }

  return account;
}

function saveSession(account) {
  currentAccount = normalizeAccount(account);
  currentRole = account?.role || 'Viewer';

  if (currentAccount) {
    localStorage.setItem(accountCacheKey, JSON.stringify(currentAccount));
  } else {
    localStorage.removeItem(accountCacheKey);
  }
}

function refreshAccessUI() {
  renderAccountPanel();
  applyRoleAccessState();
  renderReportAccessPanel();
}

async function loadSession() {
  localStorage.removeItem(accountCacheKey);
  currentAccount = null;
  currentRole = 'Viewer';

  try {
    const response = await fetch('/api/auth/session', {
      credentials: 'same-origin',
      cache: 'no-store'
    });
    const data = await response.json();
    const serverAccount = data.account?.role === 'Viewer' ? null : data.account;

    saveSession(serverAccount);
  } catch (error) {
    console.error('Unable to restore session', error);
    saveSession(null);
  }
}

async function refreshAccountFromServer() {
  try {
    const response = await fetch(`/api/auth/session?ts=${Date.now()}`, {
      credentials: 'same-origin',
      cache: 'no-store'
    });
    const data = await response.json();
    const serverAccount = data.account?.role === 'Viewer' ? null : data.account;
    saveSession(serverAccount);
    refreshAccessUI();
  } catch (error) {
    console.error('Unable to refresh account from server', error);
  }
}

async function loadActivityLog() {
  try {
    const response = await fetch('/api/activity-log');
    const data = await response.json();
    activityLog = data.items || [];
  } catch (error) {
    console.error('Unable to load activity log', error);
    activityLog = [];
  }
  renderActivityLog();
}

function isImportantActivity(action) {
  return action === 'Logged in'
    || action === 'Logged out'
    || action === 'Signed up'
    || action === 'Changed name'
    || action === 'Changed password'
    || action === 'Deleted account'
    || action.startsWith('Exported ');
}

async function addActivity(action, section, details) {
  if (!isImportantActivity(action)) {
    return;
  }

  try {
    const response = await fetch('/api/activity-log', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action, section, details })
    });
    const data = await response.json();
    activityLog = data.items || activityLog;
  } catch (error) {
    activityLog.unshift({
      time: new Date().toLocaleString(),
      user: activeProfile().user,
      role: currentRole,
      action,
      section,
      details
    });
    activityLog = activityLog.slice(0, 80);
  }
  renderActivityLog();
}

function roleCan(permission) {
  return Boolean(activeProfile()[permission]);
}

function applyRoleAccessState() {
  document.body.dataset.role = currentRole.toLowerCase();
  const isAuthenticated = Boolean(currentAccount);

  const viewerAllowedSections = new Set(['landingSection', 'overviewSection', 'rankingSection', 'insightsSection', 'settingsSection']);
  document.querySelectorAll('.nav-btn[data-section]').forEach(navButton => {
    const sectionId = navButton.dataset.section;
    const hiddenForViewer = currentRole === 'Viewer' && !viewerAllowedSections.has(sectionId);
    const hiddenForLoggedIn = isAuthenticated && sectionId === 'landingSection';
    const shouldHide = hiddenForViewer || hiddenForLoggedIn;

    navButton.hidden = shouldHide;
    navButton.style.display = shouldHide ? 'none' : 'flex';
    navButton.disabled = shouldHide;
  });

  document.querySelectorAll('.page-section').forEach(section => {
    const hiddenForViewer = currentRole === 'Viewer' && !viewerAllowedSections.has(section.id);
    const hiddenForLoggedIn = isAuthenticated && section.id === 'landingSection';
    const shouldHide = hiddenForViewer || hiddenForLoggedIn;

    if (section.id !== 'activitySection') {
      section.hidden = shouldHide;
      section.style.display = shouldHide ? 'none' : '';
    }
  });

  const activityNav = document.querySelector('.nav-btn[data-section="activitySection"]');
  if (activityNav) {
    const locked = !roleCan('canViewActivityLog');
    activityNav.disabled = locked;
    activityNav.classList.toggle('locked', locked);
    activityNav.hidden = locked;
    activityNav.style.display = locked ? 'none' : 'flex';
    activityNav.title = locked ? 'Activity Log is available only to Admin.' : '';
  }

  const activitySection = document.getElementById('activitySection');
  if (activitySection) {
    activitySection.hidden = !roleCan('canViewActivityLog');
    activitySection.style.display = roleCan('canViewActivityLog') ? '' : 'none';
  }

  const activeSection = document.querySelector('.page-section.active');
  const activeSectionHidden = activeSection?.hidden || activeSection?.style.display === 'none';
  if ((activeSection?.id === 'activitySection' && !roleCan('canViewActivityLog')) || activeSectionHidden) {
    activateSection('overviewSection');
  } else if (activeSection?.id) {
    updateFilterVisibility(activeSection.id);
  }

  renderSettingsPanel();
}

function renderAccountPanel() {
  const roleBadge = document.getElementById('activeRoleBadge');
  const accountName = document.getElementById('accountNameValue');
  const accountDetail = document.getElementById('accountAccessDetail');
  const loginButton = document.getElementById('openLoginBtn');
  const signupButton = document.getElementById('openSignupBtn');
  const logoutButton = document.getElementById('logoutBtn');
  const profileMenu = document.getElementById('profileMenu');
  document.body.dataset.authenticated = currentAccount ? 'true' : 'false';

  if (roleBadge) {
    roleBadge.textContent = currentRole;
    roleBadge.className = currentRole.toLowerCase();
    roleBadge.hidden = true;
  }

  if (accountName) {
    const displayName = currentAccount?.name || 'Guest viewer';
    accountName.textContent = displayName;
    accountName.classList.add('signed-in-name');
    accountName.title = currentAccount ? 'Manage account' : 'Log in';
  }

  if (accountDetail) {
    accountDetail.textContent = '';
    accountDetail.hidden = true;
  }

  if (loginButton && signupButton && logoutButton) {
    loginButton.hidden = Boolean(currentAccount);
    signupButton.hidden = Boolean(currentAccount);
    logoutButton.hidden = true;
    logoutButton.parentElement.hidden = Boolean(currentAccount);
    logoutButton.parentElement?.classList.toggle('signed-in', Boolean(currentAccount));
    logoutButton.closest('.security-profile')?.classList.toggle('signed-in-profile', Boolean(currentAccount));
  }

  if (profileMenu) {
    profileMenu.hidden = !currentAccount;
  }
}

function openAccountDetailsFromHeader() {
  if (!currentAccount) {
    openAuthModal('login');
    return;
  }

  const activeSection = document.querySelector('.page-section.active');
  accountReturnSectionId = activeSection?.id && activeSection.id !== 'settingsSection'
    ? activeSection.id
    : null;

  activateSection('settingsSection');
  writeSectionHistory('settingsSection');
  showAccountManageView(true);
}

async function logoutCurrentAccount() {
  await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      account: currentAccount
    })
  });
  saveSession(null);
  window.location.reload();
}

function populateSelect(selectId, items, isObject = false) {
  const select = document.getElementById(selectId);
  select.innerHTML = '';

  items.forEach(item => {
    const option = document.createElement('option');
    option.value = isObject ? item.value : item;
    option.textContent = isObject ? item.label : item;
    select.appendChild(option);
  });
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('en-US');
}

function formatCompactNumber(value) {
  const number = Number(value || 0);
  const absolute = Math.abs(number);

  if (absolute >= 1_000_000_000) {
    return `${(number / 1_000_000_000).toFixed(1)}B`;
  }

  if (absolute >= 1_000_000) {
    return `${(number / 1_000_000).toFixed(1)}M`;
  }

  if (absolute >= 10_000) {
    return `${(number / 1_000).toFixed(1)}K`;
  }

  if (absolute >= 1_000) {
    return formatNumber(number.toFixed(0));
  }

  return formatNumber(number.toFixed(2));
}

function shouldMaskSensitiveNumbers() {
  return Boolean(userSettings.dataPrivacy) && currentRole !== 'Admin';
}

function formatMoney(value) {
  if (shouldMaskSensitiveNumbers()) {
    return 'Hidden';
  }

  const currency = currencyOptions[userSettings.currency] || currencyOptions.EUR;
  const convertedValue = Number(value || 0) * currency.rate;
  const formattedValue = formatCompactNumber(convertedValue);

  return currency.suffix
    ? `${formattedValue} ${currency.symbol}`
    : `${currency.symbol}${formattedValue}`;
}

function expectedProfitGainForEngine(engine) {
  const directGain = Number(engine?.expected_profit_gain ?? engine?.profit_gain);
  if (Number.isFinite(directGain)) {
    return directGain;
  }

  const recommendedProfit = Number(engine?.recommended_scenario?.profit || 0);
  const currentProfit = Number(engine?.current_scenario?.profit || 0);
  return recommendedProfit - currentProfit;
}

function recommendationTextForEngine(engine) {
  const lift = Number(engine?.recommended_lift_percent || engine?.recommended_scenario?.lift_percent || 0);
  const profitGain = expectedProfitGainForEngine(engine);
  const confidence = Math.round(Number(engine?.confidence_score || 0));
  return `Based on historical performance, changing spend by ${lift >= 0 ? '+' : ''}${formatNumber(lift)}% is expected to generate ${formatMoney(profitGain)} additional profit with ${confidence}% confidence.`;
}

function formatCurrencyAwareReason(reason) {
  return String(reason || '').replace(
    /Marginal profit at the recommended scenario is (-?\d+(?:\.\d+)?)/,
    (_match, value) => `Marginal profit at the recommended scenario is ${formatMoney(Number(value))}`
  );
}

function formatFilterLabel(value) {
  return value && value !== 'All' ? value : 'All';
}

function isLightTheme() {
  return document.body.dataset.theme === 'light';
}

function themeTextColor() {
  return isLightTheme() ? '#0f172a' : '#edf4f8';
}

function themeMutedColor() {
  return isLightTheme() ? '#334155' : '#dbe7f0';
}

function themeGridColor() {
  return isLightTheme() ? 'rgba(51, 65, 85, 0.22)' : 'rgba(154, 168, 184, 0.16)';
}

function renderFilterSummary() {
  const summary = document.getElementById('filterSummary');
  if (!summary) {
    return;
  }

  const isTopProductsPage = document.body.dataset.activeSection === 'rankingSection';
  const shouldShowProduct = !isTopProductsPage || currentFilters.product !== 'All';
  const items = [
    ['Country', formatFilterLabel(currentFilters.country)],
    ['Category', formatFilterLabel(currentFilters.industry)],
    shouldShowProduct && ['Product', formatFilterLabel(currentFilters.product)],
    ['Time', document.getElementById('timeWindowFilter')?.selectedOptions[0]?.textContent || currentFilters.time_window]
  ].filter(Boolean);

  summary.innerHTML = `
    <span class="filter-line-text">
      ${items.map(([label, value]) => `
        <span class="filter-line-item"><strong>${label}</strong> ${value}</span>
      `).join('<span class="filter-line-separator">/</span>')}
    </span>
  `;
}

function selectedFilterSummary() {
  const windowLabel = document.getElementById('timeWindowFilter')?.selectedOptions[0]?.textContent || currentFilters.time_window;
  const parts = [
    `Country: ${formatFilterLabel(currentFilters.country)}`,
    `Category: ${formatFilterLabel(currentFilters.industry)}`
  ];

  if (document.body.dataset.activeSection !== 'rankingSection' || currentFilters.product !== 'All') {
    parts.push(`Product: ${formatFilterLabel(currentFilters.product)}`);
  }

  parts.push(`Time: ${windowLabel}`);
  return parts.join(', ');
}

function productOptionsForIndustry(industry) {
  if (!industry || industry === 'All') {
    return filterOptions.products;
  }

  return ['All', ...(filterOptions.productsByIndustry[industry] || [])];
}

function updateProductOptionsForIndustry() {
  const productFilter = document.getElementById('productFilter');
  const selectedIndustry = document.getElementById('industryFilter').value;
  const previousProduct = productFilter.value;
  const products = productOptionsForIndustry(selectedIndustry);

  populateSelect('productFilter', products);
  productFilter.value = products.includes(previousProduct) ? previousProduct : 'All';
}

async function loadFilterOptions() {
  const response = await fetch('/api/filter-options');
  const data = await response.json();

  if (data.error) {
    console.error(data.error);
    return;
  }

  filterOptions = {
    products: data.products,
    productsByIndustry: data.products_by_industry || {}
  };

  populateSelect('countryFilter', data.countries);
  populateSelect('industryFilter', data.industries);
  populateSelect('productFilter', data.products);
  populateSelect('timeWindowFilter', data.time_windows, true);

  document.getElementById('countryFilter').value = currentFilters.country;
  document.getElementById('industryFilter').value = currentFilters.industry;
  updateProductOptionsForIndustry();
  document.getElementById('productFilter').value = productOptionsForIndustry(currentFilters.industry).includes(currentFilters.product)
    ? currentFilters.product
    : 'All';
  document.getElementById('timeWindowFilter').value = currentFilters.time_window;
}

function renderOverview(overview) {
  document.getElementById('totalSalesValue').textContent = overview.total_sales;
  document.getElementById('totalProductsValue').textContent = overview.total_products;
  document.getElementById('avgDailySalesValue').textContent = overview.avg_daily_sales;

  const isProductSelected = currentFilters.product && currentFilters.product !== 'All';
  const totalProductsCard = document.getElementById('totalProductsCard');
  if (totalProductsCard) {
    totalProductsCard.hidden = Boolean(isProductSelected);
  }
}

function placeAvgPerProductCard(isProductSelected) {
  const card = document.getElementById('avgPerProductCard');
  const label = card?.querySelector('span');
  const value = document.getElementById('avgPerProductValue');
  const statsGrid = document.querySelector('.stats-grid');
  const summaryGrid = document.querySelector('.dashboard-summary-grid');
  const concentrationCard = document.getElementById('salesConcentrationKpiValue')?.closest('.stat-card');
  if (!card || !label || !value || !statsGrid || !summaryGrid) {
    return;
  }

  if (isProductSelected) {
    card.className = 'stat-card';
    label.className = 'stat-label';
    value.className = 'stat-value';
    statsGrid.insertBefore(card, concentrationCard || null);
    summaryGrid.hidden = true;
    return;
  }

  card.className = 'dashboard-summary-card';
  label.className = 'insight-label';
  value.className = '';
  summaryGrid.appendChild(card);
  summaryGrid.hidden = false;
}

function concentrationProfile(share) {
  if (share >= 35) {
    return {
      level: 'High risk',
      tone: 'risk',
      title: 'Sales are leaning on one product',
      detail: 'The leading product owns a large part of the selected sales. Keep stock, pricing, and fallback products under close review.'
    };
  }

  if (share >= 18) {
    return {
      level: 'Medium risk',
      tone: 'warning',
      title: 'This market has a visible leader',
      detail: 'The leader matters, but the selected market still has enough spread to compare challengers and protect category balance.'
    };
  }

  return {
    level: 'Low risk',
    tone: 'good',
    title: 'Sales are well distributed',
    detail: 'Sales are spread across several products, so the market is more balanced and easier to analyze.'
  };
}

function renderDashboardInsights(data) {
  const topProduct = data.top_products[0];
  const secondProduct = data.top_products[1];
  const thirdProduct = data.top_products[2];
  const totalSales = Number(data.overview.total_sales || 0);
  const totalProducts = Number(data.overview.total_products || 0);
  const leadingShareNumber = topProduct && totalSales
    ? (Number(topProduct.total_sales) / totalSales) * 100
    : 0;
  const leadingShare = topProduct && totalSales ? `${leadingShareNumber.toFixed(1)}%` : '-';
  const risk = concentrationProfile(leadingShareNumber);
  const secondShare = secondProduct && totalSales
    ? (Number(secondProduct.total_sales) / totalSales) * 100
    : 0;
  const challengerGap = topProduct && secondProduct
    ? Number(topProduct.total_sales || 0) - Number(secondProduct.total_sales || 0)
    : 0;
  const isProductSelected = currentFilters.product && currentFilters.product !== 'All';
  const leadingProductCard = document.getElementById('leadingProductCard');

  placeAvgPerProductCard(Boolean(isProductSelected));

  if (leadingProductCard) {
    leadingProductCard.hidden = Boolean(isProductSelected);
  }

  document.getElementById('leadingProductValue').textContent = topProduct?.product || '-';
  const salesConcentrationValue = document.getElementById('salesConcentrationValue');
  if (salesConcentrationValue) {
    salesConcentrationValue.textContent = leadingShare;
  }
  document.getElementById('avgPerProductValue').textContent = totalProducts
    ? formatNumber((totalSales / totalProducts).toFixed(2))
    : '-';
  document.getElementById('salesConcentrationKpiValue').textContent = leadingShare;
  document.getElementById('salesConcentrationKpiDetail').textContent = topProduct
    ? `${topProduct.product} share of selected sales`
    : 'Top product share';

  const windowLabel = document.getElementById('timeWindowFilter')?.selectedOptions[0]?.textContent || '-';
  const snapshotWindowValue = document.getElementById('snapshotWindowValue');
  if (snapshotWindowValue) {
    snapshotWindowValue.textContent = windowLabel;
  }

  const riskCard = document.querySelector('.concentration-card, .dashboard-brief-card');
  const riskValue = document.getElementById('concentrationRiskValue');
  const riskTitle = document.getElementById('concentrationRiskTitle');
  const riskDetail = document.getElementById('concentrationRiskDetail');
  const riskChecklist = document.getElementById('riskChecklist');
  riskCard?.classList.remove('good', 'warning', 'risk');
  riskCard?.classList.add(risk.tone);

  if (riskValue) {
    riskValue.textContent = risk.level;
  }

  if (riskTitle) {
    riskTitle.textContent = risk.title;
  }

  if (riskDetail) {
    riskDetail.textContent = risk.detail;
  }

  if (riskChecklist) {
    const checklist = [
      ['Leader share', leadingShare],
      ['Closest challenger', secondProduct ? `${secondProduct.product} (${secondShare.toFixed(1)}%)` : '-'],
      ['Leader gap', secondProduct ? `${formatNumber(challengerGap.toFixed(0))} sales` : '-']
    ];

    riskChecklist.innerHTML = checklist.map(([label, value]) => `
      <div>
        <span>${label}</span>
        <strong>${value}</strong>
      </div>
    `).join('');
  }

  const microTrendList = document.getElementById('microTrendList');
  if (microTrendList) {
    const trendItems = [
      topProduct && {
        label: 'Leader',
        title: topProduct.product,
        body: `${formatNumber(topProduct.total_sales)} sales with ${leadingShare} share in this filtered window.`
      },
      secondProduct && {
        label: 'Challenger',
        title: secondProduct.product,
        body: `${secondShare.toFixed(1)}% share. Compare pricing, visibility, and traffic quality against the leader.`
      },
      thirdProduct && {
        label: 'Watch',
        title: thirdProduct.product,
        body: `${formatNumber(thirdProduct.total_sales)} sales. Keep it visible, but validate demand before scaling.`
      }
    ].filter(Boolean);

    microTrendList.innerHTML = trendItems.length ? trendItems.map(item => `
      <div class="microtrend-item">
        <span>${item.label}</span>
        <div>
          <strong>${item.title}</strong>
          <p>${item.body}</p>
        </div>
      </div>
    `).join('') : '<p class="muted">No micro-trend signals found for this filter set.</p>';
  }

  const signalGrid = document.getElementById('dashboardSignalGrid');
  if (signalGrid) {
    const visits = Number(topProduct?.total_visits || 0);
    const mentions = Number(topProduct?.total_mentions || 0);
    const searchInterest = Number(topProduct?.total_search_interest || 0);
    const salesPerVisit = visits ? Number(topProduct?.total_sales || 0) / visits : 0;
    const selectedMarket = [
      formatFilterLabel(currentFilters.country),
      formatFilterLabel(currentFilters.industry)
    ].filter(value => value !== 'All').join(' / ') || 'All markets';

    const signals = [
      ['Market', selectedMarket, windowLabel],
      ['Breadth', `${formatNumber(totalProducts)} products`, totalProducts <= 3 ? 'Narrow selection' : 'Healthy comparison set'],
      ['Sales / visit', topProduct ? salesPerVisit.toFixed(2) : '-', topProduct ? `Based on ${topProduct.product}` : 'No leader available'],
      ['Demand signals', topProduct ? `${formatNumber(mentions)} mentions` : '-', `${formatNumber(searchInterest)} search interest`]
    ];

    signalGrid.innerHTML = signals.map(([label, value, detail]) => `
      <div class="dashboard-signal-card">
        <span>${label}</span>
        <strong>${value}</strong>
        <small>${detail}</small>
      </div>
    `).join('');
  }

  const focusBoard = document.getElementById('focusBoard');
  if (!focusBoard) {
    return;
  }

  const focusItems = data.top_products.slice(0, 3);
  focusBoard.innerHTML = focusItems.length ? focusItems.map((item, index) => `
    <button class="focus-item" type="button" data-product="${item.product}">
      <span>${index + 1}</span>
      <strong>${item.product}</strong>
      <small>Open product readout</small>
    </button>
  `).join('') : '<p class="muted">No product signals found.</p>';

  focusBoard.querySelectorAll('.focus-item').forEach(item => {
    item.addEventListener('click', async () => {
      const product = item.dataset.product;
      currentFilters.product = product;
      document.getElementById('productFilter').value = product;
      await loadProductChart(product);
      activateSection('overviewSection');
      scrollDashboardTrendIntoView();
    });
  });
}

function renderPremiumInsights(data) {
  const topProduct = data.top_products[0];
  const secondProduct = data.top_products[1];
  const totalSales = Number(data.overview.total_sales || 0);
  const totalProducts = Number(data.overview.total_products || 0);
  const leaderSales = Number(topProduct?.total_sales || 0);
  const leaderShare = totalSales ? ((leaderSales / totalSales) * 100).toFixed(1) : '0.0';
  const windowLabel = document.getElementById('timeWindowFilter')?.selectedOptions[0]?.textContent || '-';
  const country = formatFilterLabel(currentFilters.country);
  const industry = formatFilterLabel(currentFilters.industry);
  const selectedMarket = [country, industry].filter(value => value !== 'All').join(' / ') || 'All markets';

  document.getElementById('executiveReadValue').textContent = formatNumber(totalSales);
  document.getElementById('executiveReadDetail').textContent = topProduct
    ? `${selectedMarket} | ${windowLabel}`
    : 'Adjust the filters to build a market readout.';
  document.getElementById('briefLeaderValue').textContent = topProduct?.product || '-';
  document.getElementById('briefLeaderDetail').textContent = topProduct
    ? `${formatNumber(leaderSales)} sales | ${leaderShare}% share`
    : 'No ranked product is available for this filter set.';
  document.getElementById('briefBreadthValue').textContent = totalProducts ? formatNumber(totalProducts) : '-';
  document.getElementById('briefBreadthDetail').textContent = secondProduct
    ? `Next: ${secondProduct.product} with ${formatNumber(secondProduct.total_sales)} sales`
    : 'The selected slice is narrow; widen filters for comparison.';

  renderReportAccessPanel();
}

const marketMapCountryNames = ['Albania', 'Kosovo', 'Montenegro', 'North Macedonia', 'Serbia'];
const countryGeoJsonUrl = 'https://raw.githubusercontent.com/datasets/geo-countries/master/data/countries.geojson';
const countrySalesPalette = [
  'rgba(103, 232, 249, 0.5)',
  'rgba(253, 224, 71, 0.48)',
  'rgba(253, 164, 175, 0.46)',
  'rgba(134, 239, 172, 0.46)',
  'rgba(216, 180, 254, 0.48)'
];
const lightCountrySalesPalette = [
  'rgba(2, 132, 199, 0.46)',
  'rgba(180, 83, 9, 0.44)',
  'rgba(190, 18, 60, 0.42)',
  'rgba(21, 128, 61, 0.42)',
  'rgba(109, 40, 217, 0.44)'
];
let countryMapInstance = null;
let countryMapLayer = null;
let countryGeoJsonPromise = null;

function normalizeCountryName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/republic of|the|former yugoslav republic of/g, '')
    .replace(/[^a-z]/g, '');
}

function getFeatureCountryName(feature) {
  const props = feature?.properties || {};
  return props.ADMIN || props.NAME || props.name || props.NAME_EN || props.SOVEREIGNT || '';
}

function displayCountryName(name) {
  const normalized = normalizeCountryName(name);
  const match = marketMapCountryNames.find(countryName => normalizeCountryName(countryName) === normalized
    || normalized.includes(normalizeCountryName(countryName)));

  return match || name;
}

function countryMatches(feature, countryName) {
  const normalizedFeature = normalizeCountryName(getFeatureCountryName(feature));
  const normalizedTarget = normalizeCountryName(countryName);
  return normalizedFeature === normalizedTarget || normalizedFeature.includes(normalizedTarget);
}

function countryMetricForFeature(feature, countryMetrics) {
  return countryMetrics.find(metric => countryMatches(feature, metric.country));
}

function countryColorForMetric(metric, countryMetrics) {
  const palette = isLightTheme() ? lightCountrySalesPalette : countrySalesPalette;
  const sortedCountries = countryMetrics
    .slice()
    .sort((a, b) => String(a.country || '').localeCompare(String(b.country || '')));
  const index = Math.max(sortedCountries.findIndex(item => item.country === metric?.country), 0);

  return palette[index % palette.length];
}

function countryMapThemeStyle() {
  if (isLightTheme()) {
    return {
      inactiveStroke: '#b8c3d1',
      inactiveFill: '#edf2f7',
      fallbackFill: 'rgba(2, 132, 199, 0.34)',
      strokeOpacity: 0.86,
      inactiveFillOpacity: 0.36,
      minFillOpacity: 0.42,
      maxFillOpacity: 0.62,
      fillOpacityBase: 0.36,
      fillOpacityScale: 0.26
    };
  }

  return {
    inactiveStroke: '#566579',
    inactiveFill: '#263447',
    fallbackFill: 'rgba(103, 232, 249, 0.36)',
    strokeOpacity: 0.7,
    inactiveFillOpacity: 0.26,
    minFillOpacity: 0.38,
    maxFillOpacity: 0.6,
    fillOpacityBase: 0.34,
    fillOpacityScale: 0.26
  };
}

function countryMapTooltipText(feature, countryMetrics) {
  const countryName = displayCountryName(getFeatureCountryName(feature));
  const metric = countryMetricForFeature(feature, countryMetrics);

  if (!metric) {
    return countryName;
  }

  return `
    <strong>${countryName}</strong>
    <span>${formatNumber(metric.sales)} sales</span>
    <small>${metric.top_category || 'All categories'} leading category</small>
  `;
}

function renderCountryMapLegend(countryMetrics, isAllCountries = true) {
  const legend = document.getElementById('countryMapLegend');
  if (!legend) {
    return;
  }

  if (!isAllCountries) {
    legend.hidden = true;
    legend.innerHTML = '';
    return;
  }

  legend.hidden = false;

  if (!countryMetrics.length) {
    legend.innerHTML = '<span>No country sales data</span>';
    return;
  }

  const sortedCountries = countryMetrics
    .slice()
    .sort((a, b) => String(a.country || '').localeCompare(String(b.country || '')));

  legend.innerHTML = `
    ${sortedCountries.map(metric => `
      <div>
        <i style="--country-color: ${countryColorForMetric(metric, countryMetrics)}"></i>
        <strong>${metric.country}</strong>
        <small>${formatNumber(metric.sales)} sales</small>
      </div>
    `).join('')}
  `;
}

function ensureCountryMap(visual) {
  if (countryMapInstance || typeof L === 'undefined') {
    return countryMapInstance;
  }

  countryMapInstance = L.map(visual, {
    zoomControl: false,
    attributionControl: false,
    scrollWheelZoom: false,
    dragging: true
  });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 9
  }).addTo(countryMapInstance);

  L.control.zoom({ position: 'bottomright' }).addTo(countryMapInstance);
  return countryMapInstance;
}

function loadCountryGeoJson() {
  if (!countryGeoJsonPromise) {
    countryGeoJsonPromise = fetch(countryGeoJsonUrl)
      .then(response => {
        if (!response.ok) {
          throw new Error('Could not load country map data.');
        }
        return response.json();
      })
      .then(geoJson => ({
        ...geoJson,
        features: geoJson.features.filter(feature =>
          marketMapCountryNames.some(countryName => countryMatches(feature, countryName))
        )
      }));
  }

  return countryGeoJsonPromise;
}

function refreshCountryMapSize() {
  if (!countryMapInstance) {
    return;
  }

  window.setTimeout(() => {
    countryMapInstance.invalidateSize();
  }, 80);
}

function resetCountryMapView(bounds, isAllCountries) {
  if (!countryMapInstance || !bounds?.isValid()) {
    return;
  }

  window.setTimeout(() => {
    countryMapInstance.invalidateSize();
    countryMapInstance.fitBounds(bounds, {
      animate: false,
      padding: isAllCountries ? [16, 16] : [34, 34],
      maxZoom: isAllCountries ? 7 : 8
    });
  }, 120);
}

function renderCountryMap(data) {
  const card = document.getElementById('countryMapCard');
  const visual = document.getElementById('countryMapVisual');
  const title = document.getElementById('countryMapTitle');
  if (!card || !visual || !title) {
    return;
  }

  const selectedCountry = formatFilterLabel(currentFilters.country);
  const isAllCountries = currentFilters.country === 'All';
  const activeCountries = isAllCountries ? marketMapCountryNames : [selectedCountry];
  const countryMetrics = data.country_map || [];

  title.textContent = '';
  title.hidden = true;
  renderCountryMapLegend(countryMetrics, isAllCountries);

  const map = ensureCountryMap(visual);
  if (!map) {
    visual.textContent = 'Map library is still loading.';
    return;
  }

  loadCountryGeoJson()
    .then(geoJson => {
      if (countryMapLayer) {
        countryMapLayer.remove();
      }

      const visibleFeatures = geoJson.features.filter(feature =>
        activeCountries.some(countryName => countryMatches(feature, countryName))
      );

      const themeStyle = countryMapThemeStyle();

      countryMapLayer = L.geoJSON({
        type: 'FeatureCollection',
        features: visibleFeatures
      }, {
        style: feature => {
          const isActive = activeCountries.some(countryName => countryMatches(feature, countryName));
          const metric = countryMetricForFeature(feature, countryMetrics);
          const fillColor = metric ? countryColorForMetric(metric, countryMetrics) : themeStyle.fallbackFill;
          const salesShare = Number(metric?.sales_share || 0);
          return {
            color: isActive ? fillColor : themeStyle.inactiveStroke,
            weight: isActive ? 2 : 1,
            opacity: isActive ? themeStyle.strokeOpacity : 0.72,
            fillColor: isActive ? fillColor : themeStyle.inactiveFill,
            fillOpacity: isActive
              ? Math.max(
                themeStyle.minFillOpacity,
                Math.min(
                  themeStyle.maxFillOpacity,
                  themeStyle.fillOpacityBase + (salesShare / 100) * themeStyle.fillOpacityScale
                )
              )
              : themeStyle.inactiveFillOpacity
          };
        },
        onEachFeature: (feature, layer) => {
          layer.bindTooltip(countryMapTooltipText(feature, countryMetrics), {
            sticky: true,
            direction: 'top',
            className: 'country-sales-tooltip'
          });
        }
      }).addTo(map);

      refreshCountryMapSize();
      const bounds = countryMapLayer.getBounds();
      if (bounds.isValid()) {
        resetCountryMapView(bounds, isAllCountries);
      }
    })
    .catch(() => {
      visual.innerHTML = '<div class="map-fallback">Real country borders could not load. Check your internet connection and refresh.</div>';
    });
}

function getChartTooltipElement(chart) {
  const parent = chart.canvas.parentNode;
  let tooltip = parent.querySelector('.chart-hover-tooltip');

  if (!tooltip) {
    tooltip = document.createElement('div');
    tooltip.className = 'chart-hover-tooltip';
    parent.appendChild(tooltip);
  }

  return tooltip;
}

function setSalesTooltipContent(tooltip, name, salesValue) {
  tooltip.replaceChildren();

  const productName = document.createElement('strong');
  productName.textContent = name || 'Product';

  const sales = document.createElement('span');
  sales.textContent = `${formatNumber(salesValue || 0)} sales`;

  tooltip.append(productName, sales);
}

function productBarTooltip(rows) {
  return context => {
    const { chart, tooltip } = context;
    const tooltipElement = getChartTooltipElement(chart);

    if (!tooltip || tooltip.opacity === 0) {
      tooltipElement.style.opacity = 0;
      return;
    }

    const dataPoint = tooltip.dataPoints?.[0];
    const row = rows[dataPoint?.dataIndex];
    const name = row?.label || dataPoint?.label || 'Product';
    const salesValue = row?.value ?? dataPoint?.parsed?.y ?? dataPoint?.parsed?.x ?? 0;

    setSalesTooltipContent(tooltipElement, name, salesValue);
    tooltipElement.style.opacity = 1;
    tooltipElement.style.left = `${tooltip.caretX}px`;
    tooltipElement.style.top = `${tooltip.caretY}px`;
  };
}

function renderReportDiagrams(data) {
  const diagramGrid = document.getElementById('reportDiagramGrid');
  if (!diagramGrid) {
    return;
  }

  if (typeof Chart === 'undefined') {
    diagramGrid.innerHTML = '<div class="diagram-card"><p class="muted">Charts are unavailable right now.</p></div>';
    return;
  }

  if (salesShareChart) {
    salesShareChart.destroy();
  }

  if (signalMixChart) {
    signalMixChart.destroy();
  }
  reportDiagramCharts.forEach(chart => chart.destroy());
  reportDiagramCharts = [];

  const breakdowns = data.sales_breakdowns || [];
  diagramGrid.innerHTML = '';
  diagramGrid.classList.toggle('single-chart', breakdowns.length === 1);
  diagramGrid.classList.toggle('three-chart', breakdowns.length >= 3);

  const tickColor = themeMutedColor();
  const strongTickColor = themeTextColor();
  const gridColor = themeGridColor();
  const circleBorderColor = isLightTheme() ? '#ffffff' : '#111a2a';
  const countryDiagramPalette = [
    'rgba(34, 197, 94, 0.76)',
    'rgba(56, 189, 248, 0.76)',
    'rgba(20, 184, 166, 0.74)',
    'rgba(59, 130, 246, 0.74)',
    'rgba(132, 204, 22, 0.72)',
    'rgba(6, 182, 212, 0.72)',
    'rgba(16, 185, 129, 0.72)',
    'rgba(96, 165, 250, 0.72)'
  ];
  const categoryDiagramPalette = [
    'rgba(125, 211, 252, 0.58)',
    'rgba(134, 239, 172, 0.56)',
    'rgba(253, 186, 116, 0.56)',
    'rgba(196, 181, 253, 0.56)',
    'rgba(252, 165, 165, 0.54)',
    'rgba(153, 246, 228, 0.54)',
    'rgba(250, 204, 21, 0.5)',
    'rgba(203, 213, 225, 0.52)'
  ];
  const defaultCirclePalette = [
    'rgba(139, 61, 82, 0.72)',
    'rgba(25, 182, 180, 0.68)',
    'rgba(224, 170, 69, 0.66)',
    'rgba(125, 211, 252, 0.66)',
    'rgba(54, 192, 131, 0.66)',
    'rgba(249, 115, 22, 0.66)',
    'rgba(167, 139, 250, 0.66)'
  ];

  const makeSalesBarChart = (canvas, breakdown) => {
    const rows = breakdown?.rows || [];
    return new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: rows.map(row => row.label),
        datasets: [{
          label: 'Total Sales',
          data: rows.map(row => Number(row.value || 0)),
          backgroundColor: 'rgba(139, 61, 82, 0.88)',
          borderColor: '#c98a99',
          borderWidth: 1,
          borderRadius: 3,
          maxBarThickness: 46
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false
        },
        layout: {
          padding: {
            top: 22
          }
        },
        plugins: {
          legend: {
            display: false
          },
          tooltip: {
            enabled: false,
            external: productBarTooltip(rows),
            displayColors: false,
            callbacks: {
              title: () => '',
              label: context => {
                const row = rows[context.dataIndex];
                const productName = row?.label || context.label || 'Product';
                const salesValue = row?.value ?? context.parsed.y;
                return `${productName}: ${formatNumber(salesValue)} sales`;
              }
            }
          }
        },
        scales: {
          x: {
            ticks: {
              color: strongTickColor,
              maxRotation: rows.length > 8 ? 45 : 0,
              minRotation: rows.length > 8 ? 30 : 0
            },
            grid: {
              display: false
            }
          },
          y: {
            beginAtZero: true,
            ticks: {
              color: tickColor
            },
            grid: {
              color: gridColor
            }
          }
        }
      }
    });
  };

  const makeCategoryChart = (canvas, breakdown) => {
    const rows = breakdown?.rows || [];
    return new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: rows.map(row => row.label),
        datasets: [{
          label: 'Total Sales',
          data: rows.map(row => Number(row.value || 0)),
          backgroundColor: categoryDiagramPalette,
          borderColor: 'rgba(237, 244, 248, 0.28)',
          borderWidth: 1,
          borderRadius: 6,
          maxBarThickness: 34
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'nearest',
          axis: 'y',
          intersect: false
        },
        plugins: {
          legend: {
            display: false
          },
          tooltip: {
            enabled: false,
            external: productBarTooltip(rows),
            displayColors: false,
            callbacks: {
              title: () => '',
              label: context => {
                const row = rows[context.dataIndex];
                const name = row?.label || context.label || 'Category';
                const salesValue = row?.value ?? context.parsed.x;
                return `${name}: ${formatNumber(salesValue)} sales`;
              }
            }
          }
        },
        scales: {
          x: {
            beginAtZero: true,
            ticks: {
              color: tickColor
            },
            grid: {
              color: gridColor
            }
          },
          y: {
            ticks: {
              color: strongTickColor
            },
            grid: {
              display: false
            }
          }
        }
      }
    });
  };

  const makeSalesCircleChart = (canvas, breakdown) => {
    const rows = breakdown?.rows || [];
    const palette = isCountryBreakdown(breakdown) ? countryDiagramPalette : defaultCirclePalette;
    return new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: rows.map(row => row.label),
        datasets: [{
          label: 'Total Sales',
          data: rows.map(row => Number(row.value || 0)),
          backgroundColor: palette,
          borderColor: circleBorderColor,
          borderWidth: 3
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'right',
            labels: {
              color: tickColor,
              boxWidth: 12,
              usePointStyle: true
            }
          },
          tooltip: {
            callbacks: {
              label: context => `${context.label}: ${formatNumber(context.parsed)}`
            }
          }
        },
        cutout: '54%'
      }
    });
  };

  const isProductBreakdown = breakdown => (breakdown?.kicker || '').toLowerCase() === 'products';
  const isCategoryBreakdown = breakdown => (breakdown?.kicker || '').toLowerCase() === 'categories';
  const isCountryBreakdown = breakdown => (breakdown?.kicker || '').toLowerCase() === 'countries';
  const makeSalesChart = (canvas, breakdown) => {
    if (isProductBreakdown(breakdown)) {
      return makeSalesBarChart(canvas, breakdown);
    }

    if (isCategoryBreakdown(breakdown)) {
      return makeCategoryChart(canvas, breakdown);
    }

    return makeSalesCircleChart(canvas, breakdown);
  };

  const visibleBreakdowns = breakdowns.length
    ? breakdowns
    : [{ kicker: 'Sales', title: 'Total Sales', rows: [] }];

  visibleBreakdowns.forEach((breakdown, index) => {
    const card = document.createElement('div');
    card.className = `diagram-card ${isProductBreakdown(breakdown) ? 'product-diagram-card' : ''} ${isCategoryBreakdown(breakdown) ? 'category-diagram-card' : ''}`;
    card.innerHTML = `
      <div class="diagram-head report-diagram-head">
        <strong class="report-diagram-title">${breakdown.title || 'Total Sales'}</strong>
      </div>
      <div class="diagram-wrap">
        <canvas id="reportDiagramChart${index}"></canvas>
      </div>
    `;
    diagramGrid.appendChild(card);

    const canvas = card.querySelector('canvas');
    reportDiagramCharts.push(makeSalesChart(canvas, breakdown));
  });
}

function syncInsightsDetailButton() {
  const detailButton = document.getElementById('viewDetailedReportBtn');
  const detailPanel = document.getElementById('insightDetailsPanel');
  if (!detailButton) {
    return;
  }
  detailButton.textContent = detailPanel && !detailPanel.hidden ? 'Show Less' : 'See More';
}

function renderReportAccessPanel() {
  const detailButton = document.getElementById('viewDetailedReportBtn');
  const detailPanel = document.getElementById('insightDetailsPanel');
  const countryMap = document.getElementById('countryMapCard');
  const detailedReportCard = document.getElementById('dailySalesReportCard');
  if (!detailButton) {
    return;
  }

  if (roleCan('canViewReports')) {
    detailButton.disabled = false;
    detailButton.hidden = false;
    if (detailPanel) {
      detailPanel.hidden = true;
    }
    syncInsightsDetailButton();
    if (countryMap) {
      countryMap.hidden = false;
    }
    if (detailedReportCard) {
      detailedReportCard.hidden = true;
    }
  } else {
    detailButton.disabled = true;
    detailButton.hidden = true;
    if (detailPanel) {
      detailPanel.hidden = true;
    }
    if (countryMap) {
      countryMap.hidden = false;
    }
    if (detailedReportCard) {
      detailedReportCard.hidden = true;
    }
  }
}

function renderDailySalesReport(data) {
  const card = document.getElementById('dailySalesReportCard');
  const canvas = document.getElementById('dailySalesReportChart');
  if (!card || !canvas) {
    return;
  }
  if (typeof Chart === 'undefined') {
    card.hidden = false;
    return;
  }

  const title = document.getElementById('dailySalesReportTitle');
  const note = document.getElementById('dailySalesReportNote');
  const periodLabel = data.period_label || 'selected period';
  if (title) {
    title.textContent = `Daily Sales - ${periodLabel}`;
  }
  if (note) {
    note.textContent = data.period_note || 'Sales by date for the current filters.';
  }

  const rows = data.rows || [];
  card.hidden = false;

  if (dailySalesReportChart) {
    dailySalesReportChart.destroy();
  }

  dailySalesReportChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: rows.map(row => row.date),
      datasets: [{
        label: 'Daily Sales',
        data: rows.map(row => row.sales),
        borderColor: '#2dd4bf',
        backgroundColor: 'rgba(45, 212, 191, 0.16)',
        pointBackgroundColor: '#f8fafc',
        pointBorderColor: '#2dd4bf',
        pointRadius: 3,
        pointHoverRadius: 5,
        borderWidth: 3,
        fill: true,
        tension: 0.32
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: {
            color: themeTextColor()
          }
        },
        tooltip: {
          callbacks: {
            label: context => `Daily Sales: ${formatNumber(context.parsed.y)}`
          }
        }
      },
      scales: {
        x: {
          ticks: {
            color: themeMutedColor(),
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: 8
          },
          grid: {
            color: themeGridColor()
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: themeMutedColor(),
            callback: value => formatMoney(value)
          },
          grid: {
            color: themeGridColor()
          }
        }
      }
    }
  });
}

function ensureProfitEngineUI() {
  const section = document.getElementById('suggestionsSection');
  const card = section?.querySelector('.card');
  if (!card) {
    return;
  }

  const budgetPanel = document.getElementById('budgetPlanPanel');
  const simulatorPanel = document.getElementById('adSimulatorPanel');
  document.getElementById('optimizationSummaryCard')?.remove();

  const budgetStats = budgetPanel?.querySelector('.budget-plan-stats');
  if (budgetStats) {
    [
      ['optimizationConfidence', 'Confidence'],
      ['optimizationRisk', 'Risk'],
      ['optimizationMomentum', 'Momentum'],
      ['optimizationOpportunity', 'Opportunity']
    ].forEach(([id, label]) => {
      if (!document.getElementById(id)) {
        budgetStats.insertAdjacentHTML('beforeend', `<div><span>${label}</span><strong id="${id}">-</strong></div>`);
      }
    });
  }

  if (simulatorPanel) {
    const control = simulatorPanel.querySelector('.simulator-control');
    const input = document.getElementById('adSpendLiftInput');
    if (input) {
      input.type = 'range';
      input.min = '0';
      input.max = '50';
      input.step = '1';
      if (!input.value) {
        input.value = '0';
      }
    }
    if (control && !document.getElementById('adSpendLiftValue')) {
      control.querySelector('.simulator-input-wrap')?.remove();
      control.insertAdjacentHTML('beforeend', '<strong id="adSpendLiftValue">0%</strong>');
    }
    const metricLabels = simulatorPanel.querySelectorAll('.simulator-metrics span');
    ['Ad spend', 'Final profit', 'Profit change', 'Marginal profit'].forEach((label, index) => {
      if (metricLabels[index]) {
        metricLabels[index].textContent = label;
      }
    });
    const chartWrap = simulatorPanel.querySelector('.simulator-chart-wrap');
    if (chartWrap && !chartWrap.querySelector('.mini-section-head')) {
      chartWrap.insertAdjacentHTML('afterbegin', `
        <div class="mini-section-head">
          <span>Profit</span>
          <strong id="selectedProfitCurveValue">Final net profit after ads</strong>
        </div>
      `);
    }
  }

  card.querySelector('.optimization-table-panel')?.remove();
  card.querySelector('.suggestion-split')?.remove();
}

function buildClientProfitOptimizationEngine(data) {
  const budgetSummary = data?.budget_summary;
  if (!budgetSummary || Number(budgetSummary.current_ad_spend || 0) <= 0) {
    return null;
  }

  const lifts = [-30, -20, -10, 0, 10, 20, 30, 40, 50];
  let previousScenario = null;
  const scenarios = lifts.map(lift => {
    const scenario = calculateAdSpendScenario(budgetSummary, lift);
    const spend = Number(scenario.simulatedSpend || 0);
    const revenue = Number(scenario.simulatedGrossProfit || 0);
    const profit = Number(scenario.simulatedProfit || 0);
    const additionalSpend = previousScenario ? spend - previousScenario.spend : 0;
    const marginalProfit = additionalSpend > 0 ? (profit - previousScenario.profit) / additionalSpend : 0;
    const marginalRoas = additionalSpend > 0 ? (revenue - previousScenario.revenue) / additionalSpend : (spend ? revenue / spend : 0);
    const item = {
      lift_percent: lift,
      spend,
      revenue,
      profit,
      roas: spend ? revenue / spend : 0,
      units_sold: Math.round(Number(scenario.simulatedSales || 0)),
      marginal_profit: marginalProfit,
      marginal_roas: marginalRoas,
      zone: marginalProfit < 0 ? 'Saturation Zone' : marginalProfit < 0.35 ? 'Optimal Zone' : 'Growth Zone'
    };
    previousScenario = item;
    return item;
  });
  const currentScenario = scenarios.find(item => item.lift_percent === 0) || scenarios[0];
  const recommendedScenario = scenarios
    .filter(item => item.profit >= currentScenario.profit && item.zone !== 'Saturation Zone')
    .sort((a, b) => b.profit - a.profit)[0] || currentScenario;
  const saturationPoint = scenarios.find(item => item.zone === 'Saturation Zone') || null;
  const confidence = Math.max(45, Math.min(88, Number(data.overview?.total_rows || 0) * 1.4));
  const profitGain = recommendedScenario.profit - currentScenario.profit;
  const margin = Number(budgetSummary.profit_margin_percent || 0);
  const opportunityScore = Math.max(0, Math.min(100, margin * 2.4 + Math.max(profitGain, 0) / 120));
  const momentumScore = Math.max(35, Math.min(92, 50 + Number(data.overview?.avg_daily_sales || 0) / 10));
  const predictedSales = Math.round(recommendedScenario.units_sold * 0.5);
  const currentInventory = Math.max(predictedSales * 2, Number(budgetSummary.product_units_to_buy || 0));
  const daysUntilStockout = Math.round(currentInventory / Math.max(predictedSales / 30, 1));
  const inventoryStatus = daysUntilStockout >= 45 ? 'Healthy' : daysUntilStockout >= 21 ? 'Watch' : 'Constrained';
  scenarios.forEach(item => {
    const itemPredictedSales = Math.round(Number(item.units_sold || 0) * 0.5);
    const itemDaysUntilStockout = Math.round(currentInventory / Math.max(itemPredictedSales / 30, 1));
    const itemStockoutRisk = itemDaysUntilStockout < 21 ? 'High' : itemDaysUntilStockout < 45 ? 'Medium' : 'Low';
    item.profit_gain = item.profit - currentScenario.profit;
    item.spend_delta = item.spend - currentScenario.spend;
    item.predicted_30_day_sales = itemPredictedSales;
    item.days_until_stockout = itemDaysUntilStockout;
    item.stockout_risk = itemStockoutRisk;
    item.inventory_status = itemStockoutRisk === 'Low' ? 'Healthy' : itemStockoutRisk === 'Medium' ? 'Watch' : 'Constrained';
    item.recommended_reorder_quantity = Math.max(Math.round(itemPredictedSales * 1.35 - currentInventory), 0);
  });

  return {
    model_type: 'Linear Regression',
    confidence_score: Math.round(confidence),
    risk_level: confidence >= 75 ? 'Low' : confidence >= 55 ? 'Medium' : 'High',
    recommended_action: recommendedScenario.lift_percent > 0 ? 'Test Increase' : 'Maintain',
    recommended_lift_percent: recommendedScenario.lift_percent,
    expected_profit_gain: profitGain,
    trend_momentum: { score: Math.round(momentumScore), label: momentumScore >= 65 ? 'Growing' : 'Stable' },
    opportunity: { score: Math.round(opportunityScore), label: opportunityScore >= 75 ? 'Strong' : opportunityScore >= 50 ? 'Moderate' : 'Weak' },
    inventory: {
      current_inventory: Math.round(currentInventory),
      predicted_sales: predictedSales,
      days_until_stockout: daysUntilStockout,
      stockout_risk: inventoryStatus === 'Healthy' ? 'Low' : inventoryStatus === 'Watch' ? 'Medium' : 'High',
      recommended_reorder_quantity: Math.max(Math.round(predictedSales * 1.35 - currentInventory), 0),
      inventory_status: inventoryStatus
    },
    scenarios,
    current_scenario: currentScenario,
    recommended_scenario: recommendedScenario,
    aggressive_scenario: scenarios[scenarios.length - 1],
    saturation_point: saturationPoint,
    reasons: [
      `Profit margin is ${formatNumber(margin)}%.`,
      `The recommendation is based on marginal profit, not average ROAS.`,
      `Recommended scenario adds ${formatMoney(profitGain)} expected profit.`,
      `Inventory status is ${inventoryStatus} with ${daysUntilStockout} estimated days until stockout.`
    ],
    recommendation_text: `Based on historical performance, changing spend by ${recommendedScenario.lift_percent}% is expected to generate ${formatMoney(profitGain)} additional profit with ${Math.round(confidence)}% confidence.`,
    forecasts: [7, 30, 60].map(days => ({
      horizon_days: days,
      revenue: recommendedScenario.revenue * (days / 30),
      profit: recommendedScenario.profit * (days / 30),
      sales: Math.round(recommendedScenario.units_sold * (days / 30)),
      inventory: Math.max(Math.round(currentInventory - recommendedScenario.units_sold * (days / 30)), 0)
    }))
  };
}

function hasSuggestionDetailFilters() {
  return currentFilters.country !== 'All' && currentFilters.industry !== 'All';
}

function setSuggestionsDetailVisibility(showDetails) {
  const budgetPlan = document.getElementById('budgetPlanPanel');
  const budgetStats = budgetPlan?.querySelector('.budget-plan-stats');
  const detailPanels = [
    document.getElementById('adSimulatorPanel'),
    document.querySelector('#suggestionsSection .optimization-detail-grid'),
    document.querySelector('#suggestionsSection .forecast-section')
  ];

  if (budgetStats) {
    budgetStats.hidden = !showDetails;
  }

  detailPanels.forEach(panel => {
    if (panel) {
      panel.hidden = !showDetails;
    }
  });
}

function showSuggestionsFilterWarning() {
  const budgetPlan = document.getElementById('budgetPlanPanel');
  if (!budgetPlan) {
    return;
  }

  const budgetLabel = budgetPlan.querySelector('.budget-plan-main .insight-label');
  const budgetDetail = document.getElementById('budgetPlanDetail');
  const hasCountry = currentFilters.country !== 'All';
  const hasCategory = currentFilters.industry !== 'All';
  const warningText = hasCountry && !hasCategory
    ? 'Select a category'
    : !hasCountry && hasCategory
      ? 'Select a country'
      : 'Select a country and category';

  budgetPlan.hidden = false;
  budgetPlan.classList.remove('good', 'risk', 'neutral', 'moderate', 'critical', 'low');
  budgetPlan.classList.add('neutral', 'filter-needed');
  if (budgetLabel) {
    budgetLabel.hidden = true;
  }
  document.getElementById('budgetPlanValue').textContent = warningText;
  if (budgetDetail) {
    budgetDetail.textContent = '';
    budgetDetail.hidden = true;
  }
  setSuggestionsDetailVisibility(false);
  currentOptimizationEngine = null;

  if (adSpendSimulatorChart) {
    adSpendSimulatorChart.destroy();
    adSpendSimulatorChart = null;
  }

  renderProfitPlanBars([]);
}

function renderSuggestions(data) {
  ensureProfitEngineUI();

  if (!hasSuggestionDetailFilters()) {
    showSuggestionsFilterWarning();
    return;
  }

  setSuggestionsDetailVisibility(true);
  const adInvestment = data.chart?.ad_investment;
  const budgetSummary = data.budget_summary;
  const optimizationEngine = data.optimization_engine || buildClientProfitOptimizationEngine(data);

  renderProfitOptimizationEngine(optimizationEngine);
  renderAdInvestment(adInvestment, budgetSummary);
}

function renderForecasts(chartData) {
  const productTag = document.getElementById('forecastProductTag');
  const readValue = document.getElementById('forecastReadValue');
  const readDetail = document.getElementById('forecastReadDetail');
  const nextValue = document.getElementById('nextForecastValue');
  const nextDate = document.getElementById('nextForecastDate');
  const rangeValue = document.getElementById('forecastRangeValue');
  const rangeDetail = document.getElementById('forecastRangeDetail');
  const forecastList = document.getElementById('forecastList');

  if (!productTag || !readValue || !forecastList) {
    return;
  }

  const forecastRows = (chartData.labels || [])
    .map((label, index) => ({
      label,
      value: chartData.predicted_sales?.[index],
      actual: chartData.actual_sales?.[index]
    }))
    .filter(row => row.actual === null && row.value !== null && row.value !== undefined);

  productTag.textContent = chartData.product || '-';

  if (!forecastRows.length) {
    readValue.textContent = 'No forecast available';
    readDetail.textContent = 'Select a product with enough recent history to produce a forecast.';
    nextValue.textContent = '-';
    nextDate.textContent = '-';
    rangeValue.textContent = '-';
    rangeDetail.textContent = '-';
    forecastList.innerHTML = '<div class="alert-empty">No future forecast rows found for this selection.</div>';
    return;
  }

  const values = forecastRows.map(row => Number(row.value || 0));
  const totalForecast = values.reduce((sum, value) => sum + value, 0);
  const averageForecast = totalForecast / values.length;
  const confidenceMultiplier = forecastConfidenceMultipliers[userSettings.forecastConfidence] || 1;
  const rawMinForecast = Math.min(...values);
  const rawMaxForecast = Math.max(...values);
  const baseSpread = Math.max(rawMaxForecast - rawMinForecast, averageForecast * 0.08);
  const confidenceSpread = (baseSpread * confidenceMultiplier) / 2;
  const minForecast = Math.max(0, averageForecast - confidenceSpread);
  const maxForecast = averageForecast + confidenceSpread;
  const first = forecastRows[0];
  const last = forecastRows[forecastRows.length - 1];
  const direction = Number(last.value || 0) >= Number(first.value || 0) ? 'rising' : 'cooling';

  readValue.textContent = `${formatNumber(totalForecast.toFixed(2))} projected sales`;
  readDetail.textContent = `${forecastRows.length} forecast days, with the signal ${direction} across the horizon.`;
  nextValue.textContent = formatNumber(Number(first.value || 0).toFixed(2));
  nextDate.textContent = first.label;
  rangeValue.textContent = `${formatNumber(minForecast.toFixed(2))} - ${formatNumber(maxForecast.toFixed(2))}`;
  rangeDetail.textContent = `${formatNumber(averageForecast.toFixed(2))} average forecast sales per day. ${userSettings.forecastConfidence} confidence mode.`;

  forecastList.innerHTML = forecastRows.slice(0, 6).map(row => `
    <div class="forecast-item">
      <span>${row.label}</span>
      <div>
        <strong>${formatNumber(Number(row.value || 0).toFixed(2))} forecast sales</strong>
        <p>Projected daily sales for ${chartData.product || 'the selected product'}.</p>
      </div>
    </div>
  `).join('');
}

function renderTopProducts(rows) {
  topProductsCache = rows;
  const tbody = document.getElementById('topProductsTableBody');
  const otherPanel = document.getElementById('otherProductsPanel');
  const otherGrid = document.getElementById('otherProductsGrid');
  const seeMoreButton = document.getElementById('seeMoreProductsBtn');
  const topRows = rows.slice(0, 10);
  const otherRows = rows.slice(10);

  updateTopProductsTitle(topRows.length);

  tbody.innerHTML = '';

  topRows.forEach(row => {
    const tr = document.createElement('tr');
    tr.dataset.product = row.product;
    tr.className = 'product-rank-row';

    tr.innerHTML = `
      <td>${row.rank}</td>
      <td>${row.product}</td>
      <td>${row.total_sales}</td>
      <td>${row.avg_sales}</td>
      <td>${row.total_visits}</td>
      <td>${row.total_mentions}</td>
      <td>${row.total_search_interest}</td>
    `;

    tr.addEventListener('click', () => selectRankingProduct(row));

    tbody.appendChild(tr);
  });

  if (seeMoreButton) {
    seeMoreButton.hidden = otherRows.length === 0;
    seeMoreButton.textContent = otherPanel && !otherPanel.hidden ? 'Show Less' : `See More (${otherRows.length})`;
  }

  if (otherGrid) {
    otherGrid.innerHTML = otherRows.map(row => `
      <button class="other-product-card" type="button" data-product="${row.product}">
        <span>#${row.rank}</span>
        <strong>${row.product}</strong>
        <small>${formatNumber(row.total_sales)} sales | ${formatNumber(row.total_visits)} visits</small>
      </button>
    `).join('');

    otherGrid.querySelectorAll('.other-product-card').forEach(card => {
      const row = topProductsCache.find(item => item.product === card.dataset.product);
      card.addEventListener('click', () => {
        if (row) {
          selectRankingProduct(row);
        }
      });
    });
  }

  if (!rankingProductSelectedByUser || !rows.some(row => row.product === selectedRankingProduct?.product)) {
    selectedRankingProduct = null;
    rankingProductSelectedByUser = false;
    renderSelectedProductDetail(null);
  } else {
    document.querySelectorAll('.product-rank-row, .other-product-card').forEach(item => {
      item.classList.toggle('selected', item.dataset.product === selectedRankingProduct.product);
    });
  }
}

async function selectRankingProduct(row) {
  selectedRankingProduct = row;
  rankingProductSelectedByUser = true;
  currentFilters.product = row.product;
  currentFilters.country = document.getElementById('countryFilter').value;
  currentFilters.industry = document.getElementById('industryFilter').value;
  currentFilters.time_window = document.getElementById('timeWindowFilter').value;

  const productFilter = document.getElementById('productFilter');
  if (productFilter && Array.from(productFilter.options).some(option => option.value === row.product)) {
    productFilter.value = row.product;
  }

  renderFilterSummary();

  document.querySelectorAll('.product-rank-row, .other-product-card').forEach(item => {
    item.classList.toggle('selected', item.dataset.product === row.product);
  });
  renderSelectedProductDetail(row);
  await loadDashboard();

  try {
    const chartData = await fetchProductChartData(row.product);
    if (selectedRankingProduct?.product === row.product) {
      renderSelectedProductDetail(row, buildProductReadout(row, chartData));
    }
  } catch (error) {
    console.error(error);
    if (selectedRankingProduct?.product === row.product) {
      renderSelectedProductDetail(row, {
        signal: 'Signal unavailable',
        change: '-',
        forecast: '-',
        readout: 'The product was selected, but the recent sales signal could not be loaded.'
      });
    }
  }
}

function renderSelectedProductDetail(row, readout = null) {
  const panel = document.getElementById('productDetailPanel');
  if (!panel) {
    return;
  }

  if (!row) {
    panel.hidden = true;
    return;
  }

  const country = formatFilterLabel(document.getElementById('countryFilter')?.value || currentFilters.country);
  const industry = formatFilterLabel(document.getElementById('industryFilter')?.value || currentFilters.industry);
  const time = document.getElementById('timeWindowFilter')?.selectedOptions[0]?.textContent || currentFilters.time_window;

  panel.hidden = false;
  document.getElementById('selectedProductName').textContent = row.product;
  const selectedProductScope = document.getElementById('selectedProductScope');
  if (selectedProductScope) {
    selectedProductScope.textContent = '';
    selectedProductScope.hidden = true;
  }
  document.getElementById('selectedProductSignal').textContent = readout?.signal || 'Reading signal...';
  document.getElementById('selectedProductChange').textContent = readout?.change || '-';
  document.getElementById('selectedProductForecast').textContent = readout?.forecast || '-';
  document.getElementById('selectedProductRank').textContent = `#${row.rank}`;
  document.getElementById('selectedProductReadout').textContent = readout?.readout || 'Checking the recent sales movement for this product.';
}

function chartProductForCurrentRanking() {
  if (selectedRankingProduct?.product) {
    return selectedRankingProduct.product;
  }

  const selectedProduct = document.getElementById('productFilter')?.value || currentFilters.product;
  if (selectedProduct && selectedProduct !== 'All') {
    return selectedProduct;
  }

  return 'All';
}

function actualChartRows(chartData) {
  return (chartData.labels || [])
    .map((label, index) => ({
      label,
      actual: chartData.actual_sales?.[index],
      predicted: chartData.predicted_sales?.[index]
    }))
    .filter(row => row.actual !== null && row.actual !== undefined);
}

function forecastChartRows(chartData) {
  return (chartData.labels || [])
    .map((label, index) => ({
      label,
      actual: chartData.actual_sales?.[index],
      predicted: chartData.predicted_sales?.[index]
    }))
    .filter(row => row.actual === null && row.predicted !== null && row.predicted !== undefined);
}

function buildProductReadout(row, chartData) {
  const actualRows = actualChartRows(chartData);
  const forecastRows = forecastChartRows(chartData);
  const recentRows = actualRows.slice(-7);
  const previousRows = actualRows.slice(-14, -7);
  const recentAverage = recentRows.length
    ? recentRows.reduce((sum, item) => sum + Number(item.actual || 0), 0) / recentRows.length
    : Number(row.avg_sales || 0);
  const previousAverage = previousRows.length
    ? previousRows.reduce((sum, item) => sum + Number(item.actual || 0), 0) / previousRows.length
    : recentAverage;
  const changePercent = previousAverage ? ((recentAverage - previousAverage) / previousAverage) * 100 : 0;
  const forecastAverage = forecastRows.length
    ? forecastRows.slice(0, 7).reduce((sum, item) => sum + Number(item.predicted || 0), 0) / Math.min(7, forecastRows.length)
    : recentAverage;
  const forecastChange = recentAverage ? ((forecastAverage - recentAverage) / recentAverage) * 100 : 0;

  let signal = 'Stable sales';
  let readout = `${row.product} is remaining pretty much the same in the last days, with recent sales close to the previous week.`;

  if (changePercent >= 8) {
    signal = 'Increasing sales';
    readout = `${row.product} is having increased sales these last days. The recent 7-day average is ${formatNumber(Math.abs(changePercent).toFixed(1))}% higher than the previous week.`;
  } else if (changePercent <= -8) {
    signal = 'Sales cooling';
    readout = `${row.product} is slowing down these last days. The recent 7-day average is ${formatNumber(Math.abs(changePercent).toFixed(1))}% lower than the previous week.`;
  } else if (Math.abs(changePercent) >= 3) {
    signal = changePercent > 0 ? 'Slightly improving' : 'Slightly decreasing';
    readout = `${row.product} is ${changePercent > 0 ? 'slightly improving' : 'slightly decreasing'}, but the movement is still moderate rather than a strong trend.`;
  }

  const forecast = forecastChange >= 5
    ? 'Expected to rise'
    : forecastChange <= -5
      ? 'Expected to soften'
      : 'Expected stable';

  return {
    signal,
    change: `${changePercent >= 0 ? '+' : ''}${formatNumber(changePercent.toFixed(1))}%`,
    forecast,
    readout: `${readout} Forecast view: ${forecast.toLowerCase()} over the next days.`
  };
}

function filterTopProductsTable() {
  const searchInput = document.getElementById('productSearchInput');
  if (!searchInput) {
    return;
  }

  const query = searchInput.value.trim().toLowerCase();
  document.querySelectorAll('#topProductsTableBody tr').forEach(row => {
    row.hidden = query && !row.dataset.product.toLowerCase().includes(query);
  });
  document.querySelectorAll('#otherProductsGrid .other-product-card').forEach(card => {
    card.hidden = query && !card.dataset.product.toLowerCase().includes(query);
  });
}

function renderTrendChart(chartData) {
  if (!lastDashboardData?.budget_summary) {
    renderAdInvestment(chartData.ad_investment);
  }
  renderForecasts(chartData);

  const canvas = document.getElementById('productTrendChart');
  const fallback = document.getElementById('trendFallbackChart');
  const labels = chartData.labels || [];
  const actualSales = labels.map((_, index) => chartData.actual_sales?.[index] ?? null);
  const predictedSales = labels.map((_, index) => chartData.predicted_sales?.[index] ?? chartData.trend_line?.[index] ?? null);

  if (typeof Chart === 'undefined') {
    renderTrendFallbackChart(labels, actualSales, predictedSales);
    if (canvas) {
      canvas.hidden = true;
    }
    return;
  }

  if (canvas) {
    canvas.hidden = false;
  }
  if (fallback) {
    fallback.hidden = true;
    fallback.innerHTML = '';
  }

  const ctx = canvas.getContext('2d');
  const confidenceMultiplier = forecastConfidenceMultipliers[userSettings.forecastConfidence] || 1;
  const confidenceLower = labels.map((_, index) => {
    const predicted = predictedSales[index];
    const lower = chartData.confidence_lower?.[index];
    if (predicted === null || lower === null || lower === undefined) {
      return null;
    }
    return Math.max(0, Number(predicted) - ((Number(predicted) - Number(lower)) * confidenceMultiplier));
  });
  const confidenceUpper = labels.map((_, index) => {
    const predicted = predictedSales[index];
    const upper = chartData.confidence_upper?.[index];
    if (predicted === null || upper === null || upper === undefined) {
      return null;
    }
    return Number(predicted) + ((Number(upper) - Number(predicted)) * confidenceMultiplier);
  });
  const linearTrendLine = labels.map((_, index) => chartData.linear_trend_line?.[index] ?? null);
  const trendTextColor = '#edf4f8';
  const trendMutedColor = '#dbe7f0';
  const trendGridColor = 'rgba(154, 168, 184, 0.16)';

  if (productTrendChart) {
    productTrendChart.destroy();
  }

  productTrendChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Actual Sales',
          data: actualSales,
          borderColor: '#166534',
          backgroundColor: 'rgba(22, 101, 52, 0.16)',
          borderWidth: 2,
          tension: 0.3,
          pointRadius: 3,
          pointHoverRadius: 6,
          spanGaps: false
        },
        {
          label: 'Forecast Range Low',
          data: confidenceLower,
          borderColor: 'rgba(167, 139, 250, 0)',
          backgroundColor: 'rgba(167, 139, 250, 0)',
          borderWidth: 0,
          pointRadius: 0,
          pointHoverRadius: 0,
          tension: 0.25,
          spanGaps: false
        },
        {
          label: 'Predicted Sales',
          data: predictedSales,
          borderColor: '#4ade80',
          backgroundColor: 'rgba(74, 222, 128, 0.14)',
          borderWidth: 2,
          tension: 0.25,
          pointRadius: 2,
          pointHoverRadius: 5,
          spanGaps: true
        },
        {
          label: 'Predicted Sales Range',
          data: confidenceUpper,
          borderColor: 'rgba(167, 139, 250, 0.28)',
          backgroundColor: 'rgba(167, 139, 250, 0.18)',
          borderWidth: 1,
          pointRadius: 0,
          pointHoverRadius: 0,
          tension: 0.25,
          fill: 1,
          spanGaps: false
        },
        {
          label: 'Linear Trend Line',
          data: linearTrendLine,
          borderColor: '#f97316',
          backgroundColor: 'rgba(249, 115, 22, 0.12)',
          borderWidth: 5,
          tension: 0,
          borderDash: [10, 5],
          pointRadius: 0,
          pointHoverRadius: 0,
          spanGaps: true
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index',
        intersect: false
      },
      plugins: {
        legend: {
          labels: {
            color: trendTextColor,
            filter: item => item.text !== 'Forecast Range Low'
          }
        },
        tooltip: {
          mode: 'index',
          intersect: false,
          callbacks: {
            label: context => {
              if (context.dataset.label === 'Forecast Range Low') {
                return null;
              }
              return `${context.dataset.label}: ${context.formattedValue}`;
            }
          }
        }
      },
      scales: {
        x: {
          ticks: {
            color: trendMutedColor,
            maxRotation: 60,
            minRotation: 45
          },
          grid: {
            color: trendGridColor
          }
        },
        y: {
          beginAtZero: false,
          ticks: {
            color: trendMutedColor
          },
          grid: {
            color: trendGridColor
          }
        }
      }
    }
  });
}

function renderTrendFallbackChart(labels, actualSales, predictedSales) {
  const fallback = document.getElementById('trendFallbackChart');
  if (!fallback) {
    return;
  }

  const rows = labels.map((label, index) => ({
    label,
    actual: actualSales[index],
    predicted: predictedSales[index]
  })).filter(row => row.actual !== null || row.predicted !== null);

  const maxValue = Math.max(
    1,
    ...rows.flatMap(row => [Number(row.actual || 0), Number(row.predicted || 0)])
  );

  fallback.hidden = false;
  fallback.innerHTML = rows.slice(-36).map(row => {
    const actualHeight = Math.max(2, (Number(row.actual || 0) / maxValue) * 100);
    const predictedHeight = Math.max(2, (Number(row.predicted || 0) / maxValue) * 100);
    return `
      <div class="trend-fallback-bar" title="${row.label}: actual ${formatNumber(row.actual || 0)}, predicted ${formatNumber(row.predicted || 0)}">
        <span class="predicted" style="height: ${predictedHeight}%"></span>
        <span class="actual" style="height: ${actualHeight}%"></span>
      </div>
    `;
  }).join('');
}

function renderAdInvestment(adInvestment, budgetSummary = null) {
  const riskLevel = budgetSummary?.risk_level || adInvestment?.spend_risk_level || 'Moderate';
  const tone = ['Critical', 'High'].includes(riskLevel)
    ? 'risk'
    : riskLevel === 'Low'
      ? 'good'
      : 'neutral';

  const budgetPlan = document.getElementById('budgetPlanPanel');
  if (!budgetPlan) {
    return;
  }

  const budgetStats = budgetPlan.querySelector('.budget-plan-stats');
  if (!hasSuggestionDetailFilters()) {
    showSuggestionsFilterWarning();
    return;
  }

  budgetPlan.classList.remove('filter-needed');
  const budgetLabel = budgetPlan.querySelector('.budget-plan-main .insight-label');
  const budgetDetail = document.getElementById('budgetPlanDetail');
  if (budgetLabel) {
    budgetLabel.hidden = false;
  }
  if (budgetDetail) {
    budgetDetail.hidden = false;
  }
  setSuggestionsDetailVisibility(true);

  if (!budgetSummary) {
    budgetPlan.hidden = true;
    if (!currentOptimizationEngine?.scenarios?.length) {
      renderAdSpendSimulator(null);
    }
    return;
  }

  const delta = Number(budgetSummary.budget_delta || 0);
  budgetPlan.hidden = false;
  budgetPlan.classList.remove('good', 'risk', 'neutral', 'moderate', 'critical', 'low');
  budgetPlan.classList.add(tone);
  budgetPlan.classList.add(riskLevel.toLowerCase());

  document.getElementById('budgetPlanValue').textContent = budgetSummary.action;
  document.getElementById('budgetPlanDetail').textContent = delta === 0
    ? `No extra money is needed. Keep spend around ${formatMoney(budgetSummary.suggested_ad_spend)} for this filter.`
    : `${delta > 0 ? 'Add' : 'Reduce'} ${formatMoney(Math.abs(delta))} (${formatNumber(Math.abs(budgetSummary.budget_delta_percent))}%) from the current filtered spend.`;
  document.getElementById('currentSpendValue').textContent = formatMoney(budgetSummary.current_ad_spend);
  document.getElementById('budgetDeltaValue').textContent = delta === 0 ? 'No change' : `${delta > 0 ? '+' : '-'}${formatMoney(Math.abs(delta))}`;
  document.getElementById('budgetMarginValue').textContent = `${formatNumber(budgetSummary.profit_margin_percent)}%`;
  const recommendationChange = Number(budgetSummary.ad_spend_recommendation_percent || 100) - 100;
  document.getElementById('budgetEfficiencyValue').textContent = Math.abs(recommendationChange) < 0.1
    ? 'No change'
    : `${recommendationChange > 0 ? '+' : '-'}${formatNumber(Math.abs(recommendationChange).toFixed(1))}%`;
  const productInvestmentValue = document.getElementById('productInvestmentValue');
  if (productInvestmentValue) {
    productInvestmentValue.textContent = formatMoney(budgetSummary.product_investment_budget);
  }
  if (!currentOptimizationEngine?.scenarios?.length) {
    renderAdSpendSimulator(budgetSummary);
  }
}

function calculateAdSpendScenario(budgetSummary, liftPercent) {
  const currentSpend = Number(budgetSummary.current_ad_spend || 0);
  const spendMultiplier = 1 + (liftPercent / 100);
  const simulatedSpend = Math.max(0, currentSpend * spendMultiplier);

  return calculateAdSpendScenarioForSpend(budgetSummary, simulatedSpend);
}

function calculateAdSpendScenarioForSpend(budgetSummary, targetSpend) {
  const currentSpend = Number(budgetSummary.current_ad_spend || 0);
  const currentSales = Number(budgetSummary.total_sales || 0);
  const currentProfit = Number(budgetSummary.estimated_net_profit || 0);
  const salesPerAd = Number(budgetSummary.sales_per_ad_dollar || 0);
  const currentGrossProfit = currentProfit + currentSpend;
  const profitPerSale = currentSales ? currentGrossProfit / currentSales : 0;
  const currentMargin = currentGrossProfit ? (currentProfit / currentGrossProfit) * 100 : 0;
  const simulatedSpend = Math.max(0, Number(targetSpend || 0));
  const spendDelta = simulatedSpend - currentSpend;
  const liftPercent = currentSpend ? (spendDelta / currentSpend) * 100 : 0;
  const marginStrength = Math.max(0.35, Math.min(1.15, currentMargin / 24));
  const diminishingFactor = spendDelta > 0
    ? marginStrength / (1 + Math.abs(liftPercent) / 140)
    : 1;
  const salesDelta = spendDelta > 0
    ? spendDelta * salesPerAd * diminishingFactor
    : spendDelta * salesPerAd * 0.72;
  const simulatedSales = Math.max(0, currentSales + salesDelta);
  const simulatedGrossProfit = simulatedSales * profitPerSale;
  const simulatedProfit = simulatedGrossProfit - simulatedSpend;
  const profitDelta = simulatedProfit - currentProfit;
  const incrementalGrossProfit = simulatedGrossProfit - currentGrossProfit;
  const incrementalRoi = spendDelta > 0 ? (profitDelta / spendDelta) * 100 : 0;
  const simulatedMargin = simulatedGrossProfit ? (simulatedProfit / simulatedGrossProfit) * 100 : 0;
  const breakEvenSalesNeeded = profitPerSale && spendDelta > 0 ? spendDelta / profitPerSale : 0;

  return {
    currentSpend,
    currentSales,
    currentProfit,
    currentGrossProfit,
    currentMargin,
    simulatedSpend,
    simulatedSales,
    simulatedGrossProfit,
    simulatedProfit,
    spendDelta,
    salesDelta,
    incrementalGrossProfit,
    profitDelta,
    incrementalRoi,
    simulatedMargin,
    breakEvenSalesNeeded,
    diminishingFactor
  };
}

function buildProfitInvestmentScenarios(budgetSummary, selectedLiftPercent) {
  const currentSpend = Number(budgetSummary.current_ad_spend || 0);
  const suggestedSpend = Math.max(0, Number(budgetSummary.suggested_ad_spend || 0));
  const selectedSpend = currentSpend * (1 + (selectedLiftPercent / 100));
  const highSpend = Math.max(currentSpend * 2, suggestedSpend * 1.6, currentSpend + Math.max(currentSpend * 0.75, 1));
  const definitions = [
    ['Current', currentSpend],
    [suggestedSpend <= 0 ? 'Recommended pause' : 'Recommended', suggestedSpend],
    ['Your test', Math.max(0, selectedSpend)],
    ['High spend', highSpend]
  ];
  const seen = new Set();

  return definitions
    .map(([label, spend]) => ({
      label,
      ...calculateAdSpendScenarioForSpend(budgetSummary, spend)
    }))
    .filter(scenario => {
      const key = `${scenario.label}-${scenario.simulatedSpend.toFixed(2)}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
}

function filterScopeForBudget() {
  const parts = [
    formatFilterLabel(currentFilters.country),
    formatFilterLabel(currentFilters.industry),
    formatFilterLabel(currentFilters.product)
  ].filter(value => value !== 'All');

  return parts.length ? parts.join(' / ') : 'all active filters';
}

function renderProfitPlanBars(scenarios) {
  const fallback = document.getElementById('adSpendFallbackChart');
  if (!fallback) {
    return;
  }

  if (!scenarios.length) {
    fallback.innerHTML = '';
    fallback.hidden = true;
    return;
  }

  fallback.hidden = false;
  const maxValue = Math.max(
    ...scenarios.flatMap(item => [Math.abs(item.simulatedSpend), Math.abs(item.simulatedProfit)]),
    1
  );

  fallback.innerHTML = scenarios.map(item => {
    const spendWidth = Math.max(3, (Math.abs(item.simulatedSpend) / maxValue) * 100);
    const profitWidth = Math.max(3, (Math.abs(item.simulatedProfit) / maxValue) * 100);
    const profitTone = item.simulatedProfit <= 0 ? 'risk' : item.label.includes('Recommended') ? 'good' : 'neutral';

    return `
      <div class="profit-plan-row ${profitTone}">
        <div class="profit-plan-label">
          <strong>${item.label}</strong>
          <span>${formatMoney(item.simulatedSpend)} ad spend</span>
        </div>
        <div class="profit-plan-track">
          <i class="spend" style="width: ${spendWidth}%"></i>
          <i class="profit" style="width: ${profitWidth}%"></i>
        </div>
        <small>${formatMoney(item.simulatedProfit)} profit</small>
      </div>
    `;
  }).join('');
}

function scenarioVerdict(scenario, budgetSummary) {
  const currentMargin = Number(budgetSummary.profit_margin_percent || 0);

  if (scenario.spendDelta <= 0) {
    return {
      verdict: 'Lower-spend scenario',
      detail: `Net profit changes by ${formatMoney(scenario.profitDelta)} while projected sales move ${formatNumber(scenario.salesDelta.toFixed(0))}. This view keeps the decision focused on profit, not only sales volume.`,
      tone: 'neutral'
    };
  }

  if (scenario.profitDelta <= 0 || scenario.incrementalRoi <= 0 || scenario.simulatedMargin < 8) {
    return {
      verdict: 'Not worth increasing',
      detail: `The extra spend needs about ${formatNumber(scenario.breakEvenSalesNeeded.toFixed(0))} extra sales to break even. This scenario projects ${formatNumber(scenario.salesDelta.toFixed(0))}, so net profit would change by ${formatMoney(scenario.profitDelta)}.`,
      tone: 'risk'
    };
  }

  if (scenario.incrementalRoi < 20 || scenario.simulatedMargin < 16 || scenario.profitDelta < scenario.spendDelta * 0.2) {
    return {
      verdict: 'Test carefully',
      detail: `Sales may grow, but the profit cushion is limited: incremental ROI is ${formatNumber(scenario.incrementalRoi.toFixed(1))}% and margin moves from ${formatNumber(currentMargin)}% to ${formatNumber(scenario.simulatedMargin.toFixed(1))}%.`,
      tone: 'neutral'
    };
  }

  return {
    verdict: 'Worth increasing',
    detail: `The extra spend is profitable: projected net profit rises by ${formatMoney(scenario.profitDelta)}, with ${formatNumber(scenario.incrementalRoi.toFixed(1))}% incremental ROI after ad cost.`,
    tone: 'good'
  };
}

function optimizationScenarioByLift(engine, liftPercent) {
  const scenarios = engine?.scenarios || [];
  if (!scenarios.length) {
    return null;
  }

  return scenarios.reduce((closest, scenario) => {
    const distance = Math.abs(Number(scenario.lift_percent || 0) - liftPercent);
    const closestDistance = Math.abs(Number(closest.lift_percent || 0) - liftPercent);
    return distance < closestDistance ? scenario : closest;
  }, scenarios[0]);
}

function optimizationScenarioAtLift(engine, liftPercent) {
  const scenarios = (engine?.scenarios || [])
    .slice()
    .sort((a, b) => Number(a.lift_percent || 0) - Number(b.lift_percent || 0));

  if (!scenarios.length) {
    return null;
  }

  const targetLift = Number(liftPercent || 0);
  const first = scenarios[0];
  const last = scenarios[scenarios.length - 1];

  if (targetLift <= Number(first.lift_percent || 0)) {
    return { ...first, lift_percent: targetLift };
  }

  if (targetLift >= Number(last.lift_percent || 0)) {
    return { ...last, lift_percent: targetLift };
  }

  const upperIndex = scenarios.findIndex(scenario => Number(scenario.lift_percent || 0) >= targetLift);
  const upper = scenarios[upperIndex];
  const lower = scenarios[upperIndex - 1] || upper;
  const lowerLift = Number(lower.lift_percent || 0);
  const upperLift = Number(upper.lift_percent || 0);
  const ratio = upperLift === lowerLift ? 0 : (targetLift - lowerLift) / (upperLift - lowerLift);
  const mix = (lowValue, highValue) => Number(lowValue || 0) + ((Number(highValue || 0) - Number(lowValue || 0)) * ratio);
  const spend = mix(lower.spend, upper.spend);
  const revenue = mix(lower.revenue, upper.revenue);
  const currentScenario = engine?.current_scenario || optimizationScenarioByLift(engine, 0) || {};
  const currentProfit = Number(currentScenario.profit || 0);
  const currentSpend = Number(currentScenario.spend || 0);
  const profit = mix(lower.profit, upper.profit);
  const unitsSold = mix(lower.units_sold, upper.units_sold);
  const daysUntilStockout = mix(lower.days_until_stockout, upper.days_until_stockout);
  const reorderQuantity = mix(lower.recommended_reorder_quantity, upper.recommended_reorder_quantity);
  const stockoutRisk = daysUntilStockout < 21 ? 'High' : daysUntilStockout < 45 ? 'Medium' : 'Low';

  return {
    ...upper,
    lift_percent: targetLift,
    spend,
    revenue,
    profit,
    units_sold: unitsSold,
    roas: spend ? revenue / spend : 0,
    marginal_profit: mix(lower.marginal_profit, upper.marginal_profit),
    marginal_roas: mix(lower.marginal_roas, upper.marginal_roas),
    profit_gain: profit - currentProfit,
    spend_delta: spend - currentSpend,
    predicted_30_day_sales: mix(lower.predicted_30_day_sales, upper.predicted_30_day_sales),
    days_until_stockout: daysUntilStockout,
    stockout_risk: stockoutRisk,
    inventory_status: stockoutRisk === 'Low' ? 'Healthy' : stockoutRisk === 'Medium' ? 'Watch' : 'Constrained',
    recommended_reorder_quantity: reorderQuantity
  };
}

function selectedScenarioDecision(engine, scenario) {
  const currentScenario = engine?.current_scenario || optimizationScenarioByLift(engine, 0) || {};
  const currentProfit = Number(currentScenario.profit || 0);
  const currentSpend = Number(currentScenario.spend || 0);
  const lift = Number(scenario?.lift_percent || 0);
  const spend = Number(scenario?.spend || 0);
  const profit = Number(scenario?.profit || 0);
  const profitGain = Number(scenario?.profit_gain ?? (profit - currentProfit));
  const spendDelta = Number(scenario?.spend_delta ?? (spend - currentSpend));
  const marginalProfit = spendDelta > 0
    ? Number(scenario?.marginal_profit ?? (profitGain / spendDelta))
    : 0;
  const stockoutRisk = scenario?.stockout_risk || 'Low';
  const reorderQuantity = Math.max(0, Math.round(Number(scenario?.recommended_reorder_quantity || 0)));
  const stockDetail = stockoutRisk === 'High'
    ? `Stock risk is high. Reorder about ${formatNumber(reorderQuantity)} units before scaling.`
    : stockoutRisk === 'Medium'
      ? `Stock needs watching. Suggested reorder is ${formatNumber(reorderQuantity)} units.`
      : `Stock looks healthy. Suggested reorder is ${formatNumber(reorderQuantity)} units.`;

  if (lift === 0) {
    return {
      verdict: 'Current ad spend',
      detail: `Current spend is expected to return ${formatMoney(profit)} net profit. ${stockDetail}`,
      tone: stockoutRisk === 'High' ? 'risk' : 'neutral',
      profitGain,
      spendDelta,
      marginalProfit,
      stockDetail
    };
  }

  if (profitGain <= 0 || (spendDelta > 0 && marginalProfit <= 0)) {
    return {
      verdict: 'Not worth increasing',
      detail: `${lift >= 0 ? '+' : ''}${formatNumber(lift)}% ad spend adds ${formatMoney(Math.abs(spendDelta))} spend but changes profit by ${formatMoney(profitGain)}. ${stockDetail}`,
      tone: 'risk',
      profitGain,
      spendDelta,
      marginalProfit,
      stockDetail
    };
  }

  if (stockoutRisk === 'High') {
    return {
      verdict: 'Fix stock before scaling',
      detail: `${lift >= 0 ? '+' : ''}${formatNumber(lift)}% ad spend may add ${formatMoney(profitGain)} profit, but inventory is likely to run out in ${formatNumber(Math.round(Number(scenario.days_until_stockout || 0)))} days. ${stockDetail}`,
      tone: 'risk',
      profitGain,
      spendDelta,
      marginalProfit,
      stockDetail
    };
  }

  if (marginalProfit < 0.25 || stockoutRisk === 'Medium') {
    return {
      verdict: 'Test carefully',
      detail: `${lift >= 0 ? '+' : ''}${formatNumber(lift)}% ad spend is projected to add ${formatMoney(profitGain)} profit, but marginal profit is only ${formatMoney(marginalProfit)} per extra ad-spend unit. ${stockDetail}`,
      tone: 'neutral',
      profitGain,
      spendDelta,
      marginalProfit,
      stockDetail
    };
  }

  return {
    verdict: 'Worth testing',
    detail: `${lift >= 0 ? '+' : ''}${formatNumber(lift)}% ad spend is projected to add ${formatMoney(profitGain)} profit after ${formatMoney(spendDelta)} extra spend. ${stockDetail}`,
    tone: 'good',
    profitGain,
    spendDelta,
    marginalProfit,
    stockDetail
  };
}

function strongestProfitScenario(engine) {
  const scenarios = engine?.scenarios || [];
  if (!scenarios.length) {
    return null;
  }
  return scenarios.reduce((best, scenario) => (
    Number(scenario.profit || 0) > Number(best.profit || 0) ? scenario : best
  ), scenarios[0]);
}

function scenarioShortcutDefinitions(engine) {
  const shortcuts = [
    ['Current', engine?.current_scenario],
    ['Recommended', engine?.recommended_scenario],
    ['Peak profit', strongestProfitScenario(engine)]
  ];
  if (engine?.saturation_point) {
    shortcuts.push(['Saturation', engine.saturation_point]);
  }

  const seen = new Set();
  return shortcuts
    .filter(([, scenario]) => scenario && Object.keys(scenario).length)
    .map(([label, scenario]) => ({
      label,
      lift: Math.max(0, Math.min(50, Math.round(Number(scenario.lift_percent || 0)))),
      profit: Number(scenario.profit || 0)
    }))
    .filter(item => {
      const key = `${item.label}-${item.lift}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
}

function renderSimulatorPresets(engine, selectedLift) {
  const container = document.getElementById('simulatorPresets');
  if (!container) {
    return;
  }

  const shortcuts = scenarioShortcutDefinitions(engine);
  container.innerHTML = shortcuts.map(item => `
    <button class="${Math.abs(item.lift - selectedLift) <= 1 ? 'active' : ''}" type="button" data-simulator-lift="${item.lift}">
      ${item.label}<br><span>${item.lift === 0 ? '0' : `+${item.lift}`}% / ${formatMoney(item.profit)}</span>
    </button>
  `).join('');
}

function renderSimulatorDecisionPanel(engine, scenario, decision) {
  const title = document.getElementById('simulatorDecisionTitle');
  const detail = document.getElementById('simulatorDecisionDetail');
  const points = document.getElementById('simulatorDecisionPoints');
  if (!title || !detail || !points || !scenario) {
    return;
  }

  const recommended = engine?.recommended_scenario || {};
  const peak = strongestProfitScenario(engine) || recommended;
  const lift = Number(scenario.lift_percent || 0);
  const marginalProfit = Number(decision?.marginalProfit || 0);
  const stockoutRisk = scenario.stockout_risk || 'Low';
  const stockoutDays = Math.round(Number(scenario.days_until_stockout || 0));
  const stockCopy = stockoutRisk === 'High'
    ? `High risk, about ${formatNumber(stockoutDays)} days`
    : stockoutRisk === 'Medium'
      ? `Watch, about ${formatNumber(stockoutDays)} days`
      : `Healthy, about ${formatNumber(stockoutDays)} days`;

  title.textContent = `${lift === 0 ? 'Current spend' : `+${formatNumber(lift)}% test`} -> ${formatMoney(scenario.profit)} final profit`;
  detail.textContent = decision?.detail || '';
  points.innerHTML = [
    ['Marginal profit', lift === 0 ? 'Current baseline' : `${formatMoney(marginalProfit)} per extra ad unit`],
    ['Recommended', `${Number(recommended.lift_percent || 0) >= 0 ? '+' : ''}${formatNumber(recommended.lift_percent || 0)}% / ${formatMoney(recommended.profit || 0)}`],
    ['Peak profit', `${Number(peak.lift_percent || 0) >= 0 ? '+' : ''}${formatNumber(peak.lift_percent || 0)}% / ${formatMoney(peak.profit || 0)}`],
    ['Stock', stockCopy]
  ].map(([label, value]) => `
    <div>
      <span>${label}</span>
      <strong>${value}</strong>
    </div>
  `).join('');
}

function setTextById(id, value) {
  const element = document.getElementById(id);
  if (element) {
    element.textContent = value;
  }
}

function updateOptimizationChartSelection(scenario) {
  const selectedProfitCurveValue = document.getElementById('selectedProfitCurveValue');

  if (!adSpendSimulatorChart || !scenario) {
    if (selectedProfitCurveValue) {
      selectedProfitCurveValue.textContent = 'Final net profit after ads';
    }
    return;
  }

  const selectedDataset = adSpendSimulatorChart.data.datasets?.[1];
  if (!selectedDataset) {
    return;
  }

  const lift = Number(scenario.lift_percent || 0);
  const profit = Number(scenario.profit || 0);
  const spend = Number(scenario.spend || 0);
  const currentSpend = Number(currentOptimizationEngine?.current_scenario?.spend || optimizationScenarioByLift(currentOptimizationEngine, 0)?.spend || 0);
  const currentProfit = Number(currentOptimizationEngine?.current_scenario?.profit || optimizationScenarioByLift(currentOptimizationEngine, 0)?.profit || 0);
  const spendDelta = spend - currentSpend;
  const profitGain = Number(scenario.profit_gain ?? (profit - currentProfit));
  const spendLabel = Math.abs(spendDelta) >= 1
    ? `${spendDelta >= 0 ? '+' : '-'}${formatMoney(Math.abs(spendDelta))} spend`
    : 'current spend';
  const profitLabel = `${profitGain >= 0 ? '+' : ''}${formatMoney(profitGain)} profit change`;
  const selectedLabel = `${formatMoney(profit)} final profit after ads (${profitLabel}, ${spendLabel})`;

  if (selectedProfitCurveValue) {
    selectedProfitCurveValue.textContent = selectedLabel;
  }

  selectedDataset.label = 'Selected final profit';
  selectedDataset.data = [{
    x: spend,
    y: profit
  }];
  adSpendSimulatorChart.update('none');
}

function optimizationTone(engine) {
  const action = engine?.recommended_action || '';
  if (['Reduce Spend', 'Stop Scaling'].includes(action) || engine?.risk_level === 'High') {
    return 'risk';
  }
  if (['Strong Scale', 'Test Increase'].includes(action) && engine?.risk_level === 'Low') {
    return 'good';
  }
  return 'neutral';
}

function renderOptimizationSummary(engine) {
  document.getElementById('optimizationSummaryCard')?.remove();

  if (!engine || !(engine.scenarios || []).length) {
    ['optimizationConfidence', 'optimizationRisk', 'optimizationMomentum', 'optimizationOpportunity'].forEach(id => {
      const element = document.getElementById(id);
      if (element) {
        element.textContent = '-';
      }
    });
    return;
  }

  const confidence = document.getElementById('optimizationConfidence');
  const risk = document.getElementById('optimizationRisk');
  const momentum = document.getElementById('optimizationMomentum');
  const opportunity = document.getElementById('optimizationOpportunity');

  if (confidence) {
    confidence.textContent = `${formatNumber(engine.confidence_score)}%`;
  }
  if (risk) {
    risk.textContent = engine.risk_level || '-';
  }
  if (momentum) {
    momentum.textContent = `${formatNumber(engine.trend_momentum?.score || 0)}/100`;
  }
  if (opportunity) {
    opportunity.textContent = `${formatNumber(engine.opportunity?.score || 0)}/100`;
  }
}

function renderOptimizationScenarioTable(engine) {
  const tbody = document.getElementById('scenarioComparisonBody');
  if (!tbody) {
    return;
  }

  const rows = [
    ['Current', engine.current_scenario],
    ['Recommended', engine.recommended_scenario],
    ['Aggressive', engine.aggressive_scenario]
  ].filter(([, scenario]) => scenario && Object.keys(scenario).length);
  const highestProfit = Math.max(...rows.map(([, scenario]) => Number(scenario.profit || 0)), 0);

  tbody.innerHTML = rows.map(([label, scenario]) => `
    <tr class="${Number(scenario.profit || 0) === highestProfit ? 'best' : ''}">
      <td>${label} <small>${Number(scenario.lift_percent || 0) >= 0 ? '+' : ''}${formatNumber(scenario.lift_percent || 0)}%</small></td>
      <td>${formatMoney(scenario.spend)}</td>
      <td>${formatMoney(scenario.revenue)}</td>
      <td>${formatMoney(scenario.profit)}</td>
      <td>${formatNumber(scenario.roas)}</td>
    </tr>
  `).join('');
}

function renderOptimizationWhy(engine) {
  const list = document.getElementById('whyRecommendationList');
  if (!list) {
    return;
  }

  const reasons = (engine?.reasons || []).slice(2);
  const recommendedLift = Number(engine?.recommended_lift_percent || engine?.recommended_scenario?.lift_percent || 0);
  const action = engine?.recommended_action || 'Maintain';
  const profitGain = expectedProfitGainForEngine(engine);
  const confidence = Math.round(Number(engine?.confidence_score || 0));
  const risk = engine?.risk_level || '-';
  const stock = stockImpactForRecommendation(engine);
  list.innerHTML = `
    <div class="recommendation-callout recommendation-combined">
      <div class="recommendation-combined-head">
        <span>Recommendation</span>
        <strong>${action}: ${recommendedLift >= 0 ? '+' : ''}${formatNumber(recommendedLift)}% ad spend</strong>
      </div>
      <p>${profitGain > 0 ? `${formatMoney(profitGain)} expected profit gain` : 'No additional profit gain expected'} / ${confidence}% confidence / Risk: ${risk}</p>
      <div class="recommendation-stock-impact ${stock.riskClass}">
        <span>Stock impact</span>
        <strong>${stock.status} / Risk: ${stock.risk}</strong>
        <p>${stock.detail} Predicted 30-day sales: ${formatNumber(stock.predictedSales)} units. ${stock.reorderQuantity > 0 ? `Recommended reorder: ${formatNumber(stock.reorderQuantity)} units.` : 'No immediate reorder is required.'}</p>
      </div>
    </div>
    <div class="why-reasons">
      <span>Key factors</span>
      ${reasons.map(reason => `<p>${formatCurrencyAwareReason(reason)}</p>`).join('')}
    </div>
  `;
}

function stockImpactForRecommendation(engine) {
  const scenario = engine?.recommended_scenario || {};
  const inventory = engine?.inventory || {};
  const status = scenario.inventory_status || inventory.inventory_status || 'No data';
  const risk = scenario.stockout_risk || inventory.stockout_risk || 'Unknown';
  const riskClass = String(risk).toLowerCase();
  const daysUntilStockout = Math.max(0, Math.round(Number(scenario.days_until_stockout ?? inventory.days_until_stockout ?? 0)));
  const predictedSales = Math.max(0, Math.round(Number(scenario.predicted_30_day_sales ?? inventory.predicted_sales ?? 0)));
  const reorderQuantity = Math.max(0, Math.round(Number(scenario.recommended_reorder_quantity ?? inventory.recommended_reorder_quantity ?? 0)));
  const detail = risk === 'High'
    ? `Stock may run out in ${formatNumber(daysUntilStockout)} days if this plan is applied.`
    : risk === 'Medium'
      ? `Stock is acceptable, but it should be monitored during the ad spend test.`
      : `Stock supports the recommended plan.`;

  return {
    status,
    risk,
    riskClass,
    daysUntilStockout,
    predictedSales,
    reorderQuantity,
    detail
  };
}

function renderOptimizationForecasts(engine) {
  const cards = document.getElementById('optimizationForecastCards');
  if (!cards) {
    return;
  }

  const forecasts = engine?.forecasts || [];
  cards.innerHTML = forecasts.map(item => `
    <div class="forecast-card">
      <span>${item.horizon_days}-Day Forecast</span>
      <strong>${formatMoney(item.profit)} profit</strong>
      <p>${formatMoney(item.revenue)} revenue / ${formatNumber(item.sales)} sales / ${formatNumber(item.inventory)} inventory</p>
    </div>
  `).join('');
}

function renderOptimizationProfitCurve(engine) {
  const canvas = document.getElementById('adSpendSimulatorChart');
  if (!canvas || !engine?.scenarios?.length) {
    return;
  }

  const scenarios = engine.scenarios;
  const recommendedLift = Number(engine.recommended_scenario?.lift_percent || 0);
  const saturationLift = Number(engine.saturation_point?.lift_percent ?? NaN);
  const pointColors = scenarios.map(scenario => {
    const lift = Number(scenario.lift_percent || 0);
    if (lift === recommendedLift) {
      return 'rgba(74, 222, 128, 0.95)';
    }
    if (lift === 0) {
      return 'rgba(56, 189, 248, 0.95)';
    }
    if (Number.isFinite(saturationLift) && lift === saturationLift) {
      return 'rgba(248, 113, 113, 0.95)';
    }
    return 'rgba(250, 204, 21, 0.72)';
  });

  const chartData = {
    datasets: [{
      label: 'Final Net Profit After Ads',
      data: scenarios.map(item => ({
        x: Number(item.spend || 0),
        y: Number(item.profit || 0)
      })),
      borderColor: 'rgba(112, 227, 223, 0.9)',
      backgroundColor: 'rgba(112, 227, 223, 0.12)',
      pointBackgroundColor: pointColors,
      pointRadius: 5,
      tension: 0.35,
      fill: true
    }, {
      label: 'Selected',
      data: [],
      type: 'scatter',
      pointBackgroundColor: 'rgba(224, 170, 69, 1)',
      pointBorderColor: '#ffffff',
      pointBorderWidth: 2,
      pointRadius: 8,
      pointHoverRadius: 9,
      showLine: false
    }]
  };

  if (typeof Chart === 'undefined') {
    canvas.hidden = true;
    renderProfitPlanBars(scenarios.map(item => ({
      label: formatMoney(item.spend),
      simulatedSpend: item.spend,
      simulatedProfit: item.profit
    })));
    return;
  }

  canvas.hidden = false;
  renderProfitPlanBars([]);

  if (adSpendSimulatorChart) {
    adSpendSimulatorChart.destroy();
    adSpendSimulatorChart = null;
  }

  adSpendSimulatorChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: chartData,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: themeTextColor() }
        },
        tooltip: {
          callbacks: {
            title: items => {
              const item = items?.[0] || {};
              const scenario = item.datasetIndex === 1
                ? optimizationScenarioAtLift(currentOptimizationEngine, Number(document.getElementById('adSpendLiftInput')?.value || 0)) || {}
                : scenarios[item.dataIndex] || {};
              return `Ad spend: ${formatMoney(scenario.spend || items?.[0]?.parsed?.x || 0)}`;
            },
            label: context => {
              const scenario = context.datasetIndex === 1
                ? optimizationScenarioAtLift(currentOptimizationEngine, Number(document.getElementById('adSpendLiftInput')?.value || 0)) || {}
                : scenarios[context.dataIndex] || {};
              const spend = Number(scenario.spend || 0);
              const profitGain = Number(scenario.profit_gain || 0);
              const stock = scenario.inventory_status ? ` / Stock: ${scenario.inventory_status}` : '';
              return `Final profit: ${formatMoney(context.parsed.y)} / Change after ads: ${profitGain >= 0 ? '+' : ''}${formatMoney(profitGain)} / Spend: ${formatMoney(spend)}${stock}`;
            }
          }
        }
      },
      scales: {
        x: {
          title: { display: true, text: 'Ad Spend', color: themeMutedColor() },
          type: 'linear',
          ticks: {
            color: themeMutedColor(),
            callback: value => formatMoney(value)
          },
          grid: { color: themeGridColor() }
        },
        y: {
          title: { display: true, text: 'Final Net Profit After Ads', color: themeMutedColor() },
          ticks: {
            color: themeMutedColor(),
            callback: value => formatMoney(value)
          },
          grid: { color: themeGridColor() }
        }
      }
    }
  });

  const input = document.getElementById('adSpendLiftInput');
  updateOptimizationChartSelection(
    optimizationScenarioAtLift(engine, Number(input?.value || engine.recommended_lift_percent || 0))
  );
}

function updateSimulatorSliderProgress(input) {
  if (!input) {
    return;
  }
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const value = Number(input.value || min);
  const progress = max > min ? ((value - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--simulator-progress', `${Math.max(0, Math.min(100, progress))}%`);
}

function updateOptimizationSlider(engine) {
  const input = document.getElementById('adSpendLiftInput');
  const value = document.getElementById('adSpendLiftValue');
  if (!input || !engine?.scenarios?.length) {
    return;
  }

  const liftPercent = Math.min(50, Math.max(0, Number(input.value || 0)));
  input.value = String(liftPercent);
  updateSimulatorSliderProgress(input);
  if (value) {
    value.textContent = `+${liftPercent}%`;
  }

  const scenario = optimizationScenarioAtLift(engine, liftPercent) || optimizationScenarioByLift(engine, liftPercent);
  if (!scenario) {
    return;
  }

  const decision = selectedScenarioDecision(engine, scenario);
  const panel = document.getElementById('adSimulatorPanel');
  if (panel) {
    panel.classList.remove('good', 'risk', 'neutral');
    panel.classList.add(decision.tone);
  }

  setTextById('adSimulatorVerdict', decision.verdict);
  currentSimulatorRecommendationDetail = decision.detail;
  setTextById('adSimulatorDetail', '');
  setTextById('simulatedSalesValue', formatMoney(scenario.spend));
  setTextById('simulatedProfitValue', formatMoney(scenario.profit));
  setTextById('simulatedRoiValue', `${decision.profitGain >= 0 ? '+' : ''}${formatMoney(decision.profitGain)}`);
  setTextById('simulatedMarginValue', liftPercent === 0
    ? 'Baseline'
    : `${formatMoney(decision.marginalProfit)} / extra ad unit`);
  setTextById('simulatedStockValue', scenario.inventory_status || scenario.stockout_risk || '-');
  renderSimulatorPresets(engine, liftPercent);
  renderSimulatorDecisionPanel(engine, scenario, decision);
  updateOptimizationChartSelection(scenario);
  renderOptimizationWhy(engine || {});
}

function renderProfitOptimizationEngine(engine) {
  currentOptimizationEngine = engine || null;
  renderOptimizationSummary(engine);
  renderOptimizationScenarioTable(engine || {});
  renderOptimizationWhy(engine || {});
  renderOptimizationForecasts(engine || {});

  if (!engine || !(engine.scenarios || []).length) {
    return false;
  }

  const panel = document.getElementById('adSimulatorPanel');
  if (panel) {
    panel.hidden = false;
    panel.classList.remove('good', 'risk', 'neutral');
    panel.classList.add(optimizationTone(engine));
  }

  setTextById('adSimulatorVerdict', 'Profit-based ad plan');
  setTextById('adSimulatorDetail', recommendationTextForEngine(engine));

  const input = document.getElementById('adSpendLiftInput');
  if (input && Number(input.value || 0) === 0) {
    input.value = String(Math.max(0, Math.min(50, Number(engine.recommended_lift_percent || 0))));
  }

  updateOptimizationSlider(engine);
  renderOptimizationProfitCurve(engine);
  return true;
}

function renderAdSpendSimulator(budgetSummary) {
  const panel = document.getElementById('adSimulatorPanel');
  const canvas = document.getElementById('adSpendSimulatorChart');
  if (!panel || !canvas) {
    return;
  }

  if (!budgetSummary || Number(budgetSummary.current_ad_spend || 0) <= 0) {
    panel.hidden = true;
    if (adSpendSimulatorChart) {
      adSpendSimulatorChart.destroy();
      adSpendSimulatorChart = null;
    }
    return;
  }

  const input = document.getElementById('adSpendLiftInput');
  const rawLift = input?.value === '' ? 0 : Number(input?.value || 0);
  const liftPercent = Math.min(500, Math.max(-100, Number.isFinite(rawLift) ? rawLift : 0));
  if (input && input.value !== '' && Number(input.value) !== liftPercent) {
    input.value = String(liftPercent);
  }
  updateSimulatorSliderProgress(input);

  const scenario = calculateAdSpendScenario(budgetSummary, liftPercent);
  const recommendation = scenarioVerdict(scenario, budgetSummary);
  const investmentScenarios = buildProfitInvestmentScenarios(budgetSummary, liftPercent);
  const recommendedScenario = investmentScenarios.find(item => item.label.includes('Recommended')) || scenario;
  panel.hidden = false;
  panel.classList.remove('good', 'risk', 'neutral');
  panel.classList.add(recommendation.tone);

  setTextById('adSimulatorVerdict', 'Profit-based ad plan');
  setTextById('adSimulatorDetail', budgetSummary.suggested_ad_spend <= 0
    ? `For ${filterScopeForBudget()}, estimated net profit is ${formatMoney(budgetSummary.estimated_net_profit)}, so additional marketing would likely reduce profit. ${budgetSummary.product_investment_reason}`
    : `For ${filterScopeForBudget()}, recommended ads are ${formatNumber(Number(budgetSummary.ad_spend_recommendation_percent || 0).toFixed(1))}% of current filtered spend. Product buying: ${budgetSummary.product_investment_action}, about ${formatMoney(budgetSummary.product_investment_budget)} / ${formatNumber(budgetSummary.product_units_to_buy)} units. ${budgetSummary.product_investment_reason}`);
  setTextById('simulatedSalesValue', formatMoney(budgetSummary.suggested_ad_spend));
  setTextById('simulatedProfitValue', formatMoney(recommendedScenario.simulatedProfit));
  setTextById('simulatedRoiValue', formatMoney(budgetSummary.product_investment_budget));
  setTextById('simulatedMarginValue', budgetSummary.product_investment_action || '-');
  setTextById('simulatedStockValue', budgetSummary.product_investment_action || '-');

  const chartData = {
    labels: investmentScenarios.map(item => formatMoney(item.simulatedSpend)),
    datasets: [
      {
        label: 'Final net profit after ads',
        data: investmentScenarios.map(item => item.simulatedProfit),
        backgroundColor: investmentScenarios.map(item => item.simulatedProfit <= 0
          ? 'rgba(248, 113, 113, 0.78)'
          : item.label.includes('Recommended')
            ? 'rgba(74, 222, 128, 0.78)'
            : 'rgba(250, 204, 21, 0.7)'),
        borderRadius: 6
      }
    ]
  };

  if (typeof Chart === 'undefined') {
    canvas.hidden = true;
    if (adSpendSimulatorChart) {
      adSpendSimulatorChart.destroy();
      adSpendSimulatorChart = null;
    }
    renderProfitPlanBars(investmentScenarios);
    return;
  }

  canvas.hidden = false;
  renderProfitPlanBars([]);

  if (adSpendSimulatorChart) {
    adSpendSimulatorChart.data = chartData;
    adSpendSimulatorChart.options.plugins.legend.labels.color = themeTextColor();
    adSpendSimulatorChart.options.scales.x.ticks.color = themeMutedColor();
    adSpendSimulatorChart.options.scales.y.ticks.color = themeMutedColor();
    adSpendSimulatorChart.options.scales.x.grid.color = themeGridColor();
    adSpendSimulatorChart.options.scales.y.grid.color = themeGridColor();
    adSpendSimulatorChart.update();
    return;
  }

  adSpendSimulatorChart = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: chartData,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            color: themeTextColor()
          }
        },
        tooltip: {
          callbacks: {
            label: context => `${context.dataset.label}: ${formatMoney(context.parsed.y)}`
          }
        }
      },
      scales: {
        x: {
          ticks: {
            color: themeMutedColor()
          },
          grid: {
            color: themeGridColor()
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: themeMutedColor(),
            callback: value => formatNumber(value)
          },
          grid: {
            color: themeGridColor()
          }
        }
      }
    }
  });
}

function renderActivityLog() {
  const tbody = document.getElementById('activityTableBody');
  const countTag = document.getElementById('activityCountTag');
  const roleValue = document.getElementById('activityRoleValue');
  const roleDetail = document.getElementById('activityRoleDetail');
  const exportValue = document.getElementById('activityExportValue');
  const exportDetail = document.getElementById('activityExportDetail');
  const reportValue = document.getElementById('activityReportValue');
  const reportDetail = document.getElementById('activityReportDetail');
  const clearButton = document.getElementById('clearActivityBtn');
  const exportButton = document.getElementById('exportCsvBtn');
  const exportFormatSelect = document.getElementById('exportFormatSelect');

  if (countTag) {
    countTag.textContent = `${activityLog.length} event${activityLog.length === 1 ? '' : 's'}`;
  }

  if (roleValue) {
    roleValue.textContent = currentRole;
    roleDetail.textContent = '';
  }

  if (exportValue) {
    exportValue.textContent = roleCan('canExport') ? 'Allowed' : 'Locked';
    exportDetail.textContent = '';
  }

  if (reportValue) {
    reportValue.textContent = roleCan('canViewReports') ? 'Detailed' : 'Summary only';
    reportDetail.textContent = '';
  }

  const activityRoleDetail = document.getElementById('activityRoleDetail');
  if (activityRoleDetail) {
    activityRoleDetail.textContent = '';
  }

  if (clearButton) {
    clearButton.disabled = !roleCan('canClearLog');
    clearButton.textContent = roleCan('canClearLog') ? 'Clear All' : 'Clear Locked';
  }

  if (exportButton) {
    exportButton.disabled = !roleCan('canExport');
    exportButton.textContent = roleCan('canExport') ? 'Export File' : 'Export Locked';
    exportButton.title = roleCan('canExport') ? '' : 'Viewer role cannot export product data.';
  }

  if (exportFormatSelect) {
    exportFormatSelect.disabled = !roleCan('canExport');
    exportFormatSelect.value = userSettings.exportFormat || 'csv';
    exportFormatSelect.title = roleCan('canExport') ? 'Choose export file format' : 'Viewer role cannot export product data.';
  }

  if (!tbody) {
    return;
  }

  if (!activityLog.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6">No activity yet. Role changes, exports, filters, reports, and alert views will appear here.</td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = activityLog.map(item => {
    const section = item.section === 'Security'
      && ['Logged in', 'Logged out', 'Signed up'].includes(item.action)
      ? 'Authentication'
      : item.section;

    return `
    <tr>
      <td>${item.time}</td>
      <td>${item.user}</td>
      <td><span class="role-pill ${item.role.toLowerCase()}">${item.role}</span></td>
      <td>${item.action}</td>
      <td>${section}</td>
      <td>${item.details}</td>
    </tr>
  `;
  }).join('');
}

function setAuthMode(mode) {
  authMode = mode;
  const isSignup = mode === 'signup';
  const title = document.getElementById('authTitle');
  const nameField = document.getElementById('nameField');
  const confirmPasswordField = document.getElementById('confirmPasswordField');
  const submitButton = document.getElementById('submitAuthBtn');
  const loginModeBtn = document.getElementById('loginModeBtn');
  const signupModeBtn = document.getElementById('signupModeBtn');
  const message = document.getElementById('authMessage');

  if (title) {
    title.textContent = isSignup ? 'Sign Up' : 'Log In';
  }

  if (nameField) {
    nameField.hidden = !isSignup;
  }

  if (confirmPasswordField) {
    confirmPasswordField.hidden = !isSignup;
  }

  if (submitButton) {
    submitButton.textContent = isSignup ? 'Create Account' : 'Log In';
  }

  loginModeBtn?.classList.toggle('secondary-btn', isSignup);
  signupModeBtn?.classList.toggle('secondary-btn', !isSignup);

  if (message) {
    message.textContent = '';
  }
}

function openAuthModal(mode) {
  const modal = document.getElementById('authModal');
  if (!modal) {
    return;
  }

  clearAuthForm();
  setAuthMode(mode);
  modal.hidden = false;
  modal.style.display = 'grid';
  modal.classList.add('open');
  const focusTarget = mode === 'signup'
    ? document.getElementById('authNameInput')
    : document.getElementById('authEmailInput');
  focusTarget?.focus();
}

function closeAuthModal() {
  const modal = document.getElementById('authModal');
  if (!modal) {
    return;
  }

  modal.hidden = true;
  modal.style.display = 'none';
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  clearAuthForm();
}

function authMessage(text, tone = 'neutral') {
  const message = document.getElementById('authMessage');
  if (!message) {
    return;
  }

  message.textContent = text;
  message.dataset.tone = tone;
}

function clearAuthForm() {
  const nameInput = document.getElementById('authNameInput');
  const emailInput = document.getElementById('authEmailInput');
  const passwordInput = document.getElementById('authPasswordInput');
  const confirmPasswordInput = document.getElementById('authConfirmPasswordInput');
  const message = document.getElementById('authMessage');

  if (nameInput) {
    nameInput.value = '';
  }

  if (emailInput) {
    emailInput.value = '';
  }

  if (passwordInput) {
    passwordInput.value = '';
  }

  if (confirmPasswordInput) {
    confirmPasswordInput.value = '';
  }

  if (message) {
    message.textContent = '';
    message.dataset.tone = 'neutral';
  }
  clearFieldErrors(['authNameError', 'authEmailError', 'authPasswordError', 'authConfirmPasswordError']);
}

async function submitAuthForm() {
  if (authRequestInFlight) {
    return;
  }

  const nameInput = document.getElementById('authNameInput');
  const emailInput = document.getElementById('authEmailInput');
  const passwordInput = document.getElementById('authPasswordInput');
  const confirmPasswordInput = document.getElementById('authConfirmPasswordInput');
  const submitButton = document.getElementById('submitAuthBtn');
  const email = emailInput?.value.trim().toLowerCase() || '';
  const password = passwordInput?.value || '';
  const confirmPassword = confirmPasswordInput?.value || '';
  const name = nameInput?.value.trim() || '';

  if (!validateAuthFields()) {
    authMessage('', 'neutral');
    return;
  }

  authRequestInFlight = true;
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = authMode === 'signup' ? 'Creating...' : 'Logging in...';
  }

  try {
    if (authMode === 'login') {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ email, password })
      });
      const data = await response.json();

      if (!response.ok) {
        authMessage(data.error || 'No matching account found. Try the demo credentials or sign up.', 'error');
        return;
      }

      await completeAuthSession(data.account);
      return;
    }

    const response = await fetch('/api/auth/signup', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name,
        email,
        password
      })
    });
    const data = await response.json();

    if (!response.ok) {
      authMessage(data.error || 'Unable to create account.', 'error');
      return;
    }

    await completeAuthSession(data.account);
  } catch (error) {
    console.error(error);
    authMessage('Something went wrong. Please try again.', 'error');
  } finally {
    authRequestInFlight = false;
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = authMode === 'signup' ? 'Create Account' : 'Log In';
    }
  }
}

async function completeAuthSession(account) {
  saveSession(account);
  refreshAccessUI();
  closeAuthModal();
  accountReturnSectionId = null;
  showAccountManageView(false);
  activateSection('overviewSection');
  writeSectionHistory('overviewSection', 'replace');
  await loadActivityLog();
}

function setupSecurityControls() {
  const clearButton = document.getElementById('clearActivityBtn');
  const detailButton = document.getElementById('viewDetailedReportBtn');
  const openLoginBtn = document.getElementById('openLoginBtn');
  const openSignupBtn = document.getElementById('openSignupBtn');
  const logoutBtn = document.getElementById('logoutBtn');
  const accountLogoutBtn = document.getElementById('accountLogoutBtn');
  const accountNameButton = document.getElementById('accountNameValue');
  const headerAccountProfile = document.getElementById('headerAccountProfile');
  const profileMenu = document.getElementById('profileMenu');
  const profileManageAccountBtn = document.getElementById('profileManageAccountBtn');
  const profileLogoutBtn = document.getElementById('profileLogoutBtn');
  const closeAuthBtn = document.getElementById('closeAuthBtn');
  const loginModeBtn = document.getElementById('loginModeBtn');
  const signupModeBtn = document.getElementById('signupModeBtn');
  const submitAuthBtn = document.getElementById('submitAuthBtn');
  const authInputs = [
    document.getElementById('authNameInput'),
    document.getElementById('authEmailInput'),
    document.getElementById('authPasswordInput'),
    document.getElementById('authConfirmPasswordInput')
  ];
  let profileMenuCloseTimer = null;

  [logoutBtn, accountLogoutBtn, profileLogoutBtn].forEach(button => {
    if (button) {
      button.textContent = 'Log Out';
    }
  });

  function openProfileMenu() {
    if (!currentAccount || !headerAccountProfile || !profileMenu) {
      return;
    }

    window.clearTimeout(profileMenuCloseTimer);
    headerAccountProfile.classList.add('profile-menu-open');
    profileMenu.hidden = false;
  }

  function closeProfileMenu(delay = 850) {
    if (!headerAccountProfile || !profileMenu) {
      return;
    }

    window.clearTimeout(profileMenuCloseTimer);
    profileMenuCloseTimer = window.setTimeout(() => {
      headerAccountProfile.classList.remove('profile-menu-open');
      if (!currentAccount) {
        profileMenu.hidden = true;
      }
    }, delay);
  }

  openLoginBtn?.addEventListener('click', () => openAuthModal('login'));
  openSignupBtn?.addEventListener('click', () => openAuthModal('signup'));
  accountNameButton?.addEventListener('click', event => {
    if (currentAccount) {
      event.preventDefault();
      openProfileMenu();
      return;
    }

    openAccountDetailsFromHeader();
  });
  headerAccountProfile?.addEventListener('mouseenter', openProfileMenu);
  headerAccountProfile?.addEventListener('mouseleave', () => closeProfileMenu());
  headerAccountProfile?.addEventListener('focusin', openProfileMenu);
  headerAccountProfile?.addEventListener('focusout', () => closeProfileMenu());
  profileMenu?.addEventListener('mouseenter', openProfileMenu);
  profileMenu?.addEventListener('mouseleave', () => closeProfileMenu());
  profileManageAccountBtn?.addEventListener('click', openAccountDetailsFromHeader);
  profileLogoutBtn?.addEventListener('click', logoutCurrentAccount);
  closeAuthBtn?.addEventListener('click', closeAuthModal);
  loginModeBtn?.addEventListener('click', () => {
    setAuthMode('login');
    validateAuthFormLive();
  });
  signupModeBtn?.addEventListener('click', () => {
    setAuthMode('signup');
    validateAuthFormLive();
  });
  submitAuthBtn?.addEventListener('click', submitAuthForm);
  authInputs.forEach(input => {
    input?.addEventListener('input', validateAuthFormLive);
    input?.addEventListener('keydown', event => {
      if (event.key !== 'Enter') {
        return;
      }

      event.preventDefault();
      submitAuthForm();
    });
  });

  logoutBtn?.addEventListener('click', logoutCurrentAccount);
  accountLogoutBtn?.addEventListener('click', logoutCurrentAccount);

  if (clearButton) {
    clearButton.addEventListener('click', async () => {
      if (!roleCan('canClearLog')) {
        await addActivity('Blocked log clear', 'Activity Log', `${currentRole} does not have permission to clear the audit log.`);
        return;
      }

      await fetch('/api/activity-log', { method: 'DELETE' });
      activityLog = [];
      renderActivityLog();
      await addActivity('Cleared activity log', 'Activity Log', 'Admin cleared the local audit trail.');
    });
  }

  if (detailButton) {
    detailButton.addEventListener('click', async () => {
      if (!roleCan('canViewReports')) {
        addActivity('Blocked report access', 'Insights', 'Viewer tried to open a detailed report.');
        return;
      }

      const detailPanel = document.getElementById('insightDetailsPanel');
      if (detailPanel && !detailPanel.hidden) {
        detailPanel.hidden = true;
        syncInsightsDetailButton();
        document.getElementById('dailySalesReportCard').hidden = true;
        return;
      }

      const params = new URLSearchParams(currentFilters);
      const response = await fetch(`/api/daily-sales-report?${params.toString()}`);
      const data = await response.json();

      if (data.error) {
        console.error(data.error);
        return;
      }

      if (detailPanel) {
        detailPanel.hidden = false;
      }
      renderDailySalesReport(data);
      syncInsightsDetailButton();
    });
  }

  renderActivityLog();
}

function setupSettingsControls() {
  const darkButton = document.getElementById('darkThemeBtn');
  const lightButton = document.getElementById('lightThemeBtn');
  const currencySelect = document.getElementById('currencySelect');
  const openAccountButton = document.getElementById('openAccountSettingsBtn');
  const backToSettingsButton = document.getElementById('backToSettingsBtn');
  const updateNameButton = document.getElementById('updateAccountNameBtn');
  const changePasswordButton = document.getElementById('changePasswordBtn');
  const deleteAccountButton = document.getElementById('deleteAccountBtn');
  const accountActionButtons = document.querySelectorAll('.account-action-option');
  const accountPasswordInputs = [
    document.getElementById('currentPasswordInput'),
    document.getElementById('newPasswordInput'),
    document.getElementById('confirmNewPasswordInput')
  ];
  const accountNameInput = document.getElementById('accountNameInput');
  const deletePasswordInput = document.getElementById('deletePasswordInput');

  const refreshDashboardPanels = () => {
    if (!lastDashboardData) {
      return;
    }

    renderOverview(lastDashboardData.overview);
    renderDashboardInsights(lastDashboardData);
    renderPremiumInsights(lastDashboardData);
    renderSuggestions(lastDashboardData);
    renderCountryMap(lastDashboardData);
    renderReportDiagrams(lastDashboardData);
    renderTrendChart(lastDashboardData.chart);
    renderActivityLog();
  };

  darkButton?.addEventListener('click', () => {
    userSettings.theme = 'dark';
    saveUserSettings();
    applyUserSettings();
    renderSettingsPanel();
    refreshDashboardPanels();
    addActivity('Changed theme', 'Settings', 'Theme set to dark.');
  });

  lightButton?.addEventListener('click', () => {
    userSettings.theme = 'light';
    saveUserSettings();
    applyUserSettings();
    renderSettingsPanel();
    refreshDashboardPanels();
    addActivity('Changed theme', 'Settings', 'Theme set to light.');
  });

  currencySelect?.addEventListener('change', () => {
    userSettings.currency = currencySelect.value;
    saveUserSettings();
    renderSettingsPanel();
    refreshDashboardPanels();
    addActivity('Changed currency', 'Settings', `Currency set to ${currencyOptions[userSettings.currency]?.label || userSettings.currency}.`);
  });

  openAccountButton?.addEventListener('click', () => {
    accountReturnSectionId = null;
    showAccountManageView(true);
  });

  backToSettingsButton?.addEventListener('click', () => {
    const returnSectionId = accountReturnSectionId;
    accountReturnSectionId = null;
    showAccountManageView(false);
    if (returnSectionId && document.getElementById(returnSectionId)) {
      activateSection(returnSectionId);
      writeSectionHistory(returnSectionId);
    }
  });

  accountActionButtons.forEach(button => {
    button.addEventListener('click', () => {
      const isActive = button.classList.contains('active');
      clearAccountSettingsFields();
      const nextAction = isActive ? null : button.dataset.accountAction;
      setAccountAction(nextAction);

      if (nextAction === 'name' && accountNameInput) {
        accountNameInput.value = currentAccount?.name || '';
        accountNameInput.focus();
        accountNameInput.select();
      }
    });
  });

  updateNameButton?.addEventListener('click', async () => {
    const name = document.getElementById('accountNameInput')?.value.trim() || '';

    if (!currentAccount) {
      accountSettingsMessage('Log in before changing your name.', 'error');
      return;
    }

    if (!validateAccountNameField()) {
      accountSettingsMessage('', 'neutral');
      return;
    }

    const response = await fetch('/api/auth/update-profile', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ name })
    });
    const data = await response.json();

    if (!response.ok) {
      accountSettingsMessage(data.error || 'Unable to update name.', 'error');
      return;
    }

    saveSession(data.account);
    refreshAccessUI();
    renderSettingsPanel();
    accountSettingsMessage('Name updated successfully.', 'success');
    await loadActivityLog();
  });

  accountPasswordInputs.forEach(input => {
    input?.addEventListener('input', validateAccountPasswordLive);
  });

  accountNameInput?.addEventListener('input', () => {
    validateAccountNameField();
    accountSettingsMessage('', 'neutral');
  });

  deletePasswordInput?.addEventListener('input', () => {
    setFieldError('deletePasswordError', deletePasswordInput.value ? '' : 'Please fill password confirmation.');
  });

  changePasswordButton?.addEventListener('click', async () => {
    const currentPassword = document.getElementById('currentPasswordInput')?.value || '';
    const newPassword = document.getElementById('newPasswordInput')?.value || '';
    const confirmPassword = document.getElementById('confirmNewPasswordInput')?.value || '';

    if (!currentAccount) {
      accountSettingsMessage('Log in before changing your password.', 'error');
      return;
    }

    if (!validateAccountPasswordFields()) {
      accountSettingsMessage('', 'neutral');
      return;
    }

    const response = await fetch('/api/auth/change-password', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword
      })
    });
    const data = await response.json();

    if (!response.ok) {
      accountSettingsMessage(data.error || 'Unable to update password.', 'error');
      return;
    }

    clearAccountSettingsFields();
    accountSettingsMessage('Password updated successfully.', 'success');
    await loadActivityLog();
  });

  deleteAccountButton?.addEventListener('click', async () => {
    const password = document.getElementById('deletePasswordInput')?.value || '';

    if (!currentAccount) {
      accountSettingsMessage('Log in before deleting your account.', 'error');
      return;
    }

    if (!password) {
      setFieldError('deletePasswordError', 'Please fill password confirmation.');
      accountSettingsMessage('', 'neutral');
      return;
    }

    if (!window.confirm('Delete this account permanently?')) {
      return;
    }

    const accountName = currentAccount.name;
    const response = await fetch('/api/auth/delete-account', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ password })
    });
    const data = await response.json();

    if (!response.ok) {
      accountSettingsMessage(data.error || 'Unable to delete account.', 'error');
      return;
    }

    saveSession(null);
    accountSettingsMessage(`${accountName} account deleted.`, 'success');
    window.location.reload();
  });

  renderSettingsPanel();
}

function setupSuggestionControls() {
  const adSpendLiftInput = document.getElementById('adSpendLiftInput');
  const simulatorPresets = document.getElementById('simulatorPresets');

  adSpendLiftInput?.addEventListener('input', () => {
    if (currentOptimizationEngine?.scenarios?.length) {
      updateOptimizationSlider(currentOptimizationEngine);
      return;
    }

    renderAdSpendSimulator(lastDashboardData?.budget_summary);
  });

  simulatorPresets?.addEventListener('click', event => {
    const button = event.target.closest('button[data-simulator-lift]');
    if (!button) {
      return;
    }
    const lift = Number(button.dataset.simulatorLift || 0);
    if (adSpendLiftInput) {
      adSpendLiftInput.value = String(Math.max(0, Math.min(50, lift)));
    }
    if (currentOptimizationEngine?.scenarios?.length) {
      updateOptimizationSlider(currentOptimizationEngine);
      return;
    }
    renderAdSpendSimulator(lastDashboardData?.budget_summary);
  });
}

async function loadDashboard() {
  const params = new URLSearchParams(currentFilters);
  const response = await fetch(`/api/dashboard?${params.toString()}`);
  const data = await response.json();
  const detailedReportCard = document.getElementById('dailySalesReportCard');

  if (data.error) {
    console.error(data.error);
    return;
  }

  if (detailedReportCard) {
    detailedReportCard.hidden = true;
  }

  lastDashboardData = data;
  renderOverview(data.overview);
  renderTopProducts(data.top_products);
  renderDashboardInsights(data);
  renderPremiumInsights(data);
  renderCountryMap(data);
  renderReportDiagrams(data);
  renderTrendChart(data.chart);
  renderSuggestions(data);
  renderFilterSummary();
}

async function loadProductChart(productName) {
  const data = await fetchProductChartData(productName);

  renderTrendChart(data);
}

async function fetchProductChartData(productName) {
  const selectedCountry = document.getElementById('countryFilter').value;
  const selectedIndustry = document.getElementById('industryFilter').value;
  const selectedTimeWindow = document.getElementById('timeWindowFilter').value;

  const params = new URLSearchParams({
    country: selectedCountry,
    industry: selectedIndustry,
    product: productName,
    time_window: selectedTimeWindow
  });

  const response = await fetch(`/api/product-chart?${params.toString()}`);
  const data = await response.json();

  if (data.error) {
    console.error(data.error);
    throw new Error(data.error);
  }

  return data;
}

function activateSection(sectionId, navText = null) {
  document.querySelectorAll('.page-section').forEach(section => {
    section.classList.remove('active');
  });

  document.getElementById(sectionId).classList.add('active');
  document.body.dataset.activeSection = sectionId;
  if (sectionId === 'rankingSection' && currentFilters.product !== 'All') {
    currentFilters.product = 'All';
    const productFilter = document.getElementById('productFilter');
    if (productFilter) {
      productFilter.value = 'All';
    }
    loadDashboard();
  }
  resetPageScroll();
  if (sectionId === 'insightsSection') {
    refreshCountryMapSize();
  }
  if (sectionId === 'overviewSection') {
    refreshProductTrendChartSize();
  }
  updateFilterVisibility(sectionId);
  renderFilterSummary();
  syncRankingSectionCopy();

  document.querySelectorAll('.nav-btn[data-section]').forEach(btn => {
    btn.classList.remove('active');

    if (btn.dataset.section === sectionId || (navText && btn.textContent.trim() === navText)) {
      btn.classList.add('active');
    }
  });

  setLandingNavState(sectionId);
}

function resetPageScroll() {
  const mainContent = document.querySelector('.main-content');
  window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  if (mainContent) {
    mainContent.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }
}

function refreshProductTrendChartSize() {
  window.setTimeout(() => {
    if (productTrendChart) {
      productTrendChart.resize();
    }
  }, 80);
}

function scrollDashboardTrendIntoView() {
  window.setTimeout(() => {
    document.getElementById('dashboardTrendCard')?.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  }, 120);
}

function updateFilterVisibility(sectionId) {
  const filterCard = document.querySelector('.horizontal-filter-card');
  const filterSummary = document.getElementById('filterSummary');
  const productFilterField = document.querySelector('.product-filter-field');
  const shouldHideFilters = ['activitySection', 'settingsSection', 'landingSection'].includes(sectionId);
  const shouldHideProductFilter = sectionId === 'rankingSection';

  if (filterCard) {
    filterCard.hidden = shouldHideFilters;
    filterCard.style.display = shouldHideFilters ? 'none' : '';
  }

  if (productFilterField) {
    productFilterField.hidden = shouldHideFilters || shouldHideProductFilter;
    productFilterField.style.display = shouldHideFilters || shouldHideProductFilter ? 'none' : '';
  }

  if (filterSummary) {
    filterSummary.hidden = shouldHideFilters;
    filterSummary.style.display = shouldHideFilters ? 'none' : '';
  }
}

function setLandingNavState(sectionId) {
  document.querySelectorAll('.landing-nav-link[data-landing-target]').forEach(button => {
    button.classList.toggle('active', button.dataset.landingTarget === sectionId);
  });
}

function navigateFromLanding(sectionId) {
  if (!sectionId) {
    return;
  }

  accountReturnSectionId = null;
  showAccountManageView(false);
  activateSection(sectionId);
  writeSectionHistory(sectionId);
  setLandingNavState(sectionId);

  const sectionNames = {
    landingSection: 'Home',
    overviewSection: 'Explore',
    rankingSection: 'Top Products'
  };
  addActivity('Viewed section', sectionNames[sectionId] || sectionId, selectedFilterSummary());
}

function setupLandingControls() {
  const publicNavTargets = [
    ['publicHomeNavBtn', 'landingSection'],
    ['publicExploreNavBtn', 'overviewSection'],
    ['publicTopProductsNavBtn', 'rankingSection']
  ];

  publicNavTargets.forEach(([buttonId, sectionId]) => {
    document.getElementById(buttonId)?.addEventListener('click', event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      navigateFromLanding(sectionId);
    });
  });

  document.querySelector('.public-navbar')?.addEventListener('click', event => {
    const targetButton = event.target.closest('[data-landing-target], [data-auth-open]');

    if (!targetButton) {
      return;
    }

    if (targetButton.dataset.landingTarget) {
      navigateFromLanding(targetButton.dataset.landingTarget);
      return;
    }

    openAuthModal(targetButton.dataset.authOpen || 'signup');
  });

  document.querySelectorAll('[data-landing-target]').forEach(button => {
    button.addEventListener('click', () => {
      if (button.closest('.public-navbar')) {
        return;
      }

      navigateFromLanding(button.dataset.landingTarget);
    });
  });

  document.querySelectorAll('[data-auth-open]').forEach(button => {
    button.addEventListener('click', () => {
      if (button.closest('.public-navbar')) {
        return;
      }

      openAuthModal(button.dataset.authOpen || 'signup');
    });
  });
}

function setupNavigation() {
  document.querySelectorAll('.nav-btn[data-section]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.disabled) {
        addActivity('Blocked section access', btn.textContent.trim(), `${currentRole} does not have permission to open this section.`);
        return;
      }

      const targetSection = btn.dataset.section;

      if (targetSection !== 'settingsSection') {
        accountReturnSectionId = null;
        showAccountManageView(false);
      }
      activateSection(targetSection);
      writeSectionHistory(targetSection);
      setLandingNavState(targetSection);
      addActivity('Viewed section', btn.textContent.trim(), selectedFilterSummary());
    });
  });
}

async function applyCurrentFilters(activityLabel = 'Changed filters') {
  const isTopProductsPage = document.body.dataset.activeSection === 'rankingSection';
  selectedRankingProduct = null;
  rankingProductSelectedByUser = false;
  renderSelectedProductDetail(null);
  currentFilters = {
    country: document.getElementById('countryFilter').value,
    industry: document.getElementById('industryFilter').value,
    product: isTopProductsPage ? 'All' : document.getElementById('productFilter').value,
    time_window: document.getElementById('timeWindowFilter').value
  };

  if (isTopProductsPage) {
    const productFilter = document.getElementById('productFilter');
    if (productFilter) {
      productFilter.value = 'All';
    }
  }

  await loadDashboard();
  addActivity(activityLabel, 'Dashboard', selectedFilterSummary());

  if (currentFilters.product !== 'All') {
    await loadProductChart(currentFilters.product);
  }
}

async function applyFiltersFromButton() {
  const applyFiltersBtn = document.getElementById('applyFiltersBtn');
  const originalText = applyFiltersBtn?.textContent || 'Filter';

  if (applyFiltersBtn) {
    applyFiltersBtn.disabled = true;
    applyFiltersBtn.textContent = 'Loading...';
  }

  try {
    await applyCurrentFilters('Applied filters');
  } finally {
    if (applyFiltersBtn) {
      applyFiltersBtn.disabled = false;
      applyFiltersBtn.textContent = originalText;
    }
  }
}

function ensureFilterButton() {
  const filterActions = document.querySelector('.filter-card.horizontal-filter-card .filter-actions');
  const resetFiltersBtn = document.getElementById('resetFiltersBtn');
  let applyFiltersBtn = document.getElementById('applyFiltersBtn');

  if (!filterActions || !resetFiltersBtn) {
    return null;
  }

  if (!applyFiltersBtn) {
    applyFiltersBtn = document.createElement('button');
    applyFiltersBtn.id = 'applyFiltersBtn';
    applyFiltersBtn.type = 'button';
    applyFiltersBtn.textContent = 'Filter';
    filterActions.insertBefore(applyFiltersBtn, resetFiltersBtn);
  }

  applyFiltersBtn.hidden = false;
  applyFiltersBtn.style.display = '';
  return applyFiltersBtn;
}

function setupFilterButton() {
  const industryFilter = document.getElementById('industryFilter');
  const applyFiltersBtn = ensureFilterButton();

  industryFilter?.addEventListener('change', () => {
    updateProductOptionsForIndustry();
  });

  applyFiltersBtn?.addEventListener('click', applyFiltersFromButton);
}

function setupDashboardTools() {
  const searchInput = document.getElementById('productSearchInput');
  const seeMoreButton = document.getElementById('seeMoreProductsBtn');
  const otherPanel = document.getElementById('otherProductsPanel');
  const openSelectedChartButton = document.getElementById('openSelectedProductChartBtn');
  const exportFormatSelect = document.getElementById('exportFormatSelect');
  if (searchInput) {
    searchInput.addEventListener('input', filterTopProductsTable);
  }

  exportFormatSelect?.addEventListener('change', () => {
    userSettings.exportFormat = exportFormatSelect.value;
    saveUserSettings();
    renderActivityLog();
  });

  seeMoreButton?.addEventListener('click', () => {
    if (!otherPanel) {
      return;
    }

    otherPanel.hidden = !otherPanel.hidden;
    const otherCount = Math.max(topProductsCache.length - 10, 0);
    seeMoreButton.textContent = otherPanel.hidden ? `See More (${otherCount})` : 'Show Less';
  });

  openSelectedChartButton?.addEventListener('click', async () => {
    const productForChart = chartProductForCurrentRanking();

    if (!productForChart) {
      return;
    }

    currentFilters = {
      country: document.getElementById('countryFilter').value,
      industry: document.getElementById('industryFilter').value,
      product: productForChart,
      time_window: document.getElementById('timeWindowFilter').value
    };

    const productFilter = document.getElementById('productFilter');
    if (productFilter && Array.from(productFilter.options).some(option => option.value === productForChart)) {
      productFilter.value = productForChart;
    }

    renderFilterSummary();
    await loadProductChart(productForChart);
    activateSection('overviewSection');
    writeSectionHistory('overviewSection');
    scrollDashboardTrendIntoView();
  });

  document.getElementById('exportCsvBtn').addEventListener('click', async () => {
    if (!roleCan('canExport')) {
      addActivity('Blocked export', 'Top Products', 'Viewer tried to export a file without permission.');
      renderActivityLog();
      window.alert('Log in as Analyst or Admin to export files.');
      return;
    }

    const exportButton = document.getElementById('exportCsvBtn');
    const exportFormat = exportFormatSelect?.value || userSettings.exportFormat || 'csv';
    const originalText = exportButton.textContent;
    exportButton.disabled = true;
    exportButton.textContent = 'Exporting...';

    try {
      const params = new URLSearchParams({
        country: currentFilters.country,
        industry: currentFilters.industry,
        time_window: currentFilters.time_window,
        format: exportFormat
      });
      const response = await fetch(`/api/export/top-products?${params.toString()}`);
      const blob = await response.blob();

      if (!response.ok) {
        let errorMessage = 'Export failed. Please try again.';
        try {
          const errorData = JSON.parse(await blob.text());
          errorMessage = errorData.error || errorMessage;
        } catch (error) {
          console.error(error);
        }
        window.alert(errorMessage);
        return;
      }

      const disposition = response.headers.get('Content-Disposition') || '';
      const fileNameMatch = disposition.match(/filename="?([^"]+)"?/);
      const fileName = fileNameMatch?.[1] || `top-products.${exportFormat}`;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(link.href);
      userSettings.exportFormat = exportFormat;
      saveUserSettings();
      await loadActivityLog();
    } catch (error) {
      console.error(error);
      window.alert('Export failed. Please try again.');
    } finally {
      exportButton.disabled = false;
      exportButton.textContent = originalText;
    }
  });

  document.getElementById('resetFiltersBtn').addEventListener('click', async () => {
    selectedRankingProduct = null;
    rankingProductSelectedByUser = false;
    renderSelectedProductDetail(null);
    currentFilters = {
      country: 'All',
      industry: 'All',
      product: 'All',
      time_window: 'last_30_days'
    };

    await loadFilterOptions();
    await loadDashboard();
    addActivity('Reset filters', 'Dashboard', 'Filters returned to the default market view.');
  });
}

function removeRankingHelperText() {
  const staleText = 'Ranked by total sales in the selected filter window.';
  document.querySelectorAll('#rankingSection p, #rankingSection .muted').forEach(element => {
    if (element.textContent.trim() === staleText) {
      element.remove();
    }
  });

  const title = document.getElementById('topProductsTitle')
    || Array.from(document.querySelectorAll('#rankingSection h2'))
      .find(element => element.textContent.trim() === 'Top 10 Products' || element.textContent.trim() === 'Top Products');

  if (title) {
    title.textContent = 'Top Products';
  }
}

function updateTopProductsTitle(displayedCount = null) {
  const title = document.getElementById('topProductsTitle')
    || Array.from(document.querySelectorAll('#rankingSection h2'))
      .find(element => element.textContent.trim() === 'Top 10 Products' || element.textContent.trim() === 'Top Products');

  if (!title) {
    return;
  }

  title.textContent = 'Top Products';
}

function syncRankingSectionCopy() {
  removeRankingHelperText();
  updateTopProductsTitle();
}

async function init() {
  userSettings = loadUserSettings();
  applyUserSettings();
  await loadSession();
  refreshAccessUI();
  window.setTimeout(refreshAccountFromServer, 250);
  await loadActivityLog();
  setupNavigation();
  setupLandingControls();
  setupFilterButton();
  setupDashboardTools();
  setupSecurityControls();
  setupSettingsControls();
  setupSuggestionControls();
  syncRankingSectionCopy();
  await loadFilterOptions();
  await loadDashboard();
  syncRankingSectionCopy();
  setupSectionHistory();
  await addActivity('Opened dashboard', 'Dashboard', selectedFilterSummary());
}

init();
