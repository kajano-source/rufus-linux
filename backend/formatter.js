'use strict';

/**
 * Format a USB drive as a plain (non-bootable) volume.
 *
 * Like the ISO writer, every privileged step runs in one `pkexec`
 * transaction: unmount, wipe, partition, format and label.
 */

const { shellQuote, assertWritableDevice } = require('./shell');
const { runPrivileged } = require('./privilege');

const CLUSTER_SIZES = [4096, 8192, 16384, 32768, 65536];

function normalizeClusterSize(value) {
  const size = parseInt(value, 10);
  return CLUSTER_SIZES.includes(size) ? size : 4096;
}

/**
 * Make a volume label fit the target filesystem. FAT12/16/32 and exFAT allow
 * 11 characters, NTFS 32 and ext2/ext3/ext4 16. Labels that are too long make
 * mkfs abort, so truncate and replace unsupported characters here.
 */
function normalizeLabel(label, fileSystem) {
  const fsName = String(fileSystem || 'FAT32').toUpperCase();
  let value = String(label == null ? '' : label).replace(/[\r\n\t]/g, ' ').trim();
  if (!value) value = 'USB_DRIVE';

  if (fsName.includes('FAT32') || fsName === 'EXFAT') {
    value = value.toUpperCase()
      .replace(/[^A-Z0-9 _.-]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 11)
      .trim();
  } else if (fsName === 'NTFS') {
    value = value.replace(/[^A-Za-z0-9 _.+()-]/g, '_').trim().slice(0, 32).trim();
  } else {
    value = value.replace(/[^A-Za-z0-9 _.-]/g, '_').trim().slice(0, 16).trim();
  }
  return value || 'USB_DRIVE';
}

function toolForFileSystem(fileSystem) {
  switch (String(fileSystem || 'FAT32').toUpperCase()) {
    case 'NTFS': return 'mkfs.ntfs';
    case 'EXFAT': return 'mkfs.exfat';
    case 'EXT4': return 'mkfs.ext4';
    case 'EXT2': return 'mkfs.ext2';
    default: return 'mkfs.vfat';
  }
}

/**
 * Partition type handed to parted so GPT volumes get the right type GUID
 * (Microsoft basic data for FAT32/NTFS/exFAT, Linux data for ext).
 */
function partTypeFor(fileSystem) {
  switch (String(fileSystem || 'FAT32').toUpperCase()) {
    case 'NTFS':
    case 'EXFAT': return 'ntfs';
    case 'EXT4': return 'ext4';
    case 'EXT2': return 'ext2';
    default: return 'fat32';
  }
}

/**
 * Map the UI filesystem selection to a concrete mkfs invocation.
 * Returned as a shell command string so the whole thing can run privileged.
 */
function formatCommandFor(fileSystem, label, partDev, quickFormat, clusterSize) {
  const fsName = String(fileSystem || 'FAT32').toUpperCase();
  const cluster = normalizeClusterSize(clusterSize);
  const name = shellQuote(label);
  const quick = quickFormat !== false;
  const dev = partDev || '$PART_DEV';

  switch (fsName) {
    case 'FAT32':
    case 'FAT32 (DEFAULT)':
    case 'LARGE FAT32': {
      // mkfs.vfat takes the cluster size in sectors (512-byte sectors).
      const sectors = cluster / 512;
      return `mkfs.vfat -F 32 -s ${sectors} -n ${name} ${dev}`;
    }
    case 'NTFS':
      return `mkfs.ntfs ${quick ? '-f ' : ''}-c ${cluster} -L ${name} ${dev}`;
    case 'EXFAT':
      return `mkfs.exfat ${quick ? '' : '-f '}-c ${cluster} -n ${name} ${dev}`;
    case 'EXT4':
      // ext4 block size cannot exceed the kernel page size (4 KiB on x86_64).
      return `mkfs.ext4 -b 4096 -L ${name} ${dev}`;
    case 'EXT2':
      return `mkfs.ext2 -b 4096 -L ${name} ${dev}`;
    default:
      return `mkfs.vfat -F 32 -s 8 -n ${name} ${dev}`;
  }
}

function buildFormatScript({
  devicePath,
  partitionScheme,
  fileSystem,
  volumeLabel,
  quickFormat,
  clusterSize,
  badblocks = false,
  badblockPasses = 1
}) {
  const fsName = String(fileSystem || 'FAT32').toUpperCase();
  const label = normalizeLabel(volumeLabel, fileSystem);
  const ptType = partitionScheme === 'GPT' ? 'gpt' : 'msdos';
  const schemeName = String(partitionScheme || 'MBR').replace(/[^A-Za-z0-9 ]/g, '').trim() || 'MBR';
  const fsLabel = String(fileSystem || 'FAT32').replace(/[^A-Za-z0-9 ()]/g, '').trim() || 'FAT32';
  const partType = partTypeFor(fileSystem);
  const passes = Math.min(4, Math.max(1, parseInt(badblockPasses, 10) || 1));
  const formatCmd = formatCommandFor(fileSystem, label, '$PART_DEV', quickFormat !== false, clusterSize);
  const tools = ['parted', 'lsblk', 'wipefs', 'dd', 'blockdev', 'sync', toolForFileSystem(fileSystem)];
  if (badblocks) tools.push('badblocks');

  const badblockStep = badblocks ? `
emit '{"stage":"badblocks","message":"Checking for bad blocks...","percent":8}'
cancelled && exit 130
run_with_percent "$RUFUS_TMP/badblocks.log" 7 7 \\
  badblocks -w -s -p ${passes} "$DEVICE"
code=$?
[ "$code" -eq 0 ] || fail "Bad block check failed (badblocks exit code $code). The drive may be faulty."
` : '';

  // Windows itself refuses to create FAT32 volumes larger than 32 GiB, so keep
  // plain FAT32 conservative and point at "Large FAT32" for bigger drives.
  const plainFat32 = fsName.includes('FAT32') && !fsName.includes('LARGE');
  const fat32Guard = plainFat32 ? `
PART_BYTES=$(blockdev --getsize64 "$PART_DEV" 2>/dev/null || echo 0)
if [ "$PART_BYTES" -gt 34359738368 ] 2>/dev/null; then
  fail "FAT32 cannot hold more than 32 GB in a single volume. Pick Large FAT32, exFAT, NTFS or ext4 for this drive."
fi` : '';

  return `
DEVICE=${shellQuote(devicePath)}

require_tools ${tools.join(' ')}
[ -b "$DEVICE" ] || fail "USB device is not present: $DEVICE"

cleanup() { unmount_device "$DEVICE"; }
trap cleanup EXIT

emit '{"stage":"unmounting","message":"Unmounting partitions...","percent":5}'
cancelled && exit 130
unmount_device "$DEVICE"
${badblockStep}
emit '{"stage":"wiping","message":"Wiping partition table...","percent":15}'
cancelled && exit 130
wipefs --all --force "$DEVICE" >>"$RUFUS_TMP/output.log" 2>&1 || true
dd if=/dev/zero of="$DEVICE" bs=1M count=8 conv=fsync status=none >>"$RUFUS_TMP/output.log" 2>&1 || true

emit '{"stage":"partitioning","message":"Creating partition table...","percent":30}'
cancelled && exit 130
parted -s "$DEVICE" mklabel ${shellQuote(ptType)} >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Failed to create a ${schemeName} partition table on $DEVICE"
parted -s "$DEVICE" mkpart primary ${shellQuote(partType)} 1MiB 100% >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Failed to create the data partition on $DEVICE"

PART_DEV=$(part_dev "$DEVICE" 1)
wait_for_partition "$PART_DEV" "$DEVICE" || fail "The new partition $PART_DEV did not appear. Try re-plugging the drive."
${fat32Guard}

emit '{"stage":"formatting","message":"Formatting...","percent":70}'
cancelled && exit 130
${formatCmd} >>"$RUFUS_TMP/output.log" 2>&1 \\
  || fail "Failed to format $PART_DEV as ${fsLabel}"

sync
emit '{"stage":"complete","message":"READY","percent":100}'
exit 0
`;
}

async function formatDrive(options, onProgress) {
  const { devicePath } = options || {};
  if (!devicePath) {
    throw new Error('Device path is required');
  }
  assertWritableDevice(devicePath, 'format');

  await runPrivileged({
    body: buildFormatScript(options),
    onProgress
  });
}

module.exports = {
  formatDrive,
  buildFormatScript,
  formatCommandFor,
  normalizeLabel,
  normalizeClusterSize,
  toolForFileSystem,
  partTypeFor
};
