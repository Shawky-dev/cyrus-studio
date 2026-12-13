# Cyrus Studio

Linux configurator for the lighting of Redragon K681 (Cyrus Pro) keyboards, over the 2.4G receiver or the USB cable.

Sets the effect, brightness, speed, color and sleep timer, with a live preview. Over the USB cable it can also light every key in any custom color. Per-key RGB and key remapping are planned.

Protocol from [k681-studio](https://github.com/eslamhawas/k681-studio). Not affiliated with Redragon.

## Setup

On first launch, click **Grant access** in the app: it asks for your password (polkit) and installs a udev rule so your user can reach the keyboard. To do it by hand instead:

```sh
sudo cp 70-cyrus-studio.rules /etc/udev/rules.d/
sudo udevadm control --reload && sudo udevadm trigger
```

Build dependencies (Arch): `rust`, `nodejs`, `npm`, `webkit2gtk-4.1`, `hidapi`'s build needs `systemd-libs` (libudev).

```sh
npm install
npm run tauri dev      # run
cd src-tauri && cargo test
```

Install for your user (shows up in rofi, dmenu-desktop and other app launchers):

```sh
npm run tauri build -- --no-bundle
install -Dm755 src-tauri/target/release/cyrus-studio ~/.local/bin/cyrus-studio
install -Dm644 src-tauri/icons/128x128.png ~/.local/share/icons/hicolor/128x128/apps/cyrus-studio.png
install -Dm644 cyrus-studio.desktop ~/.local/share/applications/cyrus-studio.desktop
```

## Safety

The app only sends config-page read and write commands, never firmware or factory-reset commands. Before each write it saves the current 128-byte page to `~/.local/share/dev.cyrus-studio.app/backups/`. It refuses to change any byte outside the lighting and sleep fields. Custom colors also back up the previous key colors. After writing, it reads the page back to verify.
