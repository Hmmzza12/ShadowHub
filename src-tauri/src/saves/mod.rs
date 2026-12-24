//! Local-only save management. No network clients or executable pack code.
pub mod batch;
#[cfg(all(test, windows))]
mod cloud_files_tests;
pub mod discovery;
pub mod fs;
pub mod model;
pub mod places;
pub mod restore;
#[cfg(all(test, windows))]
mod safety_tests;
pub mod service;
pub mod store;
pub mod suggestions;
