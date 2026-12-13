mod k681;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

// One HID conversation at a time; async commands otherwise run in parallel.
static IO: Mutex<()> = Mutex::new(());

#[derive(serde::Serialize)]
struct Status {
    page: Vec<u8>,
    wired: bool,
}

#[tauri::command]
async fn read_config() -> Result<Status, String> {
    let _g = IO.lock().unwrap();
    let link = k681::open()?;
    Ok(Status { page: link.read_config()?, wired: link.is_wired() })
}

fn backup(app: &AppHandle, kind: &str, data: &[u8]) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("backups");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis();
    let path = dir.join(format!("{kind}-{stamp}.bin"));
    std::fs::write(&path, data).map_err(|e| format!("backup failed, not writing: {e}"))?;
    Ok(path)
}

/// Backup current page, write, read back. Returns the page the keyboard now holds.
#[tauri::command]
async fn write_config(app: AppHandle, page: Vec<u8>) -> Result<Vec<u8>, String> {
    let _g = IO.lock().unwrap();
    let link = k681::open()?;
    let old = link.read_config()?;
    if old == page {
        return Ok(old);
    }
    k681::check_write(&old, &page)?;

    let saved = backup(&app, "config", &old)?;
    link.write_verified(&page)
        .map_err(|e| format!("{e}; previous page saved at {}", saved.display()))
}

/// Cable only: paint all keys `rgb`, then switch the keyboard to custom (per-key) mode.
#[tauri::command]
async fn set_solid_color(app: AppHandle, rgb: [u8; 3]) -> Result<Vec<u8>, String> {
    let _g = IO.lock().unwrap();
    let link = k681::open()?;
    let old = link.read_config()?;
    link.write_solid(rgb, |planes| backup(&app, "keycolors", planes).map(drop))?;
    let mut page = old.clone();
    page[0x09] = 1;
    page[0x0A] = 19;
    k681::check_write(&old, &page)?;
    let saved = backup(&app, "config", &old)?;
    link.write_verified(&page)
        .map_err(|e| format!("{e}; previous page saved at {}", saved.display()))
}

/// Install the udev rule as root via polkit (one password prompt), then re-apply it to plugged devices.
#[tauri::command]
async fn grant_access() -> Result<(), String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let script = "cat > /etc/udev/rules.d/70-cyrus-studio.rules && udevadm control --reload \
                  && udevadm trigger --subsystem-match=hidraw && udevadm settle";
    let mut child = Command::new("pkexec")
        .args(["sh", "-c", script])
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("could not run pkexec: {e}"))?;
    child.stdin.take().unwrap().write_all(include_bytes!("../../70-cyrus-studio.rules")).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    match out.status.code() {
        Some(0) => Ok(()),
        Some(126) => Err("cancelled".into()),
        _ => Err(format!("install failed: {}", String::from_utf8_lossy(&out.stderr).trim())),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![read_config, write_config, set_solid_color, grant_access])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
