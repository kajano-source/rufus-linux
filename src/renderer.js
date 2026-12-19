'use strict';

// ============================================
// Rufus Linux Replica - Renderer Process
// ============================================

const DL_DISTROS = {
  windows11: {
    name: 'Windows 11',
    url: 'https://www.microsoft.com/software-download/windows11',
    note: 'Official Microsoft download page for Windows 11 ISO images (x64 and ARM64).'
  },
  windows10: {
    name: 'Windows 10',
    url: 'https://www.microsoft.com/software-download/windows10',
    note: 'Official Microsoft download page for Windows 10 ISO images.'
  },
  ubuntu: {
    name: 'Ubuntu',
    url: 'https://ubuntu.com/download/desktop',
    note: 'Official Ubuntu Desktop LTS and interim releases.'
  },
  debian: {
    name: 'Debian',
    url: 'https://www.debian.org/download',
    note: 'Official Debian GNU/Linux installation images.'
  },
  fedora: {
    name: 'Fedora',
    url: 'https://fedoraproject.org/workstation/download',
    note: 'Official Fedora Workstation images.'
  },
  mint: {
    name: 'Linux Mint',
    url: 'https://linuxmint.com/download.php',
    note: 'Official Linux Mint Cinnamon, MATE and Xfce images.'
  }
};

const STAGE_LABELS = {
  unmounting: 'Unmounting partitions...',
  wiping: 'Wiping partition table...',
  partitioning: 'Creating partition table...',
  formatting: 'Formatting...',
  badblocks: 'Checking for bad blocks...',
  writing: 'Writing ISO image...',
  verifying: 'Verifying written data...',
  syncing: 'Syncing...',
  inspecting: 'Reading Windows image...',
  applying: 'Applying Windows image...',
  'boot-config': 'Creating boot configuration...',
  finalizing: 'Configuring first boot...'
};

// State
let appVersion = '3.22.0';
const state = {
  drives: [],
  selectedIso: null,
  isoInfo: null,
  isFlashing: false,
  cancelling: false,
  wtgPlan: null,
  wtgChecking: false,
  bootMode: 'select',
  settings: { verify: true, quickFormat: true },
  labelAuto: true,
  flow: null,
  tools: null,
  logEntries: []
};

let elapsedTimer = null;
let elapsedSeconds = 0;
let wtgRequestId = 0;
let updateUrl = '';

// DOM Elements
const titlebarText = document.getElementById('titlebar-text');
const deviceSelect = document.getElementById('device-select');
const btnRefreshDevices = document.getElementById('btn-refresh-devices');
const bootSelect = document.getElementById('boot-select');
const isoCheck = document.getElementById('iso-check');
const btnSelectIso = document.getElementById('btn-select-iso');
const btnBootDropdown = document.getElementById('btn-boot-dropdown');
const bootDropdownMenu = document.getElementById('boot-dropdown-menu');
const imageOptionRow = document.getElementById('image-option-row');
const imageOptionSelect = document.getElementById('image-option-select');
const imageOptionHint = document.getElementById('image-option-hint');
const wtgStatus = document.getElementById('wtg-status');
const partitionTargetRow = document.getElementById('partition-target-row');
const partitionScheme = document.getElementById('partition-scheme');
const targetSystem = document.getElementById('target-system');
const volumeLabel = document.getElementById('volume-label');
const fileSystem = document.getElementById('file-system');
const clusterSize = document.getElementById('cluster-size');
const formatHint = document.getElementById('format-hint');
const progressBar = document.getElementById('progress-bar');
const progressText = document.getElementById('progress-text');
const progressDetail = document.getElementById('progress-detail');
const btnStart = document.getElementById('btn-start');
const btnCloseMain = document.getElementById('btn-close-main');
const statusLeft = document.getElementById('status-left');
const statusRight = document.getElementById('status-right');

// Collapsible toggles
const advDriveToggle = document.getElementById('adv-drive-toggle');
const advDrivePanel = document.getElementById('adv-drive-panel');
const advFormatToggle = document.getElementById('adv-format-toggle');
const advFormatPanel = document.getElementById('adv-format-panel');

// Checkboxes
const chkListUsbHdd = document.getElementById('chk-list-usb-hdd');
const chkQuickFormat = document.getElementById('chk-quick-format');
const chkVerify = document.getElementById('chk-verify');
const chkBadblocks = document.getElementById('chk-badblocks');
const badblockPasses = document.getElementById('badblock-passes');

// Dialogs
const dialogOverlay = document.getElementById('dialog-overlay');
const dialogDownload = document.getElementById('dialog-download');
const dialogWinux = document.getElementById('dialog-winux');
const dialogWtg = document.getElementById('dialog-wtg');
const dialogHash = document.getElementById('dialog-hash');
const dialogConfirm = document.getElementById('dialog-confirm');
const dialogAbout = document.getElementById('dialog-about');
const dialogLog = document.getElementById('dialog-log');
const dialogSettings = document.getElementById('dialog-settings');
const dialogUpdate = document.getElementById('dialog-update');

const dlDistro = document.getElementById('dl-distro');
const dlNote = document.getElementById('dl-note');
const btnDlDownload = document.getElementById('btn-dl-download');
const btnDlBack = document.getElementById('btn-dl-back');

const chkRemoveTpm = document.getElementById('chk-remove-tpm');
const chkRemoveMsAccount = document.getElementById('chk-remove-ms-account');
const chkDisableData = document.getElementById('chk-disable-data');
const btnWinuxOk = document.getElementById('btn-winux-ok');
const btnWinuxCancel = document.getElementById('btn-winux-cancel');

const wtgImageName = document.getElementById('wtg-image-name');
const wtgTarget = document.getElementById('wtg-target');
const wtgImageSelect = document.getElementById('wtg-image-select');
const wtgPlanEl = document.getElementById('wtg-plan');
const btnWtgCheck = document.getElementById('btn-wtg-check');
const btnWtgOk = document.getElementById('btn-wtg-ok');
const btnWtgCancel = document.getElementById('btn-wtg-cancel');

const hashDialogTitle = document.getElementById('hash-dialog-title');
const hashMd5 = document.getElementById('hash-md5');
const hashSha1 = document.getElementById('hash-sha1');
const hashSha256 = document.getElementById('hash-sha256');
const hashSha512 = document.getElementById('hash-sha512');
const hashStatus = document.getElementById('hash-status');
const btnHashOk = document.getElementById('btn-hash-ok');

const confirmDetail = document.getElementById('confirm-detail');
const btnConfirmOk = document.getElementById('btn-confirm-ok');
const btnConfirmCancel = document.getElementById('btn-confirm-cancel');

const aboutVersion = document.getElementById('about-version');

const logTextarea = document.getElementById('log-textarea');
const btnLogClear = document.getElementById('btn-log-clear');
const btnLogSave = document.getElementById('btn-log-save');

const settingsTools = document.getElementById('settings-tools');
const setVerify = document.getElementById('set-verify');
const setQuick = document.getElementById('set-quick');
const btnSettingsOk = document.getElementById('btn-settings-ok');

const updateTitle = document.getElementById('update-title');
const updateText = document.getElementById('update-text');
const btnUpdateOpen = document.getElementById('btn-update-open');
const btnUpdateClose = document.getElementById('btn-update-close');

const DIALOGS = {
  download: dialogDownload,
  winux: dialogWinux,
  wtg: dialogWtg,
  hash: dialogHash,
  confirm: dialogConfirm,
  about: dialogAbout,
  log: dialogLog,
  settings: dialogSettings,
  update: dialogUpdate
};

// ============================================
// Logging & helpers
// ============================================
function log(message) {
  const timestamp = new Date().toLocaleTimeString();
  const entry = `[${timestamp}] ${message}`;
  state.logEntries.push(entry);
  console.log(entry);
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function getSelectedDrive() {
  return state.drives.find((drive) => drive.path === deviceSelect.value) || null;
}

function isSelectedWtg() {
  return bootSelect.value === 'disk-iso' &&
    Boolean(state.selectedIso) &&
    imageOptionSelect.value === 'windows-to-go';
}

function updateSummaryStatus() {
  if (state.isFlashing) return;
  const count = state.drives.length;
  let text = `${count} device${count === 1 ? '' : 's'} found`;
  if (state.selectedIso) {
    text += ` · ${state.selectedIso.name} (${formatBytes(state.selectedIso.size)})`;
  }
  statusLeft.textContent = text;
}

// ============================================
// Settings (stored in localStorage)
// ============================================
function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem('rufus.settings') || '{}');
    state.settings.verify = raw.verify !== false;
    state.settings.quickFormat = raw.quickFormat !== false;
  } catch (e) {
    // keep defaults
  }
}

function saveSettings() {
  try {
    localStorage.setItem('rufus.settings', JSON.stringify(state.settings));
  } catch (e) {
    // storage unavailable
  }
}

function applySettingsToUi() {
  chkVerify.checked = state.settings.verify;
  chkQuickFormat.checked = state.settings.quickFormat;
}

// ============================================
// Title Bar Controls
// ============================================
document.getElementById('btn-minimize').addEventListener('click', () => window.rufus.minimize());
document.getElementById('btn-maximize').addEventListener('click', () => window.rufus.maximize());
document.getElementById('btn-close').addEventListener('click', () => {
  if (state.isFlashing) return; // Prevent close during an operation
  window.rufus.close();
});

// ============================================
// USB Drive Updates
// ============================================
window.rufus.onDrivesUpdated((drives) => {
  if (state.isFlashing) return; // Keep the selection stable while writing
  state.drives = drives || [];
  updateDeviceSelect();
});

function updateDeviceSelect() {
  const previousValue = deviceSelect.value;
  const showHdd = chkListUsbHdd.checked;
  const visible = state.drives.filter((drive) => showHdd || !drive.isHdd);

  deviceSelect.innerHTML = '';

  if (visible.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = state.drives.length > 0
      ? 'No matching drive (enable "List USB Hard Drives")'
      : 'No USB drive detected';
    deviceSelect.appendChild(opt);
  } else {
    visible.forEach((drive) => {
      const opt = document.createElement('option');
      opt.value = drive.path;
      opt.textContent = drive.displayName;
      deviceSelect.appendChild(opt);
    });

    if (previousValue && visible.some((drive) => drive.path === previousValue)) {
      deviceSelect.value = previousValue;
    }
  }

  if (deviceSelect.value !== previousValue) {
    const drive = getSelectedDrive();
    if (drive) log(`Device selected: ${drive.displayName}`);
    state.wtgPlan = null;
    setWtgStatus('', '');
    applyAutoLabel();
  }

  updateSummaryStatus();
  refreshUi();
}

deviceSelect.addEventListener('change', () => {
  const drive = getSelectedDrive();
  log(`Device selected: ${drive ? drive.displayName : 'none'}`);
  state.wtgPlan = null;
  setWtgStatus('', '');
  applyAutoLabel();
  if (isSelectedWtg()) checkWindowsToGo();
  refreshUi();
  updateSummaryStatus();
});

chkListUsbHdd.addEventListener('change', () => {
  log(`List USB hard drives: ${chkListUsbHdd.checked ? 'on' : 'off'}`);
  updateDeviceSelect();
});

btnRefreshDevices.addEventListener('click', () => refreshDevices(false));

async function refreshDevices(quiet) {
  try {
    const drives = await window.rufus.listDevices();
    state.drives = drives || [];
    updateDeviceSelect();
    if (!quiet) {
      log(`Rescan: ${state.drives.length} removable device${state.drives.length === 1 ? '' : 's'} found`);
    }
  } catch (err) {
    log(`Rescan failed: ${err.message}`);
  }
}

function applyAutoLabel() {
  if (!state.labelAuto) return;
  if (bootSelect.value === 'disk-iso' && state.isoInfo) {
    volumeLabel.value = state.isoInfo.label || 'ISO';
    return;
  }
  const drive = getSelectedDrive();
  if (drive && drive.label && drive.label !== 'NO_LABEL') {
    volumeLabel.value = drive.label;
  } else {
    volumeLabel.value = 'USB_DRIVE';
  }
}

volumeLabel.addEventListener('input', () => {
  state.labelAuto = false;
});

// ============================================
// Boot Selection
// ============================================
bootSelect.addEventListener('change', () => {
  const val = bootSelect.value;
  state.labelAuto = true;
  state.wtgPlan = null;
  setWtgStatus('', '');
  applyAutoLabel();
  log(val === 'non-bootable' ? 'Boot selection: Non bootable (format only)' : 'Boot selection: Disk or ISO image');
  refreshUi();
});

btnBootDropdown.addEventListener('click', (e) => {
  e.stopPropagation();
  bootDropdownMenu.style.display = bootDropdownMenu.style.display === 'none' ? 'block' : 'none';
});

document.addEventListener('click', () => {
  bootDropdownMenu.style.display = 'none';
});

bootDropdownMenu.querySelectorAll('.dropdown-item').forEach((item) => {
  item.addEventListener('click', (e) => {
    e.stopPropagation();
    const action = item.dataset.action;
    bootDropdownMenu.style.display = 'none';

    if (action === 'select') {
      state.bootMode = 'select';
      log('Mode: SELECT (local ISO)');
    } else if (action === 'download') {
      state.bootMode = 'download';
      log('Mode: DOWNLOAD (open official download page)');
    }
    refreshUi();
  });
});

// ============================================
// ISO Selection
// ============================================
btnSelectIso.addEventListener('click', async () => {
  if (state.isFlashing) return;
  if (state.bootMode === 'download') {
    showDialog('download');
    return;
  }

  const result = await window.rufus.selectIso();
  if (!result) return;

  state.selectedIso = result;
  state.isoInfo = await window.rufus.getIsoInfo(result.path);
  state.wtgPlan = null;
  state.labelAuto = true;
  setWtgStatus('', '');

  const isoOption = bootSelect.querySelector('option[value="disk-iso"]');
  if (isoOption) isoOption.textContent = result.name;
  bootSelect.value = 'disk-iso';
  imageOptionSelect.value = 'standard';
  applyAutoLabel();

  log(`Image selected: ${result.name} (${formatBytes(result.size)})`);
  if (state.isoInfo && state.isoInfo.isWindows) {
    log('Detected a Windows image. Select "Windows To Go" as Image option to create portable Windows.');
  }

  refreshUi();
  updateSummaryStatus();
});

fileSystem.addEventListener('change', refreshUi);
chkBadblocks.addEventListener('change', refreshUi);

// ============================================
// Partition Scheme <-> Target System Link
// ============================================
partitionScheme.addEventListener('change', () => {
  if (partitionScheme.value === 'GPT') {
    targetSystem.value = 'UEFI (non CSM)';
  } else {
    targetSystem.value = 'BIOS or UEFI';
  }
});

const helpBtn = document.querySelector('.help-btn');
if (helpBtn) {
  helpBtn.addEventListener('click', () => {
    log('Partition scheme and target system are used when formatting a non-bootable drive. Windows To Go always uses GPT + UEFI. ISO images keep their own layout.');
  });
}

// ============================================
// Collapsible Sections
// ============================================
function setupCollapsible(toggle, panel, title) {
  toggle.addEventListener('click', () => {
    const isOpen = panel.style.display !== 'none';
    panel.style.display = isOpen ? 'none' : '';
    toggle.innerHTML = `<span class="collapse-arrow ${!isOpen ? 'open' : ''}">&#x25B6;</span> ${isOpen ? 'Show' : 'Hide'} ${title}`;
  });
}

setupCollapsible(advDriveToggle, advDrivePanel, 'advanced drive properties');
setupCollapsible(advFormatToggle, advFormatPanel, 'advanced format options');

chkVerify.addEventListener('change', () => {
  state.settings.verify = chkVerify.checked;
  saveSettings();
});

chkQuickFormat.addEventListener('change', () => {
  state.settings.quickFormat = chkQuickFormat.checked;
  saveSettings();
});

// ============================================
// Central UI state sync
// ============================================
function refreshUi() {
  const boot = bootSelect.value;
  const isIsoMode = boot === 'disk-iso';
  const hasIso = Boolean(state.selectedIso);
  const isWtg = isIsoMode && hasIso && imageOptionSelect.value === 'windows-to-go';
  const isWindowsIso = Boolean(state.isoInfo && state.isoInfo.isWindows);
  const flashing = state.isFlashing;

  // Boot selection controls
  btnSelectIso.style.display = isIsoMode ? '' : 'none';
  btnBootDropdown.style.display = isIsoMode ? '' : 'none';
  btnSelectIso.textContent = state.bootMode === 'download' ? 'DOWNLOAD' : 'SELECT';
  isoCheck.style.display = isIsoMode && hasIso ? '' : 'none';

  // Image option row
  imageOptionRow.style.display = isIsoMode && hasIso ? '' : 'none';
  const stdOption = imageOptionSelect.querySelector('option[value="standard"]');
  if (stdOption) {
    stdOption.textContent = isWindowsIso ? 'Standard Windows installation' : 'Standard image write (DD)';
  }
  if (isWtg) {
    imageOptionHint.textContent = 'Creates portable Windows (GPT + UEFI, Enterprise or Education images only). The drive will be repartitioned.';
  } else if (isIsoMode && hasIso) {
    imageOptionHint.textContent = isWindowsIso
      ? 'Writes the ISO directly to the drive (DD mode). The Windows UX options apply to Windows To Go only.'
      : 'Writes the image directly to the drive (DD mode).';
  } else {
    imageOptionHint.textContent = '';
  }

  // Partition / target row: only meaningful for format and Windows To Go
  partitionTargetRow.style.display = (boot === 'non-bootable' || isWtg) ? 'flex' : 'none';
  if (isWtg) {
    partitionScheme.value = 'GPT';
    targetSystem.value = 'UEFI (non CSM)';
  }

  // Format options: ISO writes keep the image's own filesystem and label
  const formatLocked = flashing || isIsoMode;
  volumeLabel.disabled = formatLocked;
  fileSystem.disabled = formatLocked;
  partitionScheme.disabled = flashing || isWtg;
  targetSystem.disabled = flashing || isWtg;

  const fsIsExt = /^EXT/i.test(fileSystem.value);
  if (fsIsExt && !isIsoMode) clusterSize.value = '4096';
  clusterSize.disabled = formatLocked || fsIsExt;
  chkQuickFormat.disabled = formatLocked;
  chkVerify.disabled = flashing || isWtg || !isIsoMode;
  chkBadblocks.disabled = flashing || isWtg;
  badblockPasses.disabled = flashing || isWtg || !chkBadblocks.checked;

  if (isWtg) {
    formatHint.textContent = 'Format settings are chosen automatically for Windows To Go: a FAT32 EFI partition and an NTFS "WINDOWS TO GO" partition.';
  } else if (isIsoMode && hasIso) {
    formatHint.textContent = 'An ISO image keeps its own filesystem, volume label and boot code.';
  } else if (isIsoMode) {
    formatHint.textContent = '';
  } else if (fsIsExt) {
    formatHint.textContent = 'ext2/ext4 use 4096-byte blocks on this system.';
  } else {
    formatHint.textContent = '';
  }

  // Inputs
  bootSelect.disabled = flashing;
  deviceSelect.disabled = flashing;
  btnRefreshDevices.disabled = flashing;
  imageOptionSelect.disabled = flashing;
  btnSelectIso.disabled = flashing;
  btnBootDropdown.disabled = flashing;
  chkListUsbHdd.disabled = flashing;

  const needsIso = isIsoMode && !hasIso;
  const wtgBusy = isWtg && state.wtgChecking;
  btnStart.disabled = flashing || needsIso || !deviceSelect.value || wtgBusy;
  btnCloseMain.textContent = flashing ? 'CANCEL' : 'CLOSE';
  btnCloseMain.disabled = flashing && state.cancelling;

  if (isWtg) {
    btnStart.title = 'Create Windows To Go media';
  } else if (boot === 'non-bootable') {
    btnStart.title = 'Format the selected drive';
  } else {
    btnStart.title = 'Write the selected image to the drive';
  }
}

// ============================================
// Windows To Go
// ============================================
imageOptionSelect.addEventListener('change', () => {
  state.wtgPlan = null;
  if (imageOptionSelect.value === 'windows-to-go') {
    log('Image option: Windows To Go');
    setWtgStatus('', '');
    refreshUi();
    checkWindowsToGo();
  } else {
    setWtgStatus('', '');
    log('Image option: Standard installation');
    refreshUi();
  }
});

async function checkWindowsToGo() {
  if (!state.selectedIso) return null;
  const device = deviceSelect.value;
  if (!device) {
    log('Windows To Go: select a USB drive first');
    return null;
  }

  const requestId = ++wtgRequestId;
  state.wtgChecking = true;
  state.wtgPlan = null;
  setWtgStatus('Checking the Windows image... (administrator access is required)', 'checking');
  log('Windows To Go: inspecting the Windows image...');
  refreshUi();

  const result = await window.rufus.inspectWindowsToGo({
    isoPath: state.selectedIso.path,
    devicePath: device
  });

  if (requestId !== wtgRequestId) return state.wtgPlan;

  state.wtgChecking = false;
  if (result && result.success) {
    state.wtgPlan = result;
    const summary = `${result.image.name} (image ${result.image.index}, ${formatBytes(result.image.size)})`;
    setWtgStatus(summary, 'ready');
    log(`Windows To Go ready: ${summary}`);
  } else {
    state.wtgPlan = null;
    const message = (result && result.error) || 'The Windows image could not be inspected.';
    setWtgStatus(message, 'error');
    log(`Windows To Go error: ${message}`);
  }
  refreshUi();
  return state.wtgPlan;
}

function setWtgStatus(text, kind) {
  if (!wtgStatus) return;
  wtgStatus.style.display = text ? '' : 'none';
  wtgStatus.textContent = text;
  wtgStatus.className = `wtg-status ${kind || ''}`.trim();
}

function showWtgDialog() {
  const plan = state.wtgPlan;
  wtgImageName.textContent = state.selectedIso ? state.selectedIso.name : '-';
  const drive = getSelectedDrive();
  wtgTarget.textContent = drive ? drive.displayName : (deviceSelect.value || '-');

  wtgImageSelect.innerHTML = '';
  if (plan && plan.availableImages && plan.availableImages.length) {
    plan.availableImages.forEach((image) => {
      const opt = document.createElement('option');
      opt.value = String(image.index);
      opt.textContent = `${image.name} (image ${image.index}, ${formatBytes(image.size)})`;
      wtgImageSelect.appendChild(opt);
    });
    wtgImageSelect.value = String(plan.image.index);
  }
  updateWtgPlanView();
  showDialog('wtg');
}

function getSelectedWtgImage() {
  const plan = state.wtgPlan;
  if (!plan) return null;
  const index = parseInt(wtgImageSelect.value, 10);
  return (plan.availableImages || []).find((image) => image.index === index) || plan.image;
}

function updateWtgPlanView() {
  const plan = state.wtgPlan;
  const image = getSelectedWtgImage();

  if (!plan || !image) {
    wtgImageSelect.disabled = true;
    wtgPlanEl.textContent = 'This image cannot be used for Windows To Go. See the message in the main window.';
    wtgPlanEl.className = 'wtg-value wtg-plan error';
    btnWtgOk.disabled = true;
    return;
  }

  const needed = (image.size || 0) + (plan.overheadBytes || 0);
  const target = plan.targetSizeBytes || 0;
  const fits = !target || needed <= target;

  if (fits) {
    wtgPlanEl.textContent = `${formatBytes(needed)} needed, ${formatBytes(target)} available — fits.`;
  } else {
    wtgPlanEl.textContent = `${formatBytes(needed)} needed but the drive has only ${formatBytes(target)}. Pick a smaller edition or another drive.`;
  }
  wtgPlanEl.className = `wtg-value wtg-plan ${fits ? 'ok' : 'error'}`;
  wtgImageSelect.disabled = false;
  btnWtgOk.disabled = !fits;
  state.wtgPlan.image = image;
}

wtgImageSelect.addEventListener('change', updateWtgPlanView);

btnWtgCheck.addEventListener('click', async () => {
  await checkWindowsToGo();
  if (dialogWtg.style.display !== 'none') {
    showWtgDialog();
  }
});

btnWtgOk.addEventListener('click', () => {
  if (!state.wtgPlan || btnWtgOk.disabled) return;
  hideAllDialogs();
  state.flow = 'wtg';
  showDialog('winux');
});

btnWtgCancel.addEventListener('click', () => {
  hideAllDialogs();
  state.flow = null;
});

// ============================================
// START / CLOSE Buttons
// ============================================
btnStart.addEventListener('click', async () => {
  if (state.isFlashing) return;

  const boot = bootSelect.value;
  const device = deviceSelect.value;

  if (!device) {
    log('ERROR: No USB drive selected');
    updateSummaryStatus();
    return;
  }

  if (boot === 'disk-iso' && !state.selectedIso) {
    log('ERROR: No image selected');
    return;
  }

  // Windows To Go has its own explanation screen: it is not a dd of the ISO.
  if (boot === 'disk-iso' && imageOptionSelect.value === 'windows-to-go') {
    if (state.wtgChecking) return;
    if (!state.wtgPlan) {
      await checkWindowsToGo();
    }
    showWtgDialog();
    return;
  }

  state.flow = boot === 'non-bootable' ? 'format' : 'standard';
  showConfirmDialog();
});

function showConfirmDialog() {
  const drive = getSelectedDrive();
  const driveName = drive ? drive.displayName : deviceSelect.value;
  let action;

  if (state.flow === 'wtg' && state.wtgPlan) {
    action = `Create Windows To Go with <strong>${escapeHtml(state.wtgPlan.image.name)}</strong>`;
  } else if (state.flow === 'format') {
    action = `Format the drive with volume label <strong>${escapeHtml(volumeLabel.value || 'USB_DRIVE')}</strong> and file system <strong>${escapeHtml(fileSystem.value)}</strong>`;
  } else {
    action = `Write <strong>${escapeHtml(state.selectedIso ? state.selectedIso.name : 'the image')}</strong> to the drive`;
  }

  confirmDetail.innerHTML =
    `${action}.<br>Target: <strong>${escapeHtml(driveName)}</strong><br><br>` +
    `To continue with this operation, click OK. To quit click Cancel.`;
  showDialog('confirm');
}

btnConfirmOk.addEventListener('click', () => {
  hideAllDialogs();
  startFlashProcess();
});

btnConfirmCancel.addEventListener('click', () => {
  hideAllDialogs();
  state.flow = null;
});

btnWinuxOk.addEventListener('click', () => {
  hideAllDialogs();
  if (!state.wtgPlan) return;
  state.flow = 'wtg';
  showConfirmDialog();
});

btnWinuxCancel.addEventListener('click', () => {
  hideAllDialogs();
  state.flow = null;
});

async function startFlashProcess() {
  const device = deviceSelect.value;
  if (!device || state.isFlashing) return;

  const flow = state.flow || 'standard';
  const isWtg = flow === 'wtg' && Boolean(state.wtgPlan);

  state.isFlashing = true;
  state.cancelling = false;
  progressDetail.textContent = '';
  setProgress(0, isWtg ? 'Preparing Windows To Go...' : flow === 'format' ? 'Preparing format...' : 'Preparing write...', false, false);
  startTimer();
  refreshUi();

  const options = {
    isoPath: state.selectedIso ? state.selectedIso.path : null,
    devicePath: device,
    bootSelection: flow === 'format' ? 'non-bootable' : 'bootable',
    imageOption: isWtg ? 'windows-to-go' : 'standard',
    wtgImage: isWtg ? state.wtgPlan.image : null,
    wtgUx: {
      removeRequirements: chkRemoveTpm.checked,
      removeMsAccount: chkRemoveMsAccount.checked,
      disableDataCollection: chkDisableData.checked
    },
    wtgLocale: 'en-US',
    partitionScheme: partitionScheme.value,
    fileSystem: fileSystem.value,
    volumeLabel: volumeLabel.value,
    clusterSize: clusterSize.value,
    quickFormat: chkQuickFormat.checked,
    verify: chkVerify.checked,
    badblocks: chkBadblocks.checked,
    badblockPasses: parseInt(badblockPasses.value, 10) || 1
  };

  log(`Starting ${isWtg ? 'Windows To Go' : flow === 'format' ? 'format' : 'ISO write'} on ${device}`);

  const result = await window.rufus.startFlash(options);

  state.isFlashing = false;
  state.cancelling = false;
  stopTimer();
  refreshUi();

  if (result && result.success) {
    setProgress(100, 'READY', true, false);
    const done = isWtg
      ? 'Windows To Go completed successfully.'
      : flow === 'format'
        ? 'Format completed successfully.'
        : (options.verify ? 'Write completed and verified successfully.' : 'Write completed successfully.');
    progressDetail.textContent = done;
    log(done);
  } else if (result && result.cancelled) {
    setProgress(0, 'CANCELLED', false, false);
    progressDetail.textContent = 'Operation cancelled. The drive may contain partial data.';
    log('Operation cancelled');
  } else {
    const message = (result && result.error) || 'Operation failed.';
    setProgress(100, 'FAILED', false, true);
    progressDetail.textContent = message;
    log(`ERROR: ${message}`);
  }

  state.flow = null;
  refreshUi();
  updateSummaryStatus();
  refreshDevices(true);
}

btnCloseMain.addEventListener('click', async () => {
  if (state.isFlashing) {
    if (state.cancelling) return;
    state.cancelling = true;
    log('Cancelling operation...');
    setProgress(undefined, 'Cancelling...', false, false);
    refreshUi();
    await window.rufus.cancelFlash();
    return;
  }
  window.rufus.close();
});

// ============================================
// Progress
// ============================================
window.rufus.onFlashProgress((progress) => {
  if (!progress) return;
  const stage = progress.stage;

  if (stage && stage !== 'progress') {
    const label = STAGE_LABELS[stage] || progress.message || undefined;
    if (stage === 'complete') {
      setProgress(progress.percent !== undefined ? progress.percent : 100, 'READY', true, false);
    } else if (stage === 'cancelled') {
      setProgress(0, 'CANCELLED', false, false);
    } else {
      setProgress(progress.percent, label, false, false);
    }
  } else if (progress.percent !== undefined) {
    // Progress-only events carry no message; keep whatever the stage set.
    setProgress(progress.percent, undefined, false, false);
  }

  if (progress.detail) {
    progressDetail.textContent = progress.detail;
  }
});

function setProgress(percent, text, isComplete, isError) {
  if (typeof percent === 'number' && Number.isFinite(percent)) {
    progressBar.style.width = Math.max(0, Math.min(100, percent)) + '%';
  }
  if (text !== undefined && text !== null) {
    progressText.textContent = text;
  }

  progressBar.classList.remove('active', 'error');
  progressText.classList.remove('on-green');

  if (isComplete) {
    progressBar.classList.add('active');
    progressText.classList.add('on-green');
  } else if (isError) {
    progressBar.classList.add('error');
    progressText.classList.add('on-green');
  } else if (typeof percent === 'number' && percent > 0) {
    progressBar.classList.add('active');
    if (percent > 50) {
      progressText.classList.add('on-green');
    }
  }
}

// ============================================
// Timer
// ============================================
function startTimer() {
  stopTimer();
  elapsedSeconds = 0;
  updateTimerDisplay();
  elapsedTimer = setInterval(() => {
    elapsedSeconds++;
    updateTimerDisplay();
  }, 1000);
}

function stopTimer() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function updateTimerDisplay() {
  const hrs = Math.floor(elapsedSeconds / 3600).toString().padStart(2, '0');
  const mins = Math.floor((elapsedSeconds % 3600) / 60).toString().padStart(2, '0');
  const secs = (elapsedSeconds % 60).toString().padStart(2, '0');
  statusRight.textContent = `${hrs}:${mins}:${secs}`;
}

// ============================================
// Bottom Icon Buttons
// ============================================
document.getElementById('btn-about').addEventListener('click', () => showDialog('about'));
document.getElementById('btn-log').addEventListener('click', () => showDialog('log'));

document.getElementById('btn-settings').addEventListener('click', () => {
  setVerify.checked = state.settings.verify;
  setQuick.checked = state.settings.quickFormat;
  populateToolStatus();
  showDialog('settings');
});

btnLogClear.addEventListener('click', () => {
  state.logEntries = [];
  logTextarea.value = '';
});

btnLogSave.addEventListener('click', async () => {
  const result = await window.rufus.saveLog(state.logEntries.join('\n') + '\n');
  if (result && result.success) {
    log(`Log saved to ${result.path}`);
  } else if (result && !result.cancelled) {
    log(`Could not save log: ${result.error}`);
  }
  logTextarea.value = state.logEntries.join('\n');
});

// ============================================
// Settings dialog
// ============================================
async function populateToolStatus() {
  settingsTools.textContent = 'Checking installed tools...';
  let tools;
  try {
    tools = await window.rufus.checkTools();
  } catch (err) {
    settingsTools.textContent = `Could not check tools: ${err.message}`;
    return;
  }
  state.tools = tools;
  const missing = new Set([
    ...((tools && tools.missing) || []),
    ...((tools && tools.windowsToGo && tools.windowsToGo.missing) || [])
  ]);
  const names = [
    'pkexec', 'parted', 'partprobe', 'mkfs.vfat', 'mkfs.ntfs', 'mkfs.exfat',
    'mkfs.ext4', 'mkfs.ext2', 'badblocks', 'cmp', 'wimlib-imagex', 'hivexsh'
  ];
  settingsTools.innerHTML = '';
  names.forEach((name) => {
    const row = document.createElement('div');
    const present = !missing.has(name);
    row.className = `tool-row ${present ? 'ok' : 'missing'}`;
    row.textContent = `${present ? '✓' : '✗'} ${name}${present ? '' : ' — missing'}`;
    settingsTools.appendChild(row);
  });
}

setVerify.addEventListener('change', () => {
  state.settings.verify = setVerify.checked;
  chkVerify.checked = setVerify.checked;
  saveSettings();
});

setQuick.addEventListener('change', () => {
  state.settings.quickFormat = setQuick.checked;
  chkQuickFormat.checked = setQuick.checked;
  saveSettings();
});

btnSettingsOk.addEventListener('click', () => hideAllDialogs());

// ============================================
// Update check (GitHub Releases)
// ============================================
document.getElementById('btn-update').addEventListener('click', async () => {
  updateTitle.textContent = 'Check for updates';
  updateText.textContent = 'Checking GitHub Releases...';
  btnUpdateOpen.style.display = 'none';
  updateUrl = '';
  showDialog('update');
  log('Checking GitHub Releases for updates...');

  const result = await window.rufus.checkUpdates();
  if (!result || !result.success) {
    const message = (result && result.error) || 'Unknown error';
    updateTitle.textContent = 'Update check failed';
    updateText.textContent = `Could not check for updates: ${message}`;
    log(`Update check failed: ${message}`);
    return;
  }

  if (result.updateAvailable) {
    updateTitle.textContent = `Update available: v${result.latest}`;
    updateText.textContent = `You have v${result.current}. Version v${result.latest} is available on GitHub Releases.`;
    updateUrl = result.url;
    btnUpdateOpen.style.display = '';
    log(`Update available: v${result.latest} (current v${result.current})`);
  } else {
    updateTitle.textContent = 'You are up to date';
    updateText.textContent = `Rufus Linux v${result.current} is the latest release (GitHub: v${result.latest}).`;
    log(`No update available (current v${result.current}, latest v${result.latest})`);
  }
});

btnUpdateOpen.addEventListener('click', async () => {
  if (!updateUrl) return;
  const res = await window.rufus.openExternal(updateUrl);
  if (!res || !res.success) {
    log(`Could not open browser: ${res && res.error ? res.error : 'unknown error'}`);
  }
});

btnUpdateClose.addEventListener('click', () => hideAllDialogs());

// ============================================
// Hash Dialog
// ============================================
async function openHashDialog() {
  if (!state.selectedIso) return;
  showDialog('hash');
  hashDialogTitle.textContent = state.selectedIso.name;
  [hashMd5, hashSha1, hashSha256, hashSha512].forEach((el) => {
    el.value = 'Computing...';
  });
  hashStatus.textContent = 'Computing checksums (0%)...';

  const hashes = await window.rufus.calculateHashes(state.selectedIso.path);
  if (hashes && !hashes.error) {
    hashMd5.value = hashes.md5;
    hashSha1.value = hashes.sha1;
    hashSha256.value = hashes.sha256;
    hashSha512.value = hashes.sha512;
    hashStatus.textContent = `Done — ${formatBytes(state.selectedIso.size)} hashed.`;
  } else {
    const message = (hashes && hashes.error) || 'Could not compute checksums.';
    [hashMd5, hashSha1, hashSha256, hashSha512].forEach((el) => {
      el.value = 'Error';
    });
    hashStatus.textContent = message;
  }
}

isoCheck.addEventListener('click', openHashDialog);
btnHashOk.addEventListener('click', () => hideAllDialogs());

window.rufus.onHashProgress((progress) => {
  if (dialogHash.style.display !== 'none' && progress) {
    hashStatus.textContent = `Computing checksums (${progress.percent}%)...`;
  }
});

// ============================================
// Download ISO Dialog
// ============================================
function updateDownloadNote() {
  const info = DL_DISTROS[dlDistro.value] || DL_DISTROS.ubuntu;
  dlNote.textContent = info.note;
}

dlDistro.addEventListener('change', updateDownloadNote);

btnDlDownload.addEventListener('click', async () => {
  const info = DL_DISTROS[dlDistro.value] || DL_DISTROS.ubuntu;
  const res = await window.rufus.openExternal(info.url);
  if (res && res.success) {
    log(`Opened download page for ${info.name}: ${info.url}`);
  } else {
    log(`Could not open browser: ${res && res.error ? res.error : 'unknown error'}`);
  }
  hideAllDialogs();
});

btnDlBack.addEventListener('click', () => hideAllDialogs());

// ============================================
// Dialog Helpers
// ============================================
function showDialog(name) {
  dialogOverlay.style.display = 'flex';
  hideAllDialogWindows();
  const target = DIALOGS[name];
  if (target) target.style.display = '';
  if (name === 'download') updateDownloadNote();
  if (name === 'log') logTextarea.value = state.logEntries.join('\n');
}

function hideAllDialogs() {
  dialogOverlay.style.display = 'none';
  hideAllDialogWindows();
}

function hideAllDialogWindows() {
  Object.values(DIALOGS).forEach((el) => {
    if (el) el.style.display = 'none';
  });
}

document.querySelectorAll('.dialog-close-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    hideAllDialogs();
    state.flow = null;
  });
});

document.querySelectorAll('.dialog-btn[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => hideAllDialogs());
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && dialogOverlay.style.display !== 'none') {
    hideAllDialogs();
    state.flow = null;
  } else if ((e.altKey || e.ctrlKey) && e.key && e.key.toLowerCase() === 'h') {
    if (state.selectedIso) {
      e.preventDefault();
      openHashDialog();
    }
  }
});

// ============================================
// Initialize
// ============================================
async function init() {
  loadSettings();
  applySettingsToUi();

  try {
    const version = await window.rufus.getVersion();
    if (version) {
      appVersion = version;
      titlebarText.textContent = `Rufus ${version}`;
      document.title = `Rufus ${version}`;
      aboutVersion.textContent = version;
    }
  } catch (e) {
    // keep the version compiled into the HTML
  }

  log(`Rufus ${appVersion} (Linux Replica)`);
  log('Application started');

  // Report missing helper programs up front, so the log explains an operation
  // that cannot work instead of failing with a cryptic error.
  window.rufus.checkTools().then((tools) => {
    if (!tools) return;
    if (tools.missing && tools.missing.length) {
      log(`WARNING: missing tools: ${tools.missing.join(', ')} (see Settings for the full list)`);
    }
    if (tools.windowsToGo && tools.windowsToGo.missing && tools.windowsToGo.missing.length) {
      log(`Windows To Go needs: ${tools.windowsToGo.missing.join(', ')} (Arch: pacman -S wimlib hivex)`);
    }
  }).catch(() => {});

  elapsedSeconds = 0;
  updateTimerDisplay();
  applyAutoLabel();
  refreshUi();
  updateSummaryStatus();
}

init();
