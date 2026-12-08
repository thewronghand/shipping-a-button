//! FR-3 on the desktop (D6): the button opens a save dialog first, and only
//! a chosen path requests the statement. Cancelling the dialog makes no
//! request, so it is not a press; a browser download that is cancelled after
//! the response has started would already have been counted.
//!
//! The test seam, the only one: `ACME_DESKTOP_SAVE_PATH` stands in for the
//! dialog's answer, in the headless `--dump-html PATH --press` mode only
//! (headless.rs reads it there and passes it to the app as a prop). The window
//! always opens the real dialog, whatever the environment holds.
//! - unset: refused before anything is drawn (exit status 2): a headless run
//!   has no window for the real dialog to attach to.
//! - an absolute path: the dialog answered with that path.
//! - empty: the dialog was cancelled.
//! - anything else (a relative path): refused, shown as the press's error.

use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::future::Future;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub const SAVE_PATH_ENV: &str = "ACME_DESKTOP_SAVE_PATH";

/// Held by the tests that set `SAVE_PATH_ENV`, which the process shares.
#[cfg(test)]
pub static SEAM_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// What stands in for the dialog's answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Seam {
    Dialog,
    Cancel,
    Path(PathBuf),
    Invalid(String),
}

impl Seam {
    /// The seam for a value of `ACME_DESKTOP_SAVE_PATH` (`None`: unset).
    pub fn from_value(value: Option<OsString>) -> Seam {
        match value {
            None => Seam::Dialog,
            Some(value) if value.is_empty() => Seam::Cancel,
            Some(value) => {
                let path = PathBuf::from(value);
                if path.is_absolute() {
                    Seam::Path(path)
                } else {
                    Seam::Invalid(format!(
                        "{SAVE_PATH_ENV} must be an absolute path or empty, not {}",
                        path.display()
                    ))
                }
            }
        }
    }

    pub fn from_env() -> Seam {
        Seam::from_value(std::env::var_os(SAVE_PATH_ENV))
    }

    /// Where to save `file_name`: `Ok(None)` when the dialog was cancelled.
    pub async fn choose(self, file_name: String) -> Result<Option<PathBuf>, String> {
        match self {
            Seam::Dialog => Ok(dialog(&file_name).await),
            Seam::Cancel => Ok(None),
            Seam::Path(path) => Ok(Some(path)),
            Seam::Invalid(message) => Err(message),
        }
    }
}

/// The save dialog. Called from a task on the main thread (Dioxus Native
/// runs its tasks there), rfd 0.18 opens it as a sheet on the app's window
/// and the event loop keeps running while it is open (Chapter 5 T1). The
/// synchronous `FileDialog` would run a nested modal loop instead.
async fn dialog(file_name: &str) -> Option<PathBuf> {
    rfd::AsyncFileDialog::new()
        .set_file_name(file_name)
        .add_filter("CSV", &["csv"])
        .save_file()
        .await
        .map(|handle| handle.path().to_path_buf())
}

/// How a press ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    Saved { path: PathBuf, bytes: usize },
    Cancelled,
    Failed(String),
}

impl Outcome {
    /// The line the screen shows under the button; a cancelled dialog shows
    /// nothing, as a cancelled browser download does.
    pub fn message(&self) -> Option<String> {
        match self {
            Outcome::Saved { path, bytes } => Some(format!("Saved {bytes} bytes to {}.", path.display())),
            Outcome::Cancelled => None,
            Outcome::Failed(error) => Some(format!("Download failed: {error}")),
        }
    }
}

/// A press: first the path (`choose`, the dialog); then, only for a chosen
/// path, a temporary file next to it, so that a directory that cannot take
/// the statement fails the press before anything is requested; then the
/// statement (`download`, the button's route), written to the temporary file
/// once it has all arrived and renamed over the path. `download` is not
/// called before `choose` has answered, and not at all when it answers with
/// a cancel or an error or the temporary file cannot be created. Any failure
/// removes the temporary file and leaves what was at the path untouched.
pub async fn press<C, D, F>(choose: C, download: D) -> Outcome
where
    C: Future<Output = Result<Option<PathBuf>, String>>,
    D: FnOnce() -> F,
    F: Future<Output = Result<Vec<u8>, String>>,
{
    let path = match choose.await {
        Ok(Some(path)) => path,
        Ok(None) => return Outcome::Cancelled,
        Err(error) => return Outcome::Failed(error),
    };
    let partial = match Partial::create(&path) {
        Ok(partial) => partial,
        Err(error) => return Outcome::Failed(format!("could not write {}: {error}", path.display())),
    };
    let bytes = match download().await {
        Ok(bytes) => bytes,
        Err(error) => return Outcome::Failed(error),
    };
    match partial.commit(&bytes) {
        Ok(()) => Outcome::Saved {
            path,
            bytes: bytes.len(),
        },
        Err(error) => Outcome::Failed(format!("could not write {}: {error}", path.display())),
    }
}

/// A statement on its way to `target`: a new file in the target's directory
/// (a rename within one directory replaces the target in one step), removed
/// when dropped before `commit` has renamed it.
///
/// The rename replaces the directory entry, not the contents of the file that
/// was there, so unlike writing that file in place:
/// - a symbolic link at the target is replaced by a regular file: the link is
///   not followed, and the file it pointed to stays as it was;
/// - the saved file is a new inode with default permissions (0666 less the
///   umask): the old file's permissions and extended attributes are not kept,
///   and its other hard links still hold the old contents;
/// - saving needs permission to create a file in the directory, not only to
///   write the existing file; a read-only file in a writable directory is
///   replaced;
/// - a forced kill during the download (no `Drop` runs) leaves the temporary
///   file `.acme-statement.<pid>-<n>.part` behind.
struct Partial {
    file: Option<File>,
    path: PathBuf,
    target: PathBuf,
    committed: bool,
}

impl Partial {
    /// Creates `.acme-statement.<pid>-<n>.part` next to `target`; never an
    /// existing file. The name does not grow with the target's, so a target
    /// name at the file system's 255-byte limit still saves.
    fn create(target: &Path) -> io::Result<Partial> {
        if target.file_name().is_none() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file path"));
        }
        let directory = target.parent().unwrap_or(Path::new("/"));
        for attempt in 0..100u32 {
            let path = directory.join(format!(".acme-statement.{}-{attempt}.part", std::process::id()));
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => {
                    return Ok(Partial {
                        file: Some(file),
                        path,
                        target: target.to_path_buf(),
                        committed: false,
                    })
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::new(io::ErrorKind::AlreadyExists, "no free temporary file name"))
    }

    fn commit(self, bytes: &[u8]) -> io::Result<()> {
        self.commit_with(bytes, |file, bytes| file.write_all(bytes))
    }

    /// `commit` with `write` putting the bytes into the temporary file (a
    /// test makes it fail halfway).
    fn commit_with(mut self, bytes: &[u8], write: impl FnOnce(&mut File, &[u8]) -> io::Result<()>) -> io::Result<()> {
        let mut file = self
            .file
            .take()
            .ok_or_else(|| io::Error::other("the temporary file is closed"))?;
        write(&mut file, bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&self.path, &self.target)?;
        self.committed = true;
        Ok(())
    }
}

impl Drop for Partial {
    fn drop(&mut self) {
        if !self.committed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::Api;
    use std::cell::Cell;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn the_seam_reads_its_value() {
        assert_eq!(Seam::from_value(None), Seam::Dialog);
        assert_eq!(Seam::from_value(Some(OsString::new())), Seam::Cancel);
        assert_eq!(
            Seam::from_value(Some(OsString::from("/tmp/a.csv"))),
            Seam::Path(PathBuf::from("/tmp/a.csv"))
        );
        assert_eq!(
            Seam::from_value(Some(OsString::from("a.csv"))),
            Seam::Invalid("ACME_DESKTOP_SAVE_PATH must be an absolute path or empty, not a.csv".to_owned())
        );
    }

    #[tokio::test]
    async fn a_cancelled_dialog_downloads_nothing() {
        let called = Cell::new(false);
        let outcome = press(Seam::Cancel.choose("x.csv".to_owned()), || {
            called.set(true);
            async { Ok::<Vec<u8>, String>(Vec::new()) }
        })
        .await;
        assert_eq!(outcome, Outcome::Cancelled);
        assert!(!called.get());
        assert_eq!(outcome.message(), None);
    }

    #[tokio::test]
    async fn a_refused_seam_downloads_nothing_and_says_why() {
        let called = Cell::new(false);
        let seam = Seam::from_value(Some(OsString::from("relative.csv")));
        let outcome = press(seam.choose("x.csv".to_owned()), || {
            called.set(true);
            async { Ok::<Vec<u8>, String>(Vec::new()) }
        })
        .await;
        assert!(!called.get());
        assert_eq!(
            outcome.message().unwrap(),
            "Download failed: ACME_DESKTOP_SAVE_PATH must be an absolute path or empty, not relative.csv"
        );
    }

    #[tokio::test]
    async fn the_download_waits_for_the_dialog() {
        let (answer, chosen) = tokio::sync::oneshot::channel::<PathBuf>();
        let called = Arc::new(AtomicUsize::new(0));
        let directory = scratch_dir("waits");
        let path = directory.join("s.csv");
        let calls = called.clone();
        let task = tokio::spawn(press(
            async move { Ok(Some(chosen.await.unwrap())) },
            move || {
                calls.fetch_add(1, Ordering::SeqCst);
                async { Ok::<Vec<u8>, String>(b"csv".to_vec()) }
            },
        ));
        tokio::task::yield_now().await;
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert_eq!(called.load(Ordering::SeqCst), 0, "downloaded before the dialog answered");
        answer.send(path.clone()).unwrap();
        assert_eq!(task.await.unwrap(), Outcome::Saved { path: path.clone(), bytes: 3 });
        assert_eq!(called.load(Ordering::SeqCst), 1);
        assert_eq!(std::fs::read(&path).unwrap(), b"csv");
    }

    /// A one-shot HTTP server on 127.0.0.1 that answers every connection with
    /// `response` and records the request heads it read.
    async fn server(response: &'static [u8]) -> (String, Arc<std::sync::Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let mut head = Vec::new();
                let mut buffer = [0u8; 1024];
                while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                    match socket.read(&mut buffer).await {
                        Ok(0) | Err(_) => break,
                        Ok(read) => head.extend_from_slice(&buffer[..read]),
                    }
                }
                log.lock().unwrap().push(String::from_utf8_lossy(&head).into_owned());
                let _ = socket.write_all(response).await;
                let _ = socket.shutdown().await;
            }
        });
        (origin, seen)
    }

    fn scratch_dir(name: &str) -> PathBuf {
        let base = std::env::var_os("TEST_TMPDIR").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
        let directory = base.join(format!("acme-desktop-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    const CSV_RESPONSE: &[u8] = b"HTTP/1.1 200 OK\r\ncontent-type: text/csv; charset=utf-8\r\ncontent-length: 9\r\nconnection: close\r\n\r\na,b\n1,2\n\n";

    /// The names in `directory`, sorted.
    fn files(directory: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn a_chosen_path_gets_the_buttons_route_once() {
        let (origin, seen) = server(CSV_RESPONSE).await;
        let api = Api::new(&origin).unwrap();
        let directory = scratch_dir("chosen");
        let path = directory.join("acme-statement-M001-2026-07.csv");
        let outcome = press(Seam::Path(path.clone()).choose("ignored.csv".to_owned()), || {
            api.statement("M001", "2026-07")
        })
        .await;
        assert_eq!(outcome, Outcome::Saved { path: path.clone(), bytes: 9 });
        assert_eq!(std::fs::read(&path).unwrap(), b"a,b\n1,2\n\n");
        assert_eq!(files(&directory), ["acme-statement-M001-2026-07.csv"]);
        let requests = seen.lock().unwrap().clone();
        assert_eq!(requests.len(), 1);
        assert!(requests[0].starts_with("GET /m/M001/2026-07.csv HTTP/1.1\r\n"), "{}", requests[0]);
    }

    #[tokio::test]
    async fn a_saved_statement_replaces_the_one_at_the_path() {
        let (origin, _) = server(CSV_RESPONSE).await;
        let api = Api::new(&origin).unwrap();
        let directory = scratch_dir("replace");
        let path = directory.join("s.csv");
        std::fs::write(&path, b"an older statement").unwrap();
        let outcome = press(Seam::Path(path.clone()).choose("s.csv".to_owned()), || api.statement("M001", "2026-07")).await;
        assert_eq!(outcome, Outcome::Saved { path: path.clone(), bytes: 9 });
        assert_eq!(std::fs::read(&path).unwrap(), b"a,b\n1,2\n\n");
        assert_eq!(files(&directory), ["s.csv"]);
    }

    // A directory the file cannot go to fails the press before its request,
    // so no press is counted for a file that is never written.
    #[tokio::test]
    async fn a_directory_that_cannot_take_the_file_requests_nothing() {
        let (origin, seen) = server(CSV_RESPONSE).await;
        let api = Api::new(&origin).unwrap();
        let path = scratch_dir("missing").join("no-such-directory").join("s.csv");
        let outcome = press(Seam::Path(path.clone()).choose("s.csv".to_owned()), || api.statement("M001", "2026-07")).await;
        let Outcome::Failed(error) = outcome else { panic!("{outcome:?}") };
        assert!(error.starts_with(&format!("could not write {}: ", path.display())), "{error}");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn a_write_that_fails_halfway_keeps_the_old_statement_and_no_temporary_file() {
        let directory = scratch_dir("halfway");
        let path = directory.join("s.csv");
        std::fs::write(&path, b"an older statement").unwrap();
        let partial = Partial::create(&path).unwrap();
        let error = partial
            .commit_with(b"a,b\n1,2\n", |file, bytes| {
                file.write_all(&bytes[..3])?;
                Err(io::Error::other("disk full"))
            })
            .unwrap_err();
        assert_eq!(error.to_string(), "disk full");
        assert_eq!(std::fs::read(&path).unwrap(), b"an older statement");
        assert_eq!(files(&directory), ["s.csv"]);
    }

    #[test]
    fn a_target_name_at_the_length_limit_saves() {
        let directory = scratch_dir("long");
        // 255 bytes, NAME_MAX: no room left to add a suffix to it.
        let name = format!("{}.csv", "a".repeat(251));
        let path = directory.join(&name);
        Partial::create(&path).unwrap().commit(b"a,b\n").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"a,b\n");
        assert_eq!(files(&directory), [name]);
    }

    #[tokio::test]
    async fn a_cancelled_dialog_sends_no_request() {
        let (origin, seen) = server(CSV_RESPONSE).await;
        let api = Api::new(&origin).unwrap();
        let outcome = press(Seam::Cancel.choose("x.csv".to_owned()), || api.statement("M001", "2026-07")).await;
        assert_eq!(outcome, Outcome::Cancelled);
        // A request would have been read before press returned: it awaits the
        // response. Give a stray one time to arrive anyway.
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_error_response_is_shown_and_nothing_is_written() {
        let (origin, _) = server(b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").await;
        let api = Api::new(&origin).unwrap();
        let path = scratch_dir("error").join("s.csv");
        let outcome = press(Seam::Path(path.clone()).choose("s.csv".to_owned()), || api.statement("M001", "2026-07")).await;
        assert_eq!(outcome.message().unwrap(), "Download failed: GET /m/M001/2026-07.csv: 502 Bad Gateway");
        assert!(!path.exists());
        assert!(files(path.parent().unwrap()).is_empty(), "the temporary file is left");
    }
}
