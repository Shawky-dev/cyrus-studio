//! K681 transport. Protocol per k681-studio docs/PROTOCOL-K681.md.
//! Only config-page read/write (0x44, 0x84 / 0x04) and wired per-key color
//! read/write (0x86 / 0x06) are ever sent.
use hidapi::{HidApi, HidDevice};
use std::collections::BTreeMap;
use std::thread::sleep;
use std::time::{Duration, Instant};

pub const PAGE_LEN: usize = 128;
const OFF_CUSTOM: usize = 0x09;
const OFF_EFFECT: usize = 0x0A;
const OFF_SLEEP: usize = 0x18;
const OFF_CUSTOM_LIGHT: usize = 0x75;
/// Per-key colors: R plane, G plane, B plane, 126 slots each.
const RGB_LEN: usize = 126 * 3;
const TABLE: std::ops::Range<usize> = 0x3A..0x3A + 19 * 2;
const SLEEP_HW: [u8; 9] = [2, 3, 4, 6, 8, 10, 20, 30, 40];
// App.tsx matches this text to offer the "Grant access" button.
const NO_ACCESS: &str = "no permission to access the keyboard";

pub enum Link {
    Wireless(HidDevice),
    Wired(HidDevice),
}

fn ms(n: u64) {
    sleep(Duration::from_millis(n));
}

pub fn frame(cmd: u8, op: u8, total: u8, index: u8, data: &[u8]) -> [u8; 20] {
    let mut p = [0u8; 20];
    p[..5].copy_from_slice(&[0x13, cmd, total, index, (op << 4) | data.len() as u8]);
    p[5..5 + data.len()].copy_from_slice(data);
    p[19] = checksum(&p);
    p
}

fn checksum(p: &[u8]) -> u8 {
    p[..19].iter().fold(0u8, |s, b| s.wrapping_add(*b))
}

/// Trust boundary: the UI may only change the v1 bytes, to sane values.
pub fn check_write(old: &[u8], new: &[u8]) -> Result<(), String> {
    if new.len() != PAGE_LEN || new[PAGE_LEN - 2..] != [0x5A, 0xA5] {
        return Err("page must be 128 bytes ending 5A A5".into());
    }
    for i in (0..PAGE_LEN).filter(|&i| old[i] != new[i]) {
        let v = new[i];
        let ok = match i {
            OFF_CUSTOM => v <= 1,
            OFF_EFFECT => v <= 18 || (v == 19 && new[OFF_CUSTOM] == 1), // 19 = per-key custom
            OFF_CUSTOM_LIGHT => v <= 4,
            OFF_SLEEP => SLEEP_HW.contains(&v),
            i if TABLE.contains(&i) && (i - TABLE.start).is_multiple_of(2) => v <= 4, // brightness
            i if TABLE.contains(&i) => v >> 4 <= 4 && v & 0x0F <= 7,        // speed | color
            _ => false,
        };
        if !ok {
            return Err(format!("refusing to write 0x{v:02X} at offset 0x{i:02X}"));
        }
    }
    Ok(())
}

pub fn open() -> Result<Link, String> {
    let api = HidApi::new().map_err(|e| e.to_string())?;
    let find = |vid, pid, page| {
        api.device_list()
            .find(|d| d.vendor_id() == vid && d.product_id() == pid && d.usage_page() == page)
    };
    let err = |e: hidapi::HidError| {
        let e = e.to_string();
        if e.contains("Permission denied") { NO_ACCESS.to_string() } else { format!("cannot open keyboard: {e}") }
    };
    // The receiver goes silent while the cable is plugged in, so wired wins.
    if let Some(d) = find(0x258A, 0x010C, 0xFF00) {
        return d.open_device(&api).map(Link::Wired).map_err(err);
    }
    if let Some(d) = find(0x3554, 0xFA09, 0xFF02) {
        return d.open_device(&api).map(Link::Wireless).map_err(err);
    }
    Err("keyboard not found: plug in the 2.4G receiver or the USB cable".into())
}

impl Link {
    pub fn is_wired(&self) -> bool {
        matches!(self, Link::Wired(_))
    }

    /// Paint every key one color (custom mode shows it). Wired only: 2.4G has no per-key write.
    /// `on_old` gets the current colors first, to back them up.
    pub fn write_solid(&self, rgb: [u8; 3], on_old: impl FnOnce(&[u8]) -> Result<(), String>) -> Result<(), String> {
        let Link::Wired(d) = self else {
            return Err("custom colors need the USB cable".into());
        };
        on_old(&wired_read(d, 0x86, RGB_LEN)?)?;
        let planes: Vec<u8> = rgb.iter().flat_map(|&c| [c; RGB_LEN / 3]).collect();
        for _ in 0..3 {
            d.send_feature_report(&wired_packet(0x06, RGB_LEN, &planes)).map_err(|e| e.to_string())?;
            ms(150);
            if wired_read(d, 0x86, RGB_LEN)? == planes {
                return Ok(());
            }
        }
        Err("keyboard did not accept the key colors".into())
    }

    pub fn read_config(&self) -> Result<Vec<u8>, String> {
        let page = match self {
            Link::Wireless(d) => wireless_read(d, 0x44)?,
            Link::Wired(d) => wired_read(d, 0x84, PAGE_LEN)?,
        };
        if page.len() < PAGE_LEN || page[PAGE_LEN - 2..PAGE_LEN] != [0x5A, 0xA5] {
            return Err(format!("bad config page ({} bytes)", page.len()));
        }
        Ok(page[..PAGE_LEN].to_vec())
    }

    /// Write, read back, and retry: a dropped 2.4G write leaves the old page, so retrying is safe.
    pub fn write_verified(&self, page: &[u8]) -> Result<Vec<u8>, String> {
        let mut last = String::new();
        for _ in 0..3 {
            match self.write_config(page).and_then(|_| self.read_config()) {
                Ok(now) if now == page => return Ok(now),
                Ok(_) => last = "read-back differs from what was written".into(),
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    fn write_config(&self, page: &[u8]) -> Result<(), String> {
        match self {
            Link::Wireless(d) => wireless_write(d, page),
            Link::Wired(d) => {
                d.send_feature_report(&wired_packet(0x04, page.len(), page)).map_err(|e| e.to_string())?;
                ms(50);
                Ok(())
            }
        }
    }
}

fn drain(d: &HidDevice) {
    let mut buf = [0u8; 64];
    for _ in 0..32 {
        if !matches!(d.read_timeout(&mut buf, 10), Ok(n) if n > 0) {
            return;
        }
    }
}

/// Next valid reply to `cmd` before `deadline`, skipping unrelated reports.
fn reply(d: &HidDevice, cmd: u8, deadline: Instant) -> Result<Option<[u8; 20]>, String> {
    let mut buf = [0u8; 64];
    while Instant::now() < deadline {
        let n = d.read_timeout(&mut buf, 20).map_err(|e| e.to_string())?;
        let p = &buf[..n];
        if n < 20 || p[0] != 0x13 || p[19] != checksum(p) || p[1] & 0x7F != cmd {
            continue;
        }
        if p[1] & 0x80 != 0 {
            return Err(format!("keyboard rejected command 0x{cmd:02X}"));
        }
        return Ok(Some(buf[..20].try_into().unwrap()));
    }
    Ok(None)
}

/// One request; the reply arrives as a burst of 14-byte chunks keyed by index.
/// The link idles in a slow mode where the burst can take >1 s to start, so wait
/// rather than re-request (a second request scrambles the first reply).
fn wireless_read(d: &HidDevice, cmd: u8) -> Result<Vec<u8>, String> {
    for _attempt in 0..3 {
        drain(d);
        d.write(&frame(cmd, 0, 1, 0, &[])).map_err(|e| e.to_string())?;
        let deadline = Instant::now() + Duration::from_millis(2500);
        let mut chunks = BTreeMap::new();
        while let Some(p) = reply(d, cmd, deadline)? {
            chunks.insert(p[3], p[5..5 + (p[4] & 0x0F).min(14) as usize].to_vec());
            if p[2] > 0 && (0..p[2]).all(|i| chunks.contains_key(&i)) {
                return Ok(chunks.into_values().flatten().collect());
            }
        }
    }
    Err("The keyboard didn't answer. It may be asleep: press any key on it, then try again.".into())
}

/// The keyboard echoes each write chunk, usually within 20 ms but up to ~1.5 s
/// when the radio is in its slow mode (worst on the last chunk, which commits).
/// The firmware drops the whole write if any chunk is missing, so callers verify by read-back.
fn wireless_write(d: &HidDevice, page: &[u8]) -> Result<(), String> {
    drain(d);
    let chunks: Vec<_> = page.chunks(14).collect();
    for (i, c) in chunks.iter().enumerate() {
        let mut acked = false;
        for _try in 0..2 {
            d.write(&frame(0x04, 1, chunks.len() as u8, i as u8, c)).map_err(|e| e.to_string())?;
            let deadline = Instant::now() + Duration::from_millis(2000);
            while let Some(p) = reply(d, 0x04, deadline)? {
                if p[3] == i as u8 {
                    acked = true;
                    break;
                }
            }
            if acked {
                break;
            }
        }
        if !acked {
            return Err(format!("keyboard did not acknowledge write chunk {i}"));
        }
    }
    ms(200); // let the firmware apply the page before anyone reads it back
    Ok(())
}

fn wired_packet(cmd: u8, len: usize, payload: &[u8]) -> Vec<u8> {
    let mut p = vec![0u8; 520];
    p[..8].copy_from_slice(&[6, cmd, 0, 0, 1, 0, len as u8, (len >> 8) as u8]);
    p[8..8 + payload.len()].copy_from_slice(payload);
    p
}

fn wired_read(d: &HidDevice, cmd: u8, len: usize) -> Result<Vec<u8>, String> {
    let e = |e: hidapi::HidError| e.to_string();
    ms(15);
    d.send_feature_report(&wired_packet(cmd, len, &[])).map_err(e)?;
    ms(30);
    let mut buf = vec![0u8; 520];
    buf[0] = 6;
    let n = d.get_feature_report(&mut buf).map_err(e)?;
    if n < 8 + len || buf[1] & 0x7F != cmd & 0x7F {
        return Err(format!("bad wired reply ({n} bytes, cmd 0x{:02X})", buf[1]));
    }
    Ok(buf[8..8 + len].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_frame_matches_probe() {
        let f = frame(0x44, 0, 1, 0, &[]);
        assert_eq!(f[..5], [0x13, 0x44, 1, 0, 0]);
        assert_eq!(f[19], 0x58); // 0x13 + 0x44 + 1
    }

    #[test]
    fn write_frame_packs_op_and_len() {
        let f = frame(0x04, 1, 10, 9, &[0x5A, 0xA5]);
        assert_eq!(f[4], 0x12);
        assert_eq!(f[5..7], [0x5A, 0xA5]);
        assert_eq!(f[19], checksum(&f));
    }

    fn page() -> Vec<u8> {
        let mut p = vec![0u8; PAGE_LEN];
        p[126] = 0x5A;
        p[127] = 0xA5;
        p
    }

    #[test]
    fn guard_allows_v1_bytes_only() {
        let old = page();
        let mut ok = page();
        ok[OFF_EFFECT] = 12;
        ok[OFF_SLEEP] = 20;
        ok[0x3A + 11 * 2] = 4;
        ok[0x3A + 11 * 2 + 1] = 0x27;
        assert_eq!(check_write(&old, &ok), Ok(()));

        for (i, v) in [(0x00, 1), (OFF_EFFECT, 19), (OFF_SLEEP, 5), (0x3A, 5), (0x3B, 0x08 | 0x50), (0x75, 5), (0x76, 1)] {
            let mut bad = page();
            bad[i] = v;
            assert!(check_write(&old, &bad).is_err(), "offset {i:#x} = {v:#x}");
        }
        let mut custom = page();
        custom[OFF_CUSTOM] = 1;
        custom[OFF_EFFECT] = 19;
        custom[OFF_CUSTOM_LIGHT] = 3;
        assert_eq!(check_write(&old, &custom), Ok(()));

        let mut no_marker = page();
        no_marker[127] = 0;
        assert!(check_write(&old, &no_marker).is_err());
    }

    /// Real keyboard: toggles the current effect's brightness and restores it.
    /// `cargo test -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn hardware_round_trip() {
        let link = open().unwrap();
        let orig = link.read_config().unwrap();
        let slot = TABLE.start + (orig[OFF_EFFECT] as usize - 1) * 2;
        for round in 0..5 {
            let mut new = orig.clone();
            new[slot] = if orig[slot] == 2 { 3 } else { 2 };
            let t = Instant::now();
            let wrote = link.write_verified(&new).is_ok();
            let restored = link.write_verified(&orig).is_ok();
            println!("round {round}: write {wrote} restore {restored} in {:?}", t.elapsed());
        }
        assert_eq!(link.read_config().unwrap(), orig);
    }
}
