// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    raise_open_files_limit();
    opentrader_lib::run()
}

/// A desktop launch (menu, taskbar) starts with a soft limit of 1024 open files, a terminal with far more. Charts,
/// streams, plugins and the webview's processes share it: past it the webview's page process does not start and
/// the window stays on the splash screen. The soft limit is raised to the hard one, as browsers do. macOS (256 from the
/// Finder) has no hard limit and refuses a soft one above its OPEN_MAX: raised to that.
#[cfg(unix)]
fn raise_open_files_limit() {
    let mut lim = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: plain system calls on a local struct.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) == 0 {
            let most = if cfg!(target_os = "macos") { lim.rlim_max.min(10_240) } else { lim.rlim_max };
            if lim.rlim_cur < most {
                lim.rlim_cur = most;
                libc::setrlimit(libc::RLIMIT_NOFILE, &lim);
            }
        }
    }
}

#[cfg(not(unix))]
fn raise_open_files_limit() {}
