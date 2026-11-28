//! Thin, safe wrappers around the few Win32 calls the tracker needs.
//!
//! Rust note: every call into the Windows API has to sit in an `unsafe { }` block,
//! because the compiler can't check foreign code. These blocks only *read*
//! information (no memory is shared with Windows beyond local buffers), and each
//! function returns a plain Rust value, so the rest of the app never sees `unsafe`.

use std::mem::size_of;
use windows::core::PWSTR;

/// Open an http(s) URL in the default browser (ShellExecuteW "open").
/// Callers check the URL first; see `open_sign_in` in lib.rs.
pub fn open_url(url: &str) -> Result<(), String> {
    use windows::core::{w, HSTRING};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    // Rust note: `unsafe` because this calls straight into the Windows API.
    let result = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(url), None, None, SW_SHOWNORMAL) };
    // ShellExecute returns a value > 32 on success.
    if result.0 as isize > 32 { Ok(()) } else { Err("couldn't open the browser".into()) }
}
use windows::Win32::Foundation::{CloseHandle, HWND, RECT};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId,
    SetForegroundWindow, ShowWindow, SW_MINIMIZE,
};

pub struct Foreground {
    /// Executable file name, e.g. "Code.exe". "(unknown)" if Windows won't tell us
    /// (e.g. Task Manager and other apps running as administrator).
    pub app: String,
    pub title: String,
    /// Window covers its whole monitor (video player, presentation, game).
    pub fullscreen: bool,
    /// Raw window handle, so the blocker can minimise it / find its monitor.
    pub hwnd: isize,
}

/// The window you're currently using, or `None` (e.g. while switching windows).
pub fn foreground() -> Option<Foreground> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_invalid() {
        return None;
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32)) };
    Some(Foreground {
        app: process_name(pid).unwrap_or_else(|| "(unknown)".into()),
        title: read_utf16(|buf| unsafe { GetWindowTextW(hwnd, buf) }),
        fullscreen: is_fullscreen(hwnd),
        hwnd: hwnd.0 as isize,
    })
}

/// Milliseconds since the last keyboard or mouse input, system-wide.
pub fn idle_ms() -> i64 {
    let mut info = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    if !unsafe { GetLastInputInfo(&mut info) }.as_bool() {
        return 0;
    }
    // Both values are "ms since boot" and wrap around after ~49 days; wrapping_sub handles that.
    unsafe { GetTickCount() }.wrapping_sub(info.dwTime) as i64
}

/// Call a Win32 "fill this UTF-16 buffer, return the length" function and convert to a String.
fn read_utf16(fill: impl FnOnce(&mut [u16]) -> i32) -> String {
    let mut buf = [0u16; 512];
    let len = fill(&mut buf).clamp(0, buf.len() as i32) as usize;
    String::from_utf16_lossy(&buf[..len])
}

fn process_name(pid: u32) -> Option<String> {
    // `.ok()?` turns a failed call into an early `None` return.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    let result =
        unsafe { QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len) };
    let _ = unsafe { CloseHandle(handle) };
    result.ok()?;
    // Full path like C:\...\Code.exe → keep only the file name.
    let path = String::from_utf16_lossy(&buf[..len as usize]);
    path.rsplit('\\').next().map(str::to_string)
}

fn is_fullscreen(hwnd: HWND) -> bool {
    // The desktop background is a monitor-sized window too; it doesn't count.
    let class = read_utf16(|buf| unsafe { GetClassNameW(hwnd, buf) });
    if class == "Progman" || class == "WorkerW" {
        return false;
    }
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
        return false;
    }
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return false;
    }
    // rcMonitor = the whole screen including the taskbar, so a normal maximised
    // window is NOT fullscreen; a video in fullscreen mode is.
    let m = info.rcMonitor;
    rect.left <= m.left && rect.top <= m.top && rect.right >= m.right && rect.bottom >= m.bottom
}

/// Minimise a window ("Back to work" on the block overlay).
pub fn minimize(hwnd: isize) {
    let _ = unsafe { ShowWindow(HWND(hwnd as *mut _), SW_MINIMIZE) };
}

/// The whole-monitor rectangle (physical pixels) of the monitor showing `hwnd`:
/// (x, y, width, height). The block overlay covers exactly this.
pub fn monitor_rect(hwnd: isize) -> Option<(i32, i32, u32, u32)> {
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    let monitor = unsafe { MonitorFromWindow(HWND(hwnd as *mut _), MONITOR_DEFAULTTONEAREST) };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return None;
    }
    let m = info.rcMonitor;
    Some((m.left, m.top, (m.right - m.left) as u32, (m.bottom - m.top) as u32))
}

/// Give `hwnd` the keyboard focus even though another app is in front.
/// Windows normally refuses that to background apps; attaching to the input of
/// the current foreground window for a moment is the standard way around it.
/// Used so typing goes to the block overlay instead of the blocked app below it.
pub fn force_foreground(hwnd: isize) {
    let target = HWND(hwnd as *mut _);
    unsafe {
        let fg_thread = GetWindowThreadProcessId(GetForegroundWindow(), None);
        let me = GetCurrentThreadId();
        let attached = fg_thread != me && AttachThreadInput(me, fg_thread, true).as_bool();
        let _ = BringWindowToTop(target);
        let _ = SetForegroundWindow(target);
        if attached {
            let _ = AttachThreadInput(me, fg_thread, false);
        }
    }
}

/// Windows 11 draws a 1 px accent/grey border around frameless windows (part of
/// the drop shadow). Set its colour to "none": the border disappears, the
/// shadow and rounded corners stay. Harmless on Windows 10 (call just fails).
pub fn remove_border(hwnd: isize) {
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR};
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;
    let _ = unsafe {
        DwmSetWindowAttribute(
            HWND(hwnd as *mut _),
            DWMWA_BORDER_COLOR,
            &DWMWA_COLOR_NONE as *const u32 as *const _,
            size_of::<u32>() as u32,
        )
    };
}

/// Give the app its own taskbar identity (AppUserModelID).
///
/// When Focus is started from its Start-menu shortcut, Windows gives the
/// process the shortcut's ID (ch.focus.app) and then shows the *shortcut's*
/// icon on the taskbar, ignoring the accent-coloured icon the app sets. With a
/// different ID the taskbar uses the window's own icon again. Must run before
/// any window exists.
pub fn set_process_app_id(id: &str) {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    let _ = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(id)) };
}

/// Colour of the window's (otherwise invisible) title-bar area, as 0xRRGGBB.
/// Windows still paints a 1 px strip of it at the top edge of frameless
/// windows that keep a shadow; matching it to the page hides that line.
pub fn set_caption_color(hwnd: isize, rgb: u32) {
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CAPTION_COLOR};
    // COLORREF is 0x00BBGGRR.
    let colorref = ((rgb & 0xFF) << 16) | (rgb & 0xFF00) | ((rgb >> 16) & 0xFF);
    let _ = unsafe {
        DwmSetWindowAttribute(HWND(hwnd as *mut _), DWMWA_CAPTION_COLOR, &colorref as *const u32 as *const _, size_of::<u32>() as u32)
    };
}

/// Point every pinned taskbar shortcut whose target is exactly `exe` at
/// `icon_path` and ask Explorer to redraw it. Pinned buttons always show their
/// shortcut's icon, so this is how a pin follows the accent colour.
/// Returns how many pins were changed.
pub fn repoint_pinned_icons(exe: &std::path::Path, icon_path: &str) -> windows::core::Result<usize> {
    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE,
    };
    use windows::Win32::UI::Shell::{IShellLinkW, SHChangeNotify, ShellLink, SHCNE_ASSOCCHANGED, SHCNF_FLUSH, SHCNF_IDLIST};

    let Some(appdata) = std::env::var_os("APPDATA") else { return Ok(0) };
    let dir = std::path::Path::new(&appdata).join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar");
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(0) };
    let mut changed = 0;
    unsafe {
        // COM must be set up on this thread (fine to call more than once).
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("lnk") {
                continue;
            }
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            let file: IPersistFile = link.cast()?;
            let wpath = HSTRING::from(path.as_os_str());
            if file.Load(&wpath, STGM_READWRITE).is_err() {
                continue;
            }
            let mut buf = [0u16; 260];
            if link.GetPath(&mut buf, std::ptr::null_mut(), 0).is_err() {
                continue;
            }
            let target = String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(0)]);
            // Only pins of this very exe (full path), never another program called focus.exe.
            if std::fs::canonicalize(&target).ok().as_deref() != Some(exe) {
                continue;
            }
            let mut icon_buf = [0u16; 260];
            let mut index = 0;
            let _ = link.GetIconLocation(&mut icon_buf, &mut index);
            let current = String::from_utf16_lossy(&icon_buf[..icon_buf.iter().position(|&c| c == 0).unwrap_or(0)]);
            if current.eq_ignore_ascii_case(icon_path) && index == 0 {
                continue; // already up to date
            }
            link.SetIconLocation(&HSTRING::from(icon_path), 0)?;
            file.Save(PCWSTR::null(), true)?;
            changed += 1;
        }
        if changed > 0 {
            // Nudge Explorer to drop cached icons.
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH, None, None);
        }
    }
    Ok(changed)
}
