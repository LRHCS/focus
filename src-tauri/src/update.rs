//! Update notice: is there a newer release on GitHub (LRHCS/focus), and
//! installing it. The app asks GitHub for the latest release; if its version is
//! newer than this one, the title bar shows "Update". Installing downloads the
//! installer from that release, starts it and
//! quits, so Windows can replace the app.
//!
//! Only one kind of download is possible: the installer named like ours, from
//! this repository's releases. The URL is built here, never taken from outside.
//! Each release also carries `SHA256SUMS.txt` (made by `npm run release`); the
//! installer only runs if its SHA-256 matches the line for it there, checked
//! after the download and again right before it starts. (The installer isn't
//! code-signed, so this guards against a swapped or broken file, not against
//! someone who controls the GitHub account.)

use serde::Serialize;
use sha2::{Digest, Sha256};

const REPO: &str = "LRHCS/focus";
/// Installers are about 10 MB; anything far bigger is not ours.
const MAX_INSTALLER_BYTES: usize = 200 * 1024 * 1024;
const SUMS_FILE: &str = "SHA256SUMS.txt";
/// Every .msi file starts with these bytes (it's an OLE compound file).
const MSI_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

#[derive(Serialize)]
pub struct Release {
    pub version: String,
    pub name: String,
    /// Release notes (Markdown, shown as plain text).
    pub notes: String,
    pub url: String,
}

/// "1.2.10" → (1, 2, 10). Also accepts a leading "v". None if it isn't x.y.z.
pub fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let mut parts = s.strip_prefix('v').unwrap_or(s).split('.').map(|p| p.parse::<u64>().ok());
    let v = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(v)
}

/// Is `latest` a newer version than `current`?
pub fn is_newer(latest: &str, current: &str) -> bool {
    matches!((parse_version(latest), parse_version(current)), (Some(l), Some(c)) if l > c)
}

/// Lowercase hex SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// The hash listed for `name` in a SHA256SUMS file (`<hex>  <name>` per line,
/// the format of `sha256sum`; `<hex> *<name>` too).
pub fn listed_hash(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let (hash, file) = line.trim().split_once(char::is_whitespace)?;
        let file = file.trim_start().trim_start_matches('*');
        (file == name && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())).then(|| hash.to_ascii_lowercase())
    })
}

/// The installer's file name in a release.
pub fn installer_name(version: &str) -> String {
    format!("Focus_{version}_x64_en-US.msi")
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Focus-app") // GitHub's API refuses requests without one
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())
}

/// The latest release, if it's newer than `current`.
pub async fn check(current: &str) -> Result<Option<Release>, String> {
    let res = client()?
        .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("GitHub unreachable: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("GitHub answered {}", res.status()));
    }
    let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
    let text = |key: &str| json.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string();
    let tag = text("tag_name");
    let version = tag.strip_prefix('v').unwrap_or(&tag).to_string();
    if !is_newer(&version, current) {
        return Ok(None);
    }
    Ok(Some(Release {
        name: text("name"),
        notes: text("body").chars().take(20_000).collect(),
        url: format!("https://github.com/{REPO}/releases/tag/v{version}"),
        version,
    }))
}

/// Download the installer of `version` into the temp folder and check it
/// against the release's SHA256SUMS.txt. Returns its path and hash.
pub async fn download(version: &str) -> Result<(std::path::PathBuf, String), String> {
    if parse_version(version).is_none() {
        return Err("not a version".into());
    }
    let name = installer_name(version);
    let base = format!("https://github.com/{REPO}/releases/download/v{version}");
    let sums = client()?.get(format!("{base}/{SUMS_FILE}")).send().await.map_err(|e| format!("Download failed: {e}"))?;
    if !sums.status().is_success() {
        return Err(format!("This release has no {SUMS_FILE}, so the installer can't be checked. Download it from GitHub yourself."));
    }
    let sums = sums.text().await.map_err(|e| format!("Download failed: {e}"))?;
    let expected = listed_hash(&sums[..sums.len().min(64 * 1024)], &name).ok_or(format!("{SUMS_FILE} has no line for {name}."))?;
    let res = client()?.get(format!("{base}/{name}")).send().await.map_err(|e| format!("Download failed: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("This release has no {name} (GitHub answered {}).", res.status()));
    }
    let bytes = res.bytes().await.map_err(|e| format!("Download failed: {e}"))?;
    if bytes.len() > MAX_INSTALLER_BYTES || !bytes.starts_with(&MSI_MAGIC) {
        return Err("The download isn't a Windows installer.".into());
    }
    if sha256_hex(&bytes) != expected {
        return Err("The installer doesn't match the release's checksum, so it wasn't run.".into());
    }
    // A new folder with a random name, and a file that must not exist yet, so
    // nothing planted in the temp folder beforehand can be run instead.
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let dir = std::env::temp_dir().join(format!("focus-update-{}", random.iter().map(|b| format!("{b:02x}")).collect::<String>()));
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&name);
    use std::io::Write;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .and_then(|mut f| f.write_all(&bytes))
        .map_err(|e| e.to_string())?;
    Ok((path, expected))
}

/// Start the installer (Windows' normal setup window), after checking once
/// more that the file is still the one that was verified.
pub fn run_installer(path: &std::path::Path, expected: &str) -> Result<(), String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if sha256_hex(&bytes) != expected {
        return Err("The installer changed after the download, so it wasn't run.".into());
    }
    std::process::Command::new("msiexec")
        .arg("/i")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Couldn't start the installer: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_by_number_not_text() {
        assert!(is_newer("1.2.10", "1.2.9"));
        assert!(is_newer("v1.3.0", "1.2.2"));
        assert!(!is_newer("1.2.2", "1.2.2"));
        assert!(!is_newer("1.2.1", "1.2.2"));
        assert!(!is_newer("1.3", "1.2.2"), "not x.y.z");
        assert!(!is_newer("1.3.0-beta", "1.2.2"));
        assert_eq!(parse_version("1.2.3.4"), None);
    }

    #[test]
    fn checksum_lines_are_found_by_exact_name() {
        let h = sha256_hex(b"abc");
        assert_eq!(h, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let sums = format!("{h}  Focus_1.4.0_x64_en-US.msi\n{}  other.msi\n", "0".repeat(64));
        assert_eq!(listed_hash(&sums, "Focus_1.4.0_x64_en-US.msi"), Some(h.clone()));
        assert_eq!(listed_hash(&format!("{} *Focus_1.4.0_x64_en-US.msi", h.to_uppercase()), "Focus_1.4.0_x64_en-US.msi"), Some(h));
        assert_eq!(listed_hash(&sums, "Focus_1.4.0_x64_en-US.ms"), None, "no prefix matches");
        assert_eq!(listed_hash("nothex  Focus_1.4.0_x64_en-US.msi", "Focus_1.4.0_x64_en-US.msi"), None);
    }

    #[test]
    fn installer_name_matches_the_release_assets() {
        assert_eq!(installer_name("1.3.0"), "Focus_1.3.0_x64_en-US.msi");
    }
}
