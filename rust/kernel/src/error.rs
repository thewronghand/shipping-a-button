//! The kernel's error type. Messages follow the TypeScript kernel's `Error`
//! messages where it has one; they reach logs, never response bodies.
//!
//! An error with a status is the TypeScript `HttpError` (errors.ts); one
//! without is any other `Error`, which the HTTP layer answers with 500.

use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error {
    status: Option<u16>,
    message: String,
}

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            status: None,
            message: message.into(),
        }
    }

    /// `new HttpError(status, message)`.
    pub fn http(status: u16, message: impl Into<String>) -> Self {
        Self {
            status: Some(status),
            message: message.into(),
        }
    }

    pub fn message(&self) -> &str {
        &self.message
    }

    /// The `HttpError` status, if this is one.
    pub fn status(&self) -> Option<u16> {
        self.status
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;
