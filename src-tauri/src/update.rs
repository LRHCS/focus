//! Update notice: is there a newer release on GitHub (LRHCS/focus), and
//! installing it. The app asks GitHub for the latest release; if its version is
//! newer than this one, the title bar shows "Update". Installing downloads the
//! matching installer (offline or Social) from that release, starts it and
//! quits, so Windows can replace the app.
//!
//! Only one kind of download is possible: the installer named like ours, from
//! this repository's releases. The URL is built here, never taken from outside.

use serde::Serialize;

const REPO: &str = "LRHCS/focus";
/// Installers are about 10 MB; anything far bigger is not ours.
const MAX_INSTALLER_BYTES: usize = 200 * 1024 * 1024;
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

/// The installer's file name in a release. GitHub turns the space in
/// "Focus Social" into a dot.
pub fn installer_name(version: &str, social: bool) -> String {
    let product = if social { "Focus.Social" } else { "Focus" };
    format!("{product}_{version}_x64_en-US.msi")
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

/// Download the installer of `version` into the temp folder; returns its path.
pub async fn download(version: &str, social: bool) -> Result<std::path::PathBuf, String> {
    if parse_version(version).is_none() {
        return Err("not a version".into());
    }
    let name = installer_name(version, social);
    let url = format!("https://github.com/{REPO}/releases/download/v{version}/{name}");
    let res = client()?.get(&url).send().await.map_err(|e| format!("Download failed: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("This release has no {name} (GitHub answered {}).", res.status()));
    }
    let bytes = res.bytes().await.map_err(|e| format!("Download failed: {e}"))?;
    if bytes.len() > MAX_INSTALLER_BYTES || !bytes.starts_with(&MSI_MAGIC) {
        return Err("The download isn't a Windows installer.".into());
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
    Ok(path)
}

/// Start the installer (Windows' normal setup window).
pub fn run_installer(path: &std::path::Path) -> Result<(), String> {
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
    fn installer_matches_the_build() {
        assert_eq!(installer_name("1.3.0", false), "Focus_1.3.0_x64_en-US.msi");
        assert_eq!(installer_name("1.3.0", true), "Focus.Social_1.3.0_x64_en-US.msi");
    }
}
