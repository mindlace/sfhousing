//! The assayer: a server that answers for one version of the tools, and the client that finds it or
//! starts it. The program is both (main.rs); scripts/assay builds it and runs it.

mod asks;
mod city;
mod client;
mod commands;
mod error;
mod home;
mod jev;
mod line;
mod log;
mod node;
mod png;
mod process;
mod review;
mod room;
mod server;
mod shape_file;
mod slots;
#[cfg(test)]
mod testing;
mod until;
mod version;
mod wire;
mod workers;

pub use asks::{Ask, AskedFrame, LeftOut, Which};
pub use city::City;
pub use client::{KEY_NAME, ask, review_each, score_each, status, stop};
pub use commands::words;
pub use error::{Error, Result};
pub use home::Home;
pub use jev::{Named, Service, excuses, name_patch, share_told};
pub use line::{Counts, Line, Turn, weight_of};
pub use node::{choose_node, find_node};
pub use png::write_png;
pub use room::{Room, Seat, Seats};
pub use server::{ServerOptions, serve};
pub use slots::Slots;
pub use version::{Version, program_key, version_of};
pub use wire::{Reply, Request, read_frame, write_frame};
pub use workers::{WorkerError, WorkerLimits, Workers};
