//! Thin, safe wrappers around the few Win32 calls the tracker needs.
//!
//! Rust note: every call into the Windows API has to sit in an `unsafe { }` block,
//! because the compiler can't check foreign code. These blocks only *read*
//! information (no memory is shared with Windows beyond local buffers), and each
//! function returns a plain Rust value, so the rest of the app never sees `unsafe`.

use std::mem::size_of;
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, HWND, RECT};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId,
};

pub struct Foreground {
    /// Executable file name, e.g. "Code.exe". "(unknown)" if Windows won't tell us
    /// (e.g. Task Manager and other apps running as administrator).
    pub app: String,
    pub title: String,
    /// Window covers its whole monitor (video player, presentation, game).
    pub fullscreen: bool,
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
