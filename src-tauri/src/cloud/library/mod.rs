//! Library and settings sync (Step 3A): user decisions shared between PCs in one
//! end-to-end encrypted document. Local data never depends on this module.
pub mod apply;
pub mod collect;
pub mod document;
pub mod job;
pub mod keys;
pub mod merge;
