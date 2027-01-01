//! Platform logic for the Scratchpad desktop app (spec §4.2, §4.4, §4.6).
//! Kept free of Tauri so it can be unit-tested on any OS; Windows-only pieces are behind `cfg(windows)`.

pub mod env;
pub mod fsio;
pub mod rpc;
pub mod run;
pub mod scope;
pub mod search;
pub mod text;
pub mod watch;
