/*
 * Imported bar series ("LOCAL:<NAME>" symbols, #266): bars the user loaded
 * from CSV files, kept in a folder of the host (the desktop app:
 * `<app data>/local-series/`). A series holds one bar file per bar size
 * (#431: recent minute bars and years of daily bars under one symbol), each
 * two files: `<NAME>@<BASE>.json` (its description, time zone, bar size…)
 * and `<NAME>@<BASE>.bin` (the bars as little-endian f64 rows: time, open,
 * high, low, close, volume). A series stored before had one bar size, in
 * `<NAME>.json` and `<NAME>.bin`: read as it is, it moves to the current
 * naming when the series is next written. The window parses the files and
 * serves the bars; this module only stores them.
 */
use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// Values per bar row: time, open, high, low, close, volume.
const ROW: usize = 6;
/// At most 5 million bars per series (about 240 MB on disk).
const MAX_BARS: usize = 5_000_000;

/// What the app knows of one bar size of an imported series besides its bars.
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalSeries {
    /// Ticker part of the symbol: `^[A-Z0-9._-]{1,42}$`.
    pub name: String,
    pub description: String,
    /// IANA zone of the bars' days and of times written without an offset.
    pub timezone: String,
    /// Bar size of the file, as an interval id ("1D", "5", "1S", "1W", "1M"…).
    pub base: String,
    /// Price grid: 10^decimals.
    pub pricescale: u32,
    /// The file has a volume column.
    pub has_volume: bool,
    /// Bar count and first / last bar time (UNIX seconds).
    pub bars: u32,
    pub first: f64,
    pub last: f64,
    /// When it was imported (UNIX ms).
    pub imported: f64,
    /// The file of a synced folder it comes from (#267); none for a series
    /// imported by hand, which folder syncs leave alone.
    #[serde(default)]
    pub source: Option<LocalSource>,
}

/// The file a series was read from, as it was then: a sync reads the file
/// again only when its size or modification time changed.
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalSource {
    /// The folder, as the user picked it.
    pub folder: String,
    /// The file's name in it.
    pub file: String,
    /// Modification time (UNIX ms) and size in bytes.
    pub mtime: f64,
    pub size: f64,
}

/// A file of a synced folder: its name, modification time (UNIX ms) and size.
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderFile {
    pub file: String,
    pub mtime: f64,
    pub size: f64,
}

/// Files a folder sync reads: bars (.csv, .tsv) and Pine Seeds symbol_info (.json).
fn folder_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".csv", ".tsv", ".json"].iter().any(|ext| lower.len() > ext.len() && lower.ends_with(ext))
}

/// The bar and symbol_info files at the top of a folder (not its subfolders),
/// by name. Only the directory is read, not the files.
pub fn scan_folder(folder: &Path) -> Result<Vec<FolderFile>> {
    let entries = std::fs::read_dir(folder).map_err(|e| with_path(&e, &folder.display()))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        if !folder_file(&name) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0.0, |d| d.as_millis() as f64);
        out.push(FolderFile { file: name, mtime, size: meta.len() as f64 });
    }
    out.sort_by(|a, b| a.file.cmp(&b.file));
    Ok(out)
}

/// The text of one file [`scan_folder`] lists (a bare file name: no path).
/// Bytes that are not UTF-8 are replaced; a byte order mark is dropped.
pub fn read_folder_file(folder: &Path, file: &str) -> Result<String> {
    if file.contains(['/', '\\']) || !folder_file(file) {
        return Err(Error::invalid(format!("not a file of the folder: {file}")));
    }
    let bytes = std::fs::read(folder.join(file)).map_err(|e| with_path(&e, &file))?;
    let text = String::from_utf8_lossy(&bytes);
    Ok(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
}

/// Ticker names a series may take (they are also its file names).
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 42
        && name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
}

fn check_name(name: &str) -> Result<()> {
    if valid_name(name) {
        Ok(())
    } else {
        Err(Error::invalid(format!("invalid series name: {name} (A-Z, 0-9, '.', '_' or '-', at most 42)")))
    }
}

/// Bar sizes a file may have: a count and a unit letter, none for minutes.
fn valid_base(base: &str) -> bool {
    let digits = base.strip_suffix(['S', 'D', 'W', 'M']).unwrap_or(base);
    !digits.is_empty() && digits.len() <= 5 && digits.bytes().all(|b| b.is_ascii_digit())
}

fn check_base(base: &str) -> Result<()> {
    if valid_base(base) {
        Ok(())
    } else {
        Err(Error::invalid(format!("invalid bar size: {base}")))
    }
}

/// A file error named by its path, of the same kind.
fn with_path(e: &std::io::Error, path: &dyn std::fmt::Display) -> Error {
    match Error::from(e) {
        Error::NotFound(_) => Error::not_found(format!("{path}: {e}")),
        _ => Error::io(format!("{path}: {e}")),
    }
}

/// File name, without extension, of one bar size of a series.
fn stem_of(name: &str, base: &str) -> String {
    format!("{name}@{base}")
}

/// A stored bar size: its description and the file name it is under.
struct Stored {
    meta: LocalSeries,
    stem: String,
}

/// Every stored bar size, by name then bar size; of two files holding the
/// same series and bar size, the one of the current naming.
fn stored(dir: &Path) -> Result<Vec<Stored>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut out: Vec<Stored> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
        // A file another program left there, or one cut short: skipped.
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let Ok(meta) = serde_json::from_str::<LocalSeries>(&text) else { continue };
        let named = stem == meta.name || stem == stem_of(&meta.name, &meta.base);
        if named && valid_name(&meta.name) && valid_base(&meta.base) && dir.join(format!("{stem}.bin")).exists() {
            out.push(Stored { meta, stem });
        }
    }
    out.sort_by(|a, b| (&a.meta.name, &a.meta.base, a.stem == a.meta.name).cmp(&(&b.meta.name, &b.meta.base, b.stem == b.meta.name)));
    out.dedup_by(|b, a| a.meta.name == b.meta.name && a.meta.base == b.meta.base);
    Ok(out)
}

/// The stored bar sizes of every series, by name then bar size.
pub fn list(dir: &Path) -> Result<Vec<LocalSeries>> {
    Ok(stored(dir)?.into_iter().map(|s| s.meta).collect())
}

/// Remove the two files of a stem (no error when they are gone).
fn remove_stem(dir: &Path, stem: &str) -> Result<()> {
    for ext in ["json", "bin"] {
        match std::fs::remove_file(dir.join(format!("{stem}.{ext}"))) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

/// Store one bar size of a series, replacing the bars of that size; its
/// other bar sizes stay. `rows` holds the bars as [`ROW`] values each,
/// time-ascending.
pub fn save(dir: &Path, meta: &LocalSeries, rows: &[f64]) -> Result<()> {
    check_name(&meta.name)?;
    check_base(&meta.base)?;
    if !rows.len().is_multiple_of(ROW) {
        return Err(Error::invalid("bars must have 6 values each"));
    }
    if rows.len() / ROW > MAX_BARS {
        return Err(Error::invalid(format!("more than {MAX_BARS} bars")));
    }
    std::fs::create_dir_all(dir)?;
    let mut bytes = Vec::with_capacity(rows.len() * 8);
    for v in rows {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    let stem = stem_of(&meta.name, &meta.base);
    // Bars first, description last: a bar size is listed only once both exist. Each file is replaced whole: a full disk
    // or a crash leaves the bars stored before.
    crate::files::write_atomic(&dir.join(format!("{stem}.bin")), &bytes)?;
    write_meta(dir, &stem, meta)?;
    // The series' file of the old naming: the same bar size is replaced,
    // another one moves to the current naming.
    if let Some(old) = old_file(dir, &meta.name) {
        if old.meta.base == meta.base {
            remove_stem(dir, &old.stem)?;
        } else {
            move_stem(dir, &old, &meta.name)?;
        }
    }
    Ok(())
}

/// The file of a series under the old naming (`<NAME>.json`), if any.
fn old_file(dir: &Path, name: &str) -> Option<Stored> {
    let text = std::fs::read_to_string(dir.join(format!("{name}.json"))).ok()?;
    let meta = serde_json::from_str::<LocalSeries>(&text).ok()?;
    (meta.name == name && valid_base(&meta.base) && dir.join(format!("{name}.bin")).exists()).then(|| Stored { meta, stem: name.to_string() })
}

fn write_meta(dir: &Path, stem: &str, meta: &LocalSeries) -> Result<()> {
    let json = serde_json::to_string_pretty(meta).map_err(|e| Error::invalid(e.to_string()))?;
    Ok(crate::files::write_atomic(&dir.join(format!("{stem}.json")), json.as_bytes())?)
}

/// Store a bar size under the series name `to` (the same name: moved to the
/// current naming).
fn move_stem(dir: &Path, from: &Stored, to: &str) -> Result<()> {
    let mut meta = from.meta.clone();
    meta.name = to.to_string();
    let target = stem_of(to, &meta.base);
    std::fs::rename(dir.join(format!("{}.bin", from.stem)), dir.join(format!("{target}.bin")))?;
    write_meta(dir, &target, &meta)?;
    Ok(std::fs::remove_file(dir.join(format!("{}.json", from.stem)))?)
}

/// The bars of one bar size of a series, [`ROW`] values each.
pub fn read(dir: &Path, name: &str, base: &str) -> Result<Vec<f64>> {
    check_name(name)?;
    check_base(base)?;
    let Some(s) = stored(dir)?.into_iter().find(|s| s.meta.name == name && s.meta.base == base) else {
        return Err(Error::not_found(format!("no {base} bars of {name}")));
    };
    let bytes = std::fs::read(dir.join(format!("{}.bin", s.stem)))?;
    if !bytes.len().is_multiple_of(ROW * 8) {
        return Err(Error::io(format!("the bars of {name} are damaged")));
    }
    Ok(bytes.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect())
}

/// Remove one bar size of a series, or the whole series when `base` is none
/// (no error when it is already gone).
pub fn delete(dir: &Path, name: &str, base: Option<&str>) -> Result<()> {
    check_name(name)?;
    let mut all = stored(dir)?;
    // A file of the old naming hidden by one of the current naming goes too.
    all.extend(old_file(dir, name));
    for s in all {
        if s.meta.name == name && base.is_none_or(|b| b == s.meta.base) {
            remove_stem(dir, &s.stem)?;
        }
    }
    Ok(())
}

/// Give a series, every bar size of it, another name (an error when that
/// name is taken).
pub fn rename(dir: &Path, from: &str, to: &str) -> Result<()> {
    check_name(from)?;
    check_name(to)?;
    if from == to {
        return Ok(());
    }
    let all = stored(dir)?;
    if all.iter().any(|s| s.meta.name == to) {
        return Err(Error::invalid(format!("a series named {to} exists")));
    }
    let mine: Vec<&Stored> = all.iter().filter(|s| s.meta.name == from).collect();
    if mine.is_empty() {
        return Err(Error::not_found(format!("no series named {from}")));
    }
    for s in mine {
        move_stem(dir, s, to)?;
    }
    // What the old naming still holds (hidden by a file of the current naming).
    delete(dir, from, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(name: &str) -> LocalSeries {
        LocalSeries {
            name: name.into(),
            description: "Test".into(),
            timezone: "Etc/UTC".into(),
            base: "1D".into(),
            pricescale: 100,
            has_volume: true,
            bars: 2,
            first: 86400.0,
            last: 172800.0,
            imported: 0.0,
            source: None,
        }
    }

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("ot-local-series-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn names() {
        assert!(valid_name("BTC_DEV-1.A"));
        assert!(!valid_name("btc"));
        assert!(!valid_name("../X"));
        assert!(!valid_name(""));
        assert!(!valid_name(&"A".repeat(43)));
        for ok in ["1D", "5", "30S", "1W", "1M", "1440"] {
            assert!(valid_base(ok), "{ok}");
        }
        for bad in ["", "D", "1X", "../1", "1DD", "123456"] {
            assert!(!valid_base(bad), "{bad}");
        }
    }

    fn with_base(name: &str, base: &str) -> LocalSeries {
        LocalSeries { base: base.into(), ..meta(name) }
    }

    #[test]
    fn save_list_read_rename_delete() {
        let dir = temp_dir("roundtrip");
        assert!(list(&dir).unwrap().is_empty());
        let rows = [86400.0, 1.0, 2.0, 0.5, 1.5, 10.0, 172800.0, 1.5, 2.5, 1.0, 2.0, 0.0];
        save(&dir, &meta("ABC"), &rows).unwrap();
        assert_eq!(list(&dir).unwrap(), vec![meta("ABC")]);
        assert_eq!(read(&dir, "ABC", "1D").unwrap(), rows);
        save(&dir, &meta("ZZZ"), &rows).unwrap();
        assert!(rename(&dir, "ABC", "ZZZ").is_err());
        rename(&dir, "ABC", "DEF").unwrap();
        let names: Vec<String> = list(&dir).unwrap().into_iter().map(|m| m.name).collect();
        assert_eq!(names, ["DEF", "ZZZ"]);
        assert_eq!(read(&dir, "DEF", "1D").unwrap(), rows);
        delete(&dir, "DEF", None).unwrap();
        delete(&dir, "DEF", None).unwrap();
        assert_eq!(list(&dir).unwrap().len(), 1);
        assert!(save(&dir, &meta("BAD"), &rows[..5]).is_err());
        assert!(save(&dir, &with_base("BAD", "../x"), &rows).is_err());
        assert!(read(&dir, "../ZZZ", "1D").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bar_sizes_of_a_series() {
        let dir = temp_dir("sizes");
        let daily = [86400.0, 1.0, 2.0, 0.5, 1.5, 10.0];
        let minutes = [172800.0, 1.5, 2.5, 1.0, 2.0, 0.0, 173700.0, 2.0, 2.5, 1.5, 2.5, 0.0];
        save(&dir, &meta("ABC"), &daily).unwrap();
        save(&dir, &with_base("ABC", "15"), &minutes).unwrap();
        let bases: Vec<String> = list(&dir).unwrap().into_iter().map(|m| m.base).collect();
        assert_eq!(bases, ["15", "1D"]);
        assert_eq!(read(&dir, "ABC", "1D").unwrap(), daily);
        assert_eq!(read(&dir, "ABC", "15").unwrap(), minutes);
        assert!(read(&dir, "ABC", "5").is_err());
        // The same bar size again replaces only its bars.
        save(&dir, &meta("ABC"), &minutes[..6]).unwrap();
        assert_eq!(read(&dir, "ABC", "1D").unwrap(), minutes[..6]);
        assert_eq!(list(&dir).unwrap().len(), 2);
        rename(&dir, "ABC", "DEF").unwrap();
        let all: Vec<(String, String)> = list(&dir).unwrap().into_iter().map(|m| (m.name, m.base)).collect();
        assert_eq!(all, [("DEF".to_string(), "15".to_string()), ("DEF".to_string(), "1D".to_string())]);
        delete(&dir, "DEF", Some("15")).unwrap();
        assert_eq!(list(&dir).unwrap(), vec![meta("DEF")]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The stored files are replaced, never written into: a second name of each (a hard link) keeps what was there, as
    /// the stored bars do when a write stops part way.
    #[test]
    fn saving_over_a_series_does_not_write_into_its_files() {
        let dir = temp_dir("replace");
        let before = [86400.0, 1.0, 2.0, 0.5, 1.5, 10.0];
        let after = [86400.0, 3.0, 4.0, 2.5, 3.5, 20.0];
        save(&dir, &meta("ABC"), &before).unwrap();
        let kept: Vec<(std::path::PathBuf, Vec<u8>)> = ["bin", "json"]
            .iter()
            .map(|ext| {
                let (file, link) = (dir.join(format!("ABC@1D.{ext}")), dir.join(format!("before.{ext}.link")));
                std::fs::hard_link(&file, &link).unwrap();
                (link, std::fs::read(&file).unwrap())
            })
            .collect();
        save(&dir, &LocalSeries { description: "Changed".into(), ..meta("ABC") }, &after).unwrap();
        assert_eq!(read(&dir, "ABC", "1D").unwrap(), after);
        for (link, bytes) in kept {
            assert_eq!(std::fs::read(&link).unwrap(), bytes, "{}", link.display());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn series_of_the_old_naming() {
        let dir = temp_dir("old");
        std::fs::create_dir_all(&dir).unwrap();
        let daily = [86400.0, 1.0, 2.0, 0.5, 1.5, 10.0];
        let old = |name: &str| {
            std::fs::write(dir.join(format!("{name}.bin")), daily.iter().flat_map(|v: &f64| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
            write_meta(&dir, name, &meta(name)).unwrap();
        };
        old("ABC");
        assert_eq!(list(&dir).unwrap(), vec![meta("ABC")]);
        assert_eq!(read(&dir, "ABC", "1D").unwrap(), daily);
        // Another bar size: the old file moves to the current naming.
        save(&dir, &with_base("ABC", "15"), &daily).unwrap();
        assert!(!dir.join("ABC.json").exists() && dir.join("ABC@1D.bin").exists());
        assert_eq!(list(&dir).unwrap().len(), 2);
        // The same bar size: the old file goes.
        old("XYZ");
        save(&dir, &meta("XYZ"), &daily).unwrap();
        assert!(!dir.join("XYZ.json").exists() && !dir.join("XYZ.bin").exists());
        assert_eq!(read(&dir, "XYZ", "1D").unwrap(), daily);
        old("OLD");
        rename(&dir, "OLD", "NEW").unwrap();
        assert!(!dir.join("OLD.json").exists());
        assert_eq!(read(&dir, "NEW", "1D").unwrap(), daily);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn older_description_reads_without_source() {
        let text = r#"{"name":"A","description":"","timezone":"Etc/UTC","base":"1D","pricescale":100,"hasVolume":false,"bars":1,"first":0,"last":0,"imported":0}"#;
        assert_eq!(serde_json::from_str::<LocalSeries>(text).unwrap().source, None);
    }

    #[test]
    fn folder_scan_and_read() {
        let dir = temp_dir("folder");
        std::fs::create_dir_all(dir.join("sub.csv")).unwrap();
        std::fs::write(dir.join("b.csv"), "\u{feff}time,close\n1,2\n").unwrap();
        std::fs::write(dir.join("a.TSV"), "x").unwrap();
        std::fs::write(dir.join("symbol_info.json"), "{}").unwrap();
        std::fs::write(dir.join("README.md"), "x").unwrap();
        let files: Vec<String> = scan_folder(&dir).unwrap().into_iter().map(|f| f.file).collect();
        assert_eq!(files, ["a.TSV", "b.csv", "symbol_info.json"]);
        assert_eq!(read_folder_file(&dir, "b.csv").unwrap(), "time,close\n1,2\n");
        assert!(read_folder_file(&dir, "README.md").is_err());
        assert!(read_folder_file(&dir, "../b.csv").is_err());
        assert!(scan_folder(&dir.join("missing")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
