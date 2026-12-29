//! The programs of the `process` plugins: started while their plugin is enabled, started again when they stop, and
//! stopped with what they started.
use super::{changed, data_dir, log, plugins_dir, Plugins};
use opentrader_core::plugins::manifest::Manifest;
use opentrader_core::sync::LockExt;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::io::AsyncBufReadExt;
use tokio::sync::oneshot;

pub(super) fn stop_process(app: &AppHandle, id: &str) {
    let state = app.state::<Plugins>();
    let tx = state.processes.locked().remove(id);
    if let Some(tx) = tx {
        let _ = tx.send(());
    }
}

/// Start the plugin's program and keep it running (started again after it stops, waiting longer each time) until
/// stopped.
pub(super) fn start_process(app: &AppHandle, m: &Manifest, entry: &str, args: &[String], port: u16, token: &str) {
    let Ok(dir) = plugins_dir(app).map(|d| d.join(&m.id)) else { return };
    let Ok(data) = data_dir(app, &m.id) else { return };
    if let Err(e) = std::fs::create_dir_all(&data) {
        log(app, &m.id, format!("Could not create {}: {e}", data.display()));
    }
    let exe = dir.join(entry);
    let (tx, mut stop) = oneshot::channel::<()>();
    app.state::<Plugins>().processes.locked().insert(m.id.clone(), tx);
    let (app, id, args, token) = (app.clone(), m.id.clone(), args.to_vec(), token.to_string());
    tauri::async_runtime::spawn(async move {
        let mut wait = Duration::from_secs(2);
        loop {
            let mut cmd = tokio::process::Command::new(&exe);
            cmd.args(&args)
                .current_dir(&dir)
                .env("OPENTRADER_PLUGIN_ADDR", format!("127.0.0.1:{port}"))
                .env("OPENTRADER_PLUGIN_ID", &id)
                .env("OPENTRADER_PLUGIN_TOKEN", &token)
                .env("OPENTRADER_PLUGIN_DATA", &data)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true);
            #[cfg(windows)]
            {
                // No console window.
                cmd.creation_flags(0x0800_0000);
            }
            // Its own process group, so that stopping it stops what it started too.
            #[cfg(unix)]
            cmd.process_group(0);
            let started = std::time::Instant::now();
            match cmd.spawn() {
                Ok(mut child) => {
                    log(&app, &id, format!("Started {}", exe.display()));
                    app.state::<Plugins>().running.locked().insert(id.clone());
                    if let Some(pid) = child.id() {
                        app.state::<Plugins>().pids.locked().insert(id.clone(), pid);
                    }
                    changed(&app);
                    for out in [child.stdout.take().map(|o| Box::new(o) as Box<dyn tokio::io::AsyncRead + Send + Unpin>), child.stderr.take().map(|e| Box::new(e) as _)]
                        .into_iter()
                        .flatten()
                    {
                        let (app, id) = (app.clone(), id.clone());
                        tauri::async_runtime::spawn(async move {
                            let mut lines = tokio::io::BufReader::new(out).lines();
                            while let Ok(Some(line)) = lines.next_line().await {
                                log(&app, &id, line);
                            }
                        });
                    }
                    let stopped = tokio::select! {
                        status = child.wait() => {
                            log(&app, &id, format!("Stopped ({})", status.map(|s| s.to_string()).unwrap_or_else(|e| e.to_string())));
                            false
                        }
                        _ = &mut stop => {
                            if let Some(pid) = child.id() {
                                kill_tree(pid);
                            }
                            let _ = child.kill().await;
                            log(&app, &id, "Stopped");
                            true
                        }
                    };
                    app.state::<Plugins>().running.locked().remove(&id);
                    app.state::<Plugins>().pids.locked().remove(&id);
                    changed(&app);
                    if stopped {
                        return;
                    }
                }
                Err(e) => log(&app, &id, format!("Could not start {}: {e}", exe.display())),
            }
            // A program that ran a while starts again soon; one that keeps failing, less and less often.
            if started.elapsed() > Duration::from_secs(60) {
                wait = Duration::from_secs(2);
            }
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = &mut stop => return,
            }
            wait = (wait * 2).min(Duration::from_secs(120));
        }
    });
}

/// Stop the plugin programs (the app is quitting): now, since the tasks that would stop them end with the app.
pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<Plugins>() {
        let ids: Vec<String> = state.processes.locked().keys().cloned().collect();
        for pid in state.pids.locked().drain().map(|(_, pid)| pid) {
            kill_tree(pid);
        }
        for id in ids {
            stop_process(app, &id);
        }
    }
}

/// End a plugin program and the processes it started: a launcher (a one-file Python build runs as two processes)
/// would otherwise leave its child running, holding the plugin's files.
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill")
            .args(["-KILL", "--", &format!("-{pid}")])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}
