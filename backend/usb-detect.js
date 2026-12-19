'use strict';

const { exec } = require('child_process');

/**
 * List all removable USB drives using lsblk.
 *
 * Drives with tran=usb are included even when the kernel does not flag them
 * as removable (USB hard disks often report rm=0). The renderer uses `isHdd`
 * to apply the "List USB Hard Drives" option.
 */
function listUsbDrives() {
  return new Promise((resolve) => {
    exec('lsblk -o NAME,RM,TRAN,TYPE,SIZE,LABEL,MOUNTPOINT,FSTYPE,MODEL,VENDOR,HOTPLUG,ROTA -J -b', (err, stdout) => {
      if (err) {
        // If lsblk fails, return empty
        resolve([]);
        return;
      }
      try {
        const data = JSON.parse(stdout);
        const devices = data.blockdevices || [];

        const isTrue = (value) => value === true || value === '1' || value === 1;

        const usbDrives = devices.filter((d) => {
          const isRemovable = isTrue(d.rm);
          const isUsb = d.tran === 'usb';
          const isDisk = d.type === 'disk';
          const isHotplug = isTrue(d.hotplug);
          return isDisk && (isUsb || (isRemovable && isHotplug));
        });

        const result = usbDrives.map((drive) => {
          const sizeBytes = parseInt(drive.size, 10) || 0;
          const sizeGB = (sizeBytes / (1024 * 1024 * 1024)).toFixed(1);
          const label = drive.label || '';
          const model = (drive.model || '').trim();
          const vendor = (drive.vendor || '').trim();
          const devicePath = `/dev/${drive.name}`;

          const partitions = (drive.children || []).map((part) => ({
            name: part.name,
            path: `/dev/${part.name}`,
            size: part.size,
            label: part.label || '',
            mountpoint: part.mountpoint || '',
            fstype: part.fstype || ''
          }));

          // Get the label from the first partition if drive has no label
          const displayLabel = label || (partitions.length > 0 ? partitions[0].label : '') || model || 'NO_LABEL';
          const fstype = (partitions.length > 0 ? partitions[0].fstype : drive.fstype) || '';
          const isHdd = isTrue(drive.rota);

          return {
            name: drive.name,
            path: devicePath,
            sizeBytes,
            sizeGB,
            sizeDisplay: `${sizeGB} GB`,
            label: displayLabel,
            model,
            vendor,
            fstype,
            isHdd,
            partitions,
            displayName: `${displayLabel} (${devicePath}) [${sizeGB} GB]`
          };
        });

        resolve(result);
      } catch (parseErr) {
        resolve([]);
      }
    });
  });
}

module.exports = { listUsbDrives };
