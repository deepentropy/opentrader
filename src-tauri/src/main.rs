// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    raise_open_files_limit();
    opentrader_lib::run()
}

/// A desktop launch (menu, taskbar) starts with a soft limit of 1024 open files, a terminal with far more. Charts,
/// streams, plugins and the webview's processes share it: past it the webview's page process does not start and
/// the window stays on the splash screen. The soft limit is raised to the hard one, as browsers do.
#[cfg(unix)]
fn raise_open_files_limit() {
    let mut lim = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: plain system calls on a local struct.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) == 0 && lim.rlim_cur < lim.rlim_max {
            lim.rlim_cur = lim.rlim_max;
            libc::setrlimit(libc::RLIMIT_NOFILE, &lim);
        }
    }
}

#[cfg(not(unix))]
fn raise_open_files_limit() {}
