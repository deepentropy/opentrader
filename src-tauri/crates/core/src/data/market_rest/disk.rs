//! The most the bars and archives kept on disk may take, for a server: its disk is small and any visitor adds to it
//! (the web demo's 4 GB filled up on 21/12/2026 and the server hung). Without a limit (the desktop app) nothing is
//! counted nor deleted but by "Clear cache".
use super::cache::{rest_cache_root, REST_CACHE_DIR};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::SystemTime;

/// 0 = no limit.
static LIMIT: AtomicU64 = AtomicU64::new(0);
/// What the files take: measured by the last `trim`, and what was written since (a file written again counts twice
/// until the next one).
static USED: AtomicU64 = AtomicU64::new(0);
static TRIMMING: AtomicBool = AtomicBool::new(false);

/// Keep at most `bytes` of bars and archives on disk, the files written longest ago deleted first. Set at start.
pub fn limit_disk_cache(bytes: u64) {
    LIMIT.store(bytes, Ordering::Relaxed);
    // What an earlier run left.
    if bytes > 0 {
        start_trim();
    }
}

/// A file of `len` bytes was written.
pub(crate) fn written(len: usize) {
    let limit = LIMIT.load(Ordering::Relaxed);
    if limit > 0 && USED.fetch_add(on_disk(len as u64), Ordering::Relaxed) > limit {
        start_trim();
    }
}

/// The blocks a file takes: a day without trades is a file of two bytes.
fn on_disk(len: u64) -> u64 {
    len.div_ceil(4096).max(1) * 4096
}

fn start_trim() {
    if TRIMMING.swap(true, Ordering::SeqCst) {
        return;
    }
    crate::rt::spawn(async {
        let left = tokio::task::spawn_blocking(|| {
            let root = rest_cache_root();
            trim(&[root.join(REST_CACHE_DIR), root.join(crate::data::daily_archive::CACHE_DIR)], LIMIT.load(Ordering::Relaxed))
        })
        .await;
        if let Ok(left) = left {
            USED.store(left, Ordering::Relaxed);
        }
        TRIMMING.store(false, Ordering::SeqCst);
    });
}

fn files(dir: &Path, out: &mut Vec<(SystemTime, u64, PathBuf)>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            files(&entry.path(), out);
        } else {
            out.push((meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), on_disk(meta.len()), entry.path()));
        }
    }
}

/// Over `limit`, delete the oldest files of `dirs` down to three quarters of it. Returns what is left.
fn trim(dirs: &[PathBuf], limit: u64) -> u64 {
    let mut all = Vec::new();
    for dir in dirs {
        files(dir, &mut all);
    }
    let mut used: u64 = all.iter().map(|f| f.1).sum();
    if used <= limit {
        return used;
    }
    eprintln!("[market_rest] disk cache: {} MB, over {}: the oldest files go", used >> 20, limit >> 20);
    all.sort_by_key(|f| f.0);
    for (_, size, path) in all {
        if used <= limit / 4 * 3 {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            used -= size;
            // The folder too once empty (refused otherwise).
            if let Some(dir) = path.parent().filter(|d| !dirs.iter().any(|root| root == d)) {
                let _ = std::fs::remove_dir(dir);
            }
        }
    }
    used
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn over_the_limit_the_oldest_files_go() {
        let root = std::env::temp_dir().join(format!("ot-disk-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dirs = [root.join("bars"), root.join("archives")];
        // Ten files of two blocks, in both folders, each a minute older than the one before.
        let path = |i: u64| if i.is_multiple_of(2) { dirs[0].join(format!("T{i}")).join("none").join("day1.json") } else { dirs[1].join(format!("T{i}.json")) };
        for i in 0..10 {
            std::fs::create_dir_all(path(i).parent().unwrap()).unwrap();
            std::fs::write(path(i), vec![b' '; 5000]).unwrap();
            std::fs::File::options().write(true).open(path(i)).unwrap().set_modified(SystemTime::now() - Duration::from_secs(60 * i)).unwrap();
        }
        let block = 4096;
        assert_eq!(trim(&dirs, 20 * block), 20 * block, "at the limit nothing goes");
        assert!((0..10).all(|i| path(i).exists()));
        // Over it: down to three quarters of 16 blocks, six files.
        assert_eq!(trim(&dirs, 16 * block), 12 * block);
        assert_eq!((0..10).filter(|&i| path(i).exists()).collect::<Vec<_>>(), (0..6).collect::<Vec<_>>());
        assert!(!path(8).parent().unwrap().exists() && dirs[1].exists());
        assert_eq!(trim(&[root.join("missing")], 1), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn nothing_is_counted_without_a_limit() {
        written(1 << 40);
        assert_eq!(USED.load(Ordering::Relaxed), 0);
    }
}
