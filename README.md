<div align="center">

<img src="app-icon.svg" alt="Cyrus Studio icon" width="112">

# Cyrus Studio

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Platform: Linux](https://img.shields.io/badge/platform-Linux-informational)
![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-24c8db)

Lighting configurator for Redragon K681 (Cyrus Pro) keyboards on Linux.

[Features](#features) • [Install](#install) • [Usage](#usage) • [How it works](#how-it-works) • [Development](#development)

<img src="docs/screenshot.png" alt="Cyrus Studio showing a rainbow effect on the keyboard preview" width="720">

</div>

The vendor software for the K681 only runs on Windows. Cyrus Studio is a small native app that talks to the keyboard directly over the 2.4G receiver or the USB cable, so you can change its lighting from Linux.

## Features

- **18 lighting effects**, plus off, with brightness and speed for each
- **7 preset colors or random** for effects that take a color
- **Custom color:** light every key in any RGB color (USB cable only)
- **Sleep timer** from 1 to 20 minutes
- **Live preview** of the current effect on a drawing of the K681 layout, tinted with your lighting color
- **Safe writes:** every change is backed up, checked, and read back from the keyboard
- **One-click permissions:** installs the udev rule for you through polkit

### Supported hardware

| Connection | USB ID | Status |
|---|---|---|
| 2.4G receiver | `3554:FA09` | Tested on a K681CGC-RGB-PRO |
| USB cable | `258A:010C` | Implemented, not yet tested |

Bluetooth isn't supported. Other keyboards using the same "BYCOMBO" firmware family may work, but only the K681 is known to.

## Install

You need Rust, Node.js and WebKitGTK. On Arch Linux:

```sh
sudo pacman -S --needed base-devel rust nodejs npm webkit2gtk-4.1
```

Then build and install it for your user:

```sh
git clone https://github.com/Shawky-dev/cyrus-studio.git
cd cyrus-studio
npm install
npm run tauri build -- --no-bundle

install -Dm755 src-tauri/target/release/cyrus-studio ~/.local/bin/cyrus-studio
install -Dm644 app-icon.svg ~/.local/share/icons/hicolor/scalable/apps/cyrus-studio.svg
install -Dm644 cyrus-studio.desktop ~/.local/share/applications/cyrus-studio.desktop
```

Cyrus Studio now shows up in your app launcher (rofi, GNOME, KDE and others).

## Usage

On first launch, Cyrus Studio asks for access to the keyboard. Click **Grant access** and enter your password. This installs a udev rule that lets your user (not just root) talk to the keyboard. You only do this once.

> [!TIP]
> No polkit agent running, as on a bare i3 setup? Install the rule by hand:
>
> ```sh
> sudo cp 70-cyrus-studio.rules /etc/udev/rules.d/
> sudo udevadm control --reload && sudo udevadm trigger
> ```

Then pick an effect, brightness, speed, color and sleep time. Each change is saved to the keyboard right away, so it keeps your settings on other computers too.

> [!NOTE]
> - Over 2.4G, a change takes 1 to 5 seconds to save. The radio link is slow and drops packets, so the app resends until the keyboard confirms the change.
> - When the keyboard is asleep it doesn't answer at all. Press any key on it, then click **Try again**.

> [!IMPORTANT]
> Custom colors need the USB cable. Over 2.4G the firmware only accepts the 7 preset colors.

## How it works

The app is a [Tauri](https://tauri.app) window with a React interface and a small Rust backend. The backend finds the keyboard's vendor HID interface and reads or writes its 128-byte config page, which holds the effect, the per-effect brightness, speed and color, and the sleep timer.

| Path | What it does |
|---|---|
| `src-tauri/src/k681.rs` | Device discovery, 2.4G and wired framing, verified writes, write guard |
| `src-tauri/src/lib.rs` | Tauri commands, backups, udev rule install |
| `src/App.tsx` | Config page decoding and the controls |
| `src/Keyboard.tsx` | Animated keyboard preview |

Before every write, the app saves the current page to `~/.local/share/dev.cyrus-studio.app/backups/`. It only sends config-page and per-key color commands, never firmware updates or factory resets. A guard in the backend rejects any change outside the lighting and sleep fields, and the change only counts once the keyboard reads it back.

> [!WARNING]
> This is unofficial software built from a reverse-engineered protocol. It has only been tested on one keyboard, so use it at your own risk.

## Development

```sh
npm install
npm run tauri dev                      # run with hot reload
cd src-tauri && cargo test             # protocol and guard tests
cargo test -- --ignored --nocapture    # round trip on a real keyboard
```

The hardware test changes the current effect's brightness five times and restores it each time. Run it with the keyboard awake.

To change the app icon, edit `app-icon.svg` and run `npx tauri icon app-icon.svg`.

### Roadmap

- Per-key colors on a clickable keyboard (cable)
- Key remapping and macros (cable)

## Credits

The K681 protocol, key layout and effect list come from [k681-studio](https://github.com/eslamhawas/k681-studio) by its contributors (MIT). See [NOTICE.md](NOTICE.md).

Redragon and Cyrus are trademarks of their owners. This project isn't affiliated with or endorsed by Redragon.
