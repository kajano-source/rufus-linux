# rufus-linux

A Linux-native replica of the [Rufus](https://rufus.ie) USB formatting utility, written in Electron.

Write an ISO to a USB drive, format a drive as plain storage, or build real
**Windows To Go** media - without leaving the desktop.

> Not affiliated with Rufus / Akeo Consulting. This is an independent
> reimplementation; Rufus itself is GPL-3.0 and this project is GPL-3.0 as well.

## What it does

| Feature | Status |
| --- | --- |
| Write an ISO image to a USB drive (`dd`) with progress and real cancel | Working |
| Verify written data after flashing (`cmp`) | Working, on by default |
| Bad-block check before erasing (`badblocks -w`, 1-4 passes) | Working, optional |
| Format a USB drive (FAT32, Large FAT32, exFAT, NTFS, ext2, ext4) | Working |
| Partition scheme (MBR/GPT), cluster size and volume label control | Working |
| Hash an ISO (MD5, SHA-1, SHA-256, SHA-512) | Working |
| Removable drive detection via `lsblk`, USB HDD toggle, rescan button | Working |
| **Windows To Go** (Enterprise/Education image + real UEFI boot configuration) | Working, needs `wimlib` and `hivex` |
| Settings dialog, tool status, update check, save log, official ISO links | Working |
| Persistent partition, Save to VHD, FreeDOS, BIOS boot for Windows To Go | Not implemented |

## What's new in 3.22.0

* **Flashing reliability fixes**: the privileged-script helper had a quoting bug
  that made every generated script fail to parse; this is fixed and the helpers
  are now covered by a real execution test.
* **Verify after write** (`cmp`) and an optional **bad-block check**
  (`badblocks -w`, 1-4 passes) for both ISO writing and formatting.
* **Windows To Go** fixes and additions:
  * Correct BCD object types (`0x10100002` for the boot manager, `0x10200003`
    for the OS loader) and correct `hivexsh` subkey lookups.
  * `--preserve-dir-structure` when extracting the boot files, so
    `BCD-Template` and `Windows/Boot/EFI` land in the right place.
  * Correct quoted `parted` syntax for the `EFI system partition` name.
  * Supports `install.wim`, `install.esd` and split `install.swm`.
  * Edition picker (Enterprise / Education) with a size check against the drive.
  * Windows UX options are written into `Windows/Panther/Unattend.xml`.
* **New in the UI**: cluster size and volume label handling per filesystem,
  real SHA-512 and hash progress, GitHub update check, Settings dialog with
  tool status, Save Log, Rescan, official download links, keyboard shortcuts,
  and a real cancel flow.

## Windows To Go

Selecting **Image option -> Windows To Go** does not copy the ISO. Rufus
creates portable Windows media like this:

1. The ISO is mounted read-only. `sources/install.wim`, `sources/install.esd`
   or a split `sources/install.swm` is inspected with `wimlib-imagex info`.
2. You pick the **Enterprise** or **Education** image - the editions Microsoft
   permits to run from removable media. The expanded size (plus the EFI
   partition and a small spare margin) is checked against the drive.
3. The stick is repartitioned as GPT: a 260 MiB FAT32 EFI system partition plus
   one NTFS partition labelled `WINDOWS TO GO`.
4. The image is applied directly onto the NTFS volume with `wimlib-imagex`.
5. The EFI partition is built from the image's own Microsoft-signed
   `bootmgfw.efi` (plus a removable-media `EFI/BOOT/BOOTX64.EFI` fallback). A
   BCD is generated with `hivexsh` from the `BCD-Template` shipped inside the
   image. The store boots `\WINDOWS\system32\winload.efi` from the NTFS
   partition and disables the Windows Recovery Environment.
6. `Windows/Panther/Unattend.xml` is written with the selected Windows UX
   options: skip TPM/Secure Boot/RAM checks, skip the online account screen,
   and disable data collection.
7. The media is only erased after steps 1-2 succeed. If the image is not
   usable, the drive is left untouched.

Windows To Go is **UEFI only** (no legacy BIOS/CSM). Secure Boot must accept the
signed Microsoft boot manager (it normally does).

Extra packages needed for this feature only:

```sh
sudo pacman -S wimlib hivex     # Arch
sudo apt install wimtools hivex  # Debian/Ubuntu
```

## Privileges

Writing to a block device needs root. Rufus runs **one `pkexec` transaction per
operation**: the whole pipeline (unmount, wipe, partition, format, copy, boot
configuration) happens inside a single generated script, so the polkit agent
asks for your password **once**, not once per command. Polkit caches the
authorisation for a few minutes, so consecutive operations normally do not prompt
at all.

Cancellation is cooperative: the privileged script owns the `dd`/`wimlib`
processes and polls a flag file that the unprivileged renderer writes, so
`CANCEL` really stops the transfer instead of orphaning it.

## Installing

### Arch (AUR)

```sh
git clone https://aur.archlinux.org/rufus-linux.git
cd rufus-linux && makepkg -si
```

Or with the prebuilt AppImage (`rufus-linux-bin`).

### From source

```sh
git clone https://github.com/kajano-source/rufus-linux
cd rufus-linux
npm install
npm start          # run
npm run dist       # build an AppImage into dist/
npm test           # wiring check + unit/integration tests
```

## Runtime requirements

`polkit` (`pkexec`), `util-linux`, `parted`, `dosfstools`, `ntfs-3g`,
`exfatprogs`, `e2fsprogs` (`mkfs.ext4`, `badblocks`), `diffutils` (`cmp`),
and - for Windows To Go - `wimlib` and `hivex`.
The Settings dialog shows which tools are installed, and every operation checks
for its tools before it asks for a password.

## Safety

* Only whole removable disk nodes (`/dev/sdX`, `/dev/mmcblkX`, `/dev/nvmeXnY`)
  are accepted as targets; partition nodes are rejected.
* Every operation unmounts the target first and restores nothing afterwards.
* Nothing is erased until the ISO size or the Windows image has been validated.
* All values that reach the privileged script are single-quoted, so filenames
  and labels cannot break out of the generated shell.
* After flashing, the written bytes are read back and compared with the ISO.

## Development

```
backend/
  shell.js          shell quoting, tool discovery, device guards
  privilege.js      single-elevation runner (one pkexec per operation)
  iso-writer.js     ISO -> USB pipeline (verify, bad blocks)
  formatter.js      format a drive as a single filesystem
  hash-calc.js      one-pass MD5 / SHA-1 / SHA-256 / SHA-512
  windows-to-go.js  Windows To Go pipeline
  wtg-bcd.js        BCD generation (pure, unit tested)
  usb-detect.js     lsblk based drive enumeration
main.js             Electron main process and IPC handlers
preload.js          contextBridge API exposed to the renderer
src/                renderer (HTML/CSS/JS)
test/               wiring check + node:test suite; no root or USB drive required
```

`npm test` first runs `test/wiring.check.js` (every DOM id exists and is
unique, every `window.rufus.*` call is exposed by the preload script, every IPC
channel has a handler), then the `node:test` suite: shell quoting, device
guards, every generated script (`bash -n` including the runtime helpers), a
fake-`pkexec` run that checks progress JSON, error and cancel handling, the
formatter commands, the BCD device records and object types against real
`hivexsh` output, the Windows image parsing/edition selection, the WTG answer
file, and the hash calculations.

Real USB writes and booting Windows To Go on physical hardware cannot be
automated in CI; the generated scripts are tested with shims, and the BCD,
WIM and filesystem steps were checked against the real `hivexsh`,
`wimlib-imagex` and `mkfs.*` tools.

## License

GPL-3.0
