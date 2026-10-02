//! Host-evaluated, declarative achievement packs. No guest file handles or scripts.
pub mod reader;
pub mod rules;
pub mod service;
pub mod store;
#[cfg(windows)]
pub(crate) mod windows;
