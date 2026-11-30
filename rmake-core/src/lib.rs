//! RMake core: the release & validation engine behind both the desktop app and the `rmake-ci` CLI.

pub mod cmake_tools;
pub mod doctor;
pub mod preflight;
pub mod pipeline;
pub mod release;
pub mod sandbox;
pub mod toolchain;
pub mod triage;
pub mod util;
