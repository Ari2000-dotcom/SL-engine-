//! The desk's database: Parquet files written and read through DuckDB, one folder per trading day
//! under `<root>/<YYYY-MM-DD>/`. Days are kept (optionally only the last N), so the books of earlier
//! days can be read back.
//!
//! Every file is ZSTD-compressed Parquet. During the day, event tables (orders, trades, ...) are
//! appended as small `table/part-*.parquet` files so a crash never corrupts earlier data; once a day
//! is over its parts are merged into one `table.parquet` at a higher compression level.
//! Snapshot tables are one file, rewritten atomically.

use chrono::{DateTime, Duration, FixedOffset, NaiveDate, Utc};
use duckdb::Connection;
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// Parquet settings for files written during the day: ZSTD at a level that is quick to write.
const LIVE_PARQUET: &str = "FORMAT PARQUET, COMPRESSION ZSTD, COMPRESSION_LEVEL 6";
/// Parquet settings for a finished day: written once, so it can spend time on a smaller file.
const SEALED_PARQUET: &str = "FORMAT PARQUET, COMPRESSION ZSTD, COMPRESSION_LEVEL 19, ROW_GROUP_SIZE 122880";

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("duckdb: {0}")]
    Db(#[from] duckdb::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
    #[error("unsafe path or table name: {0}")]
    BadName(String),
}

pub type Result<T> = std::result::Result<T, StoreError>;

/// The trading day a moment belongs to. The day flips at 08:30 IST, before the market opens,
/// so late-night and pre-open activity still belongs to the previous day.
pub fn trading_day(now: DateTime<Utc>) -> NaiveDate {
    let ist = FixedOffset::east_opt(5 * 3600 + 30 * 60).expect("valid offset");
    (now.with_timezone(&ist) - Duration::minutes(8 * 60 + 30)).date_naive()
}

pub struct DayStore {
    root: PathBuf,
    day: Mutex<NaiveDate>,
    conn: Mutex<Connection>,
    seq: AtomicU64,
    /// Keep this many trading days (today included). `None` keeps every day.
    keep_days: Option<u32>,
}

fn check_name(name: &str) -> Result<()> {
    let ok = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if ok { Ok(()) } else { Err(StoreError::BadName(name.to_string())) }
}

fn sql_path(p: &Path) -> Result<String> {
    let s = p.to_string_lossy().replace('\\', "/");
    if s.contains('\'') {
        return Err(StoreError::BadName(s));
    }
    Ok(s)
}

fn parse_day_dir(name: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(name, "%Y-%m-%d").ok()
}

fn parquet_files(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .map(|it| it.flatten().map(|e| e.path()).filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "parquet")).collect())
        .unwrap_or_default()
}

impl DayStore {
    /// Open the store and keep every day.
    pub fn open(root: impl Into<PathBuf>, now: DateTime<Utc>) -> Result<Self> {
        Self::open_with(root, now, None)
    }

    /// Open the store, keeping only the last `keep_days` trading days when given.
    pub fn open_with(root: impl Into<PathBuf>, now: DateTime<Utc>, keep_days: Option<u32>) -> Result<Self> {
        let root = root.into();
        fs::create_dir_all(&root)?;
        let store = DayStore {
            root,
            day: Mutex::new(trading_day(now)),
            conn: Mutex::new(Connection::open_in_memory()?),
            seq: AtomicU64::new(0),
            keep_days: keep_days.map(|k| k.max(1)),
        };
        fs::create_dir_all(store.day_dir())?;
        store.tidy_past_days()?;
        Ok(store)
    }

    pub fn today(&self) -> NaiveDate {
        *self.day.lock().expect("day lock")
    }

    pub fn day_dir(&self) -> PathBuf {
        self.dir_of(self.today())
    }

    fn dir_of(&self, day: NaiveDate) -> PathBuf {
        self.root.join(day.format("%Y-%m-%d").to_string())
    }

    /// Every stored trading day, newest first.
    pub fn days(&self) -> Result<Vec<NaiveDate>> {
        let mut out = Vec::new();
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                if let Some(d) = parse_day_dir(&entry.file_name().to_string_lossy()) {
                    out.push(d);
                }
            }
        }
        out.sort_unstable_by(|a, b| b.cmp(a));
        Ok(out)
    }

    /// Seal every earlier day that still has part files, and drop days past the retention window.
    /// Only folders whose name is a plain date are touched, so nothing else under the root can be removed.
    fn tidy_past_days(&self) -> Result<()> {
        let today = self.today();
        let oldest_kept = self.keep_days.map(|k| today - Duration::days(i64::from(k) - 1));
        for day in self.days()? {
            if oldest_kept.is_some_and(|o| day < o) {
                fs::remove_dir_all(self.dir_of(day))?;
            } else if day != today {
                self.seal_day(day)?;
            }
        }
        Ok(())
    }

    /// Merge a finished day's part files into one highly compressed `table.parquet` per table.
    /// Safe to run again: a table already merged has no parts left.
    pub fn seal_day(&self, day: NaiveDate) -> Result<()> {
        let dir = self.dir_of(day);
        if !dir.is_dir() {
            return Ok(());
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_string();
            if !entry.file_type()?.is_dir() || check_name(&name).is_err() {
                continue;
            }
            let parts = entry.path();
            if parquet_files(&parts).is_empty() {
                let _ = fs::remove_dir_all(&parts);
                continue;
            }
            let out = dir.join(format!("{name}.parquet"));
            let tmp = dir.join(format!("{name}.parquet.tmp"));
            // A file sealed earlier is folded in too, so nothing is lost if parts arrived after it.
            let mut sources = vec![format!("'{}/*.parquet'", sql_path(&parts)?)];
            if out.exists() {
                sources.push(format!("'{}'", sql_path(&out)?));
            }
            let sql = format!(
                "COPY (SELECT * FROM read_parquet([{}], union_by_name = true)) TO '{}' ({SEALED_PARQUET})",
                sources.join(", "),
                sql_path(&tmp)?
            );
            self.conn.lock().expect("conn lock").execute_batch(&sql)?;
            fs::rename(&tmp, &out)?;
            fs::remove_dir_all(&parts)?;
        }
        Ok(())
    }

    /// Roll to the new trading day if the clock crossed 08:30 IST. Returns true when it did.
    /// The day that just ended is sealed and days past the retention window are removed.
    pub fn rollover_if_needed(&self, now: DateTime<Utc>) -> Result<bool> {
        let today = trading_day(now);
        {
            let mut day = self.day.lock().expect("day lock");
            if *day == today {
                return Ok(false);
            }
            *day = today;
        }
        fs::create_dir_all(self.day_dir())?;
        self.tidy_past_days()?;
        Ok(true)
    }

    fn write_jsonl<T: Serialize>(&self, rows: &[T], path: &Path) -> Result<()> {
        let mut f = std::io::BufWriter::new(fs::File::create(path)?);
        for r in rows {
            serde_json::to_writer(&mut f, r)?;
            f.write_all(b"\n")?;
        }
        f.flush()?;
        Ok(())
    }

    /// `schema` is a DuckDB column list such as `{'id': 'VARCHAR', 'qty': 'BIGINT'}`. With one, every
    /// part file has exactly the same types; without, they are guessed from the rows.
    fn jsonl_to_parquet(&self, jsonl: &Path, out_tmp: &Path, schema: Option<&str>) -> Result<()> {
        let src = match schema {
            Some(cols) => format!("read_json('{}', format = 'newline_delimited', columns = {cols})", sql_path(jsonl)?),
            None => format!("read_json_auto('{}')", sql_path(jsonl)?),
        };
        let sql = format!("COPY (SELECT * FROM {src}) TO '{}' ({LIVE_PARQUET})", sql_path(out_tmp)?);
        self.conn.lock().expect("conn lock").execute_batch(&sql)?;
        Ok(())
    }

    /// Replace `<day>/<table>.parquet` with these rows. An empty slice removes the file so old
    /// rows cannot linger.
    pub fn write_snapshot<T: Serialize>(&self, table: &str, rows: &[T]) -> Result<()> {
        check_name(table)?;
        let dir = self.day_dir();
        fs::create_dir_all(&dir)?;
        let out = dir.join(format!("{table}.parquet"));
        if rows.is_empty() {
            let _ = fs::remove_file(&out);
            return Ok(());
        }
        let jsonl = dir.join(format!("{table}.jsonl.tmp"));
        let tmp = dir.join(format!("{table}.parquet.tmp"));
        self.write_jsonl(rows, &jsonl)?;
        let result = self.jsonl_to_parquet(&jsonl, &tmp, None);
        let _ = fs::remove_file(&jsonl);
        result?;
        fs::rename(&tmp, &out)?;
        Ok(())
    }

    /// Add rows as a new part file `<day>/<table>/part-N.parquet`, with column types guessed from the rows.
    pub fn append<T: Serialize>(&self, table: &str, rows: &[T]) -> Result<()> {
        self.append_parts(table, rows, None)
    }

    /// Add rows as a new part file with fixed column types (see `jsonl_to_parquet`).
    pub fn append_typed<T: Serialize>(&self, table: &str, rows: &[T], schema: &str) -> Result<()> {
        self.append_parts(table, rows, Some(schema))
    }

    fn next_part(&self, dir: &Path) -> (PathBuf, PathBuf) {
        let n = self.seq.fetch_add(1, Ordering::SeqCst);
        let stamp = Utc::now().timestamp_millis();
        (dir.join(format!("part-{stamp}-{n}.parquet.tmp")), dir.join(format!("part-{stamp}-{n}.parquet")))
    }

    fn append_parts<T: Serialize>(&self, table: &str, rows: &[T], schema: Option<&str>) -> Result<()> {
        check_name(table)?;
        if rows.is_empty() {
            return Ok(());
        }
        let dir = self.day_dir().join(table);
        fs::create_dir_all(&dir)?;
        let (tmp, out) = self.next_part(&dir);
        let jsonl = tmp.with_extension("jsonl");
        self.write_jsonl(rows, &jsonl)?;
        let result = self.jsonl_to_parquet(&jsonl, &tmp, schema);
        let _ = fs::remove_file(&jsonl);
        result?;
        fs::rename(&tmp, &out)?;
        Ok(())
    }

    /// How many part files today's `table` has.
    pub fn part_count(&self, table: &str) -> Result<usize> {
        check_name(table)?;
        Ok(parquet_files(&self.day_dir().join(table)).len())
    }

    /// Merge today's part files of `table` into one part, so a long day does not leave thousands
    /// of small files. The merged part is written before the old ones are removed.
    pub fn compact_today(&self, table: &str) -> Result<()> {
        check_name(table)?;
        let dir = self.day_dir().join(table);
        let olds = parquet_files(&dir);
        if olds.len() < 2 {
            return Ok(());
        }
        let list = olds.iter().map(|p| sql_path(p).map(|s| format!("'{s}'"))).collect::<Result<Vec<_>>>()?.join(", ");
        let (tmp, out) = self.next_part(&dir);
        let sql = format!("COPY (SELECT * FROM read_parquet([{list}], union_by_name = true)) TO '{}' ({LIVE_PARQUET})", sql_path(&tmp)?);
        self.conn.lock().expect("conn lock").execute_batch(&sql)?;
        fs::rename(&tmp, &out)?;
        for p in olds {
            fs::remove_file(p)?;
        }
        Ok(())
    }

    /// A `read_parquet(...)` expression for one table on one day (the sealed file, the day's parts,
    /// or both), or `None` when that day has no rows for it.
    pub fn source(&self, day: NaiveDate, table: &str) -> Result<Option<String>> {
        check_name(table)?;
        let dir = self.dir_of(day);
        let mut files = Vec::new();
        let sealed = dir.join(format!("{table}.parquet"));
        if sealed.is_file() {
            files.push(format!("'{}'", sql_path(&sealed)?));
        }
        let parts = dir.join(table);
        if !parquet_files(&parts).is_empty() {
            files.push(format!("'{}/*.parquet'", sql_path(&parts)?));
        }
        Ok((!files.is_empty()).then(|| format!("read_parquet([{}], union_by_name = true)", files.join(", "))))
    }

    /// Run a read-only query over today's files. Use `{day}` in the SQL for the day folder, for
    /// example `SELECT status, count(*) AS n FROM read_parquet('{day}/legs.parquet') GROUP BY 1`.
    pub fn query(&self, sql: &str) -> Result<Vec<serde_json::Value>> {
        let day = sql_path(&self.day_dir())?;
        self.query_params(&sql.replace("{day}", &day), &[])
    }

    /// Run a read-only query with `?` placeholders filled from `params` (always as text).
    pub fn query_params(&self, sql: &str, params: &[String]) -> Result<Vec<serde_json::Value>> {
        let wrapped = format!("SELECT to_json(t)::VARCHAR FROM ({sql}) t");
        let conn = self.conn.lock().expect("conn lock");
        let mut stmt = conn.prepare(&wrapped)?;
        let rows = stmt.query_map(duckdb::params_from_iter(params.iter()), |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(serde_json::from_str(&r?)?);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use serde::Serialize;

    #[derive(Serialize)]
    struct Row {
        symbol: String,
        status: String,
        qty: i64,
        tags: Vec<String>,
    }

    fn row(symbol: &str, status: &str, qty: i64) -> Row {
        Row { symbol: symbol.into(), status: status.into(), qty, tags: vec!["a".into(), "b".into()] }
    }

    fn scratch(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("slg-store-test-{name}-{}-{}", std::process::id(), Utc::now().timestamp_nanos_opt().unwrap_or(0)));
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn at(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        // Given in IST for readability.
        let ist = FixedOffset::east_opt(19800).unwrap();
        ist.with_ymd_and_hms(y, m, d, h, min, 0).unwrap().with_timezone(&Utc)
    }

    #[test]
    fn trading_day_flips_at_0830_ist() {
        assert_eq!(trading_day(at(2026, 11, 23, 8, 29)), NaiveDate::from_ymd_opt(2026, 11, 22).unwrap());
        assert_eq!(trading_day(at(2026, 11, 23, 8, 30)), NaiveDate::from_ymd_opt(2026, 11, 23).unwrap());
        assert_eq!(trading_day(at(2026, 11, 23, 23, 59)), NaiveDate::from_ymd_opt(2026, 11, 23).unwrap());
    }

    #[test]
    fn snapshot_round_trips_and_is_replaced() {
        let root = scratch("snap");
        let store = DayStore::open(&root, at(2026, 11, 23, 10, 0)).unwrap();
        store.write_snapshot("legs", &[row("X", "NO_SL", 75), row("Y", "PROTECTED", 150)]).unwrap();
        let r = store.query("SELECT status, qty, tags FROM read_parquet('{day}/legs.parquet') ORDER BY qty").unwrap();
        assert_eq!(r.len(), 2);
        assert_eq!(r[0]["status"], "NO_SL");
        assert_eq!(r[1]["qty"], 150);
        assert_eq!(r[0]["tags"].as_array().unwrap().len(), 2);

        store.write_snapshot("legs", &[row("Z", "TOO_FAR", 1)]).unwrap();
        let r = store.query("SELECT symbol FROM read_parquet('{day}/legs.parquet')").unwrap();
        assert_eq!(r.len(), 1);
        assert_eq!(r[0]["symbol"], "Z");

        store.write_snapshot::<Row>("legs", &[]).unwrap();
        assert!(!store.day_dir().join("legs.parquet").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn append_accumulates_parts() {
        let root = scratch("append");
        let store = DayStore::open(&root, at(2026, 11, 23, 10, 0)).unwrap();
        store.append("events", &[row("A", "NO_SL", 1)]).unwrap();
        store.append("events", &[row("B", "NO_SL", 2), row("C", "NO_SL", 3)]).unwrap();
        let r = store.query("SELECT count(*) AS n FROM read_parquet('{day}/events/*.parquet')").unwrap();
        assert_eq!(r[0]["n"], 3);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rollover_keeps_and_seals_the_finished_day() {
        let root = scratch("roll");
        let store = DayStore::open(&root, at(2026, 11, 23, 10, 0)).unwrap();
        store.append("events", &[row("A", "NO_SL", 1)]).unwrap();
        store.append("events", &[row("B", "NO_SL", 2)]).unwrap();
        let old_day = store.day_dir();
        fs::create_dir_all(root.join("not-a-date")).unwrap();

        assert!(!store.rollover_if_needed(at(2026, 11, 23, 15, 0)).unwrap());
        assert!(store.rollover_if_needed(at(2026, 11, 24, 8, 31)).unwrap());
        assert!(old_day.join("events.parquet").is_file(), "yesterday is merged into one file");
        assert!(!old_day.join("events").exists(), "and its parts are gone");
        let src = store.source(NaiveDate::from_ymd_opt(2026, 11, 23).unwrap(), "events").unwrap().unwrap();
        let r = store.query_params(&format!("SELECT count(*) AS n FROM {src}"), &[]).unwrap();
        assert_eq!(r[0]["n"], 2);
        assert_eq!(store.days().unwrap().len(), 2);
        assert!(root.join("not-a-date").exists(), "unrelated folders must be untouched");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn retention_drops_only_days_past_the_window() {
        let root = scratch("keep");
        fs::create_dir_all(root.join("2026-11-01")).unwrap();
        fs::create_dir_all(root.join("2026-11-22")).unwrap();
        let store = DayStore::open_with(&root, at(2026, 11, 23, 10, 0), Some(5)).unwrap();
        assert!(!root.join("2026-11-01").exists());
        assert!(root.join("2026-11-22").exists());
        assert!(store.day_dir().exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn typed_parts_compact_into_one_and_filter_with_params() {
        let root = scratch("typed");
        let store = DayStore::open(&root, at(2026, 11, 23, 10, 0)).unwrap();
        let schema = "{'symbol': 'VARCHAR', 'status': 'VARCHAR', 'qty': 'BIGINT', 'tags': 'VARCHAR[]'}";
        for i in 0..5 {
            store.append_typed("orders", &[row(&format!("S{i}"), "OPEN", i)], schema).unwrap();
        }
        assert_eq!(store.part_count("orders").unwrap(), 5);
        store.compact_today("orders").unwrap();
        assert_eq!(store.part_count("orders").unwrap(), 1);
        let src = store.source(store.today(), "orders").unwrap().unwrap();
        let r = store.query_params(&format!("SELECT qty FROM {src} WHERE symbol = ?"), &["S3".into()]).unwrap();
        assert_eq!(r.len(), 1);
        assert_eq!(r[0]["qty"], 3);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_unsafe_table_names() {
        let root = scratch("names");
        let store = DayStore::open(&root, at(2026, 11, 23, 10, 0)).unwrap();
        assert!(store.write_snapshot("../evil", &[row("X", "A", 1)]).is_err());
        assert!(store.append("a'b", &[row("X", "A", 1)]).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
