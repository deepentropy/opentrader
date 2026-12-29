/*
 * Daily screener state — the history-derived values the gateway builds once
 * per day for every ticker (contract v1: deepentropy/gateway#1).
 *
 * `GET <gateway>/screener/v1/state` returns, for the last closed session D,
 * one column per state key: indicator values at the close of D plus the
 * small carry-over each live value needs (see `fields.rs`). The app joins it
 * with the live snapshot, so a history filter such as `close > EMA200` costs
 * one multiply-add per ticker instead of a history download.
 *
 * Until the gateway serves the endpoint (404), the state is `None` and every
 * state field reads as null ("—" in the table).
 */
use crate::data::gateway::{self, NO_TOKEN};
use crate::screener::progress::{self, Download};
use anyhow::{anyhow, Context, Result};
use chrono::NaiveDate;
use serde::de::{SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;

/// Contract version the app reads. A file with another version is ignored.
pub const STATE_VERSION: u32 = 1;

/// The values of a numeric column, NaN where the ticker has none. The state holds hundreds of columns of the whole
/// market: eight bytes a value and not the sixteen of an `Option<f64>`, and a copy of the state (the custom lengths')
/// shares them.
#[derive(Clone, Debug)]
pub struct NumColumn(Arc<[f64]>);

impl NumColumn {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn get(&self, i: usize) -> Option<f64> {
        self.0.get(i).copied().filter(|v| v.is_finite())
    }
}

impl FromIterator<Option<f64>> for NumColumn {
    fn from_iter<I: IntoIterator<Item = Option<f64>>>(values: I) -> Self {
        Self(values.into_iter().map(|v| v.unwrap_or(f64::NAN)).collect())
    }
}

impl<'de> Deserialize<'de> for NumColumn {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Values;
        impl<'de> Visitor<'de> for Values {
            type Value = NumColumn;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a list of numbers and nulls")
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<NumColumn, A::Error> {
                let mut out: Vec<f64> = Vec::new();
                while let Some(v) = seq.next_element::<Option<f64>>()? {
                    out.push(v.unwrap_or(f64::NAN));
                }
                Ok(NumColumn(out.into()))
            }
        }
        d.deserialize_seq(Values)
    }
}

/// The values of a text column. A column repeats a few of them (sector, country): each is kept once.
#[derive(Clone, Debug)]
pub struct TextColumn(Arc<[Option<Arc<str>>]>);

impl TextColumn {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn get(&self, i: usize) -> Option<&str> {
        self.0.get(i)?.as_deref()
    }
}

/// `value` as the copy of it already in `kept`, else a new one.
fn kept_once(kept: &mut HashSet<Arc<str>>, value: &str) -> Arc<str> {
    if let Some(v) = kept.get(value) {
        return v.clone();
    }
    let v: Arc<str> = value.into();
    kept.insert(v.clone());
    v
}

impl<'a> FromIterator<Option<&'a str>> for TextColumn {
    fn from_iter<I: IntoIterator<Item = Option<&'a str>>>(values: I) -> Self {
        let mut kept = HashSet::new();
        Self(values.into_iter().map(|v| v.map(|v| kept_once(&mut kept, v))).collect())
    }
}

impl<'de> Deserialize<'de> for TextColumn {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Values;
        impl<'de> Visitor<'de> for Values {
            type Value = TextColumn;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a list of texts and nulls")
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<TextColumn, A::Error> {
                let mut kept = HashSet::new();
                let mut out: Vec<Option<Arc<str>>> = Vec::new();
                while let Some(v) = seq.next_element::<Option<std::borrow::Cow<str>>>()? {
                    out.push(v.map(|v| kept_once(&mut kept, &v)));
                }
                Ok(TextColumn(out.into()))
            }
        }
        d.deserialize_seq(Values)
    }
}

fn shared_list<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<Arc<[String]>, D::Error> {
    Ok(Vec::<String>::deserialize(d)?.into())
}

#[derive(Clone, Deserialize)]
pub struct StateFile {
    pub version: u32,
    /// New York date of the last close the values include (D).
    pub asof: NaiveDate,
    #[serde(deserialize_with = "shared_list")]
    pub tickers: Arc<[String]>,
    /// Numeric columns, one value per ticker (null = not enough history).
    #[serde(default)]
    pub num: HashMap<String, NumColumn>,
    /// Text columns (sector, industry), one value per ticker.
    #[serde(default)]
    pub text: HashMap<String, TextColumn>,
}

impl StateFile {
    fn check(&self) -> Result<()> {
        if self.version != STATE_VERSION {
            return Err(anyhow!("screener state version {} (app reads {STATE_VERSION})", self.version));
        }
        let n = self.tickers.len();
        for (k, col) in &self.num {
            if col.len() != n {
                return Err(anyhow!("screener state column {k}: {} values for {n} tickers", col.len()));
            }
        }
        for (k, col) in &self.text {
            if col.len() != n {
                return Err(anyhow!("screener state column {k}: {} values for {n} tickers", col.len()));
            }
        }
        Ok(())
    }

    /// Ticker -> row index.
    pub fn index(&self) -> HashMap<&str, usize> {
        self.tickers.iter().enumerate().map(|(i, t)| (t.as_str(), i)).collect()
    }

    pub fn num(&self, key: &str, i: usize) -> Option<f64> {
        self.num.get(key)?.get(i)
    }

    pub fn text(&self, key: &str, i: usize) -> Option<&str> {
        self.text.get(key)?.get(i)
    }
}

fn cache_path() -> PathBuf {
    crate::data::cache_root().join("screener_state.json")
}

/// The session of the state on disk, read from the start of the file (`{"version":1,"asof":"…"`) without parsing
/// its tens of megabytes.
pub fn cached_asof() -> Option<NaiveDate> {
    let mut head = [0u8; 128];
    let n = std::fs::File::open(cache_path()).ok()?.read(&mut head).ok()?;
    asof_of(&head[..n])
}

fn asof_of(head: &[u8]) -> Option<NaiveDate> {
    let text = std::str::from_utf8(head).ok()?;
    let at = text.find("\"asof\"")? + 6;
    let rest = text[at..].trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    NaiveDate::parse_from_str(rest.get(..10)?, "%Y-%m-%d").ok()
}

/// The state saved by the last successful fetch, if readable.
pub fn read_cache() -> Option<StateFile> {
    let bytes = std::fs::read(cache_path()).ok()?;
    let s: StateFile = serde_json::from_slice(&bytes).ok()?;
    s.check().ok()?;
    Some(s)
}

/// A client that leaves the body compressed: the bytes read then match the size the answer tells, for the
/// download progress.
fn raw_http() -> reqwest::Client {
    static CLIENT: crate::net::SharedClient = crate::net::SharedClient::new(|b| {
        crate::net::notice_lost(b, &crate::net::GATEWAY_PATIENCE).no_gzip().user_agent(gateway::user_agent())
    });
    CLIENT.get()
}

/// One state download at a time: the background prefetch and an opened panel would otherwise both download it.
static FETCHING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A state of session `expected` (or newer): the copy on disk when it already is (another download just wrote it),
/// else a download. `Ok(None)` when the gateway has nothing newer than `have` (the session of the state held).
pub async fn fetch_unless_cached(d: Option<&Download>, have: Option<NaiveDate>, expected: Option<NaiveDate>) -> Result<Option<StateFile>> {
    let _one = FETCHING.lock().await;
    let on_disk = cached_asof();
    if on_disk.is_some() && on_disk >= expected && on_disk > have {
        if let Some(s) = tokio::task::spawn_blocking(read_cache).await.ok().flatten() {
            return Ok(Some(s));
        }
    }
    fetch(d, have.max(on_disk)).await
}

/// Fetch the state from the gateway, counting its bytes on `d`. `Ok(None)` when the gateway does not
/// serve it (404) or serves the session `have` already held (304). The raw body is cached on disk for the next
/// start.
pub async fn fetch(d: Option<&Download>, have: Option<NaiveDate>) -> Result<Option<StateFile>> {
    let token = gateway::data_token().await.context(NO_TOKEN)?;
    let url = format!("{}/screener/v1/state", gateway::origin());
    let mut req = raw_http().get(&url).bearer_auth(token).header(reqwest::header::ACCEPT_ENCODING, "gzip");
    // The gateway tags the state with its session: the same session again is answered without a body.
    if let Some(day) = have {
        req = req.header(reqwest::header::IF_NONE_MATCH, format!("\"{day}\""));
    }
    let resp = req.send().await.context("screener state request")?;
    let status = resp.status();
    if status == reqwest::StatusCode::NOT_FOUND || status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(anyhow!("screener state {status}"));
    }
    if let Some(d) = d {
        d.set_total(resp.content_length());
    }
    let gzipped = resp.headers().get(reqwest::header::CONTENT_ENCODING).is_some_and(|v| v == "gzip");
    let body = progress::read_body(resp, d, "screener state").await?;
    // Tens of megabytes to unpack, parse and write: off the async threads.
    let s = tokio::task::spawn_blocking(move || read_answer(body, gzipped)).await.context("screener state: read task")??;
    Ok(Some(s))
}

/// The state of an answer's body, also kept on disk for the next start.
fn read_answer(body: Vec<u8>, gzipped: bool) -> Result<StateFile> {
    let bytes = if gzipped {
        let mut out = Vec::new();
        flate2::read::GzDecoder::new(&body[..]).read_to_end(&mut out).context("screener state: gunzip")?;
        out
    } else {
        body
    };
    let s: StateFile = serde_json::from_slice(&bytes).context("screener state: parse json")?;
    s.check()?;
    let _ = crate::files::write_atomic(&cache_path(), &bytes);
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_read_with_their_gaps_and_repeated_texts_once() {
        let s: StateFile = serde_json::from_str(
            r#"{"version":1,"asof":"2026-11-25","tickers":["A","B","C"],"num":{"close":[1.5,null,3]},"text":{"sector":["Energy",null,"Energy"]}}"#,
        )
        .unwrap();
        s.check().unwrap();
        assert_eq!((0..4).map(|i| s.num("close", i)).collect::<Vec<_>>(), [Some(1.5), None, Some(3.0), None]);
        assert_eq!((0..4).map(|i| s.text("sector", i)).collect::<Vec<_>>(), [Some("Energy"), None, Some("Energy"), None]);
        let kept = &s.text["sector"].0;
        assert!(Arc::ptr_eq(kept[0].as_ref().unwrap(), kept[2].as_ref().unwrap()));
        // A copy shares the columns.
        assert!(Arc::ptr_eq(&s.num["close"].0, &s.clone().num["close"].0));
    }

    #[test]
    fn asof_from_the_file_head() {
        let d = NaiveDate::from_ymd_opt(2026, 11, 25);
        assert_eq!(asof_of(br#"{"version":1,"asof":"2026-11-25","next":"2026-11-27","tickers":["A""#), d);
        assert_eq!(asof_of(br#"{ "version": 1, "asof" : "2026-11-25" }"#), d);
        // A head cut inside the date, or none: no session.
        assert_eq!(asof_of(br#"{"version":1,"asof":"2026-11"#), None);
        assert_eq!(asof_of(b""), None);
    }

    /// What a fetch does with the answers that carry no state (a local listener stands for the gateway).
    #[tokio::test]
    async fn fetch_without_a_state_to_read() {
        use crate::data::test_gateway::{Answer, FakeGateway};
        let gw = FakeGateway::start(vec![Answer::status(404), Answer::status(403), Answer::status(304), Answer::status(500), Answer::ok("not a state")]).await;
        let held = NaiveDate::from_ymd_opt(2026, 11, 25);
        gw.run(async {
            // Not served, not to this plan, or the session already held: none.
            assert!(fetch(None, None).await.is_ok_and(|s| s.is_none()));
            assert!(fetch(None, None).await.is_ok_and(|s| s.is_none()));
            assert!(fetch(None, held).await.is_ok_and(|s| s.is_none()));
            // A failing gateway and a body that is not a state are errors.
            assert!(fetch(None, held).await.is_err());
            assert!(fetch(None, None).await.is_err());
        })
        .await;
        let asked = gw.asked();
        assert_eq!(asked.len(), 5);
        assert!(asked.iter().all(|a| a.path == "/screener/v1/state" && a.header("authorization") == Some("Bearer test-token")));
        // The body is asked compressed, and the session held goes as the ETag.
        assert!(asked.iter().all(|a| a.header("accept-encoding") == Some("gzip")));
        let etags: Vec<Option<&str>> = asked.iter().map(|a| a.header("if-none-match")).collect();
        assert_eq!(etags, [None, None, Some("\"2026-11-25\""), Some("\"2026-11-25\""), None]);
    }
}
