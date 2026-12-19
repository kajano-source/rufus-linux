'use strict';

const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const https = require('https');
const fs = require('fs');

const { listUsbDrives } = require('./backend/usb-detect');
const { writeIso, cancelWrite } = require('./backend/iso-writer');
const { formatDrive } = require('./backend/formatter');
const { calculateHashes } = require('./backend/hash-calc');
const { checkTools, deviceSizeBytes, assertWritableDevice } = require('./backend/shell');
const wtg = require('./backend/windows-to-go');

const RELEASES_REPO = 'kajano-source/rufus-linux';
const ALLOWED_EXTERNAL_HOSTS = new Set([
  'github.com',
  'www.microsoft.com',
  'ubuntu.com',
  'www.debian.org',
  'fedoraproject.org',
  'linuxmint.com'
]);

let mainWindow;
let pollInterval;

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 780,
    minWidth: 480,
    minHeight: 760,
    resizable: true,
    frame: false,
    icon: path.join(__dirname, 'src', 'icons', 'rufus.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    backgroundColor: '#f0f0f0'
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // Start USB polling
  pollInterval = setInterval(async () => {
    try {
      const drives = await listUsbDrives();
      send('usb-drives-updated', drives);
    } catch (err) {
      console.error('USB poll error:', err);
    }
  }, 2000);

  // Initial scan
  setTimeout(async () => {
    try {
      const drives = await listUsbDrives();
      send('usb-drives-updated', drives);
    } catch (err) {
      console.error('Initial USB scan error:', err);
    }
  }, 300);

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
});

app.on('window-all-closed', () => {
  if (pollInterval) clearInterval(pollInterval);
  app.quit();
});

/**
 * A privileged operation may only target a device that lsblk reported as a
 * removable USB drive a moment ago. This is a second guard on top of the
 * device-node pattern check in backend/shell.js.
 */
async function assertRemovableDrive(devicePath) {
  assertWritableDevice(devicePath, 'write to');
  const drives = await listUsbDrives();
  if (!drives.some((drive) => drive.path === devicePath)) {
    throw new Error(
      `The selected device (${devicePath}) is not a detected removable USB drive. Re-plug it and press the rescan button.`
    );
  }
}

function parseVersion(value) {
  return String(value || '')
    .replace(/^v/i, '')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((part) => parseInt(part, 10) || 0);
}

function isNewerVersion(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  for (let i = 0; i < 3; i++) {
    const left = a[i] || 0;
    const right = b[i] || 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return false;
}

// ---------------------------------------------------------------- IPC: window

ipcMain.on('window-minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.on('window-close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('get-app-version', () => app.getVersion());

// ---------------------------------------------------------------- IPC: devices

ipcMain.handle('list-devices', async () => {
  try {
    return await listUsbDrives();
  } catch (err) {
    console.error('list-devices error:', err);
    return [];
  }
});

// ---------------------------------------------------------------- IPC: ISO

ipcMain.handle('select-iso', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Open ISO Image',
    filters: [
      { name: 'ISO Images', extensions: ['iso', 'img'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const filePath = result.filePaths[0];
  const stats = fs.statSync(filePath);
  return {
    path: filePath,
    name: path.basename(filePath),
    size: stats.size
  };
});

ipcMain.handle('get-iso-info', async (event, filePath) => {
  try {
    const stats = fs.statSync(filePath);
    const name = path.basename(filePath);
    const base = name.replace(/\.[^.]+$/, '');
    const lower = base.toLowerCase();

    // Filename based heuristic. It only decides which options the UI offers;
    // the backends still validate the real content before writing.
    const isWindows = /(^|[^a-z])(win|windows|win7|win8|win8\.1|win10|win11|winpe|win2k|winserver|wintogo)([^a-z0-9]|$)/i.test(lower) ||
      /windows|win11|win10|win7|win8/.test(lower);
    const isLinux = /ubuntu|kubuntu|xubuntu|lubuntu|debian|fedora|linux|mint|arch|manjaro|endeavour|opensuse|suse|centos|rocky|alma|kali|pop!?_?os|elementary|zorin|tails|proxmox|void|nixos|gentoo|slackware|raspbian|parrot/i.test(lower);

    const label = base
      .replace(/[-_]+/g, ' ')
      .replace(/[^A-Za-z0-9 ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 32) || 'ISO';

    return {
      path: filePath,
      name,
      size: stats.size,
      isWindows,
      isLinux,
      label
    };
  } catch (err) {
    return null;
  }
});

// ---------------------------------------------------------------- IPC: flash

ipcMain.handle('start-flash', async (event, options) => {
  // options: { isoPath, devicePath, bootSelection, imageOption, partitionScheme,
  //            fileSystem, volumeLabel, clusterSize, quickFormat, verify,
  //            badblocks, badblockPasses, wtgImage, wtgUx, wtgLocale }
  const progress = (payload) => send('flash-progress', payload);

  try {
    await assertRemovableDrive(options.devicePath);

    if (options.imageOption === 'windows-to-go') {
      // Real Windows To Go: apply the Enterprise/Education image and build a
      // boot configuration that boots winload from the USB stick.
      await wtg.createWindowsToGo({
        isoPath: options.isoPath,
        devicePath: options.devicePath,
        image: options.wtgImage,
        volumeLabel: 'WINDOWS TO GO',
        locale: options.wtgLocale || 'en-US',
        ux: options.wtgUx || {}
      }, progress);
    } else if (options.bootSelection === 'non-bootable') {
      await formatDrive(options, progress);
    } else {
      await writeIso(options, progress);
    }
    return { success: true };
  } catch (err) {
    console.error('start-flash error:', err);
    const message = err && err.message ? err.message : String(err);
    return { success: false, cancelled: /cancelled/i.test(message), error: message };
  }
});

ipcMain.handle('cancel-flash', async () => {
  try {
    cancelWrite();
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ---------------------------------------------------------------- IPC: tools

ipcMain.handle('check-tools', async () => {
  const base = checkTools();
  const windowsToGo = checkTools(wtg.REQUIRED_TOOLS);
  return {
    missing: base.missing,
    found: base.found,
    windowsToGo: { missing: windowsToGo.missing }
  };
});

// ---------------------------------------------------------------- IPC: WTG

ipcMain.handle('inspect-windows-to-go', async (event, { isoPath, devicePath }) => {
  try {
    await assertRemovableDrive(devicePath);
    const targetSizeBytes = await deviceSizeBytes(devicePath);
    const plan = await wtg.inspectWindowsToGo({ isoPath, devicePath, targetSizeBytes });
    return { success: true, ...plan, targetSizeBytes };
  } catch (err) {
    console.error('inspect-windows-to-go error:', err);
    return { success: false, error: err && err.message ? err.message : String(err) };
  }
});

// ---------------------------------------------------------------- IPC: hashes

ipcMain.handle('calculate-hashes', async (event, filePath) => {
  try {
    return await calculateHashes(filePath, (progress) => {
      send('hash-progress', progress);
    });
  } catch (err) {
    return { error: err.message };
  }
});

// ---------------------------------------------------------------- IPC: extras

ipcMain.handle('open-external', async (event, url) => {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'https:' || !ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)) {
      throw new Error('This link is not on the allow list.');
    }
    await shell.openExternal(parsed.toString());
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('check-updates', async () => {
  const current = app.getVersion();
  return new Promise((resolve) => {
    const req = https.get(
      `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`,
      {
        headers: {
          'User-Agent': `rufus-linux/${current}`,
          Accept: 'application/vnd.github+json'
        },
        timeout: 8000
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 1024 * 1024) req.destroy();
        });
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) {
              throw new Error(`GitHub returned HTTP ${res.statusCode}`);
            }
            const release = JSON.parse(body);
            const latest = String(release.tag_name || '').replace(/^v/i, '');
            resolve({
              success: true,
              current,
              latest,
              updateAvailable: isNewerVersion(latest, current),
              url: release.html_url,
              name: release.name || release.tag_name || '',
              notes: release.body || ''
            });
          } catch (err) {
            resolve({ success: false, error: err.message });
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('The update check timed out.'));
    });
    req.on('error', (err) => {
      resolve({ success: false, error: err.message });
    });
  });
});

ipcMain.handle('save-log', async (event, content) => {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Log',
    defaultPath: `rufus-linux-log-${stamp}.txt`,
    filters: [
      { name: 'Text Files', extensions: ['txt', 'log'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (result.canceled || !result.filePath) return { success: false, cancelled: true };
  try {
    fs.writeFileSync(result.filePath, String(content || ''), 'utf8');
    return { success: true, path: result.filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});
