//! Versioned untrusted-extension boundary. Guests never receive host handles.
pub mod adapters;
pub mod api;
pub mod events;
pub mod manifest;
pub mod observations;
pub mod runtime;
pub mod service;
#[cfg(windows)]
mod windows;
