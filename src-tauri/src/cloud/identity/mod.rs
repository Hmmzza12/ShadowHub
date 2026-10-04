//! Native credential boundary. Provider tokens never cross IPC or enter SQLite.
mod callback;
mod service;
mod supabase;
pub use service::{Action, AuthState, Runtime};
#[cfg(test)]
mod tests;
