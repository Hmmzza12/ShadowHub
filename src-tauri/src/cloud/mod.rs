//! Optional encrypted transport over immutable Phase 11 snapshots.
//! Local saves never depend on this module or on Cloud entitlement.
pub mod billing;
pub mod crypto;
pub mod identity;
pub mod library;
pub mod model;
mod queue;
pub mod restore_points;
pub mod service;
pub mod sync;
mod transfer;
pub mod transport;
