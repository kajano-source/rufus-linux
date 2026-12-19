'use strict';

/**
 * Windows To Go creation.
 *
 * This module implements the real thing, the way Rufus does it on Linux:
 *
 *   1. mount the ISO read-only and inspect sources/install.wim (or install.esd
 *      or a split install.swm)
 *   2. pick a Windows Enterprise/Education image - the editions Microsoft
 *      allows to run from removable media - and check it fits on the stick
 *   3. partition the stick as GPT: a 260 MiB FAT32 EFI system partition plus one
 *      NTFS partition labelled "WINDOWS TO GO"
 *   4. apply the selected WIM image straight onto the NTFS volume
 *   5. build the EFI system partition from the image's own Microsoft-signed boot
 *      manager, plus a BCD generated from the image's BCD-Template that boots
 *      \WINDOWS\system32\winload.efi from it
 *   6. drop in an Unattend.xml answer file so the first boot skips the online
 *      account screen and applies the selected Windows UX options
 *
 * The whole pipeline runs inside one pkexec transaction, so it costs one
 * password entry and produces no output at all when the media turns out to be
 * unusable.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { shellQuote, assertWritableDevice, which, formatBytes } = require('./shell');
const { runPrivileged } = require('./privilege');
const bcd = require('./wtg-bcd');

const ESP_SIZE_MIB = 260;
const SPARE_BYTES = 128 * 1024 * 1024;
const OVERHEAD_BYTES = ESP_SIZE_MIB * 1024 * 1024 + SPARE_BYTES;
const SUPPORTED_EDITIONS = /(enterprise|education)/i;
const REQUIRED_TOOLS = [
  'parted', 'lsblk', 'mkfs.vfat', 'mkfs.ntfs', 'mount', 'umount', 'udevadm',
  'wipefs', 'wimlib-imagex', 'hivexsh'
];

/**
 * Build the Windows To Go answer file.
 *
 * - windowsPE: registry bypasses so Windows Setup accepts hardware that does
 *   not meet the Windows 11 requirements (TPM, Secure Boot, RAM, CPU, storage)
 * - specialize: turns off the "Microsoft account required" OOBE path and
 *   telemetry collection in the installed system
 * - oobeSystem: skips the privacy/EULA questions and the online account UI
 */
function buildUnattendXml({
  removeRequirements = true,
  removeMsAccount = true,
  disableDataCollection = true
} = {}) {
  const blocks = [];
  const ARCH = 'processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS"';

  const command = (order, commandLine) => `        <RunSynchronousCommand wcm:action="add">
          <Order>${order}</Order>
          <Path>${commandLine}</Path>
        </RunSynchronousCommand>`;

  if (removeRequirements) {
    const commands = [
      'reg add HKLM\\SYSTEM\\Setup\\LabConfig /v BypassTPMCheck /t REG_DWORD /d 1 /f',
      'reg add HKLM\\SYSTEM\\Setup\\LabConfig /v BypassSecureBootCheck /t REG_DWORD /d 1 /f',
      'reg add HKLM\\SYSTEM\\Setup\\LabConfig /v BypassRAMCheck /t REG_DWORD /d 1 /f',
      'reg add HKLM\\SYSTEM\\Setup\\LabConfig /v BypassCPUCheck /t REG_DWORD /d 1 /f',
      'reg add HKLM\\SYSTEM\\Setup\\LabConfig /v BypassStorageCheck /t REG_DWORD /d 1 /f'
    ];
    blocks.push(`  <settings pass="windowsPE">
    <component name="Microsoft-Windows-Setup" ${ARCH}>
      <RunSynchronous>
${commands.map((line, index) => command(index + 1, line)).join('\n')}
      </RunSynchronous>
    </component>
  </settings>`);
  }

  if (removeMsAccount || disableDataCollection) {
    const commands = [];
    if (removeMsAccount) {
      commands.push('reg add HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\OOBE /v BypassNRO /t REG_DWORD /d 1 /f');
    }
    if (disableDataCollection) {
      commands.push('reg add HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DataCollection /v AllowTelemetry /t REG_DWORD /d 0 /f');
    }
    blocks.push(`  <settings pass="specialize">
    <component name="Microsoft-Windows-Deployment" ${ARCH}>
      <RunSynchronous>
${commands.map((line, index) => command(index + 1, line)).join('\n')}
      </RunSynchronous>
    </component>
  </settings>`);
  }

  blocks.push(`  <settings pass="oobeSystem">
    <component name="Microsoft-Windows-Shell-Setup" ${ARCH}>
      <OOBE>
        <HideEULAPage>true</HideEULAPage>
        <HideOEMRegistrationScreen>true</HideOEMRegistrationScreen>
        <HideOnlineAccountScreens>${removeMsAccount ? 'true' : 'false'}</HideOnlineAccountScreens>
        <HideWirelessSetupInOOBE>true</HideWirelessSetupInOOBE>
        <NetworkLocation>Work</NetworkLocation>
        <ProtectYourPC>3</ProtectYourPC>
        <SkipMachineOOBE>true</SkipMachineOOBE>
        <SkipUserOOBE>true</SkipUserOOBE>
      </OOBE>
    </component>
  </settings>`);

  return `<?xml version="1.0" encoding="utf-8"?>
<unattend xmlns="urn:schemas-microsoft-com:unattend" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State">
${blocks.join('\n')}
</unattend>
`;
}

/**
 * The minimal answer file: online account screen skipped, no extra passes.
 * Kept as a named export for callers/tests that want the plain variant.
 */
const UNATTEND_XML = buildUnattendXml({
  removeRequirements: false,
  removeMsAccount: true,
  disableDataCollection: false
});

/**
 * Parse `wimlib-imagex info` output into
 * { images: [{ index, name, description, displayName, size, architecture, editionId }],
 *   architecture, wimSize }.
 *
 * Real wimlib output lists the expanded image size as `Total Bytes:` (the
 * top-level `Size:` is the compressed WIM file size). Older/synthetic output
 * with a per-image `Size:` line is accepted as well.
 */
function parseWimInfo(text) {
  const result = { images: [], architecture: '', wimSize: 0 };
  let current = null;
  let inImages = false;

  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (/^Available Images:/i.test(line) || /^Information for Image/i.test(line)) {
      inImages = true;
      current = null;
      continue;
    }
    const indexMatch = line.match(/^Index:\s*(\d+)/);
    if (indexMatch) {
      inImages = true;
      current = {
        index: parseInt(indexMatch[1], 10),
        name: '',
        description: '',
        displayName: '',
        size: 0,
        architecture: '',
        editionId: ''
      };
      result.images.push(current);
      continue;
    }
    const field = line.match(/^(Name|Description|Display Name|Display Description|Total Bytes|Size|Architecture|Edition ID):\s*(.*)$/);
    if (!field) continue;
    const key = field[1];
    const value = field[2].trim();

    if (current) {
      if (key === 'Name') current.name = value;
      else if (key === 'Description') current.description = value;
      else if (key === 'Display Name') current.displayName = value;
      else if (key === 'Total Bytes' || key === 'Size') {
        const bytes = parseInt(value, 10);
        if (Number.isFinite(bytes) && bytes > 0) current.size = bytes;
      } else if (key === 'Architecture') {
        current.architecture = value;
        if (!result.architecture) result.architecture = value;
      } else if (key === 'Edition ID') current.editionId = value;
    } else if (!inImages) {
      if (key === 'Size') result.wimSize = parseInt(value, 10) || 0;
      else if (key === 'Architecture') result.architecture = value;
    }
  }

  for (const image of result.images) {
    if (!image.name) image.name = image.displayName || `Image ${image.index}`;
  }
  return result;
}

/**
 * Choose the image Windows To Go supports, the same way Rufus does: only
 * Enterprise and Education images may boot from removable media.
 */
function selectWindowsToGoImage(images) {
  const supported = (images || []).filter((image) =>
    SUPPORTED_EDITIONS.test(image.name || image.displayName || ''));
  return supported.length ? supported[0] : null;
}

function missingTools() {
  return REQUIRED_TOOLS.filter((tool) => !which(tool));
}

/**
 * The privileged script for the whole Windows To Go build.
 * Pure string generation so it can be unit tested without root.
 */
function buildWtgScript({
  isoPath,
  devicePath,
  volumeLabel = 'WINDOWS TO GO',
  imageIndex,
  locale,
  description
}) {
  const bcdWriter = bcd.buildBcdWriterBash({ locale, description });
  const label = String(volumeLabel || 'WINDOWS TO GO').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 32);

  return `
require_tools ${REQUIRED_TOOLS.join(' ')}
${bcdWriter}

DEVICE=${shellQuote(devicePath)}
ISO=${shellQuote(isoPath)}
IMAGE_INDEX=${shellQuote(String(imageIndex))}
VOLUME_LABEL=${shellQuote(label)}
ISO_MOUNT="$RUFUS_TMP/iso"
ESP_MOUNT="$RUFUS_TMP/esp"
STAGE="$RUFUS_TMP/stage"
BCD_TEMPLATE="$STAGE/Windows/System32/config/BCD-Template"
BCD_OUT="$ESP_MOUNT/EFI/Microsoft/Boot/BCD"
WIM_LOG="$RUFUS_TMP/wim.log"
WIM=""
WIM_REFS=()

[ -f "$ISO" ] || fail "ISO file not found: $ISO"
[ -b "$DEVICE" ] || fail "USB device is not present: $DEVICE"

rm -rf "$STAGE" >/dev/null 2>&1 || true
mkdir -p "$ISO_MOUNT" "$ESP_MOUNT" "$STAGE" || fail "Could not create working directories"

ESP_PART=""
cleanup() {
  unmount_device "$DEVICE"
  umount "$ESP_MOUNT" >/dev/null 2>&1 || true
  umount "$ISO_MOUNT" >/dev/null 2>&1 || true
  rmdir "$ESP_MOUNT" "$ISO_MOUNT" >/dev/null 2>&1 || true
  rm -rf "$STAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# --- inspect the media before anything is erased -----------------------------
emit '{"stage":"inspecting","message":"Reading Windows image...","percent":1}'
cancelled && exit 130

mount -o loop,ro,nosuid,nodev,noexec "$ISO" "$ISO_MOUNT" \\
  || fail "Could not mount the ISO image (is it a valid ISO file?)."

for candidate in install.wim install.esd install.swm; do
  if [ -f "$ISO_MOUNT/sources/$candidate" ]; then
    WIM="$ISO_MOUNT/sources/$candidate"
    break
  fi
done
[ -n "$WIM" ] || fail "This ISO has no sources/install.wim, sources/install.esd or sources/install.swm, so it cannot be turned into Windows To Go media."
case "$WIM" in
  *.swm) WIM_REFS=("--ref=$ISO_MOUNT/sources/install*.swm") ;;
esac

wimlib-imagex info "$WIM" >"$WIM_LOG" 2>&1 \\
  || fail "wimlib could not read $(basename "$WIM") from this ISO."
grep -Eq "^Index:[[:space:]]*$IMAGE_INDEX$" "$WIM_LOG" \\
  || fail "Image $IMAGE_INDEX is not present in this Windows image."
SELECTED_NAME=$(awk -v idx="$IMAGE_INDEX" '
  /^Index:/ { inblock = ($2 == idx); next }
  inblock && /^Name:/ { sub(/^Name:[ \\t]*/, ""); print; exit }
' "$WIM_LOG")
if ! printf '%s' "$SELECTED_NAME" | grep -Eqi 'enterprise|education'; then
  fail "Windows To Go requires a Windows Enterprise or Education image. Image $IMAGE_INDEX is '$SELECTED_NAME'."
fi

# --- partition ---------------------------------------------------------------
emit '{"stage":"unmounting","message":"Unmounting partitions...","percent":4}'
cancelled && exit 130
umount "$ISO_MOUNT" >/dev/null 2>&1 || umount -l "$ISO_MOUNT" >/dev/null 2>&1 || true
unmount_device "$DEVICE"

emit '{"stage":"partitioning","message":"Creating Windows To Go layout...","percent":6}'
cancelled && exit 130
wipefs --all --force "$DEVICE" >>"$RUFUS_TMP/output.log" 2>&1 || true
parted -s "$DEVICE" mklabel gpt >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Could not write a GPT partition table to $DEVICE"
# parted's own parser strips the embedded double quotes, which is the only way
# to pass a partition name that contains spaces to mkpart in one command.
parted -s "$DEVICE" mkpart '"EFI system partition"' fat32 1MiB ${ESP_SIZE_MIB + 1}MiB >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Could not create the EFI system partition."
parted -s "$DEVICE" set 1 esp on >>"$RUFUS_TMP/output.log" 2>&1 || true
parted -s "$DEVICE" mkpart '"Windows"' ntfs ${ESP_SIZE_MIB + 1}MiB 100% >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Could not create the Windows partition."
parted -s "$DEVICE" set 2 msftdata on >>"$RUFUS_TMP/output.log" 2>&1 || true

ESP_PART="$(part_dev "$DEVICE" 1)"
OS_PART="$(part_dev "$DEVICE" 2)"
wait_for_partition "$ESP_PART" "$DEVICE" || fail "The EFI system partition did not appear on $DEVICE."
wait_for_partition "$OS_PART" "$DEVICE" || fail "The Windows partition did not appear on $DEVICE."

DISK_GUID=$(lsblk -n -d -o PTUUID "$DEVICE" | tr -d '[:space:]')
ESP_GUID=$(lsblk -n -o PARTUUID "$ESP_PART" | tr -d '[:space:]')
OS_GUID=$(lsblk -n -o PARTUUID "$OS_PART" | tr -d '[:space:]')
[ -n "$DISK_GUID" ] && [ -n "$ESP_GUID" ] && [ -n "$OS_GUID" ] \\
  || fail "Could not read the GPT identifiers needed for the boot configuration."

# --- format ------------------------------------------------------------------
emit '{"stage":"formatting","message":"Formatting partitions...","percent":8}'
cancelled && exit 130
mkfs.vfat -F 32 -n "RUFUS-ESP" "$ESP_PART" >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Could not create the FAT32 EFI system partition."
mkfs.ntfs -f -L "$VOLUME_LABEL" "$OS_PART" >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Could not create the NTFS Windows partition."

# --- apply the Windows image -------------------------------------------------
emit '{"stage":"applying","message":"Applying Windows image...","percent":10}'
cancelled && exit 130
mount -o loop,ro,nosuid,nodev,noexec "$ISO" "$ISO_MOUNT" 2>>"$RUFUS_TMP/output.log" \\
  || fail "Could not re-mount the ISO image."

run_with_percent "$WIM_LOG" 10 72 \\
  wimlib-imagex apply "$WIM" "$IMAGE_INDEX" "$OS_PART" \\
    --no-acls --no-attributes "\${WIM_REFS[@]}"
code=$?
[ "$code" -eq 0 ] || {
  tail -c 600 "$WIM_LOG" >>"$RUFUS_TMP/output.log" 2>/dev/null || true
  fail "Applying the Windows image to the USB drive failed (wimlib exit code $code)."
}

# --- stage the boot material that ships inside the image ---------------------
emit '{"stage":"applying","message":"Extracting boot files...","percent":84}'
cancelled && exit 130
# --preserve-dir-structure keeps the Windows\\... layout in $STAGE; without it
# wimextract puts a PATH argument directly into the destination directory.
wimlib-imagex extract "$WIM" "$IMAGE_INDEX" \\
  Windows/System32/config/BCD-Template Windows/Boot/EFI \\
  --dest-dir="$STAGE" --no-acls --no-attributes --no-globs --preserve-dir-structure "\${WIM_REFS[@]}" \\
  >>"$RUFUS_TMP/output.log" 2>&1 || true
wimlib-imagex extract "$WIM" "$IMAGE_INDEX" Windows/Boot/Fonts \\
  --dest-dir="$STAGE" --no-acls --no-attributes --no-globs --preserve-dir-structure "\${WIM_REFS[@]}" \\
  >>"$RUFUS_TMP/output.log" 2>&1 || true

[ -f "$BCD_TEMPLATE" ] \\
  || fail "The Windows image does not contain a BCD template (Windows/System32/config/BCD-Template), so its boot configuration cannot be built."
[ -f "$STAGE/Windows/Boot/EFI/bootmgfw.efi" ] \\
  || fail "The Windows image does not contain a signed UEFI boot manager (Windows/Boot/EFI/bootmgfw.efi)."

# --- EFI system partition ----------------------------------------------------
emit '{"stage":"boot-config","message":"Creating boot configuration...","percent":88}'
cancelled && exit 130
mount -t vfat "$ESP_PART" "$ESP_MOUNT" >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Could not mount the EFI system partition."

mkdir -p "$ESP_MOUNT/EFI/Microsoft/Boot" "$ESP_MOUNT/EFI/Boot" \\
  || fail "Could not prepare the EFI system partition layout."

cp -a "$STAGE/Windows/Boot/EFI/." "$ESP_MOUNT/EFI/Microsoft/Boot/" >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Could not copy the boot manager to the EFI system partition."
[ -f "$ESP_MOUNT/EFI/Microsoft/Boot/bootmgfw.efi" ] \\
  || fail "The signed boot manager could not be placed on the EFI system partition."

if [ -d "$STAGE/Windows/Boot/Fonts" ]; then
  mkdir -p "$ESP_MOUNT/EFI/Microsoft/Boot/Fonts"
  cp -a "$STAGE/Windows/Boot/Fonts/." "$ESP_MOUNT/EFI/Microsoft/Boot/Fonts/" 2>/dev/null || true
fi

# Removable-media fallback path for firmware that only reads \\EFI\\BOOT\\BOOTX64.EFI
cp "$ESP_MOUNT/EFI/Microsoft/Boot/bootmgfw.efi" "$ESP_MOUNT/EFI/Boot/bootx64.efi" \\
  || fail "Could not create the EFI fallback boot loader."

emit_bcd_script "$RUFUS_TMP/BCD.hivex" || fail "Could not generate the boot configuration script."
hivexsh -w -f "$RUFUS_TMP/BCD.hivex" "$BCD_TEMPLATE" \\
  >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Building the Windows To Go boot configuration failed. See the log for hivex output."
[ -s "$BCD_OUT" ] || fail "The generated boot configuration is empty."

sync
umount "$ESP_MOUNT" >/dev/null 2>&1 || fail "Could not flush the EFI system partition."

# --- answer file -------------------------------------------------------------
emit '{"stage":"finalizing","message":"Configuring first boot...","percent":94}'
cancelled && exit 130
umount "$ISO_MOUNT" >/dev/null 2>&1 || true
mount -t ntfs "$OS_PART" "$ISO_MOUNT" >>"$RUFUS_TMP/output.log" 2>&1 \\
  || mount -t ntfs3 "$OS_PART" "$ISO_MOUNT" >>"$RUFUS_TMP/output.log" 2>&1 \\
  || mount -t ntfs-3g "$OS_PART" "$ISO_MOUNT" >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Could not mount the Windows partition to finalise the setup."
mkdir -p "$ISO_MOUNT/Windows/Panther" \\
  || fail "Could not create the Windows Panther directory."
printf '%s' "$RUFUS_UNATTEND" > "$ISO_MOUNT/Windows/Panther/Unattend.xml" \\
  || fail "Could not write the Windows To Go answer file."
chmod 644 "$ISO_MOUNT/Windows/Panther/Unattend.xml" 2>/dev/null || true
sync
umount "$ISO_MOUNT" >/dev/null 2>&1 || fail "Could not flush the Windows partition."

sync
emit '{"stage":"complete","message":"READY","percent":100}'
exit 0
`;
}

/**
 * Inspect the ISO and report what would be installed. Needs root (loop mount),
 * so it is a privileged transaction of its own; polkit caches the authorisation
 * so this does not normally cost a second password prompt.
 */
async function inspectWindowsToGo(options) {
  const { isoPath, devicePath } = options || {};
  assertWritableDevice(devicePath, 'write to');
  if (!isoPath || !fs.existsSync(isoPath)) {
    throw new Error('ISO file not found.');
  }

  const missing = missingTools();
  if (missing.length) {
    throw new Error(`Windows To Go needs these tools: ${missing.join(', ')}. Install them and try again.`);
  }

  const mountDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rufus-wtg-inspect-'));
  const script = `
require_tools mount umount lsblk wimlib-imagex
MOUNT_DIR=${shellQuote(mountDir)}
mkdir -p "$MOUNT_DIR"
cleanup() { umount "$MOUNT_DIR" >/dev/null 2>&1 || umount -l "$MOUNT_DIR" >/dev/null 2>&1 || true; }
trap cleanup EXIT
mount -o loop,ro,nosuid,nodev,noexec ${shellQuote(isoPath)} "$MOUNT_DIR" \\
  || fail "Could not mount the ISO image."
WIM=""
for candidate in install.wim install.esd install.swm; do
  if [ -f "$MOUNT_DIR/sources/$candidate" ]; then
    WIM="$MOUNT_DIR/sources/$candidate"
    break
  fi
done
[ -n "$WIM" ] || fail "This ISO has no sources/install.wim, sources/install.esd or sources/install.swm, so it cannot be used for Windows To Go."
wimlib-imagex info "$WIM"
code=$?
exit $code
`;

  let result;
  try {
    result = await runPrivileged({ body: script, onProgress: () => {} });
  } finally {
    try {
      fs.rmdirSync(mountDir);
    } catch (e) {
      // best effort
    }
  }

  const info = parseWimInfo(result.stdout);
  const supported = info.images.filter((entry) => SUPPORTED_EDITIONS.test(entry.name || ''));
  if (!supported.length) {
    const names = info.images.map((entry) => entry.name).filter(Boolean).join(', ') || 'none';
    throw new Error(`Windows To Go requires a Windows Enterprise or Education image. This ISO contains: ${names}.`);
  }

  let image = supported[0];
  const arch = String(image.architecture || info.architecture || '').trim();
  if (arch && !/^(x86_64|amd64|x64)$/i.test(arch)) {
    throw new Error(`This Windows image is built for ${arch}. Windows To Go media created here boots on 64-bit UEFI (x64) computers only.`);
  }

  const targetSizeBytes = options.targetSizeBytes || 0;
  if (targetSizeBytes > 0) {
    const requiredFor = (entry) => entry.size + OVERHEAD_BYTES;
    const fitting = supported.find((entry) => requiredFor(entry) <= targetSizeBytes);
    if (!fitting) {
      const smallest = supported.reduce((best, entry) => (entry.size < best.size ? entry : best), supported[0]);
      throw new Error(`${smallest.name} needs about ${formatBytes(requiredFor(smallest))} of space but the drive only has ${formatBytes(targetSizeBytes)}.`);
    }
    image = fitting;
  }

  return {
    image,
    images: info.images,
    availableImages: supported,
    architecture: arch,
    wimSize: info.wimSize,
    requiredBytes: image.size + OVERHEAD_BYTES,
    overheadBytes: OVERHEAD_BYTES,
    targetSizeBytes
  };
}

/**
 * Create the Windows To Go stick.
 */
async function createWindowsToGo(options, onProgress) {
  const { isoPath, devicePath, image, volumeLabel = 'WINDOWS TO GO', ux } = options || {};

  if (!isoPath || !devicePath) {
    throw new Error('ISO path and device path are required');
  }
  if (!fs.existsSync(isoPath)) {
    throw new Error(`ISO file not found: ${isoPath}`);
  }
  assertWritableDevice(devicePath, 'write to');

  const missing = missingTools();
  if (missing.length) {
    throw new Error(`Windows To Go needs these tools: ${missing.join(', ')}. Install them and try again.`);
  }
  if (!image || !image.index) {
    throw new Error('No Windows To Go image was selected.');
  }

  const unattend = buildUnattendXml({
    removeRequirements: !ux || ux.removeRequirements !== false,
    removeMsAccount: !ux || ux.removeMsAccount !== false,
    disableDataCollection: !ux || ux.disableDataCollection !== false
  });

  const body = buildWtgScript({
    isoPath,
    devicePath,
    volumeLabel,
    imageIndex: image.index,
    locale: options.locale || 'en-US',
    description: image.name || 'Windows To Go'
  });

  await runPrivileged({
    body,
    vars: { RUFUS_UNATTEND: unattend },
    onProgress
  });
}

module.exports = {
  ESP_SIZE_MIB,
  SPARE_BYTES,
  OVERHEAD_BYTES,
  REQUIRED_TOOLS,
  UNATTEND_XML,
  buildUnattendXml,
  parseWimInfo,
  selectWindowsToGoImage,
  buildWtgScript,
  inspectWindowsToGo,
  createWindowsToGo,
  bcd
};
