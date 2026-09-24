use std::{
    fmt,
    fs::OpenOptions,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use file_rotate::{compression::Compression, suffix::AppendCount, ContentLimit, FileRotate};
use thiserror::Error;
use tracing_subscriber::fmt::MakeWriter;

const LOG_FILE: &str = "shadow-hub.jsonl";
const MAX_LOG_BYTES: usize = 1_048_576;
const ROTATED_LOG_FILES: usize = 3;
const REDACTED: &str = "[REDACTED]";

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
}
