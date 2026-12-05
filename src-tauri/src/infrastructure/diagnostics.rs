use std::{
    fmt,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use file_rotate::{compression::Compression, suffix::AppendCount, ContentLimit, FileRotate};
use serde::Serialize;
use serde_json::Value;
use thiserror::Error;
use tracing_subscriber::fmt::MakeWriter;

const LOG_FILE: &str = "shadow-hub.jsonl";
const MAX_LOG_BYTES: usize = 1_048_576;
const ROTATED_LOG_FILES: usize = 3;
const REDACTED: &str = "[REDACTED]";
const MAX_LOG_PAGE_SIZE: u32 = 100;
const MAX_LOG_FILES: usize = ROTATED_LOG_FILES + 1;
const MAX_LOG_FILE_READ_BYTES: u64 = MAX_LOG_BYTES as u64 * 2;
const MAX_DISPLAY_TEXT_CHARS: usize = 1_000;

#[derive(Debug, Error)]
pub enum DiagnosticsError {
    #[error("could not open the diagnostics log at {path}: {source}")]
    OpenLog {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("could not install structured diagnostics: {0}")]
    Install(String),
}

/// Wrapper for values that must never be emitted into logs.
pub struct Sensitive<T> {
    _value: T,
}

impl<T> Sensitive<T> {
    pub fn new(value: T) -> Self {
        Self { _value: value }
    }
}

impl<T> fmt::Display for Sensitive<T> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(REDACTED)
    }
}

impl<T> fmt::Debug for Sensitive<T> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(REDACTED)
    }
}

#[derive(Clone)]
struct RotatingWriter {
    inner: Arc<Mutex<FileRotate<AppendCount>>>,
}

impl RotatingWriter {
    fn new(path: PathBuf, max_bytes: usize, rotated_files: usize) -> Self {
        Self {
            inner: Arc::new(Mutex::new(FileRotate::new(
                path,
                AppendCount::new(rotated_files),
                ContentLimit::BytesSurpassed(max_bytes),
                Compression::None,
                None,
            ))),
        }
    }
}

impl Write for RotatingWriter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.inner
            .lock()
            .map_err(|_| io::Error::other("diagnostics writer lock was poisoned"))?
            .write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner
            .lock()
            .map_err(|_| io::Error::other("diagnostics writer lock was poisoned"))?
            .flush()
    }
}

impl<'writer> MakeWriter<'writer> for RotatingWriter {
    type Writer = Self;

    fn make_writer(&'writer self) -> Self::Writer {
        self.clone()
    }
}

#[derive(Clone)]
pub struct DiagnosticsLogReader {
    directory: PathBuf,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticLogPage {
    pub entries: Vec<DiagnosticLogEntry>,
    pub next_cursor: Option<String>,
    pub malformed_entries_skipped: u64,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticLogEntry {
    pub timestamp: Option<String>,
    pub level: Option<String>,
    pub event: Option<String>,
    pub message: String,
    pub source_instance_id: Option<String>,
    pub run_id: Option<String>,
}

impl DiagnosticsLogReader {
    pub fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    /// The app's own log folder (Settings › Privacy & diagnostics › Open logs folder).
    pub fn directory(&self) -> &std::path::Path {
        &self.directory
    }

    pub fn page(
        &self,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<DiagnosticLogPage, DiagnosticsReadError> {
        if limit == 0 || limit > MAX_LOG_PAGE_SIZE {
            return Err(DiagnosticsReadError::InvalidPage);
        }
        let offset = cursor
            .map(|value| value.parse::<usize>())
            .transpose()
            .map_err(|_| DiagnosticsReadError::InvalidCursor)?
            .unwrap_or(0);
        let mut entries = Vec::new();
        let mut malformed_entries_skipped = 0_u64;

        for path in self.known_log_files()? {
            let metadata = fs::metadata(&path).map_err(DiagnosticsReadError::Read)?;
            if metadata.len() > MAX_LOG_FILE_READ_BYTES {
                return Err(DiagnosticsReadError::OversizedLog);
            }
            let contents = fs::read_to_string(path).map_err(DiagnosticsReadError::Read)?;
            for line in contents.lines().rev() {
                match sanitized_entry(line) {
                    Some(entry) => entries.push(entry),
                    None => malformed_entries_skipped += 1,
                }
            }
        }

        let total = entries.len();
        let page = entries
            .into_iter()
            .skip(offset)
            .take(limit as usize)
            .collect::<Vec<_>>();
        let consumed = offset.saturating_add(page.len());
        Ok(DiagnosticLogPage {
            entries: page,
            next_cursor: (consumed < total).then(|| consumed.to_string()),
            malformed_entries_skipped,
        })
    }

    /// The app's own log files, newest first: the one a diagnostics export may include. Other
    /// files in the folder are never listed.
    pub fn log_files(&self) -> Result<Vec<PathBuf>, DiagnosticsReadError> {
        self.known_log_files()
    }

    fn known_log_files(&self) -> Result<Vec<PathBuf>, DiagnosticsReadError> {
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.directory).map_err(DiagnosticsReadError::Read)? {
            let entry = entry.map_err(DiagnosticsReadError::Read)?;
            let file_name = entry.file_name();
            let Some(file_name) = file_name.to_str() else {
                continue;
            };
            let rank = if file_name == LOG_FILE {
                Some(0_usize)
            } else {
                file_name
                    .strip_prefix(&format!("{LOG_FILE}."))
                    .and_then(|suffix| suffix.parse::<usize>().ok())
                    .filter(|suffix| (1..=ROTATED_LOG_FILES).contains(suffix))
            };
            if let Some(rank) = rank {
                if entry
                    .file_type()
                    .map_err(DiagnosticsReadError::Read)?
                    .is_file()
                {
                    files.push((rank, entry.path()));
                }
            }
        }
        files.sort_by_key(|(rank, _)| *rank);
        files.truncate(MAX_LOG_FILES);
        Ok(files.into_iter().map(|(_, path)| path).collect())
    }
}

#[derive(Debug, Error)]
pub enum DiagnosticsReadError {
    #[error("the diagnostic log page request is invalid")]
    InvalidPage,
    #[error("the diagnostic log cursor is invalid")]
    InvalidCursor,
    #[error("a diagnostic log file exceeded the read safety limit")]
    OversizedLog,
    #[error("the diagnostic logs could not be read: {0}")]
    Read(io::Error),
}

fn sanitized_entry(line: &str) -> Option<DiagnosticLogEntry> {
    let value: Value = serde_json::from_str(line).ok()?;
    let fields = value.get("fields")?.as_object()?;
    let message = fields.get("message")?.as_str()?;
    Some(DiagnosticLogEntry {
        timestamp: string_field(&value, "timestamp"),
        level: string_field(&value, "level"),
        event: string_field_from(fields, "event"),
        message: bounded_text(message),
        source_instance_id: string_field_from(fields, "source_instance_id"),
        run_id: string_field_from(fields, "run_id"),
    })
}

fn string_field(value: &Value, key: &str) -> Option<String> {
    value.get(key)?.as_str().map(bounded_text)
}

fn string_field_from(fields: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    fields.get(key)?.as_str().map(bounded_text)
}

fn bounded_text(value: &str) -> String {
    value.chars().take(MAX_DISPLAY_TEXT_CHARS).collect()
}

/// Records an identity-flow failure as event, stage and code only. Stages are fixed
/// literals; a code that is not a plain internal code (lowercase, digits, `_`) is
/// replaced, so tokens, URLs, emails or callback codes can never reach the log.
pub fn identity_flow_failed(stage: &'static str, code: &str) {
    tracing::warn!(
        event = "identity_flow_failed",
        stage,
        code = safe_code(code)
    );
}

/// Notes that a session saved by an earlier version had no device name, so the fixed
/// fallback name was sent. Stage only; a device name is never logged.
pub fn identity_device_name_fallback(stage: &'static str) {
    tracing::info!(event = "identity_device_name_fallback", stage);
}

pub(crate) fn safe_code(code: &str) -> &str {
    let plain = !code.is_empty()
        && code.len() <= 64
        && code
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    if plain {
        code
    } else {
        "unrecognized"
    }
}

pub struct Diagnostics {
    writer: RotatingWriter,
}

impl Diagnostics {
    pub fn install(log_directory: &Path) -> Result<Self, DiagnosticsError> {
        let path = log_directory.join(LOG_FILE);
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(|source| DiagnosticsError::OpenLog {
                path: path.clone(),
                source,
            })?;

        let writer = RotatingWriter::new(path, MAX_LOG_BYTES, ROTATED_LOG_FILES);
        let subscriber = tracing_subscriber::fmt()
            .json()
            .with_ansi(false)
            .with_writer(writer.clone())
            .finish();
        tracing::subscriber::set_global_default(subscriber)
            .map_err(|error| DiagnosticsError::Install(error.to_string()))?;

        Ok(Self { writer })
    }

    pub fn flush(&self) {
        let _ = self.writer.clone().flush();
    }
}

impl Drop for Diagnostics {
    fn drop(&mut self) {
        self.flush();
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, io::Write};

    use serde_json::Value;
    use tempfile::TempDir;
    use tracing::Dispatch;

    use super::*;

    #[test]
    fn logs_rotate_and_keep_only_the_configured_number_of_archives() {
        let temporary = TempDir::new().unwrap();
        let log_path = temporary.path().join(LOG_FILE);
        let mut writer = RotatingWriter::new(log_path, 128, 2);

        for sequence in 0..20 {
            writeln!(
                writer,
                "{{\"sequence\":{sequence},\"message\":\"012345678901234567890123456789\"}}"
            )
            .unwrap();
        }
        writer.flush().unwrap();

        let files = fs::read_dir(temporary.path())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect::<Vec<_>>();
        assert!(files.len() <= 3, "unexpected log files: {files:?}");
        assert!(files
            .iter()
            .all(|path| fs::metadata(path).unwrap().len() < 256));
    }

    #[test]
    fn sensitive_values_are_redacted_from_structured_events() {
        let temporary = TempDir::new().unwrap();
        let log_path = temporary.path().join(LOG_FILE);
        let writer = RotatingWriter::new(log_path.clone(), 4096, 1);
        let subscriber = tracing_subscriber::fmt()
            .json()
            .with_ansi(false)
            .with_writer(writer.clone())
            .finish();
        let dispatch = Dispatch::new(subscriber);
        let secret = "credential-value-that-must-not-appear";

        tracing::dispatcher::with_default(&dispatch, || {
            tracing::info!(credential = %Sensitive::new(secret), event = "redaction_test");
        });
        writer.clone().flush().unwrap();

        let output = fs::read_to_string(log_path).unwrap();
        assert!(!output.contains(secret));
        let event: Value = serde_json::from_str(output.trim()).unwrap();
        assert_eq!(event["fields"]["credential"], REDACTED);
        assert_eq!(event["fields"]["event"], "redaction_test");
    }

    #[test]
    fn identity_flow_failures_log_only_event_stage_and_safe_code() {
        let temporary = TempDir::new().unwrap();
        let log_path = temporary.path().join(LOG_FILE);
        let writer = RotatingWriter::new(log_path.clone(), 65_536, 1);
        let subscriber = tracing_subscriber::fmt()
            .json()
            .with_ansi(false)
            .with_writer(writer.clone())
            .finish();
        let dispatch = Dispatch::new(subscriber);
        let unsafe_inputs = [
            "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.signature-part",
            "https://identity.invalid/auth/callback?state=s1&code=c0de",
            "owner@example.invalid",
            "Bearer 0123456789abcdef0123456789abcdef",
            "sb_publishable_fixture-value",
            "4/0AeanS-provider-auth-code",
        ];

        tracing::dispatcher::with_default(&dispatch, || {
            identity_flow_failed("session_exchange", "identity_unavailable");
            for input in unsafe_inputs {
                identity_flow_failed("callback", input);
            }
        });
        writer.clone().flush().unwrap();

        let output = fs::read_to_string(log_path).unwrap();
        for input in unsafe_inputs {
            assert!(!output.contains(input), "unsafe value reached the log");
        }
        for fragment in ["eyJ", "https://", "@example", "Bearer", "code=", "sb_"] {
            assert!(
                !output.contains(fragment),
                "unsafe fragment {fragment} logged"
            );
        }
        let events: Vec<Value> = output
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(events.len(), 1 + unsafe_inputs.len());
        for event in &events {
            let fields = event["fields"].as_object().unwrap();
            let mut keys: Vec<_> = fields.keys().map(String::as_str).collect();
            keys.sort_unstable();
            assert_eq!(keys, ["code", "event", "stage"]);
            assert_eq!(fields["event"], "identity_flow_failed");
            assert_eq!(event["level"], "WARN");
        }
        assert_eq!(events[0]["fields"]["stage"], "session_exchange");
        assert_eq!(events[0]["fields"]["code"], "identity_unavailable");
        assert!(events[1..]
            .iter()
            .all(|event| event["fields"]["code"] == "unrecognized"));
    }

    #[test]
    fn reader_pages_recent_entries_across_rotation_with_strict_bounds() {
        let temporary = TempDir::new().unwrap();
        fs::write(
            temporary.path().join(format!("{LOG_FILE}.1")),
            format!("{}\n{}\n", entry("old-1"), entry("old-2")),
        )
        .unwrap();
        fs::write(
            temporary.path().join(LOG_FILE),
            format!(
                "{}\n{}\n{}\n",
                entry("new-1"),
                entry("new-2"),
                entry("new-3")
            ),
        )
        .unwrap();
        let reader = DiagnosticsLogReader::new(temporary.path().to_path_buf());

        let first = reader.page(None, 2).unwrap();
        assert_eq!(
            first
                .entries
                .iter()
                .map(|entry| entry.message.as_str())
                .collect::<Vec<_>>(),
            ["new-3", "new-2"]
        );
        assert_eq!(first.next_cursor.as_deref(), Some("2"));
        let second = reader.page(first.next_cursor.as_deref(), 100).unwrap();
        assert_eq!(
            second
                .entries
                .iter()
                .map(|entry| entry.message.as_str())
                .collect::<Vec<_>>(),
            ["new-1", "old-2", "old-1"]
        );
        assert!(second.next_cursor.is_none());
        assert!(matches!(
            reader.page(None, MAX_LOG_PAGE_SIZE + 1),
            Err(DiagnosticsReadError::InvalidPage)
        ));
    }

    #[test]
    fn reader_skips_malformed_entries_and_excludes_unknown_sensitive_fields() {
        let temporary = TempDir::new().unwrap();
        let secret = "secret-that-must-not-leave-the-reader";
        fs::write(
            temporary.path().join(LOG_FILE),
            format!(
                "not-json\n{{\"timestamp\":\"now\",\"level\":\"INFO\",\"fields\":{{\"message\":\"safe\",\"event\":\"scan\",\"source_instance_id\":\"source\",\"run_id\":\"run\",\"api_key\":\"{secret}\"}}}}\n"
            ),
        )
        .unwrap();
        let page = DiagnosticsLogReader::new(temporary.path().to_path_buf())
            .page(None, 10)
            .unwrap();

        assert_eq!(page.entries.len(), 1);
        assert_eq!(page.malformed_entries_skipped, 1);
        assert_eq!(
            page.entries[0].source_instance_id.as_deref(),
            Some("source")
        );
        assert_eq!(page.entries[0].run_id.as_deref(), Some("run"));
        assert!(!serde_json::to_string(&page).unwrap().contains(secret));
    }

    #[test]
    fn reader_empty_state_and_file_allowlist_reject_arbitrary_paths() {
        let temporary = TempDir::new().unwrap();
        fs::write(
            temporary.path().join("private.jsonl"),
            entry("must-not-read"),
        )
        .unwrap();
        fs::write(
            temporary.path().join(format!("{LOG_FILE}.999")),
            entry("must-not-read-either"),
        )
        .unwrap();
        let reader = DiagnosticsLogReader::new(temporary.path().to_path_buf());

        assert!(reader.page(None, 10).unwrap().entries.is_empty());
        assert!(matches!(
            reader.page(Some("../private.jsonl"), 10),
            Err(DiagnosticsReadError::InvalidCursor)
        ));
    }

    fn entry(message: &str) -> String {
        format!(
            "{{\"timestamp\":\"2026-01-01T00:00:00Z\",\"level\":\"INFO\",\"fields\":{{\"message\":\"{message}\",\"event\":\"test\"}}}}"
        )
    }
}
