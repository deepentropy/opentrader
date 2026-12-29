//! A local listener that stands for the gateway in a test. It gives the scripted answers in their order and keeps
//! what was asked. Inside `run`, the gateway calls of the test go to it with a token of its own, and the disk cache
//! is a folder of the test: neither the network nor the user's cache is touched, and tests run side by side.
use crate::sync::LockExt;
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// The token the calls made inside `run` carry.
pub(crate) const TOKEN: &str = "test-token";

tokio::task_local! {
    static ORIGIN: String;
    static CACHE: PathBuf;
}

/// The listener's origin, inside `run`.
pub(crate) fn origin() -> Option<String> {
    ORIGIN.try_with(Clone::clone).ok()
}

/// The test's cache folder, inside `run`.
pub(crate) fn cache_root() -> Option<PathBuf> {
    CACHE.try_with(Clone::clone).ok()
}

/// One scripted answer.
pub(crate) struct Answer {
    status: u16,
    headers: Vec<(&'static str, String)>,
    body: Vec<u8>,
}

impl Answer {
    /// 200 with `body`.
    pub(crate) fn ok(body: impl Into<Vec<u8>>) -> Self {
        Self { status: 200, headers: Vec::new(), body: body.into() }
    }

    /// An answer without a body (304, 404, 500…).
    pub(crate) fn status(status: u16) -> Self {
        Self { status, headers: Vec::new(), body: Vec::new() }
    }

    /// An error answer with the gateway's error body.
    pub(crate) fn error(status: u16, body: &str) -> Self {
        Self { status, headers: Vec::new(), body: body.into() }
    }

    pub(crate) fn header(mut self, name: &'static str, value: &str) -> Self {
        self.headers.push((name, value.to_string()));
        self
    }

    pub(crate) fn etag(self, etag: &str) -> Self {
        self.header("ETag", etag)
    }
}

/// One request the listener got.
#[derive(Clone)]
pub(crate) struct Asked {
    /// Path and query ("/market/v1/catalog").
    pub(crate) path: String,
    head: String,
}

impl Asked {
    /// The value of a request header (any letter case of its name).
    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.head.lines().skip(1).find_map(|line| {
            let (n, v) = line.split_once(':')?;
            n.eq_ignore_ascii_case(name).then(|| v.trim())
        })
    }
}

pub(crate) struct FakeGateway {
    origin: String,
    cache: PathBuf,
    asked: Arc<Mutex<Vec<Asked>>>,
}

impl FakeGateway {
    /// Listen and answer each request with the next of `answers` (500 once they are used up).
    pub(crate) async fn start(answers: Vec<Answer>) -> Self {
        static FOLDERS: AtomicUsize = AtomicUsize::new(0);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let cache = std::env::temp_dir().join(format!("ot-test-gateway-{}-{}", std::process::id(), FOLDERS.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&cache);
        let asked = Arc::new(Mutex::new(Vec::new()));
        let heard = asked.clone();
        tokio::spawn(async move {
            let mut answers = answers.into_iter();
            while let Ok((mut tcp, _)) = listener.accept().await {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if tcp.read(&mut byte).await.unwrap_or(0) == 0 {
                        break;
                    }
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).to_string();
                let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                heard.locked().push(Asked { path, head });
                let a = answers.next().unwrap_or_else(|| Answer::error(500, "no answer scripted"));
                let reason = reqwest::StatusCode::from_u16(a.status).ok().and_then(|s| s.canonical_reason()).unwrap_or("");
                let mut out = format!("HTTP/1.1 {} {reason}\r\nConnection: close\r\n", a.status);
                for (name, value) in &a.headers {
                    out.push_str(&format!("{name}: {value}\r\n"));
                }
                // A 304 has no body, and says so by having no length.
                if a.status != 304 {
                    out.push_str(&format!("Content-Length: {}\r\n", a.body.len()));
                }
                out.push_str("\r\n");
                let _ = tcp.write_all(out.as_bytes()).await;
                if a.status != 304 {
                    let _ = tcp.write_all(&a.body).await;
                }
                let _ = tcp.shutdown().await;
            }
        });
        Self { origin: format!("http://127.0.0.1:{port}"), cache, asked }
    }

    /// Run `work` with this listener as the gateway and the test's folder as the disk cache.
    pub(crate) async fn run<F: Future>(&self, work: F) -> F::Output {
        ORIGIN.scope(self.origin.clone(), CACHE.scope(self.cache.clone(), work)).await
    }

    /// The requests got so far, oldest first.
    pub(crate) fn asked(&self) -> Vec<Asked> {
        self.asked.locked().clone()
    }

    /// The test's cache folder.
    pub(crate) fn cache(&self) -> &std::path::Path {
        &self.cache
    }
}

impl Drop for FakeGateway {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.cache);
    }
}
