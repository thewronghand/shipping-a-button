//! acme-kernel: the Rust port of the server side of `services/kernel/src`
//! (Chapter 5, S-06) that the six services build on.

pub mod error;
pub mod events;
pub mod figures;
pub mod http;
pub mod json;
pub mod kafka;
pub mod replay;
pub mod time;
pub mod validation;

pub use error::{Error, Result};
