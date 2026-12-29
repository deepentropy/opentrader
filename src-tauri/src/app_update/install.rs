/*
 * Putting a downloaded update in place: the updater's own install, a system
 * package (.deb, .rpm) behind the password prompt, and the start of a replaced
 * AppImage once this process has quit.
 */
use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager};
use tauri_plugin_updater::Update;

use super::AppUpdate;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum InstallError {
    /// The user closed the password prompt.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Dismissed,
    Failed(String),
}

pub(super) fn install(update: &Update, bytes: &[u8]) -> Result<(), InstallError> {
    #[cfg(target_os = "linux")]
    if let Some(package) = tauri::utils::platform::bundle_type().as_ref().and_then(package_install) {
        return install_package(package, bytes);
    }
    update.install(bytes).map_err(|e| InstallError::Failed(e.to_string()))
}

/// The file extension of a system package and the command that installs it.
///
/// `--nosignature`: rpm 6 (Fedora) refuses a package without an OpenPGP signature of a key the
/// computer knows, which ours has not. The download was checked against the app's own key (`verify`).
#[cfg(target_os = "linux")]
fn package_install(bundle: &tauri::utils::config::BundleType) -> Option<(&'static str, &'static [&'static str])> {
    use tauri::utils::config::BundleType;
    match bundle {
        BundleType::Rpm => Some(("rpm", &["rpm", "-U", "--nosignature"])),
        BundleType::Deb => Some(("deb", &["dpkg", "-i"])),
        _ => None,
    }
}

/// Install a .deb or .rpm behind the system's password prompt. Not the updater plugin's install: when
/// the package manager fails or the user closes the prompt, it asks for the password again in a box of its own.
#[cfg(target_os = "linux")]
fn install_package((extension, command): (&str, &[&str]), bytes: &[u8]) -> Result<(), InstallError> {
    let failed = |e: std::io::Error| InstallError::Failed(e.to_string());
    let dir = tempfile::Builder::new().prefix("opentrader-update-").tempdir().map_err(failed)?;
    let package = dir.path().join(format!("OpenTrader.{extension}"));
    std::fs::write(&package, bytes).map_err(failed)?;
    let output = std::process::Command::new("pkexec")
        .args(command)
        .arg(&package)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| InstallError::Failed(format!("pkexec: {e}")))?;
    pkexec_result(output.status.code(), &String::from_utf8_lossy(&output.stderr))
}

/// pkexec ends with the command's own exit code, or 126 when the user closed the prompt.
#[cfg(target_os = "linux")]
fn pkexec_result(code: Option<i32>, stderr: &str) -> Result<(), InstallError> {
    match code {
        Some(0) => Ok(()),
        Some(126) => Err(InstallError::Dismissed),
        Some(code) => Err(InstallError::Failed(format!("exit code {code}: {}", stderr.trim()))),
        None => Err(InstallError::Failed(format!("stopped: {}", stderr.trim()))),
    }
}

/// Last thing before the process ends: the replaced AppImage starts (after "Relaunch to update").
/// Not the framework's restart: it would hand the new version this one's environment, where the
/// AppImage's start script put the paths of this version's mount (libraries, data, plugins). The
/// new version then read files from the old mount and kept it, and the paths piled up at each update.
pub fn relaunch_if_asked(app: &AppHandle) {
    let asked = app.try_state::<AppUpdate>().is_some_and(|s| s.relaunch.load(Ordering::Relaxed));
    let Some(appimage) = std::env::var_os("APPIMAGE").filter(|_| asked) else {
        return;
    };
    let mut cmd = std::process::Command::new(&appimage);
    cmd.args(std::env::args_os().skip(1));
    if let Some(dir) = std::env::var_os("APPDIR") {
        for (key, value) in std::env::vars_os() {
            let kept = without_dir(value.as_encoded_bytes(), dir.as_encoded_bytes());
            if kept.len() != value.len() {
                match kept.is_empty() {
                    true => cmd.env_remove(&key),
                    // SAFETY: parts of a value from this process's environment.
                    false => cmd.env(&key, unsafe { std::ffi::OsString::from_encoded_bytes_unchecked(kept) }),
                };
            }
        }
    }
    // The folder the user started the app from (the start script moves into the mount).
    if let Some(owd) = std::env::var_os("OWD") {
        cmd.current_dir(&owd).env("PWD", &owd);
    }
    for key in ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] {
        cmd.env_remove(key);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: one system call between fork and exec. The AppImage runtime hands its program a
        // handle on its mount; passed on, it kept the old mount alive until the new version quit.
        unsafe {
            cmd.pre_exec(|| {
                libc::syscall(libc::SYS_close_range, 3u32, u32::MAX, libc::CLOSE_RANGE_CLOEXEC);
                Ok(())
            });
        }
    }
    if let Err(e) = cmd.spawn() {
        eprintln!("[app-update] start {}: {e}", appimage.to_string_lossy());
    }
}

/// A `:`-separated value without its parts under `dir` (all of it when it is one such path).
fn without_dir(value: &[u8], dir: &[u8]) -> Vec<u8> {
    let under = |part: &[u8]| part.starts_with(dir) && matches!(part.get(dir.len()), None | Some(b'/'));
    let parts: Vec<&[u8]> = value.split(|b| *b == b':').filter(|p| !under(p)).collect();
    if parts.len() == value.split(|b| *b == b':').count() {
        return value.to_vec();
    }
    parts.join(&b':')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// rpm 6 refuses our packages without `--nosignature`, and closing the password prompt is no failure.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_system_package_installs_behind_one_prompt() {
        use tauri::utils::config::BundleType;
        assert_eq!(package_install(&BundleType::Rpm), Some(("rpm", &["rpm", "-U", "--nosignature"][..])));
        assert_eq!(package_install(&BundleType::Deb), Some(("deb", &["dpkg", "-i"][..])));
        assert_eq!(package_install(&BundleType::AppImage), None);
        assert_eq!(pkexec_result(Some(0), ""), Ok(()));
        assert_eq!(pkexec_result(Some(126), "Request dismissed"), Err(InstallError::Dismissed));
        assert_eq!(pkexec_result(Some(1), "no signature\n"), Err(InstallError::Failed("exit code 1: no signature".into())));
    }

    #[test]
    fn the_relaunch_drops_the_old_mount_paths() {
        let dir = b"/tmp/.mount_OpenTrAbc";
        assert_eq!(without_dir(b"/tmp/.mount_OpenTrAbc/usr/bin/:/usr/bin:/bin", dir), b"/usr/bin:/bin");
        assert_eq!(without_dir(b"/tmp/.mount_OpenTrAbc/usr/share/glib-2.0/schemas", dir), b"");
        assert_eq!(without_dir(b"/usr/share::/home/me/.local/share", dir), b"/usr/share::/home/me/.local/share");
        // Another mount whose name starts the same stays.
        assert_eq!(without_dir(b"/tmp/.mount_OpenTrAbcd/usr/lib:/usr/lib", dir), b"/tmp/.mount_OpenTrAbcd/usr/lib:/usr/lib");
        // Trailing separators are kept as written.
        assert_eq!(without_dir(b"/tmp/.mount_OpenTrAbc/usr/share/perl5/:/opt/perl:", dir), b"/opt/perl:");
    }
}
