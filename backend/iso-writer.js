'use strict';

/**
 * Write an ISO image to a USB device.
 *
 * The whole pipeline (unmount -> optional bad-block check -> partition label ->
 * dd -> optional read-back verification -> sync) runs inside a single `pkexec`
 * transaction, so the polkit agent asks for the password exactly once per
 * flash instead of once per command.
 */

const fs = require('fs');

const { shellQuote, assertWritableDevice, deviceSizeBytes, formatBytes } = require('./shell');
const { runPrivileged, cancelPrivileged } = require('./privilege');

/**
 * Build the privileged script for a plain ISO write.
 * Kept pure and exported so it can be unit tested without root.
 */
function buildWriteScript({
  isoPath,
  devicePath,
  partitionScheme,
  verify = true,
  badblocks = false,
  badblockPasses = 1
}) {
  const label = partitionScheme === 'GPT' ? 'gpt' : 'msdos';
  const schemeName = String(partitionScheme || '').replace(/[^A-Za-z0-9 ]/g, '').trim() || 'MBR';
  const passes = Math.min(4, Math.max(1, parseInt(badblockPasses, 10) || 1));

  const tools = ['dd', 'parted', 'lsblk', 'stat', 'sync', 'blockdev', 'mount', 'umount', 'wipefs'];
  if (verify) tools.push('cmp');
  if (badblocks) tools.push('badblocks');

  // The bad-block test overwrites the whole drive, so it runs before anything
  // is written. The drive is wiped afterwards anyway.
  const badblockStep = badblocks ? `
emit '{"stage":"badblocks","message":"Checking for bad blocks...","percent":1}'
cancelled && exit 130
run_with_percent "$RUFUS_TMP/badblocks.log" 1 3 \\
  badblocks -w -s -p ${passes} "$DEVICE"
code=$?
[ "$code" -eq 0 ] || fail "Bad block check failed (badblocks exit code $code). The drive may be faulty."
` : '';

  const verifyStep = verify ? `
emit '{"stage":"verifying","message":"Verifying written data...","percent":95}'
cancelled && exit 130
run_cancellable cmp -n "$ISO_SIZE" "$ISO" "$DEVICE"
code=$?
[ "$code" -eq 0 ] || fail "Verification failed: the data read back from $DEVICE does not match the ISO image."
` : '';

  return `
DEVICE=${shellQuote(devicePath)}
ISO=${shellQuote(isoPath)}

require_tools ${tools.join(' ')}
[ -f "$ISO" ] || fail "ISO file not found: $ISO"
[ -b "$DEVICE" ] || fail "USB device is not present: $DEVICE"

ISO_SIZE=$(stat -c %s "$ISO" 2>/dev/null || echo 0)
[ "$ISO_SIZE" -gt 0 ] || fail "Could not determine the size of $ISO"
DEVICE_SIZE=$(blockdev --getsize64 "$DEVICE" 2>/dev/null || echo 0)
if [ "$DEVICE_SIZE" -gt 0 ] && [ "$ISO_SIZE" -gt "$DEVICE_SIZE" ]; then
  fail "The image ($ISO_SIZE bytes) is larger than the target drive ($DEVICE_SIZE bytes)."
fi

PROGRESS_LOG="$RUFUS_TMP/progress.log"
: > "$PROGRESS_LOG"

cleanup() { unmount_device "$DEVICE"; }
trap cleanup EXIT

emit '{"stage":"unmounting","message":"Unmounting partitions...","percent":0}'
cancelled && exit 130
unmount_device "$DEVICE"
${badblockStep}
if [ -n ${shellQuote(partitionScheme || '')} ]; then
  emit '{"stage":"partitioning","message":"Creating partition table...","percent":4}'
  cancelled && exit 130
  parted -s "$DEVICE" mklabel ${shellQuote(label)} >>"$RUFUS_TMP/output.log" 2>&1 \\
    || fail "Could not create the ${schemeName} partition table on $DEVICE"
fi

emit '{"stage":"writing","message":"Writing ISO image...","percent":5}'
cancelled && exit 130

run_with_progress "$PROGRESS_LOG" "$ISO_SIZE" \\
  dd if="$ISO" of="$DEVICE" bs=4M iflag=fullblock conv=fsync status=progress
code=$?
[ "$code" -eq 0 ] || fail "Writing the image to $DEVICE failed (dd exit code $code)"
${verifyStep}
emit '{"stage":"syncing","message":"Syncing...","percent":99}'
cancelled && exit 130
sync

emit '{"stage":"complete","message":"READY","percent":100}'
exit 0
`;
}

async function writeIso(options, onProgress) {
  const {
    isoPath,
    devicePath,
    partitionScheme,
    verify = true,
    badblocks = false,
    badblockPasses = 1
  } = options || {};

  if (!isoPath || !devicePath) {
    throw new Error('ISO path and device path are required');
  }
  if (!fs.existsSync(isoPath)) {
    throw new Error(`ISO file not found: ${isoPath}`);
  }
  assertWritableDevice(devicePath, 'write to');

  // Refuse an oversized image before asking for a password or touching the
  // drive. The generated script repeats the check for safety.
  const isoSize = fs.statSync(isoPath).size;
  const deviceSize = await deviceSizeBytes(devicePath);
  if (deviceSize > 0 && isoSize > deviceSize) {
    throw new Error(
      `The image (${formatBytes(isoSize)}) is larger than the target drive (${formatBytes(deviceSize)}).`
    );
  }

  return runPrivileged({
    body: buildWriteScript({
      isoPath,
      devicePath,
      partitionScheme,
      verify: verify !== false,
      badblocks: badblocks === true,
      badblockPasses
    }),
    onProgress
  });
}

/**
 * Cancel the running write. The privileged script owns the root processes, so
 * we ask it to stop through the shared cancel flag.
 */
function cancelWrite() {
  return cancelPrivileged();
}

module.exports = { writeIso, cancelWrite, buildWriteScript };
