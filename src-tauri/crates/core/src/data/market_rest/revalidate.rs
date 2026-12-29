//! Files the gateway serves whole and rebuilds now and then (catalogs, indexes, archives). The copy held is asked
//! again with the ETag it came with, so an unchanged file costs an empty answer.
use super::{http, rest_cache_root, send};
use crate::data::gateway::{self, ApiError};
use crate::sync::RwLockExt;
use reqwest::header::{ETAG, IF_NONE_MATCH};
use reqwest::StatusCode;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

/// What the gateway answered to the request for a file.
pub(crate) enum Revalidated {
    /// The file, and the ETag it came with.
    Fresh { bytes: Vec<u8>, etag: Option<String> },
    /// The copy the request's ETag names is still the one served.
    NotModified,
    /// The gateway has no such file. Its error, for the callers a missing file is a failure to.
    NotFound(ApiError),
}

/// `GET <url>` with the app token, and with `etag` when a copy is held. `what` names the request in error
/// messages.
pub(crate) async fn revalidate(what: &'static str, url: &str, etag: Option<&str>) -> Result<Revalidated, ApiError> {
    let asked = send(what, || match etag {
        Some(etag) => http().get(url).header(IF_NONE_MATCH, etag),
        None => http().get(url),
    })
    .await;
    let resp = match asked {
        Ok(resp) => resp,
        Err(e) if e.status == Some(StatusCode::NOT_MODIFIED) => return Ok(Revalidated::NotModified),
        Err(e) if e.status == Some(StatusCode::NOT_FOUND) => return Ok(Revalidated::NotFound(e)),
        Err(e) => return Err(e),
    };
    let etag = resp.headers().get(ETAG).and_then(|v| v.to_str().ok()).map(str::to_string);
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| ApiError::transport(what, format!("read failed: {}", e.without_url())))?;
    Ok(Revalidated::Fresh { bytes: bytes.into(), etag })
}

/// A served file kept on disk as it came, its ETag in a file beside it.
pub(crate) struct DiskCopy {
    file: PathBuf,
    etag: PathBuf,
}

impl DiskCopy {
    /// `file` of the folder `dir` under the cache root.
    pub(crate) fn new(dir: &str, file: &str) -> Self {
        let dir = rest_cache_root().join(dir);
        Self { file: dir.join(file), etag: dir.join("etag") }
    }

    pub(crate) async fn read(&self) -> Option<Vec<u8>> {
        tokio::fs::read(&self.file).await.ok()
    }

    /// The ETag the copy came with, when it came with one.
    pub(crate) async fn etag(&self) -> Option<String> {
        let etag = tokio::fs::read_to_string(&self.etag).await.ok()?;
        let etag = etag.trim();
        (!etag.is_empty()).then(|| etag.to_string())
    }

    /// Replace the copy. A file served without an ETag leaves none: the one of the file before is not its own.
    pub(crate) async fn write(&self, bytes: &[u8], etag: Option<&str>) {
        if let Some(dir) = self.file.parent() {
            let _ = tokio::fs::create_dir_all(dir).await;
        }
        let _ = tokio::fs::write(&self.file, bytes).await;
        match etag {
            Some(etag) => {
                let _ = tokio::fs::write(&self.etag, etag).await;
            }
            None => {
                let _ = tokio::fs::remove_file(&self.etag).await;
            }
        }
    }
}

/// Ask for a newer file this often.
const CHECK_EVERY: Duration = Duration::from_secs(3600);
/// Ask again after a failed download (or a file the gateway is still building).
const RETRY_AFTER: Duration = Duration::from_secs(120);

/// A file of the market API read at start and kept current for the life of the process: parsed in memory, as
/// served on disk.
pub(crate) struct KeptFile<T> {
    /// Names the file in error messages.
    what: &'static str,
    /// Names it in the log.
    tag: &'static str,
    /// Its path under the market API.
    path: &'static str,
    /// Folder and file of the disk copy, under the cache root.
    dir: &'static str,
    file: &'static str,
    parse: fn(&[u8]) -> Option<T>,
    /// True for a copy that needs no asking yet.
    up_to_date: fn(&T) -> bool,
    held: RwLock<Option<Arc<T>>>,
}

impl<T: Send + Sync + 'static> KeptFile<T> {
    pub(crate) const fn new(
        what: &'static str,
        tag: &'static str,
        path: &'static str,
        (dir, file): (&'static str, &'static str),
        parse: fn(&[u8]) -> Option<T>,
        up_to_date: fn(&T) -> bool,
    ) -> Self {
        Self { what, tag, path, dir, file, parse, up_to_date, held: RwLock::new(None) }
    }

    /// The copy held, once one was read.
    pub(crate) fn held(&self) -> Option<Arc<T>> {
        self.held.read_locked().clone()
    }

    fn hold(&self, value: T) {
        *self.held.write_locked() = Some(Arc::new(value));
    }

    #[cfg(test)]
    pub(crate) fn forget(&self) {
        *self.held.write_locked() = None;
    }

    /// Read the disk copy, then ask the gateway for a newer file, now and every hour (two minutes after a
    /// failure). `tried` is told after each try.
    pub(crate) async fn keep_current(&'static self, tried: fn()) {
        if let Some(value) = DiskCopy::new(self.dir, self.file).read().await.and_then(|bytes| (self.parse)(&bytes)) {
            self.hold(value);
        }
        loop {
            let wait = match self.refresh().await {
                Ok(()) => CHECK_EVERY,
                Err(e) => {
                    eprintln!("[{}] {e}", self.tag);
                    RETRY_AFTER
                }
            };
            tried();
            tokio::time::sleep(wait).await;
        }
    }

    /// Download the file unless the copy held is up to date or still the one served.
    pub(crate) async fn refresh(&self) -> Result<(), ApiError> {
        let held = self.held();
        if held.as_deref().is_some_and(self.up_to_date) {
            return Ok(());
        }
        let disk = DiskCopy::new(self.dir, self.file);
        // The ETag on disk is the one of the copy held; with nothing held the whole file is wanted.
        let etag = match held {
            Some(_) => disk.etag().await,
            None => None,
        };
        let url = format!("{}/{}", gateway::market(), self.path);
        match revalidate(self.what, &url, etag.as_deref()).await? {
            Revalidated::Fresh { bytes, etag } => {
                let value = (self.parse)(&bytes).ok_or_else(|| ApiError::transport(self.what, "unreadable file"))?;
                disk.write(&bytes, etag.as_deref()).await;
                self.hold(value);
                Ok(())
            }
            // The gateway has not built a newer file yet: keep the copy.
            Revalidated::NotModified => Ok(()),
            Revalidated::NotFound(e) => Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::test_gateway::{Answer, FakeGateway};

    /// A revalidation is a market call like the others: a short rate limit is waited out, a long one is the error.
    #[tokio::test]
    async fn a_short_rate_limit_is_waited_out() {
        let limited = |wait: &str| Answer::error(429, r#"{"code":"RATE_LIMITED","error":"slow down"}"#).header("Retry-After", wait);
        let gw = FakeGateway::start(vec![limited("0"), Answer::ok("file").etag("\"e\""), limited("3600")]).await;
        gw.run(async {
            let url = format!("{}/file", gateway::origin());
            match revalidate("file", &url, None).await.unwrap() {
                Revalidated::Fresh { bytes, etag } => assert_eq!((bytes.as_slice(), etag.as_deref()), (&b"file"[..], Some("\"e\""))),
                _ => panic!("the file was not served"),
            }
            assert_eq!(gw.asked().len(), 2);
            let e = revalidate("file", &url, None).await.err().unwrap();
            assert_eq!(e.to_string(), "file: slow down (RATE_LIMITED)");
            assert_eq!(gw.asked().len(), 3);
        })
        .await;
    }
}
